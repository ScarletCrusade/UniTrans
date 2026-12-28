using System;
using System.Collections;
using System.Collections.Generic;
using System.Reflection;
using UniTrans.Core.Inspector;
using UniTrans.Core.Visual;

namespace UniTrans.IL2CPP.Visual
{
    /// <summary>
    /// Version-independent reversible Unity IL2CPP Unmosaic / Uncensor Engine.
    /// Uses pure dynamic IL2CPP reflection (works across Unity 2019 through Unity 6.2 IL2CPP)
    /// to safely neutralize mosaic/censor Renderers, multi-material Shaders, UI Overlays,
    /// Post-Process Camera Behaviours, and unambiguous boolean censor flags, with full RestoreAll().
    /// </summary>
    public sealed class Il2CppUnmosaicEngine
    {
        private sealed class SavedEnabledObj
        {
            public object Target;
            public PropertyInfo EnabledProp;
            public bool OriginalEnabled;
        }

        private sealed class SavedMatFloat
        {
            public object Material;
            public string Property;
            public float OriginalValue;
        }

        private sealed class SavedMatColor
        {
            public object Material;
            public string Property;
            public object OriginalColor;
        }

        private sealed class SavedMatKeyword
        {
            public object Material;
            public string Keyword;
        }

        private sealed class SavedRenderFeature
        {
            public object Target;
            public MethodInfo SetActiveMethod;
            public PropertyInfo ActiveProp;
            public bool OriginalActive;
        }

        private sealed class SavedBoolFlag
        {
            public object Target;
            public PropertyInfo Property;
            public bool OriginalValue;
        }

        private readonly IRuntimeBridge _bridge;
        private readonly Action<string> _log;

        private readonly Dictionary<int, SavedEnabledObj> _disabledRenderers = new Dictionary<int, SavedEnabledObj>();
        private readonly Dictionary<int, SavedEnabledObj> _disabledBehaviours = new Dictionary<int, SavedEnabledObj>();
        private readonly Dictionary<int, SavedRenderFeature> _disabledRenderFeatures = new Dictionary<int, SavedRenderFeature>();
        private readonly Dictionary<string, SavedMatFloat> _modifiedMatFloats = new Dictionary<string, SavedMatFloat>();
        private readonly Dictionary<string, SavedMatColor> _modifiedMatColors = new Dictionary<string, SavedMatColor>();
        private readonly Dictionary<string, SavedMatKeyword> _disabledKeywords = new Dictionary<string, SavedMatKeyword>();
        private readonly Dictionary<string, float> _modifiedGlobalFloats = new Dictionary<string, float>();
        private readonly Dictionary<string, SavedBoolFlag> _modifiedFlags = new Dictionary<string, SavedBoolFlag>();
        private readonly List<string> _recentSamples = new List<string>();

        private Type _rendererType;
        private Type _uiGraphicType;
        private Type _shaderType;
        private Type _projectorType;
        private Type _decalProjectorType;
        private Type _urpFeatureType;
        private Type _volumeCompType;
        private Type _ppv2EffectType;
        private MethodInfo _shaderGetGlobalFloat;
        private MethodInfo _shaderSetGlobalFloat;
        private bool _typesResolved;
        private long _lastFlagSweepMs;
        private long _lastFeatureSweepMs;

        public int AffectedCount =>
            _disabledRenderers.Count +
            _disabledBehaviours.Count +
            _disabledRenderFeatures.Count +
            _modifiedMatFloats.Count +
            _modifiedMatColors.Count +
            _disabledKeywords.Count +
            _modifiedGlobalFloats.Count +
            _modifiedFlags.Count;

        public Il2CppUnmosaicEngine(IRuntimeBridge bridge, Action<string> log = null)
        {
            _bridge = bridge;
            _log = log;
        }

