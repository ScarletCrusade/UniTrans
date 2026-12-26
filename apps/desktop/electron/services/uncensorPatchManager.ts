import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import AdmZip from 'adm-zip';
import { UncensorPatchSummary, UnityGameProfile } from '../../shared/types';
import { ProfileStore } from './profileStore';

interface PatchEntryRecord {
  destRelPath: string; // POSIX relative path inside gameDir
  existedBefore: boolean;
  backupFile?: string;
}

interface PatchManifestRecord extends UncensorPatchSummary {
  entries: PatchEntryRecord[];
}

interface CandidateFile {
  relPath: string; // normalized POSIX relative path inside archive/folder
  readBuffer: () => Buffer;
}

const DATA_SUBDIRS = new Set(['streamingassets', 'managed', 'resources', 'il2cpp_data', 'plugins']);

const GENERIC_LIBRARY_DIR_NAMES = new Set([
  'common',
  'steamapps',
  'games',
  'game',
  'downloads',
  'desktop',
  'documents',
  'users',
  'program files',
  'program files (x86)',
  'r18',
  'vn',
  'visual novels',
  'eroge',
  'galgame',
  'unity',
]);

const GENERIC_BUILD_SUBDIR_NAMES = new Set([
  'win',
  'win64',
  'win32',
  'windows',
  'game',
  'bin',
  'build',
  'release',
  'x64',
  'x86',
  '64bit',
  '32bit',
  'pc',
]);

function normalizeFolderToken(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff]+/g, '');
}

