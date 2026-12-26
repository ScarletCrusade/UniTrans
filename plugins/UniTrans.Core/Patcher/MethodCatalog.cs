using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Reflection;
using System.Text;
using UniTrans.Core.Inspector;

namespace UniTrans.Core.Patcher
{
    public sealed class HarmonyPatchRule
    {
        public string MethodKey { get; set; }
        public string AssemblyName { get; set; }
        public string TypeName { get; set; }
        public string MethodName { get; set; }
        public string ReturnType { get; set; }
        public string ParamSignature { get; set; }
        // "skip" | "return_true" | "return_false" | "return_const" | "multiply_arg0" | "multiply_result"
        public string Action { get; set; }
        public double NumericValue { get; set; }
        public bool OnlyPositive { get; set; } = true;
        public long HitCount;

        public Dictionary<string, object> ToDict()
        {
            return new Dictionary<string, object>
            {
                ["methodKey"] = MethodKey ?? "",
                ["assemblyName"] = AssemblyName ?? "",
                ["typeName"] = TypeName ?? "",
                ["methodName"] = MethodName ?? "",
                ["returnType"] = ReturnType ?? "",
                ["paramSignature"] = ParamSignature ?? "",
                ["action"] = Action ?? "skip",
                ["numericValue"] = NumericValue,
                ["onlyPositive"] = OnlyPositive,
                ["hitCount"] = HitCount
            };
        }
    }

    public sealed class MethodCatalogEntry
    {
        public string MethodKey { get; set; }
        public string AssemblyName { get; set; }
        public string TypeName { get; set; }
        public string ShortTypeName { get; set; }
        public string MethodName { get; set; }
        public string ReturnType { get; set; }
        public string ParamSignature { get; set; }
        public bool IsStatic { get; set; }
        public string SuggestedAction { get; set; }
        public double SuggestedValue { get; set; }
        public List<string> SupportedActions { get; set; }
        public int Score { get; set; }

        public Dictionary<string, object> ToDict(HarmonyPatchRule activeRule = null)
        {
            var actionsObj = new List<object>(SupportedActions.Count);
            for (int i = 0; i < SupportedActions.Count; i++) actionsObj.Add(SupportedActions[i]);

            return new Dictionary<string, object>
            {
                ["methodKey"] = MethodKey,
                ["assemblyName"] = AssemblyName,
                ["typeName"] = TypeName,
                ["shortTypeName"] = ShortTypeName,
                ["methodName"] = MethodName,
                ["returnType"] = ReturnType,
                ["paramSignature"] = ParamSignature,
                ["isStatic"] = IsStatic,
                ["suggestedAction"] = SuggestedAction,
                ["suggestedValue"] = SuggestedValue,
                ["supportedActions"] = actionsObj,
                ["activePatch"] = activeRule?.ToDict()
            };
        }
    }