        private void EnsureTypes()
        {
            if (_typesResolved) return;
            _typesResolved = true;
            _rendererType = Il2CppTypeLookup.Find("UnityEngine.Renderer");
            _uiGraphicType = Il2CppTypeLookup.Find("UnityEngine.UI.Graphic");
            _shaderType = Il2CppTypeLookup.Find("UnityEngine.Shader");
            _projectorType = Il2CppTypeLookup.Find("UnityEngine.Projector");
            _decalProjectorType = Il2CppTypeLookup.Find("UnityEngine.Rendering.Universal.DecalProjector");
            _urpFeatureType = Il2CppTypeLookup.Find("UnityEngine.Rendering.Universal.ScriptableRendererFeature");
            _volumeCompType = Il2CppTypeLookup.Find("UnityEngine.Rendering.VolumeComponent");
            _ppv2EffectType = Il2CppTypeLookup.Find("UnityEngine.Rendering.PostProcessing.PostProcessEffectSettings");
            if (_shaderType != null)
            {
                _shaderGetGlobalFloat = _shaderType.GetMethod("GetGlobalFloat", BindingFlags.Public | BindingFlags.Static, null, new[] { typeof(string) }, null);
                _shaderSetGlobalFloat = _shaderType.GetMethod("SetGlobalFloat", BindingFlags.Public | BindingFlags.Static, null, new[] { typeof(string), typeof(float) }, null);
            }
        }

