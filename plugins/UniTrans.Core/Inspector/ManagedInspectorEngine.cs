using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Reflection;
using System.Runtime.CompilerServices;

namespace UniTrans.Core.Inspector
{
    public sealed class RootObjectDescriptor
    {
        public string Name { get; set; }
        public string RootKind { get; set; } // "Static", "DontDestroyOnLoad", "Scene", "ScriptableObject"
        public string SceneName { get; set; }
        public Type StaticType { get; set; }
        public object Instance { get; set; }
    }

    /// <summary>
    /// Abstraction layer allowing ManagedInspectorEngine to run identically on
    /// Unity Mono, Unity IL2CPP (Il2CppInterop proxies), and standard .NET test harnesses.
    /// </summary>
    public interface IRuntimeBridge
    {
        IEnumerable<RootObjectDescriptor> EnumerateRoots(bool includeUi);
        bool IsAlive(object obj);
        bool IsUnityEngineType(Type type);
        bool IsSpecialUnityObject(object obj);
        void NotifyValueChanged(object rootInstance);
    }

    /// <summary>
    /// Optional extension for IL2CPP bridges so circular-reference deduplication tracks
    /// native object pointers (IntPtr) rather than transient C# proxy wrapper instances.
    /// </summary>
    public interface IObjectIdentityBridge
    {
        object GetObjectIdentityKey(object obj);
    }

    public enum AccessStepKind
    {
        Field,
        Property,
        ListIndex,
        DictKey,
        DuckListIndex,
        DuckDictKey,
        ObscuredUnwrap,
        ReactiveValue
    }

    public sealed class AccessStep
    {
        public AccessStepKind Kind;
        public FieldInfo Field;
        public PropertyInfo Property;
        public MethodInfo IndexGetter;
        public MethodInfo IndexSetter;
        public int ListIndex;
        public object DictKey;
        public string DisplayName;
    }

    public sealed class TrackedEntry
    {
        public string Id;
        public string Path;
        public string RootName;
        public string RootKind;
        public string SceneName;
        public string Category; // SAVE_DATA, GAME_LOGIC, UI_DISPLAY
        public int PriorityScore;
        public string SpecialKind; // "", "OBSCURED", "REACTIVE"
        public string ValueTypeName;
        public bool HasSetter;

        public Type StaticRootType;
        public WeakReference RootRef;
        public AccessStep[] Steps;

        public object InitialValue;
        public object PreviousValue;
        public object CurrentValue;

        public bool TryGetRoot(IRuntimeBridge bridge, out object rootObj)
        {
            if (StaticRootType != null)
            {
                rootObj = null;
                return true;
            }
            if (RootRef != null && RootRef.IsAlive)
            {
                rootObj = RootRef.Target;
                return rootObj != null && bridge.IsAlive(rootObj);
            }
            rootObj = null;
            return false;
        }
    }

    public sealed class FrozenEntry
    {
        public string Id;
        public string Path;
        public string TargetValueString;
        public bool UseSetter;
        public TrackedEntry Entry;
    }

    /// <summary>
    /// Core Managed Runtime Inspector, Value-Diff Scanner, Safe Writer (with ObscuredType/ACTk,
    /// UniRx ReactiveProperty, Property Setter, and recursive struct write-back), and Freeze Engine.
    /// </summary>
    public sealed class ManagedInspectorEngine
    {
        private sealed class EncryptedTypeCodec
        {
            public bool Supported;
            public Type PrimitiveType;
            public Func<object, object> Decrypt;
            public Func<object, object> Encrypt;
        }

        private static readonly Dictionary<Type, EncryptedTypeCodec> CodecCache = new Dictionary<Type, EncryptedTypeCodec>();
        private static readonly object CodecCacheLock = new object();

        private readonly IRuntimeBridge _bridge;
        private readonly IObjectIdentityBridge _identityBridge;
        private readonly Dictionary<string, TrackedEntry> _registry = new Dictionary<string, TrackedEntry>(StringComparer.Ordinal);
        private readonly Dictionary<string, FrozenEntry> _freezes = new Dictionary<string, FrozenEntry>(StringComparer.Ordinal);
        private List<TrackedEntry> _activeScanResults = new List<TrackedEntry>();
        private int _nextId = 1;

        public int FrozenCount => _freezes.Count;
        public int ActiveScanCount => _activeScanResults.Count;

        public ManagedInspectorEngine(IRuntimeBridge bridge)
        {
            _bridge = bridge ?? throw new ArgumentNullException(nameof(bridge));
            _identityBridge = bridge as IObjectIdentityBridge;
        }

        // =========================================================================
        // 1. SEMANTIC / KEYWORD / PRESET SEARCH (Time-Budgeted — Never Freezes/Times Out!)
        // =========================================================================
        public Dictionary<string, object> SearchByNameDetailed(
            string query,
            string preset,
            bool includeUi,
            bool hideConfigs = true,
            int maxResults = 150,
            int timeBudgetMs = 2500)
        {
            var matches = new List<TrackedEntry>();
            var visited = new HashSet<object>(ReferenceEqualityComparer.Instance);
            var sw = Stopwatch.StartNew();
            int nodesVisited = 0;
            bool budgetHit = false;
            const int maxNodes = 80000;
            const int maxNodesPerRoot = 4500;

            bool queryLooksNumeric = TryParseDouble(query, out var queryNum);

            foreach (var root in _bridge.EnumerateRoots(includeUi))
            {
                if (sw.ElapsedMilliseconds >= timeBudgetMs || nodesVisited >= maxNodes)
                {
                    budgetHit = true;
                    break;
                }
                if (matches.Count >= maxResults * 4) break;

                var rootType = root.StaticType ?? root.Instance?.GetType();
                if (!includeUi && PresetKeywords.IsHeavyNonGameplayType(rootType))
                    continue;
                if (hideConfigs && PresetKeywords.IsStaticConfigType(rootType))
                    continue;

                WalkRoot(root, includeUi, hideConfigs, maxDepth: 7, visited, sw, timeBudgetMs, maxNodes, maxNodesPerRoot, ref nodesVisited, ref budgetHit, entry =>
                {
                    if (hideConfigs && entry.Category == "CONFIG_TABLE") return;
                    if (!includeUi && entry.Category == "UI_DISPLAY") return;

                    bool matched = PresetKeywords.MatchesQueryOrPreset(entry.Path, query, preset, out bool matchedLeaf);
                    if (!matched && string.IsNullOrWhiteSpace(preset) && queryLooksNumeric &&
                        TryToDouble(entry.CurrentValue, out var curVal) && Math.Abs(curVal - queryNum) < 1e-3)
                    {
                        matched = true;
                        matchedLeaf = true;
                    }

                    if (matched)
                    {
                        if (matchedLeaf) entry.PriorityScore += 55;
                        if (string.Equals(preset, "flags_unlock", StringComparison.OrdinalIgnoreCase) && entry.CurrentValue is bool)
                        {
                            var leafLower = PresetKeywords.ExtractLeafName(entry.Path).ToLowerInvariant();
                            if (leafLower.Contains("unlock") || leafLower.Contains("cg") || leafLower.Contains("gallery") ||
                                leafLower.Contains("superman") || leafLower.Contains("cheat") || leafLower.Contains("debug") ||
                                leafLower.Contains("collider") || leafLower.Contains("god"))
                            {
                                entry.PriorityScore += 85;
                            }
                        }
                        matches.Add(entry);
                    }
                });
            }

            matches.Sort((a, b) =>
            {
                int cmp = b.PriorityScore.CompareTo(a.PriorityScore);
                if (cmp != 0) return cmp;
                return string.Compare(a.Path, b.Path, StringComparison.OrdinalIgnoreCase);
            });

            int totalFound = matches.Count;
            if (matches.Count > maxResults)
                matches = matches.GetRange(0, maxResults);

            var output = new List<object>(matches.Count);
            foreach (var m in matches)
            {
                RegisterEntry(m);
                output.Add(SerializeEntry(m));
            }

            return new Dictionary<string, object>
            {
                ["totalMatches"] = totalFound,
                ["returned"] = output.Count,
                ["elapsedMs"] = (int)sw.ElapsedMilliseconds,
                ["scannedNodes"] = nodesVisited,
                ["budgetHit"] = budgetHit,
                ["items"] = output
            };
        }

        public List<Dictionary<string, object>> SearchByName(string query, string preset, bool includeUi, int maxResults = 150)
        {
            var res = SearchByNameDetailed(query, preset, includeUi, hideConfigs: false, maxResults: maxResults);
            var raw = res["items"] as List<object>;
            var list = new List<Dictionary<string, object>>();
            if (raw != null)
            {
                for (int i = 0; i < raw.Count; i++)
                    if (raw[i] is Dictionary<string, object> d) list.Add(d);
            }
            return list;
        }

