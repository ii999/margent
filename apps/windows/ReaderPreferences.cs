using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.UI.System;
using Microsoft.UI.Xaml;
using Windows.Graphics;
using Windows.UI;
using Windows.UI.ViewManagement;

namespace Margent;

internal sealed record SavedWindowBounds(int X, int Y, int Width, int Height, bool Maximized);

internal sealed class ReaderPreferences
{
    private readonly string _file;
    private readonly string _windowFile;
    private readonly UISettings _system = new();
    private ThemeSettings _theme;
    private JsonObject _values;

    public ReaderPreferences(string dataFolder, Microsoft.UI.WindowId windowId)
    {
        _file = Path.Combine(dataFolder, "device-preferences.json");
        _windowFile = Path.Combine(dataFolder, "window-state.json");
        try
        {
            _values = File.Exists(_file) && JsonNode.Parse(File.ReadAllText(_file)) is JsonObject stored
                ? stored : new JsonObject();
        }
        catch (JsonException error)
        {
            Trace.WriteLine(error.Message, "Margent preferences");
            _values = new JsonObject();
        }
        _values.Remove("systemAccent");
        _theme = ThemeSettings.CreateForWindowId(windowId);
        _system.ColorValuesChanged += (_, _) => SystemChanged?.Invoke();
        _theme.Changed += OnThemeChanged;
    }

    public void ObserveWindow(Microsoft.UI.WindowId windowId)
    {
        _theme.Changed -= OnThemeChanged;
        _theme = ThemeSettings.CreateForWindowId(windowId);
        _theme.Changed += OnThemeChanged;
    }

    private void OnThemeChanged(ThemeSettings sender, object args) => SystemChanged?.Invoke();

    public event Action? SystemChanged;

    public bool CheckForUpdates => _values["updateCheck"] is not JsonValue value
        || !value.TryGetValue<bool>(out var check) || check;

    public string? DismissedUpdate => _values["dismissedUpdate"] is JsonValue value
        && value.TryGetValue<string>(out var version) ? version : null;

    public void DismissUpdate(string version)
    {
        var next = _values.DeepClone().AsObject();
        next["dismissedUpdate"] = version;
        Save(next);
    }

    public bool VoiceAuthorized =>
        _values["voiceAuthorized"] is JsonValue value && value.TryGetValue<bool>(out var granted) && granted;

    public bool HighContrast => _theme.HighContrast;

    public bool AnimationsEnabled => _system.AnimationsEnabled;

    public string ThemeName =>
        _values["theme"] is JsonValue value && value.TryGetValue<string>(out var theme)
        && theme is "light" or "sepia" or "dark" or "oled"
            ? theme
            : "light";

    public string AccentName =>
        _values["accent"] is JsonValue value && value.TryGetValue<string>(out var accent)
            ? accent
            : "system";

    public string LanguagePreference =>
        _values["language"] is JsonValue value && value.TryGetValue<string>(out var lang)
            ? lang
            : "system";

    public WindowsStrings Strings => WindowsStrings.ForLanguage(LanguagePreference);

    public ThemeColors ResolvedColors =>
        WindowsPalette.Resolve(
            ThemeName,
            AccentName,
            _system.GetColorValue(UIColorType.AccentDark1),
            _system.GetColorValue(UIColorType.AccentLight1));

    public ElementTheme NativeTheme
    {
        get
        {
            if (_theme.HighContrast)
            {
                return ElementTheme.Default;
            }
            return ThemeName is "dark" or "oled" ? ElementTheme.Dark : ElementTheme.Light;
        }
    }

    public JsonObject Snapshot()
    {
        var snapshot = _values.DeepClone().AsObject();
        snapshot.Remove("dismissedUpdate");
        snapshot["accent"] ??= "system";
        snapshot["systemAccent"] = new JsonObject
        {
            ["light"] = CssColor(_system.GetColorValue(UIColorType.AccentDark1)),
            ["dark"] = CssColor(_system.GetColorValue(UIColorType.AccentLight1)),
        };
        return snapshot;
    }

    public bool Merge(JsonElement changes)
    {
        var next = _values.DeepClone().AsObject();
        foreach (var item in changes.EnumerateObject())
        {
            if (item.Name is not ("systemAccent" or "dismissedUpdate"))
            {
                next[item.Name] = JsonNode.Parse(item.Value.GetRawText());
            }
        }
        if (JsonNode.DeepEquals(next, _values)) return false;
        Save(next);
        return true;
    }

    private void Save(JsonObject next)
    {
        var pending = _file + ".tmp";
        File.WriteAllText(pending, next.ToJsonString());
        File.Move(pending, _file, overwrite: true);
        _values = next;
    }

    public SavedWindowBounds? LoadWindowBounds()
    {
        try
        {
            if (!File.Exists(_windowFile))
            {
                return null;
            }
            var bounds = JsonSerializer.Deserialize<SavedWindowBounds>(File.ReadAllText(_windowFile));
            return bounds is { Width: >= 640, Height: >= 460 } ? bounds : null;
        }
        catch (Exception error)
        {
            Trace.WriteLine(error.Message, "Margent window state");
            return null;
        }
    }

    public void SaveWindowBounds(RectInt32 rect, bool maximized)
    {
        try
        {
            if (rect.Width < 400 || rect.Height < 300)
            {
                return;
            }
            var payload = JsonSerializer.Serialize(
                new SavedWindowBounds(rect.X, rect.Y, rect.Width, rect.Height, maximized));
            var pending = _windowFile + ".tmp";
            File.WriteAllText(pending, payload);
            File.Move(pending, _windowFile, overwrite: true);
        }
        catch (Exception error)
        {
            Trace.WriteLine(error.Message, "Margent window state");
        }
    }

    private static string CssColor(Color color) => $"#{color.R:x2}{color.G:x2}{color.B:x2}";
}
