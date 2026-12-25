import {
  AppSettings,
  GlossaryRule,
  TranslationEntry,
  TranslationProviderId,
} from '../../shared/types';
import { DEFAULT_R18_VN_VI_PROMPT } from './profileStore';

export interface BatchItemInput {
  key: string;
  original: string;
  masked: string;
  componentType?: string;
}

export interface BatchItemOutput {
  key: string;
  translated: string;
}

export const LANG_NAMES: Record<string, string> = {
  ja: 'Japanese',
  en: 'English',
  vi: 'Vietnamese',
  th: 'Thai',
  id: 'Indonesian (Bahasa Indonesia)',
  ms: 'Malay (Bahasa Melayu)',
  tl: 'Filipino (Tagalog)',
  my: 'Burmese (Myanmar)',
  km: 'Khmer (Cambodian)',
  lo: 'Lao',
  ko: 'Korean',
  ru: 'Russian',
  pt: 'Portuguese',
  zh: 'Chinese (Simplified)',
  auto: 'Auto-detected source language',
};

export function mapGoogleLangCode(lang: string): string {
  const norm = (lang || 'auto').trim().toLowerCase();
  if (norm === 'zh' || norm === 'zh-cn') return 'zh-CN';
  if (norm === 'zh-tw' || norm === 'zh-hant') return 'zh-TW';
  if (norm === 'fil') return 'tl';
  return norm;
}

export function mapBingLangCode(lang: string): string {
  const norm = (lang || '').trim().toLowerCase();
  if (!norm || norm === 'auto') return 'auto-detect';
  if (norm === 'zh' || norm === 'zh-cn') return 'zh-Hans';
  if (norm === 'zh-tw' || norm === 'zh-hant') return 'zh-Hant';
  if (norm === 'tl') return 'fil';
  return norm;
}

const DEEPL_TARGET_MAP: Record<string, string> = {
  en: 'EN-US',
  vi: 'VI',
  th: 'TH',
  id: 'ID',
  ko: 'KO',
  ru: 'RU',
  pt: 'PT-BR',
  zh: 'ZH',
  ja: 'JA',
};

const DEEPL_UNSUPPORTED = new Set(['ms', 'tl', 'my', 'km', 'lo']);

const PROMPT_PRESETS: Record<string, string> = {
  r18_vn_vi: DEFAULT_R18_VN_VI_PROMPT,
  natural_vi:
    'Bạn là dịch giả game chuyên nghiệp dịch sang tiếng Việt tự nhiên, mượt mà. Giữ nguyên tuyệt đối các token [[T0]], [[T1]], biến {0}, %s, \\n. Dịch ngắn gọn cho nút UI/Menu. Chỉ trả về JSON hợp lệ.',
  natural_en:
    'You are an expert Japanese Visual Novel & RPG localizer translating into natural, vivid English. Do not censor mature/R18 content from the source. Preserve all [[T0]], [[T1]], {0}, %s, and \\n tokens strictly. Keep UI/menu buttons concise. Return ONLY valid JSON.',
  literal:
    'Translate accurately and faithfully preserving exact structure, [[T0]] tokens, variables {0}/%s, and line breaks. Return ONLY valid JSON.',
};

/**
 * Multi-provider Translation Hub supporting:
 * - Free (No API Key): Google Translate Free, Bing/Edge Translate Free
 * - Cloud AI LLMs: Gemini API, OpenAI/OpenRouter/DeepSeek, Anthropic Claude
 * - Machine API: DeepL Free & Pro
 * - Offline Local AI (Uncensored R18): Ollama, LM Studio, SakuraLLM
 * Plus Glossary enforcement & MTool ManualTransFile.json / XUnity import-export.
 */
interface BingWebSession {
  ig: string;
  iid: string;
  key: string;
  token: string;
  cookie: string;
  counter: number;
  expiresAt: number;
}

export class TranslationHub {
  private bingSession: BingWebSession | null = null;

