import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import net from 'net';
import { detectEncryptedIl2CppMetadata, detectUnityGame } from '../electron/services/unityDetector';
import {
  cleanOcrText,
  isSimilarOcrText,
  resolveBestOcrLang,
  ScreenOcrService,
} from '../electron/services/screenOcrService';
import {
  applyPreGlossary,
  buildLlmSystemPrompt,
  exportMToolManualTransJson,
  importExternalTranslations,
  LANG_NAMES,
  mapBingLangCode,
  mapGoogleLangCode,
  parseGoogleMultiBatchResponse,
  parseLlmBatchResponse,
  restorePostGlossary,
  TranslationHub,
} from '../electron/services/translationHub';
import { DICTIONARIES, UI_LANGUAGE_OPTIONS } from '../src/i18n/translations';
import {
  ensureUnmaskedRichText,
  isCorruptedCachedTranslation,
  maskRichText,
  stripAllRichTextTags,
  unmaskRichText,
} from '../electron/services/richTextMasker';
import {
  computeUnityPlayerPrefsHash,
  decryptEs3Buffer,
  detectBinarySerializer,
  encryptEs3Buffer,
  extractEs3CandidatesFromBuffer,
  SaveInspectorService,
  scanGameAssetsForEs3Passwords,
  stripUnityPrefHash,
} from '../electron/services/saveInspector';
import { ProfileStore } from '../electron/services/profileStore';
import { BridgeServer } from '../electron/services/bridgeServer';
import { BEPINEX_IL2CPP_BUILD, GameLauncherService } from '../electron/services/gameLauncher';
import {
  detectSteamMetaForExe,
  findUnityExeInGameDir,
  parseAppManifestAcf,
  parseLibraryFoldersVdf,
  scanSteamUnityGames,
} from '../electron/services/steamScanner';
import {
  resolveGamePatchBrowseDir,
  resolvePatchTargetRelPaths,
  UncensorPatchManager,
} from '../electron/services/uncensorPatchManager';
import {
  migrateLegacyDataDirs,
  resolvePersistentDataDir,
  scanHookedGamesInDir,
} from '../electron/services/dataStorage';
import AdmZip from 'adm-zip';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

