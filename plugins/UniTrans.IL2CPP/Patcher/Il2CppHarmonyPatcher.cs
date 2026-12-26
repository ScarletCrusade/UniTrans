using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Reflection;
using System.Threading;
using HarmonyLib;
using UniTrans.Core.Patcher;
using UniTrans.IL2CPP.Inspector;

namespace UniTrans.IL2CPP.Patcher
{
    /// <summary>
    /// Live Harmony Runtime Method Patcher &amp; Universal Time.timeScale Speedhack for Unity IL2CPP.
    /// Hooks compiled IL2CPP methods directly in RAM via BepInEx 6 HarmonyX without modifying any game files!
    /// </summary>
    public sealed class Il2CppHarmonyPatcher
    {
        private static readonly ConcurrentDictionary<MethodBase, HarmonyPatchRule> ActiveRulesByMethod =
            new ConcurrentDictionary<MethodBase, HarmonyPatchRule>();

        private readonly Harmony _cheatHarmony;
        private readonly Action<string> _log;
        private readonly Dictionary<string, (MethodInfo Target, MethodInfo PatchMethod, bool IsPostfix, HarmonyPatchRule Rule)> _applied =
            new Dictionary<string, (MethodInfo, MethodInfo, bool, HarmonyPatchRule)>(StringComparer.Ordinal);

        private PropertyInfo _timeScaleProp;
        private bool _timeResolved;

        public float TargetTimeScale { get; private set; } = 1.0f;
        public int ActivePatchCount => _applied.Count;

        public Il2CppHarmonyPatcher(Action<string> log = null)
        {
            _cheatHarmony = new Harmony("com.unitrans.studio.il2cpp.cheats");
            _log = log;
        }

