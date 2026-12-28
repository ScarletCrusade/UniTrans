using System;
using System.Collections.Generic;
using UniTrans.Core.Inspector;
using UniTrans.Core.Patcher;
using UniTrans.Core.Protocol;
using UniTrans.Core.Translation;
using UniTrans.Core.Visual;
using Xunit;

namespace UniTrans.Tests
{
    // Simulated ACTk ObscuredInt struct (matching real Anti-Cheat Toolkit behavior)
    public struct ObscuredInt
    {
        private int currentCryptoKey;
        private int hiddenValue;
        private int fakeValue;

        public ObscuredInt(int value)
        {
            currentCryptoKey = 444444;
            hiddenValue = value ^ currentCryptoKey;
            fakeValue = value;
        }

        public int GetDecrypted() => hiddenValue ^ currentCryptoKey;

        public static implicit operator ObscuredInt(int value) => new ObscuredInt(value);
        public static implicit operator int(ObscuredInt value) => value.GetDecrypted();
    }

    // Simulated UniRx ReactiveProperty<T>
    public sealed class ReactiveProperty<T>
    {
        private T _value;
        public int NotifyCount { get; private set; }
        public ReactiveProperty(T initial) => _value = initial;
        public T Value
        {
            get => _value;
            set
            {
                _value = value;
                NotifyCount++;
            }
        }
    }

    // Simulated nested struct inside SaveData (testing struct write-back!)
    public struct HeroineStats
    {
        public int affection;
        public float lust;
    }

    public sealed class FakeSaveData
    {
        private int _money = 1200;
        public int SetterCallCount { get; private set; }
        public int Money
        {
            get => _money;
            set
            {
                _money = value;
                SetterCallCount++;
            }
        }

        public ObscuredInt SecretPoints = 500;
        public ReactiveProperty<int> Energy = new ReactiveProperty<int>(80);
        public HeroineStats MainHeroine = new HeroineStats { affection = 25, lust = 12.5f };
        public Dictionary<string, int> Flags = new Dictionary<string, int>
        {
            ["cg_unlock_01"] = 0,
            ["koukando_yuki"] = 40
        };

        public string UnlockAllGallery()
        {
            Flags["cg_unlock_01"] = 1;
            return "UNLOCKED";
        }
    }

    // Simulated Unity generic Singleton<T> pattern (used by 80% of Unity games!)
    public class GenericSingleton<T> where T : class
    {
        private static T _instance;
        public static T Instance => _instance;
        public static void SetInstance(T val) => _instance = val;
    }

    public sealed class PlayerWalletManager : GenericSingleton<PlayerWalletManager>
    {
        public int coin = 300;
        public int charm = 50;
    }

    public sealed class FakeConfigHolder
    {
        public int Number = 300;
    }

    public sealed class FakeStaticConfigs
    {
        public static FakeConfigHolder config_NewsInfo = new FakeConfigHolder();
    }

    // Exact simulation of OPS-obfuscated TE.TEInt (encrypted v0/v1 + implicit conversions, NO "Obscured" name!)
    public struct FakeObfuscatedTEInt
    {
        private const int Key = 54321;
        private const int Offset = 13579;
        public int v0;
        public int v1;

        public FakeObfuscatedTEInt(int val)
        {
            v0 = (val ^ Key) + Offset;
            v1 = (val ^ 44321) + 13579;
        }

        public static implicit operator int(FakeObfuscatedTEInt x) => (x.v0 - Offset) ^ Key;
        public static implicit operator FakeObfuscatedTEInt(int v) => new FakeObfuscatedTEInt(v);
    }

    public sealed class FakeIslandChildData
    {
        public Dictionary<string, FakeObfuscatedTEInt> goodsCount = new Dictionary<string, FakeObfuscatedTEInt>
        {
            ["coin"] = new FakeObfuscatedTEInt(300),
            ["power"] = new FakeObfuscatedTEInt(100),
            ["PhysiqueLv"] = new FakeObfuscatedTEInt(1)
        };
    }

    public sealed class FakeIslandRootData
    {
        public FakeIslandChildData m_firstData = new FakeIslandChildData();
    }

    public sealed class FakeLanguageCgInfo
    {
        public Dictionary<string, string> dict = new Dictionary<string, string>();
        public FakeLanguageCgInfo()
        {
            for (int i = 0; i < 600; i++) dict["line_" + i] = "Text " + i;
        }
    }

    public sealed class FakeGiantNoisyManager
    {
        public FakeLanguageCgInfo m_totalLanguageCg = new FakeLanguageCgInfo();
        public List<int[]> bigArrays = new List<int[]>();
        public FakeGiantNoisyManager()
        {
            for (int i = 0; i < 80; i++)
            {
                var arr = new int[200];
                for (int j = 0; j < arr.Length; j++) arr[j] = 999;
                bigArrays.Add(arr);
            }
        }
    }

    // Faithful simulation of BepInEx 6 Il2CppInterop proxies: zero managed instance fields,
    // native fields exposed via NativeFieldInfoPtr_* + PropertyInfo getters/setters!
    public sealed class FakeIl2CppKeyedInt
    {
        private static readonly IntPtr NativeFieldInfoPtr_m_key = new IntPtr(1001);
        private static readonly IntPtr NativeFieldInfoPtr_m_value = new IntPtr(1002);
        private static readonly System.Runtime.CompilerServices.ConditionalWeakTable<FakeIl2CppKeyedInt, object[]> NativeHeap =
            new System.Runtime.CompilerServices.ConditionalWeakTable<FakeIl2CppKeyedInt, object[]>();

        public FakeIl2CppKeyedInt(string k, int v) => NativeHeap.Add(this, new object[] { k, v });
        public string m_key { get => (string)NativeHeap.GetOrCreateValue(this)[0]; set => NativeHeap.GetOrCreateValue(this)[0] = value; }
        public int m_value { get => (int)NativeHeap.GetOrCreateValue(this)[1]; set => NativeHeap.GetOrCreateValue(this)[1] = value; }
    }