function writeMinimalPe(filePath: string, arch: 'x64' | 'x86'): void {
  const buf = Buffer.alloc(128, 0);
  buf.writeUInt16LE(0x5a4d, 0); // "MZ"
  buf.writeUInt32LE(64, 60); // e_lfanew = 64
  buf.write('PE\0\0', 64, 'ascii');
  buf.writeUInt16LE(arch === 'x64' ? 0x8664 : 0x014c, 68);
  fs.writeFileSync(filePath, buf);
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe('Unity Game Detector (Mono, IL2CPP, PE Arch, Version, Conflict)', () => {
  it('detects Unity Mono x64 game, Unity version, app.info, and XUnity conflict', () => {
    const dir = makeTempDir('unitrans-mono-');
    const exe = path.join(dir, 'SampleVN.exe');
    const dataDir = path.join(dir, 'SampleVN_Data');
    fs.mkdirSync(path.join(dataDir, 'Managed'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'BepInEx', 'plugins', 'XUnity.AutoTranslator'), { recursive: true });
    writeMinimalPe(exe, 'x64');
    fs.writeFileSync(path.join(dir, 'UnityPlayer.dll'), 'stub');
    fs.writeFileSync(path.join(dataDir, 'globalgamemanagers'), '\x00\x002021.3.28f1\x00');
    fs.writeFileSync(path.join(dataDir, 'app.info'), 'CircleSakura\nSampleVN\n');

    const res = detectUnityGame(exe);
    expect(res.isUnity).toBe(true);
    expect(res.backend).toBe('mono');
    expect(res.arch).toBe('x64');
    expect(res.unityVersion).toBe('2021.3.28f1');
    expect(res.companyName).toBe('CircleSakura');
    expect(res.productName).toBe('SampleVN');
    expect(res.hasExistingBepInEx).toBe(true);
    expect(res.hasXUnityConflict).toBe(true);
  });

  it('detects Unity IL2CPP x86 game via GameAssembly.dll', () => {
    const dir = makeTempDir('unitrans-il2cpp-');
    const exe = path.join(dir, 'NewRpg.exe');
    const dataDir = path.join(dir, 'NewRpg_Data');
    fs.mkdirSync(path.join(dataDir, 'il2cpp_data', 'Metadata'), { recursive: true });
    writeMinimalPe(exe, 'x86');
    fs.writeFileSync(path.join(dir, 'GameAssembly.dll'), 'stub');
    fs.writeFileSync(path.join(dataDir, 'globalgamemanagers'), 'header 2022.3.40f1 footer');

    const res = detectUnityGame(exe);
    expect(res.isUnity).toBe(true);
    expect(res.backend).toBe('il2cpp');
    expect(res.arch).toBe('x86');
    expect(res.unityVersion).toBe('2022.3.40f1');
  });
});

describe('Translation Hub Helpers (Glossary, LLM JSON Parser, MTool Import/Export)', () => {
  it('enforces glossary pre-masking and post-restoration cleanly', () => {
    const rules = [
      { id: '1', source: '先輩', target: 'Tiền bối', note: '', enabled: true },
      { id: '2', source: '結衣', target: 'Yui', note: '', enabled: true },
    ];
    const pre = applyPreGlossary('先輩、結衣は嬉しいです！', rules);
    expect(pre.text).toContain('[[G');
    const restored = restorePostGlossary('[[ G0 ]], [[G1]] rất vui!', pre.replacements);
    expect(restored).toBe('Tiền bối, Yui rất vui!');
  });

  it('parses fenced LLM JSON batch responses reliably', () => {
    const items = [
      { key: 'a', original: 'セーブ', masked: 'セーブ' },
      { key: 'b', original: 'ロード', masked: 'ロード' },
    ];
    const llmRaw = '```json\n{\n  "0": "Lưu game",\n  "1": "Tải game"\n}\n```';
    const parsed = parseLlmBatchResponse(llmRaw, items);
    expect(parsed).toEqual([
      { key: 'a', translated: 'Lưu game' },
      { key: 'b', translated: 'Tải game' },
    ]);
  });

  it('parses Google Translate native multi-batch POST responses (explicit lang & auto-detect)', () => {
    expect(parseGoogleMultiBatchResponse(['Lưu game', 'Tải game', 'Cài đặt'], 3)).toEqual([
      'Lưu game',
      'Tải game',
      'Cài đặt',
    ]);
    expect(
      parseGoogleMultiBatchResponse(
        [
          ['Chào buổi sáng', 'ja'],
          ['Cài đặt', 'ja'],
        ],
        2
      )
    ).toEqual(['Chào buổi sáng', 'Cài đặt']);
    expect(parseGoogleMultiBatchResponse(['Xin chào', 'ja'], 1)).toEqual(['Xin chào']);
    expect(parseGoogleMultiBatchResponse(['only one'], 3)).toBeNull();
  });

  it('unmasks [[T0]]/[[T1]] rich-text tags and auto-heals legacy translations.json', () => {
    const orig = '<color=#7bdb3b>ビーチ</color>にうつ伏せの男が、ゆっくりと目を開ける...';
    const mask = maskRichText(orig);
    expect(mask.inlineTokens).toEqual(['<color=#7bdb3b>', '</color>']);

    const translatedMasked = '[[T0]]Một người đàn ông nằm úp mặt trên bãi biển [[T1]] từ từ mở mắt...';
    const restored = unmaskRichText(mask, translatedMasked);
    expect(restored).not.toContain('[[T0]]');
    expect(restored).not.toContain('[[T1]]');
    expect(restored).toContain('<color=#7bdb3b>');
    expect(restored).toContain('</color>');

    // Percentage phrases like "40% Affection" and "40% Libido" must NOT be mistaken for C printf specifiers!
    const pct1 = maskRichText("Unlock by viewing Inoue Sanae's 40% Affection Event");
    expect(pct1.inlineTokens).toEqual([]);
    expect(pct1.maskedCore).toBe("Unlock by viewing Inoue Sanae's 40% Affection Event");
    const pct2 = maskRichText("Unlock by viewing Inoue Sanae's 40% Libido Event");
    expect(pct2.inlineTokens).toEqual([]);
    expect(pct2.maskedCore).toBe("Unlock by viewing Inoue Sanae's 40% Libido Event");
    const realFmt = maskRichText('Gain %d gold (%.1f%%) for %s');
    expect(realFmt.inlineTokens).toEqual(['%d', '%.1f', '%%', '%s']);

    // Verify ProfileStore auto-heals corrupted cache on load AND separates caches by targetLang
    const dataDir = makeTempDir('unitrans-heal-');
    const store = new ProfileStore(dataDir);
    const profDir = store.getGameProfileDir('g1');
    fs.writeFileSync(
      path.join(profDir, 'translations.json'),
      JSON.stringify({
        [orig]: {
          original: orig,
          translated: translatedMasked,
          componentType: 'TMP',
          sceneName: 'Scene_OldBeach',
          manual: false,
          updatedAt: new Date().toISOString(),
        },
      }),
      'utf-8'
    );

    const healedVi = store.getTranslations('g1', 'vi');
    expect(healedVi[orig].translated).toBe(ensureUnmaskedRichText(orig, translatedMasked));
    expect(healedVi[orig].translated).not.toContain('[[T0]]');

    // Separate target language 'en' starts clean without returning Vietnamese strings
    expect(Object.keys(store.getTranslations('g1', 'en')).length).toBe(0);
    store.upsertTranslation(
      'g1',
      {
        original: orig,
        translated: '<color=#7bdb3b>A man lying face down on the beach</color> slowly opens his eyes...',
        componentType: 'TMP',
        sceneName: 'Scene_OldBeach',
        manual: false,
        updatedAt: new Date().toISOString(),
      },
      'en'
    );
    expect(store.getTranslations('g1', 'en')[orig].translated).toContain('A man lying face down');
    expect(store.getTranslations('g1', 'vi')[orig].translated).toContain('Một người đàn ông');
  });

  it('masks space-attributed <sprite name=...> tags and auto-prunes legacy corrupted cache entries', () => {
    const spriteOnly = '<sprite name=rank_d>';
    expect(stripAllRichTextTags(spriteOnly)).toBe('');
    expect(isCorruptedCachedTranslation(spriteOnly, '<tên sprite=rank_d>')).toBe(true);
    expect(isCorruptedCachedTranslation('<sprite name=gold>100', '<tên sprite=vàng>100')).toBe(true);
    expect(isCorruptedCachedTranslation('Unlocks at 100% affection', 'Mở khóa ở mức 100% a')).toBe(true);

    const mixed = '<voffset=-6><size=120%><sprite name="gold"></size></voffset> Current Funds: 500';
    const mask = maskRichText(mixed);
    expect(mask.inlineTokens).toContain('<sprite name="gold">');
    expect(mask.maskedCore).not.toContain('sprite');
    const restored = unmaskRichText(mask, '[[T0]][[T1]][[T2]][[T3]][[T4]] Tiền hiện có: 500');
    expect(restored).toContain('<sprite name="gold">');
    expect(isCorruptedCachedTranslation(mixed, restored)).toBe(false);

    // Verify ProfileStore auto-prunes corrupted sprite & 100% a entries on load while preserving valid ones
    const dataDir = makeTempDir('unitrans-sprite-heal-');
    const store = new ProfileStore(dataDir);
    const profDir = store.getGameProfileDir('vlover');
    fs.writeFileSync(
      path.join(profDir, 'translations.json'),
      JSON.stringify({
        '<sprite name=rank_d>': {
          original: '<sprite name=rank_d>',
          translated: '<tên sprite=rank_d>',
          componentType: 'TMP',
          sceneName: 'Main',
          manual: false,
          updatedAt: new Date().toISOString(),
        },
        'Unlocks at 100% affection': {
          original: 'Unlocks at 100% affection',
          translated: 'Mở khóa ở mức 100% a',
          componentType: 'TMP',
          sceneName: 'Main',
          manual: false,
          updatedAt: new Date().toISOString(),
        },
        [mixed]: {
          original: mixed,
          translated: restored,
          componentType: 'TMP',
          sceneName: 'Main',
          manual: false,
          updatedAt: new Date().toISOString(),
        },
      }),
      'utf-8'
    );

    const cleaned = store.getTranslations('vlover', 'vi');
    expect(cleaned['<sprite name=rank_d>']).toBeUndefined();
    expect(cleaned['Unlocks at 100% affection']).toBeUndefined();
    expect(cleaned[mixed]?.translated).toBe(restored);
  });

  it('has complete 14-language UI dictionaries (ASEAN + KO/RU/PT/EN/ZH/JA) & translation language mappings', () => {
    const allLangs = ['en', 'vi', 'th', 'id', 'ms', 'tl', 'my', 'km', 'lo', 'ko', 'ru', 'pt', 'zh', 'ja'] as const;
    expect(UI_LANGUAGE_OPTIONS.map((o) => o.code).sort()).toEqual([...allLangs].sort());

    const baseKeys = Object.keys(DICTIONARIES.en).sort();
    for (const lang of allLangs) {
      expect(Object.keys(DICTIONARIES[lang]).sort()).toEqual(baseKeys);
      expect(LANG_NAMES[lang]).toBeTruthy();
      for (const k of baseKeys) {
        expect((DICTIONARIES[lang] as Record<string, string>)[k].trim().length).toBeGreaterThan(0);
      }
    }

    // Verify provider-specific language code mappings (e.g. Tagalog tl vs Bing fil, Chinese zh-CN vs zh-Hans)
    expect(mapGoogleLangCode('tl')).toBe('tl');
    expect(mapGoogleLangCode('zh')).toBe('zh-CN');
    expect(mapGoogleLangCode('th')).toBe('th');
    expect(mapGoogleLangCode('ru')).toBe('ru');
    expect(mapGoogleLangCode('pt')).toBe('pt');
    expect(mapBingLangCode('tl')).toBe('fil');
    expect(mapBingLangCode('zh')).toBe('zh-Hans');
    expect(mapBingLangCode('auto')).toBe('auto-detect');

    // Verify AI system prompt adapts cleanly when targetLang is non-Vietnamese (e.g. Russian/Thai/Korean/Portuguese)
    const fakeSettings: any = {
      sourceLang: 'ja',
      targetLang: 'ru',
      promptPreset: 'r18_vn_vi',
      customPrompt: '',
    };
    const ruPrompt = buildLlmSystemPrompt(fakeSettings, []);
    expect(ruPrompt).toContain('Russian');
    expect(ruPrompt).not.toContain('tiếng Việt');
  });

  it('exports and imports MTool ManualTransFile.json and XUnity .txt', () => {
    const exported = exportMToolManualTransJson({
      設定: {
        original: '設定',
        translated: 'Cài đặt',
        componentType: 'TMP',
        sceneName: 'Title',
        manual: true,
        updatedAt: new Date().toISOString(),
      },
    });
    expect(JSON.parse(exported)).toEqual({ 設定: 'Cài đặt' });

    const fromMTool = importExternalTranslations(exported, 'ManualTransFile.json');
    expect(fromMTool['設定'].translated).toBe('Cài đặt');

    const fromXUnity = importExternalTranslations('戻る=Quay lại\n開始=Bắt đầu', '_AutoGeneratedTranslations.txt');
    expect(fromXUnity['戻る'].translated).toBe('Quay lại');
    expect(fromXUnity['開始'].translated).toBe('Bắt đầu');
  });
});

describe('Save Inspector & Unity PlayerPrefs Utilities', () => {
  it('computes and strips Unity DJB2 PlayerPrefs hash suffix accurately', () => {
    const hash = computeUnityPlayerPrefsHash('Screenmanager Is Fullscreen mode');
    expect(hash).toBeGreaterThan(0);
    expect(stripUnityPrefHash(`Money_h${computeUnityPlayerPrefsHash('Money')}`)).toBe('Money');
  });

  it('edits GZip-JSON (Easy Save 3) save files with automatic backup and restore', () => {
    const dataDir = makeTempDir('unitrans-data-');
    const saveDir = makeTempDir('unitrans-save-');
    const store = new ProfileStore(dataDir);
    const inspector = new SaveInspectorService(store);

    const saveFile = path.join(saveDir, 'SaveFile.es3');
    const origObj = { money: { value: 500 }, affection: { value: 10 } };
    fs.writeFileSync(saveFile, zlib.gzipSync(Buffer.from(JSON.stringify(origObj), 'utf-8')));

    const read1 = inspector.readSaveFile(saveFile);
    expect(read1.format).toBe('gzip-json');
    expect(JSON.parse(read1.content).money.value).toBe(500);

    const edited = JSON.stringify({ money: { value: 999999 }, affection: { value: 100 } }, null, 2);
    const backup = inspector.writeSaveFileWithBackup('game1', saveFile, edited, 'gzip-json');
    expect(fs.existsSync(backup.backupPath)).toBe(true);

    const read2 = inspector.readSaveFile(saveFile);
    expect(JSON.parse(read2.content).money.value).toBe(999999);

    expect(inspector.restoreBackup('game1', backup.id)).toBe(true);
    const read3 = inspector.readSaveFile(saveFile);
    expect(JSON.parse(read3.content).money.value).toBe(500);
  });

  it('auto-decodes & round-trips Base64-JSON, Zlib-JSON, and Single-Byte XOR-JSON saves, identifies MemoryPack/BinaryFormatter, and skips Addressables cache', () => {
    const dataDir = makeTempDir('unitrans-advsave-store-');
    const saveDir = makeTempDir('unitrans-advsave-files-');
    const gameDir = makeTempDir('unitrans-advsave-game-');
    fs.mkdirSync(path.join(gameDir, 'BepInEx', 'interop'), { recursive: true });
    fs.writeFileSync(path.join(gameDir, 'BepInEx', 'interop', 'MemoryPack.Core.dll'), 'stub');
    fs.mkdirSync(path.join(saveDir, 'com.unity.addressables'), { recursive: true });
    fs.writeFileSync(path.join(saveDir, 'com.unity.addressables', '-999.bin'), Buffer.from([1, 2, 3, 4]));

    const store = new ProfileStore(dataDir);
    const inspector = new SaveInspectorService(store);

    // 1. Base64-JSON save
    const b64Path = path.join(saveDir, 'slot_b64.sav');
    fs.writeFileSync(b64Path, Buffer.from(JSON.stringify({ gold: 250 }), 'utf-8').toString('base64'), 'utf-8');
    const rB64 = inspector.readSaveFile(b64Path);
    expect(rB64.format).toBe('base64-json');
    expect(JSON.parse(rB64.content).gold).toBe(250);
    inspector.writeSaveFileWithBackup('g1', b64Path, JSON.stringify({ gold: 9999 }), 'base64-json', { base64Gzip: rB64.base64Gzip });
    expect(JSON.parse(inspector.readSaveFile(b64Path).content).gold).toBe(9999);

    // 2. Zlib-JSON save
    const zlibPath = path.join(saveDir, 'slot_zlib.sav');
    fs.writeFileSync(zlibPath, zlib.deflateSync(Buffer.from(JSON.stringify({ hp: 100 }), 'utf-8')));
    const rZlib = inspector.readSaveFile(zlibPath);
    expect(rZlib.format).toBe('zlib-json');
    expect(rZlib.zlibKind).toBe('zlib');
    expect(JSON.parse(rZlib.content).hp).toBe(100);
    inspector.writeSaveFileWithBackup('g1', zlibPath, JSON.stringify({ hp: 500 }), 'zlib-json', { zlibKind: rZlib.zlibKind });
    expect(JSON.parse(inspector.readSaveFile(zlibPath).content).hp).toBe(500);

    // 3. Single-byte XOR-JSON save (key 0x5A)
    const xorPath = path.join(saveDir, 'slot_xor.sav');
    const plain = Buffer.from(JSON.stringify({ affection: 42 }), 'utf-8');
    const xored = Buffer.from(plain.map((b) => b ^ 0x5a));
    fs.writeFileSync(xorPath, xored);
    const rXor = inspector.readSaveFile(xorPath);
    expect(rXor.format).toBe('xor-json');
    expect(rXor.xorKey).toBe(0x5a);
    expect(JSON.parse(rXor.content).affection).toBe(42);
    inspector.writeSaveFileWithBackup('g1', xorPath, JSON.stringify({ affection: 100 }), 'xor-json', { xorKey: rXor.xorKey });
    expect(JSON.parse(inspector.readSaveFile(xorPath).content).affection).toBe(100);

    // 4. Schemaless MemoryPack binary save (even when size is divisible by 16!) must NEVER trigger ES3 false positive!
    const mpPath = path.join(saveDir, 'save15');
    fs.writeFileSync(mpPath, Buffer.from('f7a700007b1c131f02630000003d1ad0'.repeat(4), 'hex'));
    const rMp = inspector.readSaveFile(mpPath, [], { gameDir });
    expect(rMp.format).toBe('binary');
    expect(rMp.binarySerializer).toBe('MemoryPack Binary (C# Schemaless)');
    expect(rMp.es3CandidatePossible).toBe(false);

    // Backup .zip archives inside Save folder must also be filtered out cleanly
    fs.writeFileSync(path.join(saveDir, 'Save_backup.zip'), Buffer.from('504b0304'.repeat(8), 'hex'));

    expect(detectBinarySerializer(Buffer.from('0001000000ffffffff0100000000000000', 'hex'))).toBe('.NET BinaryFormatter');

    const listed = inspector.listSaveFiles(gameDir, saveDir);
    expect(listed.some((f) => f.relativePath.includes('addressables'))).toBe(false);
    expect(listed.some((f) => f.relativePath.endsWith('.zip'))).toBe(false);
    expect(listed.some((f) => f.relativePath.endsWith('save15'))).toBe(true);
  });

  it('reads, edits, and re-encodes 2-line Header + Base64-GZip JSON Unity save files (e.g. V-Lover)', () => {
    const dataDir = makeTempDir('unitrans-data-');
    const saveDir = makeTempDir('unitrans-save-');
    const store = new ProfileStore(dataDir);
    const inspector = new SaveInspectorService(store);

    const saveFile = path.join(saveDir, 'save1.save');
    const header = { saveName: 'save1', dayPass: 1, format: 1 };
    const data = { m_actionPointAmount: 7, m_player: { m_parameters: [{ m_key: 'para_101', m_value: 500 }] } };
    const b64 = zlib.gzipSync(Buffer.from(JSON.stringify(data), 'utf-8')).toString('base64');
    fs.writeFileSync(saveFile, `${JSON.stringify(header)}\n${b64}`, 'utf-8');

    const read1 = inspector.readSaveFile(saveFile);
    expect(read1.format).toBe('header-gzip-json');
    const parsed = JSON.parse(read1.content);
    expect(parsed.header.saveName).toBe('save1');
    expect(parsed.data.m_player.m_parameters[0].m_value).toBe(500);

    parsed.data.m_player.m_parameters[0].m_value = 999999;
    const backup = inspector.writeSaveFileWithBackup('vlover', saveFile, JSON.stringify(parsed, null, 2), 'header-gzip-json');
    expect(fs.existsSync(backup.backupPath)).toBe(true);

    // Raw file must still be 2-line JSON header + H4sI... base64 gzip!
    const rawLines = fs.readFileSync(saveFile, 'utf-8').split('\n');
    expect(rawLines.length).toBe(2);
    expect(JSON.parse(rawLines[0]).saveName).toBe('save1');
    expect(rawLines[1].startsWith('H4sI')).toBe(true);

    const read2 = inspector.readSaveFile(saveFile);
    expect(JSON.parse(read2.content).data.m_player.m_parameters[0].m_value).toBe(999999);
  });

  it('encrypts, auto-decrypts (plain & GZip), edits, and restores Easy Save 3 (.es3) AES-128-CBC files', () => {
    const dataDir = makeTempDir('unitrans-es3-data-');
    const saveDir = makeTempDir('unitrans-es3-save-');
    const store = new ProfileStore(dataDir);
    const inspector = new SaveInspectorService(store);

    const password = 'wanzg!P*k';
    const sampleJson = JSON.stringify({
      money: { __type: 'int', value: 345143 },
      affection: { __type: 'float', value: 42.5 },
    });

    // 1. Plain AES-128-CBC (uncompressed) round-trip + wrong password rejection
    const plainEs3 = encryptEs3Buffer(sampleJson, password, false);
    expect(decryptEs3Buffer(plainEs3, 'wrong_password')).toBeNull();
    const decPlain = decryptEs3Buffer(plainEs3, password);
    expect(decPlain).not.toBeNull();
    expect(decPlain!.compressed).toBe(false);
    expect(JSON.parse(decPlain!.content).money.value).toBe(345143);

    // 2. GZip + AES-128-CBC round-trip via SaveInspectorService with auto-decrypt, re-encrypt, and backup restore
    const gzEs3File = path.join(saveDir, 'SaveFile.es3');
    fs.writeFileSync(gzEs3File, encryptEs3Buffer(sampleJson, password, true));

    expect(inspector.detectSaveFormat(gzEs3File)).toBe('es3-encrypted');
    const autoRead = inspector.readSaveFile(gzEs3File, [
      { password: 'password', source: 'default' },
      { password, source: 'resources.assets (ES3Defaults)' },
    ]);
    expect(autoRead.format).toBe('es3-encrypted');
    expect(autoRead.es3Decrypted).toBe(true);
    expect(autoRead.es3Compressed).toBe(true);
    expect(autoRead.es3Password).toBe(password);
    expect(JSON.parse(autoRead.content).money.value).toBe(345143);

    const edited = JSON.stringify({
      money: { __type: 'int', value: 999999 },
      affection: { __type: 'float', value: 100 },
    });
    const backup = inspector.writeSaveFileWithBackup('es3game', gzEs3File, edited, 'es3-encrypted', {
      es3Password: password,
      es3Compressed: true,
    });
    expect(fs.existsSync(backup.backupPath)).toBe(true);

    const reRead = inspector.tryDecryptEs3File(gzEs3File, password);
    expect(reRead?.es3Compressed).toBe(true);
    expect(JSON.parse(reRead!.content).money.value).toBe(999999);

    expect(inspector.restoreBackup('es3game', backup.id)).toBe(true);
    const restored = inspector.tryDecryptEs3File(gzEs3File, password);
    expect(JSON.parse(restored!.content).money.value).toBe(345143);
  });

  it('extracts ES3Defaults encryption password from Unity binary resources.assets', () => {
    // Build exact Unity 4-byte aligned binary record matching real resources.assets ES3Defaults layout
    const pad4 = (s: string) => {
      const b = Buffer.from(s, 'utf-8');
      const lenBuf = Buffer.alloc(4);
      lenBuf.writeUInt32LE(b.length, 0);
      const padLen = (4 - (b.length % 4)) % 4;
      return Buffer.concat([lenBuf, b, Buffer.alloc(padLen, 0)]);
    };
    const intBuf = (n: number) => {
      const b = Buffer.alloc(4);
      b.writeInt32LE(n, 0);
      return b;
    };

    const assetRecord = Buffer.concat([
      Buffer.alloc(16, 0),
      pad4('ES3Defaults'),
      intBuf(0), // location = File
      pad4('SaveFile.es3'),
      intBuf(1), // encryptionType = AES
      intBuf(1), // compressionType = Gzip
      pad4('t36gref9u84y7f43g'),
      Buffer.alloc(32, 0),
    ]);

    const hits = extractEs3CandidatesFromBuffer(assetRecord, 'resources.assets');
    expect(hits.some((h) => h.password === 't36gref9u84y7f43g')).toBe(true);

    const gameDir = makeTempDir('unitrans-es3-assets-');
    const dataDir = path.join(gameDir, 'MyGame_Data');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'resources.assets'), assetRecord);
    const scanned = scanGameAssetsForEs3Passwords(gameDir, dataDir);
    expect(scanned.some((h) => h.password === 't36gref9u84y7f43g')).toBe(true);
  });

  it('discovers saves inside *_Data/*.dat and BackupsFile_* folders automatically', () => {
    const dataDir = makeTempDir('unitrans-data-');
    const gameDir = makeTempDir('unitrans-game-');
    const unityData = path.join(gameDir, 'Island_Data');
    const backupAuto = path.join(gameDir, 'BackupsFile_Auto', '2026-12-24');
    fs.mkdirSync(unityData, { recursive: true });
    fs.mkdirSync(backupAuto, { recursive: true });

    fs.writeFileSync(path.join(unityData, 'file_island.dat'), '{"initialize":3,"gamePlay":675}', 'utf-8');
    fs.writeFileSync(path.join(unityData, 'file_island_cover.dat'), 'binaryimg', 'utf-8');
    fs.writeFileSync(path.join(unityData, 'app.info'), 'DefaultCompany\nIsland', 'utf-8');
    fs.writeFileSync(path.join(backupAuto, 'file_island.dat'), '{"initialize":3,"gamePlay":600}', 'utf-8');

    const store = new ProfileStore(dataDir);
    const inspector = new SaveInspectorService(store);
    const files = inspector.listSaveFiles(gameDir, '', unityData);

    const names = files.map((f) => f.relativePath);
    expect(names.some((n) => n.includes('Island_Data/file_island.dat'))).toBe(true);
    expect(names.some((n) => n.includes('BackupsFile_Auto/2026-12-24/file_island.dat'))).toBe(true);
    expect(names.some((n) => n.includes('app.info'))).toBe(false);
    expect(names.some((n) => n.includes('_cover.dat'))).toBe(false);

    // Also verify <Game>_Data/StreamingAssets/XML/*.xml saves (e.g. Mad Island) are discovered cleanly
    const xmlDir = path.join(unityData, 'StreamingAssets', 'XML');
    fs.mkdirSync(xmlDir, { recursive: true });
    fs.writeFileSync(path.join(xmlDir, 'SaveData01.xml'), '<?xml version="1.0"?><SaveDataBase><lives>3</lives></SaveDataBase>', 'utf-8');
    fs.writeFileSync(path.join(xmlDir, 'SaveSettings.xml'), '<?xml version="1.0"?><SettingsDatabase><lang>1</lang></SettingsDatabase>', 'utf-8');
    fs.writeFileSync(path.join(xmlDir, 'SaveImage01.png'), 'pngdata', 'utf-8');
    fs.writeFileSync(path.join(xmlDir, 'none.bat'), '', 'utf-8');

    const files2 = inspector.listSaveFiles(gameDir, '', unityData);
    const names2 = files2.map((f) => f.relativePath);
    expect(names2.some((n) => n === 'StreamingAssets/XML/SaveData01.xml')).toBe(true);
    expect(names2.some((n) => n === 'StreamingAssets/XML/SaveSettings.xml')).toBe(true);
    expect(names2.some((n) => n.endsWith('.png'))).toBe(false);
    expect(names2.some((n) => n.endsWith('.bat'))).toBe(false);
  });
});