    /// <summary>
    /// Reflection-based Assembly-CSharp &amp; Game Assembly Method Catalog for Harmony Runtime Patching.
    /// Shared across Unity Mono, Unity IL2CPP, and .NET unit tests (zero external dependencies).
    /// </summary>
    public static class MethodCatalog
    {
        public static readonly Dictionary<string, string[]> CheatPresets =
            new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
            {
                ["god_mode"] = new[]
                {
                    "takedamage", "applydamage", "receivedamage", "damage", "hurt", "reducehp", "subhp",
                    "losehp", "loselife", "sublife", "die", "kill", "dead", "gameover", "onhit", "hitplayer",
                    "decreasestamina", "reducestamina", "addfatigue", "addstress"
                },
                ["free_spend"] = new[]
                {
                    "spend", "consume", "pay", "subtractmoney", "reducemoney", "submoney", "usemoney",
                    "spendgold", "usegold", "usestamina", "usemp", "useap", "usesp", "useitem", "removeitem",
                    "consumeitem", "hasenough", "canafford", "canbuy", "canpay", "getcost", "getprice",
                    "cost", "price", "cooldown", "deduct"
                },
                ["unlock_all"] = new[]
                {
                    "isunlocked", "isopen", "hasunlocked", "canview", "checkunlock", "unlockall",
                    "isgallery", "hascg", "iscleared", "ispurchased", "checkcondition", "isavailable",
                    "isreleased", "isachieved", "hasachieved", "hasitem", "hasfished", "hasseen",
                    "isread", "islocked", "canenter", "canunlock", "unlock"
                },
                ["multiplier"] = new[]
                {
                    "addmoney", "gainmoney", "earnmoney", "addgold", "gaingold", "addcoin", "addexp",
                    "gainexp", "addlike", "gainlike", "addaffection", "addpoint", "gainpoint", "addscore",
                    "gainsp", "additem", "gainitem", "addlove", "addlust", "getreward", "calcdamage",
                    "getdroprate", "addcurrency", "addfund"
                },
                ["debug_cheat"] = new[]
                {
                    "debug", "cheat", "devmode", "isdebug", "enablecheat", "goldenfinger", "testmode",
                    "godmode", "superman", "opendebug", "showdebug", "togglecheat", "srdebugger"
                }
            };

        private static readonly string[] SkipMethodNames =
        {
            "ToString", "Equals", "GetHashCode", "GetType", "Finalize", "MemberwiseClone",
            "BoxIl2CppObject", "Unbox", "Cast", "TryCast", "Awake", "Start", "Update",
            "FixedUpdate", "LateUpdate", "OnEnable", "OnDisable", "OnDestroy", "OnGUI",
            "OnApplicationQuit", "OnApplicationPause", "OnApplicationFocus",
            "Serialize", "Deserialize", "RegisterFormatter"
        };

        public static string BuildMethodKey(MethodInfo method)
        {
            var decl = method.DeclaringType?.FullName ?? method.DeclaringType?.Name ?? "Global";
            var ps = method.GetParameters();
            if (ps.Length == 0)
                return $"{decl}::{method.Name}()";
            var sb = new StringBuilder();
            sb.Append(decl).Append("::").Append(method.Name).Append('(');
            for (int i = 0; i < ps.Length; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append(ps[i].ParameterType.Name);
            }
            sb.Append(')');
            return sb.ToString();
        }

        public static string BuildParamSignature(MethodInfo method)
        {
            var ps = method.GetParameters();
            if (ps.Length == 0) return "()";
            var sb = new StringBuilder("(");
            for (int i = 0; i < ps.Length; i++)
            {
                if (i > 0) sb.Append(", ");
                sb.Append(ps[i].ParameterType.Name);
                if (!string.IsNullOrEmpty(ps[i].Name))
                    sb.Append(' ').Append(ps[i].Name);
            }
            sb.Append(')');
            return sb.ToString();
        }

        public static bool IsNumericType(Type t)
        {
            return t == typeof(int) || t == typeof(long) || t == typeof(float) ||
                   t == typeof(double) || t == typeof(ushort) || t == typeof(short) ||
                   t == typeof(byte) || t == typeof(uint);
        }

        public static bool IsMultiplySupportedType(Type t)
        {
            return t == typeof(int) || t == typeof(long) || t == typeof(float) || t == typeof(double);
        }

        public static List<string> GetSupportedActions(MethodInfo method)
        {
            var actions = new List<string>();
            var ret = method.ReturnType;
            var ps = method.GetParameters();

            if (ret == typeof(void))
            {
                actions.Add("skip");
                if (ps.Length >= 1 && IsMultiplySupportedType(ps[0].ParameterType))
                    actions.Add("multiply_arg0");
            }
            else if (ret == typeof(bool))
            {
                actions.Add("return_true");
                actions.Add("return_false");
                actions.Add("skip");
            }
            else if (IsNumericType(ret))
            {
                actions.Add("return_const");
                if (IsMultiplySupportedType(ret))
                    actions.Add("multiply_result");
                if (ps.Length >= 1 && IsMultiplySupportedType(ps[0].ParameterType))
                    actions.Add("multiply_arg0");
                actions.Add("skip");
            }
            else
            {
                actions.Add("skip");
                if (ps.Length >= 1 && IsMultiplySupportedType(ps[0].ParameterType))
                    actions.Add("multiply_arg0");
            }
            return actions;
        }

