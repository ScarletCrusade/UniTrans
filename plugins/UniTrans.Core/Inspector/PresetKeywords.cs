using System;
using System.Collections.Generic;

namespace UniTrans.Core.Inspector
{
    /// <summary>
    /// Curated English + Japanese (Kanji/Romaji) keywords for Unity RPG/VN/R18 stat discovery,
    /// using camelCase/identifier token boundaries so short keywords ("ap", "gem", "story", "def")
    /// never cause false positives inside unrelated words ("HappyGame", "LanguageMgr", "m_historyData").
    /// </summary>
    public static class PresetKeywords
    {
        public static readonly Dictionary<string, string[]> Presets = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
        {
            ["money"] = new[]
            {
                "money", "gold", "coin", "yen", "cash", "credit", "fund", "funds", "currency", "wealth",
                "shojikin", "okane", "kane", "golds", "wallet", "gem", "diamond", "silver",
                "所持金", "お金", "資金", "通貨", "金錢"
            },
            ["stats"] = new[]
            {
                "hp", "mp", "sp", "ep", "exp", "level", "lv", "atk", "def", "str", "agi", "vit",
                "dex", "luk", "int", "stamina", "energy", "ap", "bp", "tp", "point", "pt", "score",
                "skill", "status", "param", "parameter", "parameters", "power", "maxhp", "maxmp",
                "fatigue", "stress", "charm", "charisma", "physique", "intelligence", "virtue",
                "actionpoint", "subs", "subscriber", "subscribers", "fan", "fans",
                "gaming", "dancing", "sing", "planning", "conversation",
                "体力", "気力", "経験値", "レベル", "攻撃", "防御", "魅力"
            },
            ["affection_lust"] = new[]
            {
                "love", "affection", "favor", "trust", "bond", "like", "heart", "intimacy", "romance",
                "koukan", "koukando", "shinai", "好感度", "親愛", "愛情", "favorability", "mood",
                "lust", "lewd", "ero", "ecchi", "libido", "arousal", "pleasure", "ecstasy", "orgasm",
                "climax", "kando", "inran", "hatsujou", "ahe", "corruption", "submit", "obedience",
                "desire", "sensitiv", "semen", "cum", "h_point", "hpoint", "sex", "role",
                "淫乱", "感度", "快感", "発情", "性欲", "堕落", "調教", "絶頂", "興奮", "欲情", "屈服"
            },
            ["flags_unlock"] = new[]
            {
                "flag", "unlock", "gallery", "cg", "allcg", "recall", "clear", "ending",
                "event", "consumed", "route", "debug", "cheat", "album", "omake",
                "kaisou", "memory", "completed", "quest", "stage",
                "superman", "god", "collider", "golden", "finger", "achievement", "photo",
                "回想", "解放", "フラグ", "シーン", "実績"
            },
            ["inventory"] = new[]
            {
                "item", "count", "num", "qty", "quantity", "stock", "bag", "inv", "inventory",
                "ammo", "key", "ticket", "potion", "consumable", "equip", "weapon", "armor", "prop",
                "bait", "goods", "アイテム", "所持数", "個数"
            }
        };

        private static readonly string[] SaveDataHints =
        {
            "savedata", "save_data", "playerdata", "player_data", "playdata", "play_data",
            "pubdata", "userdata", "user_data",
            "gamedata", "game_data", "archive", "save", "gamemanager", "gamecontrol", "gamestate",
            "status", "param", "flag", "chara", "heroine", "actor", "inventory", "bag",
            "progress", "profile", "record", "systemdata", "wallet", "currency", "variable",
            "scenario", "adv", "role", "player", "unlockallcg", "superman"
        };

        private static readonly string[] ConfigTableHints =
        {
            "config_", "configinfo", "configdata", "settingdata", "eventsetting", "heroinesetting",
            "gatheritemdata", "cginfo", "masterdata", "mastertable", "staticdata",
            "tabledata", "datatable", "gamedefine", "define", "template", "desc_", "newsinfo",
            "eventtalk", "eventaction", "virtuecginfo", "npccginfo", "spreadsheet", "csv", "jsonconfig",
            "preferenceobject", "gamepreference", "eventobject", "taskobject", "actionobject",
            "itemdataobject", "gallerydataobject", "parameterobject", "encounterobject", "dialogobject"
        };

