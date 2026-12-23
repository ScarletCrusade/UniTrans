using System;
using System.Collections.Generic;
using System.Text;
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
    /// Handles Japanese/source script detection, Unity rich-text tag preservation
    /// (&lt;color&gt;, &lt;size&gt;, &lt;b&gt;, &lt;ruby&gt;, format placeholders {0}/%s),
    /// and typewriter streaming text stabilization.
    /// </summary>
    public static class RichTextProcessor
    {
        // Matches Unity / TMP / Utage rich-text tags like <color=#ff00aa>, </color>, <size=24>, <sprite=0>, <br>
        private static readonly Regex TagRegex = new Regex(
            @"<\/?(?:color|size|b|i|u|s|sup|sub|mark|align|alpha|cspace|font|indent|line-height|line-indent|link|lowercase|uppercase|smallcaps|margin|mspace|nobr|noparse|page|pos|rotate|space|sprite|style|voffset|width|material|quad|br|param|ruby|rt)(?:=[^>]*)?\s*\/?>",
            RegexOptions.IgnoreCase | RegexOptions.Compiled);

        // Matches ruby tags <ruby=reading>base</ruby> or <ruby>base<rt>reading</rt></ruby>
        private static readonly Regex RubyAttrRegex = new Regex(
            @"<ruby=[^>]+>(.*?)<\/ruby>",
            RegexOptions.IgnoreCase | RegexOptions.Singleline | RegexOptions.Compiled);

        private static readonly Regex RubyRtRegex = new Regex(
            @"<ruby>(.*?)<rt>.*?<\/rt><\/ruby>",
            RegexOptions.IgnoreCase | RegexOptions.Singleline | RegexOptions.Compiled);

        // Format placeholders like {0}, {name}, %d, %s, %1$s, \n, \r\n
        private static readonly Regex PlaceholderRegex = new Regex(
            @"(\{\d+(?::[^}]*)?\}|%[-+#0 ]*\d*(?:\.\d+)?[hlL]?[diuoxXfFeEgGaAcspn%]|\\[nrt])",
            RegexOptions.Compiled);

        private static readonly Regex OuterTagRegex = new Regex(
            @"^(?<open><(?:color|size|b|i|align|font|style)(?:=[^>]*)?>)(?<inner>[\s\S]*)(?<close><\/(?:color|size|b|i|align|font|style)>)$",
            RegexOptions.IgnoreCase | RegexOptions.Compiled);

        // Restores placeholder tokens even if translators add spaces around brackets
        private static readonly Regex TokenRestoreRegex = new Regex(
            @"⟪\s*(\d+)\s*⟫|\[\[\s*T\s*(\d+)\s*\]\]",
            RegexOptions.Compiled);

        public static bool ContainsJapanese(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                // Hiragana, Katakana, Katakana Phonetic, Halfwidth Katakana, CJK Ideographs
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

        public static bool ShouldTranslate(string text, string sourceLang = "ja", bool translateNonJapanese = false)
        {
            if (string.IsNullOrWhiteSpace(text)) return false;
            var trimmed = text.Trim();
            if (trimmed.Length == 0 || trimmed.Length > 4000) return false;

            // Strip tags to inspect actual visible text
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

            // Skip paths / URLs / technical identifiers
            if (visible.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                visible.StartsWith("https://", StringComparison.OrdinalIgnoreCase) ||
                visible.StartsWith("Assets/", StringComparison.OrdinalIgnoreCase))
                return false;

            if (string.Equals(sourceLang, "ja", StringComparison.OrdinalIgnoreCase) && !translateNonJapanese)
            {
                return ContainsJapanese(visible);
            }

            // Skip already Vietnamese text when translating to Vietnamese
            if (ContainsVietnameseDiacritics(visible))
                return false;

            return visible.Length >= 2;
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
                // Confirm tag names match
                var openName = ExtractTagName(openTag);
                var closeName = ExtractTagName(closeTag);
                if (!string.Equals(openName, closeName, StringComparison.OrdinalIgnoreCase))
                    break;
                // Avoid peeling if the same tag closes/reopens inside inner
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
                return match.Value;
            });

            return mask.OuterPrefix + restored + mask.OuterSuffix;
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
    /// Detects character-by-character typewriter animations and delays translation dispatch
    /// until the dialogue line stops growing, preventing API spam with partial lines.
    /// </summary>
    public sealed class TypewriterDebouncer
    {
        private sealed class PendingEntry
        {
            public string LastText;
            public long LastUpdateTicks;
            public bool WasGrowing;
            public Action<string> Callback;
        }

        private readonly Dictionary<int, PendingEntry> _entries = new Dictionary<int, PendingEntry>();
        private readonly long _debounceMs;

        public TypewriterDebouncer(long debounceMs = 220)
        {
            _debounceMs = Math.Max(50, debounceMs);
        }

        /// <summary>
        /// Returns true if text should be translated immediately; returns false if held for debounce.
        /// </summary>
        public bool Observe(int instanceKey, string newText, long nowMs, Action<string> onStabilized)
        {
            if (_entries.TryGetValue(instanceKey, out var entry))
            {
                long elapsed = nowMs - entry.LastUpdateTicks;
                bool isGrowing = elapsed < 450 &&
                                 newText.Length > entry.LastText.Length &&
                                 newText.StartsWith(entry.LastText, StringComparison.Ordinal);

                if (isGrowing)
                {
                    entry.LastText = newText;
                    entry.LastUpdateTicks = nowMs;
                    entry.WasGrowing = true;
                    entry.Callback = onStabilized;
                    return false;
                }

                // New unrelated text replaced the growing line
                entry.LastText = newText;
                entry.LastUpdateTicks = nowMs;
                entry.WasGrowing = false;
                entry.Callback = onStabilized;
                return true;
            }

            _entries[instanceKey] = new PendingEntry
            {
                LastText = newText,
                LastUpdateTicks = nowMs,
                WasGrowing = false,
                Callback = onStabilized
            };
            return true;
        }

        public void Tick(long nowMs)
        {
            if (_entries.Count == 0) return;

            List<int> toFire = null;
            List<int> toPrune = null;

            foreach (var kv in _entries)
            {
                var elapsed = nowMs - kv.Value.LastUpdateTicks;
                if (kv.Value.WasGrowing && elapsed >= _debounceMs)
                {
                    if (toFire == null) toFire = new List<int>();
                    toFire.Add(kv.Key);
                }
                else if (!kv.Value.WasGrowing && elapsed > 10000)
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
                    entry.WasGrowing = false;
                    var cb = entry.Callback;
                    var finalText = entry.LastText;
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