        public static (string Action, double Value) SuggestDefaultAction(MethodInfo method)
        {
            var ret = method.ReturnType;
            var ps = method.GetParameters();
            var lower = (method.Name ?? string.Empty).ToLowerInvariant();

            if (ret == typeof(bool))
            {
                if ((lower.Contains("locked") && !lower.Contains("unlock")) || lower.Contains("censor") || lower.Contains("dead") ||
                    lower.Contains("gameover") || lower.Contains("empty") || lower.Contains("failed") ||
                    lower.Contains("cooldown") || lower.Contains("exhaust") || lower.Contains("forbidden"))
                    return ("return_false", 0);
                return ("return_true", 1);
            }

            if (ret == typeof(void))
            {
                if (ps.Length >= 1 && IsMultiplySupportedType(ps[0].ParameterType) &&
                    (lower.Contains("add") || lower.Contains("gain") || lower.Contains("earn") ||
                     lower.Contains("give") || lower.Contains("inc") || lower.Contains("reward") ||
                     lower.Contains("plus")))
                {
                    return ("multiply_arg0", 10);
                }
                return ("skip", 0);
            }

            if (IsNumericType(ret))
            {
                if (lower.Contains("cost") || lower.Contains("price") || lower.Contains("need") ||
                    lower.Contains("require") || lower.Contains("consume") || lower.Contains("cooldown") ||
                    lower.Contains("damage") && lower.Contains("take"))
                    return ("return_const", 0);

                if (IsMultiplySupportedType(ret) &&
                    (lower.Contains("reward") || lower.Contains("gain") || lower.Contains("drop") ||
                     lower.Contains("rate") || lower.Contains("exp") || lower.Contains("bonus") ||
                     lower.Contains("atk") || lower.Contains("power") || lower.Contains("damage")))
                    return ("multiply_result", 10);

                return ("return_const", 99999);
            }

            return ("skip", 0);
        }

        private static bool IsPatchableMethod(MethodInfo m)
        {
            if (m == null || m.IsAbstract || m.IsGenericMethod || m.IsGenericMethodDefinition) return false;
            if ((m.Attributes & MethodAttributes.PinvokeImpl) != 0) return false;
            if ((m.GetMethodImplementationFlags() & MethodImplAttributes.InternalCall) != 0) return false;

            var name = m.Name ?? string.Empty;
            if (name.Length < 2 || name.StartsWith("<") || name.StartsWith("add_") || name.StartsWith("remove_"))
                return false;
            if (name.StartsWith("op_", StringComparison.Ordinal) || name.StartsWith("Native", StringComparison.Ordinal) ||
                name.StartsWith("il2cpp_", StringComparison.OrdinalIgnoreCase) || name.Contains("__"))
                return false;

            // Skip setter methods for Harmony patch search unless explicitly targeted, keep getters like get_Money / get_IsUnlocked!
            if (name.StartsWith("set_", StringComparison.Ordinal)) return false;

            for (int i = 0; i < SkipMethodNames.Length; i++)
            {
                if (string.Equals(name, SkipMethodNames[i], StringComparison.Ordinal))
                    return false;
            }

            // Skip ref/out/pointer parameter methods (unsafe for generic Harmony wrappers)
            var ps = m.GetParameters();
            if (ps.Length > 6) return false;
            for (int i = 0; i < ps.Length; i++)
            {
                if (ps[i].ParameterType.IsByRef || ps[i].ParameterType.IsPointer)
                    return false;
            }

            return true;
        }