function looksLikeSeparateGameDir(dirPath: string): boolean {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const e of entries) {
    const lower = e.name.toLowerCase();
    if (e.isDirectory()) {
      if (lower.endsWith('_data') || lower === 'content' || lower === 'www' || lower === 'renpy' || lower === 'engine') {
        return true;
      }
    } else if (e.isFile()) {
      if (lower === 'unityplayer.dll' || lower === 'gameassembly.dll' || lower === 'nw.dll' || lower === 'game.rgss3a') {
        return true;
      }
      if (lower.endsWith('.exe') && !/(uncensor|mosaic|patch|mod|crack|cheat|unins|setup|redist|crash)/i.test(lower)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Resolves the best starting directory for "Install Patch (.zip / File)" and "Patch Folder" dialogs
 * for a given Unity game:
 * - Always stays inside THIS specific Unity game's own root directory (never jumping up into a
 *   multi-game collection folder like D:\Games or steamapps\common that holds other/non-Unity games).
 * - If the game executable lives inside a dedicated single-game wrapper folder (e.g.
 *   "D:\Games\SampleGame\SampleGame\SampleGame.exe"), opens that game's own outer wrapper folder
 *   ("D:\Games\SampleGame") so sibling patch archives/folders right beside the build are immediately visible.
 */
export function resolveGamePatchBrowseDir(gameDir: string | undefined, fallbackDir: string): string {
  if (!gameDir || !fs.existsSync(gameDir)) {
    return fallbackDir;
  }

  const resolvedGameDir = path.resolve(gameDir);
  const parentDir = path.dirname(resolvedGameDir);

  // Never ascend to filesystem root or generic/multi-game library folders
  if (!parentDir || parentDir === resolvedGameDir || !fs.existsSync(parentDir)) {
    return resolvedGameDir;
  }
  const parentBase = path.basename(parentDir);
  const gameBase = path.basename(resolvedGameDir);
  if (GENERIC_LIBRARY_DIR_NAMES.has(parentBase.toLowerCase())) {
    return resolvedGameDir;
  }

  let parentEntries: fs.Dirent[];
  try {
    parentEntries = fs.readdirSync(parentDir, { withFileTypes: true });
  } catch {
    return resolvedGameDir;
  }

  const siblingDirs = parentEntries.filter(
    (e) => e.isDirectory() && e.name.toLowerCase() !== gameBase.toLowerCase() && !e.name.startsWith('.')
  );

  // A multi-game collection folder has several sibling directories or sibling game folders
  if (siblingDirs.length > 2) {
    return resolvedGameDir;
  }
  for (const sib of siblingDirs) {
    if (looksLikeSeparateGameDir(path.join(parentDir, sib.name))) {
      return resolvedGameDir;
    }
  }

  const normParent = normalizeFolderToken(parentBase);
  const normGame = normalizeFolderToken(gameBase);
  const nameMatchesWrapper =
    normParent.length >= 2 &&
    normGame.length >= 2 &&
    (normParent === normGame || normParent.includes(normGame) || normGame.includes(normParent));
  const isBuildSubdir = GENERIC_BUILD_SUBDIR_NAMES.has(gameBase.toLowerCase());
  const hasPatchFilesInParent = parentEntries.some(
    (e) => e.isFile() && (/\.(zip|dll|assets|bundle|unity3d)$/i.test(e.name) || /(uncensor|mosaic|patch|mod)/i.test(e.name))
  );

  if (nameMatchesWrapper || isBuildSubdir || hasPatchFilesInParent) {
    return parentDir;
  }

  return resolvedGameDir;
}

function toPosix(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\/+/, '');
}

function isSafeRelativePath(rel: string): boolean {
  if (!rel || rel.includes('\0')) return false;
  if (/^[a-zA-Z]:/.test(rel) || rel.startsWith('/') || rel.startsWith('\\')) return false;
  const parts = toPosix(rel).split('/');
  return parts.every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

function resolveInsideDir(baseDir: string, relPosix: string): string {
  const root = path.resolve(baseDir);
  const full = path.resolve(root, ...relPosix.split('/'));
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (full !== root && !full.startsWith(rootWithSep)) {
    throw new Error(`Unsafe target path rejected: ${relPosix}`);
  }
  return full;
}

/**
 * Computes smart target relative paths inside gameDir for community Unity uncensor patches:
 * - Unwraps up to 2 redundant wrapper folders inside .zip/folders (e.g. "Game_Uncensor_v1/Game_Data/...")
 * - Aligns <Game>_Data, StreamingAssets, Managed, Resources, and BepInEx automatically
 * - Aligns loose root .assets/.resource/.bundle files that match existing files in dataDir
 * - Places standalone BepInEx plugin .dll files cleanly inside BepInEx/plugins/UniTrans_UncensorPatch/
 */
export function resolvePatchTargetRelPaths(
  rawRelPaths: string[],
  gameDir: string,
  dataDir: string
): Map<string, string> {
  const cleaned = rawRelPaths
    .map((p) => ({ orig: p, rel: toPosix(p).replace(/\/+$/, '') }))
    .filter((item) => item.rel.length > 0 && isSafeRelativePath(item.rel));

  const dataDirName = dataDir ? path.basename(dataDir) : '';
  const dataDirNameLower = dataDirName.toLowerCase();
  const dataDirRelFromGame =
    dataDir && path.resolve(dataDir).toLowerCase().startsWith(path.resolve(gameDir).toLowerCase() + path.sep)
      ? toPosix(path.relative(gameDir, dataDir))
      : dataDirName;

  // Strip up to 2 single-folder wrappers when the wrapper isn't a real Unity root folder
  let working = cleaned.map((c) => ({ orig: c.orig, rel: c.rel }));
  for (let unwrap = 0; unwrap < 2 && working.length > 0; unwrap++) {
    const firstSegs = working.map((w) => w.rel.split('/')[0]);
    const allHaveSub = working.every((w) => w.rel.includes('/'));
    if (!allHaveSub) break;

    const first = firstSegs[0];
    const firstLower = first.toLowerCase();
    const allSameRoot = firstSegs.every((s) => s.toLowerCase() === firstLower);
    if (!allSameRoot) break;

    const isKnownUnityRoot =
      firstLower === 'bepinex' ||
      firstLower === dataDirNameLower ||
      firstLower.endsWith('_data') ||
      DATA_SUBDIRS.has(firstLower) ||
      fs.existsSync(path.join(gameDir, first));
    if (isKnownUnityRoot) break;

    working = working.map((w) => ({
      orig: w.orig,
      rel: w.rel.slice(first.length + 1),
    }));
  }

  const mapping = new Map<string, string>();
  for (const item of working) {
    const segs = item.rel.split('/');
    const top = segs[0];
    const topLower = top.toLowerCase();
    let destRel = item.rel;

    if (topLower === 'bepinex') {
      destRel = item.rel;
    } else if (dataDirNameLower && topLower === dataDirNameLower) {
      destRel = dataDirRelFromGame ? `${dataDirRelFromGame}/${segs.slice(1).join('/')}` : item.rel;
    } else if (dataDirRelFromGame && topLower.endsWith('_data') && segs.length > 1) {
      // Patch named SlightlyDifferent_Data/... -> align to actual <Game>_Data/
      destRel = `${dataDirRelFromGame}/${segs.slice(1).join('/')}`;
    } else if (dataDirRelFromGame && DATA_SUBDIRS.has(topLower) && !fs.existsSync(path.join(gameDir, top))) {
      destRel = `${dataDirRelFromGame}/${item.rel}`;
    } else if (segs.length === 1) {
      // Single loose file at root
      const fileName = segs[0];
      const ext = path.extname(fileName).toLowerCase();
      if (dataDir && fs.existsSync(path.join(dataDir, fileName)) && !fs.existsSync(path.join(gameDir, fileName))) {
        destRel = `${dataDirRelFromGame}/${fileName}`;
      } else if (
        ext === '.dll' &&
        !fs.existsSync(path.join(gameDir, fileName)) &&
        !(dataDir && fs.existsSync(path.join(dataDir, 'Managed', fileName)))
      ) {
        destRel = `BepInEx/plugins/UniTrans_UncensorPatch/${fileName}`;
      } else if (dataDir && fs.existsSync(path.join(dataDir, 'Managed', fileName))) {
        destRel = `${dataDirRelFromGame}/Managed/${fileName}`;
      }
    }

    if (isSafeRelativePath(destRel)) {
      mapping.set(item.orig, toPosix(destRel));
    }
  }

  return mapping;
}

/**
 * Manages installation & clean LIFO restoration of external Unity Uncensor Patch packages
 * (.zip archives, folders, or single files), automatically backing up every overwritten
 * original game file so the game can be restored 100% byte-for-byte at any time.
 */
export class UncensorPatchManager {
  constructor(private readonly store: ProfileStore) {}

  private getPatchesDir(gameId: string): string {
    const dir = path.join(this.store.getGameProfileDir(gameId), 'uncensor_patches');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private getManifestPath(gameId: string): string {
    return path.join(this.getPatchesDir(gameId), 'manifest.json');
  }

  private loadManifests(gameId: string): PatchManifestRecord[] {
    const file = this.getManifestPath(gameId);
    if (!fs.existsSync(file)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private saveManifests(gameId: string, list: PatchManifestRecord[]): void {
    const file = this.getManifestPath(gameId);
    fs.writeFileSync(file, JSON.stringify(list, null, 2), 'utf-8');
  }

  public listPatches(gameId: string): UncensorPatchSummary[] {
    return this.loadManifests(gameId).map(({ id, patchName, installedAt, totalFiles, overwrittenCount, addedCount }) => ({
      id,
      patchName,
      installedAt,
      totalFiles,
      overwrittenCount,
      addedCount,
    }));
  }

  public installFromSource(game: UnityGameProfile, sourcePath: string): UncensorPatchSummary {
    if (!sourcePath || !fs.existsSync(sourcePath)) {
      throw new Error(`Không tìm thấy file hoặc thư mục patch: ${sourcePath}`);
    }
    if (!game.gameDir || !fs.existsSync(game.gameDir)) {
      throw new Error(`Không tìm thấy thư mục game: ${game.gameDir}`);
    }

    const stat = fs.statSync(sourcePath);
    const patchName = path.basename(sourcePath);
    const candidates: CandidateFile[] = [];

    if (stat.isDirectory()) {
      const resolvedSrc = path.resolve(sourcePath).toLowerCase();
      const resolvedGame = path.resolve(game.gameDir).toLowerCase();
      const srcWithSep = resolvedSrc.endsWith(path.sep) ? resolvedSrc : resolvedSrc + path.sep;
      if (resolvedSrc === resolvedGame || resolvedGame.startsWith(srcWithSep)) {
        throw new Error(
          'Thư mục đã chọn đang chứa chính game gốc! Hãy chọn đúng thư mục riêng của gói Patch Uncensor (đã giải nén) hoặc dùng nút "Cài Patch (.zip / File)" để chọn file .zip.'
        );
      }

      const walk = (dir: string, relBase: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
          if (entry.isDirectory()) {
            if (entry.name.toLowerCase() === '__macosx') continue;
            walk(full, rel);
          } else if (entry.isFile()) {
            if (entry.name.toLowerCase() === 'thumbs.db' || entry.name === '.DS_Store') continue;
            candidates.push({ relPath: rel, readBuffer: () => fs.readFileSync(full) });
          }
        }
      };
      walk(sourcePath, '');
    } else if (sourcePath.toLowerCase().endsWith('.zip')) {
      const zip = new AdmZip(sourcePath);
      for (const entry of zip.getEntries()) {
        if (entry.isDirectory) continue;
        const norm = toPosix(entry.entryName);
        if (!norm || norm.toLowerCase().startsWith('__macosx/') || norm.endsWith('/.DS_Store')) continue;
        candidates.push({ relPath: norm, readBuffer: () => entry.getData() });
      }
    } else {
      // Single loose patch file (.dll, .assets, .bundle, .unity3d, etc.)
      candidates.push({
        relPath: path.basename(sourcePath),
        readBuffer: () => fs.readFileSync(sourcePath),
      });
    }

    if (candidates.length === 0) {
      throw new Error('Gói patch đã chọn không chứa file nào hợp lệ.');
    }

    const targetMap = resolvePatchTargetRelPaths(
      candidates.map((c) => c.relPath),
      game.gameDir,
      game.dataDir
    );

    if (targetMap.size === 0) {
      throw new Error('Không có đường dẫn file hợp lệ trong gói patch.');
    }

    const patchId = `patch_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const patchBackupDir = path.join(this.getPatchesDir(game.id), patchId, 'backup');
    fs.mkdirSync(patchBackupDir, { recursive: true });

    const records: PatchEntryRecord[] = [];
    let overwrittenCount = 0;
    let addedCount = 0;
    let backupSeq = 0;

    try {
      for (const cand of candidates) {
        const destRel = targetMap.get(cand.relPath);
        if (!destRel) continue;
        const destFull = resolveInsideDir(game.gameDir, destRel);
        const existedBefore = fs.existsSync(destFull);
        let backupFile: string | undefined;

        if (existedBefore) {
          backupFile = `orig_${backupSeq++}.bak`;
          fs.copyFileSync(destFull, path.join(patchBackupDir, backupFile));
          overwrittenCount++;
        } else {
          addedCount++;
        }

        fs.mkdirSync(path.dirname(destFull), { recursive: true });
        fs.writeFileSync(destFull, cand.readBuffer());
        records.push({ destRelPath: destRel, existedBefore, backupFile });
      }
    } catch (err) {
      // Roll back partially applied files on failure!
      this.rollbackEntries(game.gameDir, patchBackupDir, records);
      fs.rmSync(path.join(this.getPatchesDir(game.id), patchId), { recursive: true, force: true });
      throw err;
    }

    const manifestRecord: PatchManifestRecord = {
      id: patchId,
      patchName,
      installedAt: new Date().toISOString(),
      totalFiles: records.length,
      overwrittenCount,
      addedCount,
      entries: records,
    };

    const manifests = this.loadManifests(game.id);
    manifests.push(manifestRecord);
    this.saveManifests(game.id, manifests);

    return {
      id: manifestRecord.id,
      patchName: manifestRecord.patchName,
      installedAt: manifestRecord.installedAt,
      totalFiles: manifestRecord.totalFiles,
      overwrittenCount: manifestRecord.overwrittenCount,
      addedCount: manifestRecord.addedCount,
    };
  }

  /**
   * Cleanly restores ALL installed external uncensor patches in reverse LIFO order
   * so original overwritten files return byte-for-byte and added patch files are removed.
   */
  public restoreAllPatches(game: UnityGameProfile): { restoredFiles: number; removedFiles: number; patchesRemoved: number } {
    const manifests = this.loadManifests(game.id);
    if (manifests.length === 0) {
      return { restoredFiles: 0, removedFiles: 0, patchesRemoved: 0 };
    }

    let restoredFiles = 0;
    let removedFiles = 0;

    // Reverse LIFO order ensures stacked patches overwriting the same file restore original bytes accurately!
    for (let i = manifests.length - 1; i >= 0; i--) {
      const m = manifests[i];
      const backupDir = path.join(this.getPatchesDir(game.id), m.id, 'backup');
      const res = this.rollbackEntries(game.gameDir, backupDir, m.entries);
      restoredFiles += res.restored;
      removedFiles += res.removed;
      fs.rmSync(path.join(this.getPatchesDir(game.id), m.id), { recursive: true, force: true });
    }

    this.saveManifests(game.id, []);
    return { restoredFiles, removedFiles, patchesRemoved: manifests.length };
  }

  private rollbackEntries(
    gameDir: string,
    backupDir: string,
    entries: PatchEntryRecord[]
  ): { restored: number; removed: number } {
    let restored = 0;
    let removed = 0;
    const gameRoot = path.resolve(gameDir);

    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      try {
        const destFull = resolveInsideDir(gameRoot, entry.destRelPath);
        if (entry.existedBefore && entry.backupFile) {
          const bakPath = path.join(backupDir, entry.backupFile);
          if (fs.existsSync(bakPath)) {
            fs.mkdirSync(path.dirname(destFull), { recursive: true });
            fs.copyFileSync(bakPath, destFull);
            restored++;
          }
        } else {
          if (fs.existsSync(destFull)) {
            fs.rmSync(destFull, { force: true });
            removed++;
          }
          // Prune empty parent folders created by the patch (never pruning gameDir itself)
          let cur = path.dirname(destFull);
          while (cur.length > gameRoot.length && cur.startsWith(gameRoot + path.sep)) {
            try {
              if (fs.readdirSync(cur).length === 0) {
                fs.rmdirSync(cur);
                cur = path.dirname(cur);
              } else {
                break;
              }
            } catch {
              break;
            }
          }
        }
      } catch {
        // best-effort continue restoring remaining entries
      }
    }

    return { restored, removed };
  }
}