        // =========================================================================
        // 2. STATEFUL MANAGED VALUE-DIFF SCANNER (First Scan -> Changed/Inc/Dec)
        // =========================================================================
        public Dictionary<string, object> FirstScan(
            string mode,
            string valueStr,
            string valueMaxStr,
            string valueTypeFilter,
            bool includeUi,
            bool hideConfigs = true,
            int maxReturn = 200,
            int timeBudgetMs = 3500)
        {
            _activeScanResults.Clear();
            var visited = new HashSet<object>(ReferenceEqualityComparer.Instance);
            var sw = Stopwatch.StartNew();
            int nodesVisited = 0;
            bool budgetHit = false;
            const int maxNodes = 90000;
            const int maxNodesPerRoot = 5000;

            bool hasNum = TryParseDouble(valueStr, out var targetNum);
            bool hasMax = TryParseDouble(valueMaxStr, out var maxNum);
            string normalizedMode = (mode ?? "exact").ToLowerInvariant();
            string normalizedType = (valueTypeFilter ?? "all").ToLowerInvariant();

            foreach (var root in _bridge.EnumerateRoots(includeUi))
            {
                if (sw.ElapsedMilliseconds >= timeBudgetMs || nodesVisited >= maxNodes)
                {
                    budgetHit = true;
                    break;
                }

                var rootType = root.StaticType ?? root.Instance?.GetType();
                if (!includeUi && PresetKeywords.IsHeavyNonGameplayType(rootType))
                    continue;
                if (hideConfigs && PresetKeywords.IsStaticConfigType(rootType))
                    continue;

                WalkRoot(root, includeUi, hideConfigs, maxDepth: 7, visited, sw, timeBudgetMs, maxNodes, maxNodesPerRoot, ref nodesVisited, ref budgetHit, entry =>
                {
                    if (hideConfigs && entry.Category == "CONFIG_TABLE") return;
                    if (!includeUi && entry.Category == "UI_DISPLAY") return;
                    if (!MatchesValueTypeFilter(entry.CurrentValue, normalizedType))
                        return;

                    bool matched = false;
                    switch (normalizedMode)
                    {
                        case "unknown":
                        case "any":
                            matched = IsNumeric(entry.CurrentValue) || entry.CurrentValue is bool;
                            break;
                        case "exact":
                            matched = MatchesExact(entry.CurrentValue, valueStr, hasNum, targetNum);
                            break;
                        case "range":
                            if (hasNum && hasMax && TryToDouble(entry.CurrentValue, out var curR))
                                matched = curR >= targetNum && curR <= maxNum;
                            break;
                        case "contains":
                            if (entry.CurrentValue is string s && !string.IsNullOrEmpty(valueStr))
                                matched = s.IndexOf(valueStr, StringComparison.OrdinalIgnoreCase) >= 0;
                            break;
                        default:
                            matched = MatchesExact(entry.CurrentValue, valueStr, hasNum, targetNum);
                            break;
                    }

                    if (matched)
                    {
                        entry.InitialValue = entry.CurrentValue;
                        entry.PreviousValue = entry.CurrentValue;
                        RegisterEntry(entry);
                        _activeScanResults.Add(entry);
                    }
                });
            }

            SortScanResults();
            var payload = BuildScanPayload(maxReturn);
            payload["elapsedMs"] = (int)sw.ElapsedMilliseconds;
            payload["scannedNodes"] = nodesVisited;
            payload["budgetHit"] = budgetHit;
            return payload;
        }

        public Dictionary<string, object> NextScan(string mode, string valueStr, string valueMaxStr, int maxReturn = 200)
        {
            bool hasNum = TryParseDouble(valueStr, out var targetNum);
            bool hasMax = TryParseDouble(valueMaxStr, out var maxNum);
            string normalizedMode = (mode ?? "exact").ToLowerInvariant();

            var survivors = new List<TrackedEntry>();
            foreach (var entry in _activeScanResults)
            {
                if (!TryReadEntryValue(entry, out var currentVal))
                    continue;

                var prevVal = entry.CurrentValue;
                bool matched = false;

                switch (normalizedMode)
                {
                    case "exact":
                        matched = MatchesExact(currentVal, valueStr, hasNum, targetNum);
                        break;
                    case "changed":
                        matched = !ValuesEqual(prevVal, currentVal);
                        break;
                    case "unchanged":
                        matched = ValuesEqual(prevVal, currentVal);
                        break;
                    case "increased":
                        if (TryToDouble(prevVal, out var pInc) && TryToDouble(currentVal, out var cInc))
                            matched = cInc > pInc + 1e-6;
                        break;
                    case "decreased":
                        if (TryToDouble(prevVal, out var pDec) && TryToDouble(currentVal, out var cDec))
                            matched = cDec < pDec - 1e-6;
                        break;
                    case "increased_by":
                        if (hasNum && TryToDouble(prevVal, out var pIb) && TryToDouble(currentVal, out var cIb))
                            matched = Math.Abs((cIb - pIb) - targetNum) < 1e-3;
                        break;
                    case "decreased_by":
                        if (hasNum && TryToDouble(prevVal, out var pDb) && TryToDouble(currentVal, out var cDb))
                            matched = Math.Abs((pDb - cDb) - targetNum) < 1e-3;
                        break;
                    case "range":
                        if (hasNum && hasMax && TryToDouble(currentVal, out var cRg))
                            matched = cRg >= targetNum && cRg <= maxNum;
                        break;
                }

                if (matched)
                {
                    entry.PreviousValue = prevVal;
                    entry.CurrentValue = currentVal;
                    survivors.Add(entry);
                }
            }

            _activeScanResults = survivors;
            SortScanResults();
            return BuildScanPayload(maxReturn);
        }

        public void ResetScan()
        {
            _activeScanResults.Clear();
        }

        public List<Dictionary<string, object>> RefreshEntries(IEnumerable<string> ids)
        {
            var result = new List<Dictionary<string, object>>();
            if (ids == null) return result;
            foreach (var id in ids)
            {
                if (_registry.TryGetValue(id, out var entry) && TryReadEntryValue(entry, out var val))
                {
                    entry.PreviousValue = entry.CurrentValue;
                    entry.CurrentValue = val;
                    result.Add(SerializeEntry(entry));
                }
            }
            return result;
        }

        // =========================================================================
        // 3. SAFE VALUE WRITER (Setter + ObscuredInt + ReactiveProperty + Struct Write-Back)
        // =========================================================================
        public (bool Ok, string Error, Dictionary<string, object> Updated) WriteValue(string id, string newValueStr, bool useSetter = true)
        {
            if (!_registry.TryGetValue(id, out var entry))
                return (false, "Entry not found or expired. Please scan again.", null);

            if (!WriteEntryInternal(entry, newValueStr, useSetter, out var err))
                return (false, err, null);

            if (TryReadEntryValue(entry, out var verified))
            {
                entry.PreviousValue = entry.CurrentValue;
                entry.CurrentValue = verified;
            }
            return (true, null, SerializeEntry(entry));
        }

        public (bool Ok, string Error) SetFreeze(string id, string targetValueStr, bool enabled, bool useSetter = true)
        {
            if (!enabled)
            {
                _freezes.Remove(id);
                return (true, null);
            }

            if (!_registry.TryGetValue(id, out var entry))
                return (false, "Entry not found.");

            // Apply immediately once
            var writeRes = WriteEntryInternal(entry, targetValueStr, useSetter, out var err);
            if (!writeRes)
                return (false, err);

            _freezes[id] = new FrozenEntry
            {
                Id = id,
                Path = entry.Path,
                TargetValueString = targetValueStr,
                UseSetter = useSetter,
                Entry = entry
            };
            return (true, null);
        }

        public List<Dictionary<string, object>> GetFrozenList()
        {
            var list = new List<Dictionary<string, object>>();
            foreach (var kv in _freezes)
            {
                list.Add(new Dictionary<string, object>
                {
                    ["id"] = kv.Value.Id,
                    ["path"] = kv.Value.Path,
                    ["value"] = kv.Value.TargetValueString,
                    ["useSetter"] = kv.Value.UseSetter
                });
            }
            return list;
        }

        public void TickFreezes()
        {
            if (_freezes.Count == 0) return;
            List<string> dead = null;

            foreach (var kv in _freezes)
            {
                var f = kv.Value;
                if (!f.Entry.TryGetRoot(_bridge, out _))
                {
                    if (dead == null) dead = new List<string>();
                    dead.Add(kv.Key);
                    continue;
                }
                WriteEntryInternal(f.Entry, f.TargetValueString, f.UseSetter, out _);
            }

            if (dead != null)
            {
                foreach (var k in dead)
                    _freezes.Remove(k);
            }
        }

        // =========================================================================
        // 4. METHOD INSPECTOR & INVOKER (e.g., AddMoney, UnlockAllCG, SaveGame)
        // =========================================================================
        public List<Dictionary<string, object>> ListMethodsForEntry(string id)
        {
            var result = new List<Dictionary<string, object>>();
            if (!_registry.TryGetValue(id, out var entry)) return result;
            if (!TryResolveContainerObject(entry, out var targetObj, out var targetType)) return result;
            if (targetType == null) return result;

            var flags = BindingFlags.Public | BindingFlags.NonPublic |
                        (targetObj == null ? BindingFlags.Static : BindingFlags.Instance);
            foreach (var m in targetType.GetMethods(flags))
            {
                if (m.IsSpecialName || m.IsGenericMethod) continue;
                if (m.DeclaringType == typeof(object)) continue;
                var declNs = m.DeclaringType?.Namespace ?? string.Empty;
                if (declNs.StartsWith("Il2CppInterop", StringComparison.Ordinal) ||
                    declNs.StartsWith("UnityEngine", StringComparison.Ordinal) ||
                    declNs.StartsWith("Il2CppSystem", StringComparison.Ordinal))
                    continue;
                if (m.Name == "Finalize" || m.Name == "MemberwiseClone" || m.Name == "BoxIl2CppObject") continue;
                var ps = m.GetParameters();
                if (ps.Length > 3) continue;

                bool allPrimitive = true;
                var paramDescs = new List<object>();
                foreach (var p in ps)
                {
                    if (!IsSupportedMethodArgType(p.ParameterType))
                    {
                        allPrimitive = false;
                        break;
                    }
                    paramDescs.Add(new Dictionary<string, object>
                    {
                        ["name"] = p.Name,
                        ["type"] = p.ParameterType.Name
                    });
                }
                if (!allPrimitive) continue;

                result.Add(new Dictionary<string, object>
                {
                    ["name"] = m.Name,
                    ["returnType"] = m.ReturnType.Name,
                    ["parameters"] = paramDescs
                });
            }

            return result;
        }