  public async translateBatch(
    items: BatchItemInput[],
    settings: AppSettings,
    glossary: GlossaryRule[] = []
  ): Promise<BatchItemOutput[]> {
    if (!items.length) return [];

    const activeGlossary = glossary.filter((g) => g.enabled && g.source.trim() && g.target.trim());
    const provider = settings.activeProvider;

    switch (provider) {
      case 'google_free':
        return this.translateWithGoogleFree(items, settings, activeGlossary);
      case 'bing_free':
        return this.translateWithBingFree(items, settings, activeGlossary);
      case 'deepl':
        return this.translateWithDeepL(items, settings, activeGlossary);
      case 'gemini':
        return this.translateWithGemini(items, settings, activeGlossary);
      case 'claude':
        return this.translateWithClaude(items, settings, activeGlossary);
      case 'ollama':
        return this.translateWithOllama(items, settings, activeGlossary);
      case 'openai':
      case 'lmstudio':
      case 'sakura':
        return this.translateWithOpenAiCompatible(provider, items, settings, activeGlossary);
      default:
        return this.translateWithGoogleFree(items, settings, activeGlossary);
    }
  }

  public async listModels(
    provider: TranslationProviderId,
    settings: AppSettings
  ): Promise<{ ok: boolean; models: string[]; error?: string }> {
    try {
      const cfg = settings.providers[provider];
      if (provider === 'gemini') {
        if (!cfg.apiKey?.trim()) return { ok: false, models: [], error: 'Vui lòng nhập Gemini API Key trước khi tải danh sách model.' };
        const base = (cfg.baseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
        const resp = await fetchWithTimeout(`${base}/models?key=${encodeURIComponent(cfg.apiKey.trim())}`, { method: 'GET' }, 15000);
        if (!resp.ok) throw new Error(`Gemini HTTP ${resp.status}: ${await resp.text()}`);
        const data: any = await resp.json();
        const models: string[] = (data?.models || [])
          .filter((m: any) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
          .map((m: any) => String(m.name || '').replace(/^models\//, ''))
          .filter((id: string) => id && !id.includes('embedding') && !id.includes('aqa') && !id.includes('imagen'));
        // Prefer flash/newest models first
        models.sort((a, b) => {
          const score = (s: string) => (s.includes('flash') ? 20 : 0) + (s.includes('3.') ? 15 : s.includes('2.5') ? 10 : 0);
          return score(b) - score(a) || a.localeCompare(b);
        });
        return { ok: true, models };
      }

      if (provider === 'ollama') {
        const base = (cfg.baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
        const resp = await fetchWithTimeout(`${base}/api/tags`, { method: 'GET' }, 8000);
        if (!resp.ok) throw new Error(`Ollama HTTP ${resp.status}`);
        const data: any = await resp.json();
        const models = (data?.models || []).map((m: any) => String(m.name || '')).filter(Boolean);
        return { ok: true, models };
      }

      if (provider === 'openai' || provider === 'lmstudio' || provider === 'sakura') {
        const base = (cfg.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
        const headers: Record<string, string> = {};
        if (cfg.apiKey?.trim()) headers.Authorization = `Bearer ${cfg.apiKey.trim()}`;
        const resp = await fetchWithTimeout(`${base}/models`, { method: 'GET', headers }, 12000);
        if (!resp.ok) throw new Error(`${provider.toUpperCase()} HTTP ${resp.status}: ${await resp.text()}`);
        const data: any = await resp.json();
        const models = (data?.data || []).map((m: any) => String(m.id || '')).filter(Boolean).sort();
        return { ok: true, models };
      }

      return { ok: true, models: [] };
    } catch (err: any) {
      return { ok: false, models: [], error: formatFriendlyProviderError(provider, settings.providers[provider]?.baseUrl, err) };
    }
  }

  public async testConnection(
    provider: TranslationProviderId,
    settings: AppSettings
  ): Promise<{ ok: boolean; sample?: string; latencyMs: number; error?: string }> {
    const start = Date.now();
    try {
      const testSettings: AppSettings = { ...settings, activeProvider: provider };
      const res = await this.translateBatch(
        [{ key: 'test', original: 'おはようございます、先輩！', masked: 'おはようございます、先輩！', componentType: 'Dialogue' }],
        testSettings,
        []
      );
      const sample = res[0]?.translated || '';
      if (!sample) throw new Error('Empty translation returned.');
      return { ok: true, sample, latencyMs: Date.now() - start };
    } catch (err: any) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        error: formatFriendlyProviderError(provider, settings.providers[provider]?.baseUrl, err),
      };
    }
  }

  // =========================================================================
  // 1. GOOGLE TRANSLATE FREE (No API Key — True Multi-Batch POST + Fast Fallback)
  // =========================================================================
  private mapGoogleLang(lang: string): string {
    return mapGoogleLangCode(lang);
  }

  private async translateWithGoogleFree(
    items: BatchItemInput[],
    settings: AppSettings,
    glossary: GlossaryRule[]
  ): Promise<BatchItemOutput[]> {
    const sl = this.mapGoogleLang(settings.sourceLang || 'ja');
    const tl = this.mapGoogleLang(settings.targetLang || 'vi');

    const prepped = items.map((item) => ({
      item,
      ...applyPreGlossary(item.masked, glossary),
    }));

    // Split into HTTP-safe multi-q batches (max 25 lines and <= 4200 encoded bytes per POST)
    const groups: Array<typeof prepped> = [];
    let currentGroup: typeof prepped = [];
    let currentLen = 0;

    for (const entry of prepped) {
      const encodedLen = encodeURIComponent(entry.text).length + 3;
      if (currentGroup.length >= 25 || (currentGroup.length > 0 && currentLen + encodedLen > 4200)) {
        groups.push(currentGroup);
        currentGroup = [];
        currentLen = 0;
      }
      currentGroup.push(entry);
      currentLen += encodedLen;
    }
    if (currentGroup.length > 0) groups.push(currentGroup);

    const results: BatchItemOutput[] = [];
    // Run up to 3 multi-batch POST requests in parallel (~75 lines in ~250ms!)
    const groupConcurrency = 3;
    for (let i = 0; i < groups.length; i += groupConcurrency) {
      const slice = groups.slice(i, i + groupConcurrency);
      const batchOutputs = await Promise.all(
        slice.map((group) => this.translateGoogleMultiBatchGroup(group, sl, tl))
      );
      for (const out of batchOutputs) results.push(...out);
    }

    return results;
  }

  private async translateGoogleMultiBatchGroup(
    group: Array<{ item: BatchItemInput; text: string; replacements: Array<{ token: string; target: string }> }>,
    sl: string,
    tl: string
  ): Promise<BatchItemOutput[]> {
    // Attempt 1: Native multi-q POST endpoint (1 HTTP request for the entire group!)
    try {
      const body = group.map((g) => `q=${encodeURIComponent(g.text)}`).join('&');
      const url = `https://translate.googleapis.com/translate_a/t?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}`;
      const resp = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
          body,
        },
        15000
      );

      if (resp.ok) {
        const data: unknown = await resp.json();
        const parsed = parseGoogleMultiBatchResponse(data, group.length);
        if (parsed) {
          return group.map((g, idx) => ({
            key: g.item.key,
            translated: restorePostGlossary(parsed[idx] || g.item.masked, g.replacements),
          }));
        }
      }
    } catch {
      // Fall back transparently to high-concurrency single GET requests
    }

    // Fallback: parallel translate_a/single (concurrency 10)
    const fallbackOut: BatchItemOutput[] = [];
    const concurrency = 10;
    for (let i = 0; i < group.length; i += concurrency) {
      const sub = group.slice(i, i + concurrency);
      const subRes = await Promise.all(
        sub.map(async (g) => {
          const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sl)}&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(g.text)}`;
          const resp = await fetchWithTimeout(url, { method: 'GET' }, 15000);
          if (!resp.ok) throw new Error(`Google Free HTTP ${resp.status}`);
          const data: any = await resp.json();
          const joined = Array.isArray(data?.[0])
            ? data[0].map((seg: any) => (Array.isArray(seg) ? seg[0] || '' : '')).join('')
            : '';
          return {
            key: g.item.key,
            translated: restorePostGlossary(joined || g.item.masked, g.replacements),
          };
        })
      );
      fallbackOut.push(...subRes);
    }
    return fallbackOut;
  }

  // =========================================================================
  // 2. BING TRANSLATE FREE (Live Web Session ttranslatev3 — No API Key)
  // =========================================================================
  private static readonly BING_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

  private async getBingWebSession(forceRefresh = false): Promise<BingWebSession> {
    if (!forceRefresh && this.bingSession && Date.now() < this.bingSession.expiresAt) {
      return this.bingSession;
    }

    const page = await fetchWithTimeout(
      'https://www.bing.com/translator',
      { method: 'GET', headers: { 'User-Agent': TranslationHub.BING_UA } },
      15000
    );
    if (!page.ok) throw new Error(`Bing Translator page failed (${page.status})`);

    const rawCookies = typeof (page.headers as any).getSetCookie === 'function'
      ? ((page.headers as any).getSetCookie() as string[])
      : (page.headers.get('set-cookie') ? [page.headers.get('set-cookie')!] : []);
    const cookie = rawCookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ');

    const html = await page.text();
    const ig = (html.match(/IG:"([^"]+)"/) || [])[1];
    const iid = (html.match(/data-iid="([^"]+)"/) || [])[1] || 'translator.5023';
    const helper = html.match(/params_AbusePreventionHelper\s*=\s*\[(\d+),"([^"]+)",(\d+)\]/);
    if (!ig || !helper) {
      throw new Error('Không lấy được token phiên từ bing.com/translator.');
    }

    const lifetimeMs = Math.min(Number(helper[3]) || 600000, 8 * 60 * 1000);
    this.bingSession = {
      ig,
      iid,
      key: helper[1],
      token: helper[2],
      cookie,
      counter: 1,
      expiresAt: Date.now() + lifetimeMs - 15000,
    };
    return this.bingSession;
  }

  private mapBingLang(lang: string): string {
    return mapBingLangCode(lang);
  }

  private async translateSingleBingWeb(
    text: string,
    fromLang: string,
    toLang: string,
    retry = true
  ): Promise<string> {
    const session = await this.getBingWebSession(false);
    const seq = session.counter++;
    const url = `https://www.bing.com/ttranslatev3?isVertical=1&&IG=${encodeURIComponent(session.ig)}&IID=${encodeURIComponent(session.iid)}.${seq}`;

    const form = new URLSearchParams({
      fromLang,
      text,
      to: toLang,
      token: session.token,
      key: session.key,
    });

    const resp = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': TranslationHub.BING_UA,
          Referer: 'https://www.bing.com/translator',
          ...(session.cookie ? { Cookie: session.cookie } : {}),
        },
        body: form.toString(),
      },
      16000
    );

    if (!resp.ok) {
      this.bingSession = null;
      if (retry) return this.translateSingleBingWeb(text, fromLang, toLang, false);
      throw new Error(`Bing Free HTTP ${resp.status}`);
    }

    const data: any = await resp.json();
    if (data?.statusCode && data.statusCode !== 200) {
      this.bingSession = null;
      if (retry) return this.translateSingleBingWeb(text, fromLang, toLang, false);
      throw new Error(`Bing Free status ${data.statusCode}`);
    }

    const translated = data?.[0]?.translations?.[0]?.text;
    if (typeof translated === 'string' && translated.length > 0) {
      return translated;
    }

    if (retry) {
      this.bingSession = null;
      return this.translateSingleBingWeb(text, fromLang, toLang, false);
    }
    return text;
  }