describe('BridgeServer Loopback TCP NDJSON IPC', () => {
  it('completes handshake and bidirectional RPC with simulated Unity plugin', async () => {
    const dataDir = makeTempDir('unitrans-bridge-');
    const store = new ProfileStore(dataDir);
    const hub = new TranslationHub();
    const bridge = new BridgeServer(store, hub);

    const port = 39600 + Math.floor(Math.random() * 300);
    await bridge.start(port);

    const client = net.createConnection({ host: '127.0.0.1', port });
    try {
      await new Promise<void>((resolve) => client.once('connect', resolve));

      const connectedPromise = new Promise<any>((resolve) => bridge.once('game-connected', resolve));
      client.write(
        JSON.stringify({
          type: 'hello',
          gameId: 'testgame',
          productName: 'TestUnityVN',
          backend: 'mono',
          arch: 'x64',
        }) + '\n'
      );

      const status = await connectedPromise;
      expect(status.productName).toBe('TestUnityVN');

      // Parse NDJSON lines (BridgeServer pushes set_config + reload_translations on connect!)
      let recvBuf = '';
      const receivedTypes: string[] = [];
      client.on('data', (chunk) => {
        recvBuf += chunk.toString('utf-8');
        let nl: number;
        while ((nl = recvBuf.indexOf('\n')) >= 0) {
          const line = recvBuf.slice(0, nl).trim();
          recvBuf = recvBuf.slice(nl + 1);
          if (!line) continue;
          const msg = JSON.parse(line);
          receivedTypes.push(msg.type);
          if (msg.type === 'stat_write') {
            client.write(
              JSON.stringify({
                type: 'response',
                requestId: msg.requestId,
                ok: true,
                data: { id: msg.id, value: msg.value },
              }) + '\n'
            );
          }
        }
      });

      const rpcRes = await bridge.sendRpc('testgame', { type: 'stat_write', id: 'e_1', value: '99999' });
      expect(rpcRes.value).toBe('99999');
      expect(receivedTypes).toContain('stat_write');
    } finally {
      client.destroy();
      bridge.stop();
    }
  });

  it('pushes updated localCachePath, skipRefresh, and isolated targetLang cache on live language switch', async () => {
    const dataDir = makeTempDir('unitrans-bridge-lang-');
    const gameDir = makeTempDir('unitrans-bridge-game-');
    const runtimeCfgDir = path.join(gameDir, 'BepInEx', 'plugins', 'UniTrans');
    fs.mkdirSync(runtimeCfgDir, { recursive: true });
    fs.writeFileSync(
      path.join(runtimeCfgDir, 'unitrans_runtime.json'),
      JSON.stringify({ sourceLang: 'auto', targetLang: 'vi', localCachePath: 'old.json' }),
      'utf-8'
    );

    const store = new ProfileStore(dataDir);
    store.saveTranslations(
      'g_lang',
      { Load: { original: 'Load', translated: '로드', componentType: 'TMP', sceneName: 'Title', manual: false, updatedAt: '' } },
      'ko'
    );
    const launcher = new GameLauncherService(store, dataDir, dataDir);
    const hub = new TranslationHub();
    const bridge = new BridgeServer(store, hub);

    const port = 39700 + Math.floor(Math.random() * 200);
    await bridge.start(port);
    const client = net.createConnection({ host: '127.0.0.1', port });

    try {
      await new Promise<void>((resolve) => client.once('connect', resolve));
      const packets: any[] = [];
      let recvBuf = '';
      client.on('data', (chunk) => {
        recvBuf += chunk.toString('utf-8');
        let nl: number;
        while ((nl = recvBuf.indexOf('\n')) >= 0) {
          const line = recvBuf.slice(0, nl).trim();
          recvBuf = recvBuf.slice(nl + 1);
          if (line) packets.push(JSON.parse(line));
        }
      });

      const connectedPromise = new Promise<any>((resolve) => bridge.once('game-connected', resolve));
      client.write(JSON.stringify({ type: 'hello', gameId: 'g_lang', productName: 'LangTest', backend: 'il2cpp', arch: 'x64' }) + '\n');
      await connectedPromise;

      // Clear handshake packets then trigger live language switch to Korean
      await new Promise((r) => setTimeout(r, 80));
      packets.length = 0;

      const settings = { ...store.getSettings(), sourceLang: 'auto', targetLang: 'ko' };
      store.saveSettings(settings);
      bridge.broadcastSettingsUpdate(settings);

      await new Promise((r) => setTimeout(r, 100));
      const setCfg = packets.find((p) => p.type === 'set_config');
      const reload = packets.find((p) => p.type === 'reload_translations');
      expect(setCfg).toBeDefined();
      expect(setCfg.targetLang).toBe('ko');
      expect(setCfg.skipRefresh).toBe(true);
      expect(String(setCfg.localCachePath)).toContain('translations_flat_cache_ko.json');
      expect(reload).toBeDefined();
      expect(reload.clearExisting).toBe(true);
      expect(reload.entries.Load).toBe('로드');

      // Also verify on-disk unitrans_runtime.json language sync
      const synced = launcher.syncLanguageConfigOnDisk(
        {
          id: 'g_lang',
          name: 'LangTest',
          exePath: path.join(gameDir, 'LangTest.exe'),
          gameDir,
          dataDir: path.join(gameDir, 'LangTest_Data'),
          backend: 'il2cpp',
          arch: 'x64',
          unityVersion: '6000.2.6f2',
          companyName: 'Test',
          productName: 'LangTest',
          persistentDataPath: '',
          hasExistingBepInEx: true,
          hasUniTransPlugin: true,
          hasXUnityConflict: false,
          addedAt: new Date().toISOString(),
          runtimeConfig: {
            sourceLang: 'auto',
            targetLang: 'ko',
            translateNonJapanese: true,
            translationEnabled: true,
            autoResizeUi: true,
            forceFontOverride: false,
            fontOverrideName: 'Segoe UI',
            fontScale: 1,
          },
        },
        'auto',
        'ko'
      );
      expect(synced).toBe(true);
      const diskCfg = JSON.parse(fs.readFileSync(path.join(runtimeCfgDir, 'unitrans_runtime.json'), 'utf-8'));
      expect(diskCfg.targetLang).toBe('ko');
      expect(String(diskCfg.localCachePath)).toContain('translations_flat_cache_ko.json');
    } finally {
      client.destroy();
      bridge.stop();
    }
  });
});