        private static readonly string[] GraphicAssetNoiseHints =
        {
            "spine", "atlas", "skeleton", "unityengine.ui", "tmpro", "textmesh", "canvas",
            "recttransform", "transform", "slider", "scrollbar", "scrollrect", "image", "rawimage",
            "button", "toggle", "dropdown", "inputfield", "layout", "graphic", "renderer", "collider",
            "rigidbody", "animator", "animation", "audio", "camera", "light", "particle", "mesh",
            "shader", "material", "texture", "sprite", "font", "eventtrigger", "eventsystem",
            "mask", "shadow", "outline", "tooltip", "windowui", "uipanel", "uitext", "hud",
            "adx2", "criware", "criatom", "crifs", "fmod", "wwise"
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
                full.Contains("audioclip") || full.Contains("animationclip") || full.Contains("shader") ||
                full.Contains("adx2") || full.Contains("criware") || full.Contains("criatom") || full.Contains("crifs"))
            {
                return true;
            }
            return false;
        }

        public static bool IsStaticConfigType(Type type)
        {
            if (type == null) return false;
            var name = type.Name ?? string.Empty;
            var lower = name.ToLowerInvariant();

            // Never treat live player/save runtime data containers as static config tables!
            if (lower.Contains("playerdata") || lower.Contains("playdata") || lower.Contains("savedata") ||
                lower.Contains("userdata") || lower.Contains("gamestate") || lower.Contains("runtimedata") ||
                lower.Contains("savemgr"))
            {
                return false;
            }

            if (lower.EndsWith("cginfo") || lower.EndsWith("configinfo") || lower.EndsWith("configdata") ||
                lower.EndsWith("settingdata") || lower.EndsWith("settinglist") || lower.EndsWith("paramsetting") ||
                (lower.EndsWith("itemdata") && !lower.Contains("player") && !lower.Contains("inventory") && !lower.Contains("save")) ||
                lower.EndsWith("masterdata") ||
                lower.EndsWith("tabledata") || lower.EndsWith("datatable") || lower.StartsWith("config_") ||
                (lower.StartsWith("language") && lower.Contains("cg")) ||
                lower.StartsWith("eventtalk") || lower.StartsWith("eventaction") ||
                lower.EndsWith("preferenceobject") || lower.EndsWith("preferences") ||
                lower.EndsWith("eventobject") || lower.EndsWith("taskobject") ||
                lower.EndsWith("actionobject") || lower.EndsWith("itemdataobject") ||
                lower.EndsWith("gallerydataobject") || lower.EndsWith("parameterobject") ||
                lower.EndsWith("encounterobject") || lower.EndsWith("dialogobject") ||
                lower.EndsWith("settingobject") || lower.EndsWith("configobject") ||
                lower.EndsWith("catalog") || lower.EndsWith("database"))
            {
                return true;
            }
            return false;
        }

        /// <summary>
        /// Priority tier for root scanning order:
        /// 0 = Highest (SaveMgr / Global / PlayerData / Wallet / Bag / Status)
        /// 1 = Normal gameplay scripts
        /// 2 = Noisy infrastructure managers (Language / Audio / Asset / Pool / UI / Event)
        /// </summary>
        public static int GetRootScanTier(string typeOrObjName)
        {
            if (string.IsNullOrEmpty(typeOrObjName)) return 1;
            var lower = typeOrObjName.ToLowerInvariant();

            if (lower.Contains("language") || lower.Contains("audio") || lower.Contains("sound") ||
                lower.Contains("music") || lower.Contains("asset") || lower.Contains("resource") ||
                lower.Contains("pool") || lower.Contains("tween") || lower.Contains("camera") ||
                lower.Contains("canvas") || lower.Contains("weather") || lower.Contains("footprint") ||
                lower.Contains("resolution") || lower.Contains("prompt") || lower.Contains("steam") ||
                lower.Contains("analytics") || lower.Contains("input") || lower.Contains("eventmgr") ||
                lower.Contains("network") || lower.Contains("spine"))
            {
                return 2;
            }

            if (lower.Contains("save") || lower.Contains("global") || lower.Contains("player") ||
                lower.Contains("playdata") || lower.Contains("pubdata") ||
                lower.Contains("userdata") || lower.Contains("gamedata") || lower.Contains("wallet") ||
                lower.Contains("inventory") || lower.Contains("bag") || lower.Contains("status") ||
                lower.Contains("statmgr") || lower.Contains("attributemgr") || lower.Contains("goldenfinger") ||
                lower.Contains("gallery") || lower.Contains("chara") || lower.Contains("hero") ||
                lower.Contains("archive") || lower.Contains("profile") || lower.Contains("progress"))
            {
                return 0;
            }

            return 1;
        }