  private async translateWithBingFree(
    items: BatchItemInput[],
    settings: AppSettings,
    glossary: GlossaryRule[]
  ): Promise<BatchItemOutput[]> {
    // Prime session once before fanning out concurrent calls
    await this.getBingWebSession(false);
    const fromLang = this.mapBingLang(settings.sourceLang || 'ja');
    const toLang = this.mapBingLang(settings.targetLang || 'vi');
    const preppedList = items.map((it) => ({ item: it, ...applyPreGlossary(it.masked, glossary) }));

    const results: BatchItemOutput[] = [];
    const concurrency = 6;
    for (let i = 0; i < preppedList.length; i += concurrency) {
      const slice = preppedList.slice(i, i + concurrency);
      const outSlice = await Promise.all(
        slice.map(async (entry) => {
          const translated = await this.translateSingleBingWeb(entry.text, fromLang, toLang);
          return {
            key: entry.item.key,
            translated: restorePostGlossary(translated || entry.item.masked, entry.replacements),
          };
        })
      );
      results.push(...outSlice);
    }
    return results;
  }

  // =========================================================================
  // 3. DEEPL API (Free & Pro Auto-detect)
  // =========================================================================
  private async translateWithDeepL(
    items: BatchItemInput[],
    settings: AppSettings,
    glossary: GlossaryRule[]
  ): Promise<BatchItemOutput[]> {
    const cfg = settings.providers.deepl;
    if (!cfg.apiKey?.trim()) throw new Error('Chưa nhập DeepL API Key trong Cài đặt.');

    const baseUrl = cfg.apiKey.trim().endsWith(':fx')
      ? 'https://api-free.deepl.com/v2/translate'
      : (cfg.baseUrl?.replace(/\/+$/, '') || 'https://api.deepl.com/v2') + '/translate';

    const targetCode = (settings.targetLang || 'vi').trim().toLowerCase();
    if (DEEPL_UNSUPPORTED.has(targetCode)) {
      throw new Error(
        `DeepL API chưa hỗ trợ ngôn ngữ đích "${LANG_NAMES[targetCode] || targetCode}". Hãy chuyển sang Google Translate Free, Bing/Edge Free, Gemini, OpenAI, Claude hoặc Ollama.`
      );
    }

    const preppedList = items.map((it) => applyPreGlossary(it.masked, glossary));
    const targetLang = DEEPL_TARGET_MAP[targetCode] || targetCode.toUpperCase();

    const payload: Record<string, any> = {
      text: preppedList.map((p) => p.text),
      target_lang: targetLang,
    };
    const sourceCode = (settings.sourceLang || 'auto').trim().toLowerCase();
    if (sourceCode && sourceCode !== 'auto' && !DEEPL_UNSUPPORTED.has(sourceCode)) {
      payload.source_lang = sourceCode === 'zh-cn' || sourceCode === 'zh-tw' ? 'ZH' : sourceCode.toUpperCase();
    }

    const resp = await fetchWithTimeout(
      baseUrl,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `DeepL-Auth-Key ${cfg.apiKey.trim()}`,
        },
        body: JSON.stringify(payload),
      },
      20000
    );
    if (!resp.ok) throw new Error(`DeepL HTTP ${resp.status}: ${await resp.text()}`);
    const data: any = await resp.json();

    return items.map((item, idx) => ({
      key: item.key,
      translated: restorePostGlossary(
        data?.translations?.[idx]?.text || item.masked,
        preppedList[idx].replacements
      ),
    }));
  }

  // =========================================================================
  // 4. GOOGLE GEMINI API
  // =========================================================================
  private async translateWithGemini(
    items: BatchItemInput[],
    settings: AppSettings,
    glossary: GlossaryRule[]
  ): Promise<BatchItemOutput[]> {
    const cfg = settings.providers.gemini;
    if (!cfg.apiKey?.trim()) throw new Error('Chưa nhập Gemini API Key trong Cài đặt.');

    const systemPrompt = buildLlmSystemPrompt(settings, glossary);
    const userPrompt = buildLlmBatchUserPrompt(items, settings);
    const base = (cfg.baseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
    const model = (cfg.model || 'gemini-3.8-flash').trim().replace(/^models\//, '');
    const url = `${base}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cfg.apiKey.trim())}`;

    const resp = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: {
            temperature: cfg.temperature ?? 0.3,
            responseMimeType: 'application/json',
          },
          safetySettings: [
            { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
            { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
            { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
            { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
          ],
        }),
      },
      30000
    );

    if (!resp.ok) throw new Error(`Gemini HTTP ${resp.status}: ${await resp.text()}`);
    const data: any = await resp.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    return parseLlmBatchResponse(rawText, items);
  }

  // =========================================================================
  // 5. ANTHROPIC CLAUDE API
  // =========================================================================
  private async translateWithClaude(
    items: BatchItemInput[],
    settings: AppSettings,
    glossary: GlossaryRule[]
  ): Promise<BatchItemOutput[]> {
    const cfg = settings.providers.claude;
    if (!cfg.apiKey?.trim()) throw new Error('Chưa nhập Claude API Key trong Cài đặt.');

    const base = (cfg.baseUrl || 'https://api.anthropic.com/v1').replace(/\/+$/, '');
    const resp = await fetchWithTimeout(
      `${base}/messages`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': cfg.apiKey.trim(),
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: cfg.model || 'claude-haiku-4-5-20251001',
          max_tokens: 4096,
          temperature: cfg.temperature ?? 0.3,
          system: buildLlmSystemPrompt(settings, glossary),
          messages: [{ role: 'user', content: buildLlmBatchUserPrompt(items, settings) }],
        }),
      },
      35000
    );

    if (!resp.ok) throw new Error(`Claude HTTP ${resp.status}: ${await resp.text()}`);
    const data: any = await resp.json();
    const rawText = data?.content?.[0]?.text || '';
    return parseLlmBatchResponse(rawText, items);
  }

  // =========================================================================
  // 6. OLLAMA LOCAL OFFLINE AI (Uncensored R18)
  // =========================================================================
  private async translateWithOllama(
    items: BatchItemInput[],
    settings: AppSettings,
    glossary: GlossaryRule[]
  ): Promise<BatchItemOutput[]> {
    const cfg = settings.providers.ollama;
    const base = (cfg.baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const resp = await fetchWithTimeout(
      `${base}/api/chat`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: cfg.model || 'qwen2.5:7b',
          stream: false,
          format: 'json',
          options: { temperature: cfg.temperature ?? 0.3 },
          messages: [
            { role: 'system', content: buildLlmSystemPrompt(settings, glossary) },
            { role: 'user', content: buildLlmBatchUserPrompt(items, settings) },
          ],
        }),
      },
      60000
    );

    if (!resp.ok) throw new Error(`Ollama HTTP ${resp.status}: ${await resp.text()}`);
    const data: any = await resp.json();
    const rawText = data?.message?.content || '';
    return parseLlmBatchResponse(rawText, items);
  }

  // =========================================================================
  // 7. OPENAI / OPENROUTER / DEEPSEEK / LM STUDIO / SAKURALLM
  // =========================================================================
  private async translateWithOpenAiCompatible(
    provider: 'openai' | 'lmstudio' | 'sakura',
    items: BatchItemInput[],
    settings: AppSettings,
    glossary: GlossaryRule[]
  ): Promise<BatchItemOutput[]> {
    const cfg = settings.providers[provider];
    if (provider === 'openai' && !cfg.apiKey?.trim()) {
      throw new Error('Chưa nhập OpenAI / OpenRouter API Key trong Cài đặt.');
    }

    const base = (cfg.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (cfg.apiKey?.trim()) headers.Authorization = `Bearer ${cfg.apiKey.trim()}`;

    const systemPrompt =
      provider === 'sakura'
        ? buildSakuraPrompt(settings, glossary)
        : buildLlmSystemPrompt(settings, glossary);

    const resp = await fetchWithTimeout(
      `${base}/chat/completions`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: cfg.model || 'gpt-4o-mini',
          temperature: cfg.temperature ?? 0.3,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: buildLlmBatchUserPrompt(items, settings) },
          ],
        }),
      },
      60000
    );

    if (!resp.ok) throw new Error(`${provider.toUpperCase()} HTTP ${resp.status}: ${await resp.text()}`);
    const data: any = await resp.json();
    const rawText = data?.choices?.[0]?.message?.content || '';
    return parseLlmBatchResponse(rawText, items);
  }
}

