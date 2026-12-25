using System;
using System.Collections.Generic;
using System.Reflection;
using HarmonyLib;

namespace UniTrans.Mono.Inspector
{
    /// <summary>
    /// Lightweight, automatic Easy Save 3 (.es3) encryption password capturer for Unity Mono games.
    /// Hooks ES3Internal.AESEncryptionAlgorithm.Decrypt/Encrypt via Harmony (if Easy Save 3 is present)
    /// and reads ES3Settings.defaultSettings.encryptionPassword on demand — zero overhead if game doesn't use ES3.
    /// </summary>
    public sealed class MonoEs3KeyHook
    {
        private static readonly object LockObj = new object();
        private static readonly Dictionary<string, string> DiscoveredKeys = new Dictionary<string, string>(StringComparer.Ordinal);
        private static Action<string, string> _onDiscovered;
        private static Type _es3SettingsType;
        private static bool _hasEs3;

        public bool HasEs3 => _hasEs3;

        public void Install(Harmony harmony, Action<string, string> onDiscovered, Action<string> log = null)
        {
            _onDiscovered = onDiscovered;
            Type aesType = null;
            _es3SettingsType = null;

            foreach (var asm in AppDomain.CurrentDomain.GetAssemblies())
            {
                var name = asm.GetName().Name ?? string.Empty;
                if (name.StartsWith("System", StringComparison.Ordinal) ||
                    name.StartsWith("UnityEngine", StringComparison.Ordinal) ||
                    name.StartsWith("mscorlib", StringComparison.Ordinal) ||
                    name.StartsWith("BepInEx", StringComparison.Ordinal))
                    continue;

                try
                {
                    if (aesType == null)
                        aesType = asm.GetType("ES3Internal.AESEncryptionAlgorithm", false);
                    if (_es3SettingsType == null)
                        _es3SettingsType = asm.GetType("ES3Settings", false);
                }
                catch { }

                if (aesType != null && _es3SettingsType != null) break;
            }

            if (aesType == null && _es3SettingsType == null)
                return;

            _hasEs3 = true;
            int patched = 0;

            if (aesType != null)
            {
                foreach (var m in aesType.GetMethods(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.Static | BindingFlags.DeclaredOnly))
                {
                    if (m.Name != "Decrypt" && m.Name != "Encrypt") continue;
                    var ps = m.GetParameters();
                    try
                    {
                        if (ps.Length == 4 && ps[2].ParameterType == typeof(string))
                        {
                            harmony.Patch(m, prefix: new HarmonyMethod(typeof(MonoEs3KeyHook), nameof(Prefix_Arg2)));
                            patched++;
                        }
                        else if (ps.Length == 3 && ps[1].ParameterType == typeof(string))
                        {
                            harmony.Patch(m, prefix: new HarmonyMethod(typeof(MonoEs3KeyHook), nameof(Prefix_Arg1)));
                            patched++;
                        }
                    }
                    catch { }
                }
            }

            log?.Invoke($"[ES3 Hook] Easy Save 3 detected ({patched} crypto hooks active).");
        }

        private static void Prefix_Arg1(string __1) => RecordKey(__1, "ES3 Live Crypto Hook");
        private static void Prefix_Arg2(string __2) => RecordKey(__2, "ES3 Live Crypto Hook");

        private static void RecordKey(string password, string source)
        {
            if (string.IsNullOrEmpty(password) || password.Length > 256) return;
            bool isNew = false;
            lock (LockObj)
            {
                if (!DiscoveredKeys.ContainsKey(password))
                {
                    DiscoveredKeys[password] = source;
                    isNew = true;
                }
            }
            if (isNew)
            {
                try { _onDiscovered?.Invoke(password, source); } catch { }
            }
        }

        public List<Dictionary<string, object>> CollectAllKeys()
        {
            TryReadDefaultSettingsPassword();
            var list = new List<Dictionary<string, object>>();
            lock (LockObj)
            {
                foreach (var kv in DiscoveredKeys)
                {
                    list.Add(new Dictionary<string, object>
                    {
                        ["password"] = kv.Key,
                        ["source"] = kv.Value
                    });
                }
            }
            return list;
        }

        private static void TryReadDefaultSettingsPassword()
        {
            if (_es3SettingsType == null) return;
            try
            {
                const BindingFlags sFlags = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static;
                const BindingFlags iFlags = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance;

                object defSettings = _es3SettingsType.GetProperty("defaultSettings", sFlags)?.GetValue(null, null)
                                     ?? _es3SettingsType.GetField("_defaults", sFlags)?.GetValue(null);
                if (defSettings != null)
                {
                    var t = defSettings.GetType();
                    var pw = (t.GetProperty("encryptionPassword", iFlags)?.GetValue(defSettings, null)
                              ?? t.GetField("encryptionPassword", iFlags)?.GetValue(defSettings)) as string;
                    if (!string.IsNullOrEmpty(pw))
                        RecordKey(pw, "ES3Settings.defaultSettings");
                }

                object defSo = _es3SettingsType.GetProperty("defaultSettingsScriptableObject", sFlags)?.GetValue(null, null);
                if (defSo != null)
                {
                    var settingsObj = defSo.GetType().GetProperty("settings", iFlags)?.GetValue(defSo, null)
                                      ?? defSo.GetType().GetField("settings", iFlags)?.GetValue(defSo);
                    if (settingsObj != null)
                    {
                        var st = settingsObj.GetType();
                        var pw = (st.GetProperty("encryptionPassword", iFlags)?.GetValue(settingsObj, null)
                                  ?? st.GetField("encryptionPassword", iFlags)?.GetValue(settingsObj)) as string;
                        if (!string.IsNullOrEmpty(pw))
                            RecordKey(pw, "ES3Defaults.settings");
                    }
                }
            }
            catch { }
        }
    }
}
