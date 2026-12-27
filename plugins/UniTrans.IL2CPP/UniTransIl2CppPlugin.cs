using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Reflection;
using BepInEx;
using BepInEx.Unity.IL2CPP;
using HarmonyLib;
using UniTrans.Core.Inspector;
using UniTrans.Core.Protocol;
using UniTrans.Core.Translation;
using UniTrans.IL2CPP.Fonts;
using UniTrans.IL2CPP.Hooks;
using UniTrans.IL2CPP.Inspector;
using UniTrans.IL2CPP.Patcher;
using UniTrans.IL2CPP.Visual;

namespace UniTrans.IL2CPP
{
    [BepInPlugin("com.unitrans.studio.il2cpp", "UniTrans Studio IL2CPP Runtime", "1.0.0")]
    public sealed class UniTransIl2CppPlugin : BasePlugin
    {
        internal static UniTransIl2CppPlugin PluginInstance { get; private set; }
        internal Il2CppRuntimeConfig RuntimeConfig { get; private set; }
        internal TranslationCache Cache { get; private set; }
        internal Il2CppFontPatcher FontPatcher { get; private set; }
        internal Il2CppTextHooks TextHooks { get; private set; }
        internal ManagedInspectorEngine Inspector { get; private set; }
        internal Il2CppUnmosaicEngine Unmosaic { get; private set; }
        internal Il2CppHarmonyPatcher Patcher { get; private set; }
        internal Il2CppEs3KeyHook Es3Hook { get; private set; }
        internal IpcClient Ipc { get; private set; }

        private Harmony _harmony;
        private long _lastFrameTickMs;
        private long _lastSweepMs;
        private long _lastUnmosaicMs;
        private long _lastFreezeMs;
        private long _lastHeartbeatMs;
        private long _lastSaveMs;
        private MethodInfo _getKeyDownInt;
        private MethodInfo _getKeyInt;
        private bool _inputResolved;

        public override void Load()
        {
            PluginInstance = this;
            var pluginDir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location) ?? Paths.PluginPath;
            RuntimeConfig = Il2CppRuntimeConfig.Load(pluginDir);

            Cache = new TranslationCache();
            Cache.SetCacheFile(RuntimeConfig.LocalCachePath);

            FontPatcher = new Il2CppFontPatcher(msg => Log.LogInfo(msg));
            var ilBridge = new Il2CppRuntimeBridge(msg => Log.LogInfo(msg));
            Inspector = new ManagedInspectorEngine(ilBridge);
            Unmosaic = new Il2CppUnmosaicEngine(ilBridge, msg => Log.LogInfo(msg));
            Patcher = new Il2CppHarmonyPatcher(msg => Log.LogInfo(msg));

            Ipc = new IpcClient(
                RuntimeConfig.IpcHost,
                RuntimeConfig.IpcPort,
                BuildHelloMessage,
                msg => Log.LogInfo(msg));

            TextHooks = new Il2CppTextHooks(
                RuntimeConfig,
                Cache,
                FontPatcher,
                OnTextCaptured,
                msg => Log.LogInfo(msg));

            _harmony = new Harmony("com.unitrans.studio.il2cpp.hooks");
            TextHooks.Install(_harmony);
            Es3Hook = new Il2CppEs3KeyHook();
            Es3Hook.Install(_harmony, (pw, src) =>
            {
                Ipc.Send(new Dictionary<string, object>
                {
                    ["type"] = "es3_key_discovered",
                    ["password"] = pw,
                    ["source"] = src
                });
            }, msg => Log.LogInfo(msg));
            InstallMainThreadPump(_harmony);
            EnsureRunInBackground(_harmony);

            Ipc.Start();

            Log.LogInfo($"UniTrans Studio IL2CPP v2.0.2 loaded! Game={Il2CppUnityHelper.GetAppString("productName")}, Unity={Il2CppUnityHelper.GetAppString("unityVersion")}, IPC={RuntimeConfig.IpcHost}:{RuntimeConfig.IpcPort}");
        }

        private void EnsureRunInBackground(Harmony harmony)
        {
            SetRunInBackgroundTrue();
            try
            {
                var appType = Il2CppUnityHelper.ApplicationType;
                var setter = appType?.GetProperty("runInBackground", BindingFlags.Public | BindingFlags.Static)?.GetSetMethod();
                if (setter != null)
                    harmony.Patch(setter, prefix: new HarmonyMethod(typeof(UniTransIl2CppPlugin), nameof(Prefix_KeepRunInBackground)));
            }
            catch { }
        }

