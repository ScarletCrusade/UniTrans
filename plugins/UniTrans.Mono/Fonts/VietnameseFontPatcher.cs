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
    /// Dynamically builds OS/Unicode fallback fonts for Unity uGUI Text and TextMeshPro (TMP_FontAsset)
    /// so Japanese Unity games render Vietnamese diacritics (ă, â, đ, ê, ô, ơ, ư + tone marks)
    /// cleanly with zero blank tofu boxes (□□□), plus smart UI auto-fit sizing.
    /// </summary>
    public sealed class VietnameseFontPatcher
    {
        private readonly Action<string> _log;
        private Font _dynamicOsFont;
        private object _dynamicTmpFontAsset;
        private bool _tmpFallbackInitialized;
        private bool _tmpGlobalPatched;
        private readonly HashSet<int> _patchedTmpFonts = new HashSet<int>();

        private Type _tmpFontAssetType;
        private Type _tmpSettingsType;

        public VietnameseFontPatcher(Action<string> log)
        {
            _log = log;
        }

        public Font GetOrCreateDynamicOsFont(string preferredName = "Segoe UI")
        {
            if (_dynamicOsFont != null)
                return _dynamicOsFont;

            try
            {
                var candidates = new List<string>();
                if (!string.IsNullOrWhiteSpace(preferredName))
                    candidates.Add(preferredName);
                candidates.Add("Segoe UI");
                candidates.Add("Tahoma");
                candidates.Add("Arial");
                candidates.Add("Noto Sans");
                candidates.Add("Microsoft Sans Serif");

                _dynamicOsFont = Font.CreateDynamicFontFromOSFont(candidates.ToArray(), 28);
                if (_dynamicOsFont != null)
                {
                    UnityEngine.Object.DontDestroyOnLoad(_dynamicOsFont);
                    _dynamicOsFont.hideFlags = HideFlags.HideAndDontSave;
                    _log?.Invoke($"[Font] Dynamic Vietnamese OS font ready: {_dynamicOsFont.name}");
                }
            }
            catch (Exception ex)
            {
                _log?.Invoke($"[Font] CreateDynamicFontFromOSFont warning: {ex.Message}");
            }

            return _dynamicOsFont;
        }

        public void EnsureTmpGlobalFallback(string preferredFontName)
        {
            if (_tmpGlobalPatched) return;

            try
            {
                var tmpFont = GetOrCreateDynamicTmpFontAsset(preferredFontName);
                if (tmpFont == null || _tmpSettingsType == null) return;

                var prop = _tmpSettingsType.GetProperty("fallbackFontAssets", BindingFlags.Public | BindingFlags.Static);
                var listObj = prop?.GetValue(null, null) as IList;
                if (listObj != null)
                {
                    if (!listObj.Contains(tmpFont))
                    {
                        listObj.Add(tmpFont);
                        _log?.Invoke("[Font] Registered dynamic Vietnamese TMP_FontAsset into TMP_Settings.fallbackFontAssets");
                    }
                    _tmpGlobalPatched = true;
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
                var type = textComp.GetType();
                var fontProp = type.GetProperty("font", BindingFlags.Public | BindingFlags.Instance);
                var currentFont = fontProp?.GetValue(textComp, null) as Font;

                bool needsFontSwap = cfg.ForceFontOverride || NeedsVietnameseFallback(currentFont, translatedText);
                if (needsFontSwap && fontProp != null && fontProp.CanWrite)
                {
                    var dyn = GetOrCreateDynamicOsFont(cfg.FontOverrideName);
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
                EnsureTmpGlobalFallback(cfg.FontOverrideName);
                var dynTmp = GetOrCreateDynamicTmpFontAsset(cfg.FontOverrideName);

                var type = tmpComp.GetType();
                var fontProp = type.GetProperty("font", BindingFlags.Public | BindingFlags.Instance);
                var curTmpFont = fontProp?.GetValue(tmpComp, null);

                if (dynTmp != null)
                {
                    bool forceOrMissing = cfg.ForceFontOverride;
                    if (!forceOrMissing && curTmpFont != null && RichTextProcessor.ContainsVietnameseDiacritics(translatedText))
                    {
                        if (curTmpFont is UnityEngine.Object curObj && curObj != null)
                        {
                            int fontId = curObj.GetInstanceID();
                            if (_patchedTmpFonts.Add(fontId))
                            {
                                AttachFallbackToTmpFontAsset(curTmpFont, dynTmp);
                            }
                        }
                    }

                    if (forceOrMissing && fontProp != null && fontProp.CanWrite && !ReferenceEquals(curTmpFont, dynTmp))
                    {
                        fontProp.SetValue(tmpComp, dynTmp, null);
                    }
                    else if (curTmpFont is UnityEngine.Object curObj2 && curObj2 != null)
                    {
                        int fontId = curObj2.GetInstanceID();
                        if (_patchedTmpFonts.Add(fontId))
                        {
                            AttachFallbackToTmpFontAsset(curTmpFont, dynTmp);
                        }
                    }

                    // Ensure TextMeshPro refreshes its cached glyph mesh after fallback attachment
                    // (critical for TMP_Dropdown captions & popup items instantiated from prefabs!)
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

        private object GetOrCreateDynamicTmpFontAsset(string preferredFontName)
        {
            if (_dynamicTmpFontAsset != null)
                return _dynamicTmpFontAsset;
            if (_tmpFallbackInitialized)
                return null;
            _tmpFallbackInitialized = true;

            _tmpFontAssetType = FindTypeAcrossAssemblies("TMPro.TMP_FontAsset");
            _tmpSettingsType = FindTypeAcrossAssemblies("TMPro.TMP_Settings");
            if (_tmpFontAssetType == null)
                return null;

            string preferred = string.IsNullOrWhiteSpace(preferredFontName) ? "Segoe UI" : preferredFontName;
            string ttfPath = ResolveWindowsFontPath(preferred);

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
                    var created = osFamilyMethod.Invoke(null, new object[] { preferred, "Regular", 90 });
                    if (created is UnityEngine.Object uo && uo != null)
                    {
                        FinalizeTmpFontAsset(uo, $"OS family ({preferred})");
                        return _dynamicTmpFontAsset;
                    }
                }
            }
            catch (Exception ex)
            {
                _log?.Invoke($"[Font] TMP OS-family CreateFontAsset note: {(ex.InnerException ?? ex).Message}");
            }

            var simpleFontMethod = _tmpFontAssetType.GetMethod(
                "CreateFontAsset",
                BindingFlags.Public | BindingFlags.Static,
                null,
                new[] { typeof(Font) },
                null);

            // 2. Direct TTF file Font(ttfPath) -> CreateFontAsset(Font)
            // CRITICAL for Unity 2019–2023 / TMP 3.0.x: Font.CreateDynamicFontFromOSFont(string[], int)
            // returns null inside FreeType/TMP CreateFontAsset, whereas new Font("C:\Windows\Fonts\segoeui.ttf")
            // gives FreeType the real TTF face so ALL Vietnamese glyphs render cleanly (including TMP_Dropdown)!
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
                            FinalizeTmpFontAsset(uo, Path.GetFileName(ttfPath));
                            return _dynamicTmpFontAsset;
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
                foreach (var fam in new[] { preferred, "Segoe UI", "Arial", "Tahoma" })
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
                            FinalizeTmpFontAsset(uo, $"single OS font ({fam})");
                            return _dynamicTmpFontAsset;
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
                var osFont = GetOrCreateDynamicOsFont(preferred);
                if (osFont != null)
                {
                    try
                    {
                        var created = simpleFontMethod.Invoke(null, new object[] { osFont });
                        if (created is UnityEngine.Object uo && uo != null)
                        {
                            FinalizeTmpFontAsset(uo, "composite OS font");
                            return _dynamicTmpFontAsset;
                        }
                    }
                    catch (Exception ex)
                    {
                        _log?.Invoke($"[Font] TMP_FontAsset.CreateFontAsset error: {(ex.InnerException ?? ex).Message}");
                    }
                }
            }

            _log?.Invoke("[Font] Warning: Could not initialize dynamic Vietnamese TMP_FontAsset on this Unity build.");
            return null;
        }

        private void FinalizeTmpFontAsset(UnityEngine.Object created, string sourceLabel)
        {
            UnityEngine.Object.DontDestroyOnLoad(created);
            created.hideFlags = HideFlags.HideAndDontSave;
            _dynamicTmpFontAsset = created;
            _log?.Invoke($"[Font] Created dynamic Vietnamese TMP_FontAsset fallback via {sourceLabel}.");
        }

        private static string ResolveWindowsFontPath(string fontName)
        {
            try
            {
                var winFonts = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "Fonts");
                if (!Directory.Exists(winFonts)) return null;

                var lower = (fontName ?? string.Empty).ToLowerInvariant();
                var candidates = new List<string>();
                if (lower.Contains("segoe")) candidates.Add("segoeui.ttf");
                else if (lower.Contains("arial")) candidates.Add("arial.ttf");
                else if (lower.Contains("tahoma")) candidates.Add("tahoma.ttf");
                else if (lower.Contains("noto")) candidates.Add("NotoSans-Regular.ttf");

                candidates.Add("segoeui.ttf");
                candidates.Add("arial.ttf");
                candidates.Add("tahoma.ttf");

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

        private static bool NeedsVietnameseFallback(Font font, string text)
        {
            if (font == null) return true;
            if (!RichTextProcessor.ContainsVietnameseDiacritics(text)) return false;

            // Check both Latin-1 Supplement (àáâãèéêìíòóôõùúý) and Latin Extended Vietnamese chars
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if (c >= 0x00C0 && !font.HasCharacter(c))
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
