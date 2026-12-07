using System.Globalization;
using System.Runtime.InteropServices;
using Windows.UI;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;

namespace Margent;

internal readonly record struct ThemeColors(
    Color Paper,
    Color Surface,
    Color Chrome,
    Color Flyout,
    Color Ink,
    Color SecondaryInk,
    Color Stroke,
    Color Divider,
    Color Scrim,
    Color Accent,
    Color AccentForeground,
    Color AccentLine,
    Color AccentTint,
    bool IsDark);

internal static class WindowsPalette
{
    private static readonly (string ResourceKey, string BrushKey)[] ControlBrushBindings =
    [
        ("TextFillColorPrimaryBrush", "MargentInkBrush"),
        ("TextFillColorSecondaryBrush", "MargentSecondaryInkBrush"),
        ("CardBackgroundFillColorDefaultBrush", "MargentSurfaceBrush"),
        ("CardStrokeColorDefaultBrush", "MargentStrokeBrush"),
        ("DividerStrokeColorDefaultBrush", "MargentDividerBrush"),
        ("LayerFillColorDefaultBrush", "MargentPaperBrush"),
        ("LayerFillColorAltBrush", "MargentPaperBrush"),
        ("AcrylicInAppFillColorDefaultBrush", "MargentFlyoutBrush"),
        ("SolidBackgroundFillColorBaseBrush", "MargentPaperBrush"),
        ("SurfaceStrokeColorFlyoutBrush", "MargentStrokeBrush"),
        ("SmokeFillColorDefaultBrush", "MargentScrimBrush"),
        ("ControlAltFillColorSecondaryBrush", "MargentChromeBrush"),

        ("TextControlBackground", "MargentSurfaceBrush"),
        ("TextControlBackgroundPointerOver", "MargentSurfaceBrush"),
        ("TextControlBackgroundFocused", "MargentSurfaceBrush"),
        ("TextControlForeground", "MargentInkBrush"),
        ("TextControlForegroundPointerOver", "MargentInkBrush"),
        ("TextControlForegroundFocused", "MargentInkBrush"),
        ("TextControlHeaderForeground", "MargentInkBrush"),
        ("TextControlPlaceholderForeground", "MargentSecondaryInkBrush"),
        ("TextControlPlaceholderForegroundPointerOver", "MargentSecondaryInkBrush"),
        ("TextControlPlaceholderForegroundFocused", "MargentSecondaryInkBrush"),
        ("TextControlBorderBrush", "MargentStrokeBrush"),
        ("TextControlBorderBrushPointerOver", "MargentSecondaryInkBrush"),
        ("TextControlBorderBrushFocused", "MargentAccentLineBrush"),
        ("TextControlElevationBorderBrush", "MargentStrokeBrush"),
        ("TextControlElevationBorderFocusedBrush", "MargentAccentLineBrush"),
        ("ControlElevationBorderBrush", "MargentStrokeBrush"),

        ("ComboBoxBackground", "MargentSurfaceBrush"),
        ("ComboBoxBackgroundPointerOver", "MargentChromeBrush"),
        ("ComboBoxBackgroundPressed", "MargentChromeBrush"),
        ("ComboBoxForeground", "MargentInkBrush"),
        ("ComboBoxForegroundPointerOver", "MargentInkBrush"),
        ("ComboBoxForegroundPressed", "MargentInkBrush"),
        ("ComboBoxHeaderForeground", "MargentInkBrush"),
        ("ComboBoxBorderBrush", "MargentStrokeBrush"),
        ("ComboBoxBorderBrushPointerOver", "MargentSecondaryInkBrush"),
        ("ComboBoxBorderBrushPressed", "MargentStrokeBrush"),
        ("ComboBoxDropDownGlyphForeground", "MargentSecondaryInkBrush"),
        ("ComboBoxDropDownGlyphForegroundPointerOver", "MargentInkBrush"),
        ("ComboBoxDropDownGlyphForegroundPressed", "MargentAccentBrush"),
        ("ComboBoxDropDownBackground", "MargentFlyoutBrush"),
        ("ComboBoxDropDownBorderBrush", "MargentStrokeBrush"),
        ("ComboBoxItemBackgroundPointerOver", "MargentChromeBrush"),
        ("ComboBoxItemBackgroundPressed", "MargentChromeBrush"),
        ("ComboBoxItemBackgroundSelected", "MargentAccentTintBrush"),
        ("ComboBoxItemBackgroundSelectedPointerOver", "MargentAccentTintBrush"),
        ("ComboBoxItemBackgroundSelectedPressed", "MargentAccentTintBrush"),
        ("ComboBoxItemForeground", "MargentInkBrush"),
        ("ComboBoxItemForegroundPointerOver", "MargentInkBrush"),
        ("ComboBoxItemForegroundPressed", "MargentInkBrush"),
        ("ComboBoxItemForegroundSelected", "MargentInkBrush"),
        ("ComboBoxItemForegroundSelectedPointerOver", "MargentInkBrush"),
        ("ComboBoxItemForegroundSelectedPressed", "MargentInkBrush"),
        ("ComboBoxItemPillFillBrush", "MargentAccentBrush"),

        ("MenuFlyoutPresenterBackground", "MargentFlyoutBrush"),
        ("MenuFlyoutPresenterBorderBrush", "MargentStrokeBrush"),
        ("MenuFlyoutItemBackgroundPointerOver", "MargentChromeBrush"),
        ("MenuFlyoutItemBackgroundPressed", "MargentChromeBrush"),
        ("MenuFlyoutItemForeground", "MargentInkBrush"),
        ("MenuFlyoutItemForegroundPointerOver", "MargentInkBrush"),
        ("MenuFlyoutItemForegroundPressed", "MargentInkBrush"),
        ("MenuFlyoutItemKeyboardAcceleratorTextForeground", "MargentSecondaryInkBrush"),
        ("MenuFlyoutItemKeyboardAcceleratorTextForegroundPointerOver", "MargentSecondaryInkBrush"),
        ("MenuFlyoutSeparatorBackground", "MargentDividerBrush"),
        ("RadioMenuFlyoutItemBackgroundPointerOver", "MargentChromeBrush"),
        ("RadioMenuFlyoutItemBackgroundPressed", "MargentChromeBrush"),
        ("RadioMenuFlyoutItemForeground", "MargentInkBrush"),
        ("RadioMenuFlyoutItemForegroundPointerOver", "MargentInkBrush"),
        ("RadioMenuFlyoutItemCheckGlyphForeground", "MargentAccentBrush"),
        ("RadioMenuFlyoutItemCheckGlyphForegroundPointerOver", "MargentAccentBrush"),

        ("ToggleButtonBackgroundChecked", "MargentAccentBrush"),
        ("ToggleButtonBackgroundCheckedPointerOver", "MargentAccentLineBrush"),
        ("ToggleButtonBackgroundCheckedPressed", "MargentAccentLineBrush"),
        ("ToggleButtonForegroundChecked", "MargentAccentForegroundBrush"),
        ("ToggleButtonForegroundCheckedPointerOver", "MargentAccentForegroundBrush"),
        ("ToggleButtonForegroundCheckedPressed", "MargentAccentForegroundBrush"),
        ("ToggleButtonBorderBrushChecked", "MargentAccentLineBrush"),
        ("ToggleButtonBorderBrushCheckedPointerOver", "MargentAccentLineBrush"),
        ("ToggleButtonBorderBrushCheckedPressed", "MargentAccentLineBrush"),
    ];

