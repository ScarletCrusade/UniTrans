using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using UnityEngine;
using UniTrans.Core.Translation;

namespace UniTrans.Mono.Fonts
{
    /// <summary>
    /// Dynamically builds script-aware OS/Unicode fallback fonts for Unity uGUI Text and TextMeshPro
    /// (TMP_FontAsset) so Unity games render Vietnamese, Thai, Lao, Khmer, Burmese, Indonesian, Malay,
    /// Filipino, Russian (Cyrillic), Korean, Portuguese, Chinese, and Japanese cleanly with zero tofu
    /// boxes (□□□), plus smart UI auto-fit sizing.
    /// </summary>
    public sealed class VietnameseFontPatcher
    {
        private readonly Action<string> _log;
        private readonly Dictionary<string, Font> _dynamicOsFonts = new Dictionary<string, Font>();
        private readonly Dictionary<string, object> _dynamicTmpFontAssets = new Dictionary<string, object>();
        private readonly HashSet<string> _tmpFallbackAttempted = new HashSet<string>();
        private readonly HashSet<string> _tmpGlobalPatchedBuckets = new HashSet<string>();
        private readonly HashSet<string> _patchedTmpFontKeys = new HashSet<string>();

        private Type _tmpFontAssetType;
        private Type _tmpSettingsType;

        public VietnameseFontPatcher(Action<string> log)
        {
            _log = log;
        }

        private static string ResolveScriptBucket(string targetLang, string text)
        {
            var tgt = (targetLang ?? "vi").Trim().ToLowerInvariant();
            if (tgt == "th" || tgt == "lo" || tgt == "km" ||
                RichTextProcessor.ContainsThai(text) ||
                RichTextProcessor.ContainsLao(text) ||
                RichTextProcessor.ContainsKhmer(text))
                return "sea_brahmic";
            if (tgt == "my" || RichTextProcessor.ContainsMyanmar(text))
                return "myanmar";
            if (tgt == "ko" || RichTextProcessor.ContainsKorean(text))
                return "korean";
            if (tgt == "zh" || tgt == "zh-cn" || tgt == "zh-tw")
                return "chinese";
            if (tgt == "ja" || RichTextProcessor.ContainsKana(text))
                return "japanese";
            return "default";
        }

        private static string[] GetOsFamiliesForBucket(string bucket, string preferredName)
        {
            switch (bucket)
            {
                case "sea_brahmic":
                    return new[] { "Leelawadee UI", "Tahoma", "Segoe UI" };
                case "myanmar":
                    return new[] { "Myanmar Text", "Segoe UI" };
                case "korean":
                    return new[] { "Malgun Gothic", "Segoe UI" };
                case "chinese":
                    return new[] { "Microsoft YaHei", "SimHei", "Segoe UI" };
                case "japanese":
                    return new[] { "Yu Gothic", "Meiryo", "MS Gothic", "Segoe UI" };
                default:
                {
                    var list = new List<string>();
                    if (!string.IsNullOrWhiteSpace(preferredName))
                        list.Add(preferredName);
                    list.Add("Segoe UI");
                    list.Add("Tahoma");
                    list.Add("Arial");
                    list.Add("Noto Sans");
                    return list.ToArray();
                }
            }
        }

        public Font GetOrCreateDynamicOsFont(string preferredName = "Segoe UI", string scriptBucket = "default")
        {
            string bucket = string.IsNullOrEmpty(scriptBucket) ? "default" : scriptBucket;
            if (_dynamicOsFonts.TryGetValue(bucket, out var cached) && cached != null)
                return cached;

            try
            {
                var candidates = GetOsFamiliesForBucket(bucket, preferredName);
                var font = Font.CreateDynamicFontFromOSFont(candidates, 28);
                if (font != null)
                {
                    UnityEngine.Object.DontDestroyOnLoad(font);
                    font.hideFlags = HideFlags.HideAndDontSave;
                    _dynamicOsFonts[bucket] = font;
                    _log?.Invoke($"[Font] Dynamic OS font ready ({bucket}): {font.name}");
                    return font;
                }
            }
            catch (Exception ex)
            {
                _log?.Invoke($"[Font] CreateDynamicFontFromOSFont({bucket}) warning: {ex.Message}");
            }

            return null;
        }

