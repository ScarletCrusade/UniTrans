using System;
using System.Collections.Generic;
using System.Reflection;
using HarmonyLib;
using UniTrans.Core.Translation;
using UniTrans.IL2CPP.Fonts;

namespace UniTrans.IL2CPP.Hooks
{
    public sealed class TrackedIl2CppText
    {
        public int InstanceId;
        // Strong reference to Il2CppInterop proxy so .NET GC never collects wrappers of live
        // (active or temporarily inactive) native Unity UI components before a language switch.
        // Dead/destroyed native Unity objects are pruned cleanly via IsUnityObjectAlive().
        public object Component;
        public string Kind;
        public PropertyInfo TextProp;
        public string OriginalText;
        public string TranslatedText;
        public string LastAppliedText;
        public int AppliedEpoch;
    }

    public sealed class Il2CppTextHooks
    {
        public static Il2CppTextHooks Instance { get; private set; }

        private readonly Il2CppRuntimeConfig _config;
        private readonly TranslationCache _cache;
        private readonly Il2CppFontPatcher _fontPatcher;
        private readonly TypewriterDebouncer _debouncer = new TypewriterDebouncer(160);
        private readonly Action<string, string, string, string> _onTextCaptured;
        private readonly Action<string> _log;

        private readonly Dictionary<int, TrackedIl2CppText> _tracked = new Dictionary<int, TrackedIl2CppText>();
        private readonly Dictionary<string, string> _translatedToOriginal = new Dictionary<string, string>(StringComparer.Ordinal);
        private int _languageEpoch;
        private bool _isApplyingInternally;

        private Type _uguiTextType;
        private Type _tmpTextType;
        private Type _textMeshType;
        private PropertyInfo _utageGenNovelTextProp;

        public int HookedComponentCount => _tracked.Count;
        public int TranslatedAppliedCount { get; private set; }

        public Il2CppTextHooks(
            Il2CppRuntimeConfig config,
            TranslationCache cache,
            Il2CppFontPatcher fontPatcher,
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
            int patched = 0;

            _uguiTextType = Il2CppTypeLookup.Find("UnityEngine.UI.Text");
            if (_uguiTextType != null)
            {
                var setText = _uguiTextType.GetProperty("text", BindingFlags.Public | BindingFlags.Instance)?.GetSetMethod();
                if (setText != null)
                {
                    harmony.Patch(setText, prefix: new HarmonyMethod(typeof(Il2CppTextHooks), nameof(Prefix_SetText)));
                    patched++;
                    _log?.Invoke("[IL2CPP Hooks] Patched UnityEngine.UI.Text.set_text");
                }
            }

            _tmpTextType = Il2CppTypeLookup.Find("TMPro.TMP_Text");
            if (_tmpTextType != null)
            {
                var setText = _tmpTextType.GetProperty("text", BindingFlags.Public | BindingFlags.Instance)?.GetSetMethod();
                if (setText != null)
                {
                    harmony.Patch(setText, prefix: new HarmonyMethod(typeof(Il2CppTextHooks), nameof(Prefix_SetText)));
                    patched++;
                    _log?.Invoke("[IL2CPP Hooks] Patched TMPro.TMP_Text.set_text");
                }

                // Also patch SetText(string, ...) overloads
                foreach (var m in _tmpTextType.GetMethods(BindingFlags.Public | BindingFlags.Instance))
                {
                    if (m.Name == "SetText")
                    {
                        var ps = m.GetParameters();
                        if (ps.Length >= 1 && ps[0].ParameterType == typeof(string))
                        {
                            try
                            {
                                harmony.Patch(m, prefix: new HarmonyMethod(typeof(Il2CppTextHooks), nameof(Prefix_TmpSetTextOverload)));
                                patched++;
                            }
                            catch { }
                        }
                    }
                }

                var setMaxVis = _tmpTextType.GetProperty("maxVisibleCharacters", BindingFlags.Public | BindingFlags.Instance)?.GetSetMethod();
                if (setMaxVis != null)
                {
                    try
                    {
                        harmony.Patch(setMaxVis, prefix: new HarmonyMethod(typeof(Il2CppTextHooks), nameof(Prefix_TmpMaxVisibleChars)));
                        _log?.Invoke("[IL2CPP Hooks] Patched TMPro.TMP_Text.maxVisibleCharacters scaler");
                    }
                    catch { }
                }
            }

            // Utage VN Engine: scale LengthOfView so longer Vietnamese/English translations NEVER get truncated mid-sentence!
            var utageNovelType = Il2CppTypeLookup.Find("Utage.UguiNovelText");
            if (utageNovelType != null)
            {
                var setLen = utageNovelType.GetProperty("LengthOfView", BindingFlags.Public | BindingFlags.Instance)?.GetSetMethod();
                if (setLen != null)
                {
                    try
                    {
                        harmony.Patch(setLen, prefix: new HarmonyMethod(typeof(Il2CppTextHooks), nameof(Prefix_UtageLengthOfView)));
                        _log?.Invoke("[IL2CPP Hooks] Patched Utage.UguiNovelText.LengthOfView scaler");
                    }
                    catch { }
                }
            }

            var utageGenType = Il2CppTypeLookup.Find("Utage.UguiNovelTextGenerator");
            if (utageGenType != null)
            {
                _utageGenNovelTextProp = utageGenType.GetProperty("NovelText", BindingFlags.Public | BindingFlags.Instance)
                                         ?? utageGenType.GetProperty("novelText", BindingFlags.Public | BindingFlags.Instance);
                var setLen = utageGenType.GetProperty("LengthOfView", BindingFlags.Public | BindingFlags.Instance)?.GetSetMethod();
                if (setLen != null)
                {
                    try
                    {
                        harmony.Patch(setLen, prefix: new HarmonyMethod(typeof(Il2CppTextHooks), nameof(Prefix_UtageGeneratorLengthOfView)));
                        _log?.Invoke("[IL2CPP Hooks] Patched Utage.UguiNovelTextGenerator.LengthOfView scaler");
                    }
                    catch { }
                }
            }

            _textMeshType = Il2CppTypeLookup.Find("UnityEngine.TextMesh");
            if (_textMeshType != null)
            {
                var setText = _textMeshType.GetProperty("text", BindingFlags.Public | BindingFlags.Instance)?.GetSetMethod();
                if (setText != null)
                {
                    try
                    {
                        harmony.Patch(setText, prefix: new HarmonyMethod(typeof(Il2CppTextHooks), nameof(Prefix_SetText)));
                        patched++;
                    }
                    catch { }
                }
            }

            _log?.Invoke($"[IL2CPP Hooks] Ready ({patched} text setters hooked).");
        }