    public sealed class FakeIl2CppPlayerDataObject
    {
        private static readonly IntPtr NativeFieldInfoPtr_m_cache = new IntPtr(2001);
        private static readonly IntPtr NativeFieldInfoPtr_m_actionPointAmount = new IntPtr(2002);
        private static readonly IntPtr NativeFieldInfoPtr_m_params = new IntPtr(2003);
        private static readonly IntPtr NativeMethodInfoPtr_AddCurrency_Public_Void_Int32_0 = new IntPtr(9999999);

        private static readonly System.Runtime.CompilerServices.ConditionalWeakTable<FakeIl2CppPlayerDataObject, object[]> NativeHeap =
            new System.Runtime.CompilerServices.ConditionalWeakTable<FakeIl2CppPlayerDataObject, object[]>();

        private static FakeIl2CppPlayerDataObject _hiddenCache;
        public static FakeIl2CppPlayerDataObject m_cache { get => _hiddenCache; set => _hiddenCache = value; }

        public FakeIl2CppPlayerDataObject()
        {
            NativeHeap.Add(this, new object[]
            {
                5,
                new List<FakeIl2CppKeyedInt>
                {
                    new FakeIl2CppKeyedInt("currency", 500),
                    new FakeIl2CppKeyedInt("Affection", 40)
                }
            });
        }

        public int m_actionPointAmount { get => (int)NativeHeap.GetOrCreateValue(this)[0]; set => NativeHeap.GetOrCreateValue(this)[0] = value; }
        public List<FakeIl2CppKeyedInt> m_params { get => (List<FakeIl2CppKeyedInt>)NativeHeap.GetOrCreateValue(this)[1]; set => NativeHeap.GetOrCreateValue(this)[1] = value; }
    }

    // Simulates static GamePreferenceObject + IdolParameterObject + CharacterEventObject catalog noise
    public sealed class FakeGamePreferenceObject
    {
        public static string PARAM_ID_MONEY = "para_101";
        public static string PARAM_ID_AFFECTION = "para_109";
        public static string PARAM_ID_LIBIDO = "para_110";
        public static string PARAM_ID_AFFECTION_ZH = "好感度";
    }

    public sealed class FakeCharacterEventObject
    {
        public string m_note = "Static event description";
        public string m_type = "Story";
        public int m_priority = 10;
        public bool m_savePlayerPrefOnCompleted = true;
    }

    public sealed class FakeIdolParameterData
    {
        public string id;
        public string name;
    }

    public sealed class FakeIdolParameterObject
    {
        public FakeIdolParameterData m_data;
    }

    public sealed class FakeIdolLivePlayerData
    {
        public int m_actionPointAmount = 7;
        public List<FakeIl2CppKeyedInt> m_parameters = new List<FakeIl2CppKeyedInt>
        {
            new FakeIl2CppKeyedInt("para_101", 500),
            new FakeIl2CppKeyedInt("para_106", 30),
            new FakeIl2CppKeyedInt("para_109", 15),
            new FakeIl2CppKeyedInt("para_110", 5)
        };
    }

    public sealed class FakeSaveMgr : GenericSingleton<FakeSaveMgr>
    {
        public FakeIslandRootData data { get; private set; } = new FakeIslandRootData();
    }

    public sealed class FakeRuntimeBridge : IRuntimeBridge
    {
        public readonly List<RootObjectDescriptor> Roots = new List<RootObjectDescriptor>();
        public IEnumerable<RootObjectDescriptor> EnumerateRoots(bool includeUi) => Roots;
        public bool IsAlive(object obj) => obj != null;
        public bool IsUnityEngineType(Type type) => false;
        public bool IsSpecialUnityObject(object obj) => false;
        public void NotifyValueChanged(object rootInstance) { }
    }

    public class CoreEngineTests
    {
        [Fact]
        public void MiniJson_RoundTrips_JapaneseAndVietnameseUtf8()
        {
            var payload = new Dictionary<string, object>
            {
                ["original"] = "おはよう、<color=#FF5588>先輩</color>！",
                ["translated"] = "Chào buổi sáng, <color=#FF5588>tiền bối</color> đẹp trai!",
                ["count"] = 42,
                ["ratio"] = 1.25,
                ["enabled"] = true
            };

            var json = MiniJson.Serialize(payload);
            var parsed = MiniJson.DeserializeObject(json);

            Assert.NotNull(parsed);
            Assert.Equal("おはよう、<color=#FF5588>先輩</color>！", parsed.GetString("original"));
            Assert.Equal("Chào buổi sáng, <color=#FF5588>tiền bối</color> đẹp trai!", parsed.GetString("translated"));
            Assert.Equal(42, parsed.GetInt("count"));
            Assert.True(parsed.GetBool("enabled"));
        }

        [Fact]
        public void RichTextProcessor_PreservesOuterAndInlineTagsAndStripsRuby()
        {
            string input = "<color=#FF88AA><ruby=せんぱい>先輩</ruby>、<b>{0}円</b>ください！</color>";
            Assert.True(RichTextProcessor.ShouldTranslate(input, "ja"));

            var mask = RichTextProcessor.Mask(input);
            Assert.Equal("<color=#FF88AA>", mask.OuterPrefix);
            Assert.Equal("</color>", mask.OuterSuffix);
            Assert.Contains("[[T0]]", mask.MaskedCore);
            Assert.Contains("[[T1]]", mask.MaskedCore);

            // Simulate translator adding spaces around placeholders
            var fakeTranslated = "Tiền bối ơi, cho em [[T0]] [[T1]] Yên [[T2]] nhé!";
            var restored = RichTextProcessor.Unmask(mask, fakeTranslated);

            Assert.StartsWith("<color=#FF88AA>", restored);
            Assert.EndsWith("</color>", restored);
            Assert.Contains("<b>", restored);
            Assert.Contains("{0}", restored);
            Assert.Contains("</b>", restored);
        }

