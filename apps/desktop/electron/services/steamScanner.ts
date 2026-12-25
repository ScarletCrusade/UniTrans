import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import {
  SteamScanResult,
  SteamUnityGameCandidate,
  UnityDetectionResult,
} from '../../shared/types';
import { detectUnityGame } from './unityDetector';

const execFileAsync = promisify(execFile);

export interface SteamAppManifestInfo {
  appId: string;
  name: string;
  installDir: string;
  stateFlags?: number;
}

// Known Valve non-game tools/runtimes that can be skipped immediately
const IGNORED_STEAM_APP_IDS = new Set([
  '228980', // Steamworks Common Redistributables
  '250820', // SteamVR
  '1070560', // Steam Linux Runtime
  '1391110', // Steam Linux Runtime - Soldier
  '1628350', // Steam Linux Runtime - Sniper
  '1493710', // Proton Experimental
  '1887720', // Proton 7.0
  '2348590', // Proton 8.0
  '2805730', // Proton 9.0
]);

const IGNORED_EXE_PATTERNS = [
  /^unitycrashhandler/i,
  /^unins\d*/i,
  /^uninstall/i,
  /^crashpad/i,
  /^vcredist/i,
  /^vc_redist/i,
  /^dxsetup/i,
  /^ue4prereq/i,
  /^ueprereq/i,
  /^dotnet/i,
  /^ndp\d+/i,
  /^zfgamebrowser/i,
  /^cefsharp\.browsersubprocess/i,
  /^createdump/i,
  /^redist/i,
];

const SKIP_SUBDIRS = new Set([
  'bepinex',
  'monobleedingedge',
  'mono',
  'dotnet',
  '_commonredist',
  'commonredist',
  'redist',
  'directx',
  'vcredist',
  'engine',
  '__pycache__',
]);

/**
 * Parses Steam's libraryfolders.vdf (both modern Valve KeyValues with "path" keys
 * and legacy numbered entries like "1" "D:\\SteamLibrary").
 */
export function parseLibraryFoldersVdf(vdfContent: string): string[] {
  if (!vdfContent) return [];
  const results: string[] = [];
  const seen = new Set<string>();

  const addPath = (rawPath: string) => {
    const unescaped = rawPath.replace(/\\\\/g, '\\').trim();
    if (!unescaped) return;
    // Must look like an absolute path (Windows drive letter or Unix root)
    if (!/^[A-Za-z]:[\\/]/.test(unescaped) && !unescaped.startsWith('/')) return;
    const normalized = path.normalize(unescaped).replace(/[\\/]+$/, '');
    const key = normalized.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      results.push(normalized);
    }
  };

  // Modern format: "path"    "D:\\SteamLibrary"
  const modernRegex = /"path"\s+"([^"]+)"/gi;
  let m: RegExpExecArray | null;
  while ((m = modernRegex.exec(vdfContent)) !== null) {
    addPath(m[1]);
  }

  // Legacy format: "1"    "D:\\SteamLibrary"
  const legacyRegex = /^\s*"\d+"\s+"([A-Za-z]:\\\\[^"]+|[A-Za-z]:\/[^"]+|\/[^"]+)"/gm;
  while ((m = legacyRegex.exec(vdfContent)) !== null) {
    addPath(m[1]);
  }

  return results;
}

/**
 * Parses a Steam steamapps/appmanifest_<appid>.acf file to extract appId, name, and installDir.
 */
export function parseAppManifestAcf(acfContent: string): SteamAppManifestInfo | null {
  if (!acfContent) return null;
  const appIdMatch = acfContent.match(/"appid"\s+"(\d+)"/i);
  const nameMatch = acfContent.match(/"name"\s+"([^"]*)"/i);
  const installDirMatch = acfContent.match(/"installdir"\s+"([^"]+)"/i);
  if (!appIdMatch || !installDirMatch) return null;

  const stateMatch = acfContent.match(/"StateFlags"\s+"(\d+)"/i);
  const unescape = (s: string) => s.replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim();

  const installDir = unescape(installDirMatch[1]);
  if (!installDir) return null;

  return {
    appId: appIdMatch[1],
    name: nameMatch?.[1] ? unescape(nameMatch[1]) : installDir,
    installDir,
    stateFlags: stateMatch ? Number(stateMatch[1]) : undefined,
  };
}

function isIgnoredExeName(fileName: string): boolean {
  return IGNORED_EXE_PATTERNS.some((re) => re.test(fileName));
}

