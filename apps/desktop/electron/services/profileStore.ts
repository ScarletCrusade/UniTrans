import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  AppSettings,
  Es3KeyRecord,
  GlossaryRule,
  HarmonyPatchRuleRecord,
  OcrConfig,
  TranslationEntry,
  UnityGameProfile,
} from '../../shared/types';
import {
  ensureUnmaskedRichText,
  hasResidualRichTextTokens,
  isCorruptedCachedTranslation,
} from './richTextMasker';

export const DEFAULT_R18_VN_VI_PROMPT = `Bạn là dịch giả chuyên dịch game Visual Novel / RPG 18+ Nhật Bản sang tiếng Việt tự nhiên, truyền cảm và chính xác ngữ cảnh.
Quy tắc bắt buộc:
1. Dịch ĐẦY ĐỦ sắc thái cảm xúc, xưng hô phù hợp hoàn cảnh (anh/em, tôi/cậu, tiền bối/hậu bối, ngài/tôi...), KHÔNG kiểm duyệt, KHÔNG làm nhạt hay né tránh thuật ngữ người lớn/R18 nếu xuất hiện trong nguyên tác.
2. Giữ nguyên tuyệt đối mọi token dạng [[T0]], [[T1]], biến {0}, %s, ký tự xuống dòng \\n và thẻ rich-text nếu có.
3. Đối với nút bấm UI/Menu ngắn (ví dụ セーブ, ロード, 設定, 戻る), dịch thật ngắn gọn, chuẩn thuật ngữ game (Lưu, Tải, Cài đặt, Quay lại) để không tràn khung giao diện.
4. Tuân thủ nghiêm ngặt bảng từ điển (Glossary) nếu được cung cấp.
5. CHỈ trả về JSON hợp lệ đúng định dạng yêu cầu, không thêm giải thích thừa.`;

export function createDefaultOcrConfig(): OcrConfig {
  return {
    ocrLang: 'auto',
    region: null,
    intervalMs: 250,
    fontSize: 20,
    bgOpacity: 0.78,
    showOriginal: true,
    clickThrough: false,
    hideFromCapture: true,
    overlayBounds: null,
  };
}

