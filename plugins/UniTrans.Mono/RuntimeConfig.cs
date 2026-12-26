using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using UniTrans.Core.Protocol;

namespace UniTrans.Mono
{
    public sealed class RuntimeConfig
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

        public static RuntimeConfig Load(string pluginDir)
        {
            var cfg = new RuntimeConfig
            {
                LocalCachePath = Path.Combine(pluginDir, "translations_cache.json")
            };

            var configPath = Path.Combine(pluginDir, "unitrans_runtime.json");
            if (!File.Exists(configPath))
                return cfg;

            try
            {
                var json = File.ReadAllText(configPath, Encoding.UTF8);
                var dict = MiniJson.DeserializeObject(json);
                if (dict != null)
                {
                    cfg.ApplyFromDict(dict);
                }
            }
            catch
            {
                // Use defaults if config unreadable
            }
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
}