        public (bool Ok, string ReturnValue, string Error) InvokeMethodOnEntry(string id, string methodName, List<object> rawArgs)
        {
            if (!_registry.TryGetValue(id, out var entry))
                return (false, null, "Entry not found.");
            if (!TryResolveContainerObject(entry, out var targetObj, out var targetType))
                return (false, null, "Target object is no longer alive.");

            var flags = BindingFlags.Public | BindingFlags.NonPublic |
                        (targetObj == null ? BindingFlags.Static : BindingFlags.Instance);
            int argCount = rawArgs?.Count ?? 0;

            MethodInfo chosen = null;
            foreach (var m in targetType.GetMethods(flags))
            {
                if (m.Name == methodName && !m.IsGenericMethod && m.GetParameters().Length == argCount)
                {
                    chosen = m;
                    break;
                }
            }

            if (chosen == null)
                return (false, null, $"Method '{methodName}' with {argCount} arguments not found on {targetType.Name}.");

            try
            {
                var ps = chosen.GetParameters();
                var converted = new object[ps.Length];
                for (int i = 0; i < ps.Length; i++)
                {
                    var raw = rawArgs[i];
                    converted[i] = ConvertValue(raw?.ToString() ?? string.Empty, ps[i].ParameterType);
                }
                var ret = chosen.Invoke(targetObj, converted);
                if (targetObj != null) _bridge.NotifyValueChanged(targetObj);
                return (true, ret == null ? "void/null" : Convert.ToString(ret, CultureInfo.InvariantCulture), null);
            }
            catch (Exception ex)
            {
                var inner = ex.InnerException ?? ex;
                return (false, null, inner.Message);
            }
        }

        // =========================================================================
        // INTERNAL OBJECT GRAPH WALKER & ACCESSORS (Singleton<T>-Aware + Time-Budgeted)
        // =========================================================================
        private void WalkRoot(
            RootObjectDescriptor root,
            bool includeUi,
            bool hideConfigs,
            int maxDepth,
            HashSet<object> visited,
            Stopwatch sw,
            int timeBudgetMs,
            int maxNodes,
            int maxNodesPerRoot,
            ref int nodesVisited,
            ref bool budgetHit,
            Action<TrackedEntry> onLeaf)
        {
            var rootType = root.StaticType ?? root.Instance?.GetType();
            if (rootType == null) return;

            int rootNodes = 0;
            bool rootCapHit = false;
            var steps = new List<AccessStep>();
            if (root.StaticType != null)
            {
                WalkMembers(root, rootType, null, root.Name, steps, 0, maxDepth, includeUi, hideConfigs, visited, sw, timeBudgetMs, maxNodes, maxNodesPerRoot, ref nodesVisited, ref rootNodes, ref budgetHit, ref rootCapHit, onLeaf);
            }
            else if (root.Instance != null && _bridge.IsAlive(root.Instance))
            {
                WalkObject(root, root.Instance, root.Name, steps, 0, maxDepth, includeUi, hideConfigs, visited, sw, timeBudgetMs, maxNodes, maxNodesPerRoot, ref nodesVisited, ref rootNodes, ref budgetHit, ref rootCapHit, onLeaf);
            }
        }

        private void WalkObject(
            RootObjectDescriptor root,
            object obj,
            string currentPath,
            List<AccessStep> steps,
            int depth,
            int maxDepth,
            bool includeUi,
            bool hideConfigs,
            HashSet<object> visited,
            Stopwatch sw,
            int timeBudgetMs,
            int maxNodes,
            int maxNodesPerRoot,
            ref int nodesVisited,
            ref int rootNodes,
            ref bool budgetHit,
            ref bool rootCapHit,
            Action<TrackedEntry> onLeaf)
        {
            if (obj == null || depth > maxDepth || budgetHit || rootCapHit) return;
            if (++rootNodes >= maxNodesPerRoot)
            {
                rootCapHit = true;
                return;
            }
            if (++nodesVisited >= maxNodes || (nodesVisited % 32 == 0 && sw.ElapsedMilliseconds >= timeBudgetMs))
            {
                budgetHit = true;
                return;
            }

            var type = obj.GetType();

            // 1. Leaf primitive / enum / string (skip giant base64 blobs > 4KB such as save thumbnails)
            if (IsLeafType(type))
            {
                if (obj is string bigStr && bigStr.Length > 4096) return;
                EmitLeaf(root, obj, type, currentPath, steps, string.Empty, onLeaf);
                return;
            }

            // Skip raw binary byte buffers (thumbnails, serialized blobs)
            if (obj is byte[] || obj is sbyte[]) return;

            // 2. Special transparent unwrap: ObscuredInt / ObscuredFloat / ACTk / TE.TEInt encrypted structs
            if (TryUnwrapObscured(obj, out var decryptedVal, out var decryptedType))
            {
                steps.Add(new AccessStep { Kind = AccessStepKind.ObscuredUnwrap, DisplayName = "(Obscured)" });
                EmitLeaf(root, decryptedVal, decryptedType, currentPath, steps, "OBSCURED", onLeaf);
                steps.RemoveAt(steps.Count - 1);
                return;
            }

            // 3. Special transparent unwrap: UniRx / R3 ReactiveProperty<T>
            if (TryUnwrapReactive(obj, out var reactiveVal, out var reactiveProp))
            {
                steps.Add(new AccessStep
                {
                    Kind = AccessStepKind.ReactiveValue,
                    Property = reactiveProp,
                    DisplayName = ".Value"
                });
                if (reactiveVal != null && IsLeafType(reactiveVal.GetType()))
                {
                    EmitLeaf(root, reactiveVal, reactiveVal.GetType(), currentPath + ".Value", steps, "REACTIVE", onLeaf);
                }
                else if (reactiveVal != null && depth < maxDepth)
                {
                    WalkObject(root, reactiveVal, currentPath + ".Value", steps, depth + 1, maxDepth, includeUi, hideConfigs, visited, sw, timeBudgetMs, maxNodes, maxNodesPerRoot, ref nodesVisited, ref rootNodes, ref budgetHit, ref rootCapHit, onLeaf);
                }
                steps.RemoveAt(steps.Count - 1);
                return;
            }

            if (depth == maxDepth) return;

            // Avoid infinite reference cycles (using native IntPtr identity on IL2CPP so wrapper re-allocation never loops!)
            if (!type.IsValueType)
            {
                var idKey = _identityBridge != null ? _identityBridge.GetObjectIdentityKey(obj) : obj;
                if (idKey != null && !visited.Add(idKey))
                    return;
            }

            // Skip Unity / Spine / Graphic / Static Config table internals unless explicitly asked
            if (!includeUi && depth > 0 && (_bridge.IsUnityEngineType(type) || PresetKeywords.IsHeavyNonGameplayType(type)))
                return;
            if (hideConfigs && PresetKeywords.IsStaticConfigType(type))
                return;

            // 4. Dictionaries (HUGE in Japanese/Chinese Unity games for flags/stats/affection/wallet!)
            if (obj is IDictionary dict)
            {
                int count = 0;
                int dictCap = hideConfigs && currentPath.ToLowerInvariant().Contains("info") ? 24 : 256;
                foreach (DictionaryEntry de in dict)
                {
                    if (budgetHit || rootCapHit || count++ >= dictCap) break;
                    if (de.Key == null) continue;
                    string keyLabel = Convert.ToString(de.Key, CultureInfo.InvariantCulture);
                    steps.Add(new AccessStep
                    {
                        Kind = AccessStepKind.DictKey,
                        DictKey = de.Key,
                        DisplayName = $"[{keyLabel}]"
                    });
                    if (de.Value != null)
                        WalkObject(root, de.Value, $"{currentPath}[{keyLabel}]", steps, depth + 1, maxDepth, includeUi, hideConfigs, visited, sw, timeBudgetMs, maxNodes, maxNodesPerRoot, ref nodesVisited, ref rootNodes, ref budgetHit, ref rootCapHit, onLeaf);
                    steps.RemoveAt(steps.Count - 1);
                }
                return;
            }

            // 5. Lists & Arrays (standard managed IList)
            if (obj is IList list)
            {
                int listCap = Math.Min(list.Count, hideConfigs && currentPath.ToLowerInvariant().Contains("info") ? 24 : 200);
                for (int i = 0; i < listCap; i++)
                {
                    if (budgetHit || rootCapHit) break;
                    object item;
                    try { item = list[i]; } catch { continue; }
                    if (item == null) continue;
                    string elemTag = FormatIndexedLabel(i, item);
                    steps.Add(new AccessStep
                    {
                        Kind = AccessStepKind.ListIndex,
                        ListIndex = i,
                        DisplayName = elemTag
                    });
                    WalkObject(root, item, $"{currentPath}{elemTag}", steps, depth + 1, maxDepth, includeUi, hideConfigs, visited, sw, timeBudgetMs, maxNodes, maxNodesPerRoot, ref nodesVisited, ref rootNodes, ref budgetHit, ref rootCapHit, onLeaf);
                    steps.RemoveAt(steps.Count - 1);
                }
                return;
            }

            // 5b. Il2CppSystem.Collections.Generic.Dictionary<K, V> (does NOT implement System.Collections.IDictionary!)
            if (TryWalkDuckDictionary(root, obj, type, currentPath, steps, depth, maxDepth, includeUi, hideConfigs, visited, sw, timeBudgetMs, maxNodes, maxNodesPerRoot, ref nodesVisited, ref rootNodes, ref budgetHit, ref rootCapHit, onLeaf))
                return;

            // 5c. Il2CppSystem.Collections.Generic.List<T> / Il2CppArrayBase<T> (does NOT implement System.Collections.IList!)
            if (TryWalkDuckList(root, obj, type, currentPath, steps, depth, maxDepth, includeUi, hideConfigs, visited, sw, timeBudgetMs, maxNodes, maxNodesPerRoot, ref nodesVisited, ref rootNodes, ref budgetHit, ref rootCapHit, onLeaf))
                return;

            // 6. Regular class / struct members
            WalkMembers(root, type, obj, currentPath, steps, depth, maxDepth, includeUi, hideConfigs, visited, sw, timeBudgetMs, maxNodes, maxNodesPerRoot, ref nodesVisited, ref rootNodes, ref budgetHit, ref rootCapHit, onLeaf);
        }