        public Dictionary<string, object> Sweep(bool logSummary = false)
        {
            EnsureTypes();
            PruneDeadEntries();

            int prevTotal = AffectedCount;
            int newly = 0;

            // 1. Scan UnityEngine.Renderer instances
            if (_rendererType != null)
            {
                var renderers = Il2CppUnityHelper.FindObjectsOfType(_rendererType, useResources: false);
                for (int i = 0; i < renderers.Length; i++)
                {
                    var r = Il2CppUnityHelper.TryCastProxy(renderers[i], _rendererType) ?? renderers[i];
                    if (!Il2CppUnityHelper.IsUnityObjectAlive(r)) continue;
                    try
                    {
                        int id = Il2CppUnityHelper.GetInstanceId(r);
                        var enabledProp = r.GetType().GetProperty("enabled", BindingFlags.Public | BindingFlags.Instance);
                        if (_disabledRenderers.ContainsKey(id))
                        {
                            if (enabledProp != null && enabledProp.CanWrite && (bool)enabledProp.GetValue(r, null))
                                enabledProp.SetValue(r, false, null);
                            continue;
                        }

                        string goName = GetGameObjectName(r);
                        bool goMatches = UnmosaicMatcher.IsMosaicName(goName) && !UnmosaicMatcher.IsProtectedBodyOrContainer(goName);

                        var mats = GetSharedMaterials(r);
                        int nonNullMats = 0;
                        int mosaicMats = 0;
                        for (int m = 0; m < mats.Count; m++)
                        {
                            if (!Il2CppUnityHelper.IsUnityObjectAlive(mats[m])) continue;
                            nonNullMats++;
                            if (IsMosaicMaterial(mats[m])) mosaicMats++;
                        }

                        bool allMatsMosaic = nonNullMats > 0 && mosaicMats == nonNullMats;
                        if ((goMatches || allMatsMosaic) && enabledProp != null && enabledProp.CanWrite)
                        {
                            if ((bool)enabledProp.GetValue(r, null))
                            {
                                _disabledRenderers[id] = new SavedEnabledObj
                                {
                                    Target = r,
                                    EnabledProp = enabledProp,
                                    OriginalEnabled = true
                                };
                                enabledProp.SetValue(r, false, null);
                                newly++;
                                RecordSample($"Renderer:{goName}");
                            }
                            continue;
                        }

                        if (mosaicMats > 0)
                        {
                            for (int m = 0; m < mats.Count; m++)
                            {
                                if (!Il2CppUnityHelper.IsUnityObjectAlive(mats[m]) || !IsMosaicMaterial(mats[m])) continue;
                                if (NeutralizeMaterialFloats(mats[m]))
                                {
                                    newly++;
                                    RecordSample($"Material:{Il2CppUnityHelper.GetObjectName(mats[m])}");
                                }
                            }
                        }
                    }
                    catch { }
                }
            }

            // 2. Scan UnityEngine.UI.Graphic overlays (Image / RawImage)
            if (_uiGraphicType != null)
            {
                var graphics = Il2CppUnityHelper.FindObjectsOfType(_uiGraphicType, useResources: false);
                for (int i = 0; i < graphics.Length; i++)
                {
                    var g = Il2CppUnityHelper.TryCastProxy(graphics[i], _uiGraphicType) ?? graphics[i];
                    if (!Il2CppUnityHelper.IsUnityObjectAlive(g)) continue;
                    try
                    {
                        int id = Il2CppUnityHelper.GetInstanceId(g);
                        var enabledProp = g.GetType().GetProperty("enabled", BindingFlags.Public | BindingFlags.Instance);
                        if (_disabledBehaviours.ContainsKey(id))
                        {
                            if (enabledProp != null && enabledProp.CanWrite && (bool)enabledProp.GetValue(g, null))
                                enabledProp.SetValue(g, false, null);
                            continue;
                        }

                        string goName = GetGameObjectName(g);
                        bool match = UnmosaicMatcher.IsMosaicName(goName) && !UnmosaicMatcher.IsProtectedBodyOrContainer(goName);
                        if (!match)
                        {
                            var matProp = g.GetType().GetProperty("material", BindingFlags.Public | BindingFlags.Instance);
                            var mat = matProp?.GetValue(g, null);
                            if (Il2CppUnityHelper.IsUnityObjectAlive(mat) && IsMosaicMaterial(mat))
                                match = true;
                        }
                        if (!match)
                        {
                            var texProp = g.GetType().GetProperty("mainTexture", BindingFlags.Public | BindingFlags.Instance);
                            var tex = texProp?.GetValue(g, null);
                            if (Il2CppUnityHelper.IsUnityObjectAlive(tex) && UnmosaicMatcher.IsMosaicName(Il2CppUnityHelper.GetObjectName(tex)))
                                match = true;
                        }

                        if (match && enabledProp != null && enabledProp.CanWrite && (bool)enabledProp.GetValue(g, null))
                        {
                            _disabledBehaviours[id] = new SavedEnabledObj
                            {
                                Target = g,
                                EnabledProp = enabledProp,
                                OriginalEnabled = true
                            };
                            enabledProp.SetValue(g, false, null);
                            newly++;
                            RecordSample($"UI:{goName}");
                        }
                    }
                    catch { }
                }
            }

            // 2b. Scan Projectors & URP DecalProjectors
            newly += SweepMosaicBehavioursOfType(_projectorType, "Projector");
            newly += SweepMosaicBehavioursOfType(_decalProjectorType, "Decal");

            // 3. Scan Post-Process / Camera Mosaic Behaviours
            var mbType = Il2CppUnityHelper.MonoBehaviourType;
            if (mbType != null)
            {
                var behaviours = Il2CppUnityHelper.FindObjectsOfType(mbType, useResources: false);
                for (int i = 0; i < behaviours.Length; i++)
                {
                    var mb = behaviours[i];
                    if (!Il2CppUnityHelper.IsUnityObjectAlive(mb)) continue;
                    try
                    {
                        string typeName = mb.GetType().Name;
                        if (!UnmosaicMatcher.IsMosaicBehaviourTypeName(typeName)) continue;

                        int id = Il2CppUnityHelper.GetInstanceId(mb);
                        var enabledProp = mb.GetType().GetProperty("enabled", BindingFlags.Public | BindingFlags.Instance);
                        if (_disabledBehaviours.ContainsKey(id))
                        {
                            if (enabledProp != null && enabledProp.CanWrite && (bool)enabledProp.GetValue(mb, null))
                                enabledProp.SetValue(mb, false, null);
                            continue;
                        }

                        if (enabledProp != null && enabledProp.CanWrite && (bool)enabledProp.GetValue(mb, null))
                        {
                            _disabledBehaviours[id] = new SavedEnabledObj
                            {
                                Target = mb,
                                EnabledProp = enabledProp,
                                OriginalEnabled = true
                            };
                            enabledProp.SetValue(mb, false, null);
                            newly++;
                            RecordSample($"Script:{typeName}");
                        }
                    }
                    catch { }
                }
            }

            // 4. Neutralize global mosaic shader float uniforms
            newly += SweepGlobalMosaicShaderFloats();

            // 5. Scan URP ScriptableRendererFeatures & VolumeComponents (throttled every 3s)
            long nowMs = Environment.TickCount64;
            if (logSummary || _lastFeatureSweepMs == 0 || (nowMs - _lastFeatureSweepMs) >= 3000)
            {
                _lastFeatureSweepMs = nowMs;
                newly += SweepRenderFeaturesAndVolumes();
            }

            // 6. Scan safe unambiguous boolean mosaic/censor flags (throttled every 4s for low CPU)
            if (logSummary || _lastFlagSweepMs == 0 || (nowMs - _lastFlagSweepMs) >= 4000)
            {
                _lastFlagSweepMs = nowMs;
                newly += SweepBooleanCensorFlags();
            }

            int total = AffectedCount;
            if (logSummary || total != prevTotal)
            {
                _log?.Invoke($"[IL2CPP Unmosaic] Active sweep: total={total} (renderers={_disabledRenderers.Count}, scripts/ui/urp={_disabledBehaviours.Count + _disabledRenderFeatures.Count}, mat/shader={_modifiedMatFloats.Count + _modifiedMatColors.Count + _disabledKeywords.Count + _modifiedGlobalFloats.Count}, flags={_modifiedFlags.Count})");
            }

            var sampleObjs = new List<object>();
            for (int i = 0; i < _recentSamples.Count; i++)
                sampleObjs.Add(_recentSamples[i]);

            return new Dictionary<string, object>
            {
                ["affectedCount"] = total,
                ["newlyAffected"] = newly,
                ["renderers"] = _disabledRenderers.Count,
                ["behaviours"] = _disabledBehaviours.Count + _disabledRenderFeatures.Count,
                ["materials"] = _modifiedMatFloats.Count + _modifiedMatColors.Count + _disabledKeywords.Count + _modifiedGlobalFloats.Count,
                ["flags"] = _modifiedFlags.Count,
                ["samples"] = sampleObjs
            };
        }