        [Fact]
        public void TypewriterDebouncer_DelaysGrowingTextIncludingRichTextWrappers()
        {
            var debouncer = new TypewriterDebouncer(160);
            string captured = null;

            // Even frame 1 short "<color=#FFFFFF>え</color>" is held, and growing wrapped frames debounce properly!
            Assert.False(debouncer.Observe(1, "<color=#FFFFFF>え</color>", 1000, s => captured = s));
            Assert.False(debouncer.Observe(1, "<color=#FFFFFF>え？</color>", 1050, s => captured = s));
            Assert.False(debouncer.Observe(1, "<color=#FFFFFF>え？俺</color>", 1100, s => captured = s));
            Assert.False(debouncer.Observe(1, "<color=#FFFFFF>え？俺は誰だ</color>", 1150, s => captured = s));

            debouncer.Tick(1250);
            Assert.Null(captured);

            debouncer.Tick(1350);
            Assert.Equal("<color=#FFFFFF>え？俺は誰だ</color>", captured);
        }

        [Fact]
        public void RichTextProcessor_SupportsAllSourceLanguages_AndGuaranteesUnmasking()
        {
            // English -> Vietnamese
            Assert.True(RichTextProcessor.ShouldTranslate("New Game", "en", true, "vi"));
            Assert.True(RichTextProcessor.ShouldTranslate("Settings", "auto", true, "vi"));
            Assert.False(RichTextProcessor.ShouldTranslate("Scene_OldBeach", "en", true, "vi"));
            Assert.False(RichTextProcessor.ShouldTranslate("Cài đặt", "en", true, "vi"));

            // Korean -> English / Vietnamese
            Assert.True(RichTextProcessor.ShouldTranslate("안녕하세요", "ko", true, "vi"));
            Assert.True(RichTextProcessor.ShouldTranslate("설정", "auto", true, "en"));

            // Chinese -> English
            Assert.True(RichTextProcessor.ShouldTranslate("开始游戏", "zh", true, "en"));

            // ASEAN + Russian + Portuguese scripts (Source & Target skip-already-translated checks)
            Assert.True(RichTextProcessor.ShouldTranslate("สวัสดีครับ", "th", true, "en"));
            Assert.False(RichTextProcessor.ShouldTranslate("สวัสดีครับ", "ja", true, "th"));
            Assert.True(RichTextProcessor.ShouldTranslate("ສະບາຍດີ", "lo", true, "en"));
            Assert.False(RichTextProcessor.ShouldTranslate("ສະບາຍດີ", "ja", true, "lo"));
            Assert.True(RichTextProcessor.ShouldTranslate("សួស្តី", "km", true, "en"));
            Assert.False(RichTextProcessor.ShouldTranslate("សួស្តី", "ja", true, "km"));
            Assert.True(RichTextProcessor.ShouldTranslate("မင်္ဂလာပါ", "my", true, "en"));
            Assert.False(RichTextProcessor.ShouldTranslate("မင်္ဂလာပါ", "ja", true, "my"));
            Assert.True(RichTextProcessor.ShouldTranslate("Привет мир", "ru", true, "en"));
            Assert.False(RichTextProcessor.ShouldTranslate("Привет мир", "ja", true, "ru"));
            Assert.True(RichTextProcessor.ShouldTranslate("Configurações", "pt", true, "en"));
            Assert.True(RichTextProcessor.ShouldTranslate("Pengaturan", "id", true, "en"));
            Assert.True(RichTextProcessor.ShouldTranslate("Tetapan", "ms", true, "en"));
            Assert.True(RichTextProcessor.ShouldTranslate("Mga Setting", "tl", true, "en"));
            Assert.True(RichTextProcessor.NeedsUnicodeFontFallback("สวัสดี"));
            Assert.True(RichTextProcessor.NeedsUnicodeFontFallback("Привет"));
            Assert.True(RichTextProcessor.NeedsUnicodeFontFallback("Configurações"));

            // EnsureUnmasked restores leaked [[T0]] / [[T1]] tokens cleanly
            string rawOrig = "<color=#7bdb3b>ビーチ</color>にうつ伏せの男が、ゆっくりと目を開ける...";
            string leaked = "[[T0]]Một người đàn ông nằm úp mặt trên bãi biển [[T1]] từ từ mở mắt...";
            string restored = RichTextProcessor.EnsureUnmasked(rawOrig, leaked);
            Assert.DoesNotContain("[[T0]]", restored);
            Assert.DoesNotContain("[[T1]]", restored);
            Assert.Contains("<color=#7bdb3b>", restored);
            Assert.Contains("</color>", restored);
        }