        public void EnsureTmpGlobalFallback(string preferredFontName, string scriptBucket = "default")
        {
            string bucket = string.IsNullOrEmpty(scriptBucket) ? "default" : scriptBucket;
            if (_tmpGlobalPatchedBuckets.Contains(bucket)) return;

            try
            {
                var tmpFont = GetOrCreateDynamicTmpFontAsset(preferredFontName, bucket);
                if (tmpFont == null || _tmpSettingsType == null) return;

                var prop = _tmpSettingsType.GetProperty("fallbackFontAssets", BindingFlags.Public | BindingFlags.Static);
                var listObj = prop?.GetValue(null, null) as IList;
                if (listObj != null)
                {
                    if (!listObj.Contains(tmpFont))
                    {
                        listObj.Add(tmpFont);
                        _log?.Invoke($"[Font] Registered dynamic TMP_FontAsset ({bucket}) into TMP_Settings.fallbackFontAssets");
                    }
                    _tmpGlobalPatchedBuckets.Add(bucket);
                }
            }
            catch (Exception ex)
            {
                _log?.Invoke($"[Font] Global TMP fallback patch skipped: {ex.Message}");
            }
        }

        public void PatchUguiTextComponent(Component textComp, string translatedText, RuntimeConfig cfg)
        {
            if (textComp == null) return;
            try
            {
                var bucket = ResolveScriptBucket(cfg.TargetLang, translatedText);
                var type = textComp.GetType();
                var fontProp = type.GetProperty("font", BindingFlags.Public | BindingFlags.Instance);
                var currentFont = fontProp?.GetValue(textComp, null) as Font;

                bool needsFontSwap = cfg.ForceFontOverride || NeedsUnicodeFallback(currentFont, translatedText);
                if (needsFontSwap && fontProp != null && fontProp.CanWrite)
                {
                    var dyn = GetOrCreateDynamicOsFont(cfg.FontOverrideName, bucket);
                    if (dyn != null && currentFont != dyn)
                    {
                        fontProp.SetValue(textComp, dyn, null);
                    }
                }

                if (cfg.AutoResizeUi)
                {
                    var bestFitProp = type.GetProperty("resizeTextForBestFit", BindingFlags.Public | BindingFlags.Instance);
                    var minSizeProp = type.GetProperty("resizeTextMinSize", BindingFlags.Public | BindingFlags.Instance);
                    var maxSizeProp = type.GetProperty("resizeTextMaxSize", BindingFlags.Public | BindingFlags.Instance);
                    var fontSizeProp = type.GetProperty("fontSize", BindingFlags.Public | BindingFlags.Instance);

                    if (bestFitProp != null && fontSizeProp != null)
                    {
                        int curSize = Convert.ToInt32(fontSizeProp.GetValue(textComp, null));
                        if (curSize > 0)
                        {
                            int targetMax = Math.Max(10, (int)Math.Round(curSize * cfg.FontScale));
                            int targetMin = Math.Max(8, (int)Math.Round(targetMax * 0.55f));
                            bestFitProp.SetValue(textComp, true, null);
                            minSizeProp?.SetValue(textComp, targetMin, null);
                            maxSizeProp?.SetValue(textComp, targetMax, null);
                        }
                    }
                }
            }
            catch
            {
                // Ignore non-standard custom Text subclasses
            }
        }