        public void RestoreAll()
        {
            int restored = 0;

            foreach (var kv in _disabledRenderers)
            {
                try
                {
                    if (Il2CppUnityHelper.IsUnityObjectAlive(kv.Value.Target))
                    {
                        kv.Value.EnabledProp?.SetValue(kv.Value.Target, kv.Value.OriginalEnabled, null);
                        restored++;
                    }
                }
                catch { }
            }
            _disabledRenderers.Clear();

            foreach (var kv in _disabledBehaviours)
            {
                try
                {
                    if (Il2CppUnityHelper.IsUnityObjectAlive(kv.Value.Target))
                    {
                        kv.Value.EnabledProp?.SetValue(kv.Value.Target, kv.Value.OriginalEnabled, null);
                        restored++;
                    }
                }
                catch { }
            }
            _disabledBehaviours.Clear();

            foreach (var kv in _modifiedMatFloats)
            {
                try
                {
                    if (Il2CppUnityHelper.IsUnityObjectAlive(kv.Value.Material))
                    {
                        var setFloat = kv.Value.Material.GetType().GetMethod("SetFloat", new[] { typeof(string), typeof(float) });
                        setFloat?.Invoke(kv.Value.Material, new object[] { kv.Value.Property, kv.Value.OriginalValue });
                        restored++;
                    }
                }
                catch { }
            }
            _modifiedMatFloats.Clear();

            foreach (var kv in _modifiedMatColors)
            {
                try
                {
                    if (Il2CppUnityHelper.IsUnityObjectAlive(kv.Value.Material) && kv.Value.OriginalColor != null)
                    {
                        var setColor = kv.Value.Material.GetType().GetMethod("SetColor", new[] { typeof(string), kv.Value.OriginalColor.GetType() });
                        setColor?.Invoke(kv.Value.Material, new object[] { kv.Value.Property, kv.Value.OriginalColor });
                        restored++;
                    }
                }
                catch { }
            }
            _modifiedMatColors.Clear();

            foreach (var kv in _disabledKeywords)
            {
                try
                {
                    if (Il2CppUnityHelper.IsUnityObjectAlive(kv.Value.Material))
                    {
                        var enableKw = kv.Value.Material.GetType().GetMethod("EnableKeyword", new[] { typeof(string) });
                        enableKw?.Invoke(kv.Value.Material, new object[] { kv.Value.Keyword });
                        restored++;
                    }
                }
                catch { }
            }
            _disabledKeywords.Clear();

            if (_shaderSetGlobalFloat != null)
            {
                foreach (var kv in _modifiedGlobalFloats)
                {
                    try
                    {
                        _shaderSetGlobalFloat.Invoke(null, new object[] { kv.Key, kv.Value });
                        restored++;
                    }
                    catch { }
                }
            }
            _modifiedGlobalFloats.Clear();

            foreach (var kv in _disabledRenderFeatures)
            {
                try
                {
                    if (Il2CppUnityHelper.IsUnityObjectAlive(kv.Value.Target))
                    {
                        if (kv.Value.SetActiveMethod != null)
                            kv.Value.SetActiveMethod.Invoke(kv.Value.Target, new object[] { kv.Value.OriginalActive });
                        else if (kv.Value.ActiveProp != null && kv.Value.ActiveProp.CanWrite)
                            kv.Value.ActiveProp.SetValue(kv.Value.Target, kv.Value.OriginalActive, null);
                        restored++;
                    }
                }
                catch { }
            }
            _disabledRenderFeatures.Clear();

            foreach (var kv in _modifiedFlags)
            {
                try
                {
                    if (kv.Value.Property != null && kv.Value.Property.CanWrite)
                    {
                        kv.Value.Property.SetValue(kv.Value.Target, kv.Value.OriginalValue, null);
                        restored++;
                    }
                }
                catch { }
            }
            _modifiedFlags.Clear();
            _recentSamples.Clear();
            _lastFlagSweepMs = 0;
            _lastFeatureSweepMs = 0;

            if (restored > 0)
                _log?.Invoke($"[IL2CPP Unmosaic] Disabled — restored {restored} original items.");
        }

