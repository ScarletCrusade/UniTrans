using System;
using System.Collections.Generic;
using System.Reflection;
using HarmonyLib;
using UnityEngine;
using UniTrans.Core.Translation;
using UniTrans.Mono.Fonts;

namespace UniTrans.Mono.Hooks
{
    public sealed class TrackedTextComponent
    {
        public int InstanceId;
        public WeakReference ComponentRef;
        public string ComponentKind; // "uGUI", "TMP", "TextMesh", "UIElements"
        public PropertyInfo TextProperty;
        public string OriginalText;
        public string TranslatedText;
        public string LastAppliedText;
        public int AppliedEpoch;
    }

    /// <summary>
    /// Universal Harmony text interceptor covering uGUI Text, TextMeshPro (TMP_Text),
    /// TextMesh, IMGUI GUIContent, Utage UguiNovelText, and UI Toolkit TextElement.
    /// Includes scene sweeping for static prefab UI and proportional TMP maxVisibleCharacters scaling.
    /// </summary>
    public sealed class MonoTextHooks
    {
        public static MonoTextHooks Instance { get; private set; }

        private readonly RuntimeConfig _config;
        private readonly TranslationCache _cache;
        private readonly VietnameseFontPatcher _fontPatcher;
        private readonly TypewriterDebouncer _debouncer = new TypewriterDebouncer(160);
        private readonly Action<string> _log;
        private readonly Action<string, string, string, string> _onTextCaptured;

        private readonly Dictionary<int, TrackedTextComponent> _tracked = new Dictionary<int, TrackedTextComponent>();
        private readonly Dictionary<string, string> _translatedToOriginal = new Dictionary<string, string>(StringComparer.Ordinal);
        private int _languageEpoch;
        private bool _isApplyingInternally;
        private Type _uguiTextType;
        private Type _tmpTextType;
        private Type _uiElementTextType;
        private PropertyInfo _utageGenNovelTextProp;

        public int HookedComponentCount => _tracked.Count;
        public int TranslatedAppliedCount { get; private set; }

        public MonoTextHooks(
            RuntimeConfig config,
            TranslationCache cache,
            VietnameseFontPatcher fontPatcher,
            Action<string, string, string, string> onTextCaptured,
            Action<string> log)
        {
            _config = config;
            _cache = cache;
            _fontPatcher = fontPatcher;
            _onTextCaptured = onTextCaptured;
            _log = log;
            Instance = this;
        }