describe('GameLauncherService BepInEx 6 IL2CPP Auto-Upgrade', () => {
  it('auto-upgrades legacy be.725 IL2CPP installs to latest Unity 6.2-safe build while preserving plugins', async () => {
    const dataDir = makeTempDir('unitrans-launcher-data-');
    const gameDir = makeTempDir('unitrans-launcher-game-');
    const pluginsRoot = makeTempDir('unitrans-compiled-plugins-');
    fs.mkdirSync(path.join(pluginsRoot, 'il2cpp'), { recursive: true });
    fs.writeFileSync(path.join(pluginsRoot, 'il2cpp', 'UniTrans.IL2CPP.dll'), 'il2cpp-v125');
    fs.writeFileSync(path.join(pluginsRoot, 'il2cpp', 'UniTrans.Core.dll'), 'core-v125');

    // Simulate legacy be.725 installation + custom user plugin
    fs.mkdirSync(path.join(gameDir, 'BepInEx', 'core'), { recursive: true });
    fs.mkdirSync(path.join(gameDir, 'BepInEx', 'interop'), { recursive: true });
    fs.mkdirSync(path.join(gameDir, 'BepInEx', 'plugins', 'OtherMod'), { recursive: true });
    fs.writeFileSync(path.join(gameDir, 'BepInEx', 'core', 'old-725.marker'), 'stale');
    fs.writeFileSync(path.join(gameDir, 'BepInEx', 'interop', 'stale-interop.dll'), 'stale');
    fs.writeFileSync(path.join(gameDir, 'BepInEx', 'plugins', 'OtherMod', 'mod.dll'), 'keep-me');
    fs.writeFileSync(
      path.join(gameDir, 'unitrans_manifest.json'),
      JSON.stringify({
        installedAt: '2026-12-24T00:00:00.000Z',
        backend: 'il2cpp',
        arch: 'x64',
        installedBepInEx: true,
        addedPaths: ['winhttp.dll'],
      })
    );

    const store = new ProfileStore(dataDir);
    const launcher = new GameLauncherService(store, pluginsRoot, pluginsRoot);

    // Stage a mock be.794 zip in the versioned runtime cache path
    const zipPath = launcher.getRuntimeZipPath('il2cpp', 'x64');
    expect(path.basename(zipPath)).toBe(`bepinex-il2cpp-be${BEPINEX_IL2CPP_BUILD}-x64.zip`);
    const z = new AdmZip();
    z.addFile('BepInEx/core/new-794.marker', Buffer.from('fresh-794'));
    z.writeZip(zipPath);

    await launcher.prepareAndDeploy({
      id: 'fallen_test',
      name: 'fallen',
      exePath: path.join(gameDir, 'fallen.exe'),
      gameDir,
      dataDir: path.join(gameDir, 'fallen_Data'),
      backend: 'il2cpp',
      arch: 'x64',
      unityVersion: '6000.2.6f2',
      companyName: 'cultparthia',
      productName: 'fallen',
      persistentDataPath: '',
      hasExistingBepInEx: true,
      hasUniTransPlugin: true,
      hasXUnityConflict: false,
      addedAt: new Date().toISOString(),
      runtimeConfig: {
        sourceLang: 'ja',
        targetLang: 'vi',
        translateNonJapanese: true,
        translationEnabled: true,
        autoResizeUi: true,
        forceFontOverride: true,
        fontOverrideName: 'Segoe UI',
        fontScale: 1,
      },
    });

    // Old be.725 core & stale interop removed, new be.794 extracted, other mods preserved, manifest upgraded!
    expect(fs.existsSync(path.join(gameDir, 'BepInEx', 'core', 'old-725.marker'))).toBe(false);
    expect(fs.existsSync(path.join(gameDir, 'BepInEx', 'interop', 'stale-interop.dll'))).toBe(false);
    expect(fs.existsSync(path.join(gameDir, 'BepInEx', 'core', 'new-794.marker'))).toBe(true);
    expect(fs.existsSync(path.join(gameDir, 'BepInEx', 'plugins', 'OtherMod', 'mod.dll'))).toBe(true);
    const updatedManifest = JSON.parse(fs.readFileSync(path.join(gameDir, 'unitrans_manifest.json'), 'utf-8'));
    expect(updatedManifest.bepinexBuild).toBe(BEPINEX_IL2CPP_BUILD);
  });
});

