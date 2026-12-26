import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { PlayerPrefEntry, SaveBackupInfo, SaveFileInfo, SaveReadResult } from '../../shared/types';
import { ProfileStore } from './profileStore';

const execFileAsync = promisify(execFile);

/**
 * Exact Easy Save 3 (ES3Internal.AESEncryptionAlgorithm) parameters:
 * - First 16 bytes of file = random IV (also used as PBKDF2 salt)
 * - Key derivation: PBKDF2-HMAC-SHA1, 100 iterations, 16-byte key (AES-128-CBC + PKCS7)
 * - Optional GZip compression applied BEFORE encryption (detected via 1F 8B header after decrypt)
 */
export function isPlausibleEs3EncryptedBuffer(buf: Buffer): boolean {
  return buf.length >= 32 && (buf.length - 16) % 16 === 0;
}

export function decryptEs3Buffer(
  raw: Buffer,
  password: string
): { content: string; compressed: boolean } | null {
  if (!isPlausibleEs3EncryptedBuffer(raw) || typeof password !== 'string') {
    return null;
  }
  try {
    const iv = raw.subarray(0, 16);
    const ciphertext = raw.subarray(16);
    const key = crypto.pbkdf2Sync(password, iv, 100, 16, 'sha1');
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    if (decrypted.length === 0) return null;

    let compressed = false;
    let payload = decrypted;
    if (decrypted.length >= 2 && decrypted[0] === 0x1f && decrypted[1] === 0x8b) {
      payload = zlib.gunzipSync(decrypted);
      compressed = true;
    }

    const text = payload.toString('utf-8').replace(/^\uFEFF/, '');
    const trimmed = text.trim();
    if (!trimmed) return null;

    // Easy Save 3 saves are JSON objects/arrays — validating JSON gives near-zero false positives!
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      const parsed = JSON.parse(trimmed);
      return { content: JSON.stringify(parsed, null, 2), compressed };
    }

    // If GZip CRC32 already verified cleanly and content is valid printable UTF-8, accept it too
    if (compressed && !/[\x00-\x08\x0E-\x1F]/.test(trimmed.slice(0, 256))) {
      return { content: text, compressed: true };
    }

    return null;
  } catch {
    return null;
  }
}

export function encryptEs3Buffer(content: string, password: string, compressed: boolean): Buffer {
  const trimmed = content.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    // Validate JSON syntax before encrypting so a typo never corrupts a save file!
    JSON.parse(trimmed);
  }
  const plain = Buffer.from(content, 'utf-8');
  const payload = compressed ? zlib.gzipSync(plain) : plain;
  const iv = crypto.randomBytes(16);
  const key = crypto.pbkdf2Sync(password, iv, 100, 16, 'sha1');
  const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
  return Buffer.concat([iv, cipher.update(payload), cipher.final()]);
}

function readUnityAlignedString(buf: Buffer, offset: number): { value: string; nextOffset: number } | null {
  if (offset < 0 || offset + 4 > buf.length) return null;
  const len = buf.readUInt32LE(offset);
  if (len === 0 || len > 192) return null;
  const strStart = offset + 4;
  const strEnd = strStart + len;
  if (strEnd > buf.length) return null;
  const slice = buf.subarray(strStart, strEnd);
  // Reject binary/control bytes (real ES3 passwords are UTF-8 printable strings)
  for (let i = 0; i < slice.length; i++) {
    const b = slice[i];
    if (b < 0x20 || b === 0x7f) return null;
  }
  const value = slice.toString('utf-8');
  if (value.includes('\uFFFD')) return null;
  const paddedLen = (len + 3) & ~3;
  return { value, nextOffset: strStart + paddedLen };
}

/**
 * Extracts Easy Save 3 password candidates directly from a buffer containing a Unity serialized
 * `ES3Defaults` MonoBehaviour record (4-byte aligned length-prefixed UTF-8 fields).
 */