// =========================================================================
// MTOOL ManualTransFile.json & XUnity.AutoTranslator IMPORT / EXPORT
// =========================================================================
export function exportMToolManualTransJson(entries: Record<string, TranslationEntry>): string {
  const flat: Record<string, string> = {};
  for (const [orig, entry] of Object.entries(entries)) {
    if (entry.translated) flat[orig] = entry.translated;
  }
  return JSON.stringify(flat, null, 2);
}

export function importExternalTranslations(
  content: string,
  filename: string
): Record<string, TranslationEntry> {
  const result: Record<string, TranslationEntry> = {};
  const now = new Date().toISOString();
  const trimmed = content.trim();

  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed) as Record<string, any>;
    for (const [orig, val] of Object.entries(parsed)) {
      if (!orig) continue;
      if (typeof val === 'string' && val.trim()) {
        result[orig] = {
          original: orig,
          translated: val,
          componentType: 'Imported',
          sceneName: 'ManualTransFile',
          manual: true,
          updatedAt: now,
        };
      } else if (val && typeof val === 'object' && typeof val.translated === 'string') {
        result[orig] = {
          original: val.original || orig,
          translated: val.translated,
          componentType: val.componentType || 'Imported',
          sceneName: val.sceneName || '',
          manual: true,
          updatedAt: val.updatedAt || now,
        };
      }
    }
    return result;
  }

  // Support XUnity.AutoTranslator `_AutoGeneratedTranslations.txt` (`orig=trans` lines)
  if (filename.toLowerCase().endsWith('.txt') || trimmed.includes('=')) {
    const lines = trimmed.split(/\r?\n/);
    for (const line of lines) {
      if (!line || line.startsWith('//')) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx <= 0) continue;
      const orig = line.slice(0, eqIdx).replace(/\\n/g, '\n');
      const trans = line.slice(eqIdx + 1).replace(/\\n/g, '\n');
      if (orig && trans) {
        result[orig] = {
          original: orig,
          translated: trans,
          componentType: 'XUnityImport',
          sceneName: '',
          manual: true,
          updatedAt: now,
        };
      }
    }
  }
  return result;
}

