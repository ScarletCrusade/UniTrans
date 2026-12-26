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
        private readonly HashSet<int> _dynamicTmpFontIds = new HashSet<int>();
        private readonly HashSet<string> _osFontAttempted = new HashSet<string>();
        private readonly HashSet<string> _tmpAttempted = new HashSet<string>();
        private readonly HashSet<string> _tmpGlobalPatchedBuckets = new HashSet<string>();
        private readonly HashSet<string> _chainedDynBuckets = new HashSet<string>();
        private readonly HashSet<string> _patchedTmpKeys = new HashSet<string>();
        private readonly HashSet<string> _linkedOrigToDyn = new HashSet<string>();
        private readonly Dictionary<int, int> _origCountPerDyn = new Dictionary<int, int>();
        private readonly Dictionary<int, WeakReference> _originalTmpFonts = new Dictionary<int, WeakReference>();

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
                    return new[] { "Leelawadee UI", "Tahoma", "Segoe UI", "Yu Gothic", "Segoe UI Symbol" };
                case "myanmar":
                    return new[] { "Myanmar Text", "Segoe UI", "Yu Gothic", "Segoe UI Symbol" };
                case "korean":
                    return new[] { "Malgun Gothic", "Segoe UI", "Yu Gothic", "Segoe UI Symbol" };
                case "chinese":
                    return new[] { "Microsoft YaHei", "SimHei", "Segoe UI", "Yu Gothic", "Segoe UI Symbol" };
                case "japanese":
                    return new[] { "Yu Gothic", "Meiryo", "MS Gothic", "Segoe UI", "Segoe UI Symbol" };
                case "cjk_fallback":
                    return new[] { "Yu Gothic", "Meiryo", "Microsoft YaHei", "Malgun Gothic", "MS Gothic" };
                case "symbols":
                    return new[] { "Segoe UI Symbol", "Cambria Math", "Segoe UI" };
                default:
                {
                    var name = string.IsNullOrWhiteSpace(preferredName) ? "Segoe UI" : preferredName;
                    return new[] { name, "Segoe UI", "Tahoma", "Arial", "Yu Gothic", "Microsoft YaHei", "Segoe UI Symbol" };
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

            // 1. Preferred: composite multi-family OS Font (automatically chains CJK & Symbol fallbacks for uGUI Text!)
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
                        _log?.Invoke($"[IL2CPP Font] Created composite OS Font ({bucket}: {families[0]} + CJK/Symbol fallback).");
                        return created;
                    }
                }
            }
            catch (Exception ex)
            {
                lastErr = (ex.InnerException ?? ex).Message;
            }

            // 2. Fallback: single-family Unity Font.CreateDynamicFontFromOSFont(string, int)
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

            if (!string.IsNullOrEmpty(lastErr))
                _log?.Invoke($"[IL2CPP Font] Dynamic OS Font ({bucket}) unavailable on this Unity build: {lastErr}");

            return null;
        }

        public void EnsureGlobalFallbacks(Il2CppRuntimeConfig cfg)
        {
            if (cfg == null || !cfg.TranslationEnabled) return;
            var bucket = ResolveScriptBucket(cfg.TargetLang, string.Empty);
            EnsureTmpGlobalFallback(cfg.FontOverrideName, bucket);
            var primary = GetOrCreateTmpFontAsset(cfg.FontOverrideName, bucket);
            if (primary != null)
                EnsureUniversalFallbackChain(primary, cfg.FontOverrideName, bucket);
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
                int compId = Il2CppUnityHelper.GetInstanceId(comp);
                bool fontChanged = false;

                if (dynTmp != null)
                {
                    EnsureUniversalFallbackChain(dynTmp, cfg.FontOverrideName, bucket);

                    // Remember the component's original game font before overriding
                    if (curFont != null && !IsOurDynamicTmpFont(curFont) && compId != 0 && !_originalTmpFonts.ContainsKey(compId))
                        _originalTmpFonts[compId] = new WeakReference(curFont);

                    if (cfg.ForceFontOverride && fontProp != null && fontProp.CanWrite)
                    {
                        // Preserve original game font as #1 fallback on dynTmp (cycle-safe!) so CJK spaces,
                        // symbols, and custom game glyphs NEVER turn into □ when ForceFontOverride is ON!
                        object origFont = (!IsOurDynamicTmpFont(curFont) ? curFont : null)
                                          ?? GetSavedOriginalFont(compId);
                        if (origFont != null && Il2CppUnityHelper.IsUnityObjectAlive(origFont))
                        {
                            LinkOriginalFontAsFallback(dynTmp, origFont, bucket);
                        }

                        if (!AreSameUnityObject(curFont, dynTmp))
                        {
                            fontProp.SetValue(comp, dynTmp, null);
                            fontChanged = true;
                        }
                    }
                    else
                    {
                        // If user turned ForceFontOverride OFF live, restore the original game font first
                        object activeFont = curFont;
                        if (IsOurDynamicTmpFont(curFont))
                        {
                            var savedOrig = GetSavedOriginalFont(compId);
                            if (savedOrig != null && Il2CppUnityHelper.IsUnityObjectAlive(savedOrig) && fontProp != null && fontProp.CanWrite)
                            {
                                fontProp.SetValue(comp, savedOrig, null);
                                activeFont = savedOrig;
                                fontChanged = true;
                            }
                        }

                        if (activeFont != null && !IsOurDynamicTmpFont(activeFont))
                        {
                            int fid = Il2CppUnityHelper.GetInstanceId(activeFont);
                            if (fid != 0 && _patchedTmpKeys.Add(fid + ":" + bucket))
                            {
                                // Ensure no cycle before linking activeFont -> dynTmp
                                UnlinkOriginalFromDyn(dynTmp, activeFont);
                                if (TryAddToIl2CppListProperty(activeFont, "fallbackFontAssetTable", dynTmp))
                                    fontChanged = true;
                            }
                        }
                    }

                    if (fontChanged)
                    {
                        try
                        {
                            t.GetMethod("SetAllDirty", BindingFlags.Public | BindingFlags.Instance, null, Type.EmptyTypes, null)
                             ?.Invoke(comp, null);
                        }
                        catch { }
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

        private void EnsureUniversalFallbackChain(object primaryDynTmp, string preferredFontName, string bucket)
        {
            if (primaryDynTmp == null || !_chainedDynBuckets.Add(bucket)) return;

            var secondaryBuckets = new List<string>(3);
            if (bucket != "default")
                secondaryBuckets.Add("default");
            if (bucket != "japanese" && bucket != "chinese" && bucket != "korean" && bucket != "cjk_fallback")
                secondaryBuckets.Add("cjk_fallback");
            if (bucket != "symbols")
                secondaryBuckets.Add("symbols");

            int attached = 0;
            for (int i = 0; i < secondaryBuckets.Count; i++)
            {
                var fbBucket = secondaryBuckets[i];
                var fbFont = GetOrCreateTmpFontAsset(preferredFontName, fbBucket);
                if (fbFont != null && !AreSameUnityObject(primaryDynTmp, fbFont))
                {
                    if (TryAddToIl2CppListProperty(primaryDynTmp, "fallbackFontAssetTable", fbFont))
                        attached++;
                    EnsureTmpGlobalFallback(preferredFontName, fbBucket);
                }
            }

            if (attached > 0)
                _log?.Invoke($"[IL2CPP Font] Chained {attached} universal fallback font(s) onto '{bucket}' (CJK/full-width/symbol protection active).");
        }

        private void LinkOriginalFontAsFallback(object dynTmp, object origFont, string bucket)
        {
            int dynId = Il2CppUnityHelper.GetInstanceId(dynTmp);
            int origId = Il2CppUnityHelper.GetInstanceId(origFont);
            if (dynId == 0 || origId == 0 || dynId == origId) return;

            string pairKey = dynId + "->" + origId;
            if (!_linkedOrigToDyn.Add(pairKey)) return;

            // Cap original game fonts chained onto one dynamic font to keep lookup fast
            _origCountPerDyn.TryGetValue(dynId, out int curCount);
            if (curCount >= 8) return;

            // Break any reverse link (origFont -> dynTmp) so fallback graph stays strictly acyclic
            TryRemoveFromIl2CppListProperty(origFont, "fallbackFontAssetTable", dynTmp);
            _patchedTmpKeys.Remove(origId + ":" + bucket);

            if (TryAddToIl2CppListProperty(dynTmp, "fallbackFontAssetTable", origFont, insertFirst: true))
            {
                _origCountPerDyn[dynId] = curCount + 1;
                _log?.Invoke($"[IL2CPP Font] Preserved original game TMP font as fallback on '{bucket}' override.");
            }
        }

        private void UnlinkOriginalFromDyn(object dynTmp, object origFont)
        {
            int dynId = Il2CppUnityHelper.GetInstanceId(dynTmp);
            int origId = Il2CppUnityHelper.GetInstanceId(origFont);
            if (dynId == 0 || origId == 0) return;

            string pairKey = dynId + "->" + origId;
            if (_linkedOrigToDyn.Remove(pairKey))
            {
                TryRemoveFromIl2CppListProperty(dynTmp, "fallbackFontAssetTable", origFont);
                if (_origCountPerDyn.TryGetValue(dynId, out int c) && c > 0)
                    _origCountPerDyn[dynId] = c - 1;
            }
        }

        private bool IsOurDynamicTmpFont(object fontObj)
        {
            if (fontObj == null) return false;
            int id = Il2CppUnityHelper.GetInstanceId(fontObj);
            return id != 0 && _dynamicTmpFontIds.Contains(id);
        }

        private object GetSavedOriginalFont(int compId)
        {
            if (compId == 0) return null;
            return _originalTmpFonts.TryGetValue(compId, out var wr) ? wr.Target : null;
        }

        private static bool AreSameUnityObject(object a, object b)
        {
            if (ReferenceEquals(a, b)) return true;
            if (a == null || b == null) return false;
            int idA = Il2CppUnityHelper.GetInstanceId(a);
            int idB = Il2CppUnityHelper.GetInstanceId(b);
            return idA != 0 && idA == idB;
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
                    var contains = listObj.GetType().GetMethod("Contains");
                    bool already = contains != null && (bool)contains.Invoke(listObj, new[] { dynTmp });
                    if (!already)
                        listObj.GetType().GetMethod("Add")?.Invoke(listObj, new[] { dynTmp });
                    _tmpGlobalPatchedBuckets.Add(bucket);
                    _log?.Invoke($"[IL2CPP Font] Registered TMP fallback globally ({bucket}).");
                }
            }
            catch { }
        }

        private void RegisterDynamicTmpFont(string bucket, object created, string logMsg)
        {
            _dynamicTmpFonts[bucket] = created;
            int id = Il2CppUnityHelper.GetInstanceId(created);
            if (id != 0) _dynamicTmpFontIds.Add(id);
            Il2CppUnityHelper.MarkDontDestroyOnLoad(created);
            _log?.Invoke(logMsg);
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
                                RegisterDynamicTmpFont(bucket, created, $"[IL2CPP Font] Created dynamic TMP_FontAsset from OS family ({bucket}: {fam}).");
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
                                RegisterDynamicTmpFont(bucket, created, $"[IL2CPP Font] Created dynamic TMP_FontAsset from TTF ({bucket}: {Path.GetFileName(ttfPath)}).");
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
                            RegisterDynamicTmpFont(bucket, created, $"[IL2CPP Font] Created dynamic TMP_FontAsset ({bucket}).");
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
                case "cjk_fallback":
                    candidates.AddRange(new[] { "YuGothR.ttc", "meiryo.ttc", "msyh.ttc", "malgun.ttf", "msgothic.ttc" });
                    break;
                case "symbols":
                    candidates.AddRange(new[] { "seguisym.ttf", "cambria.ttc", "segoeui.ttf" });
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

        private static bool TryAddToIl2CppListProperty(object owner, string propName, object item, bool insertFirst = false)
        {
            if (owner == null || item == null || AreSameUnityObject(owner, item)) return false;
            try
            {
                var p = owner.GetType().GetProperty(propName, BindingFlags.Public | BindingFlags.Instance);
                if (p == null) return false;
                var listObj = p.GetValue(owner, null);
                if (listObj == null && p.CanWrite)
                {
                    listObj = Activator.CreateInstance(p.PropertyType);
                    if (listObj != null)
                        p.SetValue(owner, listObj, null);
                }
                if (listObj == null) return false;

                var listType = listObj.GetType();
                var contains = listType.GetMethod("Contains");
                if (contains != null && (bool)contains.Invoke(listObj, new[] { item }))
                    return false;

                if (insertFirst)
                {
                    var insert = listType.GetMethod("Insert", new[] { typeof(int), item.GetType() })
                              ?? listType.GetMethod("Insert");
                    if (insert != null)
                    {
                        insert.Invoke(listObj, new object[] { 0, item });
                        return true;
                    }
                }

                var add = listType.GetMethod("Add");
                if (add != null)
                {
                    add.Invoke(listObj, new[] { item });
                    return true;
                }
            }
            catch { }
            return false;
        }

        private static void TryRemoveFromIl2CppListProperty(object owner, string propName, object item)
        {
            if (owner == null || item == null) return;
            try
            {
                var p = owner.GetType().GetProperty(propName, BindingFlags.Public | BindingFlags.Instance);
                var listObj = p?.GetValue(owner, null);
                if (listObj == null) return;
                listObj.GetType().GetMethod("Remove")?.Invoke(listObj, new[] { item });
            }
            catch { }
        }
    }
}
