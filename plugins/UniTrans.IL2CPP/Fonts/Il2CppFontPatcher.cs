using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using UniTrans.Core.Translation;

namespace UniTrans.IL2CPP.Fonts
{
    /// <summary>
    /// Version-independent IL2CPP script-aware dynamic Unicode font fallback &amp; UI auto-fit patcher.
    /// Supports Unity 2019 through Unity 6 (6000.x) IL2CPP for Vietnamese, Thai, Lao, Khmer, Burmese,
    /// Russian, Korean, Portuguese, Indonesian, Malay, Filipino, Chinese, and Japanese without console spam.
    /// </summary>
    public sealed class Il2CppFontPatcher
    {
        private readonly Action<string> _log;
        private readonly Dictionary<string, object> _dynamicOsFonts = new Dictionary<string, object>();
        private readonly Dictionary<string, object> _dynamicTmpFonts = new Dictionary<string, object>();
        private readonly HashSet<string> _osFontAttempted = new HashSet<string>();
        private readonly HashSet<string> _tmpAttempted = new HashSet<string>();
        private readonly HashSet<string> _tmpGlobalPatchedBuckets = new HashSet<string>();
        private readonly HashSet<string> _patchedTmpKeys = new HashSet<string>();

        public Il2CppFontPatcher(Action<string> log)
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
                    var name = string.IsNullOrWhiteSpace(preferredName) ? "Segoe UI" : preferredName;
                    return new[] { name, "Segoe UI", "Tahoma", "Arial" };
                }
            }
        }

        public object GetOrCreateDynamicOsFont(string preferredName, string scriptBucket = "default")
        {
            string bucket = string.IsNullOrEmpty(scriptBucket) ? "default" : scriptBucket;
            if (_dynamicOsFonts.TryGetValue(bucket, out var cached) && Il2CppUnityHelper.IsUnityObjectAlive(cached))
                return cached;
            if (!_osFontAttempted.Add(bucket))
                return null;

            var families = GetOsFamiliesForBucket(bucket, preferredName);
            var fontType = Il2CppTypeLookup.Find("UnityEngine.Font");
            if (fontType == null) return null;

            string lastErr = null;

            // 1. Standard Unity Font.CreateDynamicFontFromOSFont(string, int)
            try
            {
                var method = fontType.GetMethod("CreateDynamicFontFromOSFont",
                    BindingFlags.Public | BindingFlags.Static,
                    null,
                    new[] { typeof(string), typeof(int) },
                    null);
                if (method != null)
                {
                    foreach (var fam in families)
                    {
                        try
                        {
                            var created = method.Invoke(null, new object[] { fam, 28 });
                            if (Il2CppUnityHelper.IsUnityObjectAlive(created))
                            {
                                _dynamicOsFonts[bucket] = created;
                                Il2CppUnityHelper.MarkDontDestroyOnLoad(created);
                                _log?.Invoke($"[IL2CPP Font] Created dynamic OS Font ({bucket}: {fam}).");
                                return created;
                            }
                        }
                        catch (Exception inner)
                        {
                            lastErr = (inner.InnerException ?? inner).Message;
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                lastErr = (ex.InnerException ?? ex).Message;
            }

            // 2. Fallback: Unity Font.CreateDynamicFontFromOSFont(Il2CppStringArray, int)
            try
            {
                var il2StrArrType = typeof(Il2CppInterop.Runtime.InteropTypes.Arrays.Il2CppStringArray);
                var arrMethod = fontType.GetMethod("CreateDynamicFontFromOSFont",
                    BindingFlags.Public | BindingFlags.Static,
                    null,
                    new[] { il2StrArrType, typeof(int) },
                    null);
                if (arrMethod != null)
                {
                    var namesArr = new Il2CppInterop.Runtime.InteropTypes.Arrays.Il2CppStringArray(families);
                    var created = arrMethod.Invoke(null, new object[] { namesArr, 28 });
                    if (Il2CppUnityHelper.IsUnityObjectAlive(created))
                    {
                        _dynamicOsFonts[bucket] = created;
                        Il2CppUnityHelper.MarkDontDestroyOnLoad(created);
                        _log?.Invoke($"[IL2CPP Font] Created dynamic OS Font via array ({bucket}: {families[0]}).");
                        return created;
                    }
                }
            }
            catch (Exception ex)
            {
                lastErr = (ex.InnerException ?? ex).Message;
            }

            if (!string.IsNullOrEmpty(lastErr))
                _log?.Invoke($"[IL2CPP Font] Dynamic OS Font ({bucket}) unavailable on this Unity build: {lastErr}");

            return null;
        }

        public void PatchUguiText(object comp, string translatedText, Il2CppRuntimeConfig cfg)
        {
            if (comp == null) return;
            try
            {
                var bucket = ResolveScriptBucket(cfg.TargetLang, translatedText);
                var t = comp.GetType();
                var fontProp = t.GetProperty("font", BindingFlags.Public | BindingFlags.Instance);
                if (fontProp != null && fontProp.CanWrite && (cfg.ForceFontOverride || RichTextProcessor.NeedsUnicodeFontFallback(translatedText)))
                {
                    var dyn = GetOrCreateDynamicOsFont(cfg.FontOverrideName, bucket);
                    if (dyn != null)
                    {
                        var cur = fontProp.GetValue(comp, null);
                        if (!ReferenceEquals(cur, dyn))
                            fontProp.SetValue(comp, dyn, null);
                    }
                }

                // Do NOT force resizeTextForBestFit on Utage UguiNovelText (it manages its own custom novel mesh!)
                if (cfg.AutoResizeUi && t.Name.IndexOf("NovelText", StringComparison.OrdinalIgnoreCase) < 0)
                {
                    var bestFit = t.GetProperty("resizeTextForBestFit", BindingFlags.Public | BindingFlags.Instance);
                    var fontSizeProp = t.GetProperty("fontSize", BindingFlags.Public | BindingFlags.Instance);
                    var minProp = t.GetProperty("resizeTextMinSize", BindingFlags.Public | BindingFlags.Instance);
                    var maxProp = t.GetProperty("resizeTextMaxSize", BindingFlags.Public | BindingFlags.Instance);
                    if (bestFit != null && fontSizeProp != null)
                    {
                        int sz = Convert.ToInt32(fontSizeProp.GetValue(comp, null));
                        if (sz > 0)
                        {
                            int maxS = Math.Max(10, (int)Math.Round(sz * cfg.FontScale));
                            int minS = Math.Max(8, (int)Math.Round(maxS * 0.55f));
                            bestFit.SetValue(comp, true, null);
                            minProp?.SetValue(comp, minS, null);
                            maxProp?.SetValue(comp, maxS, null);
                        }
                    }
                }
            }
            catch { }
        }

        public void PatchTmpText(object comp, string translatedText, Il2CppRuntimeConfig cfg)
        {
            if (comp == null) return;
            try
            {
                var bucket = ResolveScriptBucket(cfg.TargetLang, translatedText);
                EnsureTmpGlobalFallback(cfg.FontOverrideName, bucket);
                var dynTmp = GetOrCreateTmpFontAsset(cfg.FontOverrideName, bucket);
                var t = comp.GetType();
                var fontProp = t.GetProperty("font", BindingFlags.Public | BindingFlags.Instance);
                var curFont = fontProp?.GetValue(comp, null);

                if (dynTmp != null)
                {
                    if (cfg.ForceFontOverride && fontProp != null && fontProp.CanWrite)
                    {
                        fontProp.SetValue(comp, dynTmp, null);
                    }
                    else if (curFont != null)
                    {
                        int fid = Il2CppUnityHelper.GetInstanceId(curFont);
                        if (fid != 0 && _patchedTmpKeys.Add(fid + ":" + bucket))
                        {
                            TryAddToIl2CppListProperty(curFont, "fallbackFontAssetTable", dynTmp);
                        }
                    }
                }

                if (cfg.AutoResizeUi)
                {
                    var autoProp = t.GetProperty("enableAutoSizing", BindingFlags.Public | BindingFlags.Instance);
                    var szProp = t.GetProperty("fontSize", BindingFlags.Public | BindingFlags.Instance);
                    var minProp = t.GetProperty("fontSizeMin", BindingFlags.Public | BindingFlags.Instance);
                    var maxProp = t.GetProperty("fontSizeMax", BindingFlags.Public | BindingFlags.Instance);
                    if (autoProp != null && szProp != null && !(bool)autoProp.GetValue(comp, null))
                    {
                        float curSz = Convert.ToSingle(szProp.GetValue(comp, null));
                        if (curSz > 1f)
                        {
                            float maxS = Math.Max(10f, curSz * cfg.FontScale);
                            float minS = Math.Max(8f, maxS * 0.55f);
                            maxProp?.SetValue(comp, maxS, null);
                            minProp?.SetValue(comp, minS, null);
                            autoProp.SetValue(comp, true, null);
                        }
                    }
                }
            }
            catch { }
        }

        private void EnsureTmpGlobalFallback(string preferredFontName, string scriptBucket = "default")
        {
            string bucket = string.IsNullOrEmpty(scriptBucket) ? "default" : scriptBucket;
            if (_tmpGlobalPatchedBuckets.Contains(bucket)) return;
            var dynTmp = GetOrCreateTmpFontAsset(preferredFontName, bucket);
            if (dynTmp == null) return;

            var settingsType = Il2CppTypeLookup.Find("TMPro.TMP_Settings");
            if (settingsType == null) return;

            try
            {
                var prop = settingsType.GetProperty("fallbackFontAssets", BindingFlags.Public | BindingFlags.Static);
                var listObj = prop?.GetValue(null, null);
                if (listObj != null)
                {
                    listObj.GetType().GetMethod("Add")?.Invoke(listObj, new[] { dynTmp });
                    _tmpGlobalPatchedBuckets.Add(bucket);
                    _log?.Invoke($"[IL2CPP Font] Registered TMP fallback globally ({bucket}).");
                }
            }
            catch { }
        }

        private object GetOrCreateTmpFontAsset(string preferredFontName, string scriptBucket = "default")
        {
            string bucket = string.IsNullOrEmpty(scriptBucket) ? "default" : scriptBucket;
            if (_dynamicTmpFonts.TryGetValue(bucket, out var cached) && Il2CppUnityHelper.IsUnityObjectAlive(cached))
                return cached;
            if (!_tmpAttempted.Add(bucket))
                return null;

            var tmpFontType = Il2CppTypeLookup.Find("TMPro.TMP_FontAsset");
            var fontType = Il2CppTypeLookup.Find("UnityEngine.Font");
            if (tmpFontType == null) return null;

            var families = GetOsFamiliesForBucket(bucket, preferredFontName);

            // 1. Unity 6 / TMP 3.2+ direct OS Font Family API: CreateFontAsset(familyName, styleName, pointSize)
            try
            {
                var createOs = tmpFontType.GetMethod("CreateFontAsset",
                    BindingFlags.Public | BindingFlags.Static,
                    null,
                    new[] { typeof(string), typeof(string), typeof(int) },
                    null);
                if (createOs != null)
                {
                    foreach (var fam in families)
                    {
                        try
                        {
                            var created = createOs.Invoke(null, new object[] { fam, "Regular", 90 });
                            if (Il2CppUnityHelper.IsUnityObjectAlive(created))
                            {
                                _dynamicTmpFonts[bucket] = created;
                                Il2CppUnityHelper.MarkDontDestroyOnLoad(created);
                                _log?.Invoke($"[IL2CPP Font] Created dynamic TMP_FontAsset from OS family ({bucket}: {fam}).");
                                return created;
                            }
                        }
                        catch { }
                    }
                }
            }
            catch { }

            // 2. Unity 2019–2023 TMP API via direct Windows TTF/TTC file: new Font(ttfPath) -> CreateFontAsset(Font)
            if (fontType != null)
            {
                var create = tmpFontType.GetMethod("CreateFontAsset",
                    BindingFlags.Public | BindingFlags.Static,
                    null,
                    new[] { fontType },
                    null);

                string ttfPath = ResolveWindowsFontPath(bucket, preferredFontName);
                if (create != null && !string.IsNullOrEmpty(ttfPath))
                {
                    try
                    {
                        var fontCtor = fontType.GetConstructor(new[] { typeof(string) });
                        var ttfFont = fontCtor?.Invoke(new object[] { ttfPath });
                        if (Il2CppUnityHelper.IsUnityObjectAlive(ttfFont))
                        {
                            Il2CppUnityHelper.MarkDontDestroyOnLoad(ttfFont);
                            var created = create.Invoke(null, new object[] { ttfFont });
                            if (Il2CppUnityHelper.IsUnityObjectAlive(created))
                            {
                                _dynamicTmpFonts[bucket] = created;
                                Il2CppUnityHelper.MarkDontDestroyOnLoad(created);
                                _log?.Invoke($"[IL2CPP Font] Created dynamic TMP_FontAsset from TTF ({bucket}: {Path.GetFileName(ttfPath)}).");
                                return created;
                            }
                        }
                    }
                    catch { }
                }

                // 3. Fallback: Classic Unity TMP API CreateFontAsset(UnityEngine.Font) via OS Font
                var osFont = GetOrCreateDynamicOsFont(preferredFontName, bucket);
                if (osFont != null && create != null)
                {
                    try
                    {
                        var created = create.Invoke(null, new object[] { osFont });
                        if (Il2CppUnityHelper.IsUnityObjectAlive(created))
                        {
                            _dynamicTmpFonts[bucket] = created;
                            Il2CppUnityHelper.MarkDontDestroyOnLoad(created);
                            _log?.Invoke($"[IL2CPP Font] Created dynamic TMP_FontAsset ({bucket}).");
                            return created;
                        }
                    }
                    catch (Exception ex)
                    {
                        _log?.Invoke($"[IL2CPP Font] CreateFontAsset({bucket}) note: {(ex.InnerException ?? ex).Message}");
                    }
                }
            }

            return null;
        }

        private static string ResolveWindowsFontPath(string bucket, string fontName)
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
                    else if (lower.Contains("roboto")) candidates.Add("Roboto-Regular.ttf");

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
            return null;
        }

        private static void TryAddToIl2CppListProperty(object owner, string propName, object item)
        {
            try
            {
                var p = owner.GetType().GetProperty(propName, BindingFlags.Public | BindingFlags.Instance);
                var listObj = p?.GetValue(owner, null);
                if (listObj == null) return;
                var contains = listObj.GetType().GetMethod("Contains");
                if (contains != null && (bool)contains.Invoke(listObj, new[] { item }))
                    return;
                listObj.GetType().GetMethod("Add")?.Invoke(listObj, new[] { item });
            }
            catch { }
        }
    }
}