        public void PatchTmpComponent(Component tmpComp, string translatedText, RuntimeConfig cfg)
        {
            if (tmpComp == null) return;
            try
            {
                var bucket = ResolveScriptBucket(cfg.TargetLang, translatedText);
                EnsureTmpGlobalFallback(cfg.FontOverrideName, bucket);
                var dynTmp = GetOrCreateDynamicTmpFontAsset(cfg.FontOverrideName, bucket);

                var type = tmpComp.GetType();
                var fontProp = type.GetProperty("font", BindingFlags.Public | BindingFlags.Instance);
                var curTmpFont = fontProp?.GetValue(tmpComp, null);

                if (dynTmp != null)
                {
                    if (cfg.ForceFontOverride && fontProp != null && fontProp.CanWrite && !ReferenceEquals(curTmpFont, dynTmp))
                    {
                        fontProp.SetValue(tmpComp, dynTmp, null);
                    }
                    else if (curTmpFont is UnityEngine.Object curObj && curObj != null)
                    {
                        string patchKey = curObj.GetInstanceID() + ":" + bucket;
                        if (_patchedTmpFontKeys.Add(patchKey))
                        {
                            AttachFallbackToTmpFontAsset(curTmpFont, dynTmp);
                        }
                    }

                    // Ensure TextMeshPro refreshes its cached glyph mesh after fallback attachment
                    try
                    {
                        var setAllDirty = type.GetMethod("SetAllDirty", BindingFlags.Public | BindingFlags.Instance, null, Type.EmptyTypes, null);
                        setAllDirty?.Invoke(tmpComp, null);
                    }
                    catch { }
                }

                if (cfg.AutoResizeUi)
                {
                    var autoSizeProp = type.GetProperty("enableAutoSizing", BindingFlags.Public | BindingFlags.Instance);
                    var fontSizeProp = type.GetProperty("fontSize", BindingFlags.Public | BindingFlags.Instance);
                    var minProp = type.GetProperty("fontSizeMin", BindingFlags.Public | BindingFlags.Instance);
                    var maxProp = type.GetProperty("fontSizeMax", BindingFlags.Public | BindingFlags.Instance);

                    if (autoSizeProp != null && fontSizeProp != null)
                    {
                        bool alreadyAuto = (bool)autoSizeProp.GetValue(tmpComp, null);
                        if (!alreadyAuto)
                        {
                            float curSize = Convert.ToSingle(fontSizeProp.GetValue(tmpComp, null));
                            if (curSize > 1f)
                            {
                                float maxS = Math.Max(10f, curSize * cfg.FontScale);
                                float minS = Math.Max(8f, maxS * 0.55f);
                                maxProp?.SetValue(tmpComp, maxS, null);
                                minProp?.SetValue(tmpComp, minS, null);
                                autoSizeProp.SetValue(tmpComp, true, null);
                            }
                        }
                    }
                }
            }
            catch
            {
                // Ignore version differences safely
            }
        }

        private object GetOrCreateDynamicTmpFontAsset(string preferredFontName, string scriptBucket = "default")
        {
            string bucket = string.IsNullOrEmpty(scriptBucket) ? "default" : scriptBucket;
            if (_dynamicTmpFontAssets.TryGetValue(bucket, out var cached) && cached != null)
                return cached;
            if (!_tmpFallbackAttempted.Add(bucket))
                return null;

            _tmpFontAssetType = _tmpFontAssetType ?? FindTypeAcrossAssemblies("TMPro.TMP_FontAsset");
            _tmpSettingsType = _tmpSettingsType ?? FindTypeAcrossAssemblies("TMPro.TMP_Settings");
            if (_tmpFontAssetType == null)
                return null;

            var families = GetOsFamiliesForBucket(bucket, preferredFontName);
            string preferred = families[0];
            string ttfPath = ResolveWindowsFontPath(bucket, preferredFontName);

