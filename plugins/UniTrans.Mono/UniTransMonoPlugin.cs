using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using BepInEx;
using HarmonyLib;
using UnityEngine;
using UnityEngine.SceneManagement;
using UniTrans.Core.Inspector;
using UniTrans.Core.Protocol;
using UniTrans.Core.Translation;
using UniTrans.Mono.Fonts;
using UniTrans.Mono.Hooks;
using UniTrans.Mono.Inspector;
using UniTrans.Mono.Overlay;
using UniTrans.Mono.Patcher;
using UniTrans.Mono.Visual;

namespace UniTrans.Mono
{
    [BepInPlugin("com.unitrans.studio.mono", "UniTrans Studio Mono Runtime", "1.0.0")]
    public sealed class UniTransMonoPlugin : BaseUnityPlugin
    {
        private RuntimeConfig _config;
        private TranslationCache _cache;
        private VietnameseFontPatcher _fontPatcher;
        private MonoTextHooks _textHooks;
        private ManagedInspectorEngine _inspector;
        private MonoUnmosaicEngine _unmosaic;
        private MonoHarmonyPatcher _patcher;
        private MonoEs3KeyHook _es3Hook;
        private IpcClient _ipc;
        private MonoOverlay _overlay;
        private Harmony _harmony;

        private float _sweepTimer;
        private float _unmosaicTimer;
        private float _freezeTimer;
        private float _heartbeatTimer;
        private float _saveCacheTimer;

        private void Awake()
        {
            var pluginDir = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location) ?? Paths.PluginPath;
            _config = RuntimeConfig.Load(pluginDir);

            _cache = new TranslationCache();
            _cache.SetCacheFile(_config.LocalCachePath);

            _fontPatcher = new VietnameseFontPatcher(msg => Logger.LogInfo(msg));
            var monoBridge = new MonoRuntimeBridge();
            _inspector = new ManagedInspectorEngine(monoBridge);
            _unmosaic = new MonoUnmosaicEngine(monoBridge, msg => Logger.LogInfo(msg));
            _patcher = new MonoHarmonyPatcher(msg => Logger.LogInfo(msg));

            _ipc = new IpcClient(
                _config.IpcHost,
                _config.IpcPort,
                BuildHelloMessage,
                msg => Logger.LogInfo(msg));

            _textHooks = new MonoTextHooks(
                _config,
                _cache,
                _fontPatcher,
                OnTextCaptured,
                msg => Logger.LogInfo(msg));

            _overlay = new MonoOverlay(_config, _ipc, _cache, _textHooks, _inspector, _unmosaic);

            _harmony = new Harmony("com.unitrans.studio.mono.hooks");
            _textHooks.Install(_harmony);
            _es3Hook = new MonoEs3KeyHook();
            _es3Hook.Install(_harmony, (pw, src) =>
            {
                _ipc.Send(new Dictionary<string, object>
                {
                    ["type"] = "es3_key_discovered",
                    ["password"] = pw,
                    ["source"] = src
                });
            }, msg => Logger.LogInfo(msg));
            EnsureRunInBackground(_harmony);

            SceneManager.sceneLoaded += OnSceneLoaded;
            _ipc.Start();

            Logger.LogInfo($"UniTrans Studio Mono v2.1.0 loaded! Game={Application.productName}, Unity={Application.unityVersion}, IPC={_config.IpcHost}:{_config.IpcPort}, runInBackground={Application.runInBackground}");
        }

        private void EnsureRunInBackground(Harmony harmony)
        {
            try { Application.runInBackground = true; } catch { }
            try
            {
                var setter = typeof(Application).GetProperty("runInBackground", BindingFlags.Public | BindingFlags.Static)?.GetSetMethod();
                if (setter != null)
                {
                    harmony.Patch(setter, prefix: new HarmonyMethod(typeof(UniTransMonoPlugin), nameof(Prefix_KeepRunInBackground)));
                }
            }
            catch
            {
                // Some Mono builds disallow detouring internal calls; OnApplicationFocus + Update still enforce it.
            }
        }

        private static void Prefix_KeepRunInBackground(ref bool value)
        {
            value = true;
        }

        private void OnApplicationFocus(bool hasFocus)
        {
            try
            {
                if (!Application.runInBackground)
                    Application.runInBackground = true;
            }
            catch { }
        }

        private void OnApplicationPause(bool pauseStatus)
        {
            try
            {
                if (!Application.runInBackground)
                    Application.runInBackground = true;
            }
            catch { }
        }

