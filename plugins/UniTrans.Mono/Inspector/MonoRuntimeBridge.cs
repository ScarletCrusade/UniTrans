using System;
using System.Collections.Generic;
using System.Reflection;
using UnityEngine;
using UnityEngine.SceneManagement;
using UniTrans.Core.Inspector;

namespace UniTrans.Mono.Inspector
{
    /// <summary>
    /// Unity Mono Runtime Bridge for ManagedInspectorEngine:
    /// Discovers static game managers (including private static Singleton&lt;T&gt;._instance base fields),
    /// DontDestroyOnLoad singletons, active scene MonoBehaviours, and loaded ScriptableObjects
    /// sorted by gameplay/save-data priority so SaveMgr/Global/PlayerData are ALWAYS scanned first!
    /// </summary>
    public sealed class MonoRuntimeBridge : IRuntimeBridge
    {
        private static readonly string[] IgnoredAssemblyPrefixes =
        {
            "mscorlib", "System", "Microsoft.", "Mono.", "UnityEngine", "Unity.",
            "UnityEditor", "BepInEx", "0Harmony", "HarmonyX", "MonoMod", "UniTrans", "netstandard",
            "spine-", "Spine", "DOTween", "Newtonsoft", "UniTask", "Sirenix", "I2.", "TextMeshPro",
            "Cinemachine", "Flexalon", "Steamworks", "com.rlabrecque", "ICSharpCode", "Excel",
            "IngameDebugConsole", "OPS."
        };

        public IEnumerable<RootObjectDescriptor> EnumerateRoots(bool includeUi)
        {
            var seenInstances = new HashSet<int>();
            var tier0 = new List<RootObjectDescriptor>(); // SaveMgr, Global, PlayerData, Wallet, Inventory...
            var tier1 = new List<RootObjectDescriptor>(); // Normal gameplay scripts & singletons
            var tier2 = new List<RootObjectDescriptor>(); // Noisy infra managers (Language, Audio, Event, UI...)

            void AddByTier(RootObjectDescriptor desc, string typeHint)
            {
                int tier = PresetKeywords.GetRootScanTier(typeHint);
                if (tier == 0) tier0.Add(desc);
                else if (tier == 1) tier1.Add(desc);
                else tier2.Add(desc);
            }

            // 1. DontDestroyOnLoad MonoBehaviours (SaveMgr, Global, PlayerData singletons live here!)
            foreach (var mb in GetDontDestroyOnLoadMonoBehaviours())
            {
                if (mb == null) continue;
                int iid = mb.GetInstanceID();
                if (!seenInstances.Add(iid)) continue;
                var type = mb.GetType();
                if (!includeUi && (IsUnityEngineType(type) || PresetKeywords.IsHeavyNonGameplayType(type))) continue;
                if (type.Namespace != null && type.Namespace.StartsWith("UniTrans", StringComparison.Ordinal)) continue;

                var desc = new RootObjectDescriptor
                {
                    Name = $"{mb.gameObject.name}.{type.Name}",
                    RootKind = "DontDestroyOnLoad",
                    SceneName = "DontDestroyOnLoad",
                    Instance = mb
                };
                AddByTier(desc, $"{mb.gameObject.name}.{type.FullName}");
            }

            // 2. Active scene MonoBehaviours
            MonoBehaviour[] allBehaviours;
            try { allBehaviours = UnityEngine.Object.FindObjectsOfType<MonoBehaviour>(); }
            catch { allBehaviours = Array.Empty<MonoBehaviour>(); }

            for (int i = 0; i < allBehaviours.Length; i++)
            {
                var mb = allBehaviours[i];
                if (mb == null) continue;
                int iid = mb.GetInstanceID();
                if (!seenInstances.Add(iid)) continue;
                var type = mb.GetType();
                if (!includeUi && (IsUnityEngineType(type) || PresetKeywords.IsHeavyNonGameplayType(type))) continue;
                if (type.Namespace != null && type.Namespace.StartsWith("UniTrans", StringComparison.Ordinal)) continue;

                string sceneName = "";
                try { sceneName = mb.gameObject.scene.name ?? ""; } catch { }

                var desc = new RootObjectDescriptor
                {
                    Name = $"{mb.gameObject.name}.{type.Name}",
                    RootKind = "Scene",
                    SceneName = sceneName,
                    Instance = mb
                };
                AddByTier(desc, $"{mb.gameObject.name}.{type.FullName}");
            }

            // 3. Static classes & Singleton<T> subclasses — walk BaseType hierarchy explicitly so
            // PRIVATE static fields on generic base classes (like TE.Singleton<SaveMgr>._instance) are NEVER missed!
            foreach (var asm in AppDomain.CurrentDomain.GetAssemblies())
            {
                var asmName = asm.GetName().Name ?? string.Empty;
                if (IsIgnoredAssembly(asmName)) continue;

                Type[] types;
                try { types = asm.GetTypes(); }
                catch (ReflectionTypeLoadException rtle) { types = rtle.Types; }
                catch { continue; }

                if (types == null) continue;
                for (int i = 0; i < types.Length; i++)
                {
                    var t = types[i];
                    if (t == null || t.IsGenericTypeDefinition || t.IsEnum || t.IsInterface) continue;
                    if (t.Name.Contains("<") || t.Name.StartsWith("Steam", StringComparison.OrdinalIgnoreCase)) continue;
                    if (!includeUi && PresetKeywords.IsHeavyNonGameplayType(t)) continue;

                    if (HasAnyNonLiteralStaticField(t))
                    {
                        var desc = new RootObjectDescriptor
                        {
                            Name = t.FullName ?? t.Name,
                            RootKind = "Static",
                            SceneName = "Global",
                            StaticType = t
                        };
                        AddByTier(desc, t.FullName ?? t.Name);
                    }
                }
            }

            // Yield highest-priority Save/Global/Player/Data roots FIRST, then normal gameplay, then noisy infra
            for (int i = 0; i < tier0.Count; i++) yield return tier0[i];
            for (int i = 0; i < tier1.Count; i++) yield return tier1[i];
            for (int i = 0; i < tier2.Count; i++) yield return tier2[i];

            // 4. Loaded ScriptableObjects from game assemblies (excluding Spine/Atlas/TMP/Graphic assets)
            ScriptableObject[] allSos;
            try { allSos = Resources.FindObjectsOfTypeAll<ScriptableObject>(); }
            catch { allSos = Array.Empty<ScriptableObject>(); }

            var soTypeCounts = new Dictionary<Type, int>();
            var validSos = new List<(ScriptableObject Obj, Type ClrType)>();
            for (int i = 0; i < allSos.Length; i++)
            {
                try
                {
                    var so = allSos[i];
                    if (so == null) continue;
                    var type = so.GetType();
                    if (IsIgnoredAssembly(type.Assembly.GetName().Name ?? "")) continue;
                    if (!includeUi && PresetKeywords.IsHeavyNonGameplayType(type)) continue;
                    if (!seenInstances.Add(so.GetInstanceID())) continue;

                    soTypeCounts.TryGetValue(type, out int c);
                    soTypeCounts[type] = c + 1;
                    validSos.Add((so, type));
                }
                catch { }
            }

            for (int i = 0; i < validSos.Count; i++)
            {
                var (so, type) = validSos[i];
                string kind = "ScriptableObject";
                if (soTypeCounts.TryGetValue(type, out int count) && count >= 8)
                {
                    var lower = (type.Name ?? string.Empty).ToLowerInvariant();
                    bool looksLiveState = lower.Contains("playerdata") || lower.Contains("savedata") ||
                                          lower.Contains("userdata") || lower.Contains("gamestate") ||
                                          lower.Contains("party") || lower.Contains("heroine") || lower.Contains("actor");
                    if (!looksLiveState)
                        kind = "ScriptableObjectCatalog";
                }

                string soName = string.Empty;
                try { soName = so.name ?? string.Empty; } catch { }

                yield return new RootObjectDescriptor
                {
                    Name = string.IsNullOrEmpty(soName) ? type.Name : $"{soName}({type.Name})",
                    RootKind = kind,
                    SceneName = "Assets",
                    Instance = so
                };
            }
        }

