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
    /// Discovers static game managers, DontDestroyOnLoad singletons, active scene MonoBehaviours,
    /// and loaded ScriptableObjects so stat edits persist directly to game state and save files.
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

            // 1. DontDestroyOnLoad MonoBehaviours FIRST (highest probability of real GameManager / SaveManager / PlayerData!)
            foreach (var mb in GetDontDestroyOnLoadMonoBehaviours())
            {
                if (mb == null) continue;
                int iid = mb.GetInstanceID();
                if (!seenInstances.Add(iid)) continue;
                var type = mb.GetType();
                if (!includeUi && (IsUnityEngineType(type) || PresetKeywords.IsHeavyNonGameplayType(type))) continue;
                if (type.Namespace != null && type.Namespace.StartsWith("UniTrans", StringComparison.Ordinal)) continue;

                yield return new RootObjectDescriptor
                {
                    Name = $"{mb.gameObject.name}.{type.Name}",
                    RootKind = "DontDestroyOnLoad",
                    SceneName = "DontDestroyOnLoad",
                    Instance = mb
                };
            }

            // 2. Active scene MonoBehaviours (game controllers, player controllers, save managers)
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

                yield return new RootObjectDescriptor
                {
                    Name = $"{mb.gameObject.name}.{type.Name}",
                    RootKind = "Scene",
                    SceneName = sceneName,
                    Instance = mb
                };
            }

            // 3. Static classes & Singleton<T> subclasses — prioritize Save/Data/Global/Manager classes FIRST
            // so core SaveMgr/PlayerData singletons are ALWAYS scanned in the first few milliseconds!
            var highPriorityStatics = new List<RootObjectDescriptor>();
            var normalStatics = new List<RootObjectDescriptor>();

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

                    bool hasStaticFields = false;
                    try
                    {
                        var sf = t.GetFields(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static | BindingFlags.FlattenHierarchy);
                        for (int f = 0; f < sf.Length; f++)
                        {
                            if (!sf[f].IsLiteral) { hasStaticFields = true; break; }
                        }
                    }
                    catch { continue; }

                    if (hasStaticFields)
                    {
                        var desc = new RootObjectDescriptor
                        {
                            Name = t.FullName ?? t.Name,
                            RootKind = "Static",
                            SceneName = "Global",
                            StaticType = t
                        };
                        var lower = (t.FullName ?? t.Name).ToLowerInvariant();
                        if (lower.Contains("save") || lower.Contains("global") || lower.Contains("player") ||
                            lower.Contains("data") || lower.Contains("manager") || lower.Contains("mgr") ||
                            lower.Contains("game") || lower.Contains("user") || lower.Contains("wallet") ||
                            lower.Contains("bag") || lower.Contains("status"))
                        {
                            highPriorityStatics.Add(desc);
                        }
                        else
                        {
                            normalStatics.Add(desc);
                        }
                    }
                }
            }

            for (int i = 0; i < highPriorityStatics.Count; i++) yield return highPriorityStatics[i];
            for (int i = 0; i < normalStatics.Count; i++) yield return normalStatics[i];

            // 4. Loaded ScriptableObjects from game assemblies (excluding Spine/Atlas/TMP/Graphic assets!)
            ScriptableObject[] allSos;
            try { allSos = Resources.FindObjectsOfTypeAll<ScriptableObject>(); }
            catch { allSos = Array.Empty<ScriptableObject>(); }

            for (int i = 0; i < allSos.Length; i++)
            {
                var so = allSos[i];
                if (so == null) continue;
                var type = so.GetType();
                if (IsIgnoredAssembly(type.Assembly.GetName().Name ?? "")) continue;
                if (!includeUi && PresetKeywords.IsHeavyNonGameplayType(type)) continue;
                if (!seenInstances.Add(so.GetInstanceID())) continue;

                yield return new RootObjectDescriptor
                {
                    Name = string.IsNullOrEmpty(so.name) ? type.Name : $"{so.name}({type.Name})",
                    RootKind = "ScriptableObject",
                    SceneName = "Assets",
                    Instance = so
                };
            }
        }

        public bool IsAlive(object obj)
        {
            if (obj == null) return false;
            if (obj is UnityEngine.Object uo)
                return uo != null; // Uses Unity's native pointer liveness check!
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
            // No-op by default; future hook for custom UI refresh triggers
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
