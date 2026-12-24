using System;
using System.Collections.Generic;
using System.Reflection;
using System.Runtime.InteropServices;
using Il2CppInterop.Runtime;
using Il2CppInterop.Runtime.InteropTypes;
using UniTrans.Core.Inspector;

namespace UniTrans.IL2CPP.Inspector
{
    /// <summary>
    /// High-speed, version-independent Unity IL2CPP Runtime Bridge leveraging BepInEx 6 Il2CppInterop.
    /// Uses single-shot native MonoBehaviour &amp; ScriptableObject queries + O(1) IL2CPP class-pointer
    /// resolution, native IntPtr cycle deduplication, and cached static-root discovery so even massive
    /// Unity 6 IL2CPP games scan in &lt; 350ms!
    /// </summary>
    public sealed class Il2CppRuntimeBridge : IRuntimeBridge, IObjectIdentityBridge
    {
        private static readonly string[] IgnoredPrefixes =
        {
            "System", "Microsoft.", "mscorlib", "netstandard", "Il2Cppmscorlib", "Il2CppSystem",
            "UnityEngine", "Unity.", "BepInEx", "0Harmony", "HarmonyX", "MonoMod",
            "Il2CppInterop", "UniTrans", "AssetRipper", "Cpp2IL", "AsmResolver", "LibCpp2IL",
            "SemanticVersioning", "Iced", "WasmDisassembler", "Gee.", "StableNameDotNet",
            "TerraFX", "Disarm", "Mono.Cecil", "OdinSerializer", "Sirenix", "UniRx",
            "spine-", "Spine", "DOTween", "Newtonsoft", "UniTask", "TextMeshPro",
            "Steamworks", "Cinemachine", "AVProVideo", "Coffee.", "Gilzoide.", "AeLa.", "I2."
        };

        private readonly Action<string> _log;
        private bool _typeCacheReady;
        private readonly Dictionary<string, Type> _gameTypesByFullName = new Dictionary<string, Type>(StringComparer.Ordinal);
        private readonly List<(RootObjectDescriptor Desc, int Tier)> _cachedStaticRoots = new List<(RootObjectDescriptor, int)>();
        private readonly Dictionary<IntPtr, Type> _klassToClrCache = new Dictionary<IntPtr, Type>();

        public Il2CppRuntimeBridge(Action<string> log = null)
        {
            _log = log;
        }