        private static void Prefix_SetText(object __instance, ref string value)
        {
            var self = Instance;
            if (self == null || self._isApplyingInternally || __instance == null || string.IsNullOrEmpty(value))
                return;

            if (Il2CppUnityHelper.IsUnityObjectAlive(__instance))
            {
                value = self.HandleIncomingText(__instance, value);
            }
        }

        private static void Prefix_TmpSetTextOverload(object __instance, ref string sourceText)
        {
            var self = Instance;
            if (self == null || self._isApplyingInternally || __instance == null || string.IsNullOrEmpty(sourceText))
                return;

            if (Il2CppUnityHelper.IsUnityObjectAlive(__instance))
            {
                sourceText = self.HandleIncomingText(__instance, sourceText);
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
                if (novelText != null)
                    ScaleVisibleCharLimit(novelText, ref value);
            }
            catch { }
        }

        private static void ScaleVisibleCharLimit(object textComp, ref int value)
        {
            var self = Instance;
            if (self == null || self._isApplyingInternally || !self._config.TranslationEnabled || value <= 0 || value >= 9999)
                return;
            if (!Il2CppUnityHelper.IsUnityObjectAlive(textComp)) return;

            int id = Il2CppUnityHelper.GetInstanceId(textComp);
            if (self._tracked.TryGetValue(id, out var entry) &&
                !string.IsNullOrEmpty(entry.OriginalText) &&
                !string.IsNullOrEmpty(entry.TranslatedText))
            {
                int origLen = Math.Max(1, RichTextProcessor.StripAllTags(entry.OriginalText).Length);
                int transLen = Math.Max(1, RichTextProcessor.StripAllTags(entry.TranslatedText).Length);
                if (transLen > origLen)
                {
                    value = value >= origLen
                        ? transLen + 32
                        : (int)Math.Ceiling(value * ((double)transLen / origLen));
                }
            }
        }