        private void OnSceneLoaded(Scene scene, LoadSceneMode mode)
        {
            try { if (!Application.runInBackground) Application.runInBackground = true; } catch { }
            _sweepTimer = 0.25f; // trigger almost immediate sweep right after scene initializes
            _unmosaicTimer = 0.55f;
        }

        private void Update()
        {
            float dt = Time.unscaledDeltaTime;

            // Keep Unity running while user switches to UniTrans Studio window so IPC never pauses/times out!
            try
            {
                if (!Application.runInBackground)
                    Application.runInBackground = true;
            }
            catch { }

            // Hotkeys
            try
            {
                if (Input.GetKeyDown(KeyCode.F8))
                    _config.OverlayVisible = !_config.OverlayVisible;

                if ((Input.GetKey(KeyCode.LeftAlt) || Input.GetKey(KeyCode.RightAlt)) && Input.GetKeyDown(KeyCode.T))
                {
                    _config.TranslationEnabled = !_config.TranslationEnabled;
                    _textHooks.RefreshAllTrackedDisplay();
                    Logger.LogInfo($"[UniTrans] Translation toggled: {_config.TranslationEnabled}");
                }

                if ((Input.GetKey(KeyCode.LeftAlt) || Input.GetKey(KeyCode.RightAlt)) && Input.GetKeyDown(KeyCode.R))
                {
                    _textHooks.SweepActiveSceneTexts();
                    Logger.LogInfo("[UniTrans] Forced UI sweep completed.");
                }

                if ((Input.GetKey(KeyCode.LeftAlt) || Input.GetKey(KeyCode.RightAlt)) && Input.GetKeyDown(KeyCode.M))
                {
                    _config.UnmosaicEnabled = !_config.UnmosaicEnabled;
                    if (_config.UnmosaicEnabled)
                        _unmosaic.Sweep(logSummary: true);
                    else
                        _unmosaic.RestoreAll();
                    Logger.LogInfo($"[UniTrans] Unmosaic toggled (Alt+M): {_config.UnmosaicEnabled}");
                }
            }
            catch { }

            // 1. Drain IPC commands from Desktop App on Unity main thread (ALWAYS runs even if another subsystem throws)
            _ipc.DrainIncoming(HandleIpcCommand, 24);

            // 2. Tick typewriter debouncer & dispatch micro-batched translation requests
            try
            {
                _textHooks.Tick();
                DispatchTranslationBatch();
            }
            catch { }

            // 3. Fast periodic scene text sweep (catches static prefabs & newly opened menus)
            _sweepTimer += dt;
            if (_sweepTimer >= 0.32f)
            {
                _sweepTimer = 0f;
                try { _textHooks.SweepActiveSceneTexts(); } catch { }
            }

            // 3b. Periodic universal unmosaic / uncensor sweep when enabled
            if (_config.UnmosaicEnabled)
            {
                _unmosaicTimer += dt;
                if (_unmosaicTimer >= 0.65f)
                {
                    _unmosaicTimer = 0f;
                    try { _unmosaic.Sweep(); } catch { }
                }
            }

            // 4. Apply frozen/locked stats & Speedhack smoothly
            _patcher?.TickSpeedhack();
            _freezeTimer += dt;
            if (_freezeTimer >= 0.1f)
            {
                _freezeTimer = 0f;
                try { _inspector.TickFreezes(); } catch { }
            }

            // 5. Heartbeat telemetry to Desktop App
            _heartbeatTimer += dt;
            if (_heartbeatTimer >= 2.0f && _ipc.IsConnected)
            {
                _heartbeatTimer = 0f;
                _ipc.Send(new Dictionary<string, object>
                {
                    ["type"] = "stats_heartbeat",
                    ["gameId"] = _config.GameId,
                    ["scene"] = SceneManager.GetActiveScene().name ?? "",
                    ["cachedCount"] = _cache.CachedCount,
                    ["hookedCount"] = _textHooks.HookedComponentCount,
                    ["translatedCount"] = _textHooks.TranslatedAppliedCount,
                    ["frozenCount"] = _inspector.FrozenCount,
                    ["translationEnabled"] = _config.TranslationEnabled,
                    ["unmosaicEnabled"] = _config.UnmosaicEnabled,
                    ["unmosaicCount"] = _unmosaic.AffectedCount,
                    ["activePatchCount"] = _patcher?.ActivePatchCount ?? 0,
                    ["timeScale"] = _patcher?.TargetTimeScale ?? 1.0f
                });
            }

            // 6. Periodic local cache save for offline playback
            _saveCacheTimer += dt;
            if (_saveCacheTimer >= 15.0f)
            {
                _saveCacheTimer = 0f;
                try { _cache.SaveToDisk(); } catch { }
            }
        }