export function extractEs3CandidatesFromBuffer(
  buf: Buffer,
  sourceName: string
): Array<{ password: string; source: string; saveFile?: string }> {
  const results: Array<{ password: string; source: string; saveFile?: string }> = [];
  const seen = new Set<string>();
  const marker = Buffer.from([0x0b, 0x00, 0x00, 0x00, ...Buffer.from('ES3Defaults\x00', 'ascii')]);

  const add = (password: string, source: string, saveFile?: string) => {
    if (!password || password.length > 128 || seen.has(password)) return;
    // Ignore obvious Unity assembly/type names
    if (
      password === 'ES3Defaults' ||
      password.startsWith('Assembly-CSharp') ||
      password.startsWith('UnityEngine') ||
      password.endsWith('.dll') ||
      password.endsWith('.es3')
    ) {
      return;
    }
    seen.add(password);
    results.push({ password, source, saveFile });
  };

  let pos = 0;
  while ((pos = buf.indexOf(marker, pos)) !== -1) {
    // Standard Unity ES3Defaults serialized layout right after "\x0B\0\0\0ES3Defaults\0":
    //   [int32 location] [aligned string path (e.g. "SaveFile.es3")] [int32 encryptionType] [int32 compressionType?] [aligned string password]
    const pathRead = readUnityAlignedString(buf, pos + marker.length + 4);
    if (pathRead) {
      // Modern ES3 (has encryptionType + compressionType = 8 bytes before encryptionPassword)
      for (const gap of [8, 4, 12, 0]) {
        const pwRead = readUnityAlignedString(buf, pathRead.nextOffset + gap);
        if (pwRead) {
          add(pwRead.value, `${sourceName} (ES3Defaults)`, pathRead.value);
        }
      }
    }

    // Fallback scan for any aligned strings within 160 bytes after ES3Defaults (covers custom ES3 forks)
    const scanEnd = Math.min(buf.length - 8, pos + marker.length + 160);
    for (let o = pos + marker.length; o < scanEnd; o += 4) {
      const cand = readUnityAlignedString(buf, o);
      if (cand && cand.value.length >= 3 && cand.value.length <= 64) {
        add(cand.value, `${sourceName} (ES3Defaults nearby)`, pathRead?.value);
      }
    }

    pos += marker.length;
  }

  return results;
}

/**
 * Streams Unity metadata asset files (`resources.assets`, `globalgamemanagers.assets`, `sharedassets*.assets`)
 * in 4 MB chunks to extract ES3Defaults encryption password candidates cleanly without high RAM usage.
 */
export function scanGameAssetsForEs3Passwords(
  gameDir: string,
  dataDir?: string
): Array<{ password: string; source: string; saveFile?: string }> {
  let resolvedDataDir = dataDir || '';
  if (!resolvedDataDir && gameDir && fs.existsSync(gameDir)) {
    try {
      const sub = fs.readdirSync(gameDir, { withFileTypes: true }).find((d) => d.isDirectory() && d.name.endsWith('_Data'));
      if (sub) resolvedDataDir = path.join(gameDir, sub.name);
    } catch {
      // ignore
    }
  }
  if (!resolvedDataDir || !fs.existsSync(resolvedDataDir)) return [];

  const targetFiles: string[] = [];
  try {
    const entries = fs.readdirSync(resolvedDataDir, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isFile()) continue;
      const lower = e.name.toLowerCase();
      // Skip giant raw binary resource blobs (.resS / .resource) — ES3Defaults lives in .assets / level files!
      if (lower.endsWith('.ress') || lower.endsWith('.resource')) continue;
      if (
        lower === 'resources.assets' ||
        lower === 'globalgamemanagers.assets' ||
        /^sharedassets\d+\.assets$/.test(lower) ||
        /^level\d+$/.test(lower)
      ) {
        targetFiles.push(path.join(resolvedDataDir, e.name));
      }
    }
  } catch {
    return [];
  }

  // Prioritize resources.assets first (where ES3Defaults almost always lives)
  targetFiles.sort((a, b) => {
    const na = path.basename(a).toLowerCase();
    const nb = path.basename(b).toLowerCase();
    if (na === 'resources.assets') return -1;
    if (nb === 'resources.assets') return 1;
    return na.localeCompare(nb);
  });

  const all: Array<{ password: string; source: string; saveFile?: string }> = [];
  const seen = new Set<string>();
  const CHUNK_SIZE = 4 * 1024 * 1024;
  const OVERLAP = 512;

  for (const filePath of targetFiles) {
    let fd: number | null = null;
    try {
      const stat = fs.statSync(filePath);
      if (stat.size === 0 || stat.size > 1500 * 1024 * 1024) continue;
      fd = fs.openSync(filePath, 'r');
      const buf = Buffer.allocUnsafe(Math.min(CHUNK_SIZE, stat.size));
      let offset = 0;
      const baseName = path.basename(filePath);

      while (offset < stat.size) {
        const toRead = Math.min(buf.length, stat.size - offset);
        const bytesRead = fs.readSync(fd, buf, 0, toRead, offset);
        if (bytesRead <= 0) break;
        const view = buf.subarray(0, bytesRead);
        const hits = extractEs3CandidatesFromBuffer(view, baseName);
        for (const h of hits) {
          if (!seen.has(h.password)) {
            seen.add(h.password);
            all.push(h);
          }
        }
        if (offset + bytesRead >= stat.size) break;
        offset += bytesRead - OVERLAP;
      }
    } catch {
      // ignore unreadable asset
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore
        }
      }
    }
  }

  return all;
}

/**
 * Computes Unity's exact Windows PlayerPrefs DJB2 hash suffix (`_h<uint32>`).
 */