// =========================================================================
// PROMPT & PARSING HELPERS
// =========================================================================
export function buildLlmSystemPrompt(settings: AppSettings, glossary: GlossaryRule[]): string {
  const srcCode = (settings.sourceLang || 'ja').trim().toLowerCase();
  const tgtCode = (settings.targetLang || 'vi').trim().toLowerCase();
  const src = LANG_NAMES[srcCode] || settings.sourceLang;
  const tgt = LANG_NAMES[tgtCode] || settings.targetLang;

  let basePrompt: string;
  if (settings.promptPreset === 'custom' && settings.customPrompt?.trim()) {
    basePrompt = settings.customPrompt.trim();
  } else if (settings.promptPreset === 'literal') {
    basePrompt = PROMPT_PRESETS.literal;
  } else if (settings.promptPreset === 'r18_vn_vi' && tgtCode !== 'vi') {
    basePrompt = `You are an expert Visual Novel & RPG game localizer translating into natural, expressive ${tgt}. Preserve full emotional tone and mature/R18 nuances from the source without censoring or softening them. Strictly keep all [[T0]], [[T1]], {0}, %s, and \\n tokens unchanged. Keep UI/menu buttons concise so they fit game widgets. Return ONLY valid JSON.`;
  } else if (settings.promptPreset === 'natural_vi' && tgtCode !== 'vi') {
    basePrompt = `You are a professional game localizer translating into natural, fluent ${tgt}. Strictly keep all [[T0]], [[T1]], {0}, %s, and \\n tokens unchanged. Keep UI/menu labels concise. Return ONLY valid JSON.`;
  } else if (settings.promptPreset === 'natural_en' && tgtCode !== 'en') {
    basePrompt = `You are an expert Visual Novel & RPG localizer translating into natural, vivid ${tgt}. Do not censor mature/R18 content from the source. Preserve all [[T0]], [[T1]], {0}, %s, and \\n tokens strictly. Keep UI/menu buttons concise. Return ONLY valid JSON.`;
  } else {
    basePrompt = PROMPT_PRESETS[settings.promptPreset] || DEFAULT_R18_VN_VI_PROMPT;
  }

  let prompt = `${basePrompt}\n\nSource language: ${src}\nTarget language: ${tgt}\nIMPORTANT: Write every translated value strictly in ${tgt}.`;
  if (glossary.length > 0) {
    const lines = glossary
      .slice(0, 60)
      .map((g) => `- "${g.source}" => "${g.target}"${g.note ? ` (${g.note})` : ''}`);
    prompt += `\n\nMandatory Glossary:\n${lines.join('\n')}`;
  }
  return prompt;
}

