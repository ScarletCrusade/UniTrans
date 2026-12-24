/**
 * TypeScript mirror of C# UniTrans.Core.Translation.RichTextProcessor.
 * Guarantees [[T0]]/[[T1]] rich-text placeholders are ALWAYS restored back to real Unity tags
 * before saving to translations.json or pushing live to the Unity game, and auto-heals any
 * legacy cached entries that still contain literal [[T0]]/[[T1]] markers.
 */

const TAG_REGEX =
  /<\/?(?:color|size|b|i|u|s|sup|sub|mark|align|alpha|cspace|font|indent|line-height|line-indent|link|lowercase|uppercase|smallcaps|margin|mspace|nobr|noparse|page|pos|rotate|space|sprite|style|voffset|width|material|quad|br|param|ruby|rt)(?:[\s=][^>]*)?\s*\/?>/gi;

const RUBY_ATTR_REGEX = /<ruby=[^>]+>([\s\S]*?)<\/ruby>/gi;
const RUBY_RT_REGEX = /<ruby>([\s\S]*?)<rt>[\s\S]*?<\/rt><\/ruby>/gi;

const PLACEHOLDER_REGEX =
  /(\{\d+(?::[^}]*)?\}|(?<!\d)%[-+#0]*\d*(?:\.\d+)?(?:[diuoxXfFeEgGcs]|%)(?![A-Za-z])|\\[nrt])/g;

const OUTER_TAG_REGEX =
  /^(<(?<openName>color|size|b|i|align|font|style)(?:[\s=][^>]*)?>)([\s\S]*)(<\/(?<closeName>color|size|b|i|align|font|style)>)$/i;

const TOKEN_RESTORE_REGEX = /⟪\s*(\d+)\s*⟫|\[\s*\[\s*[Tt]\s*(\d+)\s*\]\s*\]/g;

export interface RichTextMask {
  original: string;
  outerPrefix: string;
  outerSuffix: string;
  maskedCore: string;
  inlineTokens: string[];
}

export function maskRichText(raw: string): RichTextMask {
  const result: RichTextMask = {
    original: raw || '',
    outerPrefix: '',
    outerSuffix: '',
    maskedCore: '',
    inlineTokens: [],
  };
  if (!raw) return result;

  let working = raw.replace(RUBY_ATTR_REGEX, '$1').replace(RUBY_RT_REGEX, '$1');

  for (let guard = 0; guard < 4; guard++) {
    const m = working.match(OUTER_TAG_REGEX);
    if (!m || !m.groups) break;
    const openName = (m.groups.openName || '').toLowerCase();
    const closeName = (m.groups.closeName || '').toLowerCase();
    if (openName !== closeName) break;
    const openTag = m[1];
    const inner = m[3];
    const closeTag = m[4];
    if (inner.toLowerCase().includes(`</${openName}>`)) break;

    result.outerPrefix += openTag;
    result.outerSuffix = closeTag + result.outerSuffix;
    working = inner;
  }

  working = working.replace(TAG_REGEX, (match) => {
    const idx = result.inlineTokens.length;
    result.inlineTokens.push(match);
    return `[[T${idx}]]`;
  });

  working = working.replace(PLACEHOLDER_REGEX, (match) => {
    const idx = result.inlineTokens.length;
    result.inlineTokens.push(match);
    return `[[T${idx}]]`;
  });

  result.maskedCore = working;
  return result;
}

export function unmaskRichText(mask: RichTextMask, translatedCore: string): string {
  if (!translatedCore) return mask.original;
  const restored = translatedCore.replace(TOKEN_RESTORE_REGEX, (_full, g1, g2) => {
    const idx = Number(g1 ?? g2);
    if (Number.isInteger(idx) && idx >= 0 && idx < mask.inlineTokens.length) {
      return mask.inlineTokens[idx];
    }
    return '';
  });
  return `${mask.outerPrefix}${restored}${mask.outerSuffix}`;
}

export function hasResidualRichTextTokens(text: string): boolean {
  if (!text) return false;
  TOKEN_RESTORE_REGEX.lastIndex = 0;
  return TOKEN_RESTORE_REGEX.test(text);
}

export function stripAllRichTextTags(raw: string): string {
  if (!raw) return '';
  const noRuby = raw.replace(RUBY_ATTR_REGEX, '$1').replace(RUBY_RT_REGEX, '$1');
  return noRuby.replace(TAG_REGEX, '');
}

/**
 * Detects legacy corrupted translation entries that should be pruned from cache so the game
 * displays untouched icons or re-translates cleanly:
 * - Pure tag/number strings with no translatable letters (e.g. `<sprite name=rank_a>`, `<sprite name=gold>100`)
 * - Broken `<sprite ...>` tags mangled by older regex (e.g. `<tên sprite=rank_d>`)
 * - Legacy v1.2.2 `% a` / `% L` printf-corrupted entries (e.g. `Mở khóa ở mức 100% a`, `40% Acủa`)
 */
export function isCorruptedCachedTranslation(original: string, translated: string): boolean {
  if (!original || !translated) return false;

  // 1. If stripping all valid Unity/TMP tags leaves zero letters, it should NEVER be in the translation cache
  const visible = stripAllRichTextTags(original).trim();
  if (!/\p{L}/u.test(visible)) {
    return true;
  }

  // 2. If original had <sprite ...> (or other space-attributed TMP tags), ensure every original sprite tag survives intact
  const origSprites = original.match(/<sprite[\s=][^>]*>/gi);
  if (origSprites && origSprites.length > 0) {
    for (const tag of origSprites) {
      if (!translated.includes(tag)) {
        return true;
      }
    }
  }

  // 3. Detect v1.2.2 printf-placeholder corruption on "40% Affection" / "100% affection"
  if (/\d+%\s+[A-Za-z]{3,}/.test(original)) {
    if (/%[A-Za-z]của|%\s*[A-Za-z]{1,2}\s*$/i.test(translated)) {
      return true;
    }
  }

  return false;
}

/**
 * Restores any [[T0]]/[[T1]] tokens AND re-applies outer Unity wrapper tags
 * (e.g. <color=#7bdb3b>...</color>) cleanly from the original source string.
 */
export function ensureUnmaskedRichText(original: string, translated: string): string {
  if (!original || !translated) return translated || '';
  const mask = maskRichText(original);

  if (hasResidualRichTextTokens(translated)) {
    return unmaskRichText(mask, translated);
  }

  // If original had an outer wrapper tag (like <color=#fff>...</color>) that wasn't re-applied yet
  if (mask.outerPrefix && !translated.startsWith(mask.outerPrefix)) {
    return `${mask.outerPrefix}${translated}${mask.outerSuffix}`;
  }

  return translated;
}