export function createDefaultSettings(): AppSettings {
  return {
    uiLanguage: 'vi',
    ipcPort: 39555,
    activeProvider: 'google_free',
    sourceLang: 'ja',
    targetLang: 'vi',
    batchSize: 20,
    promptPreset: 'r18_vn_vi',
    customPrompt: DEFAULT_R18_VN_VI_PROMPT,
    providers: {
      google_free: { apiKey: '', baseUrl: 'https://translate.googleapis.com', model: 'gtx', temperature: 0.2 },
      bing_free: { apiKey: '', baseUrl: 'https://api-edge.cognitive.microsofttranslator.com', model: 'edge', temperature: 0.2 },
      gemini: { apiKey: '', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-3.8-flash', temperature: 0.3 },
      openai: { apiKey: '', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', temperature: 0.3 },
      claude: { apiKey: '', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-haiku-4-5-20251001', temperature: 0.3 },
      deepl: { apiKey: '', baseUrl: 'https://api-free.deepl.com/v2', model: 'default', temperature: 0.2 },
      ollama: { apiKey: '', baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:7b', temperature: 0.3 },
      lmstudio: { apiKey: 'lm-studio', baseUrl: 'http://127.0.0.1:1234/v1', model: 'local-model', temperature: 0.3 },
      sakura: { apiKey: 'sakura', baseUrl: 'http://127.0.0.1:8080/v1', model: 'sakura-14b-qwen2.5-v1.0', temperature: 0.2 },
    },
    ocr: createDefaultOcrConfig(),
  };
}

export class ProfileStore {
  public readonly baseDataDir: string;
  private readonly settingsPath: string;
  private readonly gamesPath: string;
  private readonly profilesDir: string;

  constructor(baseDataDir: string) {
    this.baseDataDir = path.resolve(baseDataDir);
    this.settingsPath = path.join(this.baseDataDir, 'settings.json');
    this.gamesPath = path.join(this.baseDataDir, 'games.json');
    this.profilesDir = path.join(this.baseDataDir, 'profiles');
    fs.mkdirSync(this.profilesDir, { recursive: true });
  }

  public getGameProfileDir(gameId: string): string {
    const dir = path.join(this.profilesDir, gameId);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  public getSettings(): AppSettings {
    const defaults = createDefaultSettings();
    if (!fs.existsSync(this.settingsPath)) {
      this.saveSettings(defaults);
      return defaults;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.settingsPath, 'utf-8'));
      const merged: AppSettings = {
        ...defaults,
        ...raw,
        providers: {
          ...defaults.providers,
          ...(raw.providers || {}),
        },
        ocr: {
          ...createDefaultOcrConfig(),
          ...(raw.ocr || {}),
        },
      };
      // Auto-migrate retired Gemini models so existing users don't hit 404
      const retiredGemini = ['gemini-2.0-flash', 'gemini-1.5-flash', 'gemini-1.5-pro', 'gemini-pro'];
      if (retiredGemini.includes((merged.providers.gemini?.model || '').trim())) {
        merged.providers.gemini = { ...merged.providers.gemini, model: 'gemini-3.8-flash' };
        this.saveSettings(merged);
      }
      // Auto-upgrade legacy v2.2.0 default 850ms OCR interval to fast 250ms zero-PNG polling
      if (merged.ocr && merged.ocr.intervalMs === 850) {
        merged.ocr.intervalMs = 250;
        this.saveSettings(merged);
      }
      return merged;
    } catch {
      return defaults;
    }
  }

  public saveSettings(settings: AppSettings): void {
    fs.mkdirSync(this.baseDataDir, { recursive: true });
    fs.writeFileSync(this.settingsPath, JSON.stringify(settings, null, 2), 'utf-8');
  }

  public getGames(): UnityGameProfile[] {
    if (!fs.existsSync(this.gamesPath)) return [];
    try {
      return JSON.parse(fs.readFileSync(this.gamesPath, 'utf-8')) as UnityGameProfile[];
    } catch {
      return [];
    }
  }

  public saveGames(games: UnityGameProfile[]): void {
    fs.mkdirSync(this.baseDataDir, { recursive: true });
    fs.writeFileSync(this.gamesPath, JSON.stringify(games, null, 2), 'utf-8');
  }

  public upsertGame(profile: UnityGameProfile): UnityGameProfile[] {
    const games = this.getGames();
    const idx = games.findIndex((g) => g.id === profile.id || g.exePath.toLowerCase() === profile.exePath.toLowerCase());
    if (idx >= 0) {
      games[idx] = { ...games[idx], ...profile, id: games[idx].id };
    } else {
      games.unshift(profile);
    }
    this.saveGames(games);
    return games;
  }

  public removeGame(gameId: string): UnityGameProfile[] {
    const games = this.getGames().filter((g) => g.id !== gameId);
    this.saveGames(games);
    return games;
  }

  public generateGameId(exePath: string): string {
    return crypto.createHash('sha1').update(exePath.toLowerCase()).digest('hex').slice(0, 12);
  }

  // --- Translations DB per game & target language ---
  private getTranslationFilePath(gameId: string, targetLang?: string): string {
    const dir = this.getGameProfileDir(gameId);
    const lang = (targetLang || 'vi').trim().toLowerCase();
    // Preserve backward compatibility with existing translations.json for default 'vi'
    if (lang === 'vi') return path.join(dir, 'translations.json');
    return path.join(dir, `translations_${lang}.json`);
  }

  public getFlatCachePath(gameId: string, targetLang?: string): string {
    const dir = this.getGameProfileDir(gameId);
    const lang = (targetLang || 'vi').trim().toLowerCase();
    if (lang === 'vi') return path.join(dir, 'translations_flat_cache.json');
    return path.join(dir, `translations_flat_cache_${lang}.json`);
  }

  public getTranslations(gameId: string, targetLang?: string): Record<string, TranslationEntry> {
    const file = this.getTranslationFilePath(gameId, targetLang);
    if (!fs.existsSync(file)) return {};
    try {
      const map = JSON.parse(fs.readFileSync(file, 'utf-8')) as Record<string, TranslationEntry>;
      // Auto-heal residual [[T0]]/[[T1]] markers and prune legacy corrupted sprite/% entries
      let healed = false;
      for (const [orig, entry] of Object.entries(map)) {
        if (!entry?.translated) continue;
        if (hasResidualRichTextTokens(entry.translated)) {
          entry.translated = ensureUnmaskedRichText(orig, entry.translated);
          healed = true;
        }
        if (!entry.manual && isCorruptedCachedTranslation(orig, entry.translated)) {
          delete map[orig];
          healed = true;
        }
      }
      if (healed) {
        this.saveTranslations(gameId, map, targetLang);
      }
      return map;
    } catch {
      return {};
    }
  }

  public saveTranslations(gameId: string, map: Record<string, TranslationEntry>, targetLang?: string): void {
    const file = this.getTranslationFilePath(gameId, targetLang);
    fs.writeFileSync(file, JSON.stringify(map, null, 2), 'utf-8');
    // Also write flat cache JSON consumed by Unity runtime plugin for instant offline playback
    const flat: Record<string, string> = {};
    for (const [k, v] of Object.entries(map)) {
      if (v.translated) flat[k] = v.translated;
    }
    fs.writeFileSync(this.getFlatCachePath(gameId, targetLang), JSON.stringify(flat), 'utf-8');
  }

  public upsertTranslation(gameId: string, entry: TranslationEntry, targetLang?: string): void {
    const map = this.getTranslations(gameId, targetLang);
    map[entry.original] = entry;
    this.saveTranslations(gameId, map, targetLang);
  }

  // --- Glossary per game ---
  public getGlossary(gameId: string): GlossaryRule[] {
    const file = path.join(this.getGameProfileDir(gameId), 'glossary.json');
    if (!fs.existsSync(file)) return [];
    try {
      return JSON.parse(fs.readFileSync(file, 'utf-8')) as GlossaryRule[];
    } catch {
      return [];
    }
  }

  public saveGlossary(gameId: string, rules: GlossaryRule[]): void {
    const file = path.join(this.getGameProfileDir(gameId), 'glossary.json');
    fs.writeFileSync(file, JSON.stringify(rules, null, 2), 'utf-8');
  }

  // --- Pinned Stat Bookmarks ---
  public getStatBookmarks(gameId: string): Array<{ path: string; label: string; lastValue: string }> {
    const file = path.join(this.getGameProfileDir(gameId), 'stat_bookmarks.json');
    if (!fs.existsSync(file)) return [];
    try {
      return JSON.parse(fs.readFileSync(file, 'utf-8'));
    } catch {
      return [];
    }
  }

  public saveStatBookmarks(gameId: string, bookmarks: Array<{ path: string; label: string; lastValue: string }>): void {
    const file = path.join(this.getGameProfileDir(gameId), 'stat_bookmarks.json');
    fs.writeFileSync(file, JSON.stringify(bookmarks, null, 2), 'utf-8');
  }

  // --- Discovered / Saved Easy Save 3 (.es3) Encryption Passwords per game ---
  public getEs3Keys(gameId: string): Es3KeyRecord[] {
    const file = path.join(this.getGameProfileDir(gameId), 'es3_keys.json');
    if (!fs.existsSync(file)) return [];
    try {
      const arr = JSON.parse(fs.readFileSync(file, 'utf-8'));
      return Array.isArray(arr) ? arr : [];
    } catch {
      return [];
    }
  }

  public addEs3Key(gameId: string, password: string, source: string): Es3KeyRecord[] {
    if (!password) return this.getEs3Keys(gameId);
    const list = this.getEs3Keys(gameId).filter((k) => k.password !== password);
    list.unshift({ password, source, updatedAt: new Date().toISOString() });
    const trimmed = list.slice(0, 20);
    const file = path.join(this.getGameProfileDir(gameId), 'es3_keys.json');
    fs.writeFileSync(file, JSON.stringify(trimmed, null, 2), 'utf-8');
    return trimmed;
  }

  // --- Saved Harmony Method Patch Rules per game (auto-reapplied on connect) ---
  public getHarmonyPatches(gameId: string): HarmonyPatchRuleRecord[] {
    const file = path.join(this.getGameProfileDir(gameId), 'harmony_patches.json');
    if (!fs.existsSync(file)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  public saveHarmonyPatches(gameId: string, rules: HarmonyPatchRuleRecord[]): void {
    const file = path.join(this.getGameProfileDir(gameId), 'harmony_patches.json');
    fs.writeFileSync(file, JSON.stringify(rules, null, 2), 'utf-8');
  }
}