        public void Install(Harmony harmony)
        {
            int patchedCount = 0;

            // 1. UnityEngine.UI.Text (also covers Utage UguiNovelText & custom Text subclasses!)
            _uguiTextType = VietnameseFontPatcher.FindTypeAcrossAssemblies("UnityEngine.UI.Text");
            if (_uguiTextType != null)
            {
                var setText = _uguiTextType.GetProperty("text", BindingFlags.Public | BindingFlags.Instance)?.GetSetMethod();
                if (setText != null)
                {
                    harmony.Patch(setText, prefix: new HarmonyMethod(typeof(MonoTextHooks), nameof(Prefix_SetText)));
                    patchedCount++;
                    _log?.Invoke("[Hooks] Patched UnityEngine.UI.Text.set_text");
                }
            }

            // 2. TMPro.TMP_Text (covers TextMeshProUGUI and TextMeshPro)
            _tmpTextType = VietnameseFontPatcher.FindTypeAcrossAssemblies("TMPro.TMP_Text");
            if (_tmpTextType != null)
            {
                var setText = _tmpTextType.GetProperty("text", BindingFlags.Public | BindingFlags.Instance)?.GetSetMethod();
                if (setText != null)
                {
                    harmony.Patch(setText, prefix: new HarmonyMethod(typeof(MonoTextHooks), nameof(Prefix_SetText)));
                    patchedCount++;
                    _log?.Invoke("[Hooks] Patched TMPro.TMP_Text.set_text");
                }

                // Patch SetText(string, bool) / SetText(string) overloads
                foreach (var m in _tmpTextType.GetMethods(BindingFlags.Public | BindingFlags.Instance))
                {
                    if (m.Name == "SetText")
                    {
                        var ps = m.GetParameters();
                        if (ps.Length >= 1 && ps[0].ParameterType == typeof(string))
                        {
                            try
                            {
                                harmony.Patch(m, prefix: new HarmonyMethod(typeof(MonoTextHooks), nameof(Prefix_TmpSetTextOverload)));
                                patchedCount++;
                            }
                            catch { }
                        }
                    }
                }

                // Scale maxVisibleCharacters when translated Vietnamese/English text is longer than Japanese!
                var setMaxVis = _tmpTextType.GetProperty("maxVisibleCharacters", BindingFlags.Public | BindingFlags.Instance)?.GetSetMethod();
                if (setMaxVis != null)
                {
                    try
                    {
                        harmony.Patch(setMaxVis, prefix: new HarmonyMethod(typeof(MonoTextHooks), nameof(Prefix_TmpMaxVisibleChars)));
                        _log?.Invoke("[Hooks] Patched TMPro.TMP_Text.maxVisibleCharacters scaler");
                    }
                    catch { }
                }
            }

            // 3. Legacy 3D UnityEngine.TextMesh
            var textMeshSet = typeof(TextMesh).GetProperty("text", BindingFlags.Public | BindingFlags.Instance)?.GetSetMethod();
            if (textMeshSet != null)
            {
                try
                {
                    harmony.Patch(textMeshSet, prefix: new HarmonyMethod(typeof(MonoTextHooks), nameof(Prefix_SetText)));
                    patchedCount++;
                    _log?.Invoke("[Hooks] Patched UnityEngine.TextMesh.set_text");
                }
                catch { }
            }

            // 4. Utage VN Engine LengthOfView scaler (prevents dialogue cutoff on longer translations!)
            var utageNovelType = VietnameseFontPatcher.FindTypeAcrossAssemblies("Utage.UguiNovelText");
            if (utageNovelType != null)
            {
                var setLen = utageNovelType.GetProperty("LengthOfView", BindingFlags.Public | BindingFlags.Instance)?.GetSetMethod();
                if (setLen != null)
                {
                    try
                    {
                        harmony.Patch(setLen, prefix: new HarmonyMethod(typeof(MonoTextHooks), nameof(Prefix_UtageLengthOfView)));
                        _log?.Invoke("[Hooks] Patched Utage.UguiNovelText.LengthOfView scaler");
                    }
                    catch { }
                }
            }
            var utageGenType = VietnameseFontPatcher.FindTypeAcrossAssemblies("Utage.UguiNovelTextGenerator");
            if (utageGenType != null)
            {
                _utageGenNovelTextProp = utageGenType.GetProperty("NovelText", BindingFlags.Public | BindingFlags.Instance)
                                         ?? utageGenType.GetProperty("novelText", BindingFlags.Public | BindingFlags.Instance);
                var setLen = utageGenType.GetProperty("LengthOfView", BindingFlags.Public | BindingFlags.Instance)?.GetSetMethod();
                if (setLen != null)
                {
                    try
                    {
                        harmony.Patch(setLen, prefix: new HarmonyMethod(typeof(MonoTextHooks), nameof(Prefix_UtageGeneratorLengthOfView)));
                        _log?.Invoke("[Hooks] Patched Utage.UguiNovelTextGenerator.LengthOfView scaler");
                    }
                    catch { }
                }
            }

            // 5. Unity UI Toolkit (Unity 2021+ TextElement)
            _uiElementTextType = VietnameseFontPatcher.FindTypeAcrossAssemblies("UnityEngine.UIElements.TextElement");
            if (_uiElementTextType != null)
            {
                var setText = _uiElementTextType.GetProperty("text", BindingFlags.Public | BindingFlags.Instance)?.GetSetMethod();
                if (setText != null)
                {
                    try
                    {
                        harmony.Patch(setText, prefix: new HarmonyMethod(typeof(MonoTextHooks), nameof(Prefix_UiElementSetText)));
                        patchedCount++;
                        _log?.Invoke("[Hooks] Patched UIElements.TextElement.set_text");
                    }
                    catch { }
                }
            }

            _log?.Invoke($"[Hooks] Text interception ready ({patchedCount} methods patched).");
        }

        private static void Prefix_SetText(object __instance, ref string value)
        {
            var self = Instance;
            if (self == null || self._isApplyingInternally || __instance == null || string.IsNullOrEmpty(value))
                return;

            if (__instance is Component comp)
            {
                value = self.HandleIncomingText(comp, value);
            }
        }