        private string HandleIncomingText(object comp, string incoming)
        {
            int id = Il2CppUnityHelper.GetInstanceId(comp);
            if (_tracked.TryGetValue(id, out var existing))
            {
                existing.Component = comp;
                if (existing.LastAppliedText == incoming)
                {
                    if (existing.AppliedEpoch == _languageEpoch)
                        return incoming;
                    // Game re-assigned stale text from a previous language epoch -> recover original source!
                    incoming = existing.OriginalText;
                }
            }
            else if (_translatedToOriginal.TryGetValue(incoming, out var recoveredOrig))
            {
                // Newly cloned/instantiated prefab carrying text already translated in a prior language
                incoming = recoveredOrig;
            }

            if (!RichTextProcessor.ShouldTranslate(incoming, _config.SourceLang, _config.TranslateNonJapanese, _config.TargetLang))
            {
                // If a reused UI component (e.g. tooltip reset to "\u3000\u3000") carries CJK full-width spaces,
                // normalize whitespace so forced non-CJK fonts never display □□!
                if (_config.TranslationEnabled &&
                    _tracked.ContainsKey(id) &&
                    RichTextProcessor.ContainsIncompatibleWhitespace(incoming, _config.TargetLang))
                {
                    return RichTextProcessor.NormalizeWhitespaceOnly(incoming, _config.TargetLang);
                }
                return incoming;
            }

            var kind = DetectKind(comp);
            var textProp = comp.GetType().GetProperty("text", BindingFlags.Public | BindingFlags.Instance);
            var entry = RegisterOrUpdate(id, comp, kind, textProp, incoming);

            if (!_config.TranslationEnabled)
                return incoming;

            if (_cache.TryGet(incoming, out var translated))
            {
                string display = RichTextProcessor.NormalizeDisplayText(translated, _config.TargetLang);
                entry.TranslatedText = display;
                entry.LastAppliedText = display;
                entry.AppliedEpoch = _languageEpoch;
                RecordReverseMapping(entry.OriginalText, translated, display);
                ApplyFont(comp, kind, display);
                ExpandVisibleCharLimitIfClipped(comp, kind, display);
                TranslatedAppliedCount++;
                _onTextCaptured?.Invoke(incoming, translated, kind, GetActiveSceneName());
                return display;
            }

            long nowMs = Environment.TickCount64;
            bool immediate = _debouncer.Observe(id, incoming, nowMs, stabilized =>
            {
                if (_cache.TryGet(stabilized, out var cached))
                    ApplyTranslationToEntry(entry, cached);
                else
                {
                    _cache.QueueForTranslation(stabilized, kind, GetActiveSceneName());
                    _onTextCaptured?.Invoke(stabilized, "", kind, GetActiveSceneName());
                }
            });

            if (immediate)
            {
                _cache.QueueForTranslation(incoming, kind, GetActiveSceneName());
                _onTextCaptured?.Invoke(incoming, "", kind, GetActiveSceneName());
            }

            return incoming;
        }

        public void Tick()
        {
            _debouncer.Tick(Environment.TickCount64);
        }

        public void SweepActiveSceneTexts()
        {
            if (_config.TranslationEnabled)
                _fontPatcher.EnsureGlobalFallbacks(_config);
            SweepIl2CppType(_uguiTextType, "uGUI");
            SweepIl2CppType(_tmpTextType, "TMP");
            SweepIl2CppType(_textMeshType, "TextMesh");
            PruneDeadTracked();
        }

        private void SweepIl2CppType(Type clrType, string kind)
        {
            if (clrType == null) return;
            var found = Il2CppUnityHelper.FindObjectsOfType(clrType, useResources: false);
            if (found.Length == 0) return;

            var textProp = clrType.GetProperty("text", BindingFlags.Public | BindingFlags.Instance);
            if (textProp == null || !textProp.CanRead || !textProp.CanWrite) return;

            for (int i = 0; i < found.Length; i++)
            {
                var typedObj = Il2CppUnityHelper.TryCastProxy(found[i], clrType);
                if (typedObj == null) continue;

                string cur;
                try { cur = textProp.GetValue(typedObj, null) as string; }
                catch { continue; }
                if (string.IsNullOrEmpty(cur)) continue;

                int id = Il2CppUnityHelper.GetInstanceId(typedObj);
                if (_tracked.TryGetValue(id, out var existing))
                {
                    existing.Component = typedObj;

                    // Re-activated component still showing text from a previous language epoch -> refresh from OriginalText!
                    if (existing.AppliedEpoch != _languageEpoch &&
                        !string.IsNullOrEmpty(existing.LastAppliedText) &&
                        existing.LastAppliedText == cur)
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
                                SetTextSafe(existing, existing.OriginalText, patchFont: false);
                                existing.LastAppliedText = null;
                                existing.AppliedEpoch = _languageEpoch;
                                if (RichTextProcessor.ShouldTranslate(existing.OriginalText, _config.SourceLang, _config.TranslateNonJapanese, _config.TargetLang))
                                {
                                    _cache.QueueForTranslation(existing.OriginalText, existing.Kind, GetActiveSceneName());
                                    _onTextCaptured?.Invoke(existing.OriginalText, "", existing.Kind, GetActiveSceneName());
                                }
                            }
                        }
                        else
                        {
                            SetTextSafe(existing, existing.OriginalText, patchFont: false);
                            existing.LastAppliedText = null;
                            existing.AppliedEpoch = _languageEpoch;
                        }
                        continue;
                    }

