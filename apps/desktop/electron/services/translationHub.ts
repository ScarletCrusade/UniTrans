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

const LANG_NAMES: Record<string, string> = {
  ja: 'Japanese',
  vi: 'Vietnamese',
  en: 'English',
  zh: 'Chinese (Simplified)',
  ko: 'Korean',
  auto: 'Auto-detected source language',
};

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
export class TranslationHub {
  private bingToken: { token: string; expiresAt: number } | null = null;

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
      return { ok: false, latencyMs: Date.now() - start, error: err?.message || String(err) };
    }
  }

  // =========================================================================
  // 1. GOOGLE TRANSLATE FREE (No API Key — True Multi-Batch POST + Fast Fallback)
  // =========================================================================
  private mapGoogleLang(lang: string): string {
    const norm = (lang || 'auto').trim().toLowerCase();
    if (norm === 'zh') return 'zh-CN';
    if (norm === 'zh-tw' || norm === 'zh-hant') return 'zh-TW';
    return norm;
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
  // 2. BING / EDGE TRANSLATE FREE (No API Key, Native Batching)
  // =========================================================================
  private async getBingToken(): Promise<string> {
    if (this.bingToken && Date.now() < this.bingToken.expiresAt) {
      return this.bingToken.token;
    }
    const resp = await fetchWithTimeout('https://edge.microsoft.com/translate/auth', { method: 'GET' }, 12000);
    if (!resp.ok) throw new Error(`Edge Translate auth failed (${resp.status})`);
    const token = (await resp.text()).trim();
    this.bingToken = { token, expiresAt: Date.now() + 8 * 60 * 1000 };
    return token;
  }

  private mapBingLang(lang: string): string {
    const norm = (lang || '').trim().toLowerCase();
    if (norm === 'zh' || norm === 'zh-cn') return 'zh-Hans';
    if (norm === 'zh-tw' || norm === 'zh-hant') return 'zh-Hant';
    return norm;
  }

  private async translateWithBingFree(
    items: BatchItemInput[],
    settings: AppSettings,
    glossary: GlossaryRule[]
  ): Promise<BatchItemOutput[]> {
    const token = await this.getBingToken();
    const fromCode = settings.sourceLang && settings.sourceLang !== 'auto' ? this.mapBingLang(settings.sourceLang) : '';
    const fromParam = fromCode ? `&from=${encodeURIComponent(fromCode)}` : '';
    const to = this.mapBingLang(settings.targetLang || 'vi');

    const preppedList = items.map((it) => applyPreGlossary(it.masked, glossary));
    const body = preppedList.map((p) => ({ Text: p.text }));

    const url = `https://api-edge.cognitive.microsofttranslator.com/translate?api-version=3.0${fromParam}&to=${encodeURIComponent(to)}`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      },
      18000
    );

    if (!resp.ok) {
      this.bingToken = null;
      throw new Error(`Bing Free HTTP ${resp.status}`);
    }
    const data: any = await resp.json();
    return items.map((item, idx) => {
      const rawTrans = data?.[idx]?.translations?.[0]?.text || item.masked;
      return {
        key: item.key,
        translated: restorePostGlossary(rawTrans, preppedList[idx].replacements),
      };
    });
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

    const preppedList = items.map((it) => applyPreGlossary(it.masked, glossary));
    const targetMap: Record<string, string> = { vi: 'VI', en: 'EN-US', zh: 'ZH', ko: 'KO', ja: 'JA' };
    const targetLang = targetMap[settings.targetLang] || settings.targetLang.toUpperCase();

    const payload: Record<string, any> = {
      text: preppedList.map((p) => p.text),
      target_lang: targetLang,
    };
    if (settings.sourceLang && settings.sourceLang !== 'auto') {
      payload.source_lang = settings.sourceLang.toUpperCase();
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
    const model = cfg.model || 'gemini-2.0-flash';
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
          model: cfg.model || 'claude-3-5-haiku-latest',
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
  const basePrompt =
    settings.promptPreset === 'custom' && settings.customPrompt?.trim()
      ? settings.customPrompt.trim()
      : PROMPT_PRESETS[settings.promptPreset] || DEFAULT_R18_VN_VI_PROMPT;

  const src = LANG_NAMES[settings.sourceLang] || settings.sourceLang;
  const tgt = LANG_NAMES[settings.targetLang] || settings.targetLang;

  let prompt = `${basePrompt}\n\nSource language: ${src}\nTarget language: ${tgt}`;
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

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