        private static string GetGameObjectName(object comp)
        {
            try
            {
                var goProp = comp.GetType().GetProperty("gameObject", BindingFlags.Public | BindingFlags.Instance);
                var go = goProp?.GetValue(comp, null);
                if (Il2CppUnityHelper.IsUnityObjectAlive(go))
                {
                    var n = Il2CppUnityHelper.GetObjectName(go);
                    if (!string.IsNullOrEmpty(n)) return n;
                }
            }
            catch { }
            return Il2CppUnityHelper.GetObjectName(comp);
        }

        private static List<object> GetSharedMaterials(object renderer)
        {
            var result = new List<object>();
            try
            {
                var prop = renderer.GetType().GetProperty("sharedMaterials", BindingFlags.Public | BindingFlags.Instance)
                        ?? renderer.GetType().GetProperty("materials", BindingFlags.Public | BindingFlags.Instance);
                var arr = prop?.GetValue(renderer, null);
                if (arr is IEnumerable enumerable)
                {
                    foreach (var item in enumerable)
                        if (item != null) result.Add(item);
                }
            }
            catch { }
            return result;
        }

        private static bool IsMosaicMaterial(object mat)
        {
            if (mat == null) return false;
            try
            {
                string matName = Il2CppUnityHelper.GetObjectName(mat);
                if (UnmosaicMatcher.IsMosaicName(matName)) return true;

                var shaderProp = mat.GetType().GetProperty("shader", BindingFlags.Public | BindingFlags.Instance);
                var shader = shaderProp?.GetValue(mat, null);
                if (Il2CppUnityHelper.IsUnityObjectAlive(shader))
                {
                    string shaderName = Il2CppUnityHelper.GetObjectName(shader);
                    if (UnmosaicMatcher.IsMosaicShaderName(shaderName)) return true;
                }

                var texProp = mat.GetType().GetProperty("mainTexture", BindingFlags.Public | BindingFlags.Instance);
                var tex = texProp?.GetValue(mat, null);
                if (Il2CppUnityHelper.IsUnityObjectAlive(tex))
                {
                    string texName = Il2CppUnityHelper.GetObjectName(tex);
                    if (UnmosaicMatcher.IsMosaicName(texName)) return true;
                }
            }
            catch { }
            return false;
        }

