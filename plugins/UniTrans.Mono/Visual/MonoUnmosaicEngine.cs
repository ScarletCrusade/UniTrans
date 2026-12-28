using System;
using System.Collections.Generic;
using System.Reflection;
using UnityEngine;
using UniTrans.Core.Inspector;
using UniTrans.Core.Visual;

namespace UniTrans.Mono.Visual
{
    /// <summary>
    /// Universal reversible Unity Mono Unmosaic / Uncensor Engine.
    /// Safely removes runtime mosaic/censor overlays across 4 layers:
    /// 1) Dedicated Mosaic/Censor Renderers (MeshRenderer, SkinnedMeshRenderer, SpriteRenderer, ParticleSystemRenderer)
    /// 2) Multi-material Mosaic Shaders (zeroes safe mosaic float properties &amp; alpha without hiding character meshes)
    /// 3) UI Mosaic Overlays (UnityEngine.UI.Image / RawImage via reflection)
    /// 4) Camera / Post-Process Mosaic Behaviours + unambiguous C# boolean censor flags
    /// Every change records its original value so disabling Unmosaic (Alt+M) restores everything cleanly.
    /// </summary>
    public sealed class MonoUnmosaicEngine
    {
        private sealed class SavedRenderer
        {
            public Renderer Target;
            public bool OriginalEnabled;
        }

        private sealed class SavedBehaviour
        {
            public Behaviour Target;
            public bool OriginalEnabled;
        }

        private sealed class SavedMaterialFloat
        {
            public Material Target;
            public string Property;
            public float OriginalValue;
        }

        private sealed class SavedMaterialColor
        {
            public Material Target;
            public string Property;
            public Color OriginalColor;
        }

        private sealed class SavedMaterialKeyword
        {
            public Material Target;
            public string Keyword;
        }

        private sealed class SavedRenderFeature
        {
            public UnityEngine.Object Target;
            public MethodInfo SetActiveMethod;
            public PropertyInfo ActiveProp;
            public FieldInfo ActiveField;
            public bool OriginalActive;
        }

        private sealed class SavedBoolFlag
        {
            public object Target; // null for static
            public FieldInfo Field;
            public PropertyInfo Property;
            public bool OriginalValue;
        }

        private readonly Action<string> _log;
        private readonly IRuntimeBridge _bridge;

        private readonly Dictionary<int, SavedRenderer> _disabledRenderers = new Dictionary<int, SavedRenderer>();
        private readonly Dictionary<int, SavedBehaviour> _disabledBehaviours = new Dictionary<int, SavedBehaviour>();
        private readonly Dictionary<int, SavedRenderFeature> _disabledRenderFeatures = new Dictionary<int, SavedRenderFeature>();
        private readonly Dictionary<string, SavedMaterialFloat> _modifiedMatFloats = new Dictionary<string, SavedMaterialFloat>();
        private readonly Dictionary<string, SavedMaterialColor> _modifiedMatColors = new Dictionary<string, SavedMaterialColor>();
        private readonly Dictionary<string, SavedMaterialKeyword> _disabledKeywords = new Dictionary<string, SavedMaterialKeyword>();
        private readonly Dictionary<string, float> _modifiedGlobalFloats = new Dictionary<string, float>();
        private readonly Dictionary<string, SavedBoolFlag> _modifiedFlags = new Dictionary<string, SavedBoolFlag>();
        private readonly List<string> _recentSamples = new List<string>();

        private Type _uiGraphicType;
        private Type _projectorType;
        private Type _decalProjectorType;
        private Type _urpFeatureType;
        private Type _volumeCompType;
        private Type _ppv2EffectType;
        private bool _uiTypeResolved;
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

        public MonoUnmosaicEngine(IRuntimeBridge bridge, Action<string> log = null)
        {
            _bridge = bridge;
            _log = log;
        }

