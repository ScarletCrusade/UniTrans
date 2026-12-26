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

        private sealed class SavedBoolFlag
        {
            public object Target;
            public PropertyInfo Property;
            public FieldInfo Field;
            public bool OriginalValue;
        }

        private readonly IRuntimeBridge _bridge;
        private readonly Action<string> _log;

        private readonly Dictionary<int, SavedEnabledObj> _disabledRenderers = new Dictionary<int, SavedEnabledObj>();
        private readonly Dictionary<int, SavedEnabledObj> _disabledBehaviours = new Dictionary<int, SavedEnabledObj>();
        private readonly Dictionary<string, SavedMatFloat> _modifiedMatFloats = new Dictionary<string, SavedMatFloat>();
        private readonly Dictionary<string, SavedBoolFlag> _modifiedFlags = new Dictionary<string, SavedBoolFlag>();
        private readonly List<string> _recentSamples = new List<string>();

        private Type _rendererType;
        private Type _uiGraphicType;
        private bool _typesResolved;

        public int AffectedCount =>
            _disabledRenderers.Count +
            _disabledBehaviours.Count +
            _modifiedMatFloats.Count +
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

            // 4. Scan safe unambiguous boolean mosaic/censor flags
            newly += SweepBooleanCensorFlags();

            int total = AffectedCount;
            if (logSummary || total != prevTotal)
            {
                _log?.Invoke($"[IL2CPP Unmosaic] Active sweep: total={total} (renderers={_disabledRenderers.Count}, scripts/ui={_disabledBehaviours.Count}, matProps={_modifiedMatFloats.Count}, flags={_modifiedFlags.Count})");
            }

            var sampleObjs = new List<object>();
            for (int i = 0; i < _recentSamples.Count; i++)
                sampleObjs.Add(_recentSamples[i]);

            return new Dictionary<string, object>
            {
                ["affectedCount"] = total,
                ["newlyAffected"] = newly,
                ["renderers"] = _disabledRenderers.Count,
                ["behaviours"] = _disabledBehaviours.Count,
                ["materials"] = _modifiedMatFloats.Count,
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

            foreach (var kv in _modifiedFlags)
            {
                try
                {
                    if (kv.Value.Property != null && kv.Value.Property.CanWrite)
                    {
                        kv.Value.Property.SetValue(kv.Value.Target, kv.Value.OriginalValue, null);
                        restored++;
                    }
                    else if (kv.Value.Field != null)
                    {
                        kv.Value.Field.SetValue(kv.Value.Target, kv.Value.OriginalValue);
                        restored++;
                    }
                }
                catch { }
            }
            _modifiedFlags.Clear();
            _recentSamples.Clear();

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
                if (hasProp == null || getFloat == null || setFloat == null) return false;

                int matId = Il2CppUnityHelper.GetInstanceId(mat);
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
            catch { }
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

            List<string> deadM = null;
            foreach (var kv in _modifiedMatFloats)
                if (!Il2CppUnityHelper.IsUnityObjectAlive(kv.Value.Material)) (deadM ??= new List<string>()).Add(kv.Key);
            if (deadM != null) foreach (var k in deadM) _modifiedMatFloats.Remove(k);
        }

        private void RecordSample(string sample)
        {
            if (_recentSamples.Count >= 16 || _recentSamples.Contains(sample)) return;
            _recentSamples.Add(sample);
        }
    }
}