        private bool NeutralizeMaterialFloats(object mat)
        {
            bool changed = false;
            try
            {
                var t = mat.GetType();
                var hasProp = t.GetMethod("HasProperty", new[] { typeof(string) });
                var getFloat = t.GetMethod("GetFloat", new[] { typeof(string) });
                var setFloat = t.GetMethod("SetFloat", new[] { typeof(string), typeof(float) });
                int matId = Il2CppUnityHelper.GetInstanceId(mat);

                if (hasProp != null && getFloat != null && setFloat != null)
                {
                    for (int i = 0; i < UnmosaicMatcher.SafeZeroFloatProperties.Length; i++)
                    {
                        string prop = UnmosaicMatcher.SafeZeroFloatProperties[i];
                        try
                        {
                            if (!(bool)hasProp.Invoke(mat, new object[] { prop })) continue;
                            float cur = Convert.ToSingle(getFloat.Invoke(mat, new object[] { prop }));
                            if (Math.Abs(cur) > 0.0001f)
                            {
                                string key = matId + ":" + prop;
                                if (!_modifiedMatFloats.ContainsKey(key))
                                    _modifiedMatFloats[key] = new SavedMatFloat { Material = mat, Property = prop, OriginalValue = cur };
                                setFloat.Invoke(mat, new object[] { prop, 0f });
                                changed = true;
                            }
                        }
                        catch { }
                    }
                }

                // Disable mosaic/censor shader keywords if active on this material
                var isKwEnabled = t.GetMethod("IsKeywordEnabled", new[] { typeof(string) });
                var disableKw = t.GetMethod("DisableKeyword", new[] { typeof(string) });
                if (isKwEnabled != null && disableKw != null)
                {
                    for (int i = 0; i < UnmosaicMatcher.SafeDisableShaderKeywords.Length; i++)
                    {
                        string kw = UnmosaicMatcher.SafeDisableShaderKeywords[i];
                        try
                        {
                            if ((bool)isKwEnabled.Invoke(mat, new object[] { kw }))
                            {
                                string key = matId + ":KW:" + kw;
                                if (!_disabledKeywords.ContainsKey(key))
                                    _disabledKeywords[key] = new SavedMatKeyword { Material = mat, Keyword = kw };
                                disableKw.Invoke(mat, new object[] { kw });
                                changed = true;
                            }
                        }
                        catch { }
                    }
                }

                // If no float/keyword parameter matched, fade mosaic material alpha to 0 (matching Mono parity)
                if (!changed && hasProp != null)
                {
                    var getColor = t.GetMethod("GetColor", new[] { typeof(string) });
                    if (getColor != null)
                    {
                        var colorType = getColor.ReturnType;
                        var setColor = t.GetMethod("SetColor", new[] { typeof(string), colorType });
                        var aField = colorType.GetField("a", BindingFlags.Public | BindingFlags.Instance);
                        if (setColor != null && aField != null)
                        {
                            for (int i = 0; i < UnmosaicMatcher.SafeAlphaColorProperties.Length; i++)
                            {
                                string prop = UnmosaicMatcher.SafeAlphaColorProperties[i];
                                try
                                {
                                    if (!(bool)hasProp.Invoke(mat, new object[] { prop })) continue;
                                    var origCol = getColor.Invoke(mat, new object[] { prop });
                                    if (origCol == null) continue;
                                    float alpha = Convert.ToSingle(aField.GetValue(origCol));
                                    if (alpha > 0.001f)
                                    {
                                        string key = matId + ":" + prop;
                                        if (!_modifiedMatColors.ContainsKey(key))
                                            _modifiedMatColors[key] = new SavedMatColor { Material = mat, Property = prop, OriginalColor = origCol };
                                        // Clone boxed struct before mutating alpha to 0
                                        var newCol = getColor.Invoke(mat, new object[] { prop });
                                        aField.SetValue(newCol, 0f);
                                        setColor.Invoke(mat, new object[] { prop, newCol });
                                        changed = true;
                                    }
                                }
                                catch { }
                            }
                        }
                    }
                }
            }
            catch { }
            return changed;
        }

        private int SweepGlobalMosaicShaderFloats()
        {
            if (_shaderGetGlobalFloat == null || _shaderSetGlobalFloat == null) return 0;
            int hits = 0;
            for (int i = 0; i < UnmosaicMatcher.SafeGlobalZeroFloatProperties.Length; i++)
            {
                string prop = UnmosaicMatcher.SafeGlobalZeroFloatProperties[i];
                try
                {
                    float cur = Convert.ToSingle(_shaderGetGlobalFloat.Invoke(null, new object[] { prop }));
                    if (Math.Abs(cur) > 0.0001f)
                    {
                        if (!_modifiedGlobalFloats.ContainsKey(prop))
                            _modifiedGlobalFloats[prop] = cur;
                        _shaderSetGlobalFloat.Invoke(null, new object[] { prop, 0f });
                        hits++;
                        RecordSample($"GlobalShader:{prop}");
                    }
                }
                catch { }
            }
            return hits;
        }

