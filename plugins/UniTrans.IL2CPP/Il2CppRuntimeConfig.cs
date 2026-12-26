using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Text;
using Il2CppInterop.Runtime;
using Il2CppInterop.Runtime.InteropTypes;
using UniTrans.Core.Protocol;

namespace UniTrans.IL2CPP
{
    public sealed class Il2CppRuntimeConfig
    {
        public string GameId { get; set; } = "default";
        public string IpcHost { get; set; } = "127.0.0.1";
        public int IpcPort { get; set; } = 39555;
        public string SourceLang { get; set; } = "ja";
        public string TargetLang { get; set; } = "vi";
        public bool TranslateNonJapanese { get; set; } = false;
        public bool TranslationEnabled { get; set; } = true;
        public bool AutoResizeUi { get; set; } = true;
        public bool ForceFontOverride { get; set; } = false;
        public bool UnmosaicEnabled { get; set; } = false;
        public float FontScale { get; set; } = 1.0f;
        public string FontOverrideName { get; set; } = "Segoe UI";
        public string LocalCachePath { get; set; } = "";
        public bool OverlayVisible { get; set; } = false;

        public static Il2CppRuntimeConfig Load(string pluginDir)
        {
            var cfg = new Il2CppRuntimeConfig
            {
                LocalCachePath = Path.Combine(pluginDir, "translations_cache.json")
            };

            var configPath = Path.Combine(pluginDir, "unitrans_runtime.json");
            if (!File.Exists(configPath)) return cfg;

            try
            {
                var json = File.ReadAllText(configPath, Encoding.UTF8);
                var dict = MiniJson.DeserializeObject(json);
                if (dict != null) cfg.ApplyFromDict(dict);
            }
            catch { }
            return cfg;
        }

        public void ApplyFromDict(Dictionary<string, object> dict)
        {
            if (dict == null) return;
            if (dict.ContainsKey("gameId")) GameId = dict.GetString("gameId", GameId);
            if (dict.ContainsKey("ipcHost")) IpcHost = dict.GetString("ipcHost", IpcHost);
            if (dict.ContainsKey("ipcPort")) IpcPort = dict.GetInt("ipcPort", IpcPort);
            if (dict.ContainsKey("sourceLang")) SourceLang = dict.GetString("sourceLang", SourceLang);
            if (dict.ContainsKey("targetLang")) TargetLang = dict.GetString("targetLang", TargetLang);
            if (dict.ContainsKey("translateNonJapanese")) TranslateNonJapanese = dict.GetBool("translateNonJapanese", TranslateNonJapanese);
            if (dict.ContainsKey("translationEnabled")) TranslationEnabled = dict.GetBool("translationEnabled", TranslationEnabled);
            if (dict.ContainsKey("autoResizeUi")) AutoResizeUi = dict.GetBool("autoResizeUi", AutoResizeUi);
            if (dict.ContainsKey("forceFontOverride")) ForceFontOverride = dict.GetBool("forceFontOverride", ForceFontOverride);
            if (dict.ContainsKey("unmosaicEnabled")) UnmosaicEnabled = dict.GetBool("unmosaicEnabled", UnmosaicEnabled);
            if (dict.ContainsKey("fontScale")) FontScale = (float)Math.Max(0.5, Math.Min(1.8, dict.GetDouble("fontScale", FontScale)));
            if (dict.ContainsKey("fontOverrideName")) FontOverrideName = dict.GetString("fontOverrideName", FontOverrideName);
            if (dict.ContainsKey("localCachePath"))
            {
                var p = dict.GetString("localCachePath", "");
                if (!string.IsNullOrEmpty(p)) LocalCachePath = p;
            }
            if (dict.ContainsKey("overlayVisible")) OverlayVisible = dict.GetBool("overlayVisible", OverlayVisible);
        }
    }

    internal static class Il2CppTypeLookup
    {
        public static Type Find(string fullName)
        {
            foreach (var asm in AppDomain.CurrentDomain.GetAssemblies())
            {
                try
                {
                    var t = asm.GetType(fullName, false);
                    if (t != null) return t;
                }
                catch { }
            }
            return null;
        }
    }

    /// <summary>
    /// Version-independent dynamic UnityEngine reflection wrapper for IL2CPP interop assemblies.
    /// Guarantees one single UniTrans.IL2CPP.dll runs across Unity 2019–Unity 6 IL2CPP builds.
    /// </summary>
    internal static class Il2CppUnityHelper
    {
        private static Type _unityObjectType;
        private static Type _applicationType;
        private static Type _resourcesType;
        private static Type _monoBehaviourType;
        private static Type _scriptableObjectType;
        private static MethodInfo _findObjectsOfType;
        private static MethodInfo _findResourcesOfType;
        private static MethodInfo _dontDestroyOnLoad;

