using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using UniTrans.Core.Translation;

namespace UniTrans.IL2CPP.Fonts
{
    /// <summary>
    /// Version-independent IL2CPP dynamic Vietnamese font fallback & UI auto-fit patcher.
    /// Supports Unity 2019 through Unity 6 (6000.x) IL2CPP without console spam.
    /// </summary>
    public sealed class Il2CppFontPatcher
    {
        private readonly Action<string> _log;
        private object _dynamicOsFont;
        private object _dynamicTmpFont;
        private bool _osFontInitAttempted;
        private bool _tmpInitAttempted;
        private bool _tmpGlobalPatched;
        private readonly HashSet<int> _patchedTmpIds = new HashSet<int>();

        public Il2CppFontPatcher(Action<string> log)
        {
            _log = log;
        }

        public object GetOrCreateDynamicOsFont(string preferredName)
        {
            if (_dynamicOsFont != null) return _dynamicOsFont;
            if (_osFontInitAttempted) return null;
            _osFontInitAttempted = true;

            var name = string.IsNullOrWhiteSpace(preferredName) ? "Segoe UI" : preferredName;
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
                    var created = method.Invoke(null, new object[] { name, 28 });
                    if (Il2CppUnityHelper.IsUnityObjectAlive(created))
                    {
                        _dynamicOsFont = created;
                        Il2CppUnityHelper.MarkDontDestroyOnLoad(_dynamicOsFont);
                        _log?.Invoke($"[IL2CPP Font] Created dynamic Vietnamese OS Font ({name}).");
                        return _dynamicOsFont;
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
                    var namesArr = new Il2CppInterop.Runtime.InteropTypes.Arrays.Il2CppStringArray(new[] { name, "Segoe UI", "Arial" });
                    var created = arrMethod.Invoke(null, new object[] { namesArr, 28 });
                    if (Il2CppUnityHelper.IsUnityObjectAlive(created))
                    {
                        _dynamicOsFont = created;
                        Il2CppUnityHelper.MarkDontDestroyOnLoad(_dynamicOsFont);
                        _log?.Invoke($"[IL2CPP Font] Created dynamic Vietnamese OS Font via array ({name}).");
                        return _dynamicOsFont;
                    }
                }
            }
            catch (Exception ex)
            {
                lastErr = (ex.InnerException ?? ex).Message;
            }

            if (!string.IsNullOrEmpty(lastErr))
                _log?.Invoke($"[IL2CPP Font] Dynamic OS Font unavailable on this Unity build (using game's built-in font): {lastErr}");

            return null;
        }

        public void PatchUguiText(object comp, string translatedText, Il2CppRuntimeConfig cfg)
        {
            if (comp == null) return;
            try
            {
                var t = comp.GetType();
                var fontProp = t.GetProperty("font", BindingFlags.Public | BindingFlags.Instance);
                if (fontProp != null && fontProp.CanWrite && (cfg.ForceFontOverride || RichTextProcessor.ContainsVietnameseDiacritics(translatedText)))
                {
                    var dyn = GetOrCreateDynamicOsFont(cfg.FontOverrideName);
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
                EnsureTmpGlobalFallback(cfg.FontOverrideName);
                var dynTmp = GetOrCreateTmpFontAsset(cfg.FontOverrideName);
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
                        if (fid != 0 && _patchedTmpIds.Add(fid))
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

        private void EnsureTmpGlobalFallback(string preferredFontName)
        {
            if (_tmpGlobalPatched) return;
            var dynTmp = GetOrCreateTmpFontAsset(preferredFontName);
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
                    _tmpGlobalPatched = true;
                    _log?.Invoke("[IL2CPP Font] Registered Vietnamese TMP fallback globally.");
                }
            }
            catch { }
        }

        private object GetOrCreateTmpFontAsset(string preferredFontName)
        {
            if (_dynamicTmpFont != null) return _dynamicTmpFont;
            if (_tmpInitAttempted) return null;
            _tmpInitAttempted = true;

            var tmpFontType = Il2CppTypeLookup.Find("TMPro.TMP_FontAsset");
            var fontType = Il2CppTypeLookup.Find("UnityEngine.Font");
            if (tmpFontType == null) return null;

            var name = string.IsNullOrWhiteSpace(preferredFontName) ? "Segoe UI" : preferredFontName;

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
                    var created = createOs.Invoke(null, new object[] { name, "Regular", 90 });
                    if (Il2CppUnityHelper.IsUnityObjectAlive(created))
                    {
                        _dynamicTmpFont = created;
                        Il2CppUnityHelper.MarkDontDestroyOnLoad(_dynamicTmpFont);
                        _log?.Invoke($"[IL2CPP Font] Created dynamic Vietnamese TMP_FontAsset from OS family ({name}).");
                        return _dynamicTmpFont;
                    }
                }
            }
            catch { }