        private int SweepMosaicBehavioursOfType(Type compType, string label)
        {
            if (compType == null) return 0;
            int hits = 0;
            var found = Il2CppUnityHelper.FindObjectsOfType(compType, useResources: false);
            for (int i = 0; i < found.Length; i++)
            {
                var b = Il2CppUnityHelper.TryCastProxy(found[i], compType) ?? found[i];
                if (!Il2CppUnityHelper.IsUnityObjectAlive(b)) continue;
                try
                {
                    int id = Il2CppUnityHelper.GetInstanceId(b);
                    var enabledProp = b.GetType().GetProperty("enabled", BindingFlags.Public | BindingFlags.Instance);
                    if (_disabledBehaviours.ContainsKey(id))
                    {
                        if (enabledProp != null && enabledProp.CanWrite && (bool)enabledProp.GetValue(b, null))
                            enabledProp.SetValue(b, false, null);
                        continue;
                    }

                    string goName = GetGameObjectName(b);
                    bool match = UnmosaicMatcher.IsMosaicName(goName) && !UnmosaicMatcher.IsProtectedBodyOrContainer(goName);
                    if (!match)
                    {
                        var matProp = b.GetType().GetProperty("material", BindingFlags.Public | BindingFlags.Instance);
                        var mat = matProp?.GetValue(b, null);
                        if (Il2CppUnityHelper.IsUnityObjectAlive(mat) && IsMosaicMaterial(mat))
                            match = true;
                    }

                    if (match && enabledProp != null && enabledProp.CanWrite && (bool)enabledProp.GetValue(b, null))
                    {
                        _disabledBehaviours[id] = new SavedEnabledObj
                        {
                            Target = b,
                            EnabledProp = enabledProp,
                            OriginalEnabled = true
                        };
                        enabledProp.SetValue(b, false, null);
                        hits++;
                        RecordSample($"{label}:{goName}");
                    }
                }
                catch { }
            }
            return hits;
        }

        private int SweepRenderFeaturesAndVolumes()
        {
            int hits = 0;
            hits += SweepRenderFeatureType(_urpFeatureType, "URPFeature");
            hits += SweepRenderFeatureType(_volumeCompType, "Volume");
            hits += SweepRenderFeatureType(_ppv2EffectType, "PostProcess");
            return hits;
        }

        private int SweepRenderFeatureType(Type targetType, string label)
        {
            if (targetType == null) return 0;
            int hits = 0;
            var found = Il2CppUnityHelper.FindObjectsOfType(targetType, useResources: true);
            for (int i = 0; i < found.Length; i++)
            {
                var obj = Il2CppUnityHelper.TryCastProxy(found[i], targetType) ?? found[i];
                if (!Il2CppUnityHelper.IsUnityObjectAlive(obj)) continue;
                try
                {
                    var t = obj.GetType();
                    string objName = Il2CppUnityHelper.GetObjectName(obj);
                    if (!UnmosaicMatcher.IsMosaicName(t.Name) && !UnmosaicMatcher.IsMosaicName(objName))
                        continue;

                    int id = Il2CppUnityHelper.GetInstanceId(obj);
                    if (_disabledRenderFeatures.TryGetValue(id, out var saved))
                    {
                        if (saved.SetActiveMethod != null) saved.SetActiveMethod.Invoke(obj, new object[] { false });
                        else if (saved.ActiveProp != null && saved.ActiveProp.CanWrite) saved.ActiveProp.SetValue(obj, false, null);
                        continue;
                    }

                    var setActive = t.GetMethod("SetActive", BindingFlags.Public | BindingFlags.Instance, null, new[] { typeof(bool) }, null);
                    var isActiveProp = t.GetProperty("isActive", BindingFlags.Public | BindingFlags.Instance);
                    var activeProp = t.GetProperty("active", BindingFlags.Public | BindingFlags.Instance);

                    if (setActive != null)
                    {
                        bool cur = isActiveProp != null && isActiveProp.PropertyType == typeof(bool)
                            ? (bool)isActiveProp.GetValue(obj, null)
                            : true;
                        if (cur)
                        {
                            _disabledRenderFeatures[id] = new SavedRenderFeature { Target = obj, SetActiveMethod = setActive, OriginalActive = true };
                            setActive.Invoke(obj, new object[] { false });
                            hits++;
                            RecordSample($"{label}:{t.Name}");
                        }
                    }
                    else if (activeProp != null && activeProp.PropertyType == typeof(bool) && activeProp.CanRead && activeProp.CanWrite)
                    {
                        if ((bool)activeProp.GetValue(obj, null))
                        {
                            _disabledRenderFeatures[id] = new SavedRenderFeature { Target = obj, ActiveProp = activeProp, OriginalActive = true };
                            activeProp.SetValue(obj, false, null);
                            hits++;
                            RecordSample($"{label}:{t.Name}");
                        }
                    }
                }
                catch { }
            }
            return hits;
        }

