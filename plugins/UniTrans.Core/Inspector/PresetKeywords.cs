using System;
using System.Collections.Generic;

namespace UniTrans.Core.Inspector
{
    /// <summary>
    /// Curated English + Japanese (Kanji/Romaji) keywords for Unity RPG/VN/R18 stat discovery,
    /// plus smart SaveData vs UI classification so users never edit useless UI display copies.
    /// </summary>
    public static class PresetKeywords
    {
        public static readonly Dictionary<string, string[]> Presets = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
        {
            ["money"] = new[]
            {
                "money", "gold", "coin", "yen", "cash", "credit", "fund", "currency", "wealth",
                "shojikin", "okane", "kane", "golds", "wallet", "所持金", "お金", "資金", "通貨"
            },
            ["stats"] = new[]
            {
                "hp", "mp", "sp", "ep", "exp", "level", "lv", "atk", "def", "str", "agi", "vit",
                "dex", "luk", "int", "stamina", "energy", "ap", "bp", "tp", "point", "pt", "score",
                "skill", "status", "param", "power", "maxhp", "maxmp", "fatigue", "stress",
                "体力", "気力", "経験値", "レベル", "攻撃", "防御", "スタミナ"
            },
            ["affection_lust"] = new[]
            {
                "love", "affection", "favor", "trust", "bond", "like", "heart", "intimacy", "romance",
                "koukan", "koukando", "shinai", "好感度", "親愛", "愛情",
                "lust", "lewd", "ero", "ecchi", "libido", "arousal", "pleasure", "ecstasy", "orgasm",
                "climax", "kando", "inran", "hatsujou", "ahe", "corruption", "submit", "obedience",
                "desire", "charm", "sensitiv", "semen", "cum", "h_point", "hpoint", "sex",
                "淫乱", "感度", "快感", "発情", "性欲", "堕落", "調教", "絶頂", "興奮", "欲情", "屈服"
            },
            ["flags_unlock"] = new[]
            {
                "flag", "unlock", "gallery", "cg", "scene", "recall", "open", "clear", "ending",
                "end", "true", "event", "route", "mode", "debug", "cheat", "album", "omake",
                "kaisou", "memory", "completed", "回想", "解放", "フラグ", "シーン", "実績"
            },
            ["inventory"] = new[]
            {
                "item", "count", "num", "qty", "quantity", "stock", "bag", "inv", "inventory",
                "ammo", "key", "ticket", "potion", "consumable", "equip", "weapon", "armor",
                "アイテム", "所持数", "個数"
            }
        };

        private static readonly string[] SaveDataHints =
        {
            "save", "data", "player", "gamemanager", "gamecontrol", "gamestate", "status",
            "param", "flag", "user", "chara", "heroine", "actor", "inventory", "global",
            "progress", "profile", "record", "systemdata", "savedata", "master", "wallet",
            "currency", "stat", "variable", "scenario", "adv"
        };

        private static readonly string[] UiNoiseHints =
        {
            "unityengine.ui", "tmpro", "textmesh", "canvas", "recttransform", "transform",
            "slider", "scrollbar", "scrollrect", "image", "rawimage", "button", "toggle",
            "dropdown", "inputfield", "layout", "graphic", "renderer", "collider", "rigidbody",
            "animator", "animation", "audio", "camera", "light", "particle", "mesh", "shader",
            "material", "eventtrigger", "eventsystem", "mask", "shadow", "outline", "view",
            "hud", "tooltip", "windowui", "uipanel", "uitext"
        };

        public static (string Category, int Score) Classify(string rootTypeName, string assemblyName, string fullPath)
        {
            string lowerRoot = (rootTypeName ?? string.Empty).ToLowerInvariant();
            string lowerAsm = (assemblyName ?? string.Empty).ToLowerInvariant();
            string lowerPath = (fullPath ?? string.Empty).ToLowerInvariant();

            // Check engine/UI noise first
            for (int i = 0; i < UiNoiseHints.Length; i++)
            {
                if (lowerRoot.Contains(UiNoiseHints[i]) || lowerAsm.StartsWith("unityengine") || lowerAsm.StartsWith("unity.textmeshpro"))
                    return ("UI_DISPLAY", -80);
            }

            int score = 0;
            if (lowerAsm.Contains("assembly-csharp") || (!lowerAsm.StartsWith("system") && !lowerAsm.StartsWith("mscorlib") && !lowerAsm.StartsWith("unity")))
                score += 40;

            for (int i = 0; i < SaveDataHints.Length; i++)
            {
                if (lowerRoot.Contains(SaveDataHints[i]) || lowerPath.Contains(SaveDataHints[i]))
                {
                    score += 70;
                    return ("SAVE_DATA", score);
                }
            }

            if (lowerPath.Contains("ui") && (lowerPath.Contains("text") || lowerPath.Contains("label") || lowerPath.Contains("gauge") || lowerPath.Contains("bar")))
                return ("UI_DISPLAY", -40);

            return ("GAME_LOGIC", score);
        }

        public static bool MatchesQueryOrPreset(string text, string query, string preset)
        {
            if (string.IsNullOrEmpty(text)) return false;
            string lower = text.ToLowerInvariant();

            bool matchesPreset = true;
            if (!string.IsNullOrWhiteSpace(preset) && Presets.TryGetValue(preset.Trim(), out var keywords))
            {
                matchesPreset = false;
                for (int i = 0; i < keywords.Length; i++)
                {
                    if (lower.Contains(keywords[i]))
                    {
                        matchesPreset = true;
                        break;
                    }
                }
            }

            if (!matchesPreset) return false;
            if (string.IsNullOrWhiteSpace(query)) return true;

            var parts = query.Trim().ToLowerInvariant().Split(new[] { ' ', ',' }, StringSplitOptions.RemoveEmptyEntries);
            for (int i = 0; i < parts.Length; i++)
            {
                if (!lower.Contains(parts[i]))
                    return false;
            }
            return true;
        }
    }
}
