import fs from 'fs';
import path from 'path';
import os from 'os';
import { CpuArch, UnityBackend, UnityDetectionResult } from '../../shared/types';

/**
 * Inspects a Windows PE executable header to reliably detect 64-bit (x64) vs 32-bit (x86).
 */
export function detectPeArch(exePath: string): CpuArch {
  try {
    const fd = fs.openSync(exePath, 'r');
    try {
      const dosBuf = Buffer.alloc(64);
      fs.readSync(fd, dosBuf, 0, 64, 0);
      if (dosBuf.readUInt16LE(0) !== 0x5a4d) return 'unknown'; // "MZ"
      const peOffset = dosBuf.readUInt32LE(60);

      const peBuf = Buffer.alloc(6);
      fs.readSync(fd, peBuf, 0, 6, peOffset);
      if (peBuf.toString('ascii', 0, 4) !== 'PE\0\0') return 'unknown';
      const machine = peBuf.readUInt16LE(4);
      if (machine === 0x8664 || machine === 0xaa64) return 'x64';
      if (machine === 0x014c) return 'x86';
      return 'unknown';
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return 'unknown';
  }
}

/**
 * Extracts Unity engine version string from globalgamemanagers / data.unity3d / mainData header.
 */
export function detectUnityVersion(dataDir: string): string {
  const candidates = [
    path.join(dataDir, 'globalgamemanagers'),
    path.join(dataDir, 'data.unity3d'),
    path.join(dataDir, 'mainData'),
    path.join(dataDir, 'level0'),
  ];

  const versionRegex = /(?:20\d{2}|6000|5)\.\d+\.\d+[a-z]\d+/;
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const fd = fs.openSync(file, 'r');
      try {
        const buf = Buffer.alloc(4096);
        const bytesRead = fs.readSync(fd, buf, 0, 4096, 0);
        const text = buf.toString('latin1', 0, bytesRead);
        const match = text.match(versionRegex);
        if (match) return match[0];
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      // ignore
    }
  }
  return 'Unknown';
}

/**
 * Reads Unity's <Game>_Data/app.info file (line 1 = CompanyName, line 2 = ProductName)
 * to resolve AppData/LocalLow save path and Windows Registry PlayerPrefs key even offline.
 */
export function readUnityAppInfo(dataDir: string): { companyName: string; productName: string } {
  const appInfoPath = path.join(dataDir, 'app.info');
  if (!fs.existsSync(appInfoPath)) return { companyName: '', productName: '' };
  try {
    const lines = fs
      .readFileSync(appInfoPath, 'utf-8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    return {
      companyName: lines[0] ?? '',
      productName: lines[1] ?? '',
    };
  } catch {
    return { companyName: '', productName: '' };
  }
}

/**
 * Checks whether a Unity IL2CPP game's global-metadata.dat is encrypted/obfuscated on disk.
 * Standard unencrypted Unity IL2CPP metadata ALWAYS starts with little-endian magic 0xFAB11BAF
 * (bytes AF 1B B1 FA) and a valid metadata format version (16..64).
 */