export function computeUnityPlayerPrefsHash(key: string): number {
  const bytes = Buffer.from(key, 'utf-8');
  let hash = 5381 >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    hash = (((hash << 5) + hash) ^ bytes[i]) >>> 0;
  }
  return hash >>> 0;
}

export function stripUnityPrefHash(rawKey: string): string {
  const match = rawKey.match(/^(.*)_h(\d+)$/);
  return match ? match[1] : rawKey;
}

/**
 * Tries to decode Base64-encoded JSON (or Base64-encoded GZip JSON) commonly used by Unity saves.
 */
export function tryDecodeBase64Json(raw: Buffer): { content: string; base64Gzip: boolean } | null {
  if (raw.length < 8 || raw.length > 15 * 1024 * 1024) return null;
  const text = raw.toString('utf-8').replace(/^\uFEFF/, '').replace(/\s+/g, '');
  if (text.length < 8 || text.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]+=*$/.test(text)) return null;
  try {
    const decoded = Buffer.from(text, 'base64');
    if (decoded.length === 0) return null;
    if (decoded.length >= 2 && decoded[0] === 0x1f && decoded[1] === 0x8b) {
      const gunzipped = zlib.gunzipSync(decoded).toString('utf-8').replace(/^\uFEFF/, '').trim();
      if (gunzipped.startsWith('{') || gunzipped.startsWith('[')) {
        return { content: JSON.stringify(JSON.parse(gunzipped), null, 2), base64Gzip: true };
      }
      return null;
    }
    const asStr = decoded.toString('utf-8').replace(/^\uFEFF/, '').trim();
    if (asStr.startsWith('{') || asStr.startsWith('[')) {
      return { content: JSON.stringify(JSON.parse(asStr), null, 2), base64Gzip: false };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Tries to decompress Zlib (78 01 / 78 9C / 78 DA), Raw Deflate, or Brotli buffers wrapping JSON.
 */
export function tryDecodeCompressedJson(
  raw: Buffer
): { content: string; zlibKind: 'zlib' | 'deflate' | 'brotli' } | null {
  if (raw.length < 4 || raw.length > 15 * 1024 * 1024) return null;
  const attempts: Array<{ kind: 'zlib' | 'deflate' | 'brotli'; fn: () => Buffer }> = [];

  if (raw[0] === 0x78 && (raw[1] === 0x01 || raw[1] === 0x5e || raw[1] === 0x9c || raw[1] === 0xda)) {
    attempts.push({ kind: 'zlib', fn: () => zlib.inflateSync(raw) });
  }
  attempts.push({ kind: 'deflate', fn: () => zlib.inflateRawSync(raw) });
  attempts.push({ kind: 'brotli', fn: () => zlib.brotliDecompressSync(raw) });

  for (const a of attempts) {
    try {
      const out = a.fn();
      if (!out || out.length === 0 || out.length > 30 * 1024 * 1024) continue;
      const text = out.toString('utf-8').replace(/^\uFEFF/, '').trim();
      if (text.startsWith('{') || text.startsWith('[')) {
        return { content: JSON.stringify(JSON.parse(text), null, 2), zlibKind: a.kind };
      }
    } catch {
      // not this compression format
    }
  }
  return null;
}

/**
 * Tries to decode single-byte XOR-obfuscated JSON saves (key 1..255), common in indie Unity games.
 * Checks only candidate keys that map byte[0] to '{' or '[' so execution is instantaneous (<1ms).
 */
export function tryDecodeSingleByteXorJson(raw: Buffer): { content: string; xorKey: number } | null {
  if (raw.length < 2 || raw.length > 10 * 1024 * 1024) return null;
  const first = raw[0];
  const candidateKeys = [first ^ 0x7b, first ^ 0x5b].filter((k, idx, arr) => k > 0 && k < 256 && arr.indexOf(k) === idx);
  for (const key of candidateKeys) {
    // Quick check on first 32 bytes before allocating full buffer
    const headLen = Math.min(raw.length, 32);
    let okHead = true;
    for (let i = 0; i < headLen; i++) {
      const b = raw[i] ^ key;
      if (b < 0x09 || (b >= 0x0e && b < 0x20) || b === 0x7f) {
        okHead = false;
        break;
      }
    }
    if (!okHead) continue;
    try {
      const dec = Buffer.allocUnsafe(raw.length);
      for (let i = 0; i < raw.length; i++) dec[i] = raw[i] ^ key;
      const text = dec.toString('utf-8').replace(/^\uFEFF/, '').trim();
      if (text.startsWith('{') || text.startsWith('[')) {
        return { content: JSON.stringify(JSON.parse(text), null, 2), xorKey: key };
      }
    } catch {
      // not valid JSON
    }
  }
  return null;
}

/**
 * Identifies common schemaless C# binary save serializers by inspecting magic bytes and
 * game assembly directories (Managed / BepInEx/interop).
 */
export function detectBinarySerializer(raw: Buffer, gameDir?: string, dataDir?: string): string {
  // .NET BinaryFormatter (NRBF) starts with SerializedStreamHeader: 00 01 00 00 00 FF FF FF FF
  if (
    raw.length >= 17 &&
    raw[0] === 0x00 &&
    raw[1] === 0x01 &&
    raw[2] === 0x00 &&
    raw[3] === 0x00 &&
    raw[4] === 0x00 &&
    raw[5] === 0xff &&
    raw[6] === 0xff &&
    raw[7] === 0xff &&
    raw[8] === 0xff
  ) {
    return '.NET BinaryFormatter';
  }

  const probeDirs: string[] = [];
  if (dataDir) probeDirs.push(path.join(dataDir, 'Managed'));
  if (gameDir) {
    probeDirs.push(path.join(gameDir, 'BepInEx', 'interop'));
    if (!dataDir && fs.existsSync(gameDir)) {
      try {
        const sub = fs.readdirSync(gameDir, { withFileTypes: true }).find((d) => d.isDirectory() && d.name.endsWith('_Data'));
        if (sub) probeDirs.push(path.join(gameDir, sub.name, 'Managed'));
      } catch {
        // ignore
      }
    }
  }

  const foundLibs = new Set<string>();
  for (const d of probeDirs) {
    if (!fs.existsSync(d)) continue;
    try {
      for (const name of fs.readdirSync(d)) {
        const l = name.toLowerCase();
        if (l === 'memorypack.core.dll' || l === 'memorypack.dll') foundLibs.add('memorypack');
        else if (l === 'messagepack.dll' || l === 'messagepack.unityshimming.dll') foundLibs.add('messagepack');
        else if (l === 'sirenix.serialization.dll' || l === 'odinserializer.dll') foundLibs.add('odin');
      }
    } catch {
      // ignore
    }
  }

  if (foundLibs.has('memorypack')) return 'MemoryPack Binary (C# Schemaless)';
  if (foundLibs.has('messagepack')) return 'MessagePack Binary';
  if (foundLibs.has('odin')) return 'Odin Binary (Sirenix.Serialization)';
  return 'C# Binary / Custom Encrypted';
}

export class SaveInspectorService {
  constructor(private readonly store: ProfileStore) {}

  public listSaveFiles(gameDir: string, persistentDataPath: string, dataDir?: string): SaveFileInfo[] {
    const roots: Array<{ dir: string; label: string; maxDepth: number; saveExtOnly?: boolean }> = [];
    const seenDirs = new Set<string>();

    const addRoot = (dir: string, label: string, maxDepth = 3, saveExtOnly = false) => {
      if (!dir || !fs.existsSync(dir)) return;
      const key = path.resolve(dir).toLowerCase();
      if (seenDirs.has(key)) return;
      seenDirs.add(key);
      roots.push({ dir, label, maxDepth, saveExtOnly });
    };

    if (persistentDataPath) addRoot(persistentDataPath, 'AppData', 3, false);

    // Also inspect Unity <Game>_Data top-level (e.g. file_island.dat) AND <Game>_Data/StreamingAssets (e.g. StreamingAssets/XML/SaveData01.xml)!
    let resolvedDataDir = dataDir || '';
    if (!resolvedDataDir && gameDir && fs.existsSync(gameDir)) {
      try {
        const sub = fs.readdirSync(gameDir, { withFileTypes: true }).find((d) => d.isDirectory() && d.name.endsWith('_Data'));
        if (sub) resolvedDataDir = path.join(gameDir, sub.name);
      } catch {
        // ignore
      }
    }
    if (resolvedDataDir) {
      addRoot(resolvedDataDir, path.basename(resolvedDataDir), 0, true);
      const streamingAssetsDir = path.join(resolvedDataDir, 'StreamingAssets');
      if (fs.existsSync(streamingAssetsDir)) {
        addRoot(streamingAssetsDir, 'StreamingAssets', 3, true);
      }
    }

    // Automatically discover any Save / Backup / UserData / XML folders directly inside gameDir (e.g. BackupsFile_Auto, SaveData...)
    if (gameDir && fs.existsSync(gameDir)) {
      try {
        for (const entry of fs.readdirSync(gameDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const lower = entry.name.toLowerCase();
          if (
            lower.includes('save') ||
            lower.includes('backup') ||
            lower === 'userdata' ||
            lower === 'slot' ||
            lower === 'xml'
          ) {
            addRoot(path.join(gameDir, entry.name), entry.name, 3, false);
          }
        }
      } catch {
        // ignore
      }
    }

    const found: SaveFileInfo[] = [];
    for (const root of roots) {
      this.walkSaveDir(root.dir, root.dir, root.label, found, 0, root.maxDepth, Boolean(root.saveExtOnly));
    }
    found.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
    return found;
  }

  private static readonly IGNORED_UNITY_DATA_FILES = new Set([
    'app.info',
    'boot.config',
    'runtimeinitializeonloads.json',
    'scriptingassemblies.json',
    'player.log',
    'player-prev.log',
    'output_log.txt',
    'unityservicesprojectconfiguration.json',
  ]);

  private walkSaveDir(
    root: string,
    dir: string,
    label: string,
    out: SaveFileInfo[],
    depth: number,
    maxDepth: number,
    saveExtOnly: boolean
  ): void {
    if (depth > maxDepth || out.length > 250) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const lower = entry.name.toLowerCase();
      if (entry.isDirectory()) {
        if (depth >= maxDepth) continue;
        if (
          lower.includes('crash') ||
          lower.includes('addressables') ||
          lower.includes('shadercache') ||
          entry.name === 'Unity' ||
          lower === 'il2cpp' ||
          lower === 'analytics' ||
          lower === 'managed' ||
          lower === 'resources' ||
          lower === 'plugins' ||
          lower === 'aa' ||
          lower === 'videos' ||
          lower === 'movies' ||
          lower === 'audio' ||
          lower === 'bgm' ||
          lower === 'se' ||
          lower === 'voice'
        )
          continue;
        this.walkSaveDir(root, full, label, out, depth + 1, maxDepth, saveExtOnly);
      } else if (entry.isFile()) {
        if (lower.endsWith('.log') || lower.endsWith('.meta') || SaveInspectorService.IGNORED_UNITY_DATA_FILES.has(lower)) continue;
        // Skip obvious media / archive / script / bundle files everywhere
        if (/\.(png|jpg|jpeg|webp|bmp|gif|wav|ogg|mp3|mp4|webm|avi|mov|bat|cmd|exe|dll|so|bundle|assets|ress|resource|bank|manifest|hash|zip|rar|7z|bak)$/i.test(lower))
          continue;
        // Inside *_Data or StreamingAssets, keep only real save-like extensions (.xml, .json, .sav, .save, .es3, .dat, .slot, .ini)
        if (saveExtOnly) {
          const allowedExt = /\.(dat|sav|save|es3|json|xml|txt|ini|slot)$/i.test(lower);
          if (!allowedExt || lower.endsWith('_cover.dat')) continue;
        }
        try {
          const stat = fs.statSync(full);
          if (stat.size === 0 || stat.size > 25 * 1024 * 1024) continue;
          const format = this.detectSaveFormat(full);
          const rel = path.relative(root, full);
          out.push({
            path: full,
            relativePath: `${label}/${rel}`.replace(/\\/g, '/'),
            size: stat.size,
            modifiedAt: stat.mtime.toISOString(),
            format,
            editable: format !== 'binary',
          });
        } catch {
          // ignore
        }
      }
    }
  }

  public detectSaveFormat(filePath: string): SaveFileInfo['format'] {
    try {
      const fd = fs.openSync(filePath, 'r');
      const buf = Buffer.alloc(64);
      const n = fs.readSync(fd, buf, 0, 64, 0);
      fs.closeSync(fd);
      if (n === 0) return 'text';

      // GZip magic bytes 1F 8B (commonly used by Easy Save 3 / compressed JSON saves!)
      if (n >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
        try {
          const decompressed = zlib.gunzipSync(fs.readFileSync(filePath)).toString('utf-8').trim();
          if (decompressed.startsWith('{') || decompressed.startsWith('[')) return 'gzip-json';
        } catch {
          return 'binary';
        }
      }

      // Check UTF-8 text readability
      const preview = buf.toString('utf-8', 0, n).replace(/^\uFEFF/, '').trim();
      if (preview.startsWith('{') || preview.startsWith('[')) {
        // Detect 2-line Unity saves: Line 1 = Header JSON, Line 2 = Base64-encoded GZip JSON ("H4sI...")
        try {
          const fullText = fs.readFileSync(filePath, 'utf-8').replace(/^\uFEFF/, '');
          const nlIdx = fullText.indexOf('\n');
          if (nlIdx > 0) {
            const line1 = fullText.slice(0, nlIdx).trim();
            const line2 = fullText.slice(nlIdx + 1).trim();
            if (line1.startsWith('{') && line2.startsWith('H4sI') && line2.length >= 16) {
              JSON.parse(line1);
              const inflated = zlib.gunzipSync(Buffer.from(line2, 'base64')).toString('utf-8').trim();
              if (inflated.startsWith('{') || inflated.startsWith('[')) {
                return 'header-gzip-json';
              }
            }
          }
        } catch {
          // fall through to regular JSON
        }
        return 'json';
      }
      if (preview.startsWith('<?xml') || preview.startsWith('<')) return 'xml';

      // Detect binary / encrypted files: control bytes OR invalid UTF-8 sequences (random AES bytes!)
      let nonPrintable = 0;
      for (let i = 0; i < n; i++) {
        const b = buf[i];
        if (b < 0x09 || (b >= 0x0e && b < 0x20) || b === 0x7f) nonPrintable++;
      }
      const utf8Invalid = buf.subarray(0, n).toString('utf-8').includes('\uFFFD');
      const isBinary = nonPrintable > 2 || utf8Invalid;

      if (isBinary) {
        const stat = fs.statSync(filePath);
        if (filePath.toLowerCase().endsWith('.es3') && stat.size >= 32 && (stat.size - 16) % 16 === 0) {
          return 'es3-encrypted';
        }
        if (stat.size <= 10 * 1024 * 1024) {
          const raw = fs.readFileSync(filePath);
          if (tryDecodeCompressedJson(raw)) return 'zlib-json';
          if (tryDecodeSingleByteXorJson(raw)) return 'xor-json';
        }
        return 'binary';
      }

      // Check if readable text is actually Base64-encoded JSON or printable single-byte XOR-obfuscated JSON
      const stat = fs.statSync(filePath);
      if (stat.size >= 4 && stat.size <= 10 * 1024 * 1024) {
        const raw = fs.readFileSync(filePath);
        if (stat.size >= 12 && tryDecodeBase64Json(raw)) return 'base64-json';
        if (tryDecodeSingleByteXorJson(raw)) return 'xor-json';
      }
      return 'text';
    } catch {
      return 'binary';
    }
  }

  public readSaveFile(
    filePath: string,
    autoPasswords?: Array<{ password: string; source: string }>,
    gameContext?: { gameDir?: string; dataDir?: string }
  ): SaveReadResult {
    const format = this.detectSaveFormat(filePath);
    const raw = fs.readFileSync(filePath);
    if (format === 'base64-json') {
      const dec = tryDecodeBase64Json(raw);
      if (dec) return { format, content: dec.content, base64Gzip: dec.base64Gzip };
    }
    if (format === 'zlib-json') {
      const dec = tryDecodeCompressedJson(raw);
      if (dec) return { format, content: dec.content, zlibKind: dec.zlibKind };
    }
    if (format === 'xor-json') {
      const dec = tryDecodeSingleByteXorJson(raw);
      if (dec) return { format, content: dec.content, xorKey: dec.xorKey };
    }
    if (format === 'header-gzip-json') {
      const fullText = raw.toString('utf-8').replace(/^\uFEFF/, '');
      const nlIdx = fullText.indexOf('\n');
      const line1 = fullText.slice(0, nlIdx).trim();
      const line2 = fullText.slice(nlIdx + 1).trim();
      const header = JSON.parse(line1);
      const dataText = zlib.gunzipSync(Buffer.from(line2, 'base64')).toString('utf-8');
      const data = JSON.parse(dataText);
      return { format, content: JSON.stringify({ header, data }, null, 2) };
    }
    if (format === 'gzip-json') {
      const text = zlib.gunzipSync(raw).toString('utf-8');
      try {
        return { format, content: JSON.stringify(JSON.parse(text), null, 2) };
      } catch {
        return { format, content: text };
      }
    }
    if (format === 'json') {
      const text = raw.toString('utf-8').replace(/^\uFEFF/, '');
      try {
        return { format, content: JSON.stringify(JSON.parse(text), null, 2) };
      } catch {
        return { format, content: text };
      }
    }
    if (format === 'xml' || format === 'text') {
      return { format, content: raw.toString('utf-8') };
    }

    // Detect schemaless binary serializer BEFORE deciding whether ES3 decryption even applies
    const binarySerializer =
      format === 'binary' ? detectBinarySerializer(raw, gameContext?.gameDir, gameContext?.dataDir) : undefined;
    const isKnownArchiveHeader =
      raw.length >= 4 &&
      ((raw[0] === 0x50 && raw[1] === 0x4b && raw[2] === 0x03 && raw[3] === 0x04) || // ZIP
        (raw[0] === 0x52 && raw[1] === 0x61 && raw[2] === 0x72 && raw[3] === 0x21) || // RAR
        (raw[0] === 0x37 && raw[1] === 0x7a && raw[2] === 0xbc && raw[3] === 0xaf)); // 7z
    const isKnownNonEs3Binary =
      isKnownArchiveHeader ||
      (binarySerializer !== undefined && binarySerializer !== 'C# Binary / Custom Encrypted');

    // Attempt automatic Easy Save 3 decryption ONLY for .es3 files OR unknown AES-aligned binaries!
    const plausibleEs3 =
      !isKnownNonEs3Binary &&
      (format === 'es3-encrypted' || isPlausibleEs3EncryptedBuffer(raw));
    if (plausibleEs3 && autoPasswords && autoPasswords.length > 0) {
      const tried = new Set<string>();
      for (const cand of autoPasswords) {
        if (!cand || typeof cand.password !== 'string' || tried.has(cand.password)) continue;
        tried.add(cand.password);
        const dec = decryptEs3Buffer(raw, cand.password);
        if (dec) {
          return {
            format: 'es3-encrypted',
            content: dec.content,
            es3Decrypted: true,
            es3Password: cand.password,
            es3Compressed: dec.compressed,
            es3KeySource: cand.source,
            es3CandidatePossible: true,
          };
        }
      }
    }

    // Hex preview for undecrypted ES3 or schemaless binary saves
    return {
      format,
      content: raw.slice(0, 4096).toString('hex').match(/.{1,32}/g)?.join('\n') || '',
      es3Decrypted: false,
      es3CandidatePossible: plausibleEs3,
      binarySerializer,
    };
  }

  public tryDecryptEs3File(
    filePath: string,
    password: string
  ): SaveReadResult | null {
    const raw = fs.readFileSync(filePath);
    const dec = decryptEs3Buffer(raw, password);
    if (!dec) return null;
    return {
      format: 'es3-encrypted',
      content: dec.content,
      es3Decrypted: true,
      es3Password: password,
      es3Compressed: dec.compressed,
      es3KeySource: 'manual',
      es3CandidatePossible: true,
    };
  }

  public writeSaveFileWithBackup(
    gameId: string,
    filePath: string,
    content: string,
    format: SaveFileInfo['format'],
    options?: {
      es3Password?: string;
      es3Compressed?: boolean;
      xorKey?: number;
      zlibKind?: 'zlib' | 'deflate' | 'brotli';
      base64Gzip?: boolean;
    }
  ): SaveBackupInfo {
    const backup = this.createBackup(gameId, filePath);

    if (format === 'es3-encrypted') {
      if (!options?.es3Password) {
        throw new Error('Cần mật khẩu Easy Save 3 (.es3) để mã hóa lại trước khi lưu.');
      }
      const enc = encryptEs3Buffer(content, options.es3Password, Boolean(options.es3Compressed));
      fs.writeFileSync(filePath, enc);
    } else if (format === 'base64-json') {
      JSON.parse(content);
      const rawBuf = Buffer.from(content, 'utf-8');
      const payload = options?.base64Gzip ? zlib.gzipSync(rawBuf) : rawBuf;
      fs.writeFileSync(filePath, payload.toString('base64'), 'utf-8');
    } else if (format === 'zlib-json') {
      JSON.parse(content);
      const rawBuf = Buffer.from(content, 'utf-8');
      const encoded =
        options?.zlibKind === 'brotli'
          ? zlib.brotliCompressSync(rawBuf)
          : options?.zlibKind === 'deflate'
          ? zlib.deflateRawSync(rawBuf)
          : zlib.deflateSync(rawBuf);
      fs.writeFileSync(filePath, encoded);
    } else if (format === 'xor-json') {
      JSON.parse(content);
      const key = options?.xorKey ?? 0;
      if (!key || key < 1 || key > 255) {
        throw new Error('Thiếu khóa XOR để mã hóa lại file save.');
      }
      const plain = Buffer.from(content, 'utf-8');
      const enc = Buffer.allocUnsafe(plain.length);
      for (let i = 0; i < plain.length; i++) enc[i] = plain[i] ^ key;
      fs.writeFileSync(filePath, enc);
    } else if (format === 'header-gzip-json') {
      const parsed = JSON.parse(content);
      if (!parsed || typeof parsed !== 'object' || !('header' in parsed) || !('data' in parsed)) {
        throw new Error('Header+GZip save requires top-level "header" and "data" objects.');
      }
      const headerLine = JSON.stringify(parsed.header);
      const gzB64 = zlib.gzipSync(Buffer.from(JSON.stringify(parsed.data), 'utf-8')).toString('base64');
      fs.writeFileSync(filePath, `${headerLine}\n${gzB64}`, 'utf-8');
    } else if (format === 'json') {
      // Validate JSON syntax before overwriting!
      JSON.parse(content);
      fs.writeFileSync(filePath, content, 'utf-8');
    } else if (format === 'gzip-json') {
      JSON.parse(content);
      const gz = zlib.gzipSync(Buffer.from(content, 'utf-8'));
      fs.writeFileSync(filePath, gz);
    } else {
      fs.writeFileSync(filePath, content, 'utf-8');
    }

    return backup;
  }

  public createBackup(gameId: string, filePath: string): SaveBackupInfo {
    const backupDir = path.join(this.store.getGameProfileDir(gameId), 'save_backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const base = path.basename(filePath);
    const backupPath = path.join(backupDir, `${ts}__${base}`);
    fs.copyFileSync(filePath, backupPath);

    const metaPath = path.join(backupDir, 'index.json');
    const index: SaveBackupInfo[] = fs.existsSync(metaPath)
      ? JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
      : [];

    const info: SaveBackupInfo = {
      id: `${ts}_${base}`,
      originalPath: filePath,
      backupPath,
      createdAt: new Date().toISOString(),
      size: fs.statSync(backupPath).size,
    };
    index.unshift(info);
    fs.writeFileSync(metaPath, JSON.stringify(index.slice(0, 50), null, 2), 'utf-8');
    return info;
  }

  public listBackups(gameId: string): SaveBackupInfo[] {
    const metaPath = path.join(this.store.getGameProfileDir(gameId), 'save_backups', 'index.json');
    if (!fs.existsSync(metaPath)) return [];
    try {
      return JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
    } catch {
      return [];
    }
  }

  public restoreBackup(gameId: string, backupId: string): boolean {
    const backups = this.listBackups(gameId);
    const target = backups.find((b) => b.id === backupId);
    if (!target || !fs.existsSync(target.backupPath)) return false;
    fs.copyFileSync(target.backupPath, target.originalPath);
    return true;
  }

  // =========================================================================
  // WINDOWS REGISTRY UNITY PlayerPrefs INSPECTOR & EDITOR
  // =========================================================================
  public async readPlayerPrefs(companyName: string, productName: string): Promise<PlayerPrefEntry[]> {
    if (!companyName || !productName || process.platform !== 'win32') return [];
    const regPath = `HKCU\\Software\\${companyName}\\${productName}`;
    try {
      const { stdout } = await execFileAsync('reg', ['query', regPath], { windowsHide: true });
      const entries: PlayerPrefEntry[] = [];
      const lines = stdout.split(/\r?\n/);

      for (const line of lines) {
        const m = line.match(/^\s+(.+?)\s+(REG_DWORD|REG_QWORD|REG_BINARY|REG_SZ)\s+(.*)$/);
        if (!m) continue;
        const rawKey = m[1].trim();
        const regType = m[2].trim();
        const rawVal = m[3].trim();
        const key = stripUnityPrefHash(rawKey);

        if (regType === 'REG_DWORD') {
          const intVal = parseInt(rawVal, 16) | 0;
          entries.push({ rawKey, key, regType, valueType: 'int', value: String(intVal) });
        } else if (regType === 'REG_QWORD') {
          // Unity stores PlayerPrefs float as IEEE-754 double bits inside REG_QWORD!
          const hex = rawVal.replace(/^0x/i, '').padStart(16, '0');
          const buf = Buffer.from(hex, 'hex');
          // Swap endianness from big-endian hex string to little-endian IEEE double
          buf.reverse();
          const floatVal = buf.readDoubleLE(0);
          entries.push({
            rawKey,
            key,
            regType,
            valueType: 'float',
            value: Number.isFinite(floatVal) ? String(Number(floatVal.toPrecision(7))) : rawVal,
          });
        } else if (regType === 'REG_BINARY') {
          const buf = Buffer.from(rawVal, 'hex');
          const clean = buf.length > 0 && buf[buf.length - 1] === 0 ? buf.subarray(0, -1) : buf;
          entries.push({ rawKey, key, regType, valueType: 'string', value: clean.toString('utf-8') });
        } else {
          entries.push({ rawKey, key, regType, valueType: 'string', value: rawVal });
        }
      }
      return entries;
    } catch {
      return [];
    }
  }

  public async writePlayerPrefOffline(
    companyName: string,
    productName: string,
    key: string,
    valueType: 'int' | 'float' | 'string',
    value: string
  ): Promise<void> {
    if (!companyName || !productName || process.platform !== 'win32') {
      throw new Error('Thiếu CompanyName/ProductName hoặc không phải Windows.');
    }
    const regPath = `HKCU\\Software\\${companyName}\\${productName}`;
    const fullName = `${key}_h${computeUnityPlayerPrefsHash(key)}`;

    if (valueType === 'int') {
      const intVal = parseInt(value, 10) || 0;
      await execFileAsync('reg', ['add', regPath, '/v', fullName, '/t', 'REG_DWORD', '/d', String(intVal), '/f'], {
        windowsHide: true,
      });
    } else if (valueType === 'float') {
      const buf = Buffer.alloc(8);
      buf.writeDoubleLE(parseFloat(value) || 0, 0);
      const qwordHex = '0x' + Buffer.from(buf).reverse().toString('hex');
      await execFileAsync('reg', ['add', regPath, '/v', fullName, '/t', 'REG_QWORD', '/d', qwordHex, '/f'], {
        windowsHide: true,
      });
    } else {
      const utf8WithNull = Buffer.concat([Buffer.from(value, 'utf-8'), Buffer.from([0])]);
      await execFileAsync(
        'reg',
        ['add', regPath, '/v', fullName, '/t', 'REG_BINARY', '/d', utf8WithNull.toString('hex'), '/f'],
        { windowsHide: true }
      );
    }
  }
}