        [Fact]
        public void ManagedInspector_FindsAndWrites_PropertySetter_ObscuredInt_ReactiveProperty_Struct_And_Dictionary()
        {
            var saveData = new FakeSaveData();
            var bridge = new FakeRuntimeBridge();
            bridge.Roots.Add(new RootObjectDescriptor
            {
                Name = "GameManager.SaveData",
                RootKind = "DontDestroyOnLoad",
                SceneName = "DontDestroyOnLoad",
                Instance = saveData
            });

            var engine = new ManagedInspectorEngine(bridge);

            // 1. Semantic Preset Search for Money -> edits via Property Setter!
            var moneyHits = engine.SearchByName("money", "money", includeUi: false);
            Assert.NotEmpty(moneyHits);
            var moneyId = moneyHits[0]["id"].ToString();
            Assert.Equal("SAVE_DATA", moneyHits[0]["category"]);

            var (okMoney, errMoney, _) = engine.WriteValue(moneyId, "999999", useSetter: true);
            Assert.True(okMoney, errMoney);
            Assert.Equal(999999, saveData.Money);
            Assert.True(saveData.SetterCallCount >= 1);

            // 2. ObscuredInt (ACTk anti-cheat value!) transparent decrypt + re-encrypt write!
            var secretHits = engine.SearchByName("SecretPoints", "", includeUi: false);
            Assert.Single(secretHits);
            Assert.Equal("OBSCURED", secretHits[0]["specialKind"]);
            Assert.Equal("500", secretHits[0]["value"]);

            var (okObs, errObs, _) = engine.WriteValue(secretHits[0]["id"].ToString(), "7777", useSetter: true);
            Assert.True(okObs, errObs);
            Assert.Equal(7777, saveData.SecretPoints.GetDecrypted());

            // 3. UniRx ReactiveProperty<int> triggers subscribers!
            var energyHits = engine.SearchByName("Energy", "stats", includeUi: false);
            Assert.Single(energyHits);
            Assert.Equal("REACTIVE", energyHits[0]["specialKind"]);

            var (okReact, errReact, _) = engine.WriteValue(energyHits[0]["id"].ToString(), "100", useSetter: true);
            Assert.True(okReact, errReact);
            Assert.Equal(100, saveData.Energy.Value);
            Assert.Equal(1, saveData.Energy.NotifyCount);

            // 4. Nested value-type struct write-back (HeroineStats.lust & affection)!
            var lustHits = engine.SearchByName("lust", "affection_lust", includeUi: false);
            Assert.Single(lustHits);
            var (okStruct, errStruct, _) = engine.WriteValue(lustHits[0]["id"].ToString(), "99.5", useSetter: true);
            Assert.True(okStruct, errStruct);
            Assert.Equal(99.5f, saveData.MainHeroine.lust);

            // 5. Dictionary<string, int> editing!
            var dictHits = engine.SearchByName("koukando_yuki", "affection_lust", includeUi: false);
            Assert.Single(dictHits);
            var (okDict, errDict, _) = engine.WriteValue(dictHits[0]["id"].ToString(), "100", useSetter: true);
            Assert.True(okDict, errDict);
            Assert.Equal(100, saveData.Flags["koukando_yuki"]);

            // 6. Value-Diff Scan (FirstScan -> Increase -> NextScan)
            var first = engine.FirstScan("exact", "25", "", "int", includeUi: false);
            Assert.True((int)first["totalMatches"] >= 1);
            saveData.MainHeroine.affection = 30;
            var next = engine.NextScan("increased_by", "5", "");
            Assert.Equal(1, (int)next["totalMatches"]);

            // 7. Method Invoker (UnlockAllGallery)
            var (okInvoke, ret, errInvoke) = engine.InvokeMethodOnEntry(moneyId, "UnlockAllGallery", new List<object>());
            Assert.True(okInvoke, errInvoke);
            Assert.Equal("UNLOCKED", ret);
            Assert.Equal(1, saveData.Flags["cg_unlock_01"]);
        }
        [Fact]
        public void ManagedInspector_FindsGenericSingletonInstance_AndFiltersConfigTablesAndSpineAtlas()
        {
            var wallet = new PlayerWalletManager { coin = 300, charm = 50 };
            PlayerWalletManager.SetInstance(wallet);

            var bridge = new FakeRuntimeBridge();
            bridge.Roots.Add(new RootObjectDescriptor
            {
                Name = "PlayerWalletManager",
                RootKind = "Static",
                SceneName = "Global",
                StaticType = typeof(PlayerWalletManager)
            });
            bridge.Roots.Add(new RootObjectDescriptor
            {
                Name = "b",
                RootKind = "Static",
                SceneName = "Global",
                StaticType = typeof(FakeStaticConfigs)
            });

            var engine = new ManagedInspectorEngine(bridge);

            // FirstScan for 300 with hideConfigs=true must find PlayerWalletManager.coin AND skip b.config_NewsInfo!
            var scanRes = engine.FirstScan("exact", "300", "", "numeric", includeUi: false, hideConfigs: true);
            var items = scanRes["items"] as List<object>;
            Assert.NotNull(items);
            Assert.Single(items);

            var hit = items[0] as Dictionary<string, object>;
            Assert.Contains("coin", hit["path"].ToString());
            Assert.Equal("SAVE_DATA", hit["category"].ToString());

            // Verify writing modifies the live Singleton<T>.Instance directly!
            var (ok, err, _) = engine.WriteValue(hit["id"].ToString(), "99999", useSetter: true);
            Assert.True(ok, err);
            Assert.Equal(99999, PlayerWalletManager.Instance.coin);

            // Verify SpineAtlasAsset named "player_ron_Atlas" is NOT misclassified as SAVE_DATA
            var (cat, _) = PresetKeywords.Classify("Spine.Unity.SpineAtlasAsset", "Assembly-CSharp", "player_ron_rest_Atlas(SpineAtlasAsset).atlas.regions[29].offsetX");
            Assert.Equal("UI_DISPLAY", cat);
        }

        [Fact]
        public void ManagedInspector_AutoCracksObfuscatedTEIntInsideDeepSingletonDictionary()
        {
            var mgr = new FakeSaveMgr();
            FakeSaveMgr.SetInstance(mgr);

            var bridge = new FakeRuntimeBridge();
            bridge.Roots.Add(new RootObjectDescriptor
            {
                Name = "HappyGame.SaveMgr",
                RootKind = "Static",
                SceneName = "Global",
                StaticType = typeof(FakeSaveMgr)
            });

            var engine = new ManagedInspectorEngine(bridge);

            // 1. Tab 2 FirstScan for 300 finds goodsCount[coin] inside depth-5 Singleton -> data -> m_firstData -> Dictionary -> TEInt!
            var scan = engine.FirstScan("exact", "300", "", "numeric", includeUi: false, hideConfigs: true);
            var items = scan["items"] as List<object>;
            Assert.NotNull(items);
            Assert.Single(items);

            var coinEntry = items[0] as Dictionary<string, object>;
            Assert.Contains("goodsCount[coin]", coinEntry["path"].ToString());
            Assert.Equal("OBSCURED", coinEntry["specialKind"].ToString());
            Assert.Equal("SAVE_DATA", coinEntry["category"].ToString());

            // 2. Write 99999 -> re-encrypts BOTH v0 & v1 cleanly inside Dictionary<string, FakeObfuscatedTEInt>!
            var (ok, err, _) = engine.WriteValue(coinEntry["id"].ToString(), "99999", useSetter: true);
            Assert.True(ok, err);
            int actualDecrypted = mgr.data.m_firstData.goodsCount["coin"];
            Assert.Equal(99999, actualDecrypted);
            Assert.Equal((99999 ^ 54321) + 13579, mgr.data.m_firstData.goodsCount["coin"].v0);

            // 3. Tab 1 Semantic search for "money" preset ALSO finds goodsCount[coin] immediately!
            var semantic = engine.SearchByNameDetailed("", "money", includeUi: false, hideConfigs: true);
            var semItems = semantic["items"] as List<object>;
            Assert.NotNull(semItems);
            Assert.Single(semItems);
        }