        private void OnGUI()
        {
            _overlay?.Draw();
        }

        private void OnApplicationQuit()
        {
            _cache?.SaveToDisk();
            _ipc?.Dispose();
        }

        private void OnTextCaptured(string original, string translated, string componentType, string sceneName)
        {
            if (!_ipc.IsConnected) return;
            _ipc.Send(new Dictionary<string, object>
            {
                ["type"] = "text_captured",
                ["gameId"] = _config.GameId,
                ["original"] = original,
                ["translated"] = translated ?? "",
                ["componentType"] = componentType,
                ["sceneName"] = sceneName
            });
        }

        private void DispatchTranslationBatch()
        {
            if (!_ipc.IsConnected || !_config.TranslationEnabled) return;
            long nowMs = Environment.TickCount & int.MaxValue;
            var batch = _cache.PopBatchIfReady(nowMs, maxBatchSize: 32, flushIntervalMs: 40);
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

            _ipc.Send(new Dictionary<string, object>
            {
                ["type"] = "translate_batch",
                ["gameId"] = _config.GameId,
                ["items"] = items
            });
        }

        private Dictionary<string, object> BuildHelloMessage()
        {
            return new Dictionary<string, object>
            {
                ["type"] = "hello",
                ["gameId"] = _config.GameId,
                ["productName"] = Application.productName ?? "",
                ["companyName"] = Application.companyName ?? "",
                ["unityVersion"] = Application.unityVersion ?? "",
                ["backend"] = "mono",
                ["arch"] = IntPtr.Size == 8 ? "x64" : "x86",
                ["persistentDataPath"] = Application.persistentDataPath ?? "",
                ["dataPath"] = Application.dataPath ?? "",
                ["scene"] = SceneManager.GetActiveScene().name ?? ""
            };
        }

