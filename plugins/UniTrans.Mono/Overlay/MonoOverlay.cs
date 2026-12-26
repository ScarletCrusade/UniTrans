using System;
using UnityEngine;
using UniTrans.Core.Inspector;
using UniTrans.Core.Protocol;
using UniTrans.Core.Translation;
using UniTrans.Mono.Hooks;
using UniTrans.Mono.Visual;

namespace UniTrans.Mono.Overlay
{
    /// <summary>
    /// Compact in-game quick control panel toggled via F8 (plus Alt+T translation, Alt+M unmosaic, Alt+R sweep).
    /// </summary>
    public sealed class MonoOverlay
    {
        private readonly RuntimeConfig _config;
        private readonly IpcClient _ipc;
        private readonly TranslationCache _cache;
        private readonly MonoTextHooks _hooks;
        private readonly ManagedInspectorEngine _inspector;
        private readonly MonoUnmosaicEngine _unmosaic;

        private Rect _windowRect = new Rect(24, 24, 345, 355);

        public MonoOverlay(
            RuntimeConfig config,
            IpcClient ipc,
            TranslationCache cache,
            MonoTextHooks hooks,
            ManagedInspectorEngine inspector,
            MonoUnmosaicEngine unmosaic)
        {
            _config = config;
            _ipc = ipc;
            _cache = cache;
            _hooks = hooks;
            _inspector = inspector;
            _unmosaic = unmosaic;
        }

        public void Draw()
        {
            if (!_config.OverlayVisible) return;
            _windowRect = GUI.Window(948271, _windowRect, DrawWindow, "UniTrans Studio — Quick HUD (F8)");
        }

        private void DrawWindow(int id)
        {
            GUILayout.BeginVertical();

            var statusText = _ipc.IsConnected ? "Desktop App: CONNECTED" : "Desktop App: OFFLINE (Local Cache)";
            GUILayout.Label(statusText);
            GUILayout.Label($"Cached: {_cache.CachedCount} | Hooked UI: {_hooks.HookedComponentCount} | Frozen: {_inspector.FrozenCount}");

            GUILayout.Space(6);
            bool newTrans = GUILayout.Toggle(_config.TranslationEnabled, " Translation Enabled (Alt+T)");
            if (newTrans != _config.TranslationEnabled)
            {
                _config.TranslationEnabled = newTrans;
                _hooks.RefreshAllTrackedDisplay();
            }

            bool newAutoResize = GUILayout.Toggle(_config.AutoResizeUi, " Auto-Fit UI Text Size");
            if (newAutoResize != _config.AutoResizeUi)
            {
                _config.AutoResizeUi = newAutoResize;
                _hooks.RefreshAllTrackedDisplay();
            }

            bool newForceFont = GUILayout.Toggle(_config.ForceFontOverride, " Force Fallback Font Override");
            if (newForceFont != _config.ForceFontOverride)
            {
                _config.ForceFontOverride = newForceFont;
                _hooks.RefreshAllTrackedDisplay();
            }

            bool newUnmosaic = GUILayout.Toggle(_config.UnmosaicEnabled, $" Unmosaic / Uncensor (Alt+M) [{_unmosaic?.AffectedCount ?? 0}]");
            if (newUnmosaic != _config.UnmosaicEnabled)
            {
                _config.UnmosaicEnabled = newUnmosaic;
                if (_config.UnmosaicEnabled) _unmosaic?.Sweep(logSummary: true);
                else _unmosaic?.RestoreAll();
            }

            GUILayout.BeginHorizontal();
            GUILayout.Label($"Font Scale: {_config.FontScale:0.00}x", GUILayout.Width(130));
            float newScale = GUILayout.HorizontalSlider(_config.FontScale, 0.65f, 1.35f);
            if (Math.Abs(newScale - _config.FontScale) > 0.02f)
            {
                _config.FontScale = newScale;
            }
            GUILayout.EndHorizontal();

            GUILayout.BeginHorizontal();
            if (GUILayout.Button("Sweep Scene UI (Alt+R)"))
                _hooks.SweepActiveSceneTexts();
            if (GUILayout.Button("Save Cache"))
                _cache.SaveToDisk();
            GUILayout.EndHorizontal();

            var frozen = _inspector.GetFrozenList();
            if (frozen.Count > 0)
            {
                GUILayout.Space(8);
                GUILayout.Label("Locked / Frozen Stats:");
                for (int i = 0; i < Math.Min(frozen.Count, 5); i++)
                {
                    var f = frozen[i];
                    var fId = f["id"].ToString();
                    var fPath = f["path"].ToString();
                    if (fPath.Length > 26) fPath = "..." + fPath.Substring(fPath.Length - 23);
                    GUILayout.BeginHorizontal();
                    GUILayout.Label($"{fPath} = {f["value"]}");
                    if (GUILayout.Button("X", GUILayout.Width(24)))
                        _inspector.SetFreeze(fId, "", false);
                    GUILayout.EndHorizontal();
                }
            }

            GUILayout.Space(6);
            GUILayout.Label("Shortcuts: F8 HUD | Alt+T Trans | Alt+M Unmosaic | Alt+R Rescan");
            GUILayout.EndVertical();

            GUI.DragWindow(new Rect(0, 0, 10000, 24));
        }
    }
}