    private static readonly (string ResourceKey, string BrushKey)[] DialogOnlyBrushBindings =
    [
        ("ContentDialogBackground", "MargentPaperBrush"),
        ("ContentDialogTopOverlay", "MargentPaperBrush"),
        ("ContentDialogBorderBrush", "MargentStrokeBrush"),
        ("ContentDialogSeparatorBorderBrush", "MargentDividerBrush"),
        ("ContentDialogForeground", "MargentInkBrush"),
        ("ContentDialogSmokeFill", "MargentScrimBrush"),

        ("ButtonBackground", "MargentSurfaceBrush"),
        ("ButtonBackgroundPointerOver", "MargentChromeBrush"),
        ("ButtonBackgroundPressed", "MargentChromeBrush"),
        ("ButtonForeground", "MargentInkBrush"),
        ("ButtonForegroundPointerOver", "MargentInkBrush"),
        ("ButtonForegroundPressed", "MargentInkBrush"),
        ("ButtonBorderBrush", "MargentStrokeBrush"),
        ("ButtonBorderBrushPointerOver", "MargentStrokeBrush"),
        ("ButtonBorderBrushPressed", "MargentStrokeBrush"),

        ("AccentButtonBackground", "MargentAccentBrush"),
        ("AccentButtonBackgroundPointerOver", "MargentAccentLineBrush"),
        ("AccentButtonBackgroundPressed", "MargentAccentLineBrush"),
        ("AccentButtonForeground", "MargentAccentForegroundBrush"),
        ("AccentButtonForegroundPointerOver", "MargentAccentForegroundBrush"),
        ("AccentButtonForegroundPressed", "MargentAccentForegroundBrush"),
        ("AccentButtonBorderBrush", "MargentAccentLineBrush"),
        ("AccentButtonBorderBrushPointerOver", "MargentAccentLineBrush"),
        ("AccentButtonBorderBrushPressed", "MargentAccentLineBrush"),
    ];