            // 2. Unity 2019–2023 TMP API via direct Windows TTF file: new Font(ttfPath) -> CreateFontAsset(Font)
            if (fontType != null)
            {
                var create = tmpFontType.GetMethod("CreateFontAsset",
                    BindingFlags.Public | BindingFlags.Static,
                    null,
                    new[] { fontType },
                    null);

                string ttfPath = ResolveWindowsFontPath(name);
                if (create != null && !string.IsNullOrEmpty(ttfPath))
                {
                    try
                    {
                        var fontCtor = fontType.GetConstructor(new[] { typeof(string) });
                        var ttfFont = fontCtor?.Invoke(new object[] { ttfPath });
                        if (Il2CppUnityHelper.IsUnityObjectAlive(ttfFont))
                        {
                            Il2CppUnityHelper.MarkDontDestroyOnLoad(ttfFont);
                            var created = create.Invoke(null, new[] { ttfFont });
                            if (Il2CppUnityHelper.IsUnityObjectAlive(created))
                            {
                                _dynamicTmpFont = created;
                                Il2CppUnityHelper.MarkDontDestroyOnLoad(_dynamicTmpFont);
                                _log?.Invoke($"[IL2CPP Font] Created dynamic Vietnamese TMP_FontAsset from TTF ({Path.GetFileName(ttfPath)}).");
                                return _dynamicTmpFont;
                            }
                        }
                    }
                    catch { }
                }

                // 3. Fallback: Classic Unity TMP API CreateFontAsset(UnityEngine.Font) via OS Font
                var osFont = GetOrCreateDynamicOsFont(name);
                if (osFont != null && create != null)
                {
                    try
                    {
                        var created = create.Invoke(null, new[] { osFont });
                        if (Il2CppUnityHelper.IsUnityObjectAlive(created))
                        {
                            _dynamicTmpFont = created;
                            Il2CppUnityHelper.MarkDontDestroyOnLoad(_dynamicTmpFont);
                            _log?.Invoke("[IL2CPP Font] Created dynamic Vietnamese TMP_FontAsset.");
                            return _dynamicTmpFont;
                        }
                    }
                    catch (Exception ex)
                    {
                        _log?.Invoke($"[IL2CPP Font] CreateFontAsset note: {(ex.InnerException ?? ex).Message}");
                    }
                }
            }

            return _dynamicTmpFont;
        }

        private static string ResolveWindowsFontPath(string fontName)
        {
            var winFonts = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "Fonts");
            if (!Directory.Exists(winFonts)) return null;

            var lower = (fontName ?? string.Empty).ToLowerInvariant();
            var candidates = new List<string>();
            if (lower.Contains("segoe")) candidates.Add("segoeui.ttf");
            else if (lower.Contains("arial")) candidates.Add("arial.ttf");
            else if (lower.Contains("tahoma")) candidates.Add("tahoma.ttf");
            else if (lower.Contains("roboto")) candidates.Add("Roboto-Regular.ttf");

            candidates.Add("segoeui.ttf");
            candidates.Add("arial.ttf");
            candidates.Add("tahoma.ttf");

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
