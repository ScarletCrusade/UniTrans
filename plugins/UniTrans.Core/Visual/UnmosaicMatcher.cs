using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;

namespace UniTrans.Core.Visual
{
    /// <summary>
    /// Shared, false-positive-safe classifier for Unity runtime mosaic / censor overlays,
    /// shaders, post-process behaviours, and boolean censor flags across Mono and IL2CPP games.
    /// </summary>
    public static class UnmosaicMatcher
    {
        // Terms that explicitly indicate an already-uncensored or unmosaic component (NEVER hide!)
        private static readonly string[] NegativeIndicators =
        {
            "uncensor", "decensor", "unmosaic", "nomosaic", "no_mosaic", "no-mosaic",
            "antimosaic", "anti_mosaic", "removemosaic", "remove_mosaic", "hidemosaic",
            "disablemosaic", "offmosaic", "unitrans"
        };

        // Unambiguous mosaic/censor keywords in English, Romaji, Japanese, and Chinese
        private static readonly string[] StrongMosaicKeywords =
        {
            "mosaic", "mozaic", "mozaiku", "mozaik", "mosaik",
            "censor", "pixelate", "pixelize", "bokashi",
            "モザイク", "もざいく", "モザ", "ボカシ", "ぼかし",
            "局部修正", "局部消し", "黒消し", "白消し", "白修正", "黒修正", "修正板", "修正メッシュ",
            "黒海苔", "白海苔", "のり修正", "謎の光", "光線修正", "修正光",
            "马赛克", "馬賽克", "打码", "打碼", "圣光", "聖光", "黑条", "黑條", "遮挡物", "遮擋物"
        };

        // Compound overlay patterns (only matched as compound phrases so generic "blur" or "bar" UI isn't touched!)
        private static readonly string[] CompoundOverlayPatterns =
        {
            "bluroverlay", "blur_overlay", "blurmask", "blur_mask", "blurplane", "blur_plane",
            "blurbox", "blur_box", "blurquad", "blur_quad", "blurmesh", "blur_mesh", "genitalblur",
            "pixelmask", "pixel_mask", "pixelbox", "pixel_box", "pixelplane", "pixel_plane",
            "pixelmesh", "pixel_mesh", "pixeloverlay", "pixel_overlay",
            "blackbar", "black_bar", "whitebar", "white_bar",
            "censorbar", "censor_bar", "censorbox", "censor_box", "censormask", "censor_mask",
            "censormesh", "censor_mesh", "censorplane", "censor_plane", "censorquad", "censor_quad",
            "censordecal", "censor_decal", "censorpass", "censor_pass", "censorfeature", "censor_feature",
            "censorvolume", "censor_volume", "censoreffect", "censor_effect",
            "mosaicdecal", "mosaic_decal", "mosaicpass", "mosaic_pass", "mosaicfeature", "mosaic_feature",
            "mosaicvolume", "mosaic_volume", "mosaiceffect", "mosaic_effect",
            "hidebar", "hide_bar", "privacybar", "privacy_bar", "privacymask"
        };

        // Short abbreviations that only count as whole delimited tokens (e.g. "body_mzk_01", "mzkMesh")
        private static readonly Regex ShortTokenRegex = new Regex(
            @"(?:^|[_\-\s\.])(?:mzk|moz)(?:$|[_\-\s\.\d])",
            RegexOptions.IgnoreCase | RegexOptions.Compiled);

        // GameObject names that belong to main character bodies or core scene containers —
        // never disable the entire Renderer solely from GameObject name if these appear.
        private static readonly string[] ProtectedBodyTokens =
        {
            "canvas", "eventsystem", "maincamera", "main camera", "uimanager", "gamemanager",
            "characterroot", "playerroot", "bodyroot", "bodymesh", "fullbody"
        };