describe('Valve Steam Library Unity Game Scanner', () => {
  it('parses both modern and legacy libraryfolders.vdf formats cleanly', () => {
    const modernVdf = `
"libraryfolders"
{
  "0"
  {
    "path"    "C:\\\\Program Files (x86)\\\\Steam"
    "apps"
    {
      "228980"    "0"
      "123456"    "512000"
    }
  }
  "1"
  {
    "path"    "D:\\\\SteamLibrary"
  }
}`;
    expect(parseLibraryFoldersVdf(modernVdf)).toEqual([
      path.normalize('C:\\Program Files (x86)\\Steam'),
      path.normalize('D:\\SteamLibrary'),
    ]);

    const legacyVdf = `
"LibraryFolders"
{
  "TimeNextStatsReport" "1700000000"
  "1"   "E:\\\\Games\\\\SteamLibrary"
  "2"   "F:\\\\Steam"
}`;
    expect(parseLibraryFoldersVdf(legacyVdf)).toEqual([
      path.normalize('E:\\Games\\SteamLibrary'),
      path.normalize('F:\\Steam'),
    ]);
  });

  it('parses Steam appmanifest_*.acf and ignores non-Unity / helper executables', () => {
    const acf = `
"AppState"
{
  "appid"       "2456780"
  "name"        "Sample Steam VN"
  "StateFlags"  "4"
  "installdir"  "SampleSteamVN"
}`;
    const parsed = parseAppManifestAcf(acf);
    expect(parsed).toEqual({
      appId: '2456780',
      name: 'Sample Steam VN',
      installDir: 'SampleSteamVN',
      stateFlags: 4,
    });

    // Nested Unity game with UnityCrashHandler64.exe present
    const installDir = makeTempDir('unitrans-steam-game-');
    const nested = path.join(installDir, 'GameBuild');
    fs.mkdirSync(path.join(nested, 'SampleVN_Data', 'Managed'), { recursive: true });
    writeMinimalPe(path.join(nested, 'UnityCrashHandler64.exe'), 'x64');
    writeMinimalPe(path.join(nested, 'SampleVN.exe'), 'x64');
    fs.writeFileSync(path.join(nested, 'UnityPlayer.dll'), 'stub');

    const det = findUnityExeInGameDir(installDir);
    expect(det).not.toBeNull();
    expect(path.basename(det!.exePath)).toBe('SampleVN.exe');
    expect(det!.backend).toBe('mono');
  });

  it('scans multi-library Steam installs end-to-end and avoids non-Steam false positives', async () => {
    const steamRoot = makeTempDir('unitrans-steam-root-');
    const secondLib = makeTempDir('unitrans-steam-lib2-');

    const rootApps = path.join(steamRoot, 'steamapps');
    const lib2Apps = path.join(secondLib, 'steamapps');
    fs.mkdirSync(path.join(rootApps, 'common', 'NonUnityApp'), { recursive: true });
    fs.mkdirSync(path.join(lib2Apps, 'common', 'Il2CppHit', 'Il2CppHit_Data', 'il2cpp_data', 'Metadata'), {
      recursive: true,
    });

    const escLib2 = secondLib.replace(/\\/g, '\\\\');
    fs.writeFileSync(
      path.join(rootApps, 'libraryfolders.vdf'),
      `"libraryfolders"\n{\n  "0"\n  {\n    "path" "${steamRoot.replace(/\\/g, '\\\\')}"\n  }\n  "1"\n  {\n    "path" "${escLib2}"\n  }\n}`,
      'utf-8'
    );

    // Non-Unity app in library 0 (should be filtered out)
    fs.writeFileSync(
      path.join(rootApps, 'appmanifest_111111.acf'),
      `"AppState" { "appid" "111111" "name" "Unreal App" "installdir" "NonUnityApp" }`,
      'utf-8'
    );
    writeMinimalPe(path.join(rootApps, 'common', 'NonUnityApp', 'UnrealApp.exe'), 'x64');

    // Unity IL2CPP app in library 1 (should be discovered)
    fs.writeFileSync(
      path.join(lib2Apps, 'appmanifest_987654.acf'),
      `"AppState" { "appid" "987654" "name" "Steam Unity RPG" "installdir" "Il2CppHit" }`,
      'utf-8'
    );
    const unityExe = path.join(lib2Apps, 'common', 'Il2CppHit', 'Il2CppHit.exe');
    writeMinimalPe(unityExe, 'x64');
    fs.writeFileSync(path.join(lib2Apps, 'common', 'Il2CppHit', 'GameAssembly.dll'), 'stub');
    fs.writeFileSync(
      path.join(lib2Apps, 'common', 'Il2CppHit', 'Il2CppHit_Data', 'globalgamemanagers'),
      'hdr 6000.0.30f1 end'
    );

    const scan = await scanSteamUnityGames(new Set([unityExe.toLowerCase()]), [steamRoot]);
    const found = scan.games.find((g) => g.appId === '987654');
    expect(found).toBeDefined();
    expect(found!.name).toBe('Steam Unity RPG');
    expect(found!.backend).toBe('il2cpp');
    expect(found!.unityVersion).toBe('6000.0.30f1');
    expect(found!.alreadyAdded).toBe(true);
    expect(scan.games.some((g) => g.appId === '111111')).toBe(false);

    // Verify detectSteamMetaForExe recognizes real Steam library exe
    expect(detectSteamMetaForExe(unityExe)).toEqual({ appId: '987654', name: 'Steam Unity RPG' });

    // Standalone non-Steam game with leftover steam_appid.txt must NOT be misidentified as Steam Library game
    const standalone = makeTempDir('unitrans-standalone-');
    const standaloneExe = path.join(standalone, 'LocalGame.exe');
    writeMinimalPe(standaloneExe, 'x64');
    fs.writeFileSync(path.join(standalone, 'steam_appid.txt'), '987654', 'utf-8');
    expect(detectSteamMetaForExe(standaloneExe)).toBeNull();
  });
});

