using System;
using System.Collections.Generic;

namespace UniTrans.Core.Inspector
{
    /// <summary>
    /// Curated English + Japanese (Kanji/Romaji) keywords for Unity RPG/VN/R18 stat discovery,
    /// plus smart SaveData vs ConfigTable vs UI classification so users focus only on real mutable save data.
    /// </summary>
    public static class PresetKeywords
    {
        public static readonly Dictionary<string, string[]> Presets = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
        {
            ["money"] = new[]
            {
                "money", "gold", "coin", "yen", "cash", "credit", "fund", "currency", "wealth",
                "shojikin", "okane", "kane", "golds", "wallet", "gem", "diamond", "silver",
                "所持金", "お金", "資金", "通貨"
            },
            ["stats"] = new[]
            {
                "hp", "mp", "sp", "ep", "exp", "level", "lv", "atk", "def", "str", "agi", "vit",
                "dex", "luk", "int", "stamina", "energy", "ap", "bp", "tp", "point", "pt", "score",
                "skill", "status", "param", "power", "maxhp", "maxmp", "fatigue", "stress", "charm",
                "physique", "intelligence", "virtue", "体力", "気力", "経験値", "レベル", "攻撃", "防御"
            },
            ["affection_lust"] = new[]
            {
                "love", "affection", "favor", "trust", "bond", "like", "heart", "intimacy", "romance",
                "koukan", "koukando", "shinai", "好感度", "親愛", "愛情", "favorability", "mood",
                "lust", "lewd", "ero", "ecchi", "libido", "arousal", "pleasure", "ecstasy", "orgasm",
                "climax", "kando", "inran", "hatsujou", "ahe", "corruption", "submit", "obedience",
                "desire", "sensitiv", "semen", "cum", "h_point", "hpoint", "sex", "role", "npc",
                "淫乱", "感度", "快感", "発情", "性欲", "堕落", "調教", "絶頂", "興奮", "欲情", "屈服"
            },
            ["flags_unlock"] = new[]
            {
                "flag", "unlock", "gallery", "cg", "scene", "recall", "open", "clear", "ending",
                "end", "true", "event", "route", "mode", "debug", "cheat", "album", "omake",
                "kaisou", "memory", "completed", "story", "quest", "day", "time", "stage",
                "回想", "解放", "フラグ", "シーン", "実績"
            },
            ["inventory"] = new[]
            {
                "item", "count", "num", "qty", "quantity", "stock", "bag", "inv", "inventory",
                "ammo", "key", "ticket", "potion", "consumable", "equip", "weapon", "armor", "prop",
                "アイテム", "所持数", "個数"
            }
        };

        private static readonly string[] SaveDataHints =
        {
            "savedata", "save_data", "playerdata", "player_data", "userdata", "user_data",
            "gamedata", "game_data", "archive", "save", "gamemanager", "gamecontrol", "gamestate",
            "status", "param", "flag", "chara", "heroine", "actor", "inventory", "bag",
            "progress", "profile", "record", "systemdata", "wallet", "currency", "variable",
            "scenario", "adv", "role", "player"
        };

        private static readonly string[] ConfigTableHints =
        {
            "config_", "configinfo", "cginfo", "masterdata", "mastertable", "staticdata",
            "tabledata", "datatable", "gamedefine", "define", "template", "desc_", "newsinfo",
            "eventtalk", "eventaction", "virtuecginfo", "npccginfo", "spreadsheet", "csv", "jsonconfig"
        };

        private static readonly string[] GraphicAssetNoiseHints =
        {
            "spine", "atlas", "skeleton", "unityengine.ui", "tmpro", "textmesh", "canvas",
            "recttransform", "transform", "slider", "scrollbar", "scrollrect", "image", "rawimage",
            "button", "toggle", "dropdown", "inputfield", "layout", "graphic", "renderer", "collider",
            "rigidbody", "animator", "animation", "audio", "camera", "light", "particle", "mesh",
            "shader", "material", "texture", "sprite", "font", "eventtrigger", "eventsystem",
            "mask", "shadow", "outline", "tooltip", "windowui", "uipanel", "uitext", "hud"
        };

        public static bool IsHeavyNonGameplayType(Type type)
        {
            if (type == null) return true;
            var full = (type.FullName ?? type.Name ?? string.Empty).ToLowerInvariant();
            if (full.StartsWith("spine.") || full.Contains("spineatlas") || full.Contains("skeletondata") ||
                full.StartsWith("tmpro.") || full.StartsWith("unityengine.textcore") ||
                full.StartsWith("unityengine.ui.") || full.StartsWith("unityengine.rendering") ||
                full.StartsWith("unityengine.u2d") || full.StartsWith("unityengine.audio") ||
                full.Contains("fontasset") || full.Contains("spriteasset") || full.Contains("atlasasset") ||
                full.Contains("meshrenderer") || full.Contains("material") || full.Contains("texture") ||
                full.Contains("audioclip") || full.Contains("animationclip") || full.Contains("shader"))
            {
                return true;
            }
            return false;
        }

        public static (string Category, int Score) Classify(string rootTypeName, string assemblyName, string fullPath)
        {
            string lowerRoot = (rootTypeName ?? string.Empty).ToLowerInvariant();
            string lowerAsm = (assemblyName ?? string.Empty).ToLowerInvariant();
            string lowerPath = (fullPath ?? string.Empty).ToLowerInvariant();

            // 1. Graphic / Spine / Atlas / UI assets ALWAYS get deprioritized (even if named "player_ron_Atlas"!)
            for (int i = 0; i < GraphicAssetNoiseHints.Length; i++)
            {
                if (lowerRoot.Contains(GraphicAssetNoiseHints[i]) ||
                    lowerPath.Contains("atlas") ||
                    lowerPath.Contains("skeleton") ||
                    lowerPath.Contains(".regions[") ||
                    lowerAsm.StartsWith("unityengine") ||
                    lowerAsm.StartsWith("unity.textmeshpro") ||
                    lowerAsm.StartsWith("spine"))
                {
                    return ("UI_DISPLAY", -100);
                }
            }

            // 2. Read-only Static Config / Info / Master Data tables (e.g. b.config_NewsInfo, b.npcCgInfo, b.virtueCgInfo)
            for (int i = 0; i < ConfigTableHints.Length; i++)
            {
                if (lowerRoot.Contains(ConfigTableHints[i]) || lowerPath.Contains(ConfigTableHints[i]))
                {
                    return ("CONFIG_TABLE", -30);
                }
            }

            int score = 0;
            if (lowerAsm.Contains("assembly-csharp") ||
                (!lowerAsm.StartsWith("system") && !lowerAsm.StartsWith("mscorlib") && !lowerAsm.StartsWith("unity")))
            {
                score += 40;
            }

            for (int i = 0; i < SaveDataHints.Length; i++)
            {
                if (lowerRoot.Contains(SaveDataHints[i]) || lowerPath.Contains(SaveDataHints[i]))
                {
                    score += 75;
                    return ("SAVE_DATA", score);
                }
            }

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