        private void WalkMembers(
            RootObjectDescriptor root,
            Type type,
            object instance,
            string currentPath,
            List<AccessStep> steps,
            int depth,
            int maxDepth,
            bool includeUi,
            bool hideConfigs,
            HashSet<object> visited,
            Stopwatch sw,
            int timeBudgetMs,
            int maxNodes,
            int maxNodesPerRoot,
            ref int nodesVisited,
            ref int rootNodes,
            ref bool budgetHit,
            ref bool rootCapHit,
            Action<TrackedEntry> onLeaf)
        {
            bool isStatic = instance == null;
            var flags = BindingFlags.Public | BindingFlags.NonPublic |
                        (isStatic ? BindingFlags.Static : BindingFlags.Instance) |
                        BindingFlags.DeclaredOnly;

            var seenFieldNames = new HashSet<string>(StringComparer.Ordinal);
            var walkType = type;
            int hierarchyCap = 0;

            // IMPORTANT: Walk BaseType EVEN FOR STATIC CLASSES so TE.Singleton<SaveMgr>._instance is ALWAYS found!
            // CRITICAL: NEVER invoke PropertyInfo.GetValue(null) on static types — lazy Singleton.Instance getters
            // can instantiate uninitialized Unity managers or hang SteamManager/Resources on the main thread!
            while (walkType != null && walkType != typeof(object) && walkType != typeof(ValueType) && hierarchyCap++ < 8)
            {
                if (budgetHit || rootCapHit || sw.ElapsedMilliseconds >= timeBudgetMs || nodesVisited >= maxNodes)
                {
                    if (sw.ElapsedMilliseconds >= timeBudgetMs || nodesVisited >= maxNodes)
                        budgetHit = true;
                    break;
                }
                if (!includeUi && (_bridge.IsUnityEngineType(walkType) || PresetKeywords.IsHeavyNonGameplayType(walkType)))
                    break;
                if (hideConfigs && PresetKeywords.IsStaticConfigType(walkType))
                    break;

                FieldInfo[] fields;
                try { fields = walkType.GetFields(flags); }
                catch { break; }

                foreach (var field in fields)
                {
                    if (budgetHit || rootCapHit) break;
                    if (++rootNodes >= maxNodesPerRoot)
                    {
                        rootCapHit = true;
                        break;
                    }
                    if (++nodesVisited % 16 == 0 && (sw.ElapsedMilliseconds >= timeBudgetMs || nodesVisited >= maxNodes))
                    {
                        budgetHit = true;
                        break;
                    }
                    if (field.IsLiteral) continue;
                    if (field.FieldType == typeof(IntPtr) || field.FieldType == typeof(UIntPtr)) continue;
                    if (IsIl2CppInternalMemberName(field.Name)) continue;
                    if (field.Name.Contains("k__BackingField") == false && field.Name.StartsWith("<")) continue;
                    if (typeof(Delegate).IsAssignableFrom(field.FieldType)) continue;
                    if (!includeUi && PresetKeywords.IsHeavyNonGameplayType(field.FieldType)) continue;
                    if (hideConfigs && PresetKeywords.IsStaticConfigType(field.FieldType)) continue;
                    if (!seenFieldNames.Add(field.Name)) continue;

                    string niceName = CleanFieldName(field.Name);
                    if (hideConfigs && IsLikelyStaticConfigMemberName(niceName)) continue;

                    object val;
                    try { val = field.GetValue(instance); }
                    catch { continue; }

                    if (val == null) continue;

                    var matchingProp = isStatic ? null : FindMatchingProperty(walkType, field.Name, niceName, false);

                    steps.Add(new AccessStep
                    {
                        Kind = AccessStepKind.Field,
                        Field = field,
                        Property = matchingProp,
                        DisplayName = niceName
                    });

                    WalkObject(root, val, $"{currentPath}.{niceName}", steps, depth + 1, maxDepth, includeUi, hideConfigs, visited, sw, timeBudgetMs, maxNodes, maxNodesPerRoot, ref nodesVisited, ref rootNodes, ref budgetHit, ref rootCapHit, onLeaf);
                    steps.RemoveAt(steps.Count - 1);
                }

                // Walk instance properties + SAFE IL2CPP field-backed static properties (backed by NativeFieldInfoPtr_<Name>).
                // Never calls arbitrary static computed getters like lazy Singleton.Instance!
                PropertyInfo[] props;
                try { props = walkType.GetProperties(flags); }
                catch { props = Array.Empty<PropertyInfo>(); }

                foreach (var prop in props)
                {
                    if (budgetHit || rootCapHit) break;
                    if (!prop.CanRead || prop.GetIndexParameters().Length > 0) continue;
                    if (prop.PropertyType == typeof(IntPtr) || prop.PropertyType == typeof(UIntPtr)) continue;
                    if (IsIl2CppInternalMemberName(prop.Name)) continue;
                    if (typeof(Delegate).IsAssignableFrom(prop.PropertyType)) continue;
                    if (!includeUi && PresetKeywords.IsHeavyNonGameplayType(prop.PropertyType)) continue;
                    if (hideConfigs && PresetKeywords.IsStaticConfigType(prop.PropertyType)) continue;

                    bool isIl2CppField = IsIl2CppFieldBackedProperty(walkType, prop.Name);
                    if (isStatic && !isIl2CppField)
                        continue;

                    if (!isIl2CppField)
                    {
                        if (seenFieldNames.Contains($"<{prop.Name}>k__BackingField") ||
                            seenFieldNames.Contains(prop.Name) ||
                            seenFieldNames.Contains("_" + char.ToLowerInvariant(prop.Name[0]) + prop.Name.Substring(1)))
                            continue;
                    }

                    if (hideConfigs && IsLikelyStaticConfigMemberName(prop.Name)) continue;

                    if (!isIl2CppField && !IsSafeAutoReadProperty(prop, false))
                        continue;

                    if (++rootNodes >= maxNodesPerRoot)
                    {
                        rootCapHit = true;
                        break;
                    }
                    if (++nodesVisited % 16 == 0 && (sw.ElapsedMilliseconds >= timeBudgetMs || nodesVisited >= maxNodes))
                    {
                        budgetHit = true;
                        break;
                    }

                    object val;
                    try { val = prop.GetValue(instance, null); }
                    catch { continue; }

                    if (val == null) continue;

                    steps.Add(new AccessStep
                    {
                        Kind = AccessStepKind.Property,
                        Property = prop,
                        DisplayName = prop.Name
                    });

                    WalkObject(root, val, $"{currentPath}.{prop.Name}", steps, depth + 1, maxDepth, includeUi, hideConfigs, visited, sw, timeBudgetMs, maxNodes, maxNodesPerRoot, ref nodesVisited, ref rootNodes, ref budgetHit, ref rootCapHit, onLeaf);
                    steps.RemoveAt(steps.Count - 1);
                }

                walkType = walkType.BaseType;
            }
        }

        private void EmitLeaf(
            RootObjectDescriptor root,
            object value,
            Type valueType,
            string path,
            List<AccessStep> steps,
            string specialKind,
            Action<TrackedEntry> onLeaf)
        {
            if (steps.Count == 0) return;

            var rootType = root.StaticType ?? root.Instance?.GetType();
            var asmName = rootType?.Assembly?.GetName()?.Name ?? string.Empty;
            var (category, score) = PresetKeywords.Classify(rootType?.FullName, asmName, path);

            // Boost obscured/reactive/DontDestroyOnLoad/ScriptableObject fields — they are overwhelmingly real game data!
            if (specialKind == "OBSCURED" || specialKind == "REACTIVE") score += 50;
            if (root.RootKind == "DontDestroyOnLoad" || root.RootKind == "Static") score += 25;
            if (root.RootKind == "ScriptableObject") score += 15;

            var lowerPath = path.ToLowerInvariant();
            if (lowerPath.Contains("firstdata") || lowerPath.Contains("goodscount") || lowerPath.Contains("currentdata") || lowerPath.Contains("playerdata"))
                score += 18;
            if (lowerPath.Contains("historydata") || lowerPath.Contains("coverdata") || lowerPath.Contains("backup"))
                score -= 20;

            var lastStep = steps[steps.Count - 1];
            bool hasSetter = (lastStep.Property != null && lastStep.Property.CanWrite) ||
                             specialKind == "REACTIVE" || specialKind == "OBSCURED";

            var entry = new TrackedEntry
            {
                Path = path,
                RootName = root.Name,
                RootKind = root.RootKind,
                SceneName = root.SceneName ?? string.Empty,
                Category = category,
                PriorityScore = score,
                SpecialKind = specialKind,
                ValueTypeName = valueType.Name,
                HasSetter = hasSetter,
                StaticRootType = root.StaticType,
                RootRef = root.Instance != null ? new WeakReference(root.Instance) : null,
                Steps = steps.ToArray(),
                CurrentValue = value,
                PreviousValue = value,
                InitialValue = value
            };

            onLeaf(entry);
        }

