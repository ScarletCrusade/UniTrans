using System;
using System.Collections.Generic;
using System.Reflection;
using UniTrans.Core.Inspector;

namespace UniTrans.IL2CPP.Inspector
{
    /// <summary>
    /// Version-independent Unity IL2CPP Runtime Bridge leveraging BepInEx 6 Il2CppInterop
    /// generated proxy assemblies (Assembly-CSharp, etc.), sorted by gameplay/save-data priority.
    /// </summary>
    public sealed class Il2CppRuntimeBridge : IRuntimeBridge
    {
        private static readonly string[] IgnoredPrefixes =
        {
            "System", "Microsoft.", "mscorlib", "netstandard", "Il2Cppmscorlib", "Il2CppSystem",
            "UnityEngine", "Unity.", "BepInEx", "0Harmony", "HarmonyX", "MonoMod",
            "Il2CppInterop", "UniTrans", "AssetRipper", "Cpp2IL", "AsmResolver",
            "spine-", "Spine", "DOTween", "Newtonsoft", "UniTask", "Sirenix", "TextMeshPro",
            "Steamworks", "Cinemachine"
        };

        public IEnumerable<RootObjectDescriptor> EnumerateRoots(bool includeUi)
        {
            var seenIds = new HashSet<int>();
            var mbType = Il2CppUnityHelper.MonoBehaviourType;
            var soType = Il2CppUnityHelper.ScriptableObjectType;

            var tier0 = new List<RootObjectDescriptor>();
            var tier1 = new List<RootObjectDescriptor>();
            var tier2 = new List<RootObjectDescriptor>();

            void AddByTier(RootObjectDescriptor desc, string hint)
            {
                int tier = PresetKeywords.GetRootScanTier(hint);
                if (tier == 0) tier0.Add(desc);
                else if (tier == 1) tier1.Add(desc);
                else tier2.Add(desc);
            }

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
                    if (t == null || t.IsGenericTypeDefinition || t.IsInterface || t.IsEnum) continue;
                    if (t.Name.StartsWith("<", StringComparison.Ordinal)) continue;
                    if (!includeUi && PresetKeywords.IsHeavyNonGameplayType(t)) continue;

                    // 1. Live MonoBehaviour / ScriptableObject instances
                    bool isMb = mbType != null && mbType.IsAssignableFrom(t);
                    bool isSo = soType != null && soType.IsAssignableFrom(t);
                    if (isMb || isSo)
                    {
                        var found = Il2CppUnityHelper.FindObjectsOfType(t, useResources: isSo);
                        for (int j = 0; j < found.Length; j++)
                        {
                            var uo = found[j];
                            if (!Il2CppUnityHelper.IsUnityObjectAlive(uo)) continue;
                            int iid = Il2CppUnityHelper.GetInstanceId(uo);
                            if (!seenIds.Add(iid)) continue;

                            var castObj = Il2CppUnityHelper.TryCastProxy(uo, t);
                            if (castObj == null) continue;

                            var objName = Il2CppUnityHelper.GetObjectName(uo);
                            var desc = new RootObjectDescriptor
                            {
                                Name = string.IsNullOrEmpty(objName) ? t.Name : $"{objName}.{t.Name}",
                                RootKind = isSo ? "ScriptableObject" : "Scene",
                                SceneName = isSo ? "Assets" : Hooks.Il2CppTextHooks.GetActiveSceneName(),
                                Instance = castObj
                            };
                            AddByTier(desc, $"{objName}.{t.FullName}");
                        }
                    }

                    // 2. Static properties/fields exposed by Il2CppInterop proxies (including base Singleton<T> statics)
                    if (HasStaticMembers(t))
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

            for (int i = 0; i < tier0.Count; i++) yield return tier0[i];
            for (int i = 0; i < tier1.Count; i++) yield return tier1[i];
            for (int i = 0; i < tier2.Count; i++) yield return tier2[i];
        }

        private static bool HasStaticMembers(Type t)
        {
            var cur = t;
            int depth = 0;
            const BindingFlags flags = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static | BindingFlags.DeclaredOnly;
            while (cur != null && cur != typeof(object) && depth++ < 6)
            {
                try
                {
                    var props = cur.GetProperties(flags);
                    if (props.Length > 0) return true;
                    var fields = cur.GetFields(flags);
                    for (int i = 0; i < fields.Length; i++)
                        if (!fields[i].IsLiteral) return true;
                }
                catch { break; }
                cur = cur.BaseType;
            }
            return false;
        }

        public bool IsAlive(object obj) => Il2CppUnityHelper.IsUnityObjectAlive(obj);

        public bool IsUnityEngineType(Type type)
        {
            if (type == null) return false;
            var ns = type.Namespace ?? string.Empty;
            return ns.StartsWith("UnityEngine", StringComparison.Ordinal) ||
                   ns.StartsWith("TMPro", StringComparison.Ordinal) ||
                   ns.StartsWith("Il2CppSystem", StringComparison.Ordinal);
        }

        public bool IsSpecialUnityObject(object obj)
        {
            var uoType = Il2CppUnityHelper.UnityObjectType;
            return uoType != null && obj != null && uoType.IsInstanceOfType(obj);
        }

        public void NotifyValueChanged(object rootInstance) { }

        private static bool IsIgnoredAssembly(string asmName)
        {
            for (int i = 0; i < IgnoredPrefixes.Length; i++)
            {
                if (asmName.StartsWith(IgnoredPrefixes[i], StringComparison.OrdinalIgnoreCase))
                    return true;
            }
            return false;
        }
    }
}
