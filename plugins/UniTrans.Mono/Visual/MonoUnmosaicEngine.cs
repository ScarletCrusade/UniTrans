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
        private readonly Dictionary<string, SavedMaterialFloat> _modifiedMatFloats = new Dictionary<string, SavedMaterialFloat>();
        private readonly Dictionary<string, SavedMaterialColor> _modifiedMatColors = new Dictionary<string, SavedMaterialColor>();
        private readonly Dictionary<string, SavedBoolFlag> _modifiedFlags = new Dictionary<string, SavedBoolFlag>();
        private readonly List<string> _recentSamples = new List<string>();

        private Type _uiGraphicType;
        private bool _uiTypeResolved;

        public int AffectedCount =>
            _disabledRenderers.Count +
            _disabledBehaviours.Count +
            _modifiedMatFloats.Count +
            _modifiedMatColors.Count +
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

            // 4. Scan safe unambiguous boolean mosaic/censor flags on live managers
            flagHits += SweepBooleanCensorFlags();

            int total = AffectedCount;
            if (logSummary || total != prevTotal)
            {
                _log?.Invoke($"[Unmosaic] Active sweep: total={total} (renderers={_disabledRenderers.Count}, scripts/ui={_disabledBehaviours.Count}, matProps={_modifiedMatFloats.Count + _modifiedMatColors.Count}, flags={_modifiedFlags.Count})");
            }

            var sampleObjs = new List<object>();
            for (int i = 0; i < _recentSamples.Count; i++)
                sampleObjs.Add(_recentSamples[i]);

            return new Dictionary<string, object>
            {
                ["affectedCount"] = total,
                ["newlyAffected"] = rendererHits + matHits + graphicHits + behaviourHits + flagHits,
                ["renderers"] = _disabledRenderers.Count,
                ["behaviours"] = _disabledBehaviours.Count,
                ["materials"] = _modifiedMatFloats.Count + _modifiedMatColors.Count,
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

            if (restored > 0)
                _log?.Invoke($"[Unmosaic] Disabled — cleanly restored {restored} original renderers/materials/scripts/flags.");
        }

        private static bool IsMosaicMaterial(Material mat)
        {
            if (mat == null) return false;
            if (UnmosaicMatcher.IsMosaicName(mat.name)) return true;
            if (mat.shader != null && UnmosaicMatcher.IsMosaicShaderName(mat.shader.name)) return true;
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

            // If no float parameter existed, fade the mosaic material alpha to 0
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
                    var t = asm.GetType("UnityEngine.UI.Graphic", false);
                    if (t != null) { _uiGraphicType = t; break; }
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

            List<string> deadMf = null;
            foreach (var kv in _modifiedMatFloats)
                if (kv.Value.Target == null) (deadMf ??= new List<string>()).Add(kv.Key);
            if (deadMf != null) foreach (var k in deadMf) _modifiedMatFloats.Remove(k);

            List<string> deadMc = null;
            foreach (var kv in _modifiedMatColors)
                if (kv.Value.Target == null) (deadMc ??= new List<string>()).Add(kv.Key);
            if (deadMc != null) foreach (var k in deadMc) _modifiedMatColors.Remove(k);
        }

        private void RecordSample(string sample)
        {
            if (_recentSamples.Count >= 16 || _recentSamples.Contains(sample)) return;
            _recentSamples.Add(sample);
        }
    }
}