        private static bool IsSkippableType(Type t)
        {
            if (t == null || t.IsInterface || t.IsEnum || t.IsGenericTypeDefinition) return true;
            var name = t.Name ?? string.Empty;
            if (name.Contains("<") || name.Contains("__c") || name.Contains("DisplayClass") ||
                name.Contains("Formatter") || name.Contains("PrivateImplementationDetails"))
                return true;
            var full = t.FullName ?? name;
            if (full.StartsWith("UnityEngine.", StringComparison.Ordinal) ||
                full.StartsWith("Unity.", StringComparison.Ordinal) ||
                full.StartsWith("System.", StringComparison.Ordinal) ||
                full.StartsWith("Il2CppSystem.", StringComparison.Ordinal) ||
                full.StartsWith("Il2CppInterop.", StringComparison.Ordinal) ||
                full.StartsWith("TMPro.", StringComparison.Ordinal) ||
                full.StartsWith("Sirenix.", StringComparison.Ordinal) ||
                full.StartsWith("MemoryPack.", StringComparison.Ordinal) ||
                full.StartsWith("Newtonsoft.", StringComparison.Ordinal) ||
                full.StartsWith("DG.", StringComparison.Ordinal) ||
                full.StartsWith("Spine.", StringComparison.Ordinal) ||
                full.StartsWith("Steamworks.", StringComparison.Ordinal) ||
                full.StartsWith("UniTrans.", StringComparison.Ordinal))
                return true;
            return false;
        }