        [Fact]
        public void ManagedInspector_PerRootBudgetAndConfigTypeSkip_PreventsGiantManagerFromStarvingSaveMgr()
        {
            Assert.Equal(0, PresetKeywords.GetRootScanTier("HappyGame.SaveMgr"));
            Assert.Equal(0, PresetKeywords.GetRootScanTier("HappyGame.Global"));
            Assert.Equal(2, PresetKeywords.GetRootScanTier("TE.LanguageMgr"));
            Assert.True(PresetKeywords.IsStaticConfigType(typeof(FakeLanguageCgInfo)));

            var noisy = new FakeGiantNoisyManager();
            var saveMgr = new FakeSaveMgr();
            var bridge = new FakeRuntimeBridge();
            // Even if a giant noisy manager is placed BEFORE SaveMgr, per-root budget prevents starving SaveMgr!
            bridge.Roots.Add(new RootObjectDescriptor
            {
                Name = "GiantNoisyManager",
                RootKind = "DontDestroyOnLoad",
                SceneName = "DontDestroyOnLoad",
                Instance = noisy
            });
            bridge.Roots.Add(new RootObjectDescriptor
            {
                Name = "SaveMgr.SaveMgr",
                RootKind = "DontDestroyOnLoad",
                SceneName = "DontDestroyOnLoad",
                Instance = saveMgr
            });

            var engine = new ManagedInspectorEngine(bridge);
            var scan = engine.FirstScan("exact", "300", "", "numeric", includeUi: false, hideConfigs: true);
            var items = scan["items"] as List<object>;
            Assert.NotNull(items);
            Assert.Single(items);
            var hit = items[0] as Dictionary<string, object>;
            Assert.Contains("goodsCount[coin]", hit["path"].ToString());

            // Verify token-boundary preset matching eliminates false positives ("HappyGame" vs "ap", "LanguageMgr" vs "gem", "m_historyData" vs "story")
            Assert.False(PresetKeywords.MatchesQueryOrPreset("HappyGame.SaveMgr.data.m_firstData.functionState[Ground_defult]", "", "stats"));
            Assert.False(PresetKeywords.MatchesQueryOrPreset("TE.LanguageMgr.applicationIsQuitting", "", "money"));
            Assert.False(PresetKeywords.MatchesQueryOrPreset("HappyGame.SaveMgr.m_historyData.unitData[manual_save_tag1].goodsCount[bait01]", "", "flags_unlock"));
            Assert.True(PresetKeywords.MatchesQueryOrPreset("Global.Global.m_unlockAllCG", "", "flags_unlock"));
            Assert.True(PresetKeywords.MatchesQueryOrPreset("Global.Global.superMan", "", "flags_unlock"));
            Assert.True(PresetKeywords.MatchesQueryOrPreset("HappyGame.SaveMgr.data.m_firstData.goodsCount[PhysiqueLv]", "", "stats"));
            Assert.True(PresetKeywords.MatchesQueryOrPreset("HappyGame.SaveMgr.data.m_firstData.goodsCount[coin]", "", "money"));
        }

        [Fact]
        public void ManagedInspector_Il2CppProxy_SkipsIntPtrNoise_AndReadsWritesFieldBackedPropertiesAndKeyedLists()
        {
            // Also verify percentage text like "40% Affection" & "40% Libido" is NOT mangled by printf placeholder regex!
            var pctMask = RichTextProcessor.Mask("Unlock by viewing Inoue Sanae's 40% Affection Event and 40% Libido Event");
            Assert.Empty(pctMask.InlineTokens);
            Assert.Equal("Unlock by viewing Inoue Sanae's 40% Affection Event and 40% Libido Event", pctMask.MaskedCore);

            var fmtMask = RichTextProcessor.Mask("Earned %d gold (%.1f%%) for %s!");
            Assert.Equal(4, fmtMask.InlineTokens.Count);

            // Simulate Il2CppInterop proxy with NativeFieldInfoPtr_* / NativeMethodInfoPtr_* IntPtrs + static m_cache property
            var liveObj = new FakeIl2CppPlayerDataObject();
            FakeIl2CppPlayerDataObject.m_cache = liveObj;

            var bridge = new FakeRuntimeBridge();
            bridge.Roots.Add(new RootObjectDescriptor
            {
                Name = "PlayerDataObject",
                RootKind = "Static",
                SceneName = "Global",
                StaticType = typeof(FakeIl2CppPlayerDataObject)
            });

            var engine = new ManagedInspectorEngine(bridge);

            // 1. Money preset must find [0:currency].m_value = 500 AND NEVER return any IntPtr NativeMethodInfoPtr!
            var moneyRes = engine.SearchByNameDetailed("", "money", includeUi: false, hideConfigs: true);
            var moneyItems = moneyRes["items"] as List<object>;
            Assert.NotNull(moneyItems);
            Assert.Single(moneyItems);
            var curr = moneyItems[0] as Dictionary<string, object>;
            Assert.NotEqual("IntPtr", curr["valueType"].ToString());
            Assert.Contains("[0:currency].m_value", curr["path"].ToString());
            Assert.Equal("500", curr["value"].ToString());

            // 2. Write 99999 -> directly updates live FakeIl2CppKeyedInt.m_value!
            var (ok, err, _) = engine.WriteValue(curr["id"].ToString(), "99999", useSetter: true);
            Assert.True(ok, err);
            Assert.Equal(99999, liveObj.m_params[0].m_value);

            // 3. Affection preset finds [1:Affection].m_value = 40!
            var affRes = engine.SearchByNameDetailed("", "affection_lust", includeUi: false, hideConfigs: true);
            var affItems = affRes["items"] as List<object>;
            Assert.NotNull(affItems);
            Assert.Single(affItems);
            var aff = affItems[0] as Dictionary<string, object>;
            Assert.Contains("[1:Affection].m_value", aff["path"].ToString());
            Assert.Equal("40", aff["value"].ToString());
        }

