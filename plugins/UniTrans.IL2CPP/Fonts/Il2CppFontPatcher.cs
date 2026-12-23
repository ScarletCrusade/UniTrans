using System;
using System.Collections.Generic;
using System.Reflection;
using UniTrans.Core.Translation;

namespace UniTrans.IL2CPP.Fonts
{
    /// <summary>
    /// Version-independent IL2CPP dynamic Vietnamese font fallback & UI auto-fit patcher.
    /// Zero compile-time dependency on game-specific UnityEngine.CoreModule versions.
    /// </summary>
    public sealed class Il2CppFontPatcher
    {
        private readonly Action<string> _log;
        private object _dynamicOsFont;
        private object _dynamicTmpFont;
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
            try
            {
                var fontType = Il2CppTypeLookup.Find("UnityEngine.Font");
                if (fontType == null) return null;

                var method = fontType.GetMethod("CreateDynamicFontFromOSFont",
                    BindingFlags.Public | BindingFlags.Static,
                    null,
                    new[] { typeof(string), typeof(int) },
                    null);

                if (method != null)
                {
                    var name = string.IsNullOrWhiteSpace(preferredName) ? "Segoe UI" : preferredName;
                    _dynamicOsFont = method.Invoke(null, new object[] { name, 28 });
                    Il2CppUnityHelper.MarkDontDestroyOnLoad(_dynamicOsFont);
                    _log?.Invoke($"[IL2CPP Font] Created dynamic Vietnamese OS Font ({name}).");
                }
            }
            catch (Exception ex)
            {
                _log?.Invoke($"[IL2CPP Font] OS font creation warning: {ex.Message}");
            }
            return _dynamicOsFont;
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

                if (cfg.AutoResizeUi)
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
            if (tmpFontType == null || fontType == null) return null;

            var osFont = GetOrCreateDynamicOsFont(preferredFontName);
            if (osFont == null) return null;

            try
            {
                var create = tmpFontType.GetMethod("CreateFontAsset", BindingFlags.Public | BindingFlags.Static, null, new[] { fontType }, null);
                if (create != null)
                {
                    _dynamicTmpFont = create.Invoke(null, new[] { osFont });
                    Il2CppUnityHelper.MarkDontDestroyOnLoad(_dynamicTmpFont);
                    _log?.Invoke("[IL2CPP Font] Created dynamic Vietnamese TMP_FontAsset.");
                }
            }
            catch (Exception ex)
            {
                _log?.Invoke($"[IL2CPP Font] CreateFontAsset warning: {ex.Message}");
            }
            return _dynamicTmpFont;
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
