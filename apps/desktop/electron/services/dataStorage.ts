import fs from 'fs';
import path from 'path';
import {
  GameRuntimeConfig,
  UnityDetectionResult,
  UnityGameProfile,
} from '../../shared/types';
import { detectSteamMetaForExe, findUnityExeInGameDir } from './steamScanner';

export type DataStorageMode = 'persistent' | 'portable';

export interface ResolveDataDirOptions {
  appDataDir: string;
  isPackaged: boolean;
  portableBaseDir?: string;
  repoRoot?: string;
  productFolderName?: string;
}

export interface ResolvedDataDir {
  dataDir: string;
  mode: DataStorageMode;
}

export interface MigrationSummary {
  migratedGames: number;
  migratedProfiles: number;
  migratedSettings: boolean;
  migratedRuntimes: number;
  sources: string[];
}

export interface HookedGameCandidate {
  exePath: string;
  gameDir: string;
  name: string;
  steamAppId?: string;
  alreadyAdded: boolean;
  detection: UnityDetectionResult;
  recoveredRuntimeConfig?: Partial<GameRuntimeConfig>;
}

const SKIP_SCAN_DIRS = new Set([
  'bepinex',
  'monobleedingedge',
  'mono',
  'dotnet',
  'il2cpp_data',
  'streamingassets',
  'resources',
  'plugins',
  'node_modules',
  '.git',
  '$recycle.bin',
  'system volume information',
  'windows',
  'programdata',
  'appdata',
  'temp',
  'tmp',
  'cache',
  'logs',
  'saved',
  'engine',
  'content',
  'paks',
  '_commonredist',
  'commonredist',
  'redist',
  'directx',
  'vcredist',
  '__pycache__',
]);

/**
 * Resolves the persistent UniTransData directory.
 * - Default (both packaged & dev): %APPDATA%\UniTrans Studio\UniTransData so games,
 *   settings, translations, ES3 keys, backups, and cached runtimes survive EVERY version update.
 * - Explicit USB portable opt-in: create an empty file named "portable.mode" next to the .exe
 *   to keep UniTransData next to the executable instead.
 */
export function resolvePersistentDataDir(opts: ResolveDataDirOptions): ResolvedDataDir {
  const productFolder = opts.productFolderName || 'UniTrans Studio';

  // Explicit USB portable opt-in via "portable.mode" marker file next to the executable
  if (opts.isPackaged && opts.portableBaseDir) {
    const marker = path.join(opts.portableBaseDir, 'portable.mode');
    if (fs.existsSync(marker)) {
      const portableData = path.join(opts.portableBaseDir, 'UniTransData');
      try {
        fs.mkdirSync(portableData, { recursive: true });
        return { dataDir: path.resolve(portableData), mode: 'portable' };
      } catch {
        // Fall through to persistent AppData if exe folder is read-only
      }
    }
  }

  // Primary persistent location shared across all versions (v1.8+, Portable, Unpacked, Dev)
  if (opts.appDataDir) {
    const persistentData = path.join(opts.appDataDir, productFolder, 'UniTransData');
    try {
      fs.mkdirSync(persistentData, { recursive: true });
      return { dataDir: path.resolve(persistentData), mode: 'persistent' };
    } catch {
      // Fall through to local fallback
    }
  }

  // Last-resort fallback
  if (opts.portableBaseDir) {
    const fallbackPortable = path.join(opts.portableBaseDir, 'UniTransData');
    fs.mkdirSync(fallbackPortable, { recursive: true });
    return { dataDir: path.resolve(fallbackPortable), mode: 'portable' };
  }

  const fallbackRepo = path.join(opts.repoRoot || process.cwd(), 'data');
  fs.mkdirSync(fallbackRepo, { recursive: true });
  return { dataDir: path.resolve(fallbackRepo), mode: 'portable' };
}

/**
 * Builds the ordered list of legacy UniTransData directories that older versions (< v1.8.0)
 * may have written to, excluding the active targetDataDir.
 */
export function collectLegacyDataDirs(
  targetDataDir: string,
  opts: {
    appDataDir?: string;
    portableBaseDir?: string;
    exeDir?: string;
    repoRoot?: string;
  }
): string[] {
  const targetNorm = path.resolve(targetDataDir).toLowerCase();
  const seen = new Set<string>([targetNorm]);
  const candidates: string[] = [];

  const push = (dir?: string) => {
    if (!dir) return;
    const resolved = path.resolve(dir);
    const key = resolved.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    if (fs.existsSync(resolved)) {
      candidates.push(resolved);
    }
  };

  if (opts.portableBaseDir) push(path.join(opts.portableBaseDir, 'UniTransData'));
  if (opts.exeDir) push(path.join(opts.exeDir, 'UniTransData'));
  if (opts.appDataDir) push(path.join(opts.appDataDir, 'unitrans-desktop', 'UniTransData'));
  if (opts.repoRoot) push(path.join(opts.repoRoot, 'data'));

  return candidates;
}

