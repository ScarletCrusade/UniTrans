using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;

namespace UniTrans.Core.Translation
{
    public sealed class MaskedTextResult
    {
        public string Original { get; set; }
        public string OuterPrefix { get; set; } = string.Empty;
        public string OuterSuffix { get; set; } = string.Empty;
        public string MaskedCore { get; set; } = string.Empty;
        public List<string> InlineTokens { get; } = new List<string>();
    }

    /// <summary>
    /// Handles multi-language script detection (JA/ZH/KO/EN/Auto), Unity rich-text tag preservation
    /// (&lt;color&gt;, &lt;size&gt;, &lt;b&gt;, &lt;ruby&gt;, format placeholders {0}/%s),
    /// and tag-aware typewriter streaming text stabilization.
    /// </summary>
    public static class RichTextProcessor
    {
        private static readonly Regex TagRegex = new Regex(
            @"<\/?(?:color|size|b|i|u|s|sup|sub|mark|align|alpha|cspace|font|indent|line-height|line-indent|link|lowercase|uppercase|smallcaps|margin|mspace|nobr|noparse|page|pos|rotate|space|sprite|style|voffset|width|material|quad|br|param|ruby|rt)(?:[\s=][^>]*)?\s*\/?>",
            RegexOptions.IgnoreCase | RegexOptions.Compiled);

        private static readonly Regex RubyAttrRegex = new Regex(
            @"<ruby=[^>]+>(.*?)<\/ruby>",
            RegexOptions.IgnoreCase | RegexOptions.Singleline | RegexOptions.Compiled);

        private static readonly Regex RubyRtRegex = new Regex(
            @"<ruby>(.*?)<rt>.*?<\/rt><\/ruby>",
            RegexOptions.IgnoreCase | RegexOptions.Singleline | RegexOptions.Compiled);

        private static readonly Regex PlaceholderRegex = new Regex(
            @"(\{\d+(?::[^}]*)?\}|(?<!\d)%[-+#0]*\d*(?:\.\d+)?(?:[diuoxXfFeEgGcs]|%)(?![A-Za-z])|\\[nrt])",
            RegexOptions.Compiled);

        private static readonly Regex OuterTagRegex = new Regex(
            @"^(?<open><(?:color|size|b|i|align|font|style)(?:[\s=][^>]*)?>)(?<inner>[\s\S]*)(?<close><\/(?:color|size|b|i|align|font|style)>)$",
            RegexOptions.IgnoreCase | RegexOptions.Compiled);

        // Restores placeholder tokens even if Google/Bing/AI adds spaces or changes case (e.g. [[ T0 ]], [[t0]], ⟪0⟫)
        private static readonly Regex TokenRestoreRegex = new Regex(
            @"⟪\s*(\d+)\s*⟫|\[\s*\[\s*[Tt]\s*(\d+)\s*\]\s*\]",
            RegexOptions.Compiled);

        // Technical identifiers like Scene_OldBeach, btn_start_01, TMP_Text, FPS_60
        private static readonly Regex TechnicalIdentifierRegex = new Regex(
            @"^[A-Za-z0-9]+_[A-Za-z0-9_\-\.]+$",
            RegexOptions.Compiled);

        public static bool ContainsJapanese(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if ((c >= '\u3040' && c <= '\u30FF') ||
                    (c >= '\u4E00' && c <= '\u9FFF') ||
                    (c >= '\u3400' && c <= '\u4DBF') ||
                    (c >= '\uFF66' && c <= '\uFF9F'))
                {
                    return true;
                }
            }
            return false;
        }