        private void EnsureTypeCache()
        {
            if (_typeCacheReady) return;
            _typeCacheReady = true;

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
                    if (t.Name.Contains("<") || t.Name.Contains("__c") || t.Name.Contains("DisplayClass") || t.Name.Contains("PrivateImplementationDetails")) continue;

                    var fullName = t.FullName ?? t.Name;
                    if (fullName.StartsWith("AeLa.", StringComparison.Ordinal) ||
                        fullName.StartsWith("Sirenix.", StringComparison.Ordinal) ||
                        fullName.StartsWith("Steamworks.", StringComparison.Ordinal) ||
                        fullName.StartsWith("RenderHeads.", StringComparison.Ordinal) ||
                        fullName.StartsWith("ES3", StringComparison.Ordinal) ||
                        fullName.StartsWith("uLipSync.", StringComparison.Ordinal) ||
                        fullName.StartsWith("Live2D.", StringComparison.Ordinal) ||
                        fullName.StartsWith("Cubism", StringComparison.Ordinal) ||
                        fullName.StartsWith("DOTween", StringComparison.Ordinal) ||
                        fullName.StartsWith("DG.", StringComparison.Ordinal) ||
                        fullName.StartsWith("Spine.", StringComparison.Ordinal) ||
                        fullName.StartsWith("TMPro.", StringComparison.Ordinal) ||
                        fullName.StartsWith("Newtonsoft.", StringComparison.Ordinal) ||
                        fullName.StartsWith("I2.", StringComparison.Ordinal))
                        continue;

                    if (!_gameTypesByFullName.ContainsKey(fullName))
                        _gameTypesByFullName[fullName] = t;

                    if (HasRealStaticData(t))
                    {
                        var desc = new RootObjectDescriptor
                        {
                            Name = fullName,
                            RootKind = "Static",
                            SceneName = "Global",
                            StaticType = t
                        };
                        _cachedStaticRoots.Add((desc, PresetKeywords.GetRootScanTier(fullName)));
                    }
                }
            }
        }

        public IEnumerable<RootObjectDescriptor> EnumerateRoots(bool includeUi)
        {
            var sw = System.Diagnostics.Stopwatch.StartNew();
            EnsureTypeCache();

            var seenIds = new HashSet<int>();
            var tier0Live = new List<RootObjectDescriptor>();
            var tier0Static = new List<RootObjectDescriptor>();
            var tier1Live = new List<RootObjectDescriptor>();
            var tier1Static = new List<RootObjectDescriptor>();
            var tier2 = new List<RootObjectDescriptor>();

            void AddLiveByTier(RootObjectDescriptor desc, int tier)
            {
                if (tier == 0) tier0Live.Add(desc);
                else if (tier == 1) tier1Live.Add(desc);
                else tier2.Add(desc);
            }

            // 1. Single-shot query for ALL loaded ScriptableObjects (PlayerDataObject, GalleryDataObject, etc.)
            var soType = Il2CppUnityHelper.ScriptableObjectType;
            if (soType != null)
            {
                CollectUnityObjects(soType, useResources: true, rootKind: "ScriptableObject", sceneName: "Assets", includeUi, seenIds, AddLiveByTier);
            }

            // 2. Single-shot query for ALL live MonoBehaviours (1 native call instead of 1,500!)
            var mbType = Il2CppUnityHelper.MonoBehaviourType;
            if (mbType != null)
            {
                var sceneName = Hooks.Il2CppTextHooks.GetActiveSceneName();
                CollectUnityObjects(mbType, useResources: false, rootKind: "Scene", sceneName: sceneName, includeUi, seenIds, AddLiveByTier);
            }

            // 3. Cached static game singletons / data holders (ONLY real game static fields, never base UnityEngine statics!)
            for (int i = 0; i < _cachedStaticRoots.Count; i++)
            {
                var (desc, tier) = _cachedStaticRoots[i];
                if (!includeUi && PresetKeywords.IsHeavyNonGameplayType(desc.StaticType)) continue;
                if (tier == 0) tier0Static.Add(desc);
                else if (tier == 1) tier1Static.Add(desc);
                else tier2.Add(desc);
            }

            _log?.Invoke($"[IL2CPP Bridge] Roots ready in {sw.ElapsedMilliseconds}ms: liveT0={tier0Live.Count}, staticT0={tier0Static.Count}, liveT1={tier1Live.Count}, staticT1={tier1Static.Count}");

            // Yield LIVE Save/Player/Global/Gallery objects FIRST, then Tier-0 statics, then Tier-1 live, then rest!
            for (int i = 0; i < tier0Live.Count; i++) yield return tier0Live[i];
            for (int i = 0; i < tier0Static.Count; i++) yield return tier0Static[i];
            for (int i = 0; i < tier1Live.Count; i++) yield return tier1Live[i];
            for (int i = 0; i < tier1Static.Count; i++) yield return tier1Static[i];
            for (int i = 0; i < tier2.Count; i++) yield return tier2[i];
        }

        private void CollectUnityObjects(
            Type baseUnityType,
            bool useResources,
            string rootKind,
            string sceneName,
            bool includeUi,
            HashSet<int> seenIds,
            Action<RootObjectDescriptor, int> addByTier)
        {
            var found = Il2CppUnityHelper.FindObjectsOfType(baseUnityType, useResources);
            for (int i = 0; i < found.Length; i++)
            {
                var uo = found[i];
                if (!(uo is Il2CppObjectBase il2) || il2.Pointer == IntPtr.Zero) continue;

                var clrType = ResolveConcreteClrType(il2.Pointer);
                if (clrType == null) continue;
                if (!includeUi && PresetKeywords.IsHeavyNonGameplayType(clrType)) continue;

                if (!Il2CppUnityHelper.IsUnityObjectAlive(uo)) continue;
                int iid = Il2CppUnityHelper.GetInstanceId(uo);
                if (!seenIds.Add(iid)) continue;

                var typed = InstantiateProxy(clrType, il2.Pointer) ?? Il2CppUnityHelper.TryCastProxy(uo, clrType);
                if (typed == null) continue;

                var objName = Il2CppUnityHelper.GetObjectName(uo);
                var fullName = clrType.FullName ?? clrType.Name;
                var desc = new RootObjectDescriptor
                {
                    Name = string.IsNullOrEmpty(objName) ? clrType.Name : $"{objName}.{clrType.Name}",
                    RootKind = rootKind,
                    SceneName = sceneName,
                    Instance = typed
                };
                addByTier(desc, PresetKeywords.GetRootScanTier($"{objName}.{fullName}"));
            }
        }

        private Type ResolveConcreteClrType(IntPtr objPtr)
        {
            try
            {
                IntPtr klass = Il2CppInterop.Runtime.IL2CPP.il2cpp_object_get_class(objPtr);
                if (klass == IntPtr.Zero) return null;
                if (_klassToClrCache.TryGetValue(klass, out var cached))
                    return cached;

                IntPtr namePtr = Il2CppInterop.Runtime.IL2CPP.il2cpp_class_get_name(klass);
                IntPtr nsPtr = Il2CppInterop.Runtime.IL2CPP.il2cpp_class_get_namespace(klass);
                string name = namePtr != IntPtr.Zero ? Marshal.PtrToStringUTF8(namePtr) : null;
                string ns = nsPtr != IntPtr.Zero ? Marshal.PtrToStringUTF8(nsPtr) : null;

                Type resolved = null;
                if (!string.IsNullOrEmpty(name))
                {
                    string full = string.IsNullOrEmpty(ns) ? name : $"{ns}.{name}";
                    _gameTypesByFullName.TryGetValue(full, out resolved);
                }

                _klassToClrCache[klass] = resolved;
                return resolved;
            }
            catch
            {
                return null;
            }
        }

        private static object InstantiateProxy(Type clrType, IntPtr pointer)
        {
            try
            {
                return Activator.CreateInstance(clrType, new object[] { pointer });
            }
            catch
            {
                return null;
            }
        }

        private static bool HasRealStaticData(Type t)
        {
            var cur = t;
            int depth = 0;
            const BindingFlags flags = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static | BindingFlags.DeclaredOnly;
            while (cur != null && cur != typeof(object) && cur != typeof(Il2CppObjectBase) && depth++ < 5)
            {
                var ns = cur.Namespace ?? string.Empty;
                if (ns.StartsWith("UnityEngine", StringComparison.Ordinal) ||
                    ns.StartsWith("Il2CppSystem", StringComparison.Ordinal) ||
                    ns.StartsWith("Il2CppInterop", StringComparison.Ordinal))
                    break;

                try
                {
                    var props = cur.GetProperties(flags);
                    for (int i = 0; i < props.Length; i++)
                    {
                        var p = props[i];
                        if (p.CanRead && p.GetIndexParameters().Length == 0 &&
                            p.PropertyType != typeof(IntPtr) && p.PropertyType != typeof(UIntPtr) &&
                            ManagedInspectorEngine.IsIl2CppFieldBackedProperty(cur, p.Name))
                        {
                            return true;
                        }
                    }
                }
                catch { break; }
                cur = cur.BaseType;
            }
            return false;
        }

        public object GetObjectIdentityKey(object obj)
        {
            if (obj is Il2CppObjectBase il2 && il2.Pointer != IntPtr.Zero)
                return il2.Pointer;
            return obj;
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