        [Fact]
        public void RichTextProcessor_PreservesSpaceAttributedSpriteTags_AndSkipsPureSpriteLabels()
        {
            // Pure sprite / numeric strings must NOT be sent for translation!
            Assert.False(RichTextProcessor.ShouldTranslate("<sprite name=rank_d>", "auto", true, "vi"));
            Assert.False(RichTextProcessor.ShouldTranslate("<sprite name=\"gold\">100", "auto", true, "vi"));
            Assert.False(RichTextProcessor.ShouldTranslate("<voffset=-5px><sprite name=\"gold\"></voffset><size=24>240000</size>", "auto", true, "vi"));
            Assert.False(RichTextProcessor.ShouldTranslate("499<sprite name=rArrow><color=yellow>599</color> <sprite name=rise>", "auto", true, "vi"));

            // Mixed text + <sprite name=...> MUST mask the sprite tag and restore it intact!
            string mixed = "<voffset=-6><size=120%><sprite name=\"gold\"></size></voffset> Current Funds: 500";
            Assert.True(RichTextProcessor.ShouldTranslate(mixed, "auto", true, "vi"));
            var mask = RichTextProcessor.Mask(mixed);
            Assert.Contains("<sprite name=\"gold\">", mask.InlineTokens);
            Assert.DoesNotContain("sprite", mask.MaskedCore);
            var restored = RichTextProcessor.Unmask(mask, "[[T0]][[T1]][[T2]][[T3]][[T4]] Số tiền hiện tại: 500");
            Assert.Contains("<sprite name=\"gold\">", restored);
            Assert.DoesNotContain("tên sprite", restored);
        }

        [Fact]
        public void ManagedInspector_ResolvesOpaqueStatIdAliases_AndFiltersStaticScriptableObjectCatalogNoise()
        {
            var bridge = new FakeRuntimeBridge();
            bridge.Roots.Add(new RootObjectDescriptor
            {
                Name = "GamePreferenceObject",
                RootKind = "Static",
                SceneName = "Global",
                StaticType = typeof(FakeGamePreferenceObject)
            });
            bridge.Roots.Add(new RootObjectDescriptor
            {
                Name = "para_106(Gaming).IdolParameterObject",
                RootKind = "ScriptableObjectCatalog",
                SceneName = "Assets",
                Instance = new FakeIdolParameterObject { m_data = new FakeIdolParameterData { id = "para_106", name = "Gaming" } }
            });
            bridge.Roots.Add(new RootObjectDescriptor
            {
                Name = "ev_01.CharacterEventObject",
                RootKind = "ScriptableObjectCatalog",
                SceneName = "Assets",
                Instance = new FakeCharacterEventObject()
            });
            var livePlayer = new FakeIdolLivePlayerData();
            bridge.Roots.Add(new RootObjectDescriptor
            {
                Name = "PlayerData.PlayerDataObject",
                RootKind = "ScriptableObject",
                SceneName = "Assets",
                Instance = livePlayer
            });

            var engine = new ManagedInspectorEngine(bridge);

            // 1. Money preset must surface para_101(MONEY) = 500 and NEVER return PARAM_ID_MONEY string constant!
            var moneyRes = engine.SearchByNameDetailed("", "money", includeUi: false, hideConfigs: true);
            var moneyItems = moneyRes["items"] as List<object>;
            Assert.NotNull(moneyItems);
            Assert.Single(moneyItems);
            var moneyHit = moneyItems[0] as Dictionary<string, object>;
            Assert.Contains("para_101(MONEY)", moneyHit["path"].ToString());
            Assert.Equal("500", moneyHit["value"].ToString());

            // Verify editing through aliased path writes straight to real live object!
            var (ok, err, _) = engine.WriteValue(moneyHit["id"].ToString(), "99999", useSetter: true);
            Assert.True(ok, err);
            Assert.Equal(99999, livePlayer.m_parameters[0].m_value);

            // 2. Affection preset surfaces para_109(AFFECTION) and para_110(LIBIDO), zero string constants!
            var affRes = engine.SearchByNameDetailed("", "affection_lust", includeUi: false, hideConfigs: true);
            var affItems = affRes["items"] as List<object>;
            Assert.NotNull(affItems);
            Assert.Equal(2, affItems.Count);
            Assert.Contains(affItems, it => ((Dictionary<string, object>)it)["path"].ToString().Contains("para_109(AFFECTION)"));
            Assert.Contains(affItems, it => ((Dictionary<string, object>)it)["path"].ToString().Contains("para_110(LIBIDO)"));

            // 3. Stats preset surfaces m_actionPointAmount + aliased para_106(Gaming), zero CharacterEventObject noise!
            var statsRes = engine.SearchByNameDetailed("", "stats", includeUi: false, hideConfigs: true);
            var statsItems = statsRes["items"] as List<object>;
            Assert.NotNull(statsItems);
            Assert.Contains(statsItems, it => ((Dictionary<string, object>)it)["path"].ToString().Contains("m_actionPointAmount"));
            Assert.Contains(statsItems, it => ((Dictionary<string, object>)it)["path"].ToString().Contains("para_106(Gaming)"));
            Assert.DoesNotContain(statsItems, it => ((Dictionary<string, object>)it)["path"].ToString().Contains("CharacterEventObject"));

            // 4. Flags preset must NOT be flooded by static CharacterEventObject catalog metadata!
            var flagRes = engine.SearchByNameDetailed("", "flags_unlock", includeUi: false, hideConfigs: true);
            var flagItems = flagRes["items"] as List<object>;
            Assert.NotNull(flagItems);
            Assert.DoesNotContain(flagItems, it => ((Dictionary<string, object>)it)["path"].ToString().Contains("CharacterEventObject"));
        }