        public static bool ContainsKana(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if ((c >= '\u3040' && c <= '\u30FF') || (c >= '\uFF66' && c <= '\uFF9F'))
                    return true;
            }
            return false;
        }

        public static bool ContainsCjk(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if ((c >= '\u4E00' && c <= '\u9FFF') || (c >= '\u3400' && c <= '\u4DBF'))
                    return true;
            }
            return false;
        }

        public static bool ContainsKorean(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if ((c >= '\uAC00' && c <= '\uD7AF') ||
                    (c >= '\u1100' && c <= '\u11FF') ||
                    (c >= '\u3130' && c <= '\u318F'))
                {
                    return true;
                }
            }
            return false;
        }

        public static bool ContainsAsciiLetters(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z'))
                    return true;
            }
            return false;
        }

        public static bool ContainsVietnameseDiacritics(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if (c == 'đ' || c == 'Đ' || c == 'ă' || c == 'Ă' || c == 'â' || c == 'Â' ||
                    c == 'ê' || c == 'Ê' || c == 'ô' || c == 'Ô' || c == 'ơ' || c == 'Ơ' ||
                    c == 'ư' || c == 'Ư' || (c >= '\u1EA0' && c <= '\u1EF9'))
                {
                    return true;
                }
            }
            return false;
        }

        public static bool ContainsThai(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if (c >= '\u0E00' && c <= '\u0E7F') return true;
            }
            return false;
        }

        public static bool ContainsLao(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if (c >= '\u0E80' && c <= '\u0EFF') return true;
            }
            return false;
        }

        public static bool ContainsKhmer(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if ((c >= '\u1780' && c <= '\u17FF') || (c >= '\u19E0' && c <= '\u19FF')) return true;
            }
            return false;
        }

        public static bool ContainsMyanmar(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if ((c >= '\u1000' && c <= '\u109F') || (c >= '\uAA60' && c <= '\uAA7F')) return true;
            }
            return false;
        }

        public static bool ContainsCyrillic(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if ((c >= '\u0400' && c <= '\u04FF') || (c >= '\u0500' && c <= '\u052F')) return true;
            }
            return false;
        }

        /// <summary>
        /// Returns true if translated text contains non-ASCII glyphs (Vietnamese, Portuguese accents,
        /// Cyrillic, Thai, Lao, Khmer, Myanmar, Korean, CJK) that commonly miss glyphs in default game fonts.
        /// </summary>
        public static bool NeedsUnicodeFontFallback(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if (c >= 0x00C0 && char.IsLetter(c))
                    return true;
            }
            return false;
        }

        public static bool ContainsUnrestoredTokens(string text)
        {
            return !string.IsNullOrEmpty(text) && TokenRestoreRegex.IsMatch(text);
        }

        public static bool ShouldTranslate(
            string text,
            string sourceLang = "ja",
            bool translateNonJapanese = false,
            string targetLang = "vi")
        {
            if (string.IsNullOrWhiteSpace(text)) return false;
            var trimmed = text.Trim();
            if (trimmed.Length == 0 || trimmed.Length > 4000) return false;

            var visible = StripAllTags(trimmed).Trim();
            if (visible.Length == 0) return false;

            // Skip pure numbers, timers, percentages, ratios like "100/200", "99.5%", "12:34"
            bool hasLetter = false;
            for (int i = 0; i < visible.Length; i++)
            {
                if (char.IsLetter(visible[i]))
                {
                    hasLetter = true;
                    break;
                }
            }
            if (!hasLetter) return false;

            // Skip URLs, paths, internal identifiers like Scene_OldBeach, btn_ok_1
            if (visible.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                visible.StartsWith("https://", StringComparison.OrdinalIgnoreCase) ||
                visible.StartsWith("Assets/", StringComparison.OrdinalIgnoreCase) ||
                TechnicalIdentifierRegex.IsMatch(visible))
                return false;

            string src = (sourceLang ?? "ja").Trim().ToLowerInvariant();
            string tgt = (targetLang ?? "vi").Trim().ToLowerInvariant();

            if (src != "auto" && src == tgt)
                return false;

            // Skip if text is already clearly in the target language's native script
            if (tgt == "vi" && ContainsVietnameseDiacritics(visible) && src != "vi")
                return false;
            if (tgt == "ko" && ContainsKorean(visible) && src != "ko")
                return false;
            if (tgt == "ja" && ContainsKana(visible) && src != "ja")
                return false;
            if (tgt == "th" && ContainsThai(visible) && src != "th")
                return false;
            if (tgt == "lo" && ContainsLao(visible) && src != "lo")
                return false;
            if (tgt == "km" && ContainsKhmer(visible) && src != "km")
                return false;
            if (tgt == "my" && ContainsMyanmar(visible) && src != "my")
                return false;
            if (tgt == "ru" && ContainsCyrillic(visible) && src != "ru")
                return false;

            if (src == "ja" && !translateNonJapanese)
                return ContainsJapanese(visible);

            if (src == "zh" || src == "zh-cn" || src == "zh-tw")
                return ContainsCjk(visible);

            if (src == "ko")
                return ContainsKorean(visible);

            if (src == "th")
                return ContainsThai(visible);

            if (src == "lo")
                return ContainsLao(visible);

            if (src == "km")
                return ContainsKhmer(visible);

            if (src == "my")
                return ContainsMyanmar(visible);

            if (src == "ru")
                return ContainsCyrillic(visible);

            if (src == "en" || src == "id" || src == "ms" || src == "tl" || src == "pt" || src == "vi")
            {
                if (!ContainsAsciiLetters(visible) && !HasNonAsciiLetters(visible)) return false;
                if (visible.Length < 2) return false;
                return true;
            }

            // "auto" (or any other language code)
            if (ContainsJapanese(visible) || ContainsKorean(visible) || ContainsCjk(visible) ||
                ContainsThai(visible) || ContainsLao(visible) || ContainsKhmer(visible) ||
                ContainsMyanmar(visible) || ContainsCyrillic(visible))
                return true;

            // For pure-ASCII Latin text in auto mode:
            if (tgt == "en" && !HasNonAsciiLetters(visible))
                return false; // Avoid sending English text when target is already English

            return visible.Length >= 2;
        }

        private static bool HasNonAsciiLetters(string text)
        {
            for (int i = 0; i < text.Length; i++)
            {
                if (text[i] > 0x7F && char.IsLetter(text[i]))
                    return true;
            }
            return false;
        }

        public static string StripAllTags(string text)
        {
            if (string.IsNullOrEmpty(text)) return string.Empty;
            var noRuby = RubyAttrRegex.Replace(text, "$1");
            noRuby = RubyRtRegex.Replace(noRuby, "$1");
            return TagRegex.Replace(noRuby, string.Empty);
        }

        public static MaskedTextResult Mask(string raw)
        {
            var result = new MaskedTextResult { Original = raw ?? string.Empty };
            if (string.IsNullOrEmpty(raw))
                return result;

            // 1. Simplify Japanese furigana ruby tags to base text so translators translate cleanly
            string working = RubyAttrRegex.Replace(raw, "$1");
            working = RubyRtRegex.Replace(working, "$1");

            // 2. Peel symmetric outer wrapper tags (e.g., <color=#fff>...</color>)
            int peelGuard = 0;
            while (peelGuard++ < 4)
            {
                var m = OuterTagRegex.Match(working);
                if (!m.Success) break;
                var openTag = m.Groups["open"].Value;
                var closeTag = m.Groups["close"].Value;
                var openName = ExtractTagName(openTag);
                var closeName = ExtractTagName(closeTag);
                if (!string.Equals(openName, closeName, StringComparison.OrdinalIgnoreCase))
                    break;
                var inner = m.Groups["inner"].Value;
                if (inner.IndexOf("</" + openName + ">", StringComparison.OrdinalIgnoreCase) >= 0)
                    break;

                result.OuterPrefix += openTag;
                result.OuterSuffix = closeTag + result.OuterSuffix;
                working = inner;
            }

            // 3. Replace remaining inline rich-text tags with [[T0]], [[T1]], ...
            working = TagRegex.Replace(working, match =>
            {
                int idx = result.InlineTokens.Count;
                result.InlineTokens.Add(match.Value);
                return $"[[T{idx}]]";
            });

            // 4. Replace format placeholders ({0}, %s, \n) with [[T#]]
            working = PlaceholderRegex.Replace(working, match =>
            {
                int idx = result.InlineTokens.Count;
                result.InlineTokens.Add(match.Value);
                return $"[[T{idx}]]";
            });

            result.MaskedCore = working;
            return result;
        }

        public static string Unmask(MaskedTextResult mask, string translatedCore)
        {
            if (mask == null) return translatedCore ?? string.Empty;
            if (string.IsNullOrEmpty(translatedCore)) return mask.Original;

            var restored = TokenRestoreRegex.Replace(translatedCore, match =>
            {
                var numStr = match.Groups[1].Success ? match.Groups[1].Value : match.Groups[2].Value;
                if (int.TryParse(numStr, out int idx) && idx >= 0 && idx < mask.InlineTokens.Count)
                    return mask.InlineTokens[idx];
                return string.Empty; // Strip orphaned token markers rather than showing raw [[T0]]
            });

            return mask.OuterPrefix + restored + mask.OuterSuffix;
        }

        /// <summary>
        /// Guarantees any string containing residual [[T0]]/[[T1]] markers is restored cleanly
        /// against its original Unity rich-text source.
        /// </summary>
        public static string EnsureUnmasked(string original, string candidateTranslated)
        {
            if (string.IsNullOrEmpty(candidateTranslated)) return candidateTranslated;
            if (!ContainsUnrestoredTokens(candidateTranslated)) return candidateTranslated;
            var mask = Mask(original);
            return Unmask(mask, candidateTranslated);
        }

        public static bool IsCjkLanguage(string lang)
        {
            var l = (lang ?? string.Empty).Trim().ToLowerInvariant();
            return l == "ja" || l == "zh" || l == "zh-cn" || l == "zh-tw" || l == "ko";
        }

        /// <summary>
        /// Returns true if the text contains CJK ideographic space (U+3000) or exotic Unicode
        /// spaces (U+2000..U+200A, U+202F, U+205F) that non-CJK fonts like Segoe UI render as □.
        /// </summary>
        public static bool ContainsIncompatibleWhitespace(string text, string targetLang)
        {
            if (string.IsNullOrEmpty(text) || IsCjkLanguage(targetLang)) return false;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if (c == '\u3000' || (c >= '\u2000' && c <= '\u200A') || c == '\u202F' || c == '\u205F')
                    return true;
            }
            return false;
        }

        /// <summary>
        /// Replaces CJK full-width space (U+3000) and exotic Unicode spaces outside Unity &lt;...&gt;
        /// rich-text tags with standard non-breaking spaces (U+00A0) so non-CJK fonts never draw □
        /// while preserving exact indentation and right-aligned padding.
        /// </summary>
        public static string NormalizeWhitespaceOnly(string text, string targetLang)
        {
            return NormalizeDisplayInternal(text, targetLang, normalizePunctuation: false);
        }

        /// <summary>
        /// Normalizes CJK full-width spaces (U+3000), exotic Unicode spaces, and full-width ASCII
        /// punctuation (（）：；！？，．［］～) outside Unity &lt;...&gt; tags for non-CJK target
        /// languages so Latin/Vietnamese/SEA/Cyrillic fonts never render missing-glyph □ boxes.
        /// </summary>
        public static string NormalizeDisplayText(string text, string targetLang)
        {
            return NormalizeDisplayInternal(text, targetLang, normalizePunctuation: true);
        }

        private static string NormalizeDisplayInternal(string text, string targetLang, bool normalizePunctuation)
        {
            if (string.IsNullOrEmpty(text) || IsCjkLanguage(targetLang)) return text;

            bool needsFix = false;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if (c == '\u3000' || (c >= '\u2000' && c <= '\u200A') || c == '\u202F' || c == '\u205F')
                {
                    needsFix = true;
                    break;
                }
                if (normalizePunctuation &&
                    (c == '\uFF08' || c == '\uFF09' || c == '\uFF1A' || c == '\uFF1B' ||
                     c == '\uFF01' || c == '\uFF1F' || c == '\uFF0C' || c == '\uFF0E' ||
                     c == '\uFF3B' || c == '\uFF3D' || c == '\uFF5E'))
                {
                    needsFix = true;
                    break;
                }
            }
            if (!needsFix) return text;

            var sb = new System.Text.StringBuilder(text.Length + 8);
            bool inTag = false;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if (c == '<')
                {
                    int closeIdx = text.IndexOf('>', i + 1);
                    int nextOpen = text.IndexOf('<', i + 1);
                    if (closeIdx > i && (nextOpen < 0 || nextOpen > closeIdx))
                        inTag = true;
                    sb.Append(c);
                    continue;
                }
                if (inTag)
                {
                    sb.Append(c);
                    if (c == '>') inTag = false;
                    continue;
                }

                switch (c)
                {
                    case '\u3000':
                    case '\u2003':
                        sb.Append("\u00A0\u00A0");
                        break;
                    case '\u2000':
                    case '\u2001':
                    case '\u2002':
                    case '\u2004':
                    case '\u2005':
                    case '\u2006':
                    case '\u2007':
                    case '\u2008':
                    case '\u2009':
                    case '\u200A':
                    case '\u202F':
                    case '\u205F':
                        sb.Append('\u00A0');
                        break;
                    case '\uFF08': sb.Append(normalizePunctuation ? '(' : c); break;
                    case '\uFF09': sb.Append(normalizePunctuation ? ')' : c); break;
                    case '\uFF1A': sb.Append(normalizePunctuation ? ':' : c); break;
                    case '\uFF1B': sb.Append(normalizePunctuation ? ';' : c); break;
                    case '\uFF01': sb.Append(normalizePunctuation ? '!' : c); break;
                    case '\uFF1F': sb.Append(normalizePunctuation ? '?' : c); break;
                    case '\uFF0C': sb.Append(normalizePunctuation ? ',' : c); break;
                    case '\uFF0E': sb.Append(normalizePunctuation ? '.' : c); break;
                    case '\uFF3B': sb.Append(normalizePunctuation ? '[' : c); break;
                    case '\uFF3D': sb.Append(normalizePunctuation ? ']' : c); break;
                    case '\uFF5E': sb.Append(normalizePunctuation ? '~' : c); break;
                    default:
                        sb.Append(c);
                        break;
                }
            }
            return sb.ToString();
        }

        private static string ExtractTagName(string tag)
        {
            if (string.IsNullOrEmpty(tag)) return string.Empty;
            int start = tag.StartsWith("</") ? 2 : 1;
            int end = start;
            while (end < tag.Length && (char.IsLetterOrDigit(tag[end]) || tag[end] == '-'))
                end++;
            return tag.Substring(start, end - start);
        }
    }

    /// <summary>
    /// Tag-aware typewriter detector: compares stripped visible text so Unity rich-text wrappers
    /// like &lt;color=#FFFFFF&gt;え&lt;/color&gt; -&gt; &lt;color=#FFFFFF&gt;え？&lt;/color&gt; are
    /// accurately detected as growing dialogue lines and only dispatched once stabilized!
    /// </summary>
    public sealed class TypewriterDebouncer
    {
        private sealed class PendingEntry
        {
            public string LastRawText;
            public string LastVisibleText;
            public long LastUpdateTicks;
            public bool PendingStabilize;
            public bool KnownTypewriter;
            public Action<string> Callback;
        }

        private readonly Dictionary<int, PendingEntry> _entries = new Dictionary<int, PendingEntry>();
        private readonly long _debounceMs;

        public TypewriterDebouncer(long debounceMs = 160)
        {
            _debounceMs = Math.Max(60, debounceMs);
        }

        public void Clear()
        {
            _entries.Clear();
        }

        /// <summary>
        /// Returns true if text should be translated immediately; returns false if held for stabilization.
        /// </summary>
        public bool Observe(int instanceKey, string newText, long nowMs, Action<string> onStabilized)
        {
            string visible = RichTextProcessor.StripAllTags(newText ?? string.Empty).Trim();

            if (_entries.TryGetValue(instanceKey, out var entry))
            {
                long elapsed = nowMs - entry.LastUpdateTicks;
                bool isGrowing = elapsed < 600 &&
                                 visible.Length > entry.LastVisibleText.Length &&
                                 entry.LastVisibleText.Length > 0 &&
                                 visible.StartsWith(entry.LastVisibleText, StringComparison.Ordinal);

                if (isGrowing)
                {
                    entry.LastRawText = newText;
                    entry.LastVisibleText = visible;
                    entry.LastUpdateTicks = nowMs;
                    entry.PendingStabilize = true;
                    entry.KnownTypewriter = true;
                    entry.Callback = onStabilized;
                    return false;
                }

                // If this component is a known dialogue typewriter box, hold the first frame of the next line too
                // so single characters like "え" never leak to the translator!
                bool shouldHold = entry.KnownTypewriter || (visible.Length <= 2 && elapsed < 1000);
                entry.LastRawText = newText;
                entry.LastVisibleText = visible;
                entry.LastUpdateTicks = nowMs;
                entry.PendingStabilize = shouldHold;
                entry.Callback = shouldHold ? onStabilized : null;
                return !shouldHold;
            }

            // Very first time seeing this component: hold tiny 1-2 char snippets briefly in case it's frame 1 of a typewriter
            bool holdInitial = visible.Length <= 2;
            _entries[instanceKey] = new PendingEntry
            {
                LastRawText = newText,
                LastVisibleText = visible,
                LastUpdateTicks = nowMs,
                PendingStabilize = holdInitial,
                KnownTypewriter = false,
                Callback = holdInitial ? onStabilized : null
            };
            return !holdInitial;
        }

        public void Tick(long nowMs)
        {
            if (_entries.Count == 0) return;

            List<int> toFire = null;
            List<int> toPrune = null;

            foreach (var kv in _entries)
            {
                var elapsed = nowMs - kv.Value.LastUpdateTicks;
                if (kv.Value.PendingStabilize && elapsed >= _debounceMs)
                {
                    if (toFire == null) toFire = new List<int>();
                    toFire.Add(kv.Key);
                }
                else if (!kv.Value.PendingStabilize && !kv.Value.KnownTypewriter && elapsed > 12000)
                {
                    if (toPrune == null) toPrune = new List<int>();
                    toPrune.Add(kv.Key);
                }
            }

            if (toFire != null)
            {
                foreach (var key in toFire)
                {
                    var entry = _entries[key];
                    entry.PendingStabilize = false;
                    var cb = entry.Callback;
                    var finalText = entry.LastRawText;
                    entry.Callback = null;
                    cb?.Invoke(finalText);
                }
            }

            if (toPrune != null)
            {
                foreach (var key in toPrune)
                    _entries.Remove(key);
            }
        }
    }
}