function copyMissingFilesRecursive(srcDir: string, destDir: string): number {
  let copied = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(srcDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copied += copyMissingFilesRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      if (!fs.existsSync(destPath)) {
        try {
          fs.copyFileSync(srcPath, destPath);
          copied++;
        } catch {
          // ignore locked/unreadable file
        }
      }
    }
  }
  return copied;
}

/**
 * Non-destructively merges games.json, settings.json, profiles/, and cached runtimes/
 * from legacy UniTransData folders into the persistent targetDataDir.
 * Existing entries/files in targetDataDir are NEVER overwritten.
 */
export function migrateLegacyDataDirs(
  targetDataDir: string,
  legacyDirs: string[]
): MigrationSummary {
  const summary: MigrationSummary = {
    migratedGames: 0,
    migratedProfiles: 0,
    migratedSettings: false,
    migratedRuntimes: 0,
    sources: [],
  };

  const targetRoot = path.resolve(targetDataDir);
  const targetNorm = targetRoot.toLowerCase();
  fs.mkdirSync(path.join(targetRoot, 'profiles'), { recursive: true });
  fs.mkdirSync(path.join(targetRoot, 'runtimes'), { recursive: true });

  const targetGamesPath = path.join(targetRoot, 'games.json');
  const targetSettingsPath = path.join(targetRoot, 'settings.json');

  let mergedGames: UnityGameProfile[] = [];
  if (fs.existsSync(targetGamesPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(targetGamesPath, 'utf-8'));
      if (Array.isArray(parsed)) mergedGames = parsed;
    } catch {
      mergedGames = [];
    }
  }
  const seenExe = new Set(
    mergedGames
      .filter((g) => typeof g?.exePath === 'string')
      .map((g) => path.resolve(g.exePath).toLowerCase())
  );
  const seenIds = new Set(mergedGames.filter((g) => g?.id).map((g) => g.id));

  for (const rawLegacy of legacyDirs) {
    if (!rawLegacy) continue;
    const legacyRoot = path.resolve(rawLegacy);
    if (legacyRoot.toLowerCase() === targetNorm || !fs.existsSync(legacyRoot)) continue;

    let touchedThisSource = false;

    // 1. Merge games.json (deduplicated by exePath & id)
    const legacyGamesPath = path.join(legacyRoot, 'games.json');
    if (fs.existsSync(legacyGamesPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(legacyGamesPath, 'utf-8'));
        if (Array.isArray(parsed)) {
          for (const g of parsed as UnityGameProfile[]) {
            if (!g || typeof g.exePath !== 'string' || !g.exePath.trim()) continue;
            const exeKey = path.resolve(g.exePath).toLowerCase();
            if (seenExe.has(exeKey) || (g.id && seenIds.has(g.id))) continue;
            seenExe.add(exeKey);
            if (g.id) seenIds.add(g.id);
            mergedGames.push(g);
            summary.migratedGames++;
            touchedThisSource = true;
          }
        }
      } catch {
        // ignore corrupted legacy games.json
      }
    }

    // 2. Copy settings.json only if target doesn't have one yet
    const legacySettingsPath = path.join(legacyRoot, 'settings.json');
    if (!fs.existsSync(targetSettingsPath) && fs.existsSync(legacySettingsPath)) {
      try {
        fs.copyFileSync(legacySettingsPath, targetSettingsPath);
        summary.migratedSettings = true;
        touchedThisSource = true;
      } catch {
        // ignore
      }
    }

    // 3. Copy missing per-game profile files (translations, glossary, ES3 keys, backups)
    const legacyProfilesDir = path.join(legacyRoot, 'profiles');
    if (fs.existsSync(legacyProfilesDir)) {
      try {
        const subdirs = fs.readdirSync(legacyProfilesDir, { withFileTypes: true });
        for (const sub of subdirs) {
          if (!sub.isDirectory()) continue;
          const copied = copyMissingFilesRecursive(
            path.join(legacyProfilesDir, sub.name),
            path.join(targetRoot, 'profiles', sub.name)
          );
          if (copied > 0) {
            summary.migratedProfiles++;
            touchedThisSource = true;
          }
        }
      } catch {
        // ignore
      }
    }

    // 4. Copy cached BepInEx runtime ZIPs so users don't have to re-download
    const legacyRuntimesDir = path.join(legacyRoot, 'runtimes');
    if (fs.existsSync(legacyRuntimesDir)) {
      try {
        const files = fs.readdirSync(legacyRuntimesDir, { withFileTypes: true });
        for (const f of files) {
          if (!f.isFile() || !f.name.toLowerCase().endsWith('.zip')) continue;
          const destZip = path.join(targetRoot, 'runtimes', f.name);
          if (!fs.existsSync(destZip)) {
            fs.copyFileSync(path.join(legacyRuntimesDir, f.name), destZip);
            summary.migratedRuntimes++;
            touchedThisSource = true;
          }
        }
      } catch {
        // ignore
      }
    }

    if (touchedThisSource) {
      summary.sources.push(legacyRoot);
    }
  }

  if (summary.migratedGames > 0) {
    fs.writeFileSync(targetGamesPath, JSON.stringify(mergedGames, null, 2), 'utf-8');
  }

  return summary;
}