        private int SweepBooleanCensorFlags()
        {
            if (_bridge == null) return 0;
            int hits = 0;
            int checkedRoots = 0;
            try
            {
                foreach (var root in _bridge.EnumerateRoots(includeUi: false))
                {
                    if (++checkedRoots > 120) break;
                    if (root.RootKind == "ScriptableObjectCatalog") continue;

                    if (root.Instance != null)
                        hits += InspectTypeForBoolFlags(root.Instance, root.Instance.GetType(), BindingFlags.Public | BindingFlags.Instance);
                    else if (root.StaticType != null)
                        hits += InspectTypeForBoolFlags(null, root.StaticType, BindingFlags.Public | BindingFlags.Static);
                }
            }
            catch { }
            return hits;
        }

        private int InspectTypeForBoolFlags(object target, Type type, BindingFlags flags)
        {
            int hits = 0;
            if (type == null) return 0;
            int ownerHash = target != null ? System.Runtime.CompilerServices.RuntimeHelpers.GetHashCode(target) : type.GetHashCode();

            try
            {
                foreach (var p in type.GetProperties(flags))
                {
                    if (p.PropertyType != typeof(bool) || !p.CanRead || !p.CanWrite || p.GetIndexParameters().Length > 0) continue;
                    int dir = UnmosaicMatcher.ClassifyCensorBoolFlag(p.Name);
                    if (dir == 0) continue;

                    bool desired = dir > 0;
                    bool cur = (bool)p.GetValue(target, null);
                    string key = ownerHash + ":P:" + p.Name;
                    if (cur != desired)
                    {
                        if (!_modifiedFlags.ContainsKey(key))
                            _modifiedFlags[key] = new SavedBoolFlag { Target = target, Property = p, OriginalValue = cur };
                        p.SetValue(target, desired, null);
                        hits++;
                        RecordSample($"Flag:{type.Name}.{p.Name}={desired}");
                    }
                }
            }
            catch { }
            return hits;
        }

        private void PruneDeadEntries()
        {
            List<int> deadR = null;
            foreach (var kv in _disabledRenderers)
                if (!Il2CppUnityHelper.IsUnityObjectAlive(kv.Value.Target)) (deadR ??= new List<int>()).Add(kv.Key);
            if (deadR != null) foreach (var id in deadR) _disabledRenderers.Remove(id);

            List<int> deadB = null;
            foreach (var kv in _disabledBehaviours)
                if (!Il2CppUnityHelper.IsUnityObjectAlive(kv.Value.Target)) (deadB ??= new List<int>()).Add(kv.Key);
            if (deadB != null) foreach (var id in deadB) _disabledBehaviours.Remove(id);

            List<int> deadF = null;
            foreach (var kv in _disabledRenderFeatures)
                if (!Il2CppUnityHelper.IsUnityObjectAlive(kv.Value.Target)) (deadF ??= new List<int>()).Add(kv.Key);
            if (deadF != null) foreach (var id in deadF) _disabledRenderFeatures.Remove(id);

            List<string> deadM = null;
            foreach (var kv in _modifiedMatFloats)
                if (!Il2CppUnityHelper.IsUnityObjectAlive(kv.Value.Material)) (deadM ??= new List<string>()).Add(kv.Key);
            if (deadM != null) foreach (var k in deadM) _modifiedMatFloats.Remove(k);

            List<string> deadMc = null;
            foreach (var kv in _modifiedMatColors)
                if (!Il2CppUnityHelper.IsUnityObjectAlive(kv.Value.Material)) (deadMc ??= new List<string>()).Add(kv.Key);
            if (deadMc != null) foreach (var k in deadMc) _modifiedMatColors.Remove(k);

            List<string> deadKw = null;
            foreach (var kv in _disabledKeywords)
                if (!Il2CppUnityHelper.IsUnityObjectAlive(kv.Value.Material)) (deadKw ??= new List<string>()).Add(kv.Key);
            if (deadKw != null) foreach (var k in deadKw) _disabledKeywords.Remove(k);
        }

        private void RecordSample(string sample)
        {
            if (_recentSamples.Count >= 16 || _recentSamples.Contains(sample)) return;
            _recentSamples.Add(sample);
        }
    }
}