        private bool TryReadEntryValue(TrackedEntry entry, out object value)
        {
            value = null;
            if (!entry.TryGetRoot(_bridge, out var current))
                return false;

            for (int i = 0; i < entry.Steps.Length; i++)
            {
                var step = entry.Steps[i];
                try
                {
                    switch (step.Kind)
                    {
                        case AccessStepKind.Field:
                            current = step.Field.GetValue(current);
                            break;
                        case AccessStepKind.Property:
                            current = step.Property.GetValue(current, null);
                            break;
                        case AccessStepKind.ListIndex:
                            if (current is IList list && step.ListIndex >= 0 && step.ListIndex < list.Count)
                                current = list[step.ListIndex];
                            else
                                return false;
                            break;
                        case AccessStepKind.DictKey:
                            if (current is IDictionary dict && dict.Contains(step.DictKey))
                                current = dict[step.DictKey];
                            else
                                return false;
                            break;
                        case AccessStepKind.DuckListIndex:
                            if (current != null && step.IndexGetter != null)
                                current = step.IndexGetter.Invoke(current, new object[] { step.ListIndex });
                            else
                                return false;
                            break;
                        case AccessStepKind.DuckDictKey:
                            if (current != null && step.IndexGetter != null)
                                current = step.IndexGetter.Invoke(current, new[] { step.DictKey });
                            else
                                return false;
                            break;
                        case AccessStepKind.ObscuredUnwrap:
                            if (current != null && TryUnwrapObscured(current, out var dec, out _))
                                current = dec;
                            else
                                return false;
                            break;
                        case AccessStepKind.ReactiveValue:
                            if (current != null && step.Property != null)
                                current = step.Property.GetValue(current, null);
                            else
                                return false;
                            break;
                    }
                }
                catch
                {
                    return false;
                }
            }

            value = current;
            return true;
        }

        private bool WriteEntryInternal(TrackedEntry entry, string newValueStr, bool useSetter, out string error)
        {
            error = null;
            if (!entry.TryGetRoot(_bridge, out var rootObj))
            {
                error = "Root object is no longer alive (scene changed or unloaded).";
                return false;
            }

            var steps = entry.Steps;
            if (steps == null || steps.Length == 0)
            {
                error = "Empty reflection path.";
                return false;
            }

            // Walk down and keep the chain of intermediate objects for recursive struct write-back!
            var chain = new object[steps.Length];
            object cur = rootObj;
            for (int i = 0; i < steps.Length; i++)
            {
                chain[i] = cur;
                if (i == steps.Length - 1) break;
                var step = steps[i];
                try
                {
                    switch (step.Kind)
                    {
                        case AccessStepKind.Field: cur = step.Field.GetValue(cur); break;
                        case AccessStepKind.Property: cur = step.Property.GetValue(cur, null); break;
                        case AccessStepKind.ListIndex: cur = ((IList)cur)[step.ListIndex]; break;
                        case AccessStepKind.DictKey: cur = ((IDictionary)cur)[step.DictKey]; break;
                        case AccessStepKind.DuckListIndex: cur = step.IndexGetter.Invoke(cur, new object[] { step.ListIndex }); break;
                        case AccessStepKind.DuckDictKey: cur = step.IndexGetter.Invoke(cur, new[] { step.DictKey }); break;
                        case AccessStepKind.ReactiveValue: cur = step.Property.GetValue(cur, null); break;
                    }
                }
                catch (Exception ex)
                {
                    error = $"Failed navigating step {step.DisplayName}: {ex.Message}";
                    return false;
                }
            }

            // Determine target leaf write
            var lastIdx = steps.Length - 1;
            var lastStep = steps[lastIdx];
            var holder = chain[lastIdx];

            try
            {
                if (lastStep.Kind == AccessStepKind.ObscuredUnwrap)
                {
                    // Holder IS the ObscuredInt/ObscuredFloat struct box! Re-wrap into parent step.
                    if (holder == null)
                    {
                        error = "Obscured value container is null.";
                        return false;
                    }
                    var obscuredType = holder.GetType();
                    if (!TryWrapObscured(obscuredType, newValueStr, out var wrappedObscured))
                    {
                        error = $"Cannot encode '{newValueStr}' into {obscuredType.Name}.";
                        return false;
                    }

                    // Write wrapped struct into the step directly preceding ObscuredUnwrap
                    if (lastIdx == 0)
                    {
                        error = "Cannot write top-level obscured root directly.";
                        return false;
                    }

                    AssignStepValue(steps[lastIdx - 1], chain[lastIdx - 1], wrappedObscured, useSetter);
                    PropagateStructWriteBack(steps, chain, lastIdx - 1, useSetter);
                }
                else if (lastStep.Kind == AccessStepKind.ReactiveValue)
                {
                    var prop = lastStep.Property;
                    if (prop == null || !prop.CanWrite)
                    {
                        error = "ReactiveProperty.Value is read-only.";
                        return false;
                    }
                    var converted = ConvertValue(newValueStr, prop.PropertyType);
                    prop.SetValue(holder, converted, null);
                }
                else
                {
                    var targetType = GetStepTargetType(lastStep, holder, entry.CurrentValue);
                    var converted = ConvertValue(newValueStr, targetType);
                    AssignStepValue(lastStep, holder, converted, useSetter);
                    PropagateStructWriteBack(steps, chain, lastIdx, useSetter);
                }

                if (rootObj != null)
                    _bridge.NotifyValueChanged(rootObj);
                return true;
            }
            catch (Exception ex)
            {
                error = (ex.InnerException ?? ex).Message;
                return false;
            }
        }

        private static void AssignStepValue(AccessStep step, object holder, object newValue, bool useSetter)
        {
            switch (step.Kind)
            {
                case AccessStepKind.Field:
                    if (useSetter && step.Property != null && step.Property.CanWrite && step.Property.GetIndexParameters().Length == 0)
                    {
                        try
                        {
                            step.Property.SetValue(holder, newValue, null);
                            return;
                        }
                        catch
                        {
                            // Fall back to direct field write if setter threw or rejected
                        }
                    }
                    step.Field.SetValue(holder, newValue);
                    break;
                case AccessStepKind.Property:
                    step.Property.SetValue(holder, newValue, null);
                    break;
                case AccessStepKind.ListIndex:
                    ((IList)holder)[step.ListIndex] = newValue;
                    break;
                case AccessStepKind.DictKey:
                    ((IDictionary)holder)[step.DictKey] = newValue;
                    break;
                case AccessStepKind.DuckListIndex:
                    if (step.IndexSetter == null) throw new InvalidOperationException("List indexer is read-only.");
                    step.IndexSetter.Invoke(holder, new[] { step.ListIndex, newValue });
                    break;
                case AccessStepKind.DuckDictKey:
                    if (step.IndexSetter == null) throw new InvalidOperationException("Dictionary indexer is read-only.");
                    step.IndexSetter.Invoke(holder, new[] { step.DictKey, newValue });
                    break;
            }
        }

        private static void PropagateStructWriteBack(AccessStep[] steps, object[] chain, int modifiedStepIdx, bool useSetter)
        {
            // If holder of modifiedStepIdx is a value-type struct, write it back up the chain!
            for (int i = modifiedStepIdx; i > 0; i--)
            {
                var holder = chain[i];
                if (holder == null || !holder.GetType().IsValueType)
                    break;
                AssignStepValue(steps[i - 1], chain[i - 1], holder, useSetter);
            }
        }

        private bool TryResolveContainerObject(TrackedEntry entry, out object container, out Type containerType)
        {
            container = null;
            containerType = null;
            if (!entry.TryGetRoot(_bridge, out var cur))
                return false;

            if (cur == null)
            {
                containerType = entry.StaticRootType;
                return containerType != null;
            }

            // Walk to the parent reference object holding this leaf
            object lastRefObj = cur;
            for (int i = 0; i < entry.Steps.Length - 1; i++)
            {
                var step = entry.Steps[i];
                try
                {
                    switch (step.Kind)
                    {
                        case AccessStepKind.Field: cur = step.Field.GetValue(cur); break;
                        case AccessStepKind.Property: cur = step.Property.GetValue(cur, null); break;
                        case AccessStepKind.ListIndex: cur = ((IList)cur)[step.ListIndex]; break;
                        case AccessStepKind.DictKey: cur = ((IDictionary)cur)[step.DictKey]; break;
                        case AccessStepKind.DuckListIndex: cur = step.IndexGetter.Invoke(cur, new object[] { step.ListIndex }); break;
                        case AccessStepKind.DuckDictKey: cur = step.IndexGetter.Invoke(cur, new[] { step.DictKey }); break;
                        case AccessStepKind.ReactiveValue: cur = step.Property.GetValue(cur, null); break;
                    }
                    if (cur != null && !cur.GetType().IsValueType)
                        lastRefObj = cur;
                }
                catch { break; }
            }

            container = lastRefObj;
            containerType = lastRefObj?.GetType();
            return containerType != null;
        }