            // 1. Unity 6 / TMP 3.2+ direct OS Font Family API: CreateFontAsset(familyName, styleName, pointSize)
            try
            {
                var osFamilyMethod = _tmpFontAssetType.GetMethod(
                    "CreateFontAsset",
                    BindingFlags.Public | BindingFlags.Static,
                    null,
                    new[] { typeof(string), typeof(string), typeof(int) },
                    null);
                if (osFamilyMethod != null)
                {
                    foreach (var fam in families)
                    {
                        try
                        {
                            var created = osFamilyMethod.Invoke(null, new object[] { fam, "Regular", 90 });
                            if (created is UnityEngine.Object uo && uo != null)
                            {
                                FinalizeTmpFontAsset(bucket, uo, $"OS family ({fam})");
                                return _dynamicTmpFontAssets[bucket];
                            }
                        }
                        catch { }
                    }
                }
            }
            catch (Exception ex)
            {
                _log?.Invoke($"[Font] TMP OS-family CreateFontAsset({bucket}) note: {(ex.InnerException ?? ex).Message}");
            }

            var simpleFontMethod = _tmpFontAssetType.GetMethod(
                "CreateFontAsset",
                BindingFlags.Public | BindingFlags.Static,
                null,
                new[] { typeof(Font) },
                null);

            // 2. Direct TTF/TTC file Font(ttfPath) -> CreateFontAsset(Font) (Unity 2019–2023 / TMP 3.0.x!)
            if (simpleFontMethod != null && !string.IsNullOrEmpty(ttfPath))
            {
                try
                {
                    var ttfFont = new Font(ttfPath);
                    if (ttfFont != null)
                    {
                        UnityEngine.Object.DontDestroyOnLoad(ttfFont);
                        ttfFont.hideFlags = HideFlags.HideAndDontSave;
                        var created = simpleFontMethod.Invoke(null, new object[] { ttfFont });
                        if (created is UnityEngine.Object uo && uo != null)
                        {
                            FinalizeTmpFontAsset(bucket, uo, Path.GetFileName(ttfPath));
                            return _dynamicTmpFontAssets[bucket];
                        }
                    }
                }
                catch (Exception ex)
                {
                    _log?.Invoke($"[Font] TMP TTF CreateFontAsset({Path.GetFileName(ttfPath)}) note: {(ex.InnerException ?? ex).Message}");
                }
            }

            // 3. Single-name OS font fallback: Font.CreateDynamicFontFromOSFont(string, int) -> CreateFontAsset(Font)
            if (simpleFontMethod != null)
            {
                foreach (var fam in families)
                {
                    if (string.IsNullOrWhiteSpace(fam)) continue;
                    try
                    {
                        var singleOsFont = Font.CreateDynamicFontFromOSFont(fam, 36);
                        if (singleOsFont == null) continue;
                        UnityEngine.Object.DontDestroyOnLoad(singleOsFont);
                        singleOsFont.hideFlags = HideFlags.HideAndDontSave;
                        var created = simpleFontMethod.Invoke(null, new object[] { singleOsFont });
                        if (created is UnityEngine.Object uo && uo != null)
                        {
                            FinalizeTmpFontAsset(bucket, uo, $"single OS font ({fam})");
                            return _dynamicTmpFontAssets[bucket];
                        }
                    }
                    catch (Exception ex)
                    {
                        _log?.Invoke($"[Font] TMP single-OS CreateFontAsset({fam}) note: {(ex.InnerException ?? ex).Message}");
                    }
                }
            }

            // 4. Last-resort fallback: shared composite dynamic OS font
            if (simpleFontMethod != null)
            {
                var osFont = GetOrCreateDynamicOsFont(preferred, bucket);
                if (osFont != null)
                {
                    try
                    {
                        var created = simpleFontMethod.Invoke(null, new object[] { osFont });
                        if (created is UnityEngine.Object uo && uo != null)
                        {
                            FinalizeTmpFontAsset(bucket, uo, "composite OS font");
                            return _dynamicTmpFontAssets[bucket];
                        }
                    }
                    catch (Exception ex)
                    {
                        _log?.Invoke($"[Font] TMP_FontAsset.CreateFontAsset({bucket}) error: {(ex.InnerException ?? ex).Message}");
                    }
                }
            }

            _log?.Invoke($"[Font] Warning: Could not initialize dynamic TMP_FontAsset ({bucket}) on this Unity build.");
            return null;
        }