        // Standard shader float properties that safely disable mosaic/blur when set to 0 on a mosaic material
        // (intentionally excludes divisor properties like _Resolution / _PixelCount / _Div to avoid div-by-zero!)
        public static readonly string[] SafeZeroFloatProperties =
        {
            "_MosaicSize", "_MosaicScale", "_Mosaic", "_MosaicAmount", "_MosaicStrength",
            "_MosaicIntensity", "_MosaicLevel", "_MosaicPower", "_MosaicRatio", "_MosaicRate",
            "_MosaicAlpha", "_MosaicWeight", "_MosaicFactor", "_MosaicDensity", "_MosaicWidth", "_MosaicHeight",
            "_MosaicBlock", "_MosaicTile", "_MosaicGrid", "_MosaicOpacity", "_MosaicBlur",
            "_MozaicSize", "_MozaicScale", "_Mozaic", "_Mozaiku", "_MozaicPower", "_MozaicIntensity",
            "_PixelSize", "_PixelScale", "_Pixelate", "_Pixelation", "_PixelAmount", "_PixelStrength", "_PixelIntensity", "_PixelBlockSize",
            "_BlockSize", "_BlockScale", "_CellSize",
            "_BlurSize", "_BlurAmount", "_BlurStrength", "_BlurRadius", "_BlurIntensity", "_DistortionBlurScale",
            "_Censor", "_CensorSize", "_CensorAmount", "_CensorStrength", "_CensorAlpha", "_CensorIntensity", "_CensorScale", "_CensorOpacity", "_CensorBlur",
            "_EnableMosaic", "_UseMosaic", "_IsMosaic", "_ShowMosaic", "_MosaicOn", "_MosaicEnabled",
            "_EnableCensor", "_CensorOn", "_UseCensor",
            "_Intensity", "_Strength", "_Amount", "_Alpha", "_Opacity"
        };

        // Strictly mosaic/censor-specific GLOBAL shader properties safe to zero via Shader.SetGlobalFloat
        public static readonly string[] SafeGlobalZeroFloatProperties =
        {
            "_MosaicSize", "_MosaicScale", "_Mosaic", "_MosaicAmount", "_MosaicStrength",
            "_MosaicIntensity", "_MosaicAlpha", "_MosaicOpacity", "_MosaicOn", "_EnableMosaic",
            "_UseMosaic", "_IsMosaic", "_ShowMosaic", "_MosaicEnabled",
            "_MozaicSize", "_MozaicScale", "_Mozaic", "_Mozaiku",
            "_Censor", "_CensorSize", "_CensorAmount", "_CensorStrength", "_CensorAlpha",
            "_CensorOn", "_EnableCensor", "_UseCensor",
            "_Pixelation", "_Pixelate", "_PixelBlockSize"
        };

        // Shader keywords safely disabled on confirmed mosaic materials (restored via EnableKeyword)
        public static readonly string[] SafeDisableShaderKeywords =
        {
            "_MOSAIC_ON", "MOSAIC_ON", "MOSAIC", "USE_MOSAIC", "ENABLE_MOSAIC",
            "_CENSOR_ON", "CENSOR_ON", "USE_CENSOR", "ENABLE_CENSOR",
            "_PIXELATE_ON", "PIXELATE_ON"
        };

        public static readonly string[] SafeAlphaColorProperties =
        {
            "_Color", "_BaseColor", "_TintColor", "_MainColor"
        };

        private static readonly HashSet<string> DisableWhenTrueFlags = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "ismosaic", "usemosaic", "enablemosaic", "mosaicenabled", "showmosaic", "mosaicon",
            "hasmosaic", "mosaicflag", "mosaicactive", "mosaicvisible", "applymosaic", "drawmosaic",
            "ismozaic", "usemozaic", "enablemozaic", "mozaicenabled", "mozaicon", "mozaikuon", "usemozaiku",
            "iscensored", "iscensor", "usecensor", "enablecensor", "censorenabled", "showcensor",
            "censoron", "censormode", "censoractive", "censorvisible", "applycensor", "hascensor",
            "mosaic", "mozaic", "mozaiku", "censor", "censorship"
        };