        // =========================================================================
        // UNIVERSAL ENCRYPTED-TYPE CODEC (ACTk ObscuredInt, TE.TEInt, OPS-Obfuscated SafeInt, etc.)
        // Self-verifying round-trip probe: works even when method names are obfuscated!
        // =========================================================================
        private static EncryptedTypeCodec GetOrResolveEncryptedCodec(Type type)
        {
            if (type == null || type.IsPrimitive || type.IsEnum || type == typeof(string) || type == typeof(decimal))
                return null;

            lock (CodecCacheLock)
            {
                if (CodecCache.TryGetValue(type, out var cached))
                    return cached.Supported ? cached : null;
            }

            var resolved = ProbeEncryptedCodec(type);
            lock (CodecCacheLock)
            {
                CodecCache[type] = resolved;
            }
            return resolved.Supported ? resolved : null;
        }

        private static EncryptedTypeCodec ProbeEncryptedCodec(Type type)
        {
            var unsupported = new EncryptedTypeCodec { Supported = false };
            var ns = type.Namespace ?? string.Empty;
            if (ns.StartsWith("System", StringComparison.Ordinal) ||
                ns.StartsWith("UnityEngine", StringComparison.Ordinal) ||
                ns.StartsWith("TMPro", StringComparison.Ordinal) ||
                ns.StartsWith("Mono", StringComparison.Ordinal))
                return unsupported;

            var name = type.Name;
            bool knownName = name.StartsWith("Obscured", StringComparison.Ordinal) ||
                             name.IndexOf("Encrypted", StringComparison.OrdinalIgnoreCase) >= 0 ||
                             name.IndexOf("SafeInt", StringComparison.OrdinalIgnoreCase) >= 0 ||
                             name.IndexOf("SafeFloat", StringComparison.OrdinalIgnoreCase) >= 0 ||
                             name.IndexOf("Crypto", StringComparison.OrdinalIgnoreCase) >= 0;

            // Only probe non-known types if they are structs (ValueType) — zero risk on arbitrary reference classes!
            if (!knownName && !type.IsValueType)
                return unsupported;

            try
            {
                // 1. Collect candidate decryptors: (type) -> primitive P
                var decryptors = new List<(Type PrimType, Func<object, object> Fn)>();

                var getDec = type.GetMethod("GetDecrypted", BindingFlags.Public | BindingFlags.Instance, null, Type.EmptyTypes, null);
                if (getDec != null && IsNumericOrBoolOrString(getDec.ReturnType))
                {
                    decryptors.Add((getDec.ReturnType, obj => getDec.Invoke(obj, null)));
                }

                var staticMethods = type.GetMethods(BindingFlags.Public | BindingFlags.Static);
                foreach (var m in staticMethods)
                {
                    if (!IsNumericOrBoolOrString(m.ReturnType)) continue;
                    if (m.Name != "op_Implicit" && !m.IsSpecialName) continue;
                    var ps = m.GetParameters();
                    if (ps.Length == 1 && ps[0].ParameterType == type)
                    {
                        var method = m;
                        decryptors.Add((method.ReturnType, obj => method.Invoke(null, new[] { obj })));
                    }
                }

                if (decryptors.Count == 0)
                    return unsupported;

                // 2. Collect candidate encryptors: (primitive P) -> type
                var encryptors = new List<(Type PrimType, Func<object, object> Fn)>();

                foreach (var m in staticMethods)
                {
                    if (m.ReturnType != type) continue;
                    if (m.Name != "op_Implicit" && !m.IsSpecialName) continue;
                    var ps = m.GetParameters();
                    if (ps.Length == 1 && IsNumericOrBoolOrString(ps[0].ParameterType))
                    {
                        var method = m;
                        encryptors.Add((ps[0].ParameterType, prim => method.Invoke(null, new[] { prim })));
                    }
                }

                foreach (var ctor in type.GetConstructors(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance))
                {
                    var ps = ctor.GetParameters();
                    if (ps.Length == 1 && IsNumericOrBoolOrString(ps[0].ParameterType))
                    {
                        var c = ctor;
                        encryptors.Add((ps[0].ParameterType, prim => c.Invoke(new[] { prim })));
                    }
                }

                // 3. Self-verify round-trip on two distinct test values (e.g. 300 and 12345)!
                // Guarantees 100% accuracy even on OPS-obfuscated structs like TE.TEInt with random method names!
                foreach (var enc in encryptors)
                {
                    foreach (var dec in decryptors)
                    {
                        if (enc.PrimType != dec.PrimType) continue;
                        if (VerifyRoundTrip(enc.PrimType, enc.Fn, dec.Fn))
                        {
                            return new EncryptedTypeCodec
                            {
                                Supported = true,
                                PrimitiveType = enc.PrimType,
                                Encrypt = enc.Fn,
                                Decrypt = dec.Fn
                            };
                        }
                    }
                }

                // Fallback for known ACTk Obscured types with read-only decryptor
                if (knownName && decryptors.Count > 0)
                {
                    return new EncryptedTypeCodec
                    {
                        Supported = true,
                        PrimitiveType = decryptors[0].PrimType,
                        Decrypt = decryptors[0].Fn,
                        Encrypt = encryptors.Count > 0 ? encryptors[0].Fn : null
                    };
                }
            }
            catch
            {
                // Never break scan if a custom type throws during probe
            }

            return unsupported;
        }

        private static bool VerifyRoundTrip(Type primType, Func<object, object> encrypt, Func<object, object> decrypt)
        {
            try
            {
                if (primType == typeof(int))
                {
                    var a = decrypt(encrypt(300));
                    var b = decrypt(encrypt(12345));
                    return a is int ia && ia == 300 && b is int ib && ib == 12345;
                }
                if (primType == typeof(long))
                {
                    var a = decrypt(encrypt(300L));
                    var b = decrypt(encrypt(123456789L));
                    return a is long la && la == 300L && b is long lb && lb == 123456789L;
                }
                if (primType == typeof(float))
                {
                    var a = decrypt(encrypt(12.5f));
                    var b = decrypt(encrypt(300.25f));
                    return a is float fa && Math.Abs(fa - 12.5f) < 1e-3f && b is float fb && Math.Abs(fb - 300.25f) < 1e-3f;
                }
                if (primType == typeof(double))
                {
                    var a = decrypt(encrypt(12.5d));
                    var b = decrypt(encrypt(300.25d));
                    return a is double da && Math.Abs(da - 12.5d) < 1e-5d && b is double db && Math.Abs(db - 300.25d) < 1e-5d;
                }
                if (primType == typeof(bool))
                {
                    return Equals(decrypt(encrypt(true)), true) && Equals(decrypt(encrypt(false)), false);
                }
                if (primType == typeof(string))
                {
                    return Equals(decrypt(encrypt("unitrans")), "unitrans");
                }
            }
            catch
            {
                return false;
            }
            return false;
        }

        private static bool IsNumericOrBoolOrString(Type t)
        {
            return t == typeof(int) || t == typeof(long) || t == typeof(float) || t == typeof(double) ||
                   t == typeof(short) || t == typeof(uint) || t == typeof(ulong) || t == typeof(byte) ||
                   t == typeof(decimal) || t == typeof(bool) || t == typeof(string);
        }

        public static bool TryUnwrapObscured(object obj, out object decryptedValue, out Type decryptedType)
        {
            decryptedValue = null;
            decryptedType = null;
            if (obj == null) return false;

            var codec = GetOrResolveEncryptedCodec(obj.GetType());
            if (codec == null || codec.Decrypt == null) return false;

            try
            {
                decryptedValue = codec.Decrypt(obj);
                decryptedType = codec.PrimitiveType;
                return decryptedValue != null;
            }
            catch
            {
                return false;
            }
        }

        public static bool TryWrapObscured(Type obscuredType, string rawValueStr, out object wrapped)
        {
            wrapped = null;
            var codec = GetOrResolveEncryptedCodec(obscuredType);
            if (codec == null || codec.Encrypt == null) return false;

            try
            {
                var primitive = ConvertValue(rawValueStr, codec.PrimitiveType);
                wrapped = codec.Encrypt(primitive);
                return wrapped != null;
            }
            catch
            {
                return false;
            }
        }

        public static bool TryUnwrapReactive(object obj, out object innerValue, out PropertyInfo valueProp)
        {
            innerValue = null;
            valueProp = null;
            if (obj == null) return false;
            var type = obj.GetType();
            if (type.Name.IndexOf("ReactiveProperty", StringComparison.OrdinalIgnoreCase) < 0)
                return false;

            var prop = type.GetProperty("Value", BindingFlags.Public | BindingFlags.Instance);
            if (prop == null || !prop.CanRead) return false;

            try
            {
                innerValue = prop.GetValue(obj, null);
                valueProp = prop;
                return true;
            }
            catch
            {
                return false;
            }
        }

        // =========================================================================
        // HELPERS
        // =========================================================================
        private void RegisterEntry(TrackedEntry entry)
        {
            if (string.IsNullOrEmpty(entry.Id))
                entry.Id = "e_" + (_nextId++);
            _registry[entry.Id] = entry;
        }