        public Dictionary<string, object> Sweep(bool logSummary = false)
        {
            PruneDeadEntries();
            int prevTotal = AffectedCount;
            int rendererHits = 0;
            int matHits = 0;
            int graphicHits = 0;
            int behaviourHits = 0;
            int flagHits = 0;

            // 1. Scan all active Renderers (Mesh, SkinnedMesh, Sprite, Particle, etc.)
            Renderer[] renderers;
            try { renderers = UnityEngine.Object.FindObjectsOfType<Renderer>(); }
            catch { renderers = Array.Empty<Renderer>(); }

            for (int i = 0; i < renderers.Length; i++)
            {
                var r = renderers[i];
                if (r == null) continue;
                try
                {
                    int id = r.GetInstanceID();
                    if (_disabledRenderers.ContainsKey(id))
                    {
                        if (r.enabled) r.enabled = false;
                        continue;
                    }

                    string goName = r.gameObject != null ? r.gameObject.name : r.name;
                    bool goMatches = UnmosaicMatcher.IsMosaicName(goName) && !UnmosaicMatcher.IsProtectedBodyOrContainer(goName);

                    Material[] mats = null;
                    try { mats = r.sharedMaterials; } catch { }

                    int nonNullMatCount = 0;
                    int mosaicMatCount = 0;
                    if (mats != null)
                    {
                        for (int m = 0; m < mats.Length; m++)
                        {
                            var mat = mats[m];
                            if (mat == null) continue;
                            nonNullMatCount++;
                            if (IsMosaicMaterial(mat))
                                mosaicMatCount++;
                        }
                    }

                    // Dedicated mosaic mesh/quad/overlay: disable renderer directly
                    bool allMaterialsMosaic = nonNullMatCount > 0 && mosaicMatCount == nonNullMatCount;
                    if (goMatches || allMaterialsMosaic)
                    {
                        if (r.enabled)
                        {
                            _disabledRenderers[id] = new SavedRenderer { Target = r, OriginalEnabled = true };
                            r.enabled = false;
                            rendererHits++;
                            RecordSample($"Renderer:{goName}");
                        }
                        continue;
                    }

                    // Multi-material character mesh where only 1+ material slots are mosaic:
                    // neutralize ONLY the mosaic material slot(s) without hiding the character!
                    if (mosaicMatCount > 0 && mats != null)
                    {
                        for (int m = 0; m < mats.Length; m++)
                        {
                            var mat = mats[m];
                            if (mat == null || !IsMosaicMaterial(mat)) continue;
                            if (NeutralizeMosaicMaterial(mat))
                            {
                                matHits++;
                                RecordSample($"Material:{mat.name}");
                            }
                        }
                    }
                }
                catch { }
            }

            // 2. Scan UI Graphics (UnityEngine.UI.Image / RawImage mosaic overlays)
            var uiGraphicType = ResolveUiGraphicType();
            if (uiGraphicType != null)
            {
                UnityEngine.Object[] graphics;
                try { graphics = UnityEngine.Object.FindObjectsOfType(uiGraphicType); }
                catch { graphics = Array.Empty<UnityEngine.Object>(); }

                for (int i = 0; i < graphics.Length; i++)
                {
                    if (!(graphics[i] is Behaviour b) || b == null) continue;
                    try
                    {
                        int id = b.GetInstanceID();
                        if (_disabledBehaviours.ContainsKey(id))
                        {
                            if (b.enabled) b.enabled = false;
                            continue;
                        }

                        string goName = b.gameObject != null ? b.gameObject.name : b.name;
                        bool match = UnmosaicMatcher.IsMosaicName(goName) && !UnmosaicMatcher.IsProtectedBodyOrContainer(goName);
                        if (!match)
                        {
                            var matProp = b.GetType().GetProperty("material", BindingFlags.Public | BindingFlags.Instance);
                            var mat = matProp?.GetValue(b, null) as Material;
                            if (mat != null && IsMosaicMaterial(mat))
                                match = true;
                        }
                        if (!match)
                        {
                            var texProp = b.GetType().GetProperty("mainTexture", BindingFlags.Public | BindingFlags.Instance);
                            var tex = texProp?.GetValue(b, null) as Texture;
                            if (tex != null && UnmosaicMatcher.IsMosaicName(tex.name))
                                match = true;
                        }

                        if (match && b.enabled)
                        {
                            _disabledBehaviours[id] = new SavedBehaviour { Target = b, OriginalEnabled = true };
                            b.enabled = false;
                            graphicHits++;
                            RecordSample($"UI:{goName}");
                        }
                    }
                    catch { }
                }
            }

            // 2b. Scan Projectors & URP DecalProjectors projecting mosaic onto character surfaces
            graphicHits += SweepMosaicBehavioursOfType(_projectorType, "Projector");
            graphicHits += SweepMosaicBehavioursOfType(_decalProjectorType, "Decal");

            // 3. Scan Post-Process / Camera Mosaic Behaviours
            MonoBehaviour[] behaviours;
            try { behaviours = UnityEngine.Object.FindObjectsOfType<MonoBehaviour>(); }
            catch { behaviours = Array.Empty<MonoBehaviour>(); }

            for (int i = 0; i < behaviours.Length; i++)
            {
                var mb = behaviours[i];
                if (mb == null) continue;
                try
                {
                    var type = mb.GetType();
                    if (!UnmosaicMatcher.IsMosaicBehaviourTypeName(type.Name)) continue;

                    int id = mb.GetInstanceID();
                    if (_disabledBehaviours.ContainsKey(id))
                    {
                        if (mb.enabled) mb.enabled = false;
                        continue;
                    }

                    if (mb.enabled)
                    {
                        _disabledBehaviours[id] = new SavedBehaviour { Target = mb, OriginalEnabled = true };
                        mb.enabled = false;
                        behaviourHits++;
                        RecordSample($"Script:{type.Name}");
                    }
                }
                catch { }
            }

            // 4. Neutralize global mosaic shader float parameters (URP/HDRP/ShaderGraph/Live2D global uniforms)
            matHits += SweepGlobalMosaicShaderFloats();

            // 5. Scan URP ScriptableRendererFeatures & Post-Process VolumeComponents (throttled every 3s)
            long nowMs = Environment.TickCount & int.MaxValue;
            if (logSummary || _lastFeatureSweepMs == 0 || unchecked(nowMs - _lastFeatureSweepMs) >= 3000)
            {
                _lastFeatureSweepMs = nowMs;
                behaviourHits += SweepRenderFeaturesAndVolumes();
            }

            // 6. Scan safe unambiguous boolean mosaic/censor flags on live managers (throttled every 4s for low CPU)
            if (logSummary || _lastFlagSweepMs == 0 || unchecked(nowMs - _lastFlagSweepMs) >= 4000)
            {
                _lastFlagSweepMs = nowMs;
                flagHits += SweepBooleanCensorFlags();
            }

            int total = AffectedCount;
            if (logSummary || total != prevTotal)
            {
                _log?.Invoke($"[Unmosaic] Active sweep: total={total} (renderers={_disabledRenderers.Count}, scripts/ui/urp={_disabledBehaviours.Count + _disabledRenderFeatures.Count}, mat/shader={_modifiedMatFloats.Count + _modifiedMatColors.Count + _disabledKeywords.Count + _modifiedGlobalFloats.Count}, flags={_modifiedFlags.Count})");
            }

            var sampleObjs = new List<object>();
            for (int i = 0; i < _recentSamples.Count; i++)
                sampleObjs.Add(_recentSamples[i]);

            return new Dictionary<string, object>
            {
                ["affectedCount"] = total,
                ["newlyAffected"] = rendererHits + matHits + graphicHits + behaviourHits + flagHits,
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
                    if (kv.Value.Target != null)
                    {
                        kv.Value.Target.enabled = kv.Value.OriginalEnabled;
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
                    if (kv.Value.Target != null)
                    {
                        kv.Value.Target.enabled = kv.Value.OriginalEnabled;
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
                    if (kv.Value.Target != null && kv.Value.Target.HasProperty(kv.Value.Property))
                    {
                        kv.Value.Target.SetFloat(kv.Value.Property, kv.Value.OriginalValue);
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
                    if (kv.Value.Target != null && kv.Value.Target.HasProperty(kv.Value.Property))
                    {
                        kv.Value.Target.SetColor(kv.Value.Property, kv.Value.OriginalColor);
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
                    if (kv.Value.Target != null)
                    {
                        kv.Value.Target.EnableKeyword(kv.Value.Keyword);
                        restored++;
                    }
                }
                catch { }
            }
            _disabledKeywords.Clear();

            foreach (var kv in _modifiedGlobalFloats)
            {
                try
                {
                    Shader.SetGlobalFloat(kv.Key, kv.Value);
                    restored++;
                }
                catch { }
            }
            _modifiedGlobalFloats.Clear();

            foreach (var kv in _disabledRenderFeatures)
            {
                try
                {
                    if (kv.Value.Target != null)
                    {
                        if (kv.Value.SetActiveMethod != null)
                            kv.Value.SetActiveMethod.Invoke(kv.Value.Target, new object[] { kv.Value.OriginalActive });
                        else if (kv.Value.ActiveProp != null && kv.Value.ActiveProp.CanWrite)
                            kv.Value.ActiveProp.SetValue(kv.Value.Target, kv.Value.OriginalActive, null);
                        else if (kv.Value.ActiveField != null)
                            kv.Value.ActiveField.SetValue(kv.Value.Target, kv.Value.OriginalActive);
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
                    if (kv.Value.Field != null)
                    {
                        kv.Value.Field.SetValue(kv.Value.Target, kv.Value.OriginalValue);
                        restored++;
                    }
                    else if (kv.Value.Property != null && kv.Value.Property.CanWrite)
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
                _log?.Invoke($"[Unmosaic] Disabled — cleanly restored {restored} original renderers/materials/scripts/flags.");
        }

        private static bool IsMosaicMaterial(Material mat)
        {
            if (mat == null) return false;
            if (UnmosaicMatcher.IsMosaicName(mat.name)) return true;
            if (mat.shader != null && UnmosaicMatcher.IsMosaicShaderName(mat.shader.name)) return true;
            try
            {
                if (mat.HasProperty("_MainTex"))
                {
                    var tex = mat.mainTexture;
                    if (tex != null && UnmosaicMatcher.IsMosaicName(tex.name))
                        return true;
                }
            }
            catch { }
            return false;
        }

        private bool NeutralizeMosaicMaterial(Material mat)
        {
            bool changed = false;
            int matId = mat.GetInstanceID();

            for (int i = 0; i < UnmosaicMatcher.SafeZeroFloatProperties.Length; i++)
            {
                string prop = UnmosaicMatcher.SafeZeroFloatProperties[i];
                try
                {
                    if (!mat.HasProperty(prop)) continue;
                    string key = matId + ":" + prop;
                    float cur = mat.GetFloat(prop);
                    if (Math.Abs(cur) > 0.0001f)
                    {
                        if (!_modifiedMatFloats.ContainsKey(key))
                            _modifiedMatFloats[key] = new SavedMaterialFloat { Target = mat, Property = prop, OriginalValue = cur };
                        mat.SetFloat(prop, 0f);
                        changed = true;
                    }
                }
                catch { }
            }

            // Disable mosaic/censor shader keywords if active on this material
            for (int i = 0; i < UnmosaicMatcher.SafeDisableShaderKeywords.Length; i++)
            {
                string kw = UnmosaicMatcher.SafeDisableShaderKeywords[i];
                try
                {
                    if (mat.IsKeywordEnabled(kw))
                    {
                        string key = matId + ":KW:" + kw;
                        if (!_disabledKeywords.ContainsKey(key))
                            _disabledKeywords[key] = new SavedMaterialKeyword { Target = mat, Keyword = kw };
                        mat.DisableKeyword(kw);
                        changed = true;
                    }
                }
                catch { }
            }

            // If no float/keyword parameter existed, fade the mosaic material alpha to 0
            if (!changed)
            {
                for (int i = 0; i < UnmosaicMatcher.SafeAlphaColorProperties.Length; i++)
                {
                    string prop = UnmosaicMatcher.SafeAlphaColorProperties[i];
                    try
                    {
                        if (!mat.HasProperty(prop)) continue;
                        var col = mat.GetColor(prop);
                        if (col.a > 0.001f)
                        {
                            string key = matId + ":" + prop;
                            if (!_modifiedMatColors.ContainsKey(key))
                                _modifiedMatColors[key] = new SavedMaterialColor { Target = mat, Property = prop, OriginalColor = col };
                            col.a = 0f;
                            mat.SetColor(prop, col);
                            changed = true;
                        }
                    }
                    catch { }
                }
            }

            return changed;
        }

        private int SweepGlobalMosaicShaderFloats()
        {
            int hits = 0;
            for (int i = 0; i < UnmosaicMatcher.SafeGlobalZeroFloatProperties.Length; i++)
            {
                string prop = UnmosaicMatcher.SafeGlobalZeroFloatProperties[i];
                try
                {
                    float cur = Shader.GetGlobalFloat(prop);
                    if (Math.Abs(cur) > 0.0001f)
                    {
                        if (!_modifiedGlobalFloats.ContainsKey(prop))
                            _modifiedGlobalFloats[prop] = cur;
                        Shader.SetGlobalFloat(prop, 0f);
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
            UnityEngine.Object[] found;
            try { found = UnityEngine.Object.FindObjectsOfType(compType); }
            catch { return 0; }

            for (int i = 0; i < found.Length; i++)
            {
                if (!(found[i] is Behaviour b) || b == null) continue;
                try
                {
                    int id = b.GetInstanceID();
                    if (_disabledBehaviours.ContainsKey(id))
                    {
                        if (b.enabled) b.enabled = false;
                        continue;
                    }

                    string goName = b.gameObject != null ? b.gameObject.name : b.name;
                    bool match = UnmosaicMatcher.IsMosaicName(goName) && !UnmosaicMatcher.IsProtectedBodyOrContainer(goName);
                    if (!match)
                    {
                        var matProp = b.GetType().GetProperty("material", BindingFlags.Public | BindingFlags.Instance);
                        var mat = matProp?.GetValue(b, null) as Material;
                        if (mat != null && IsMosaicMaterial(mat)) match = true;
                    }

                    if (match && b.enabled)
                    {
                        _disabledBehaviours[id] = new SavedBehaviour { Target = b, OriginalEnabled = true };
                        b.enabled = false;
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
            UnityEngine.Object[] found;
            try { found = Resources.FindObjectsOfTypeAll(targetType); }
            catch { return 0; }

            for (int i = 0; i < found.Length; i++)
            {
                var obj = found[i];
                if (obj == null) continue;
                try
                {
                    var t = obj.GetType();
                    if (!UnmosaicMatcher.IsMosaicName(t.Name) && !UnmosaicMatcher.IsMosaicName(obj.name))
                        continue;

                    int id = obj.GetInstanceID();
                    if (_disabledRenderFeatures.TryGetValue(id, out var saved))
                    {
                        if (saved.SetActiveMethod != null) saved.SetActiveMethod.Invoke(obj, new object[] { false });
                        else if (saved.ActiveProp != null && saved.ActiveProp.CanWrite) saved.ActiveProp.SetValue(obj, false, null);
                        else if (saved.ActiveField != null) saved.ActiveField.SetValue(obj, false);
                        continue;
                    }

                    var setActive = t.GetMethod("SetActive", BindingFlags.Public | BindingFlags.Instance, null, new[] { typeof(bool) }, null);
                    var isActiveProp = t.GetProperty("isActive", BindingFlags.Public | BindingFlags.Instance);
                    var activeProp = t.GetProperty("active", BindingFlags.Public | BindingFlags.Instance);
                    var activeField = t.GetField("m_Active", BindingFlags.NonPublic | BindingFlags.Instance)
                                   ?? t.GetField("active", BindingFlags.Public | BindingFlags.Instance);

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
                    else if (activeField != null && activeField.FieldType == typeof(bool))
                    {
                        if ((bool)activeField.GetValue(obj))
                        {
                            _disabledRenderFeatures[id] = new SavedRenderFeature { Target = obj, ActiveField = activeField, OriginalActive = true };
                            activeField.SetValue(obj, false);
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
                        hits += InspectObjectForBoolFlags(root.Instance, root.Instance.GetType(), BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance);
                    else if (root.StaticType != null)
                        hits += InspectObjectForBoolFlags(null, root.StaticType, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static);
                }
            }
            catch { }

            return hits;
        }

        private int InspectObjectForBoolFlags(object target, Type type, BindingFlags flags)
        {
            int hits = 0;
            if (type == null) return 0;
            int ownerHash = target != null ? System.Runtime.CompilerServices.RuntimeHelpers.GetHashCode(target) : type.GetHashCode();

            try
            {
                foreach (var f in type.GetFields(flags))
                {
                    if (f.FieldType != typeof(bool) || f.IsLiteral || f.IsInitOnly) continue;
                    int dir = UnmosaicMatcher.ClassifyCensorBoolFlag(f.Name);
                    if (dir == 0) continue;

                    bool desired = dir > 0;
                    bool cur = (bool)f.GetValue(target);
                    string key = ownerHash + ":F:" + f.Name;
                    if (cur != desired)
                    {
                        if (!_modifiedFlags.ContainsKey(key))
                            _modifiedFlags[key] = new SavedBoolFlag { Target = target, Field = f, OriginalValue = cur };
                        f.SetValue(target, desired);
                        hits++;
                        RecordSample($"Flag:{type.Name}.{f.Name}={desired}");
                    }
                }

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

        private Type ResolveUiGraphicType()
        {
            if (_uiTypeResolved) return _uiGraphicType;
            _uiTypeResolved = true;
            foreach (var asm in AppDomain.CurrentDomain.GetAssemblies())
            {
                try
                {
                    if (_uiGraphicType == null) _uiGraphicType = asm.GetType("UnityEngine.UI.Graphic", false);
                    if (_projectorType == null) _projectorType = asm.GetType("UnityEngine.Projector", false);
                    if (_decalProjectorType == null) _decalProjectorType = asm.GetType("UnityEngine.Rendering.Universal.DecalProjector", false);
                    if (_urpFeatureType == null) _urpFeatureType = asm.GetType("UnityEngine.Rendering.Universal.ScriptableRendererFeature", false);
                    if (_volumeCompType == null) _volumeCompType = asm.GetType("UnityEngine.Rendering.VolumeComponent", false);
                    if (_ppv2EffectType == null) _ppv2EffectType = asm.GetType("UnityEngine.Rendering.PostProcessing.PostProcessEffectSettings", false);
                }
                catch { }
            }
            return _uiGraphicType;
        }

        private void PruneDeadEntries()
        {
            List<int> deadR = null;
            foreach (var kv in _disabledRenderers)
                if (kv.Value.Target == null) (deadR ??= new List<int>()).Add(kv.Key);
            if (deadR != null) foreach (var id in deadR) _disabledRenderers.Remove(id);

            List<int> deadB = null;
            foreach (var kv in _disabledBehaviours)
                if (kv.Value.Target == null) (deadB ??= new List<int>()).Add(kv.Key);
            if (deadB != null) foreach (var id in deadB) _disabledBehaviours.Remove(id);

            List<int> deadF = null;
            foreach (var kv in _disabledRenderFeatures)
                if (kv.Value.Target == null) (deadF ??= new List<int>()).Add(kv.Key);
            if (deadF != null) foreach (var id in deadF) _disabledRenderFeatures.Remove(id);

            List<string> deadMf = null;
            foreach (var kv in _modifiedMatFloats)
                if (kv.Value.Target == null) (deadMf ??= new List<string>()).Add(kv.Key);
            if (deadMf != null) foreach (var k in deadMf) _modifiedMatFloats.Remove(k);

            List<string> deadMc = null;
            foreach (var kv in _modifiedMatColors)
                if (kv.Value.Target == null) (deadMc ??= new List<string>()).Add(kv.Key);
            if (deadMc != null) foreach (var k in deadMc) _modifiedMatColors.Remove(k);

            List<string> deadKw = null;
            foreach (var kv in _disabledKeywords)
                if (kv.Value.Target == null) (deadKw ??= new List<string>()).Add(kv.Key);
            if (deadKw != null) foreach (var k in deadKw) _disabledKeywords.Remove(k);
        }

        private void RecordSample(string sample)
        {
            if (_recentSamples.Count >= 16 || _recentSamples.Contains(sample)) return;
            _recentSamples.Add(sample);
        }
    }
}