    public static void ApplyControlThemeResources(ResourceDictionary target, bool highContrast)
    {
        var appResources = Application.Current.Resources;
        foreach (var (key, brushKey) in ControlBrushBindings)
        {
            if (highContrast)
            {
                TryRemoveResource(target, key);
            }
            else if (!target.ContainsKey(key) && appResources.TryGetValue(brushKey, out var brush))
            {
                TrySetResource(target, key, brush);
            }
        }
        if (highContrast)
        {
            TryRemoveResource(target, "TextControlBorderThemeThickness");
            TryRemoveResource(target, "TextControlBorderThemeThicknessFocused");
        }
        else
        {
            if (!target.ContainsKey("TextControlBorderThemeThickness"))
            {
                TrySetResource(target, "TextControlBorderThemeThickness", new Thickness(1));
            }
            if (!target.ContainsKey("TextControlBorderThemeThicknessFocused"))
            {
                TrySetResource(target, "TextControlBorderThemeThicknessFocused", new Thickness(1));
            }
        }
    }

    private static void TrySetResource(ResourceDictionary target, string key, object value)
    {
        try
        {
            target[key] = value;
        }
        catch (COMException)
        {
            // WinUI 3 freezes ResourceDictionary entries once resolved by the live visual tree;
            // our SolidColorBrush instances are mutated in-place via SolidColorBrush.Color.
        }
    }

    private static void TryRemoveResource(ResourceDictionary target, string key)
    {
        if (!target.ContainsKey(key))
        {
            return;
        }
        try
        {
            target.Remove(key);
        }
        catch (COMException)
        {
        }
    }

    public static void StyleDialog(ContentDialog dialog, ElementTheme theme, bool highContrast = false)
    {
        dialog.RequestedTheme = theme;
        dialog.CornerRadius = new CornerRadius(10);
        if (highContrast)
        {
            return;
        }
        var appResources = Application.Current.Resources;
        ApplyControlThemeResources(dialog.Resources, highContrast: false);
        foreach (var (key, brushKey) in DialogOnlyBrushBindings)
        {
            if (appResources.TryGetValue(brushKey, out var brush))
            {
                dialog.Resources[key] = brush;
            }
        }
        if (appResources.TryGetValue("MargentPaperBrush", out var paper) && paper is Brush paperBrush)
        {
            dialog.Background = paperBrush;
        }
        if (appResources.TryGetValue("MargentInkBrush", out var ink) && ink is Brush inkBrush)
        {
            dialog.Foreground = inkBrush;
        }
        if (appResources.TryGetValue("MargentStrokeBrush", out var stroke) && stroke is Brush strokeBrush)
        {
            dialog.BorderBrush = strokeBrush;
        }
    }