export function detectEncryptedIl2CppMetadata(dataDir: string): boolean {
  if (!dataDir) return false;
  const metaPath = path.join(dataDir, 'il2cpp_data', 'Metadata', 'global-metadata.dat');
  if (!fs.existsSync(metaPath)) return false;
  try {
    const fd = fs.openSync(metaPath, 'r');
    try {
      const buf = Buffer.alloc(8);
      const bytesRead = fs.readSync(fd, buf, 0, 8, 0);
      if (bytesRead < 8) return true;
      const magic = buf.readUInt32LE(0);
      const version = buf.readInt32LE(4);
      // Standard Unity IL2CPP magic is 0xFAB11BAF; any other header means encrypted/obfuscated metadata
      if (magic !== 0xfab11baf) return true;
      if (version < 16 || version > 64) return true;
      return false;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

export function detectUnityGame(exePath: string): UnityDetectionResult {
  const normalizedExe = path.resolve(exePath);
  const gameDir = path.dirname(normalizedExe);
  const exeBase = path.basename(normalizedExe, path.extname(normalizedExe));
  const notes: string[] = [];

  // Locate <Game>_Data directory
  let dataDir = path.join(gameDir, `${exeBase}_Data`);
  if (!fs.existsSync(dataDir)) {
    // Fallback: look for any *_Data folder in gameDir
    try {
      const dirs = fs.readdirSync(gameDir, { withFileTypes: true });
      const found = dirs.find((d) => d.isDirectory() && d.name.endsWith('_Data'));
      if (found) dataDir = path.join(gameDir, found.name);
    } catch {
      // ignore
    }
  }

  const hasDataDir = fs.existsSync(dataDir);
  const hasUnityPlayer = fs.existsSync(path.join(gameDir, 'UnityPlayer.dll'));
  const hasGameAssembly = fs.existsSync(path.join(gameDir, 'GameAssembly.dll'));
  const hasIl2CppMeta =
    hasDataDir && fs.existsSync(path.join(dataDir, 'il2cpp_data', 'Metadata', 'global-metadata.dat'));
  const hasManagedDir = hasDataDir && fs.existsSync(path.join(dataDir, 'Managed'));
  const hasMonoEdge = fs.existsSync(path.join(gameDir, 'MonoBleedingEdge'));
  const hasMonoLegacy = fs.existsSync(path.join(gameDir, 'Mono'));

  const isUnity = hasDataDir || hasUnityPlayer || hasGameAssembly;
  let backend: UnityBackend = 'unknown';

  if (hasGameAssembly || hasIl2CppMeta) {
    backend = 'il2cpp';
    notes.push('Phát hiện Unity IL2CPP (GameAssembly.dll) — sẽ sử dụng BepInEx 6 IL2CPP + UniTrans.IL2CPP.');
  } else if (hasManagedDir || hasMonoEdge || hasMonoLegacy) {
    backend = 'mono';
    notes.push('Phát hiện Unity Mono (Managed Assemblies) — sẽ sử dụng BepInEx 5 Mono + UniTrans.Mono.');
  } else if (isUnity) {
    notes.push('Phát hiện thư mục Unity nhưng chưa xác định rõ Mono/IL2CPP.');
  } else {
    notes.push('Không tìm thấy dấu hiệu UnityPlayer.dll hoặc *_Data. Hãy chọn đúng file .exe chính của game Unity.');
  }

  const arch = detectPeArch(normalizedExe);
  const unityVersion = hasDataDir ? detectUnityVersion(dataDir) : 'Unknown';
  const appInfo = hasDataDir ? readUnityAppInfo(dataDir) : { companyName: '', productName: '' };

  const localLow = path.join(os.homedir(), 'AppData', 'LocalLow');
  const estimatedSaveDir =
    appInfo.companyName && appInfo.productName
      ? path.join(localLow, appInfo.companyName, appInfo.productName)
      : '';

  const bepInExDir = path.join(gameDir, 'BepInEx');
  const hasExistingBepInEx = fs.existsSync(bepInExDir);
  const hasUniTransPlugin =
    fs.existsSync(path.join(bepInExDir, 'plugins', 'UniTrans', 'UniTrans.Mono.dll')) ||
    fs.existsSync(path.join(bepInExDir, 'plugins', 'UniTrans', 'UniTrans.IL2CPP.dll'));

  // Detect XUnity.AutoTranslator conflict (just like MTool!)
  let hasXUnityConflict = false;
  if (hasExistingBepInEx) {
    const pluginsDir = path.join(bepInExDir, 'plugins');
    if (fs.existsSync(pluginsDir)) {
      try {
        const entries = fs.readdirSync(pluginsDir);
        hasXUnityConflict = entries.some((name) =>
          name.toLowerCase().includes('xunity.autotranslator')
        );
      } catch {
        // ignore
      }
    }
  }

  if (hasXUnityConflict) {
    notes.push(
      'Cảnh báo: Game đã cài sẵn XUnity.AutoTranslator! Hai bộ hook dịch chạy song song có thể xung đột. Bạn nên tạm tắt XUnity hoặc tắt phần dịch của 1 bên.'
    );
  }

  const hasEncryptedMetadata = backend === 'il2cpp' && hasDataDir ? detectEncryptedIl2CppMetadata(dataDir) : false;

  if (hasEncryptedMetadata) {
    notes.push(
      'Cảnh báo: File global-metadata.dat của game này đã bị mã hóa (Anti-Mod / Anti-Tamper). BepInEx 6 IL2CPP không thể tạo interop assembly cho game mã hóa metadata.'
    );
  }

  return {
    isUnity,
    exePath: normalizedExe,
    gameDir,
    dataDir: hasDataDir ? dataDir : '',
    gameName: appInfo.productName || exeBase,
    backend,
    arch,
    unityVersion,
    companyName: appInfo.companyName,
    productName: appInfo.productName || exeBase,
    estimatedSaveDir,
    hasExistingBepInEx,
    hasUniTransPlugin,
    hasXUnityConflict,
    hasEncryptedMetadata,
    notes,
  };
}