        private void FinalizeTmpFontAsset(string bucket, UnityEngine.Object created, string sourceLabel)
        {
            UnityEngine.Object.DontDestroyOnLoad(created);
            created.hideFlags = HideFlags.HideAndDontSave;
            _dynamicTmpFontAssets[bucket] = created;
            _log?.Invoke($"[Font] Created dynamic TMP_FontAsset fallback ({bucket}) via {sourceLabel}.");
        }

        private static string ResolveWindowsFontPath(string bucket, string fontName)
        {
            try
            {
                var winFonts = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "Fonts");
                if (!Directory.Exists(winFonts)) return null;

                var candidates = new List<string>();
                switch (bucket)
                {
                    case "sea_brahmic":
                        candidates.AddRange(new[] { "LeelawUI.ttf", "LEELAWAD.TTF", "tahoma.ttf", "segoeui.ttf" });
                        break;
                    case "myanmar":
                        candidates.AddRange(new[] { "mmrtext.ttf", "segoeui.ttf" });
                        break;
                    case "korean":
                        candidates.AddRange(new[] { "malgun.ttf", "segoeui.ttf" });
                        break;
                    case "chinese":
                        candidates.AddRange(new[] { "msyh.ttc", "simhei.ttf", "segoeui.ttf" });
                        break;
                    case "japanese":
                        candidates.AddRange(new[] { "YuGothR.ttc", "meiryo.ttc", "msgothic.ttc", "segoeui.ttf" });
                        break;
                    default:
                    {
                        var lower = (fontName ?? string.Empty).ToLowerInvariant();
                        if (lower.Contains("segoe")) candidates.Add("segoeui.ttf");
                        else if (lower.Contains("arial")) candidates.Add("arial.ttf");
                        else if (lower.Contains("tahoma")) candidates.Add("tahoma.ttf");
                        else if (lower.Contains("noto")) candidates.Add("NotoSans-Regular.ttf");

                        candidates.Add("segoeui.ttf");
                        candidates.Add("arial.ttf");
                        candidates.Add("tahoma.ttf");
                        break;
                    }
                }

                for (int i = 0; i < candidates.Count; i++)
                {
                    var full = Path.Combine(winFonts, candidates[i]);
                    if (File.Exists(full)) return full;
                }
            }
            catch { }
            return null;
        }

        private void AttachFallbackToTmpFontAsset(object targetFontAsset, object fallbackFontAsset)
        {
            try
            {
                var t = targetFontAsset.GetType();
                var tableProp = t.GetProperty("fallbackFontAssetTable", BindingFlags.Public | BindingFlags.Instance)
                             ?? t.GetProperty("fallbackFontAssets", BindingFlags.Public | BindingFlags.Instance);
                if (tableProp == null) return;

                var list = tableProp.GetValue(targetFontAsset, null) as IList;
                if (list == null)
                {
                    var listType = typeof(List<>).MakeGenericType(_tmpFontAssetType);
                    list = (IList)Activator.CreateInstance(listType);
                    tableProp.SetValue(targetFontAsset, list, null);
                }

                if (!list.Contains(fallbackFontAsset))
                    list.Add(fallbackFontAsset);
            }
            catch
            {
                // Ignore read-only asset tables
            }
        }

        private static bool NeedsUnicodeFallback(Font font, string text)
        {
            if (font == null) return true;
            if (!RichTextProcessor.NeedsUnicodeFontFallback(text)) return false;

            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if (c >= 0x00C0 && char.IsLetter(c) && !font.HasCharacter(c))
                    return true;
            }
            return false;
        }

        public static Type FindTypeAcrossAssemblies(string fullName)
        {
            foreach (var asm in AppDomain.CurrentDomain.GetAssemblies())
            {
                try
                {
                    var t = asm.GetType(fullName, false);
                    if (t != null) return t;
                }
                catch { }
            }
            return null;
        }
    }
}