        private void SortScanResults()
        {
            _activeScanResults.Sort((a, b) =>
            {
                int cmp = b.PriorityScore.CompareTo(a.PriorityScore);
                if (cmp != 0) return cmp;
                return string.Compare(a.Path, b.Path, StringComparison.OrdinalIgnoreCase);
            });
        }

        private Dictionary<string, object> BuildScanPayload(int maxReturn)
        {
            int total = _activeScanResults.Count;
            int take = Math.Min(total, maxReturn);
            var items = new List<object>(take);
            for (int i = 0; i < take; i++)
                items.Add(SerializeEntry(_activeScanResults[i]));

            return new Dictionary<string, object>
            {
                ["totalMatches"] = total,
                ["returned"] = take,
                ["items"] = items
            };
        }

        private Dictionary<string, object> SerializeEntry(TrackedEntry entry)
        {
            return new Dictionary<string, object>
            {
                ["id"] = entry.Id,
                ["path"] = entry.Path,
                ["rootName"] = entry.RootName,
                ["rootKind"] = entry.RootKind,
                ["sceneName"] = entry.SceneName,
                ["category"] = entry.Category,
                ["priorityScore"] = entry.PriorityScore,
                ["specialKind"] = entry.SpecialKind,
                ["valueType"] = entry.ValueTypeName,
                ["hasSetter"] = entry.HasSetter,
                ["isFrozen"] = _freezes.ContainsKey(entry.Id),
                ["value"] = FormatValue(entry.CurrentValue),
                ["previousValue"] = FormatValue(entry.PreviousValue)
            };
        }

        private static string FormatValue(object val)
        {
            if (val == null) return "null";
            if (val is bool b) return b ? "true" : "false";
            return Convert.ToString(val, CultureInfo.InvariantCulture) ?? string.Empty;
        }

        private static Type GetStepTargetType(AccessStep step, object holder, object currentValue)
        {
            switch (step.Kind)
            {
                case AccessStepKind.Field: return step.Field.FieldType;
                case AccessStepKind.Property: return step.Property.PropertyType;
                case AccessStepKind.ListIndex:
                case AccessStepKind.DuckListIndex:
                    if (step.IndexGetter != null) return step.IndexGetter.ReturnType;
                    if (holder != null)
                    {
                        var ht = holder.GetType();
                        if (ht.IsArray) return ht.GetElementType();
                        if (ht.IsGenericType) return ht.GetGenericArguments()[0];
                    }
                    return currentValue?.GetType() ?? typeof(object);
                case AccessStepKind.DictKey:
                case AccessStepKind.DuckDictKey:
                    if (step.IndexGetter != null) return step.IndexGetter.ReturnType;
                    if (holder != null && holder.GetType().IsGenericType)
                    {
                        var args = holder.GetType().GetGenericArguments();
                        if (args.Length == 2) return args[1];
                    }
                    return currentValue?.GetType() ?? typeof(object);
                default:
                    return currentValue?.GetType() ?? typeof(object);
            }
        }

        public static object ConvertValue(string str, Type targetType)
        {
            if (targetType == typeof(string)) return str;
            if (targetType == typeof(bool))
            {
                if (str == "1") return true;
                if (str == "0") return false;
                return bool.Parse(str);
            }
            if (targetType.IsEnum) return Enum.Parse(targetType, str, ignoreCase: true);
            if (targetType == typeof(int)) return (int)Math.Round(double.Parse(str, CultureInfo.InvariantCulture));
            if (targetType == typeof(long)) return (long)Math.Round(double.Parse(str, CultureInfo.InvariantCulture));
            if (targetType == typeof(short)) return (short)Math.Round(double.Parse(str, CultureInfo.InvariantCulture));
            if (targetType == typeof(byte)) return (byte)Math.Round(double.Parse(str, CultureInfo.InvariantCulture));
            if (targetType == typeof(uint)) return (uint)Math.Round(double.Parse(str, CultureInfo.InvariantCulture));
            if (targetType == typeof(float)) return float.Parse(str, CultureInfo.InvariantCulture);
            if (targetType == typeof(double)) return double.Parse(str, CultureInfo.InvariantCulture);
            if (targetType == typeof(decimal)) return decimal.Parse(str, CultureInfo.InvariantCulture);
            return Convert.ChangeType(str, targetType, CultureInfo.InvariantCulture);
        }

        private static bool IsLeafType(Type t)
        {
            if (t == typeof(IntPtr) || t == typeof(UIntPtr)) return false;
            return t.IsPrimitive || t == typeof(decimal) || t == typeof(string) || t.IsEnum;
        }

        public static bool IsIl2CppFieldBackedProperty(Type declaringType, string propName)
        {
            if (declaringType == null || string.IsNullOrEmpty(propName)) return false;
            try
            {
                return declaringType.GetField(
                    "NativeFieldInfoPtr_" + propName,
                    BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static | BindingFlags.DeclaredOnly) != null;
            }
            catch { return false; }
        }

        private static bool IsIl2CppInternalMemberName(string name)
        {
            if (string.IsNullOrEmpty(name)) return true;
            return name.StartsWith("NativeFieldInfoPtr_", StringComparison.Ordinal) ||
                   name.StartsWith("NativeMethodInfoPtr_", StringComparison.Ordinal) ||
                   name.StartsWith("Il2CppClassPointer", StringComparison.Ordinal) ||
                   name == "Pointer" || name == "ObjectClass" || name == "WasCollected" || name == "m_CachedPtr";
        }

        private bool TryWalkDuckDictionary(
            RootObjectDescriptor root,
            object obj,
            Type type,
            string currentPath,
            List<AccessStep> steps,
            int depth,
            int maxDepth,
            bool includeUi,
            bool hideConfigs,
            HashSet<object> visited,
            Stopwatch sw,
            int timeBudgetMs,
            int maxNodes,
            int maxNodesPerRoot,
            ref int nodesVisited,
            ref int rootNodes,
            ref bool budgetHit,
            ref bool rootCapHit,
            Action<TrackedEntry> onLeaf)
        {
            var full = type.FullName ?? string.Empty;
            if (!type.IsGenericType || full.IndexOf("Dictionary`2", StringComparison.Ordinal) < 0)
                return false;

            var genArgs = type.GetGenericArguments();
            if (genArgs.Length != 2) return false;

            var getItem = type.GetMethod("get_Item", BindingFlags.Public | BindingFlags.Instance, null, new[] { genArgs[0] }, null);
            var setItem = type.GetMethod("set_Item", BindingFlags.Public | BindingFlags.Instance, null, new[] { genArgs[0], genArgs[1] }, null);
            var getEnum = type.GetMethod("GetEnumerator", BindingFlags.Public | BindingFlags.Instance, null, Type.EmptyTypes, null);
            if (getItem == null || getEnum == null) return false;

            try
            {
                var enumerator = getEnum.Invoke(obj, null);
                if (enumerator == null) return true;
                var enumType = enumerator.GetType();
                var moveNext = enumType.GetMethod("MoveNext", BindingFlags.Public | BindingFlags.Instance);
                var currentProp = enumType.GetProperty("Current", BindingFlags.Public | BindingFlags.Instance);
                if (moveNext == null || currentProp == null) return true;

                int count = 0;
                int dictCap = hideConfigs && currentPath.ToLowerInvariant().Contains("info") ? 24 : 200;
                PropertyInfo keyProp = null;
                PropertyInfo valProp = null;

                while (!budgetHit && !rootCapHit && count++ < dictCap && (bool)moveNext.Invoke(enumerator, null))
                {
                    var kv = currentProp.GetValue(enumerator, null);
                    if (kv == null) continue;
                    if (keyProp == null)
                    {
                        var kvt = kv.GetType();
                        keyProp = kvt.GetProperty("Key", BindingFlags.Public | BindingFlags.Instance) ?? kvt.GetProperty("key", BindingFlags.Public | BindingFlags.Instance);
                        valProp = kvt.GetProperty("Value", BindingFlags.Public | BindingFlags.Instance) ?? kvt.GetProperty("value", BindingFlags.Public | BindingFlags.Instance);
                        if (keyProp == null || valProp == null) break;
                    }
                    var k = keyProp.GetValue(kv, null);
                    var v = valProp.GetValue(kv, null);
                    if (k == null || v == null) continue;

                    string keyLabel = Convert.ToString(k, CultureInfo.InvariantCulture);
                    steps.Add(new AccessStep
                    {
                        Kind = AccessStepKind.DuckDictKey,
                        DictKey = k,
                        IndexGetter = getItem,
                        IndexSetter = setItem,
                        DisplayName = $"[{keyLabel}]"
                    });
                    WalkObject(root, v, $"{currentPath}[{keyLabel}]", steps, depth + 1, maxDepth, includeUi, hideConfigs, visited, sw, timeBudgetMs, maxNodes, maxNodesPerRoot, ref nodesVisited, ref rootNodes, ref budgetHit, ref rootCapHit, onLeaf);
                    steps.RemoveAt(steps.Count - 1);
                }
            }
            catch { }
            return true;
        }