        private static void Prefix_KeepRunInBackground(ref bool value)
        {
            value = true;
        }

        private static void SetRunInBackgroundTrue()
        {
            try
            {
                var appType = Il2CppUnityHelper.ApplicationType;
                var prop = appType?.GetProperty("runInBackground", BindingFlags.Public | BindingFlags.Static);
                if (prop != null && prop.CanWrite)
                {
                    var cur = prop.CanRead ? prop.GetValue(null) : null;
                    if (!(cur is bool b) || !b)
                        prop.SetValue(null, true);
                }
            }
            catch { }
        }

        /// <summary>
        /// Installs a version-independent main-thread tick pump via Harmony on Unity's per-frame Canvas/Camera callbacks.
        /// Eliminates any compile-time dependency on game-specific UnityEngine.CoreModule proxy DLLs!
        /// </summary>
        private void InstallMainThreadPump(Harmony harmony)
        {
            var tickMethod = new HarmonyMethod(typeof(UniTransIl2CppPlugin), nameof(Postfix_MainThreadFrameTick));
            int hooked = 0;

            var canvasType = Il2CppTypeLookup.Find("UnityEngine.Canvas");
            var sendWillRender = canvasType?.GetMethod("SendWillRenderCanvases", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic);
            if (sendWillRender != null)
            {
                try { harmony.Patch(sendWillRender, postfix: tickMethod); hooked++; }
                catch { }
            }

            var appType = Il2CppUnityHelper.ApplicationType;
            var callBeforeRender = appType?.GetMethod("CallBeforeRender", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic)
                                   ?? appType?.GetMethod("InvokeOnBeforeRender", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic);
            if (callBeforeRender != null)
            {
                try { harmony.Patch(callBeforeRender, postfix: tickMethod); hooked++; }
                catch { }
            }

            var rpmType = Il2CppTypeLookup.Find("UnityEngine.Rendering.RenderPipelineManager");
            var doRenderLoop = rpmType?.GetMethod("DoRenderLoop_Internal", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic);
            if (doRenderLoop != null)
            {
                try { harmony.Patch(doRenderLoop, postfix: tickMethod); hooked++; }
                catch { }
            }

            var camType = Il2CppTypeLookup.Find("UnityEngine.Camera");
            var firePreRender = camType?.GetMethod("FireOnPreRender", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic);
            if (firePreRender != null)
            {
                try { harmony.Patch(firePreRender, postfix: tickMethod); hooked++; }
                catch { }
            }

            // Fallback: UnityEngine.UnitySynchronizationContext.Exec runs every single frame on Unity main thread!
            var syncCtxType = Il2CppTypeLookup.Find("UnityEngine.UnitySynchronizationContext");
            var execMethod = syncCtxType?.GetMethod("Exec", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
            if (execMethod != null)
            {
                try { harmony.Patch(execMethod, postfix: tickMethod); hooked++; }
                catch { }
            }

            Log.LogInfo($"[IL2CPP] Main-thread frame pump active ({hooked} Unity callbacks hooked).");
        }

        private static void Postfix_MainThreadFrameTick()
        {
            PluginInstance?.OnMainThreadTick();
        }

        private void OnMainThreadTick()
        {
            long now = Environment.TickCount64;
            if (now - _lastFrameTickMs < 16) return; // Cap at ~60Hz
            _lastFrameTickMs = now;

            try { CheckHotkeys(); } catch { }

            Ipc.DrainIncoming(HandleIpcCommand, 24);

            try
            {
                TextHooks.Tick();
                DispatchBatch();
            }
            catch { }

            if (now - _lastSweepMs >= 350)
            {
                _lastSweepMs = now;
                try { TextHooks.SweepActiveSceneTexts(); } catch { }
            }

            if (RuntimeConfig.UnmosaicEnabled && now - _lastUnmosaicMs >= 750)
            {
                _lastUnmosaicMs = now;
                try { Unmosaic.Sweep(); } catch { }
            }

            Patcher?.TickSpeedhack();

            if (now - _lastFreezeMs >= 100)
            {
                _lastFreezeMs = now;
                try { Inspector.TickFreezes(); } catch { }
            }

            if (now - _lastHeartbeatMs >= 2000 && Ipc.IsConnected)
            {
                _lastHeartbeatMs = now;
                SetRunInBackgroundTrue();
                Ipc.Send(new Dictionary<string, object>
                {
                    ["type"] = "stats_heartbeat",
                    ["gameId"] = RuntimeConfig.GameId,
                    ["scene"] = Il2CppTextHooks.GetActiveSceneName(),
                    ["cachedCount"] = Cache.CachedCount,
                    ["hookedCount"] = TextHooks.HookedComponentCount,
                    ["translatedCount"] = TextHooks.TranslatedAppliedCount,
                    ["frozenCount"] = Inspector.FrozenCount,
                    ["translationEnabled"] = RuntimeConfig.TranslationEnabled,
                    ["unmosaicEnabled"] = RuntimeConfig.UnmosaicEnabled,
                    ["unmosaicCount"] = Unmosaic.AffectedCount,
                    ["activePatchCount"] = Patcher?.ActivePatchCount ?? 0,
                    ["timeScale"] = Patcher?.TargetTimeScale ?? 1.0f
                });
            }

            if (now - _lastSaveMs >= 15000)
            {
                _lastSaveMs = now;
                try { Cache.SaveToDisk(); } catch { }
            }
        }

        private void DispatchBatch()
        {
            if (!Ipc.IsConnected || !RuntimeConfig.TranslationEnabled) return;
            var batch = Cache.PopBatchIfReady(Environment.TickCount64, 32, 40);
            if (batch == null || batch.Count == 0) return;

            var items = new List<object>(batch.Count);
            for (int i = 0; i < batch.Count; i++)
            {
                var b = batch[i];
                items.Add(new Dictionary<string, object>
                {
                    ["key"] = b.Key,
                    ["original"] = b.Original,
                    ["masked"] = b.Mask.MaskedCore,
                    ["componentType"] = b.ComponentType,
                    ["sceneName"] = b.SceneName
                });
            }

            Ipc.Send(new Dictionary<string, object>
            {
                ["type"] = "translate_batch",
                ["gameId"] = RuntimeConfig.GameId,
                ["items"] = items
            });
        }

        private void CheckHotkeys()
        {
            if (!_inputResolved)
            {
                _inputResolved = true;
                var inputType = Il2CppTypeLookup.Find("UnityEngine.Input");
                var keyCodeType = Il2CppTypeLookup.Find("UnityEngine.KeyCode");
                if (inputType != null && keyCodeType != null)
                {
                    _getKeyDownInt = inputType.GetMethod("GetKeyDown", new[] { keyCodeType });
                    _getKeyInt = inputType.GetMethod("GetKey", new[] { keyCodeType });
                }
            }

            if (_getKeyDownInt == null || _getKeyInt == null) return;
            try
            {
                var keyCodeType = _getKeyDownInt.GetParameters()[0].ParameterType;
                bool alt = (bool)_getKeyInt.Invoke(null, new[] { Enum.ToObject(keyCodeType, 308) })
                        || (bool)_getKeyInt.Invoke(null, new[] { Enum.ToObject(keyCodeType, 307) });

                if (alt && (bool)_getKeyDownInt.Invoke(null, new[] { Enum.ToObject(keyCodeType, 116) }))
                {
                    RuntimeConfig.TranslationEnabled = !RuntimeConfig.TranslationEnabled;
                    TextHooks.RefreshAllTrackedDisplay();
                }

                if (alt && (bool)_getKeyDownInt.Invoke(null, new[] { Enum.ToObject(keyCodeType, 114) }))
                {
                    TextHooks.SweepActiveSceneTexts();
                }

                // KeyCode.M = 109 (Alt+M toggles Universal Unmosaic / Uncensor live!)
                if (alt && (bool)_getKeyDownInt.Invoke(null, new[] { Enum.ToObject(keyCodeType, 109) }))
                {
                    RuntimeConfig.UnmosaicEnabled = !RuntimeConfig.UnmosaicEnabled;
                    if (RuntimeConfig.UnmosaicEnabled)
                        Unmosaic.Sweep(logSummary: true);
                    else
                        Unmosaic.RestoreAll();
                    Log.LogInfo($"[IL2CPP] Unmosaic toggled (Alt+M): {RuntimeConfig.UnmosaicEnabled}");
                }
            }
            catch { }
        }

        internal void OnTextCaptured(string original, string translated, string componentType, string sceneName)
        {
            if (!Ipc.IsConnected) return;
            Ipc.Send(new Dictionary<string, object>
            {
                ["type"] = "text_captured",
                ["gameId"] = RuntimeConfig.GameId,
                ["original"] = original,
                ["translated"] = translated ?? "",
                ["componentType"] = componentType,
                ["sceneName"] = sceneName
            });
        }

        internal Dictionary<string, object> BuildHelloMessage()
        {
            return new Dictionary<string, object>
            {
                ["type"] = "hello",
                ["gameId"] = RuntimeConfig.GameId,
                ["productName"] = Il2CppUnityHelper.GetAppString("productName"),
                ["companyName"] = Il2CppUnityHelper.GetAppString("companyName"),
                ["unityVersion"] = Il2CppUnityHelper.GetAppString("unityVersion"),
                ["backend"] = "il2cpp",
                ["arch"] = IntPtr.Size == 8 ? "x64" : "x86",
                ["persistentDataPath"] = Il2CppUnityHelper.GetAppString("persistentDataPath"),
                ["dataPath"] = Il2CppUnityHelper.GetAppString("dataPath"),
                ["scene"] = Il2CppTextHooks.GetActiveSceneName()
            };
        }

        internal void HandleIpcCommand(Dictionary<string, object> msg)
        {
            var type = msg.GetString("type", "");
            var reqId = msg.GetString("requestId", "");

            switch (type)
            {
                case "translation_result":
                {
                    var packetLang = msg.GetString("targetLang", "");
                    if (!string.IsNullOrEmpty(packetLang) &&
                        !string.Equals(packetLang, RuntimeConfig.TargetLang, StringComparison.OrdinalIgnoreCase))
                    {
                        // Ignore stale in-flight translation packet from a previous target language!
                        break;
                    }

                    var items = msg.GetList("items");
                    if (items != null)
                    {
                        for (int i = 0; i < items.Count; i++)
                        {
                            if (items[i] is Dictionary<string, object> item)
                            {
                                var key = item.GetString("key", "");
                                var translatedMasked = item.GetString("translated", "");
                                bool isFull = item.GetBool("isFullText", false);
                                string finalText = isFull
                                    ? RichTextProcessor.EnsureUnmasked(key, translatedMasked)
                                    : Cache.ApplyMaskedResult(key, translatedMasked);
                                if (isFull) Cache.Set(key, finalText);
                                if (!string.IsNullOrEmpty(finalText))
                                    TextHooks.ApplyTranslationForKey(key, finalText);
                            }
                        }
                    }
                    break;
                }
                case "reload_translations":
                {
                    var entries = msg.GetDict("entries");
                    bool clearExisting = msg.GetBool("clearExisting", false);
                    if (entries != null || clearExisting)
                    {
                        Cache.BulkLoad(entries, clearExisting);
                        TextHooks.RefreshAllTrackedDisplay(clearExisting);
                        TextHooks.SweepActiveSceneTexts();
                    }
                    if (!string.IsNullOrEmpty(reqId))
                        Ipc.SendResponse(reqId, true, new Dictionary<string, object> { ["cachedCount"] = Cache.CachedCount });
                    break;
                }
                case "set_config":
                {
                    bool prevUnmosaic = RuntimeConfig.UnmosaicEnabled;
                    string prevCachePath = RuntimeConfig.LocalCachePath;
                    RuntimeConfig.ApplyFromDict(msg);
                    if (!string.Equals(prevCachePath, RuntimeConfig.LocalCachePath, StringComparison.OrdinalIgnoreCase))
                        Cache.SetCachePathOnly(RuntimeConfig.LocalCachePath);
                    bool skipRefresh = msg.GetBool("skipRefresh", false);
                    if (!skipRefresh)
                    {
                        TextHooks.RefreshAllTrackedDisplay();
                        TextHooks.SweepActiveSceneTexts();
                    }
                    if (RuntimeConfig.UnmosaicEnabled)
                        Unmosaic.Sweep(logSummary: !prevUnmosaic);
                    else if (prevUnmosaic)
                        Unmosaic.RestoreAll();
                    if (!string.IsNullOrEmpty(reqId)) Ipc.SendResponse(reqId, true);
                    break;
                }
                case "unmosaic_sweep":
                {
                    if (!RuntimeConfig.UnmosaicEnabled) RuntimeConfig.UnmosaicEnabled = true;
                    var res = Unmosaic.Sweep(logSummary: true);
                    if (!string.IsNullOrEmpty(reqId)) Ipc.SendResponse(reqId, true, res);
                    break;
                }
                case "sweep_ui":
                {
                    TextHooks.SweepActiveSceneTexts();
                    if (!string.IsNullOrEmpty(reqId))
                        Ipc.SendResponse(reqId, true, new Dictionary<string, object> { ["hookedCount"] = TextHooks.HookedComponentCount });
                    break;
                }
                case "get_game_info":
                    Ipc.SendResponse(reqId, true, BuildHelloMessage());
                    break;
                case "stat_search":
                {
                    var query = msg.GetString("query", "");
                    var preset = msg.GetString("preset", "");
                    Log.LogInfo($"[IL2CPP StatScanner] BEGIN search(q='{query}', preset='{preset}')");
                    var res = Inspector.SearchByNameDetailed(
                        query,
                        preset,
                        msg.GetBool("includeUi", false),
                        msg.GetBool("hideConfigs", true),
                        msg.GetInt("maxResults", 150));
                    Log.LogInfo($"[IL2CPP StatScanner] END search(q='{query}', preset='{preset}') -> {res.GetInt("returned")}/{res.GetInt("totalMatches")} in {res.GetInt("elapsedMs")}ms ({res.GetInt("scannedNodes")} nodes)");
                    Ipc.SendResponse(reqId, true, res);
                    break;
                }
                case "stat_scan_first":
                {
                    var mode = msg.GetString("mode", "exact");
                    var val = msg.GetString("value", "");
                    var res = Inspector.FirstScan(
                        mode,
                        val,
                        msg.GetString("valueMax", ""),
                        msg.GetString("valueType", "all"),
                        msg.GetBool("includeUi", false),
                        msg.GetBool("hideConfigs", true));
                    Log.LogInfo($"[IL2CPP StatScanner] first_scan(mode='{mode}', val='{val}') -> {res.GetInt("totalMatches")} matches in {res.GetInt("elapsedMs")}ms ({res.GetInt("scannedNodes")} nodes)");
                    Ipc.SendResponse(reqId, true, res);
                    break;
                }
                case "stat_scan_next":
                {
                    var res = Inspector.NextScan(
                        msg.GetString("mode", "changed"),
                        msg.GetString("value", ""),
                        msg.GetString("valueMax", ""));
                    Ipc.SendResponse(reqId, true, res);
                    break;
                }
                case "stat_scan_reset":
                    Inspector.ResetScan();
                    Ipc.SendResponse(reqId, true);
                    break;
                case "stat_refresh":
                {
                    var rawIds = msg.GetList("ids");
                    var ids = new List<string>();
                    if (rawIds != null)
                        foreach (var r in rawIds) if (r != null) ids.Add(r.ToString());
                    Ipc.SendResponse(reqId, true, new Dictionary<string, object> { ["items"] = Inspector.RefreshEntries(ids) });
                    break;
                }
                case "stat_write":
                {
                    var (ok, err, updated) = Inspector.WriteValue(
                        msg.GetString("id", ""),
                        msg.GetString("value", ""),
                        msg.GetBool("useSetter", true));
                    Ipc.SendResponse(reqId, ok, updated, err);
                    break;
                }
                case "stat_freeze":
                {
                    var (ok, err) = Inspector.SetFreeze(
                        msg.GetString("id", ""),
                        msg.GetString("value", ""),
                        msg.GetBool("enabled", true),
                        msg.GetBool("useSetter", true));
                    Ipc.SendResponse(reqId, ok, new Dictionary<string, object> { ["frozen"] = Inspector.GetFrozenList() }, err);
                    break;
                }
                case "stat_list_methods":
                    Ipc.SendResponse(reqId, true, new Dictionary<string, object>
                    {
                        ["methods"] = Inspector.ListMethodsForEntry(msg.GetString("id", ""))
                    });
                    break;
                case "stat_invoke_method":
                {
                    var (ok, ret, err) = Inspector.InvokeMethodOnEntry(
                        msg.GetString("id", ""),
                        msg.GetString("methodName", ""),
                        msg.GetList("args"));
                    Ipc.SendResponse(reqId, ok, new Dictionary<string, object> { ["returnValue"] = ret ?? "" }, err);
                    break;
                }
                case "es3_get_keys":
                {
                    var keys = Es3Hook != null ? Es3Hook.CollectAllKeys() : new List<Dictionary<string, object>>();
                    Ipc.SendResponse(reqId, true, new Dictionary<string, object>
                    {
                        ["hasEs3"] = Es3Hook != null && Es3Hook.HasEs3,
                        ["keys"] = keys
                    });
                    break;
                }
                case "patch_search":
                {
                    var res = Patcher.SearchMethods(
                        msg.GetString("query", ""),
                        msg.GetString("preset", ""),
                        msg.GetInt("maxResults", 120));
                    Ipc.SendResponse(reqId, true, res);
                    break;
                }
                case "patch_apply":
                {
                    var (ok, rule, err) = Patcher.ApplyPatch(
                        msg.GetString("methodKey", ""),
                        msg.GetString("action", "skip"),
                        msg.GetDouble("numericValue", 0),
                        msg.GetBool("onlyPositive", true));
                    Ipc.SendResponse(reqId, ok, new Dictionary<string, object>
                    {
                        ["rule"] = rule?.ToDict(),
                        ["activePatches"] = Patcher.GetActivePatchList(),
                        ["timeScale"] = Patcher.TargetTimeScale
                    }, err);
                    break;
                }
                case "patch_remove":
                {
                    Patcher.RemovePatch(msg.GetString("methodKey", ""));
                    Ipc.SendResponse(reqId, true, new Dictionary<string, object>
                    {
                        ["activePatches"] = Patcher.GetActivePatchList(),
                        ["timeScale"] = Patcher.TargetTimeScale
                    });
                    break;
                }
                case "patch_clear_all":
                {
                    int removed = Patcher.ClearAllPatches();
                    Ipc.SendResponse(reqId, true, new Dictionary<string, object>
                    {
                        ["removedCount"] = removed,
                        ["activePatches"] = Patcher.GetActivePatchList(),
                        ["timeScale"] = Patcher.TargetTimeScale
                    });
                    break;
                }
                case "patch_list_active":
                {
                    Ipc.SendResponse(reqId, true, new Dictionary<string, object>
                    {
                        ["activePatches"] = Patcher.GetActivePatchList(),
                        ["timeScale"] = Patcher.TargetTimeScale
                    });
                    break;
                }
                case "patch_set_timescale":
                {
                    float scale = (float)msg.GetDouble("timeScale", 1.0);
                    Patcher.SetTimeScale(scale);
                    if (!string.IsNullOrEmpty(reqId))
                    {
                        Ipc.SendResponse(reqId, true, new Dictionary<string, object>
                        {
                            ["timeScale"] = Patcher.TargetTimeScale
                        });
                    }
                    break;
                }
                case "patch_apply_batch":
                {
                    var rules = msg.GetList("rules");
                    int applied = 0;
                    if (rules != null)
                    {
                        for (int i = 0; i < rules.Count; i++)
                        {
                            if (rules[i] is Dictionary<string, object> rd)
                            {
                                var (ok, _, _) = Patcher.ApplyPatch(
                                    rd.GetString("methodKey", ""),
                                    rd.GetString("action", "skip"),
                                    rd.GetDouble("numericValue", 0),
                                    rd.GetBool("onlyPositive", true));
                                if (ok) applied++;
                            }
                        }
                    }
                    if (!string.IsNullOrEmpty(reqId))
                    {
                        Ipc.SendResponse(reqId, true, new Dictionary<string, object>
                        {
                            ["appliedCount"] = applied,
                            ["activePatches"] = Patcher.GetActivePatchList()
                        });
                    }
                    break;
                }
                case "playerprefs_set":
                {
                    var key = msg.GetString("key", "");
                    var vt = msg.GetString("valueType", "string").ToLowerInvariant();
                    var valStr = msg.GetString("value", "");
                    try
                    {
                        var pp = Il2CppTypeLookup.Find("UnityEngine.PlayerPrefs");
                        if (pp == null) throw new Exception("PlayerPrefs type not found.");
                        if (vt == "int")
                            pp.GetMethod("SetInt")?.Invoke(null, new object[] { key, Convert.ToInt32(valStr) });
                        else if (vt == "float")
                            pp.GetMethod("SetFloat")?.Invoke(null, new object[] { key, Convert.ToSingle(valStr, CultureInfo.InvariantCulture) });
                        else
                            pp.GetMethod("SetString")?.Invoke(null, new object[] { key, valStr });
                        pp.GetMethod("Save")?.Invoke(null, null);
                        Ipc.SendResponse(reqId, true);
                    }
                    catch (Exception ex)
                    {
                        Ipc.SendResponse(reqId, false, null, (ex.InnerException ?? ex).Message);
                    }
                    break;
                }
            }
        }
    }
}
