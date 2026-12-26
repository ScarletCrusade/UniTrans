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
    public sealed class Il2CppRuntimeBridge : IRuntimeBridge, IObjectIdentityBridge, INativePrimitiveFieldBridge
    {
        private static readonly string[] IgnoredPrefixes =
        {
            "System", "Microsoft.", "mscorlib", "netstandard", "Il2Cppmscorlib", "Il2CppSystem",
            "UnityEngine", "Unity.", "BepInEx", "0Harmony", "HarmonyX", "MonoMod",
            "Il2CppInterop", "UniTrans", "AssetRipper", "Cpp2IL", "AsmResolver", "LibCpp2IL",
            "SemanticVersioning", "Iced", "WasmDisassembler", "Gee.", "StableNameDotNet",
            "TerraFX", "Disarm", "Mono.Cecil", "OdinSerializer", "Sirenix", "UniRx",
            "spine-", "Spine", "DOTween", "Newtonsoft", "UniTask", "TextMeshPro",
            "Steamworks", "com.rlabrecque", "Cinemachine", "AVProVideo", "Coffee.", "Gilzoide.",
            "AeLa.", "I2.", "AllIn1", "IngameDebugConsole", "ParticleImage", "RSG.Promise",
            "Shapes", "Unmask_Demo", "XCharts", "Live2D", "uLipSync"
        };

        private readonly Action<string> _log;
        private bool _typeCacheReady;
        private readonly Dictionary<string, Type> _gameTypesByFullName = new Dictionary<string, Type>(StringComparer.Ordinal);
        private readonly List<(RootObjectDescriptor Desc, int Tier)> _cachedStaticRoots = new List<(RootObjectDescriptor, int)>();
        private readonly Dictionary<IntPtr, Type> _klassToClrCache = new Dictionary<IntPtr, Type>();
        private readonly Dictionary<(IntPtr Klass, string Field), int> _nativeFieldOffsetCache = new Dictionary<(IntPtr, string), int>();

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
            var tier0LiveMb = new List<RootObjectDescriptor>();
            var tier0Static = new List<RootObjectDescriptor>();
            var tier1LiveMb = new List<RootObjectDescriptor>();
            var tier1Static = new List<RootObjectDescriptor>();
            var tier0So = new List<RootObjectDescriptor>();
            var tier1So = new List<RootObjectDescriptor>();
            var tier2 = new List<RootObjectDescriptor>();

            void AddMbByTier(RootObjectDescriptor desc, int tier)
            {
                if (tier == 0) tier0LiveMb.Add(desc);
                else if (tier == 1) tier1LiveMb.Add(desc);
                else tier2.Add(desc);
            }

            void AddSoByTier(RootObjectDescriptor desc, int tier)
            {
                if (tier == 0) tier0So.Add(desc);
                else if (tier == 1) tier1So.Add(desc);
                else tier2.Add(desc);
            }

            // 1. Live MonoBehaviours FIRST (single native query) — never starved by ScriptableObject asset templates!
            var mbType = Il2CppUnityHelper.MonoBehaviourType;
            if (mbType != null)
            {
                var sceneName = Hooks.Il2CppTextHooks.GetActiveSceneName();
                CollectUnityObjects(mbType, useResources: false, rootKind: "Scene", sceneName: sceneName, includeUi, seenIds, AddMbByTier);
            }

            // 2. Cached static game singletons / data holders (PlayDataManager, SaveMgr, Global, Singleton<T>...)
            for (int i = 0; i < _cachedStaticRoots.Count; i++)
            {
                var (desc, tier) = _cachedStaticRoots[i];
                if (!includeUi && PresetKeywords.IsHeavyNonGameplayType(desc.StaticType)) continue;
                if (tier == 0) tier0Static.Add(desc);
                else if (tier == 1) tier1Static.Add(desc);
                else tier2.Add(desc);
            }

            // 3. ScriptableObjects AFTER live MonoBehaviours & static singletons (some games hold live state in ScriptableObjects)
            var soType = Il2CppUnityHelper.ScriptableObjectType;
            if (soType != null)
            {
                CollectUnityObjects(soType, useResources: true, rootKind: "ScriptableObject", sceneName: "Assets", includeUi, seenIds, AddSoByTier);
            }

            _log?.Invoke($"[IL2CPP Bridge] Roots ready in {sw.ElapsedMilliseconds}ms: mbT0={tier0LiveMb.Count}, staticT0={tier0Static.Count}, soT0={tier0So.Count}, mbT1={tier1LiveMb.Count}, staticT1={tier1Static.Count}");

            // Yield LIVE MonoBehaviours & Static Singletons FIRST, then ScriptableObjects, then Tier-2!
            for (int i = 0; i < tier0LiveMb.Count; i++) yield return tier0LiveMb[i];
            for (int i = 0; i < tier0Static.Count; i++) yield return tier0Static[i];
            for (int i = 0; i < tier0So.Count; i++) yield return tier0So[i];
            for (int i = 0; i < tier1LiveMb.Count; i++) yield return tier1LiveMb[i];
            for (int i = 0; i < tier1Static.Count; i++) yield return tier1Static[i];
            for (int i = 0; i < tier1So.Count; i++) yield return tier1So[i];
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
            var collected = new List<(RootObjectDescriptor Desc, Type ClrType, int Tier)>(found.Length);
            var soTypeCounts = useResources ? new Dictionary<Type, int>() : null;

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
                if (soTypeCounts != null)
                {
                    soTypeCounts.TryGetValue(clrType, out int c);
                    soTypeCounts[clrType] = c + 1;
                }
                collected.Add((desc, clrType, PresetKeywords.GetRootScanTier($"{objName}.{fullName}")));
            }

            // Detect multi-instance static ScriptableObject catalogs (>= 8 instances of the exact same class,
            // e.g. 70 CharacterEventObject / 40 ItemDataObject / 25 GalleryDataObject) across ANY Unity game!
            for (int i = 0; i < collected.Count; i++)
            {
                var (desc, clrType, tier) = collected[i];
                if (soTypeCounts != null && soTypeCounts.TryGetValue(clrType, out int count) && count >= 8)
                {
                    var lower = (clrType.Name ?? string.Empty).ToLowerInvariant();
                    bool looksLiveState = lower.Contains("playerdata") || lower.Contains("savedata") ||
                                          lower.Contains("userdata") || lower.Contains("gamestate") ||
                                          lower.Contains("party") || lower.Contains("heroine") || lower.Contains("actor");
                    if (!looksLiveState)
                        desc.RootKind = "ScriptableObjectCatalog";
                }
                addByTier(desc, tier);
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

        public bool IsNativeFieldPointerBroken(Type declaringType, string propName, bool isStatic)
        {
            if (declaringType == null || string.IsNullOrEmpty(propName)) return false;
            try
            {
                System.Runtime.CompilerServices.RuntimeHelpers.RunClassConstructor(declaringType.TypeHandle);
                var fi = declaringType.GetField(
                    "NativeFieldInfoPtr_" + propName,
                    BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static | BindingFlags.DeclaredOnly);
                if (fi == null) return false;
                var ptr = (IntPtr)fi.GetValue(null);
                if (ptr == IntPtr.Zero) return true;
                if (!isStatic && !declaringType.IsValueType)
                {
                    int off = (int)Il2CppInterop.Runtime.IL2CPP.il2cpp_field_get_offset(ptr);
                    if (off < IntPtr.Size * 2) return true;
                }
            }
            catch { return true; }
            return false;
        }

        private bool TryResolveRuntimeFieldOffset(IntPtr objPtr, string fieldName, out int offset)
        {
            offset = -1;
            if (objPtr == IntPtr.Zero || string.IsNullOrEmpty(fieldName)) return false;
            try
            {
                IntPtr klass = Il2CppInterop.Runtime.IL2CPP.il2cpp_object_get_class(objPtr);
                if (klass == IntPtr.Zero) return false;

                var cacheKey = (klass, fieldName);
                if (_nativeFieldOffsetCache.TryGetValue(cacheKey, out int cached))
                {
                    offset = cached;
                    return offset >= IntPtr.Size * 2;
                }

                int resolved = -1;
                IntPtr cur = klass;
                int guard = 0;
                while (cur != IntPtr.Zero && guard++ < 8)
                {
                    IntPtr fieldPtr = Il2CppInterop.Runtime.IL2CPP.il2cpp_class_get_field_from_name(cur, fieldName);
                    if (fieldPtr != IntPtr.Zero)
                    {
                        int off = (int)Il2CppInterop.Runtime.IL2CPP.il2cpp_field_get_offset(fieldPtr);
                        if (off >= IntPtr.Size * 2 && off < 65536)
                        {
                            resolved = off;
                            break;
                        }
                    }
                    cur = Il2CppInterop.Runtime.IL2CPP.il2cpp_class_get_parent(cur);
                }

                _nativeFieldOffsetCache[cacheKey] = resolved;
                offset = resolved;
                return offset >= IntPtr.Size * 2;
            }
            catch
            {
                return false;
            }
        }

        public bool TryReadInstancePrimitiveField(object instance, string fieldName, Type expectedType, out object value)
        {
            value = null;
            if (!(instance is Il2CppObjectBase il2) || il2.Pointer == IntPtr.Zero || expectedType == null)
                return false;
            if (!TryResolveRuntimeFieldOffset(il2.Pointer, fieldName, out int offset))
                return false;

            try
            {
                IntPtr addr = IntPtr.Add(il2.Pointer, offset);
                Type rawType = expectedType.IsEnum ? Enum.GetUnderlyingType(expectedType) : expectedType;
                object rawVal;
                if (rawType == typeof(int)) rawVal = Marshal.ReadInt32(addr);
                else if (rawType == typeof(uint)) rawVal = unchecked((uint)Marshal.ReadInt32(addr));
                else if (rawType == typeof(long)) rawVal = Marshal.ReadInt64(addr);
                else if (rawType == typeof(ulong)) rawVal = unchecked((ulong)Marshal.ReadInt64(addr));
                else if (rawType == typeof(short)) rawVal = Marshal.ReadInt16(addr);
                else if (rawType == typeof(ushort)) rawVal = unchecked((ushort)Marshal.ReadInt16(addr));
                else if (rawType == typeof(byte)) rawVal = Marshal.ReadByte(addr);
                else if (rawType == typeof(sbyte)) rawVal = unchecked((sbyte)Marshal.ReadByte(addr));
                else if (rawType == typeof(bool)) rawVal = Marshal.ReadByte(addr) != 0;
                else if (rawType == typeof(float)) rawVal = BitConverter.Int32BitsToSingle(Marshal.ReadInt32(addr));
                else if (rawType == typeof(double)) rawVal = BitConverter.Int64BitsToDouble(Marshal.ReadInt64(addr));
                else return false;

                value = expectedType.IsEnum ? Enum.ToObject(expectedType, rawVal) : rawVal;
                return true;
            }
            catch
            {
                return false;
            }
        }

        public bool TryWriteInstancePrimitiveField(object instance, string fieldName, Type expectedType, object value)
        {
            if (!(instance is Il2CppObjectBase il2) || il2.Pointer == IntPtr.Zero || expectedType == null || value == null)
                return false;
            if (!TryResolveRuntimeFieldOffset(il2.Pointer, fieldName, out int offset))
                return false;

            try
            {
                IntPtr addr = IntPtr.Add(il2.Pointer, offset);
                Type rawType = expectedType.IsEnum ? Enum.GetUnderlyingType(expectedType) : expectedType;
                object rawVal = expectedType.IsEnum ? Convert.ChangeType(value, rawType) : value;

                if (rawType == typeof(int)) Marshal.WriteInt32(addr, Convert.ToInt32(rawVal));
                else if (rawType == typeof(uint)) Marshal.WriteInt32(addr, unchecked((int)Convert.ToUInt32(rawVal)));
                else if (rawType == typeof(long)) Marshal.WriteInt64(addr, Convert.ToInt64(rawVal));
                else if (rawType == typeof(ulong)) Marshal.WriteInt64(addr, unchecked((long)Convert.ToUInt64(rawVal)));
                else if (rawType == typeof(short)) Marshal.WriteInt16(addr, Convert.ToInt16(rawVal));
                else if (rawType == typeof(ushort)) Marshal.WriteInt16(addr, unchecked((short)Convert.ToUInt16(rawVal)));
                else if (rawType == typeof(byte)) Marshal.WriteByte(addr, Convert.ToByte(rawVal));
                else if (rawType == typeof(sbyte)) Marshal.WriteByte(addr, unchecked((byte)Convert.ToSByte(rawVal)));
                else if (rawType == typeof(bool)) Marshal.WriteByte(addr, Convert.ToBoolean(rawVal) ? (byte)1 : (byte)0);
                else if (rawType == typeof(float)) Marshal.WriteInt32(addr, BitConverter.SingleToInt32Bits(Convert.ToSingle(rawVal)));
                else if (rawType == typeof(double)) Marshal.WriteInt64(addr, BitConverter.DoubleToInt64Bits(Convert.ToDouble(rawVal)));
                else return false;

                return true;
            }
            catch
            {
                return false;
            }
        }

        public bool IsAlive(object obj) => Il2CppUnityHelper.IsUnityObjectAlive(obj);

        public bool IsUnityEngineType(Type type)
        {
            if (type == null) return false;
            var ns = type.Namespace ?? string.Empty;
            if (ns.StartsWith("Il2CppSystem.Collections", StringComparison.Ordinal))
                return false;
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