    public static Color ParseHex(string hex, Color fallback = default)
    {
        var span = hex.AsSpan().Trim();
        if (span.StartsWith("#"))
        {
            span = span[1..];
        }
        if (span.Length == 6
            && byte.TryParse(span[..2], NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var r)
            && byte.TryParse(span.Slice(2, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var g)
            && byte.TryParse(span.Slice(4, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var b))
        {
            return Color.FromArgb(255, r, g, b);
        }
        return fallback.A == 0 ? Color.FromArgb(255, 100, 116, 139) : fallback;
    }

    public static ThemeColors Resolve(string? themeName, string? accentName, Color systemLightAccent, Color systemDarkAccent)
    {
        var theme = themeName is "sepia" or "dark" or "oled" ? themeName : "light";
        var isDark = theme is "dark" or "oled";

        var (paper, surface, chrome, ink, secondary, stroke, divider, scrim) = theme switch
        {
            "sepia" => (
                ParseHex("#F4ECDC"),
                ParseHex("#FAF3E5"),
                ParseHex("#EAE0CC"),
                ParseHex("#342A1E"),
                ParseHex("#6D5E4B"),
                Color.FromArgb(36, 52, 42, 30),
                Color.FromArgb(24, 52, 42, 30),
                Color.FromArgb(72, 42, 32, 18)),
            "dark" => (
                ParseHex("#181715"),
                ParseHex("#22211E"),
                ParseHex("#262522"),
                ParseHex("#EAE5DC"),
                ParseHex("#A9A398"),
                Color.FromArgb(36, 234, 229, 220),
                Color.FromArgb(22, 234, 229, 220),
                Color.FromArgb(138, 0, 0, 0)),
            "oled" => (
                ParseHex("#000000"),
                ParseHex("#0E0E0D"),
                ParseHex("#161614"),
                ParseHex("#E5E1D8"),
                ParseHex("#A39D92"),
                Color.FromArgb(42, 255, 255, 255),
                Color.FromArgb(26, 255, 255, 255),
                Color.FromArgb(178, 0, 0, 0)),
            _ => (
                ParseHex("#FAF8F3"),
                ParseHex("#FFFFFF"),
                ParseHex("#F1EDE4"),
                ParseHex("#1E1C19"),
                ParseHex("#5F5A52"),
                Color.FromArgb(32, 30, 28, 25),
                Color.FromArgb(20, 30, 28, 25),
                Color.FromArgb(62, 28, 24, 18)),
        };

        var flyout = Mix(paper, surface, theme switch
        {
            "oled" => 0.72,
            "dark" => 0.78,
            _ => 0.88,
        });

        var (accent, fg, line, tint) = ResolveAccent(theme, isDark, accentName, paper, systemLightAccent, systemDarkAccent);
        return new ThemeColors(paper, surface, chrome, flyout, ink, secondary, stroke, divider, scrim, accent, fg, line, tint, isDark);
    }

    private static (Color Main, Color Foreground, Color Line, Color Tint) ResolveAccent(
        string theme,
        bool isDark,
        string? accentName,
        Color paper,
        Color systemLight,
        Color systemDark)
    {
        var preset = accentName is "teal" or "cobalt" or "forest" or "indigo" or "plum" or "graphite"
            ? accentName
            : "system";

        if (preset == "system")
        {
            var main = isDark ? systemDark : systemLight;
            var fg = ContrastingForeground(main);
            var line = Mix(main, paper, isDark ? 0.76 : 0.82);
            var tint = Mix(main, paper, isDark ? 0.22 : 0.14);
            return (main, fg, line, tint);
        }

        var (mainHex, lineHex, tintHex, fgHex) = (preset, theme) switch
        {
            ("cobalt", "light") => ("#1F568A", "#3D7BB3", "#E5EFF9", "#FAF8F3"),
            ("cobalt", "sepia") => ("#21507E", "#4676A3", "#E0E9F0", "#FAF3E5"),
            ("cobalt", "dark") => ("#7BB5EB", "#4582BA", "#152536", "#0E151D"),
            ("cobalt", _) => ("#7BB5EB", "#4582BA", "#0D1B29", "#080E14"),

            ("forest", "light") => ("#23684A", "#438D6D", "#E4F2EB", "#FAF8F3"),
            ("forest", "sepia") => ("#245F43", "#4A8267", "#DFEADD", "#FAF3E5"),
            ("forest", "dark") => ("#75C79F", "#3D9068", "#142C20", "#0E1612"),
            ("forest", _) => ("#75C79F", "#3D9068", "#0C2016", "#080F0B"),

            ("indigo", "light") => ("#464998", "#6C70BE", "#ECECF9", "#FAF8F3"),
            ("indigo", "sepia") => ("#43448A", "#6B6CAD", "#E6E3EE", "#FAF3E5"),
            ("indigo", "dark") => ("#9FA3EF", "#6A6EC2", "#1E1F38", "#111220"),
            ("indigo", _) => ("#9FA3EF", "#6A6EC2", "#15162B", "#0B0C17"),

            ("plum", "light") => ("#7D3559", "#A85A80", "#F7E8EF", "#FAF8F3"),
            ("plum", "sepia") => ("#733252", "#9C5677", "#F0DFE5", "#FAF3E5"),
            ("plum", "dark") => ("#DD90B6", "#A85C82", "#321926", "#1D0F16"),
            ("plum", _) => ("#DD90B6", "#A85C82", "#26101B", "#14090F"),

            ("graphite", "light") => ("#3D3A35", "#6F6A61", "#ECE9E2", "#FAF8F3"),
            ("graphite", "sepia") => ("#463C30", "#756756", "#E7DECB", "#FAF3E5"),
            ("graphite", "dark") => ("#CDC6BC", "#8F887E", "#2B2926", "#181715"),
            ("graphite", _) => ("#D1CBC1", "#8F887E", "#1C1B19", "#0A0A09"),

            (_, "light") => ("#1C6E77", "#38929B", "#E5F2F2", "#FAF8F3"),
            (_, "sepia") => ("#1B615D", "#42847D", "#DFECE6", "#FAF3E5"),
            (_, "dark") => ("#78C6CE", "#3F9199", "#162E2E", "#121515"),
            _ => ("#78C6CE", "#3F9199", "#0E2223", "#090C0C"),
        };

        return (ParseHex(mainHex), ParseHex(fgHex), ParseHex(lineHex), ParseHex(tintHex));
    }

    public static Color Mix(Color a, Color b, double ratioA)
    {
        var rB = 1.0 - ratioA;
        return Color.FromArgb(
            255,
            (byte)Math.Clamp(Math.Round(a.R * ratioA + b.R * rB), 0, 255),
            (byte)Math.Clamp(Math.Round(a.G * ratioA + b.G * rB), 0, 255),
            (byte)Math.Clamp(Math.Round(a.B * ratioA + b.B * rB), 0, 255));
    }

    private static Color ContrastingForeground(Color bg)
    {
        var light = ParseHex("#FAF8F3");
        var dark = ParseHex("#121210");
        return ContrastRatio(bg, light) >= ContrastRatio(bg, dark) ? light : dark;
    }

    private static double ContrastRatio(Color a, Color b)
    {
        var la = Luminance(a);
        var lb = Luminance(b);
        return (Math.Max(la, lb) + 0.05) / (Math.Min(la, lb) + 0.05);
    }

    private static double Luminance(Color c)
    {
        static double Channel(byte v)
        {
            var s = v / 255.0;
            return s <= 0.03928 ? s / 12.92 : Math.Pow((s + 0.055) / 1.055, 2.4);
        }
        return 0.2126 * Channel(c.R) + 0.7152 * Channel(c.G) + 0.0722 * Channel(c.B);
    }
}