        private bool TryWalkDuckList(
            RootObjectDescriptor root,
            object obj,
            Type type,
            string currentPath,
            List<AccessStep> steps,
            int depth,
            int maxDepth,
            bool includeUi,
            bool hideConfigs,
            HashSet<object> visited,
            Stopwatch sw,
            int timeBudgetMs,
            int maxNodes,
            int maxNodesPerRoot,
            ref int nodesVisited,
            ref int rootNodes,
            ref bool budgetHit,
            ref bool rootCapHit,
            Action<TrackedEntry> onLeaf)
        {
            var full = type.FullName ?? string.Empty;
            bool isIl2CppList = full.StartsWith("Il2CppSystem.Collections.Generic.List`1", StringComparison.Ordinal) ||
                                full.StartsWith("Il2CppInterop.Runtime.InteropTypes.Arrays.Il2Cpp", StringComparison.Ordinal);
            if (!isIl2CppList) return false;

            var countProp = type.GetProperty("Count", BindingFlags.Public | BindingFlags.Instance)
                            ?? type.GetProperty("Length", BindingFlags.Public | BindingFlags.Instance);
            var getItem = type.GetMethod("get_Item", BindingFlags.Public | BindingFlags.Instance, null, new[] { typeof(int) }, null);
            if (countProp == null || getItem == null) return false;

            var setItem = type.GetMethod("set_Item", BindingFlags.Public | BindingFlags.Instance, null, new[] { typeof(int), getItem.ReturnType }, null);

            int total;
            try { total = Convert.ToInt32(countProp.GetValue(obj, null)); }
            catch { return true; }

            // Skip raw byte/char arrays
            if (getItem.ReturnType == typeof(byte) || getItem.ReturnType == typeof(sbyte)) return true;

            int listCap = Math.Min(total, hideConfigs && currentPath.ToLowerInvariant().Contains("info") ? 24 : 160);
            for (int i = 0; i < listCap; i++)
            {
                if (budgetHit || rootCapHit) break;
                object item;
                try { item = getItem.Invoke(obj, new object[] { i }); }
                catch { continue; }
                if (item == null) continue;

                string elemTag = FormatIndexedLabel(i, item);
                steps.Add(new AccessStep
                {
                    Kind = AccessStepKind.DuckListIndex,
                    ListIndex = i,
                    IndexGetter = getItem,
                    IndexSetter = setItem,
                    DisplayName = elemTag
                });
                WalkObject(root, item, $"{currentPath}{elemTag}", steps, depth + 1, maxDepth, includeUi, hideConfigs, visited, sw, timeBudgetMs, maxNodes, maxNodesPerRoot, ref nodesVisited, ref rootNodes, ref budgetHit, ref rootCapHit, onLeaf);
                steps.RemoveAt(steps.Count - 1);
            }
            return true;
        }

        private static readonly string[] ElementLabelCandidates = { "m_key", "key", "Key", "m_name", "m_id", "id", "Id", "Name" };

        private static string FormatIndexedLabel(int index, object item)
        {
            if (item == null) return $"[{index}]";
            var t = item.GetType();
            if (t.IsPrimitive || t == typeof(string) || t.IsEnum) return $"[{index}]";

            try
            {
                const BindingFlags flags = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance;
                for (int i = 0; i < ElementLabelCandidates.Length; i++)
                {
                    var cname = ElementLabelCandidates[i];
                    object raw = null;
                    var p = t.GetProperty(cname, flags);
                    if (p != null && p.CanRead && p.PropertyType == typeof(string) && p.GetIndexParameters().Length == 0)
                    {
                        try { raw = p.GetValue(item, null); } catch { }
                    }
                    else
                    {
                        var f = t.GetField(cname, flags);
                        if (f != null && f.FieldType == typeof(string))
                        {
                            try { raw = f.GetValue(item); } catch { }
                        }
                    }

                    if (raw is string s && !string.IsNullOrWhiteSpace(s) && s.Length <= 36)
                    {
                        var clean = s.Replace("[", "").Replace("]", "").Replace(".", "_").Trim();
                        if (clean.Length > 0)
                            return $"[{index}:{clean}]";
                    }
                }
            }
            catch { }
            return $"[{index}]";
        }

        private static bool IsSupportedMethodArgType(Type t)
        {
            return t == typeof(int) || t == typeof(float) || t == typeof(double) ||
                   t == typeof(long) || t == typeof(bool) || t == typeof(string);
        }

        private static bool IsSafeAutoReadProperty(PropertyInfo prop, bool isStatic)
        {
            if (!prop.CanRead) return false;
            var pt = prop.PropertyType;

            // Allow read-only Singleton/Data accessor properties (e.g. SaveManager.Instance, GameData.Current, PlayerData)
            var lowerName = prop.Name.ToLowerInvariant();
            if (!pt.IsPrimitive && pt != typeof(string))
            {
                if (lowerName == "instance" || lowerName == "i" || lowerName == "current" ||
                    lowerName == "data" || lowerName == "savedata" || lowerName == "playerdata" ||
                    lowerName == "userdata" || lowerName == "gamedata" || lowerName == "archive" ||
                    lowerName == "player" || lowerName == "status" || lowerName == "bag" ||
                    lowerName == "inventory" || lowerName == "wallet")
                {
                    return !PresetKeywords.IsHeavyNonGameplayType(pt);
                }
            }

            if (!prop.CanWrite) return false;
            if (IsLeafType(pt)) return true;
            if (pt.Name.StartsWith("Obscured", StringComparison.Ordinal)) return true;
            if (pt.Name.IndexOf("ReactiveProperty", StringComparison.OrdinalIgnoreCase) >= 0) return true;
            var declName = prop.DeclaringType?.BaseType?.FullName ?? string.Empty;
            if (declName.IndexOf("Il2Cpp", StringComparison.OrdinalIgnoreCase) >= 0)
                return true;
            return false;
        }

        private static bool IsLikelyStaticConfigMemberName(string name)
        {
            if (string.IsNullOrEmpty(name)) return false;
            var lower = name.ToLowerInvariant();
            return lower.StartsWith("config_") || lower.EndsWith("cginfo") || lower.EndsWith("configinfo") ||
                   lower.EndsWith("newsinfo") || lower.EndsWith("tabledata") || lower.Contains("masterdata") ||
                   lower.Contains("atlas") || lower.Contains("skeleton");
        }

        private static string CleanFieldName(string rawName)
        {
            if (rawName.StartsWith("<") && rawName.EndsWith(">k__BackingField"))
                return rawName.Substring(1, rawName.Length - ">k__BackingField".Length - 1);
            return rawName;
        }

        private static PropertyInfo FindMatchingProperty(Type type, string rawFieldName, string cleanName, bool isStatic)
        {
            var flags = BindingFlags.Public | BindingFlags.NonPublic |
                        (isStatic ? BindingFlags.Static : BindingFlags.Instance);

            var candidates = new List<string> { cleanName };
            if (cleanName.StartsWith("m_", StringComparison.Ordinal) && cleanName.Length > 2)
                candidates.Add(cleanName.Substring(2));
            if (cleanName.StartsWith("_", StringComparison.Ordinal) && cleanName.Length > 1)
                candidates.Add(cleanName.Substring(1));

            for (int i = 0; i < candidates.Count; i++)
            {
                var c = candidates[i];
                var p = type.GetProperty(c, flags);
                if (p != null && p.CanWrite) return p;
                if (c.Length > 0 && char.IsLower(c[0]))
                {
                    var pascal = char.ToUpperInvariant(c[0]) + c.Substring(1);
                    p = type.GetProperty(pascal, flags);
                    if (p != null && p.CanWrite) return p;
                }
            }
            return null;
        }

        private static bool IsNumeric(object val)
        {
            return val is int || val is long || val is float || val is double ||
                   val is short || val is byte || val is uint || val is ulong ||
                   val is sbyte || val is ushort || val is decimal;
        }

        private static bool TryToDouble(object val, out double d)
        {
            if (val != null && IsNumeric(val))
            {
                d = Convert.ToDouble(val, CultureInfo.InvariantCulture);
                return !double.IsNaN(d) && !double.IsInfinity(d);
            }
            d = 0d;
            return false;
        }

        private static bool TryParseDouble(string s, out double d)
        {
            if (string.IsNullOrWhiteSpace(s)) { d = 0d; return false; }
            return double.TryParse(s.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out d);
        }

        private static bool MatchesValueTypeFilter(object val, string filter)
        {
            if (val == null) return false;
            switch (filter)
            {
                case "int": return val is int || val is long || val is short || val is byte || val is uint;
                case "float": return val is float || val is double || val is decimal;
                case "bool": return val is bool;
                case "string": return val is string;
                case "numeric": return IsNumeric(val);
                default: return IsNumeric(val) || val is bool || val is string;
            }
        }

        private static bool MatchesExact(object val, string valueStr, bool hasNum, double targetNum)
        {
            if (val == null) return false;
            if (hasNum && TryToDouble(val, out var curNum))
                return Math.Abs(curNum - targetNum) < 1e-3;
            if (val is bool b && bool.TryParse(valueStr, out var tb))
                return b == tb;
            return string.Equals(FormatValue(val), valueStr?.Trim(), StringComparison.OrdinalIgnoreCase);
        }

        private static bool ValuesEqual(object a, object b)
        {
            if (ReferenceEquals(a, b)) return true;
            if (a == null || b == null) return false;
            if (TryToDouble(a, out var da) && TryToDouble(b, out var db))
                return Math.Abs(da - db) < 1e-5;
            return Equals(a, b);
        }

        private sealed class ReferenceEqualityComparer : IEqualityComparer<object>
        {
            public static readonly ReferenceEqualityComparer Instance = new ReferenceEqualityComparer();
            public new bool Equals(object x, object y)
            {
                if (x is IntPtr px && y is IntPtr py) return px == py;
                return ReferenceEquals(x, y);
            }
            public int GetHashCode(object obj)
            {
                if (obj is IntPtr p) return p.GetHashCode();
                return RuntimeHelpers.GetHashCode(obj);
            }
        }
    }
}