        [Fact]
        public void UnmosaicMatcher_IdentifiesMosaicOverlaysShadersFlags_AndProtectsUncensoredOrNormalObjects()
        {
            // Positive matches (English, Romaji, Japanese, Chinese, compound overlays, URP features/decals, tokens)
            Assert.True(UnmosaicMatcher.IsMosaicName("MosaicPlane_01"));
            Assert.True(UnmosaicMatcher.IsMosaicName("MozaikuMesh"));
            Assert.True(UnmosaicMatcher.IsMosaicName("CensorBar"));
            Assert.True(UnmosaicMatcher.IsMosaicName("モザイク_01"));
            Assert.True(UnmosaicMatcher.IsMosaicName("黒海苔_01"));
            Assert.True(UnmosaicMatcher.IsMosaicName("謎の光"));
            Assert.True(UnmosaicMatcher.IsMosaicName("MosaicRendererFeature"));
            Assert.True(UnmosaicMatcher.IsMosaicName("CensorDecal"));
            Assert.True(UnmosaicMatcher.IsMosaicName("马赛克遮挡"));
            Assert.True(UnmosaicMatcher.IsMosaicName("body_mzk_01"));
            Assert.True(UnmosaicMatcher.IsMosaicShaderName("Custom/PixelateMosaic"));
            Assert.True(UnmosaicMatcher.IsMosaicShaderName("Hidden/URP/Mosaic"));
            Assert.True(UnmosaicMatcher.IsMosaicBehaviourTypeName("MosaicPostEffect"));
            Assert.Contains("_MOSAIC_ON", UnmosaicMatcher.SafeDisableShaderKeywords);
            Assert.Contains("_MosaicSize", UnmosaicMatcher.SafeGlobalZeroFloatProperties);
            Assert.DoesNotContain("_Alpha", UnmosaicMatcher.SafeGlobalZeroFloatProperties);

            // Safety exclusions: NEVER hide already-uncensored patches or normal game UI/body objects!
            Assert.False(UnmosaicMatcher.IsMosaicName("UncensorBodyMesh"));
            Assert.False(UnmosaicMatcher.IsMosaicName("NoMosaicPatch"));
            Assert.False(UnmosaicMatcher.IsMosaicName("BlurBackgroundPanel"));
            Assert.False(UnmosaicMatcher.IsMosaicName("HealthBar"));
            Assert.False(UnmosaicMatcher.IsMosaicName("HeroineBody"));
            Assert.True(UnmosaicMatcher.IsProtectedBodyOrContainer("Main Camera"));
            Assert.True(UnmosaicMatcher.IsProtectedBodyOrContainer("Canvas"));

            // Boolean censor/mosaic flag direction classification
            Assert.Equal(-1, UnmosaicMatcher.ClassifyCensorBoolFlag("m_enableMosaic"));
            Assert.Equal(-1, UnmosaicMatcher.ClassifyCensorBoolFlag("<isCensored>k__BackingField"));
            Assert.Equal(-1, UnmosaicMatcher.ClassifyCensorBoolFlag("use_mozaic"));
            Assert.Equal(+1, UnmosaicMatcher.ClassifyCensorBoolFlag("noMosaic"));
            Assert.Equal(+1, UnmosaicMatcher.ClassifyCensorBoolFlag("isUncensored"));
            Assert.Equal(0, UnmosaicMatcher.ClassifyCensorBoolFlag("isPaused"));
            Assert.Equal(0, UnmosaicMatcher.ClassifyCensorBoolFlag("musicEnabled"));
        }

        private sealed class FakeConfigData { public int dummy = 0; }
        private sealed class FakeEventSettingData { public int dummy = 0; }
        private sealed class FakeHeroineSettingData { public int dummy = 0; }
        private sealed class FakeGatherItemData { public int dummy = 0; }
        private sealed class FakePlayDataManager { public int money = 0; }
        private sealed class FakePlayerItemData { public int count = 0; }

        [Fact]
        public void PresetKeywords_FiltersStaticSettingConfigTemplates_WhileKeepingLivePlayData()
        {
            Assert.True(PresetKeywords.IsStaticConfigType(typeof(FakeConfigData)));
            Assert.True(PresetKeywords.IsStaticConfigType(typeof(FakeEventSettingData)));
            Assert.True(PresetKeywords.IsStaticConfigType(typeof(FakeHeroineSettingData)));
            Assert.True(PresetKeywords.IsStaticConfigType(typeof(FakeGatherItemData)));

            Assert.False(PresetKeywords.IsStaticConfigType(typeof(FakePlayDataManager)));
            Assert.False(PresetKeywords.IsStaticConfigType(typeof(FakePlayerItemData)));
            Assert.Equal(0, PresetKeywords.GetRootScanTier("SampleStudio.PlayData.PlayDataManager"));
        }

        [Fact]
        public void MethodCatalog_SearchesPresets_SuggestsSafeActions_AndResolvesKeys()
        {
            // Search inside UniTrans.Tests assembly specifically
            Func<string, bool> filter = asm => !asm.Equals("UniTrans.Tests", StringComparison.OrdinalIgnoreCase);

            var godHits = MethodCatalog.SearchMethods("SampleCheatPlayData", "god_mode", 20, filter, out _);
            Assert.Contains(godHits, h => h.MethodName == "TakeDamage" && h.SuggestedAction == "skip");

            var multHits = MethodCatalog.SearchMethods("SampleCheatPlayData", "multiplier", 20, filter, out _);
            var gainMoney = multHits.Find(h => h.MethodName == "GainMoney");
            Assert.NotNull(gainMoney);
            Assert.Equal("multiply_arg0", gainMoney.SuggestedAction);
            Assert.Equal(10, gainMoney.SuggestedValue);
            Assert.Contains("multiply_arg0", gainMoney.SupportedActions);
            Assert.Contains("skip", gainMoney.SupportedActions);

            var unlockHits = MethodCatalog.SearchMethods("SampleCheatPlayData", "unlock_all", 20, filter, out _);
            Assert.Contains(unlockHits, h => h.MethodName == "IsCGUnlocked" && h.SuggestedAction == "return_true");
            Assert.Contains(unlockHits, h => h.MethodName == "IsLocked" && h.SuggestedAction == "return_false");

            var spendHits = MethodCatalog.SearchMethods("SampleCheatPlayData", "free_spend", 20, filter, out _);
            Assert.Contains(spendHits, h => h.MethodName == "SpendGold" && h.SuggestedAction == "skip");
            Assert.Contains(spendHits, h => h.MethodName == "GetShopPrice" && h.SuggestedAction == "return_const" && h.SuggestedValue == 0);

            var resolved = MethodCatalog.ResolveMethodByKey(gainMoney.MethodKey, filter);
            Assert.NotNull(resolved);
            Assert.Equal("GainMoney", resolved.Name);
        }