function readRecoveredRuntimeConfig(gameDir: string): Partial<GameRuntimeConfig> | undefined {
  const cfgPath = path.join(gameDir, 'BepInEx', 'plugins', 'UniTrans', 'unitrans_runtime.json');
  if (!fs.existsSync(cfgPath)) return undefined;
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
    const recovered: Partial<GameRuntimeConfig> = {};
    if (typeof raw.sourceLang === 'string') recovered.sourceLang = raw.sourceLang;
    if (typeof raw.targetLang === 'string') recovered.targetLang = raw.targetLang;
    if (typeof raw.translateNonJapanese === 'boolean') recovered.translateNonJapanese = raw.translateNonJapanese;
    if (typeof raw.translationEnabled === 'boolean') recovered.translationEnabled = raw.translationEnabled;
    if (typeof raw.autoResizeUi === 'boolean') recovered.autoResizeUi = raw.autoResizeUi;
    if (typeof raw.forceFontOverride === 'boolean') recovered.forceFontOverride = raw.forceFontOverride;
    if (typeof raw.unmosaicEnabled === 'boolean') recovered.unmosaicEnabled = raw.unmosaicEnabled;
    if (typeof raw.fontOverrideName === 'string') recovered.fontOverrideName = raw.fontOverrideName;
    if (typeof raw.fontScale === 'number' && raw.fontScale > 0) recovered.fontScale = raw.fontScale;
    return recovered;
  } catch {
    return undefined;
  }
}

function hasUniTransHookMarker(dirPath: string): boolean {
  if (fs.existsSync(path.join(dirPath, 'unitrans_manifest.json'))) return true;
  if (fs.existsSync(path.join(dirPath, 'BepInEx', 'plugins', 'UniTrans', 'unitrans_runtime.json'))) return true;
  if (fs.existsSync(path.join(dirPath, 'BepInEx', 'plugins', 'UniTrans', 'UniTrans.Mono.dll'))) return true;
  if (fs.existsSync(path.join(dirPath, 'BepInEx', 'plugins', 'UniTrans', 'UniTrans.IL2CPP.dll'))) return true;
  return false;
}

/**
 * Recursively scans a folder (up to maxDepth, read-only) for Unity games that were previously
 * hooked by UniTrans Studio (identified by unitrans_manifest.json or BepInEx/plugins/UniTrans/).
 * Recovers saved runtime settings from unitrans_runtime.json and Steam metadata if applicable.
 */
export function scanHookedGamesInDir(
  rootDir: string,
  existingExePaths: Set<string> = new Set(),
  maxDepth = 4
): HookedGameCandidate[] {
  if (!rootDir || !fs.existsSync(rootDir)) return [];

  const results: HookedGameCandidate[] = [];
  const seenExes = new Set<string>();
  const normalizedExisting = new Set(
    Array.from(existingExePaths).map((p) => path.resolve(p).toLowerCase())
  );

  const walk = (dir: string, depth: number) => {
    if (hasUniTransHookMarker(dir)) {
      const det = findUnityExeInGameDir(dir);
      if (det && det.isUnity) {
        const exeKey = path.resolve(det.exePath).toLowerCase();
        if (!seenExes.has(exeKey)) {
          seenExes.add(exeKey);
          const steamMeta = detectSteamMetaForExe(det.exePath);
          results.push({
            exePath: det.exePath,
            gameDir: det.gameDir,
            name: steamMeta?.name?.trim() || det.gameName,
            steamAppId: steamMeta?.appId || undefined,
            alreadyAdded: normalizedExisting.has(exeKey),
            detection: det,
            recoveredRuntimeConfig: readRecoveredRuntimeConfig(dir),
          });
        }
      }
      // Do not descend into subfolders of an already matched game folder
      return;
    }

    if (depth >= maxDepth) return;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const lower = entry.name.toLowerCase();
      if (lower.endsWith('_data') || SKIP_SCAN_DIRS.has(lower) || entry.name.startsWith('.')) {
        continue;
      }
      walk(path.join(dir, entry.name), depth + 1);
    }
  };

  walk(path.resolve(rootDir), 0);
  results.sort((a, b) => a.name.localeCompare(b.name));
  return results;
}