function buildSakuraPrompt(settings: AppSettings, glossary: GlossaryRule[]): string {
  const tgt = LANG_NAMES[settings.targetLang] || settings.targetLang;
  let prompt = `You are a light novel / visual novel translator specialized in translating Japanese text into natural ${tgt}. Keep [[T0]], [[T1]], {0}, %s, and \\n tokens unchanged. Output ONLY a JSON object mapping string IDs to translations.`;
  if (glossary.length > 0) {
    prompt += `\nGlossary:\n` + glossary.slice(0, 40).map((g) => `${g.source}->${g.target}`).join('\n');
  }
  return prompt;
}

export function buildLlmBatchUserPrompt(items: BatchItemInput[], settings: AppSettings): string {
  const obj: Record<string, string> = {};
  items.forEach((it, idx) => {
    obj[String(idx)] = it.masked;
  });
  const tgt = LANG_NAMES[settings.targetLang] || settings.targetLang;
  return `Translate every value in this JSON object into ${tgt}. Return ONLY a JSON object with the exact same numeric string keys ("0", "1", ...):\n${JSON.stringify(obj, null, 2)}`;
}

export function parseLlmBatchResponse(rawText: string, items: BatchItemInput[]): BatchItemOutput[] {
  let cleaned = (rawText || '').trim();
  // Strip ```json ... ``` markdown fences if present
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) cleaned = fenceMatch[1].trim();

  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }

  let parsed: Record<string, any> = {};
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    // Single-item plain text fallback
    if (items.length === 1 && rawText.trim()) {
      return [{ key: items[0].key, translated: rawText.trim() }];
    }
    throw new Error(`Không thể phân tích JSON từ AI: ${rawText.slice(0, 140)}`);
  }

  // Handle wrapped {"translations": {...}} shapes gracefully
  const dict: Record<string, any> =
    parsed && typeof parsed.translations === 'object' && !Array.isArray(parsed.translations)
      ? parsed.translations
      : parsed;

  return items.map((item, idx) => {
    const val = dict[String(idx)] ?? dict[item.key] ?? dict[item.masked];
    return {
      key: item.key,
      translated: typeof val === 'string' && val.trim() ? val.trim() : item.masked,
    };
  });
}