describe('External Uncensor Patch Manager (Smart Alignment, Auto-Backup & LIFO Restore)', () => {
  it('unwraps wrapper folders, aligns Unity _Data/StreamingAssets/DLLs, rejects Zip-Slip, and restores stacked patches byte-for-byte', () => {
    const dataDir = makeTempDir('unitrans-patch-store-');
    const gameDir = makeTempDir('unitrans-patch-game-');
    const unityData = path.join(gameDir, 'Mad Island_Data');
    fs.mkdirSync(path.join(unityData, 'StreamingAssets'), { recursive: true });

    const origResources = Buffer.from('ORIGINAL_RESOURCES_ASSETS_V1');
    const resourcesPath = path.join(unityData, 'resources.assets');
    fs.writeFileSync(resourcesPath, origResources);

    // 1. Verify Zip-Slip rejection + smart path alignment
    const mapped = resolvePatchTargetRelPaths(
      [
        'MadIsland_Uncensor_v1/Mad Island_Data/resources.assets',
        'MadIsland_Uncensor_v1/BepInEx/plugins/UncensorMod.dll',
        '../evil_escape.dll',
      ],
      gameDir,
      unityData
    );
    expect(mapped.get('MadIsland_Uncensor_v1/Mad Island_Data/resources.assets')).toBe('Mad Island_Data/resources.assets');
    expect(mapped.get('MadIsland_Uncensor_v1/BepInEx/plugins/UncensorMod.dll')).toBe('BepInEx/plugins/UncensorMod.dll');
    expect(mapped.has('../evil_escape.dll')).toBe(false);

    // 2. Build a real .zip uncensor patch overwriting resources.assets & adding a BepInEx plugin
    const zipSrc = path.join(makeTempDir('unitrans-patch-zips-'), 'MadIsland_Uncensor.zip');
    const z = new AdmZip();
    z.addFile('WrapperDir/Mad Island_Data/resources.assets', Buffer.from('PATCHED_UNCENSOR_V1'));
    z.addFile('WrapperDir/BepInEx/plugins/ExtraUncensor.dll', Buffer.from('EXTRA_PLUGIN_BYTES'));
    z.writeZip(zipSrc);

    const store = new ProfileStore(dataDir);
    const mgr = new UncensorPatchManager(store);
    const gameProfile: any = {
      id: 'mad_island_test',
      name: 'Mad Island',
      exePath: path.join(gameDir, 'Mad Island.exe'),
      gameDir,
      dataDir: unityData,
    };

    const sum1 = mgr.installFromSource(gameProfile, zipSrc);
    expect(sum1.totalFiles).toBe(2);
    expect(sum1.overwrittenCount).toBe(1);
    expect(sum1.addedCount).toBe(1);
    expect(fs.readFileSync(resourcesPath, 'utf-8')).toBe('PATCHED_UNCENSOR_V1');
    expect(fs.existsSync(path.join(gameDir, 'BepInEx', 'plugins', 'ExtraUncensor.dll'))).toBe(true);

    // 3. Install a SECOND stacked patch folder overwriting resources.assets again
    const patchDir2 = makeTempDir('unitrans-patch-dir2-');
    fs.writeFileSync(path.join(patchDir2, 'resources.assets'), 'PATCHED_UNCENSOR_V2');
    const sum2 = mgr.installFromSource(gameProfile, patchDir2);
    expect(sum2.overwrittenCount).toBe(1);
    expect(fs.readFileSync(resourcesPath, 'utf-8')).toBe('PATCHED_UNCENSOR_V2');
    expect(mgr.listPatches('mad_island_test').length).toBe(2);

    // 4. 1-click Restore Original (LIFO reverse order) restores exact ORIGINAL_RESOURCES_ASSETS_V1 and cleans up added files!
    const restored = mgr.restoreAllPatches(gameProfile);
    expect(restored.patchesRemoved).toBe(2);
    expect(restored.restoredFiles).toBe(2);
    expect(restored.removedFiles).toBe(1);
    expect(fs.readFileSync(resourcesPath).equals(origResources)).toBe(true);
    expect(fs.existsSync(path.join(gameDir, 'BepInEx', 'plugins', 'ExtraUncensor.dll'))).toBe(false);
    expect(mgr.listPatches('mad_island_test').length).toBe(0);

    // 5. Reject selecting the game's own directory (or parent containing gameDir) as a patch folder
    expect(() => mgr.installFromSource(gameProfile, gameDir)).toThrow(/game gốc/i);
  });

  it('opens each Unity game root folder directly for patch pickers without escaping into mixed multi-game folders', () => {
    const libraryRoot = makeTempDir('unitrans-mixed-lib-');
    const fallback = path.join(libraryRoot, 'Downloads');

    // Mixed library containing both Unity & non-Unity games plus an unrelated patch archive
    const unityFlatA = path.join(libraryRoot, '[Pack] SampleVN 64bit');
    const unityFlatB = path.join(libraryRoot, 'ActionRPG_1.0');
    const nonUnityUe5 = path.join(libraryRoot, 'UnrealTitle');
    fs.mkdirSync(path.join(unityFlatA, 'SampleVN_Data'), { recursive: true });
    fs.mkdirSync(path.join(unityFlatB, 'ActionRPG_Data'), { recursive: true });
    fs.mkdirSync(path.join(nonUnityUe5, 'Content', 'Paks'), { recursive: true });
    fs.writeFileSync(path.join(libraryRoot, 'OtherGame_uncensored_patch.zip'), 'stub');

    // Flat Unity games must stay inside their OWN root folder, never jump out to libraryRoot
    expect(resolveGamePatchBrowseDir(unityFlatA, fallback)).toBe(path.resolve(unityFlatA));
    expect(resolveGamePatchBrowseDir(unityFlatB, fallback)).toBe(path.resolve(unityFlatB));

    // Nested single-game wrapper folder (e.g. "SampleIsland/Sample Island/Sample Island.exe" + patch zip)
    const nestedOuter = path.join(libraryRoot, 'Sample island');
    const nestedInner = path.join(nestedOuter, 'Sample Island');
    fs.mkdirSync(path.join(nestedInner, 'Sample Island_Data'), { recursive: true });
    fs.writeFileSync(path.join(nestedOuter, 'SampleUncensor.zip'), 'stub');
    expect(resolveGamePatchBrowseDir(nestedInner, fallback)).toBe(path.resolve(nestedOuter));

    // Steam common library folder must stay inside the specific Steam Unity game folder
    const steamCommon = path.join(makeTempDir('unitrans-steam-'), 'steamapps', 'common');
    const steamGame = path.join(steamCommon, 'MyUnitySteamGame');
    fs.mkdirSync(path.join(steamGame, 'MyUnitySteamGame_Data'), { recursive: true });
    expect(resolveGamePatchBrowseDir(steamGame, fallback)).toBe(path.resolve(steamGame));
  });
});