        [Fact]
        public void RichTextProcessor_NormalizesFullWidthSpacesAndPunctuation_WithoutCorruptingTagsOrCjkTargets()
        {
            // Vietnamese target: U+3000 becomes double NBSP (\u00A0\u00A0), full-width punctuation becomes ASCII,
            // while <sprite name="..."> and <color=...> tags remain 100% untouched!
            string rawUi = "\u3000\u3000<sprite name=\"rightButton\"> Đóng màn hình\u3000<sprite name=\"tab\"> Chuyển trang\u3000\u3000";
            string normUi = RichTextProcessor.NormalizeDisplayText(rawUi, "vi");
            Assert.DoesNotContain("\u3000", normUi);
            Assert.Equal("\u00A0\u00A0\u00A0\u00A0<sprite name=\"rightButton\"> Đóng màn hình\u00A0\u00A0<sprite name=\"tab\"> Chuyển trang\u00A0\u00A0\u00A0\u00A0", normUi);

            string rawIndented = "\u3000Miệng";
            Assert.Equal("\u00A0\u00A0Miệng", RichTextProcessor.NormalizeDisplayText(rawIndented, "vi"));

            string rawFullWidth = "[Ban đêm] Trêu chọc\uFF08Hãy cải tạo!\uFF09\uFF1A100%\u3000";
            Assert.Equal("[Ban đêm] Trêu chọc(Hãy cải tạo!):100%\u00A0\u00A0", RichTextProcessor.NormalizeDisplayText(rawFullWidth, "vi"));

            // Whitespace-only pooled tooltip normalization (leaves punctuation intact, strips tofu-causing U+3000)
            Assert.True(RichTextProcessor.ContainsIncompatibleWhitespace("\u3000\u3000", "vi"));
            Assert.Equal("\u00A0\u00A0\u00A0\u00A0", RichTextProcessor.NormalizeWhitespaceOnly("\u3000\u3000", "vi"));

            // CJK targets (ja/zh/ko) preserve U+3000 and full-width punctuation natively!
            Assert.False(RichTextProcessor.ContainsIncompatibleWhitespace("\u3000\u3000", "ja"));
            Assert.Equal(rawFullWidth, RichTextProcessor.NormalizeDisplayText(rawFullWidth, "ja"));
            Assert.Equal(rawFullWidth, RichTextProcessor.NormalizeDisplayText(rawFullWidth, "zh"));
            Assert.Equal(rawFullWidth, RichTextProcessor.NormalizeDisplayText(rawFullWidth, "ko"));
        }

        [Fact]
        public void TranslationCache_AndDebouncer_ClearStaleQueueAndIsolateFlatCacheOnLanguageSwitch()
        {
            string tmpDir = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "unitrans_test_" + Guid.NewGuid().ToString("N"));
            System.IO.Directory.CreateDirectory(tmpDir);
            try
            {
                string viPath = System.IO.Path.Combine(tmpDir, "translations_flat_cache.json");
                string koPath = System.IO.Path.Combine(tmpDir, "translations_flat_cache_ko.json");

                var cache = new TranslationCache();
                cache.SetCacheFile(viPath);
                cache.Set("NewGame", "Trò chơi mới", save: true);
                cache.QueueForTranslation("Option", "TMP", "Title");

                // Switch live to Korean: update path ONLY (must NOT overwrite viPath!), clear old cache + pending batch queue
                cache.SetCachePathOnly(koPath);
                cache.BulkLoad(new Dictionary<string, object> { ["Load"] = "로드" }, clearExisting: true);

                // Queued "Option" from Vietnamese epoch must have been cleared from _batchQueue
                Assert.Null(cache.PopBatchIfReady(Environment.TickCount64 + 1000, 32, 0));
                Assert.False(cache.TryGet("NewGame", out _));
                Assert.True(cache.TryGet("Load", out var koLoad));
                Assert.Equal("로드", koLoad);

                // Background SaveToDisk must write Korean to koPath and leave viPath completely intact!
                cache.SaveToDisk();
                Assert.Contains("Trò chơi mới", System.IO.File.ReadAllText(viPath));
                Assert.Contains("로드", System.IO.File.ReadAllText(koPath));

                // TypewriterDebouncer.Clear cancels pending callbacks across language switch
                var debouncer = new TypewriterDebouncer(100);
                string fired = null;
                debouncer.Observe(7, "え", 1000, s => fired = s);
                debouncer.Clear();
                debouncer.Tick(2000);
                Assert.Null(fired);
            }
            finally
            {
                try { System.IO.Directory.Delete(tmpDir, true); } catch { }
            }
        }
    }
}

namespace SampleGame.PlayData
{
    public sealed class SampleCheatPlayData
    {
        public void TakeDamage(int dmg) { }
        public void SpendGold(int cost) { }
        public void GainMoney(int amount) { }
        public bool IsCGUnlocked(int id) => false;
        public bool IsLocked(int id) => true;
        public int GetShopPrice(int itemId) => 500;
        public float GetDropRate() => 0.1f;
    }
}