        private static readonly HashSet<string> EnableWhenTrueFlags = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "nomosaic", "removemosaic", "disablemosaic", "hidemosaic", "offmosaic", "unmosaic",
            "isuncensored", "uncensored", "uncensormode", "uncensorenabled", "enableuncensor",
            "useuncensor", "decensormode", "decensored", "nocensor", "disablecensor", "removecensor"
        };

        public static bool HasNegativeIndicator(string text)
        {
            if (string.IsNullOrEmpty(text)) return false;
            var lower = text.ToLowerInvariant();
            for (int i = 0; i < NegativeIndicators.Length; i++)
            {
                if (lower.Contains(NegativeIndicators[i]))
                    return true;
            }
            return false;
        }

        public static bool IsMosaicName(string name)
        {
            if (string.IsNullOrWhiteSpace(name)) return false;
            if (HasNegativeIndicator(name)) return false;

            var lower = name.ToLowerInvariant();
            for (int i = 0; i < StrongMosaicKeywords.Length; i++)
            {
                if (lower.Contains(StrongMosaicKeywords[i]))
                    return true;
            }

            for (int i = 0; i < CompoundOverlayPatterns.Length; i++)
            {
                if (lower.Contains(CompoundOverlayPatterns[i]))
                    return true;
            }

            if (ShortTokenRegex.IsMatch(lower))
                return true;

            return false;
        }

        public static bool IsMosaicShaderName(string shaderName)
        {
            if (string.IsNullOrWhiteSpace(shaderName)) return false;
            if (HasNegativeIndicator(shaderName)) return false;
            if (IsMosaicName(shaderName)) return true;

            var lower = shaderName.ToLowerInvariant();
            if (lower.Contains("/pixel") || lower.EndsWith("pixel") ||
                lower.Contains("/blurcensor") || lower.Contains("/censor"))
                return true;

            return false;
        }

        public static bool IsProtectedBodyOrContainer(string name)
        {
            if (string.IsNullOrWhiteSpace(name)) return false;
            var compact = name.ToLowerInvariant().Replace("_", "").Replace("-", "").Replace(" ", "");
            for (int i = 0; i < ProtectedBodyTokens.Length; i++)
            {
                if (compact == ProtectedBodyTokens[i].Replace(" ", ""))
                    return true;
            }
            return false;
        }

        public static bool IsMosaicBehaviourTypeName(string typeName)
        {
            if (string.IsNullOrWhiteSpace(typeName)) return false;
            if (HasNegativeIndicator(typeName)) return false;
            return IsMosaicName(typeName);
        }

        /// <summary>
        /// Classifies a live C# boolean field/property name:
        /// -1 =&gt; set to false when Unmosaic is enabled (e.g. enableMosaic, isCensored)
        /// +1 =&gt; set to true when Unmosaic is enabled (e.g. noMosaic, isUncensored)
        ///  0 =&gt; not an unambiguous censor/mosaic flag (leave untouched)
        /// </summary>
        public static int ClassifyCensorBoolFlag(string memberName)
        {
            if (string.IsNullOrWhiteSpace(memberName)) return 0;

            string norm = memberName.Trim();
            // Strip common C# backing-field prefixes (m_, _, s_, k_, b_)
            if (norm.StartsWith("<") && norm.Contains(">k__BackingField"))
            {
                int end = norm.IndexOf('>');
                if (end > 1) norm = norm.Substring(1, end - 1);
            }
            if (norm.StartsWith("m_", StringComparison.OrdinalIgnoreCase)) norm = norm.Substring(2);
            else if (norm.StartsWith("s_", StringComparison.OrdinalIgnoreCase)) norm = norm.Substring(2);
            else if (norm.StartsWith("b_", StringComparison.OrdinalIgnoreCase)) norm = norm.Substring(2);
            norm = norm.TrimStart('_').Replace("_", "").Replace("-", "");

            if (norm.Length == 0) return 0;
            if (EnableWhenTrueFlags.Contains(norm)) return +1;
            if (DisableWhenTrueFlags.Contains(norm)) return -1;
            return 0;
        }
    }
}