        private static void Prefix_TmpSetTextOverload(object __instance, ref string sourceText)
        {
            var self = Instance;
            if (self == null || self._isApplyingInternally || __instance == null || string.IsNullOrEmpty(sourceText))
                return;

            if (__instance is Component comp)
            {
                sourceText = self.HandleIncomingText(comp, sourceText);
            }
        }

        private static void Prefix_TmpMaxVisibleChars(object __instance, ref int value)
        {
            ScaleVisibleCharLimit(__instance, ref value);
        }

        private static void Prefix_UtageLengthOfView(object __instance, ref int value)
        {
            ScaleVisibleCharLimit(__instance, ref value);
        }

        private static void Prefix_UtageGeneratorLengthOfView(object __instance, ref int value)
        {
            var self = Instance;
            if (self == null || self._utageGenNovelTextProp == null || __instance == null || value <= 0 || value >= 9999)
                return;
            try
            {
                var novelText = self._utageGenNovelTextProp.GetValue(__instance, null);
                if (novelText != null) ScaleVisibleCharLimit(novelText, ref value);
            }
            catch { }
        }

        private static void ScaleVisibleCharLimit(object targetObj, ref int value)
        {
            var self = Instance;
            if (self == null || self._isApplyingInternally || !self._config.TranslationEnabled || targetObj == null)
                return;

            if (value <= 0 || value >= 9999) return;
            if (!(targetObj is Component comp)) return;

            if (self._tracked.TryGetValue(comp.GetInstanceID(), out var entry) &&
                !string.IsNullOrEmpty(entry.OriginalText) &&
                !string.IsNullOrEmpty(entry.TranslatedText))
            {
                int origLen = Math.Max(1, RichTextProcessor.StripAllTags(entry.OriginalText).Length);
                int transLen = Math.Max(1, RichTextProcessor.StripAllTags(entry.TranslatedText).Length);
                if (transLen > origLen)
                {
                    if (value >= origLen)
                        value = transLen + 32;
                    else
                        value = (int)Math.Ceiling(value * ((double)transLen / origLen));
                }
            }
        }

        private static void Prefix_UiElementSetText(object __instance, ref string value)
        {
            var self = Instance;
            if (self == null || self._isApplyingInternally || string.IsNullOrEmpty(value))
                return;

            if (!self._config.TranslationEnabled) return;
            if (!RichTextProcessor.ShouldTranslate(value, self._config.SourceLang, self._config.TranslateNonJapanese, self._config.TargetLang))
                return;

            if (self._cache.TryGet(value, out var translated))
            {
                value = translated;
                return;
            }

            self._cache.QueueForTranslation(value, "UIElements", GetActiveSceneName());
        }

        private string HandleIncomingText(Component comp, string incoming)
        {
            if (comp == null || string.IsNullOrEmpty(incoming)) return incoming;
            int id = comp.GetInstanceID();

            // Skip re-processing only if this exact translated value belongs to the CURRENT language epoch
            if (_tracked.TryGetValue(id, out var existing))
            {
                existing.ComponentRef = new WeakReference(comp);
                if (existing.LastAppliedText == incoming)
                {
                    if (existing.AppliedEpoch == _languageEpoch)
                        return incoming;
                    incoming = existing.OriginalText;
                }
            }
            else if (_translatedToOriginal.TryGetValue(incoming, out var recoveredOrig))
            {
                incoming = recoveredOrig;
            }

            if (!RichTextProcessor.ShouldTranslate(incoming, _config.SourceLang, _config.TranslateNonJapanese, _config.TargetLang))
            {
                if (_config.TranslationEnabled &&
                    _tracked.ContainsKey(id) &&
                    RichTextProcessor.ContainsIncompatibleWhitespace(incoming, _config.TargetLang))
                {
                    return RichTextProcessor.NormalizeWhitespaceOnly(incoming, _config.TargetLang);
                }
                return incoming;
            }

            var kind = DetectComponentKind(comp);
            var textProp = comp.GetType().GetProperty("text", BindingFlags.Public | BindingFlags.Instance);

            var entry = RegisterOrUpdateTracked(id, comp, kind, textProp, incoming);

            if (!_config.TranslationEnabled)
                return incoming;

            // Instant cache hit -> replace synchronously BEFORE Unity lays out the frame!
            if (_cache.TryGet(incoming, out var translated))
            {
                string display = RichTextProcessor.NormalizeDisplayText(translated, _config.TargetLang);
                entry.TranslatedText = display;
                entry.LastAppliedText = display;
                entry.AppliedEpoch = _languageEpoch;
                RecordReverseMapping(entry.OriginalText, translated, display);
                ApplyFontAndLayout(comp, kind, display);
                TranslatedAppliedCount++;
                _onTextCaptured?.Invoke(incoming, translated, kind, GetActiveSceneName());
                return display;
            }

            // Typewriter debounce protection: hold half-typed dialogue until stabilized
            long nowMs = Environment.TickCount & int.MaxValue;
            bool immediate = _debouncer.Observe(id, incoming, nowMs, stabilized =>
            {
                if (_cache.TryGet(stabilized, out var cachedTrans))
                {
                    ApplyTranslationToEntry(entry, cachedTrans);
                }
                else
                {
                    _cache.QueueForTranslation(stabilized, kind, GetActiveSceneName());
                    _onTextCaptured?.Invoke(stabilized, string.Empty, kind, GetActiveSceneName());
                }
            });

            if (immediate)
            {
                _cache.QueueForTranslation(incoming, kind, GetActiveSceneName());
                _onTextCaptured?.Invoke(incoming, string.Empty, kind, GetActiveSceneName());
            }

            return incoming;
        }