        private static bool IsIgnoredGameAssembly(string asmName)
        {
            if (string.IsNullOrEmpty(asmName)) return true;
            string[] prefixes =
            {
                "System", "Microsoft.", "mscorlib", "netstandard", "Il2Cppmscorlib", "Il2CppSystem",
                "UnityEngine", "Unity.", "BepInEx", "0Harmony", "HarmonyX", "MonoMod",
                "Il2CppInterop", "UniTrans", "AssetRipper", "Cpp2IL", "AsmResolver", "LibCpp2IL",
                "SemanticVersioning", "Iced", "WasmDisassembler", "Gee.", "StableNameDotNet",
                "TerraFX", "Disarm", "Mono.Cecil", "OdinSerializer", "Sirenix", "UniRx",
                "spine-", "Spine", "DOTween", "Newtonsoft", "UniTask", "TextMeshPro",
                "Steamworks", "com.rlabrecque", "Cinemachine", "AVProVideo", "Coffee.", "Gilzoide.",
                "AeLa.", "I2.", "MemoryPack", "Live2D", "uLipSync"
            };
            for (int i = 0; i < prefixes.Length; i++)
                if (asmName.StartsWith(prefixes[i], StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }

        private void EnsureTimeProperty()
        {
            if (_timeResolved) return;
            _timeResolved = true;
            try
            {
                var timeType = Il2CppTypeLookup.Find("UnityEngine.Time");
                _timeScaleProp = timeType?.GetProperty("timeScale", BindingFlags.Public | BindingFlags.Static);
            }
            catch { }
        }

        public void SetTimeScale(float scale)
        {
            if (scale < 0.1f) scale = 0.1f;
            if (scale > 20f) scale = 20f;
            TargetTimeScale = scale;
            EnsureTimeProperty();
            try
            {
                if (_timeScaleProp != null && _timeScaleProp.CanWrite)
                    _timeScaleProp.SetValue(null, scale);
            }
            catch { }
            _log?.Invoke($"[IL2CPP Cheat] Time.timeScale set to {scale:0.##}x");
        }

        public void TickSpeedhack()
        {
            if (Math.Abs(TargetTimeScale - 1.0f) < 0.001f) return;
            EnsureTimeProperty();
            if (_timeScaleProp == null || !_timeScaleProp.CanRead || !_timeScaleProp.CanWrite) return;
            try
            {
                float cur = Convert.ToSingle(_timeScaleProp.GetValue(null));
                if (cur > 0.001f && Math.Abs(cur - TargetTimeScale) > 0.01f)
                    _timeScaleProp.SetValue(null, TargetTimeScale);
            }
            catch { }
        }

        public Dictionary<string, object> SearchMethods(string query, string preset, int maxResults = 120)
        {
            var entries = MethodCatalog.SearchMethods(query, preset, maxResults, IsIgnoredGameAssembly, out var elapsedMs);
            var outMethods = new List<object>(entries.Count);
            for (int i = 0; i < entries.Count; i++)
            {
                _applied.TryGetValue(entries[i].MethodKey, out var active);
                outMethods.Add(entries[i].ToDict(active.Rule));
            }
            return new Dictionary<string, object>
            {
                ["methods"] = outMethods,
                ["activePatches"] = GetActivePatchList(),
                ["timeScale"] = TargetTimeScale,
                ["elapsedMs"] = elapsedMs
            };
        }

        public List<object> GetActivePatchList()
        {
            var list = new List<object>(_applied.Count);
            foreach (var kv in _applied)
                list.Add(kv.Value.Rule.ToDict());
            return list;
        }

        public (bool Ok, HarmonyPatchRule Rule, string Error) ApplyPatch(
            string methodKey,
            string action,
            double numericValue,
            bool onlyPositive)
        {
            if (string.IsNullOrWhiteSpace(methodKey))
                return (false, null, "MethodKey is required.");

            if (_applied.ContainsKey(methodKey))
                RemovePatch(methodKey);

            var target = MethodCatalog.ResolveMethodByKey(methodKey, IsIgnoredGameAssembly);
            if (target == null)
                return (false, null, $"Method not found in loaded IL2CPP assemblies: {methodKey}");

            var (patchMethod, isPostfix, err) = SelectHarmonyWrapper(target, action);
            if (patchMethod == null)
                return (false, null, err ?? $"Unsupported action '{action}' for {target.Name}.");

            var rule = new HarmonyPatchRule
            {
                MethodKey = methodKey,
                AssemblyName = target.DeclaringType?.Assembly?.GetName()?.Name ?? "",
                TypeName = target.DeclaringType?.FullName ?? target.DeclaringType?.Name ?? "",
                MethodName = target.Name,
                ReturnType = target.ReturnType.Name,
                ParamSignature = MethodCatalog.BuildParamSignature(target),
                Action = action,
                NumericValue = numericValue,
                OnlyPositive = onlyPositive
            };

            ActiveRulesByMethod[target] = rule;
            try
            {
                if (isPostfix)
                    _cheatHarmony.Patch(target, postfix: new HarmonyMethod(patchMethod));
                else
                    _cheatHarmony.Patch(target, prefix: new HarmonyMethod(patchMethod));
            }
            catch (Exception ex)
            {
                ActiveRulesByMethod.TryRemove(target, out _);
                return (false, null, $"IL2CPP Harmony patch failed: {(ex.InnerException ?? ex).Message}");
            }

            _applied[methodKey] = (target, patchMethod, isPostfix, rule);
            _log?.Invoke($"[IL2CPP Harmony] Patched {methodKey} -> {action} ({numericValue})");
            return (true, rule, null);
        }

        public bool RemovePatch(string methodKey)
        {
            if (!_applied.TryGetValue(methodKey, out var entry)) return false;
            try { _cheatHarmony.Unpatch(entry.Target, entry.PatchMethod); } catch { }
            ActiveRulesByMethod.TryRemove(entry.Target, out _);
            _applied.Remove(methodKey);
            _log?.Invoke($"[IL2CPP Harmony] Unpatched {methodKey}");
            return true;
        }

        public int ClearAllPatches()
        {
            int count = _applied.Count;
            foreach (var kv in _applied)
            {
                try { _cheatHarmony.Unpatch(kv.Value.Target, kv.Value.PatchMethod); } catch { }
                ActiveRulesByMethod.TryRemove(kv.Value.Target, out _);
            }
            _applied.Clear();
            SetTimeScale(1.0f);
            return count;
        }

        private static (MethodInfo Wrapper, bool IsPostfix, string Error) SelectHarmonyWrapper(MethodInfo target, string action)
        {
            var self = typeof(Il2CppHarmonyPatcher);
            const BindingFlags bf = BindingFlags.Static | BindingFlags.NonPublic;
            var ret = target.ReturnType;
            var ps = target.GetParameters();

            switch ((action ?? "").ToLowerInvariant())
            {
                case "skip":
                    return (self.GetMethod(nameof(PrefixSkip), bf), false, null);
                case "return_true":
                case "return_false":
                    if (ret != typeof(bool)) return (null, false, $"Return type must be Boolean (actual: {ret.Name}).");
                    return (self.GetMethod(nameof(PrefixReturnBool), bf), false, null);
                case "return_const":
                    if (ret == typeof(int)) return (self.GetMethod(nameof(PrefixReturnInt32), bf), false, null);
                    if (ret == typeof(long)) return (self.GetMethod(nameof(PrefixReturnInt64), bf), false, null);
                    if (ret == typeof(float)) return (self.GetMethod(nameof(PrefixReturnSingle), bf), false, null);
                    if (ret == typeof(double)) return (self.GetMethod(nameof(PrefixReturnDouble), bf), false, null);
                    if (ret == typeof(ushort)) return (self.GetMethod(nameof(PrefixReturnUInt16), bf), false, null);
                    if (ret == typeof(short)) return (self.GetMethod(nameof(PrefixReturnInt16), bf), false, null);
                    if (ret == typeof(byte)) return (self.GetMethod(nameof(PrefixReturnByte), bf), false, null);
                    if (ret == typeof(uint)) return (self.GetMethod(nameof(PrefixReturnUInt32), bf), false, null);
                    return (null, false, $"Return type '{ret.Name}' does not support numeric constant override.");
                case "multiply_arg0":
                    if (ps.Length == 0) return (null, false, "Method has no parameters to multiply.");
                    if (ps[0].ParameterType == typeof(int)) return (self.GetMethod(nameof(PrefixMultiplyArg0Int32), bf), false, null);
                    if (ps[0].ParameterType == typeof(long)) return (self.GetMethod(nameof(PrefixMultiplyArg0Int64), bf), false, null);
                    if (ps[0].ParameterType == typeof(float)) return (self.GetMethod(nameof(PrefixMultiplyArg0Single), bf), false, null);
                    if (ps[0].ParameterType == typeof(double)) return (self.GetMethod(nameof(PrefixMultiplyArg0Double), bf), false, null);
                    return (null, false, $"Parameter 0 type '{ps[0].ParameterType.Name}' is not numeric.");
                case "multiply_result":
                    if (ret == typeof(int)) return (self.GetMethod(nameof(PostfixMultiplyInt32), bf), true, null);
                    if (ret == typeof(long)) return (self.GetMethod(nameof(PostfixMultiplyInt64), bf), true, null);
                    if (ret == typeof(float)) return (self.GetMethod(nameof(PostfixMultiplySingle), bf), true, null);
                    if (ret == typeof(double)) return (self.GetMethod(nameof(PostfixMultiplyDouble), bf), true, null);
                    return (null, false, $"Return type '{ret.Name}' is not numeric.");
                default:
                    return (null, false, $"Unknown patch action: {action}");
            }
        }

        // === Typed Harmony Prefix / Postfix Wrappers (100% Native IL2CPP Value-Type Safe) ===
        private static bool PrefixSkip(MethodBase __originalMethod)
        {
            if (ActiveRulesByMethod.TryGetValue(__originalMethod, out var rule))
                Interlocked.Increment(ref rule.HitCount);
            return false;
        }

        private static bool PrefixReturnBool(MethodBase __originalMethod, ref bool __result)
        {
            if (!ActiveRulesByMethod.TryGetValue(__originalMethod, out var rule)) return true;
            Interlocked.Increment(ref rule.HitCount);
            __result = string.Equals(rule.Action, "return_true", StringComparison.OrdinalIgnoreCase);
            return false;
        }

        private static bool PrefixReturnInt32(MethodBase __originalMethod, ref int __result)
        {
            if (!ActiveRulesByMethod.TryGetValue(__originalMethod, out var rule)) return true;
            Interlocked.Increment(ref rule.HitCount);
            __result = (int)Math.Max(int.MinValue, Math.Min(int.MaxValue, Math.Round(rule.NumericValue)));
            return false;
        }

        private static bool PrefixReturnUInt32(MethodBase __originalMethod, ref uint __result)
        {
            if (!ActiveRulesByMethod.TryGetValue(__originalMethod, out var rule)) return true;
            Interlocked.Increment(ref rule.HitCount);
            __result = (uint)Math.Max(0, Math.Min(uint.MaxValue, Math.Round(rule.NumericValue)));
            return false;
        }

        private static bool PrefixReturnInt64(MethodBase __originalMethod, ref long __result)
        {
            if (!ActiveRulesByMethod.TryGetValue(__originalMethod, out var rule)) return true;
            Interlocked.Increment(ref rule.HitCount);
            __result = (long)Math.Round(rule.NumericValue);
            return false;
        }

        private static bool PrefixReturnUInt16(MethodBase __originalMethod, ref ushort __result)
        {
            if (!ActiveRulesByMethod.TryGetValue(__originalMethod, out var rule)) return true;
            Interlocked.Increment(ref rule.HitCount);
            __result = (ushort)Math.Max(0, Math.Min(ushort.MaxValue, Math.Round(rule.NumericValue)));
            return false;
        }

        private static bool PrefixReturnInt16(MethodBase __originalMethod, ref short __result)
        {
            if (!ActiveRulesByMethod.TryGetValue(__originalMethod, out var rule)) return true;
            Interlocked.Increment(ref rule.HitCount);
            __result = (short)Math.Max(short.MinValue, Math.Min(short.MaxValue, Math.Round(rule.NumericValue)));
            return false;
        }

        private static bool PrefixReturnByte(MethodBase __originalMethod, ref byte __result)
        {
            if (!ActiveRulesByMethod.TryGetValue(__originalMethod, out var rule)) return true;
            Interlocked.Increment(ref rule.HitCount);
            __result = (byte)Math.Max(0, Math.Min(byte.MaxValue, Math.Round(rule.NumericValue)));
            return false;
        }

        private static bool PrefixReturnSingle(MethodBase __originalMethod, ref float __result)
        {
            if (!ActiveRulesByMethod.TryGetValue(__originalMethod, out var rule)) return true;
            Interlocked.Increment(ref rule.HitCount);
            __result = (float)rule.NumericValue;
            return false;
        }

        private static bool PrefixReturnDouble(MethodBase __originalMethod, ref double __result)
        {
            if (!ActiveRulesByMethod.TryGetValue(__originalMethod, out var rule)) return true;
            Interlocked.Increment(ref rule.HitCount);
            __result = rule.NumericValue;
            return false;
        }

        private static bool PrefixMultiplyArg0Int32(MethodBase __originalMethod, ref int __0)
        {
            if (!ActiveRulesByMethod.TryGetValue(__originalMethod, out var rule)) return true;
            if (rule.OnlyPositive && __0 <= 0) return true;
            Interlocked.Increment(ref rule.HitCount);
            double scaled = __0 * rule.NumericValue;
            __0 = (int)Math.Max(int.MinValue, Math.Min(int.MaxValue, Math.Round(scaled)));
            return true;
        }

        private static bool PrefixMultiplyArg0Int64(MethodBase __originalMethod, ref long __0)
        {
            if (!ActiveRulesByMethod.TryGetValue(__originalMethod, out var rule)) return true;
            if (rule.OnlyPositive && __0 <= 0) return true;
            Interlocked.Increment(ref rule.HitCount);
            __0 = (long)Math.Round(__0 * rule.NumericValue);
            return true;
        }

        private static bool PrefixMultiplyArg0Single(MethodBase __originalMethod, ref float __0)
        {
            if (!ActiveRulesByMethod.TryGetValue(__originalMethod, out var rule)) return true;
            if (rule.OnlyPositive && __0 <= 0f) return true;
            Interlocked.Increment(ref rule.HitCount);
            __0 = (float)(__0 * rule.NumericValue);
            return true;
        }

        private static bool PrefixMultiplyArg0Double(MethodBase __originalMethod, ref double __0)
        {
            if (!ActiveRulesByMethod.TryGetValue(__originalMethod, out var rule)) return true;
            if (rule.OnlyPositive && __0 <= 0d) return true;
            Interlocked.Increment(ref rule.HitCount);
            __0 *= rule.NumericValue;
            return true;
        }

        private static void PostfixMultiplyInt32(MethodBase __originalMethod, ref int __result)
        {
            if (!ActiveRulesByMethod.TryGetValue(__originalMethod, out var rule)) return;
            if (rule.OnlyPositive && __result <= 0) return;
            Interlocked.Increment(ref rule.HitCount);
            double scaled = __result * rule.NumericValue;
            __result = (int)Math.Max(int.MinValue, Math.Min(int.MaxValue, Math.Round(scaled)));
        }

        private static void PostfixMultiplyInt64(MethodBase __originalMethod, ref long __result)
        {
            if (!ActiveRulesByMethod.TryGetValue(__originalMethod, out var rule)) return;
            if (rule.OnlyPositive && __result <= 0) return;
            Interlocked.Increment(ref rule.HitCount);
            __result = (long)Math.Round(__result * rule.NumericValue);
        }

        private static void PostfixMultiplySingle(MethodBase __originalMethod, ref float __result)
        {
            if (!ActiveRulesByMethod.TryGetValue(__originalMethod, out var rule)) return;
            if (rule.OnlyPositive && __result <= 0f) return;
            Interlocked.Increment(ref rule.HitCount);
            __result = (float)(__result * rule.NumericValue);
        }

        private static void PostfixMultiplyDouble(MethodBase __originalMethod, ref double __result)
        {
            if (!ActiveRulesByMethod.TryGetValue(__originalMethod, out var rule)) return;
            if (rule.OnlyPositive && __result <= 0d) return;
            Interlocked.Increment(ref rule.HitCount);
            __result *= rule.NumericValue;
        }
    }
}