function pickUnityExeInDirectory(dirPath: string): UnityDetectionResult | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return null;
  }

  const dataFolderBases = new Set<string>();
  let hasUnityMarker = false;
  const exeFiles: string[] = [];

  for (const entry of entries) {
    const lower = entry.name.toLowerCase();
    if (entry.isDirectory()) {
      if (lower.endsWith('_data')) {
        hasUnityMarker = true;
        dataFolderBases.add(entry.name.slice(0, -5).toLowerCase());
      }
    } else if (entry.isFile()) {
      if (lower === 'unityplayer.dll' || lower === 'gameassembly.dll') {
        hasUnityMarker = true;
      } else if (lower.endsWith('.exe') && !isIgnoredExeName(entry.name)) {
        exeFiles.push(entry.name);
      }
    }
  }

  if (!hasUnityMarker || exeFiles.length === 0) return null;

  // Score candidate executables so the real Unity game .exe beats launchers/helpers
  const scored = exeFiles
    .map((fileName) => {
      const fullPath = path.join(dirPath, fileName);
      const base = path.basename(fileName, path.extname(fileName)).toLowerCase();
      let score = 0;
      if (dataFolderBases.has(base)) score += 100;
      if (/(launcher|config|setting|setup|update|crash|report)/i.test(base)) score -= 40;
      let size = 0;
      try {
        size = fs.statSync(fullPath).size;
      } catch {
        size = 0;
      }
      return { fullPath, score, size };
    })
    .sort((a, b) => b.score - a.score || b.size - a.size);

  for (const cand of scored) {
    const det = detectUnityGame(cand.fullPath);
    if (det.isUnity && (det.backend === 'mono' || det.backend === 'il2cpp' || det.dataDir)) {
      return det;
    }
  }
  return null;
}

/**
 * Locates the main Unity executable inside a Steam game's installation folder
 * (checks the root directory first, then 1 subdirectory level deep for nested builds).
 */
export function findUnityExeInGameDir(installDirPath: string): UnityDetectionResult | null {
  if (!installDirPath || !fs.existsSync(installDirPath)) return null;

  const rootMatch = pickUnityExeInDirectory(installDirPath);
  if (rootMatch) return rootMatch;

  // Check 1 level deep (some Steam games place builds inside a subfolder like "Windows" or "<GameName>")
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(installDirPath, { withFileTypes: true });
  } catch {
    return null;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const lower = entry.name.toLowerCase();
    if (lower.endsWith('_data') || SKIP_SUBDIRS.has(lower)) continue;
    const subMatch = pickUnityExeInDirectory(path.join(installDirPath, entry.name));
    if (subMatch) return subMatch;
  }

  return null;
}

async function queryWindowsRegValue(keyPath: string, valueName: string): Promise<string | null> {
  if (process.platform !== 'win32') return null;
  try {
    const { stdout } = await execFileAsync('reg', ['query', keyPath, '/v', valueName], {
      windowsHide: true,
      timeout: 3000,
    });
    const lines = stdout.split(/\r?\n/);
    for (const line of lines) {
      const m = line.match(/^\s*\S+\s+REG_\w+\s+(.+)$/i);
      if (m && m[1]) {
        return m[1].trim();
      }
    }
  } catch {
    // Registry key/value absent
  }
  return null;
}

/**
 * Discovers Valve Steam installation roots from Windows Registry and common locations.
 */
export async function detectSteamInstallRoots(extraDirs: string[] = []): Promise<string[]> {
  const candidates: string[] = [...extraDirs];

  const regQueries: Array<[string, string]> = [
    ['HKCU\\Software\\Valve\\Steam', 'SteamPath'],
    ['HKCU\\Software\\Valve\\Steam', 'SteamExe'],
    ['HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath'],
    ['HKLM\\SOFTWARE\\Valve\\Steam', 'InstallPath'],
  ];

  const regValues = await Promise.all(regQueries.map(([k, v]) => queryWindowsRegValue(k, v)));
  for (let i = 0; i < regValues.length; i++) {
    const val = regValues[i];
    if (!val) continue;
    const normalized = path.normalize(val);
    candidates.push(i === 1 && normalized.toLowerCase().endsWith('.exe') ? path.dirname(normalized) : normalized);
  }

  // Common Steam install & library roots across drives
  candidates.push('C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam');
  const driveLetters = ['C', 'D', 'E', 'F', 'G', 'H'];
  for (const drv of driveLetters) {
    candidates.push(`${drv}:\\Steam`, `${drv}:\\SteamLibrary`, `${drv}:\\Games\\Steam`, `${drv}:\\Games\\SteamLibrary`);
  }

  const verified: string[] = [];
  const seen = new Set<string>();

  for (const raw of candidates) {
    if (!raw) continue;
    const clean = path.normalize(raw).replace(/[\\/]+$/, '');
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;

    // Accept either a Steam root/library folder or a direct steamapps folder
    const rootCandidate = path.basename(clean).toLowerCase() === 'steamapps' ? path.dirname(clean) : clean;
    const rootKey = rootCandidate.toLowerCase();
    if (seen.has(rootKey)) continue;

    if (
      fs.existsSync(path.join(rootCandidate, 'steamapps')) ||
      fs.existsSync(path.join(rootCandidate, 'config', 'libraryfolders.vdf'))
    ) {
      seen.add(rootKey);
      verified.push(rootCandidate);
    }
  }

  return verified;
}