        public void Tick()
        {
            _debouncer.Tick(Environment.TickCount & int.MaxValue);
        }

        /// <summary>
        /// Sweeps active uGUI Text, TMP_Text, and TextMesh components that were deserialized from
        /// scenes/prefabs without invoking C# set_text setters (menus, buttons, settings screens).
        /// </summary>
        public void SweepActiveSceneTexts()
        {
            if (_config.TranslationEnabled)
                _fontPatcher.EnsureGlobalFallbacks(_config);
            SweepByType(_uguiTextType, "uGUI");
            SweepByType(_tmpTextType, "TMP");
            SweepByType(typeof(TextMesh), "TextMesh");
            PruneDeadTracked();
        }

        private void SweepByType(Type componentType, string kind)
        {
            if (componentType == null) return;
            UnityEngine.Object[] found;
            try
            {
                found = UnityEngine.Object.FindObjectsOfType(componentType);
            }
            catch
            {
                return;
            }

            var textProp = componentType.GetProperty("text", BindingFlags.Public | BindingFlags.Instance);
            if (textProp == null || !textProp.CanRead || !textProp.CanWrite) return;

            for (int i = 0; i < found.Length; i++)
            {
                if (!(found[i] is Component comp) || comp == null) continue;
                int id = comp.GetInstanceID();

                string current;
                try { current = textProp.GetValue(comp, null) as string; }
                catch { continue; }

                if (string.IsNullOrEmpty(current)) continue;

                if (_tracked.TryGetValue(id, out var existing))
                {
                    existing.ComponentRef = new WeakReference(comp);

                    if (existing.AppliedEpoch != _languageEpoch &&
                        !string.IsNullOrEmpty(existing.LastAppliedText) &&
                        existing.LastAppliedText == current)
                    {
                        if (_config.TranslationEnabled)
                        {
                            if (_cache.TryGet(existing.OriginalText, out var newTrans))
                            {
                                ApplyTranslationToEntry(existing, newTrans);
                            }
                            else
                            {
                                existing.TranslatedText = null;
                                SetComponentTextSafe(existing, existing.OriginalText, patchFont: false);
                                existing.LastAppliedText = null;
                                existing.AppliedEpoch = _languageEpoch;
                                if (RichTextProcessor.ShouldTranslate(existing.OriginalText, _config.SourceLang, _config.TranslateNonJapanese, _config.TargetLang))
                                {
                                    _cache.QueueForTranslation(existing.OriginalText, existing.ComponentKind, GetActiveSceneName());
                                    _onTextCaptured?.Invoke(existing.OriginalText, string.Empty, existing.ComponentKind, GetActiveSceneName());
                                }
                            }
                        }
                        else
                        {
                            SetComponentTextSafe(existing, existing.OriginalText, patchFont: false);
                            existing.LastAppliedText = null;
                            existing.AppliedEpoch = _languageEpoch;
                        }
                        continue;
                    }

                    if (existing.LastAppliedText == current)
                    {
                        if (_config.TranslationEnabled && _cache.TryGet(existing.OriginalText, out var cachedNow))
                        {
                            var normalizedNow = RichTextProcessor.NormalizeDisplayText(cachedNow, _config.TargetLang);
                            if (existing.TranslatedText != normalizedNow)
                                ApplyTranslationToEntry(existing, cachedNow);
                        }
                        continue;
                    }
                }
                else if (_translatedToOriginal.TryGetValue(current, out var recoveredOrig))
                {
                    current = recoveredOrig;
                }

                if (!RichTextProcessor.ShouldTranslate(current, _config.SourceLang, _config.TranslateNonJapanese, _config.TargetLang))
                    continue;

                var entry = RegisterOrUpdateTracked(id, comp, kind, textProp, current);
                if (_config.TranslationEnabled && _cache.TryGet(current, out var translated))
                {
                    ApplyTranslationToEntry(entry, translated);
                }
                else if (_config.TranslationEnabled)
                {
                    _cache.QueueForTranslation(current, kind, GetActiveSceneName());
                    _onTextCaptured?.Invoke(current, string.Empty, kind, GetActiveSceneName());
                }
            }
        }