        public static Type UnityObjectType => _unityObjectType ??= Il2CppTypeLookup.Find("UnityEngine.Object");
        public static Type ApplicationType => _applicationType ??= Il2CppTypeLookup.Find("UnityEngine.Application");
        public static Type ResourcesType => _resourcesType ??= Il2CppTypeLookup.Find("UnityEngine.Resources");
        public static Type MonoBehaviourType => _monoBehaviourType ??= Il2CppTypeLookup.Find("UnityEngine.MonoBehaviour");
        public static Type ScriptableObjectType => _scriptableObjectType ??= Il2CppTypeLookup.Find("UnityEngine.ScriptableObject");

        public static string GetAppString(string propertyName)
        {
            try
            {
                var p = ApplicationType?.GetProperty(propertyName, BindingFlags.Public | BindingFlags.Static);
                return p?.GetValue(null, null) as string ?? "";
            }
            catch { return ""; }
        }

        public static bool IsUnityObjectAlive(object obj)
        {
            if (obj == null) return false;
            if (obj is Il2CppObjectBase il2 && il2.Pointer == IntPtr.Zero) return false;
            var uoType = UnityObjectType;
            if (uoType != null && uoType.IsInstanceOfType(obj))
            {
                try
                {
                    // UnityEngine.Object.op_Implicit(Object) returns true iff native object is alive!
                    var op = uoType.GetMethod("op_Implicit", BindingFlags.Public | BindingFlags.Static, null, new[] { uoType }, null);
                    if (op != null) return (bool)op.Invoke(null, new[] { obj });
                }
                catch { }
            }
            return true;
        }

        public static int GetInstanceId(object obj)
        {
            if (obj == null) return 0;
            try
            {
                var m = obj.GetType().GetMethod("GetInstanceID", BindingFlags.Public | BindingFlags.Instance);
                if (m != null) return (int)m.Invoke(obj, null);
            }
            catch { }
            return System.Runtime.CompilerServices.RuntimeHelpers.GetHashCode(obj);
        }

        public static string GetObjectName(object obj)
        {
            if (obj == null) return "";
            try
            {
                var p = obj.GetType().GetProperty("name", BindingFlags.Public | BindingFlags.Instance);
                return p?.GetValue(obj, null) as string ?? "";
            }
            catch { return ""; }
        }

        public static void MarkDontDestroyOnLoad(object obj)
        {
            if (obj == null || UnityObjectType == null) return;
            try
            {
                _dontDestroyOnLoad ??= UnityObjectType.GetMethod("DontDestroyOnLoad", BindingFlags.Public | BindingFlags.Static);
                _dontDestroyOnLoad?.Invoke(null, new[] { obj });
            }
            catch { }
        }

        public static object[] FindObjectsOfType(Type clrType, bool useResources)
        {
            if (clrType == null) return Array.Empty<object>();
            try
            {
                var fromMethod = typeof(Il2CppType).GetMethod("From", BindingFlags.Public | BindingFlags.Static, null, new[] { typeof(Type), typeof(bool) }, null);
                var il2Type = fromMethod?.Invoke(null, new object[] { clrType, false });
                if (il2Type == null) return Array.Empty<object>();

                MethodInfo finder = null;
                if (useResources)
                {
                    _findResourcesOfType ??= ResourcesType?.GetMethod("FindObjectsOfTypeAll", BindingFlags.Public | BindingFlags.Static, null, new[] { il2Type.GetType() }, null);
                    finder = _findResourcesOfType;
                }
                else
                {
                    _findObjectsOfType ??= UnityObjectType?.GetMethod("FindObjectsOfType", BindingFlags.Public | BindingFlags.Static, null, new[] { il2Type.GetType() }, null);
                    finder = _findObjectsOfType;
                }

                if (finder == null) return Array.Empty<object>();
                var rawArray = finder.Invoke(null, new object[] { il2Type });
                if (rawArray == null) return Array.Empty<object>();

                // Il2CppReferenceArray<Object> implements IEnumerable or Count/indexer
                var list = new List<object>();
                if (rawArray is System.Collections.IEnumerable enumerable)
                {
                    foreach (var item in enumerable)
                        if (item != null) list.Add(item);
                }
                return list.ToArray();
            }
            catch
            {
                return Array.Empty<object>();
            }
        }

        public static object TryCastProxy(object obj, Type targetType)
        {
            if (obj == null || targetType == null) return null;
            if (targetType.IsInstanceOfType(obj)) return obj;
            if (obj is Il2CppObjectBase)
            {
                try
                {
                    var tryCast = typeof(Il2CppObjectBase).GetMethod("TryCast")?.MakeGenericMethod(targetType);
                    return tryCast?.Invoke(obj, null);
                }
                catch { }
            }
            return null;
        }
    }
}