                    if (existing.LastAppliedText == cur)
                    {
                        if (_config.TranslationEnabled && _cache.TryGet(existing.OriginalText, out var cachedNow))
                        {
                            var normNow = RichTextProcessor.NormalizeDisplayText(cachedNow, _config.TargetLang);
                            if (existing.TranslatedText != normNow)
                                ApplyTranslationToEntry(existing, cachedNow);
                        }
                        continue;
                    }
                }
                else if (_translatedToOriginal.TryGetValue(cur, out var recoveredOrig))
                {
                    // Cloned/re-instantiated prefab with a brand new InstanceId still holding a previous-language translation
                    cur = recoveredOrig;
                }

                if (!RichTextProcessor.ShouldTranslate(cur, _config.SourceLang, _config.TranslateNonJapanese, _config.TargetLang))
                    continue;

                var entry = RegisterOrUpdate(id, typedObj, kind, textProp, cur);
                if (_config.TranslationEnabled && _cache.TryGet(cur, out var translated))
                    ApplyTranslationToEntry(entry, translated);
                else if (_config.TranslationEnabled)
                {
                    _cache.QueueForTranslation(cur, kind, GetActiveSceneName());
                    _onTextCaptured?.Invoke(cur, "", kind, GetActiveSceneName());
                }
            }
        }

        public void ApplyTranslationForKey(string originalKey, string translatedText)
        {
            foreach (var kv in _tracked)
            {
                if (kv.Value.OriginalText == originalKey)
                {
                    if (_config.TranslationEnabled)
                        ApplyTranslationToEntry(kv.Value, translatedText);
                }
            }
        }

        public void RefreshAllTrackedDisplay(bool clearUncached = false)
        {
            if (clearUncached)
            {
                _languageEpoch++;
                _debouncer.Clear();
            }

            var snapshot = new List<TrackedIl2CppText>(_tracked.Values);
            List<int> deadIds = null;

            for (int i = 0; i < snapshot.Count; i++)
            {
                var entry = snapshot[i];
                if (!Il2CppUnityHelper.IsUnityObjectAlive(entry.Component))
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
                        SetTextSafe(entry, entry.OriginalText, patchFont: false);
                        entry.LastAppliedText = null;
                        entry.AppliedEpoch = _languageEpoch;
                        if (RichTextProcessor.ShouldTranslate(entry.OriginalText, _config.SourceLang, _config.TranslateNonJapanese, _config.TargetLang))
                            _cache.QueueForTranslation(entry.OriginalText, entry.Kind, GetActiveSceneName());
                    }
                    else if (!string.IsNullOrEmpty(entry.TranslatedText))
                    {
                        ApplyTranslationToEntry(entry, entry.TranslatedText);
                    }
                }
                else
                {
                    SetTextSafe(entry, entry.OriginalText, patchFont: false);
                    entry.LastAppliedText = null;
                }
            }

            if (deadIds != null)
            {
                for (int i = 0; i < deadIds.Count; i++)
                    _tracked.Remove(deadIds[i]);
            }
        }

        private void ApplyTranslationToEntry(TrackedIl2CppText entry, string translated)
        {
            string display = RichTextProcessor.NormalizeDisplayText(translated, _config.TargetLang);
            entry.TranslatedText = display;
            entry.AppliedEpoch = _languageEpoch;
            RecordReverseMapping(entry.OriginalText, translated, display);
            SetTextSafe(entry, display, patchFont: true);
            TranslatedAppliedCount++;
        }

        private void SetTextSafe(TrackedIl2CppText entry, string val, bool patchFont)
        {
            var comp = entry.Component;
            if (!Il2CppUnityHelper.IsUnityObjectAlive(comp)) return;
            if (entry.TextProp == null || !entry.TextProp.CanWrite) return;

            try
            {
                _isApplyingInternally = true;
                if (patchFont) ApplyFont(comp, entry.Kind, val);
                entry.LastAppliedText = val;
                entry.TextProp.SetValue(comp, val, null);
                if (patchFont) ExpandVisibleCharLimitIfClipped(comp, entry.Kind, val);
            }
            catch { }
            finally { _isApplyingInternally = false; }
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

        private void PruneDeadTracked()
        {
            if (_tracked.Count < 400) return;
            List<int> dead = null;
            foreach (var kv in _tracked)
            {
                if (!Il2CppUnityHelper.IsUnityObjectAlive(kv.Value.Component))
                {
                    if (dead == null) dead = new List<int>();
                    dead.Add(kv.Key);
                }
            }
            if (dead != null)
            {
                for (int i = 0; i < dead.Count; i++)
                    _tracked.Remove(dead[i]);
            }
        }

        /// <summary>
        /// When an async translation arrives after Utage or TMP already finished typing at the shorter
        /// original string length, expand LengthOfView / maxVisibleCharacters so nothing gets clipped!
        /// </summary>
        private static void ExpandVisibleCharLimitIfClipped(object comp, string kind, string translated)
        {
            if (comp == null || string.IsNullOrEmpty(translated)) return;
            int transLen = RichTextProcessor.StripAllTags(translated).Length;
            if (transLen <= 0) return;

            try
            {
                var t = comp.GetType();
                if (kind == "TMP")
                {
                    var p = t.GetProperty("maxVisibleCharacters", BindingFlags.Public | BindingFlags.Instance);
                    if (p != null && p.CanRead && p.CanWrite)
                    {
                        int cur = Convert.ToInt32(p.GetValue(comp, null));
                        if (cur > 0 && cur < transLen)
                            p.SetValue(comp, transLen + 32, null);
                    }
                }
                else if (kind == "uGUI")
                {
                    var p = t.GetProperty("LengthOfView", BindingFlags.Public | BindingFlags.Instance);
                    if (p != null && p.CanRead && p.CanWrite)
                    {
                        int cur = Convert.ToInt32(p.GetValue(comp, null));
                        if (cur > 0 && cur < transLen)
                            p.SetValue(comp, transLen + 32, null);
                    }
                }
            }
            catch { }
        }

        private void ApplyFont(object comp, string kind, string translated)
        {
            if (kind == "uGUI") _fontPatcher.PatchUguiText(comp, translated, _config);
            else if (kind == "TMP") _fontPatcher.PatchTmpText(comp, translated, _config);
        }

        private TrackedIl2CppText RegisterOrUpdate(int id, object comp, string kind, PropertyInfo prop, string original)
        {
            if (!_tracked.TryGetValue(id, out var entry))
            {
                entry = new TrackedIl2CppText
                {
                    InstanceId = id,
                    Component = comp,
                    Kind = kind,
                    TextProp = prop,
                    OriginalText = original,
                    AppliedEpoch = _languageEpoch
                };
                _tracked[id] = entry;
            }
            else
            {
                entry.Component = comp;
                entry.OriginalText = original;
                entry.TranslatedText = null;
                entry.LastAppliedText = null;
                entry.AppliedEpoch = _languageEpoch;
            }
            return entry;
        }

        private string DetectKind(object comp)
        {
            var t = comp.GetType();
            if (_tmpTextType != null && _tmpTextType.IsAssignableFrom(t)) return "TMP";
            if (_uguiTextType != null && _uguiTextType.IsAssignableFrom(t)) return "uGUI";
            if (_textMeshType != null && _textMeshType.IsAssignableFrom(t)) return "TextMesh";
            return t.Name;
        }

        public static string GetActiveSceneName()
        {
            try
            {
                var sm = Il2CppTypeLookup.Find("UnityEngine.SceneManagement.SceneManager");
                var getActive = sm?.GetMethod("GetActiveScene", BindingFlags.Public | BindingFlags.Static);
                var scene = getActive?.Invoke(null, null);
                var nameProp = scene?.GetType().GetProperty("name");
                return nameProp?.GetValue(scene, null) as string ?? "";
            }
            catch { return ""; }
        }
    }
}