        /// <summary>
        /// Called when Desktop App finishes translating a batch or when the user edits a translation manually.
        /// Immediately updates every matching live UI element on screen!
        /// </summary>
        public void ApplyTranslationForKey(string originalKey, string translatedText)
        {
            if (string.IsNullOrEmpty(originalKey) || string.IsNullOrEmpty(translatedText))
                return;

            foreach (var kv in _tracked)
            {
                var entry = kv.Value;
                if (entry.OriginalText == originalKey)
                {
                    entry.TranslatedText = translatedText;
                    if (_config.TranslationEnabled)
                        ApplyTranslationToEntry(entry, translatedText);
                }
            }
        }

        /// <summary>
        /// Toggles all live UI text instantly between Original Japanese and Translated text (Alt+T).
        /// </summary>
        public void RefreshAllTrackedDisplay(bool clearUncached = false)
        {
            if (clearUncached)
            {
                _languageEpoch++;
                _debouncer.Clear();
            }

            var snapshot = new List<TrackedTextComponent>(_tracked.Values);
            List<int> deadIds = null;

            for (int i = 0; i < snapshot.Count; i++)
            {
                var entry = snapshot[i];
                if (!(entry.ComponentRef?.Target is Component comp) || comp == null)
                {
                    if (deadIds == null) deadIds = new List<int>();
                    deadIds.Add(entry.InstanceId);
                    continue;
                }

                if (_config.TranslationEnabled)
                {
                    if (_cache.TryGet(entry.OriginalText, out var cached))
                    {
                        ApplyTranslationToEntry(entry, cached);
                    }
                    else if (clearUncached)
                    {
                        entry.TranslatedText = null;
                        SetComponentTextSafe(entry, entry.OriginalText, patchFont: false);
                        entry.LastAppliedText = null;
                        entry.AppliedEpoch = _languageEpoch;
                        if (RichTextProcessor.ShouldTranslate(entry.OriginalText, _config.SourceLang, _config.TranslateNonJapanese, _config.TargetLang))
                            _cache.QueueForTranslation(entry.OriginalText, entry.ComponentKind, GetActiveSceneName());
                    }
                    else if (!string.IsNullOrEmpty(entry.TranslatedText))
                    {
                        ApplyTranslationToEntry(entry, entry.TranslatedText);
                    }
                }
                else
                {
                    SetComponentTextSafe(entry, entry.OriginalText, patchFont: false);
                    entry.LastAppliedText = null;
                }
            }

            if (deadIds != null)
            {
                for (int i = 0; i < deadIds.Count; i++)
                    _tracked.Remove(deadIds[i]);
            }
        }

        private void ApplyTranslationToEntry(TrackedTextComponent entry, string translated)
        {
            string display = RichTextProcessor.NormalizeDisplayText(translated, _config.TargetLang);
            entry.TranslatedText = display;
            entry.AppliedEpoch = _languageEpoch;
            RecordReverseMapping(entry.OriginalText, translated, display);
            SetComponentTextSafe(entry, display, patchFont: true);
            TranslatedAppliedCount++;
        }