        private static bool HasAnyNonLiteralStaticField(Type type)
        {
            var cur = type;
            int depth = 0;
            const BindingFlags flags = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static | BindingFlags.DeclaredOnly;
            while (cur != null && cur != typeof(object) && cur != typeof(MonoBehaviour) && cur != typeof(Component) && depth++ < 6)
            {
                try
                {
                    var sf = cur.GetFields(flags);
                    for (int f = 0; f < sf.Length; f++)
                    {
                        if (!sf[f].IsLiteral) return true;
                    }
                }
                catch { break; }
                cur = cur.BaseType;
            }
            return false;
        }

        public bool IsAlive(object obj)
        {
            if (obj == null) return false;
            if (obj is UnityEngine.Object uo)
                return uo != null;
            return true;
        }

        public bool IsUnityEngineType(Type type)
        {
            if (type == null) return false;
            var ns = type.Namespace ?? string.Empty;
            return ns.StartsWith("UnityEngine", StringComparison.Ordinal) ||
                   ns.StartsWith("TMPro", StringComparison.Ordinal) ||
                   ns.StartsWith("Unity.", StringComparison.Ordinal);
        }

        public bool IsSpecialUnityObject(object obj)
        {
            return obj is UnityEngine.Object;
        }

        public void NotifyValueChanged(object rootInstance)
        {
        }

        private static IEnumerable<MonoBehaviour> GetDontDestroyOnLoadMonoBehaviours()
        {
            var results = new List<MonoBehaviour>();
            GameObject probe = null;
            try
            {
                probe = new GameObject("__UniTrans_DDOL_Probe__");
                UnityEngine.Object.DontDestroyOnLoad(probe);
                var ddolScene = probe.scene;
                var roots = ddolScene.GetRootGameObjects();
                for (int i = 0; i < roots.Length; i++)
                {
                    if (roots[i] == probe) continue;
                    var mbs = roots[i].GetComponentsInChildren<MonoBehaviour>(includeInactive: true);
                    if (mbs != null) results.AddRange(mbs);
                }
            }
            catch { }
            finally
            {
                if (probe != null)
                    UnityEngine.Object.DestroyImmediate(probe);
            }
            return results;
        }

        private static bool IsIgnoredAssembly(string asmName)
        {
            for (int i = 0; i < IgnoredAssemblyPrefixes.Length; i++)
            {
                if (asmName.StartsWith(IgnoredAssemblyPrefixes[i], StringComparison.OrdinalIgnoreCase))
                    return true;
            }
            return false;
        }
    }
}