describe('Persistent Data Storage, Legacy Auto-Migration & Hooked-Game Recovery', () => {
  it('resolves persistent AppData storage by default and supports explicit portable.mode opt-in', () => {
    const fakeAppData = makeTempDir('unitrans-appdata-');
    const fakeExeDir = makeTempDir('unitrans-exedir-');

    const resDefault = resolvePersistentDataDir({
      appDataDir: fakeAppData,
      isPackaged: true,
      portableBaseDir: fakeExeDir,
    });
    expect(resDefault.mode).toBe('persistent');
    expect(resDefault.dataDir).toBe(path.join(fakeAppData, 'UniTrans Studio', 'UniTransData'));
    expect(fs.existsSync(resDefault.dataDir)).toBe(true);

    // Explicit USB portable opt-in via portable.mode marker
    fs.writeFileSync(path.join(fakeExeDir, 'portable.mode'), '', 'utf-8');
    const resPortable = resolvePersistentDataDir({
      appDataDir: fakeAppData,
      isPackaged: true,
      portableBaseDir: fakeExeDir,
    });
    expect(resPortable.mode).toBe('portable');
    expect(resPortable.dataDir).toBe(path.join(fakeExeDir, 'UniTransData'));
  });

  it('merges legacy games.json, profiles, settings, and runtime ZIPs without overwriting newer target files', () => {
    const targetDir = makeTempDir('unitrans-target-data-');
    const legacyDir = makeTempDir('unitrans-legacy-data-');

    // Target already has gameA and a newer settings.json
    fs.mkdirSync(path.join(targetDir, 'profiles', 'idA'), { recursive: true });
    fs.writeFileSync(
      path.join(targetDir, 'games.json'),
      JSON.stringify([{ id: 'idA', name: 'Game A Newer', exePath: 'D:\\Games\\A\\GameA.exe' }]),
      'utf-8'
    );
    fs.writeFileSync(
      path.join(targetDir, 'settings.json'),
      JSON.stringify({ uiLanguage: 'en', batchSize: 25 }),
      'utf-8'
    );
    fs.writeFileSync(path.join(targetDir, 'profiles', 'idA', 'translations.json'), '{"hello":"newer"}', 'utf-8');

    // Legacy has gameA (duplicate) + gameB (missing in target) + older settings + profile B + BepInEx zip
    fs.mkdirSync(path.join(legacyDir, 'profiles', 'idA'), { recursive: true });
    fs.mkdirSync(path.join(legacyDir, 'profiles', 'idB'), { recursive: true });
    fs.mkdirSync(path.join(legacyDir, 'runtimes'), { recursive: true });
    fs.writeFileSync(
      path.join(legacyDir, 'games.json'),
      JSON.stringify([
        { id: 'idA', name: 'Game A Old', exePath: 'd:\\games\\a\\gamea.exe' },
        { id: 'idB', name: 'Game B Legacy', exePath: 'D:\\Games\\B\\GameB.exe' },
      ]),
      'utf-8'
    );
    fs.writeFileSync(
      path.join(legacyDir, 'settings.json'),
      JSON.stringify({ uiLanguage: 'vi', batchSize: 10 }),
      'utf-8'
    );
    fs.writeFileSync(path.join(legacyDir, 'profiles', 'idA', 'translations.json'), '{"hello":"older"}', 'utf-8');
    fs.writeFileSync(path.join(legacyDir, 'profiles', 'idB', 'translations.json'), '{"hi":"xin chao"}', 'utf-8');
    fs.writeFileSync(path.join(legacyDir, 'runtimes', 'bepinex-mono-x64.zip'), 'FAKE_ZIP_BYTES', 'utf-8');

    const summary = migrateLegacyDataDirs(targetDir, [legacyDir]);
    expect(summary.migratedGames).toBe(1);
    expect(summary.migratedProfiles).toBe(1);
    expect(summary.migratedSettings).toBe(false);
    expect(summary.migratedRuntimes).toBe(1);

    const mergedGames = JSON.parse(fs.readFileSync(path.join(targetDir, 'games.json'), 'utf-8'));
    expect(mergedGames.length).toBe(2);
    expect(mergedGames[0].name).toBe('Game A Newer');
    expect(mergedGames[1].name).toBe('Game B Legacy');

    // Target settings & existing profile files must remain untouched
    expect(JSON.parse(fs.readFileSync(path.join(targetDir, 'settings.json'), 'utf-8')).uiLanguage).toBe('en');
    expect(fs.readFileSync(path.join(targetDir, 'profiles', 'idA', 'translations.json'), 'utf-8')).toBe('{"hello":"newer"}');
    expect(fs.readFileSync(path.join(targetDir, 'profiles', 'idB', 'translations.json'), 'utf-8')).toBe('{"hi":"xin chao"}');
    expect(fs.existsSync(path.join(targetDir, 'runtimes', 'bepinex-mono-x64.zip'))).toBe(true);
  });

  it('scans nested folders for previously hooked Unity games and recovers runtimeConfig', () => {
    const gamesRoot = makeTempDir('unitrans-hooked-root-');

    // Nested hooked game 1 (e.g. Root/Pack/GameOne/GameOne.exe)
    const g1Dir = path.join(gamesRoot, 'Pack', 'GameOne');
    fs.mkdirSync(path.join(g1Dir, 'GameOne_Data', 'Managed'), { recursive: true });
    fs.mkdirSync(path.join(g1Dir, 'BepInEx', 'plugins', 'UniTrans'), { recursive: true });
    const g1Exe = path.join(g1Dir, 'GameOne.exe');
    writeMinimalPe(g1Exe, 'x64');
    fs.writeFileSync(path.join(g1Dir, 'UnityPlayer.dll'), 'stub');
    fs.writeFileSync(path.join(g1Dir, 'GameOne_Data', 'globalgamemanagers'), 'hdr 2021.3.45f2 end');
    fs.writeFileSync(path.join(g1Dir, 'unitrans_manifest.json'), JSON.stringify({ installedBepInEx: true }), 'utf-8');
    fs.writeFileSync(
      path.join(g1Dir, 'BepInEx', 'plugins', 'UniTrans', 'unitrans_runtime.json'),
      JSON.stringify({ unmosaicEnabled: true, fontScale: 1.15, targetLang: 'vi' }),
      'utf-8'
    );

    // Unhooked Unity game 2 — must NOT be returned
    const g2Dir = path.join(gamesRoot, 'UnhookedGame');
    fs.mkdirSync(path.join(g2Dir, 'UnhookedGame_Data', 'Managed'), { recursive: true });
    writeMinimalPe(path.join(g2Dir, 'UnhookedGame.exe'), 'x64');
    fs.writeFileSync(path.join(g2Dir, 'UnityPlayer.dll'), 'stub');

    const found = scanHookedGamesInDir(gamesRoot, new Set());
    expect(found.length).toBe(1);
    expect(found[0].exePath.toLowerCase()).toBe(g1Exe.toLowerCase());
    expect(found[0].detection.backend).toBe('mono');
    expect(found[0].alreadyAdded).toBe(false);
    expect(found[0].recoveredRuntimeConfig?.unmosaicEnabled).toBe(true);
    expect(found[0].recoveredRuntimeConfig?.fontScale).toBe(1.15);

    // Re-scan with g1Exe in existing set marks alreadyAdded = true
    const foundAgain = scanHookedGamesInDir(gamesRoot, new Set([g1Exe.toLowerCase()]));
    expect(foundAgain[0].alreadyAdded).toBe(true);
  });

  it('detects encrypted IL2CPP global-metadata.dat, blocks unsafe hook deploy, diagnoses logs, and preserves game changelog on unhook', async () => {
    const dataDir = makeTempDir('unitrans-enc-data-');
    const gameDir = makeTempDir('unitrans-enc-game-');
    const unityData = path.join(gameDir, 'ProtectedGame_Data');
    const metaDir = path.join(unityData, 'il2cpp_data', 'Metadata');
    fs.mkdirSync(metaDir, { recursive: true });
    const exePath = path.join(gameDir, 'ProtectedGame.exe');
    writeMinimalPe(exePath, 'x64');
    fs.writeFileSync(path.join(gameDir, 'GameAssembly.dll'), 'stub');
    fs.writeFileSync(path.join(gameDir, 'UnityPlayer.dll'), 'stub');
    fs.writeFileSync(path.join(gameDir, 'changelog.txt'), 'Game own changelog - must never be deleted');

    // 1. Valid unencrypted Unity IL2CPP metadata header (magic 0xFAB11BAF + version 29)
    const validHdr = Buffer.alloc(16);
    validHdr.writeUInt32LE(0xfab11baf, 0);
    validHdr.writeInt32LE(29, 4);
    fs.writeFileSync(path.join(metaDir, 'global-metadata.dat'), validHdr);
    expect(detectEncryptedIl2CppMetadata(unityData)).toBe(false);
    expect(detectUnityGame(exePath).hasEncryptedMetadata).toBe(false);

    // 2. Encrypted metadata header (non-magic bytes)
    const encHdr = Buffer.from([0x1b, 0x81, 0xe1, 0x1f, 0xb1, 0x4f, 0xdc, 0xe5, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    fs.writeFileSync(path.join(metaDir, 'global-metadata.dat'), encHdr);
    expect(detectEncryptedIl2CppMetadata(unityData)).toBe(true);
    expect(detectUnityGame(exePath).hasEncryptedMetadata).toBe(true);

    // 3. prepareAndDeploy refuses to inject BepInEx into encrypted IL2CPP game
    const store = new ProfileStore(dataDir);
    const launcher = new GameLauncherService(store, dataDir, dataDir);
    const profile: any = {
      id: 'enc_test',
      name: 'ProtectedGame',
      exePath,
      gameDir,
      dataDir: unityData,
      backend: 'il2cpp',
      arch: 'x64',
      unityVersion: '2022.3.62f3',
      companyName: 'Test',
      productName: 'ProtectedGame',
      persistentDataPath: '',
      hasExistingBepInEx: false,
      hasUniTransPlugin: false,
      hasXUnityConflict: false,
      hasEncryptedMetadata: true,
      addedAt: new Date().toISOString(),
      runtimeConfig: {
        sourceLang: 'auto',
        targetLang: 'vi',
        translateNonJapanese: true,
        translationEnabled: true,
        autoResizeUi: true,
        forceFontOverride: false,
        fontOverrideName: 'Segoe UI',
        fontScale: 1,
      },
    };
    await expect(launcher.prepareAndDeploy(profile)).rejects.toThrow(/global-metadata\.dat/i);

    // 4. diagnoseBepInExLaunchFailure extracts clear message from BepInEx/LogOutput.log
    fs.mkdirSync(path.join(gameDir, 'BepInEx'), { recursive: true });
    fs.writeFileSync(
      path.join(gameDir, 'BepInEx', 'LogOutput.log'),
      '[Error :InteropManager] System.FormatException: Invalid or corrupt metadata (magic number check failed)',
      'utf-8'
    );
    expect(launcher.diagnoseBepInExLaunchFailure(gameDir)).toMatch(/global-metadata\.dat/i);

    // 5. cleanUnhook removes BepInEx/winhttp.dll while preserving game's own changelog.txt!
    fs.writeFileSync(path.join(gameDir, 'winhttp.dll'), 'doorstop');
    fs.writeFileSync(
      path.join(gameDir, 'unitrans_manifest.json'),
      JSON.stringify({ installedAt: '', backend: 'il2cpp', arch: 'x64', installedBepInEx: true, addedPaths: ['winhttp.dll', 'BepInEx/core/BepInEx.Core.dll'] }),
      'utf-8'
    );
    launcher.cleanUnhook(profile);
    expect(fs.existsSync(path.join(gameDir, 'winhttp.dll'))).toBe(false);
    expect(fs.existsSync(path.join(gameDir, 'BepInEx'))).toBe(false);
    expect(fs.existsSync(path.join(gameDir, 'changelog.txt'))).toBe(true);
  });
});

describe('Screen OCR Service (Windows Native WinRT OCR & Text Cleanup)', () => {
  it('cleans CJK inter-character spaces from Windows OCR while preserving Latin spacing and fuzzy-deduplicating jitter', () => {
    expect(cleanOcrText(['New Game / 涼 花 ち ゃ ん の 悩 み', '  次 へ 進 む  '], 'ja')).toBe(
      'New Game / 涼花ちゃんの悩み\n次へ進む'
    );
    expect(cleanOcrText('Hello   world   from   game', 'en-US')).toBe('Hello world from game');

    expect(isSimilarOcrText('涼花ちゃんの悩みは深いですね', '涼花ちゃんの悩みは深いですね')).toBe(true);
    expect(isSimilarOcrText('涼花ちゃんの悩みは深いですね！', '涼花ちゃんの悩みは深いですね.')).toBe(true);
    expect(isSimilarOcrText('おはようございます', 'こんばんは世界')).toBe(false);

    const installed = [
      { tag: 'en-US', displayName: 'English (United States)' },
      { tag: 'ja', displayName: 'Japanese' },
    ];
    expect(resolveBestOcrLang('auto', 'ja', installed)).toBe('ja');
    expect(resolveBestOcrLang('auto', 'en', installed)).toBe('en-US');
    expect(resolveBestOcrLang('en-US', 'ja', installed)).toBe('en-US');
    expect(resolveBestOcrLang('auto', 'auto', installed)).toBe('ja');
  });

  it('lists installed Windows OCR recognizer languages cleanly via persistent WinRT worker', async () => {
    const dataDir = makeTempDir('unitrans-ocr-test-');
    const store = new ProfileStore(dataDir);
    const hub = new TranslationHub();
    const ocr = new ScreenOcrService(store, hub);
    try {
      const langs = await ocr.listLanguages();
      expect(Array.isArray(langs)).toBe(true);
      expect(langs.length).toBeGreaterThan(0);
      expect(langs[0].tag.length).toBeGreaterThan(0);
    } finally {
      ocr.dispose();
    }
  });
});