        public static List<MethodCatalogEntry> SearchMethods(
            string query,
            string preset,
            int maxResults,
            Func<string, bool> isIgnoredAssembly,
            out long elapsedMs)
        {
            var sw = Stopwatch.StartNew();
            var results = new List<MethodCatalogEntry>();
            string q = (query ?? string.Empty).Trim().ToLowerInvariant();
            string p = (preset ?? string.Empty).Trim().ToLowerInvariant();
            string[] presetKeywords = null;
            if (!string.IsNullOrEmpty(p) && p != "all")
                CheatPresets.TryGetValue(p, out presetKeywords);

            if (string.IsNullOrEmpty(q) && presetKeywords == null)
            {
                // Default overview: combine top cheat keywords when both query & preset are empty
                presetKeywords = new[]
                {
                    "money", "gold", "coin", "damage", "hp", "stamina", "unlock", "gallery",
                    "cg", "like", "affection", "exp", "spend", "cost", "debug", "cheat"
                };
            }

            const BindingFlags flags = BindingFlags.Public | BindingFlags.NonPublic |
                                       BindingFlags.Instance | BindingFlags.Static | BindingFlags.DeclaredOnly;

            foreach (var asm in AppDomain.CurrentDomain.GetAssemblies())
            {
                var asmName = asm.GetName().Name ?? string.Empty;
                if (isIgnoredAssembly != null && isIgnoredAssembly(asmName)) continue;

                Type[] types;
                try { types = asm.GetTypes(); }
                catch (ReflectionTypeLoadException rtle) { types = rtle.Types; }
                catch { continue; }
                if (types == null) continue;

                for (int ti = 0; ti < types.Length; ti++)
                {
                    var t = types[ti];
                    if (IsSkippableType(t)) continue;
                    var fullType = t.FullName ?? t.Name;
                    var lowerType = fullType.ToLowerInvariant();

                    MethodInfo[] methods;
                    try { methods = t.GetMethods(flags); }
                    catch { continue; }

                    for (int mi = 0; mi < methods.Length; mi++)
                    {
                        var m = methods[mi];
                        if (!IsPatchableMethod(m)) continue;

                        var lowerMethod = m.Name.ToLowerInvariant();
                        int score = 0;

                        if (!string.IsNullOrEmpty(q))
                        {
                            bool matchMethod = lowerMethod.Contains(q);
                            bool matchType = lowerType.Contains(q);
                            if (!matchMethod && !matchType) continue;
                            if (lowerMethod == q) score += 200;
                            else if (matchMethod) score += 120;
                            else score += 60;
                        }

                        if (presetKeywords != null)
                        {
                            bool hitPreset = false;
                            for (int ki = 0; ki < presetKeywords.Length; ki++)
                            {
                                var kw = presetKeywords[ki];
                                if (lowerMethod.Contains(kw))
                                {
                                    hitPreset = true;
                                    score += lowerMethod == kw ? 180 : 110;
                                    break;
                                }
                            }
                            if (!hitPreset) continue;
                        }

                        // Boost gameplay / SaveData / PlayData / Player / Heroine types
                        int rootTier = PresetKeywords.GetRootScanTier(fullType);
                        if (rootTier == 0) score += 80;
                        else if (rootTier == 2) score -= 70;
                        if (asmName.Equals("Assembly-CSharp", StringComparison.OrdinalIgnoreCase) ||
                            asmName.IndexOf("PlayData", StringComparison.OrdinalIgnoreCase) >= 0)
                            score += 40;

                        // Prefer non-getter action methods slightly for void/multiplier/god_mode presets
                        if (m.Name.StartsWith("get_", StringComparison.Ordinal))
                        {
                            if (p == "god_mode" || p == "multiplier") score -= 60;
                            else score -= 15;
                        }

                        var (sugAction, sugVal) = SuggestDefaultAction(m);
                        results.Add(new MethodCatalogEntry
                        {
                            MethodKey = BuildMethodKey(m),
                            AssemblyName = asmName,
                            TypeName = fullType,
                            ShortTypeName = t.Name,
                            MethodName = m.Name,
                            ReturnType = m.ReturnType.Name,
                            ParamSignature = BuildParamSignature(m),
                            IsStatic = m.IsStatic,
                            SuggestedAction = sugAction,
                            SuggestedValue = sugVal,
                            SupportedActions = GetSupportedActions(m),
                            Score = score
                        });
                    }
                }
            }

            results.Sort((a, b) =>
            {
                int cmp = b.Score.CompareTo(a.Score);
                if (cmp != 0) return cmp;
                return string.Compare(a.MethodName, b.MethodName, StringComparison.OrdinalIgnoreCase);
            });

            if (maxResults > 0 && results.Count > maxResults)
                results.RemoveRange(maxResults, results.Count - maxResults);

            elapsedMs = sw.ElapsedMilliseconds;
            return results;
        }

        public static MethodInfo ResolveMethodByKey(string methodKey, Func<string, bool> isIgnoredAssembly)
        {
            if (string.IsNullOrWhiteSpace(methodKey)) return null;
            int sep = methodKey.IndexOf("::", StringComparison.Ordinal);
            int paren = methodKey.IndexOf('(', sep > 0 ? sep : 0);
            if (sep <= 0 || paren <= sep + 2) return null;

            string targetTypeFull = methodKey.Substring(0, sep);
            string targetMethodName = methodKey.Substring(sep + 2, paren - (sep + 2));

            const BindingFlags flags = BindingFlags.Public | BindingFlags.NonPublic |
                                       BindingFlags.Instance | BindingFlags.Static | BindingFlags.DeclaredOnly;

            foreach (var asm in AppDomain.CurrentDomain.GetAssemblies())
            {
                var asmName = asm.GetName().Name ?? string.Empty;
                if (isIgnoredAssembly != null && isIgnoredAssembly(asmName)) continue;

                Type t = null;
                try { t = asm.GetType(targetTypeFull, false); } catch { }
                if (t == null) continue;

                MethodInfo[] methods;
                try { methods = t.GetMethods(flags); }
                catch { continue; }

                for (int i = 0; i < methods.Length; i++)
                {
                    if (methods[i].Name == targetMethodName && BuildMethodKey(methods[i]) == methodKey)
                        return methods[i];
                }
            }
            return null;
        }
    }
}