export function applyPreGlossary(
  text: string,
  glossary: GlossaryRule[]
): { text: string; replacements: Array<{ token: string; target: string }> } {
  let out = text;
  const replacements: Array<{ token: string; target: string }> = [];
  // Longest source terms first to avoid partial matches
  const sorted = [...glossary].sort((a, b) => b.source.length - a.source.length);
  sorted.forEach((rule, idx) => {
    if (out.includes(rule.source)) {
      const token = `[[G${idx}]]`;
      out = out.split(rule.source).join(token);
      replacements.push({ token, target: rule.target });
    }
  });
  return { text: out, replacements };
}

export function restorePostGlossary(
  text: string,
  replacements: Array<{ token: string; target: string }>
): string {
  let out = text;
  for (const r of replacements) {
    const num = r.token.replace(/\D/g, '');
    const rx = new RegExp(`\\[\\[\\s*G\\s*${num}\\s*\\]\\]`, 'gi');
    out = out.replace(rx, r.target);
  }
  return out;
}

export function parseGoogleMultiBatchResponse(data: unknown, expectedCount: number): string[] | null {
  if (expectedCount <= 0) return [];
  if (typeof data === 'string' && expectedCount === 1) return [data];
  if (!Array.isArray(data)) return null;

  // Case: single q with sl=auto -> ["translated", "ja"]
  if (
    expectedCount === 1 &&
    data.length === 2 &&
    typeof data[0] === 'string' &&
    typeof data[1] === 'string' &&
    data[1].length <= 8
  ) {
    return [data[0]];
  }

  if (data.length !== expectedCount) return null;

  const out: string[] = [];
  for (const item of data) {
    if (typeof item === 'string') {
      out.push(item);
    } else if (Array.isArray(item) && typeof item[0] === 'string') {
      out.push(item[0]);
    } else {
      return null;
    }
  }
  return out;
}

function formatFriendlyProviderError(
  provider: TranslationProviderId,
  baseUrl: string | undefined,
  err: any
): string {
  const msg = String(err?.message || err || 'Unknown error');
  const isConnErr =
    msg.toLowerCase().includes('fetch failed') ||
    msg.includes('ECONNREFUSED') ||
    msg.includes('AbortError') ||
    msg.includes('aborted');

  if (isConnErr && (provider === 'ollama' || provider === 'lmstudio' || provider === 'sakura')) {
    const names: Record<string, string> = {
      ollama: 'Ollama (cổng mặc định 11434 — cài từ ollama.com rồi chạy: ollama run qwen2.5:7b)',
      lmstudio: 'LM Studio (mở LM Studio → tab Developer → bấm Start Server ở cổng 1234)',
      sakura: 'SakuraLLM / llama-server (chạy local server ở cổng 8080 trước khi test)',
    };
    return `Không kết nối được tới server AI Offline tại ${baseUrl || 'localhost'}. Bạn cần cài và bật ${names[provider]} trên máy trước!`;
  }
  return msg;
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