        private void RecordReverseMapping(string original, string rawTranslated, string display)
        {
            if (string.IsNullOrEmpty(original)) return;
            if (_translatedToOriginal.Count >= 8000)
                _translatedToOriginal.Clear();
            if (!string.IsNullOrEmpty(display) && display != original)
                _translatedToOriginal[display] = original;
            if (!string.IsNullOrEmpty(rawTranslated) && rawTranslated != original && rawTranslated != display)
                _translatedToOriginal[rawTranslated] = original;
        }

        private void SetComponentTextSafe(TrackedTextComponent entry, string textValue, bool patchFont)
        {
            if (!(entry.ComponentRef?.Target is Component comp) || comp == null)
                return;
            if (entry.TextProperty == null || !entry.TextProperty.CanWrite)
                return;

            try
            {
                _isApplyingInternally = true;
                if (patchFont)
                    ApplyFontAndLayout(comp, entry.ComponentKind, textValue);
                entry.LastAppliedText = textValue;
                entry.TextProperty.SetValue(comp, textValue, null);
                if (patchFont)
                    ExpandVisibleCharLimitIfClipped(comp, entry.ComponentKind, textValue);
            }
            catch
            {
                // Component might be destroyed mid-frame
            }
            finally
            {
                _isApplyingInternally = false;
            }
        }

        private static void ExpandVisibleCharLimitIfClipped(Component comp, string kind, string translated)
        {
            if (comp == null || string.IsNullOrEmpty(translated)) return;
            int transLen = RichTextProcessor.StripAllTags(translated).Length;
            if (transLen <= 0) return;
            try
            {
                var propName = kind == "TMP" ? "maxVisibleCharacters" : (kind == "uGUI" ? "LengthOfView" : null);
                if (propName == null) return;
                var p = comp.GetType().GetProperty(propName, BindingFlags.Public | BindingFlags.Instance);
                if (p != null && p.CanRead && p.CanWrite)
                {
                    int cur = Convert.ToInt32(p.GetValue(comp, null));
                    if (cur > 0 && cur < transLen)
                        p.SetValue(comp, transLen + 32, null);
                }
            }
            catch { }
        }

        private void ApplyFontAndLayout(Component comp, string kind, string translatedText)
        {
            if (kind == "uGUI")
                _fontPatcher.PatchUguiTextComponent(comp, translatedText, _config);
            else if (kind == "TMP")
                _fontPatcher.PatchTmpComponent(comp, translatedText, _config);
        }

        private TrackedTextComponent RegisterOrUpdateTracked(int id, Component comp, string kind, PropertyInfo textProp, string original)
        {
            if (!_tracked.TryGetValue(id, out var entry))
            {
                entry = new TrackedTextComponent
                {
                    InstanceId = id,
                    ComponentRef = new WeakReference(comp),
                    ComponentKind = kind,
                    TextProperty = textProp,
                    OriginalText = original,
                    AppliedEpoch = _languageEpoch
                };
                _tracked[id] = entry;
            }
            else
            {
                entry.ComponentRef = new WeakReference(comp);
                entry.OriginalText = original;
                entry.TranslatedText = null;
                entry.LastAppliedText = null;
                entry.AppliedEpoch = _languageEpoch;
            }
            return entry;
        }

        private void PruneDeadTracked()
        {
            if (_tracked.Count < 400) return;
            var dead = new List<int>();
            foreach (var kv in _tracked)
            {
                if (!(kv.Value.ComponentRef?.Target is Component c) || c == null)
                    dead.Add(kv.Key);
            }
            for (int i = 0; i < dead.Count; i++)
                _tracked.Remove(dead[i]);
        }

        private string DetectComponentKind(Component comp)
        {
            var t = comp.GetType();
            if (_tmpTextType != null && _tmpTextType.IsAssignableFrom(t)) return "TMP";
            if (_uguiTextType != null && _uguiTextType.IsAssignableFrom(t)) return "uGUI";
            if (comp is TextMesh) return "TextMesh";
            return t.Name;
        }

        private static string GetActiveSceneName()
        {
            try { return UnityEngine.SceneManagement.SceneManager.GetActiveScene().name ?? ""; }
            catch { return ""; }
        }
    }
}