/**
 * Resolves all Steam library folders by combining discovered Steam roots and libraryfolders.vdf entries.
 */
export function resolveSteamLibraryFolders(steamRoots: string[]): string[] {
  const libraries: string[] = [];
  const seen = new Set<string>();

  const pushLib = (dir: string) => {
    const clean = path.normalize(dir).replace(/[\\/]+$/, '');
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    if (fs.existsSync(path.join(clean, 'steamapps'))) {
      seen.add(key);
      libraries.push(clean);
    }
  };

  for (const root of steamRoots) {
    pushLib(root);
    const vdfCandidates = [
      path.join(root, 'steamapps', 'libraryfolders.vdf'),
      path.join(root, 'config', 'libraryfolders.vdf'),
    ];
    for (const vdfPath of vdfCandidates) {
      if (!fs.existsSync(vdfPath)) continue;
      try {
        const content = fs.readFileSync(vdfPath, 'utf-8');
        for (const libPath of parseLibraryFoldersVdf(content)) {
          pushLib(libPath);
        }
      } catch {
        // ignore unreadable VDF
      }
    }
  }

  return libraries;
}

/**
 * Given a local Unity exePath, detects if it belongs to a real installed Steam Library game
 * by checking for a matching steamapps/appmanifest_<appid>.acf in its parent steamapps directory.
 * Returns null for non-Steam games (avoids false positives on standalone games with leftover steam_appid.txt).
 */
export function detectSteamMetaForExe(exePath: string): { appId: string; name: string } | null {
  try {
    const resolved = path.resolve(exePath);
    const parts = resolved.split(path.sep);
    const lowerParts = parts.map((p) => p.toLowerCase());
    const steamappsIdx = lowerParts.lastIndexOf('steamapps');
    if (steamappsIdx < 0 || lowerParts[steamappsIdx + 1] !== 'common' || !parts[steamappsIdx + 2]) {
      return null;
    }

    const steamappsDir = parts.slice(0, steamappsIdx + 1).join(path.sep);
    const installFolderLower = parts[steamappsIdx + 2].toLowerCase();

    const files = fs.readdirSync(steamappsDir);
    for (const file of files) {
      if (!/^appmanifest_\d+\.acf$/i.test(file)) continue;
      try {
        const parsed = parseAppManifestAcf(fs.readFileSync(path.join(steamappsDir, file), 'utf-8'));
        if (parsed && parsed.installDir.toLowerCase() === installFolderLower) {
          return { appId: parsed.appId, name: parsed.name };
        }
      } catch {
        // ignore bad acf
      }
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * Scans all Valve Steam Library folders on the machine and returns every installed Unity game.
 */
export async function scanSteamUnityGames(
  existingExePaths: Set<string> = new Set(),
  extraSteamDirs: string[] = []
): Promise<SteamScanResult> {
  const steamRoots = await detectSteamInstallRoots(extraSteamDirs);
  const libraries = resolveSteamLibraryFolders(steamRoots);

  const games: SteamUnityGameCandidate[] = [];
  const seenAppIds = new Set<string>();
  const seenExePaths = new Set<string>();
  let totalSteamApps = 0;

  for (const libPath of libraries) {
    const steamappsDir = path.join(libPath, 'steamapps');
    const commonDir = path.join(steamappsDir, 'common');
    if (!fs.existsSync(commonDir)) continue;

    let files: string[];
    try {
      files = fs.readdirSync(steamappsDir);
    } catch {
      continue;
    }

    for (const file of files) {
      if (!/^appmanifest_\d+\.acf$/i.test(file)) continue;
      let manifest: SteamAppManifestInfo | null = null;
      try {
        manifest = parseAppManifestAcf(fs.readFileSync(path.join(steamappsDir, file), 'utf-8'));
      } catch {
        continue;
      }
      if (!manifest || IGNORED_STEAM_APP_IDS.has(manifest.appId) || seenAppIds.has(manifest.appId)) {
        continue;
      }

      totalSteamApps++;
      const installPath = path.join(commonDir, manifest.installDir);
      if (!fs.existsSync(installPath)) continue;

      const det = findUnityExeInGameDir(installPath);
      if (!det) continue;

      const exeKey = det.exePath.toLowerCase();
      if (seenExePaths.has(exeKey)) continue;

      seenAppIds.add(manifest.appId);
      seenExePaths.add(exeKey);

      games.push({
        appId: manifest.appId,
        name: manifest.name || det.gameName,
        installDir: installPath,
        libraryPath: libPath,
        exePath: det.exePath,
        gameDir: det.gameDir,
        backend: det.backend,
        arch: det.arch,
        unityVersion: det.unityVersion,
        companyName: det.companyName,
        productName: det.productName,
        alreadyAdded: existingExePaths.has(exeKey),
      });
    }
  }

  games.sort((a, b) => a.name.localeCompare(b.name));

  return {
    steamFound: libraries.length > 0,
    steamRoots,
    libraries,
    totalSteamApps,
    games,
  };
}