        public static (string Category, int Score) Classify(string rootTypeName, string assemblyName, string fullPath)
        {
            string lowerRoot = (rootTypeName ?? string.Empty).ToLowerInvariant();
            string lowerAsm = (assemblyName ?? string.Empty).ToLowerInvariant();
            string lowerPath = (fullPath ?? string.Empty).ToLowerInvariant();

            // 1. Graphic / Spine / Atlas / UI assets ALWAYS get deprioritized (even if named "player_ron_Atlas"!)
            // Exception: gameplay bool flags like m_ignoreHeroCollider on Global/Player controllers
            bool isGameplayFlagException = lowerPath.Contains("ignoreherocollider") || lowerPath.Contains("unlockallcg");
            if (!isGameplayFlagException)
            {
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

        /// <summary>
        /// Extracts the meaningful leaf identifier (last field/property, dictionary key, or [index:Label]
        /// for generic value-holder leaves like KeyedObject.m_value / Value / Amount).
        /// E.g. "PlayerDataObject.m_cache.m_parameters.m_values[0:currency].m_value" -> "currency"
        ///      "HappyGame.SaveMgr.data.m_firstData.goodsCount[coin]" -> "coin"
        ///      "Global.Global.m_unlockAllCG" -> "m_unlockAllCG"
        /// </summary>
        public static string ExtractLeafName(string path)
        {
            if (string.IsNullOrEmpty(path)) return string.Empty;
            if (path.EndsWith("]", StringComparison.Ordinal))
            {
                int open = path.LastIndexOf('[');
                if (open >= 0 && open < path.Length - 2)
                {
                    var key = path.Substring(open + 1, path.Length - open - 2);
                    int colon = key.IndexOf(':');
                    if (colon >= 0 && colon < key.Length - 1)
                        return key.Substring(colon + 1);
                    if (!int.TryParse(key, out _))
                        return key;
                    path = path.Substring(0, open);
                }
            }
            int dot = path.LastIndexOf('.');
            string leaf = dot >= 0 && dot < path.Length - 1 ? path.Substring(dot + 1) : path;

            // If leaf is a generic container value ("m_value", "value", "amount", "val", "count"),
            // check if the immediate parent is a labeled list item like "...[0:currency].m_value" -> return "currency"!
            if (dot > 0 && IsGenericValueFieldName(leaf))
            {
                var parent = path.Substring(0, dot);
                if (parent.EndsWith("]", StringComparison.Ordinal))
                {
                    int open = parent.LastIndexOf('[');
                    if (open >= 0 && open < parent.Length - 2)
                    {
                        var key = parent.Substring(open + 1, parent.Length - open - 2);
                        int colon = key.IndexOf(':');
                        if (colon >= 0 && colon < key.Length - 1)
                            return key.Substring(colon + 1);
                        if (!int.TryParse(key, out _))
                            return key;
                    }
                }
            }

            return leaf;
        }

        private static bool IsGenericValueFieldName(string name)
        {
            var l = (name ?? string.Empty).ToLowerInvariant();
            return l == "value" || l == "m_value" || l == "_value" || l == "val" ||
                   l == "amount" || l == "m_amount" || l == "count" || l == "m_count" || l == "num";
        }

        public static bool IsNoiseMetadataFieldName(string name)
        {
            var l = (name ?? string.Empty).ToLowerInvariant();
            return l == "key" || l == "m_key" || l == "_key" ||
                   l == "id" || l == "m_id" || l == "_id" ||
                   l == "altid" || l == "m_altid" ||
                   l == "guid" || l == "m_guid" ||
                   l == "name" || l == "m_name" || l == "altname" || l == "m_altname" ||
                   l == "note" || l == "m_note" ||
                   l == "desc" || l == "description" || l == "m_description" ||
                   l == "title" || l == "m_title" ||
                   l == "label" || l == "m_label" ||
                   l == "siblingindex" || l == "m_siblingindex" ||
                   l == "priority" || l == "m_priority" ||
                   l == "type" || l == "m_type" ||
                   l == "category" || l == "m_category" ||
                   l == "ownerid" || l == "m_ownerid" ||
                   l == "lang" || l == "language" || l == "term" || l == "format" || l == "formula" ||
                   l == "version" || l == "path" || l == "hash" ||
                   l == "index" || l == "m_index" ||
                   l == "lineage" || l == "m_lineage" ||
                   l == "requireperiodunit" ||
                   l == "hidegainparam" || l == "m_hidegainparam" ||
                   l == "usefirstrewardasgainparamhint" || l == "usefirstrewardmodeinparamhint" ||
                   l == "usedicinganimation" || l == "m_usedicinganimation" ||
                   l == "usetransitionvideo" || l == "m_usetransitionvideo" ||
                   l == "saveplayerprefoncompleted" || l == "m_saveplayerprefoncompleted" ||
                   l == "availableindemo" || l == "m_availableindemo" ||
                   l == "achievementid" || l == "m_achievementid" ||
                   l == "checkachievementid" || l == "m_checkachievementid";
        }

        public static bool IsAllCapsConstantName(string name)
        {
            if (string.IsNullOrEmpty(name) || name.Length < 4 || name.IndexOf('_') < 0)
                return false;
            int upper = 0;
            for (int i = 0; i < name.Length; i++)
            {
                char c = name[i];
                if (c >= 'a' && c <= 'z') return false;
                if (c >= 'A' && c <= 'Z') upper++;
            }
            return upper >= 2;
        }

        /// <summary>
        /// Returns ONLY the immediate parent container/field name (e.g. "m_parameters" for
        /// "...m_parameters[1:para_101].m_value" or "goodsCount" for "...goodsCount[coin]")
        /// so distant ancestor class names like "StreamingInvolveEventObject" never leak
        /// into unrelated metadata fields inside them.
        /// </summary>
        public static string ExtractImmediateParentSegment(string fullPath)
        {
            if (string.IsNullOrEmpty(fullPath)) return string.Empty;
            string p = fullPath;

            // Strip generic leaf ".m_value" / ".Value" if preceded by "[...]"
            int lastDot = p.LastIndexOf('.');
            if (lastDot > 0)
            {
                string rawLeaf = p.Substring(lastDot + 1);
                string beforeLeaf = p.Substring(0, lastDot);
                if (IsGenericValueFieldName(rawLeaf) && beforeLeaf.EndsWith("]", StringComparison.Ordinal))
                {
                    p = beforeLeaf;
                }
            }

            // Strip trailing "[...]"
            if (p.EndsWith("]", StringComparison.Ordinal))
            {
                int open = p.LastIndexOf('[');
                if (open > 0)
                    p = p.Substring(0, open);
            }
            else
            {
                int dot = p.LastIndexOf('.');
                if (dot <= 0) return string.Empty;
                p = p.Substring(0, dot);
                if (p.EndsWith("]", StringComparison.Ordinal))
                {
                    int open = p.LastIndexOf('[');
                    if (open > 0) p = p.Substring(0, open);
                }
            }

            int segDot = p.LastIndexOf('.');
            return segDot >= 0 && segDot < p.Length - 1 ? p.Substring(segDot + 1) : p;
        }

        /// <summary>
        /// Splits a C# path or identifier into lowercase words across separators and camelCase/PascalCase boundaries.
        /// E.g. "m_unlockAllCG" -> ["m", "unlock", "all", "cg"]
        ///      "PhysiqueLv" -> ["physique", "lv"]
        ///      "LanguageMgr" -> ["language", "mgr"] (does NOT match "gem"!)
        ///      "HappyGame" -> ["happy", "game"] (does NOT match "ap"!)
        /// </summary>
        public static List<string> TokenizeIdentifier(string text)
        {
            var tokens = new List<string>();
            if (string.IsNullOrEmpty(text)) return tokens;

            int start = -1;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                bool isWordChar = char.IsLetterOrDigit(c);
                if (!isWordChar)
                {
                    if (start >= 0)
                    {
                        tokens.Add(text.Substring(start, i - start).ToLowerInvariant());
                        start = -1;
                    }
                    continue;
                }

                if (start < 0)
                {
                    start = i;
                }
                else
                {
                    char prev = text[i - 1];
                    bool boundary = false;
                    // lower -> UPPER (e.g. unlock|All, Physique|Lv, Language|Mgr)
                    if (char.IsLower(prev) && char.IsUpper(c))
                        boundary = true;
                    // ACRONYM -> Word (e.g. CG|Unlock, UI|Panel)
                    else if (char.IsUpper(prev) && char.IsUpper(c) && i + 1 < text.Length && char.IsLower(text[i + 1]))
                        boundary = true;
                    // letter <-> digit (e.g. bait|01, cg|01)
                    else if (char.IsLetter(prev) != char.IsLetter(c))
                        boundary = true;

                    if (boundary)
                    {
                        tokens.Add(text.Substring(start, i - start).ToLowerInvariant());
                        start = i;
                    }
                }
            }
            if (start >= 0)
                tokens.Add(text.Substring(start).ToLowerInvariant());

            return tokens;
        }

        public static bool MatchesKeywordSmart(string targetText, List<string> tokens, string keyword)
        {
            if (string.IsNullOrEmpty(keyword) || string.IsNullOrEmpty(targetText)) return false;

            // Non-ASCII keywords (Japanese/Chinese Kanji/Kana): direct substring match
            for (int i = 0; i < keyword.Length; i++)
            {
                if (keyword[i] > 127)
                    return targetText.IndexOf(keyword, StringComparison.OrdinalIgnoreCase) >= 0;
            }

            // ASCII keywords: exact token match (or prefix for long >= 5-char stems like "affection"/"sensitiv")
            // prevents "ap" matching "HappyGame", "gem" matching "LanguageMgr", "story" matching "m_historyData"!
            for (int i = 0; i < tokens.Count; i++)
            {
                var tok = tokens[i];
                if (tok.Equals(keyword, StringComparison.Ordinal))
                    return true;
                if (keyword.Length >= 5 && tok.StartsWith(keyword, StringComparison.Ordinal))
                    return true;
            }

            // Also support compound keywords like "allcg", "unlockall", "koukando", "maxhp", "superman"
            if (keyword.Length >= 5 && targetText.IndexOf(keyword, StringComparison.OrdinalIgnoreCase) >= 0)
            {
                // Reject false suffix overlaps like "story" inside "history"
                if (keyword == "story" && targetText.IndexOf("history", StringComparison.OrdinalIgnoreCase) >= 0)
                    return false;
                return true;
            }

            return false;
        }

        public static bool MatchesQueryOrPreset(string fullPath, string query, string preset, out bool matchedLeaf)
        {
            matchedLeaf = false;
            if (string.IsNullOrEmpty(fullPath)) return false;

            string leaf = ExtractLeafName(fullPath);

            if (!string.IsNullOrWhiteSpace(preset) && Presets.TryGetValue(preset.Trim(), out var keywords))
            {
                // Presets match primarily against the LEAF variable/key name (and for dictionaries, its parent container too),
                // so a class named "HappyGame.SaveMgr" doesn't falsely pull every unrelated field inside it!
                var leafTokens = TokenizeIdentifier(leaf);
                bool hit = false;
                for (int i = 0; i < keywords.Length; i++)
                {
                    if (MatchesKeywordSmart(leaf, leafTokens, keywords[i]))
                    {
                        hit = true;
                        matchedLeaf = true;
                        break;
                    }
                }

                // Fallback: ONLY check the IMMEDIATE parent container/field name (e.g. m_parameters[...].m_value -> "m_parameters",
                // PlayerWallet.amount -> "PlayerWallet"), and NEVER match noisy metadata leaves (m_note, m_key, description, type)!
                if (!hit && !IsNoiseMetadataFieldName(leaf))
                {
                    string rawLeaf = fullPath.LastIndexOf('.') >= 0 ? fullPath.Substring(fullPath.LastIndexOf('.') + 1) : fullPath;
                    if (!IsNoiseMetadataFieldName(rawLeaf))
                    {
                        string parentSeg = ExtractImmediateParentSegment(fullPath);
                        if (!string.IsNullOrEmpty(parentSeg))
                        {
                            var parentTokens = TokenizeIdentifier(parentSeg);
                            for (int i = 0; i < keywords.Length; i++)
                            {
                                if (keywords[i].Length >= 4 && MatchesKeywordSmart(parentSeg, parentTokens, keywords[i]))
                                {
                                    hit = true;
                                    break;
                                }
                            }
                        }
                    }
                }

                if (!hit) return false;
            }

            if (string.IsNullOrWhiteSpace(query)) return true;

            string lowerFull = fullPath.ToLowerInvariant();
            string lowerLeaf = leaf.ToLowerInvariant();
            var parts = query.Trim().ToLowerInvariant().Split(new[] { ' ', ',' }, StringSplitOptions.RemoveEmptyEntries);
            for (int i = 0; i < parts.Length; i++)
            {
                if (!lowerFull.Contains(parts[i]))
                    return false;
                if (lowerLeaf.Contains(parts[i]))
                    matchedLeaf = true;
            }
            return true;
        }

        public static bool MatchesQueryOrPreset(string text, string query, string preset)
        {
            return MatchesQueryOrPreset(text, query, preset, out _);
        }
    }
}