        private void HandleIpcCommand(Dictionary<string, object> msg)
        {
            var type = msg.GetString("type", "");
            var reqId = msg.GetString("requestId", "");

            switch (type)
            {
                case "translation_result":
                {
                    var packetLang = msg.GetString("targetLang", "");
                    if (!string.IsNullOrEmpty(packetLang) &&
                        !string.Equals(packetLang, _config.TargetLang, StringComparison.OrdinalIgnoreCase))
                    {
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
                                bool isRawFull = item.GetBool("isFullText", false);
                                string finalText = isRawFull
                                    ? RichTextProcessor.EnsureUnmasked(key, translatedMasked)
                                    : _cache.ApplyMaskedResult(key, translatedMasked);

                                if (isRawFull)
                                    _cache.Set(key, finalText);

                                if (!string.IsNullOrEmpty(finalText))
                                    _textHooks.ApplyTranslationForKey(key, finalText);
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
                        _cache.BulkLoad(entries, clearExisting);
                        _textHooks.RefreshAllTrackedDisplay(clearExisting);
                        _textHooks.SweepActiveSceneTexts();
                    }
                    if (!string.IsNullOrEmpty(reqId))
                        _ipc.SendResponse(reqId, true, new Dictionary<string, object> { ["cachedCount"] = _cache.CachedCount });
                    break;
                }

                case "set_config":
                {
                    bool prevUnmosaic = _config.UnmosaicEnabled;
                    string prevCachePath = _config.LocalCachePath;
                    _config.ApplyFromDict(msg);
                    if (!string.Equals(prevCachePath, _config.LocalCachePath, StringComparison.OrdinalIgnoreCase))
                        _cache.SetCachePathOnly(_config.LocalCachePath);
                    bool skipRefresh = msg.GetBool("skipRefresh", false);
                    if (!skipRefresh)
                    {
                        _textHooks.RefreshAllTrackedDisplay();
                        _textHooks.SweepActiveSceneTexts();
                    }
                    if (_config.UnmosaicEnabled)
                        _unmosaic.Sweep(logSummary: !prevUnmosaic);
                    else if (prevUnmosaic)
                        _unmosaic.RestoreAll();
                    if (!string.IsNullOrEmpty(reqId))
                        _ipc.SendResponse(reqId, true);
                    break;
                }

                case "unmosaic_sweep":
                {
                    if (!_config.UnmosaicEnabled) _config.UnmosaicEnabled = true;
                    var res = _unmosaic.Sweep(logSummary: true);
                    if (!string.IsNullOrEmpty(reqId))
                        _ipc.SendResponse(reqId, true, res);
                    break;
                }

                case "sweep_ui":
                {
                    _textHooks.SweepActiveSceneTexts();
                    if (!string.IsNullOrEmpty(reqId))
                        _ipc.SendResponse(reqId, true, new Dictionary<string, object> { ["hookedCount"] = _textHooks.HookedComponentCount });
                    break;
                }

                case "get_game_info":
                {
                    _ipc.SendResponse(reqId, true, BuildHelloMessage());
                    break;
                }

                case "stat_search":
                {
                    var query = msg.GetString("query", "");
                    var preset = msg.GetString("preset", "");
                    var includeUi = msg.GetBool("includeUi", false);
                    var hideConfigs = msg.GetBool("hideConfigs", true);
                    var maxResults = msg.GetInt("maxResults", 150);
                    var res = _inspector.SearchByNameDetailed(query, preset, includeUi, hideConfigs, maxResults);
                    Logger.LogInfo($"[StatScanner] search(q='{query}', preset='{preset}') -> {res.GetInt("returned")}/{res.GetInt("totalMatches")} in {res.GetInt("elapsedMs")}ms ({res.GetInt("scannedNodes")} nodes)");
                    _ipc.SendResponse(reqId, true, res);
                    break;
                }

                case "stat_scan_first":
                {
                    var mode = msg.GetString("mode", "exact");
                    var val = msg.GetString("value", "");
                    var valMax = msg.GetString("valueMax", "");
                    var valType = msg.GetString("valueType", "all");
                    var includeUi = msg.GetBool("includeUi", false);
                    var hideConfigs = msg.GetBool("hideConfigs", true);
                    var res = _inspector.FirstScan(mode, val, valMax, valType, includeUi, hideConfigs);
                    Logger.LogInfo($"[StatScanner] first_scan(mode='{mode}', val='{val}', type='{valType}') -> {res.GetInt("totalMatches")} matches in {res.GetInt("elapsedMs")}ms ({res.GetInt("scannedNodes")} nodes)");
                    _ipc.SendResponse(reqId, true, res);
                    break;
                }

                case "stat_scan_next":
                {
                    var mode = msg.GetString("mode", "changed");
                    var val = msg.GetString("value", "");
                    var valMax = msg.GetString("valueMax", "");
                    var res = _inspector.NextScan(mode, val, valMax);
                    _ipc.SendResponse(reqId, true, res);
                    break;
                }

                case "stat_scan_reset":
                {
                    _inspector.ResetScan();
                    _ipc.SendResponse(reqId, true);
                    break;
                }

                case "stat_refresh":
                {
                    var rawIds = msg.GetList("ids");
                    var ids = new List<string>();
                    if (rawIds != null)
                        foreach (var r in rawIds)
                            if (r != null) ids.Add(r.ToString());
                    var refreshed = _inspector.RefreshEntries(ids);
                    _ipc.SendResponse(reqId, true, new Dictionary<string, object> { ["items"] = refreshed });
                    break;
                }

                case "stat_write":
                {
                    var id = msg.GetString("id", "");
                    var val = msg.GetString("value", "");
                    var useSetter = msg.GetBool("useSetter", true);
                    var (ok, err, updated) = _inspector.WriteValue(id, val, useSetter);
                    _ipc.SendResponse(reqId, ok, updated, err);
                    break;
                }

                case "stat_freeze":
                {
                    var id = msg.GetString("id", "");
                    var val = msg.GetString("value", "");
                    var enabled = msg.GetBool("enabled", true);
                    var useSetter = msg.GetBool("useSetter", true);
                    var (ok, err) = _inspector.SetFreeze(id, val, enabled, useSetter);
                    _ipc.SendResponse(reqId, ok, new Dictionary<string, object> { ["frozen"] = _inspector.GetFrozenList() }, err);
                    break;
                }

                case "stat_list_methods":
                {
                    var id = msg.GetString("id", "");
                    var methods = _inspector.ListMethodsForEntry(id);
                    _ipc.SendResponse(reqId, true, new Dictionary<string, object> { ["methods"] = methods });
                    break;
                }

                case "stat_invoke_method":
                {
                    var id = msg.GetString("id", "");
                    var methodName = msg.GetString("methodName", "");
                    var args = msg.GetList("args");
                    var (ok, ret, err) = _inspector.InvokeMethodOnEntry(id, methodName, args);
                    _ipc.SendResponse(reqId, ok, new Dictionary<string, object> { ["returnValue"] = ret ?? "" }, err);
                    break;
                }

                case "es3_get_keys":
                {
                    var keys = _es3Hook != null ? _es3Hook.CollectAllKeys() : new List<Dictionary<string, object>>();
                    _ipc.SendResponse(reqId, true, new Dictionary<string, object>
                    {
                        ["hasEs3"] = _es3Hook != null && _es3Hook.HasEs3,
                        ["keys"] = keys
                    });
                    break;
                }

                case "patch_search":
                {
                    var q = msg.GetString("query", "");
                    var preset = msg.GetString("preset", "");
                    var max = msg.GetInt("maxResults", 120);
                    var res = _patcher.SearchMethods(q, preset, max);
                    _ipc.SendResponse(reqId, true, res);
                    break;
                }

                case "patch_apply":
                {
                    var methodKey = msg.GetString("methodKey", "");
                    var action = msg.GetString("action", "skip");
                    var numVal = msg.GetDouble("numericValue", 0);
                    var onlyPos = msg.GetBool("onlyPositive", true);
                    var (ok, rule, err) = _patcher.ApplyPatch(methodKey, action, numVal, onlyPos);
                    _ipc.SendResponse(reqId, ok, new Dictionary<string, object>
                    {
                        ["rule"] = rule?.ToDict(),
                        ["activePatches"] = _patcher.GetActivePatchList(),
                        ["timeScale"] = _patcher.TargetTimeScale
                    }, err);
                    break;
                }

                case "patch_remove":
                {
                    var methodKey = msg.GetString("methodKey", "");
                    _patcher.RemovePatch(methodKey);
                    _ipc.SendResponse(reqId, true, new Dictionary<string, object>
                    {
                        ["activePatches"] = _patcher.GetActivePatchList(),
                        ["timeScale"] = _patcher.TargetTimeScale
                    });
                    break;
                }

                case "patch_clear_all":
                {
                    int removed = _patcher.ClearAllPatches();
                    _ipc.SendResponse(reqId, true, new Dictionary<string, object>
                    {
                        ["removedCount"] = removed,
                        ["activePatches"] = _patcher.GetActivePatchList(),
                        ["timeScale"] = _patcher.TargetTimeScale
                    });
                    break;
                }

                case "patch_list_active":
                {
                    _ipc.SendResponse(reqId, true, new Dictionary<string, object>
                    {
                        ["activePatches"] = _patcher.GetActivePatchList(),
                        ["timeScale"] = _patcher.TargetTimeScale
                    });
                    break;
                }

                case "patch_set_timescale":
                {
                    float scale = (float)msg.GetDouble("timeScale", 1.0);
                    _patcher.SetTimeScale(scale);
                    if (!string.IsNullOrEmpty(reqId))
                    {
                        _ipc.SendResponse(reqId, true, new Dictionary<string, object>
                        {
                            ["timeScale"] = _patcher.TargetTimeScale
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
                                var (ok, _, _) = _patcher.ApplyPatch(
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
                        _ipc.SendResponse(reqId, true, new Dictionary<string, object>
                        {
                            ["appliedCount"] = applied,
                            ["activePatches"] = _patcher.GetActivePatchList()
                        });
                    }
                    break;
                }

                case "playerprefs_set":
                {
                    var key = msg.GetString("key", "");
                    var valueType = msg.GetString("valueType", "string").ToLowerInvariant();
                    var valStr = msg.GetString("value", "");
                    try
                    {
                        if (valueType == "int")
                            PlayerPrefs.SetInt(key, Convert.ToInt32(valStr));
                        else if (valueType == "float")
                            PlayerPrefs.SetFloat(key, Convert.ToSingle(valStr, System.Globalization.CultureInfo.InvariantCulture));
                        else
                            PlayerPrefs.SetString(key, valStr);
                        PlayerPrefs.Save();
                        _ipc.SendResponse(reqId, true);
                    }
                    catch (Exception ex)
                    {
                        _ipc.SendResponse(reqId, false, null, ex.Message);
                    }
                    break;
                }
            }
        }
    }
}
