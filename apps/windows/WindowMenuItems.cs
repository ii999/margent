using Microsoft.UI.Xaml.Controls;

namespace Margent;

internal static class WindowMenuItems
{
    public static void Populate(MenuFlyout menu, WindowsStrings strings, Action<string> command, bool? fullScreen = null)
    {
        // A reader menu can include document commands above this shared application group.
        while (menu.Items.Count > 0 && Equals(menu.Items[^1].Tag, "windowCommand"))
            menu.Items.RemoveAt(menu.Items.Count - 1);
        void Separator() => menu.Items.Add(new MenuFlyoutSeparator { Tag = "windowCommand" });
        void Add(string label, string action, string glyph, string? shortcut = null)
        {
            var item = new MenuFlyoutItem { Text = label, Icon = new FontIcon { Glyph = glyph }, Tag = "windowCommand" };
            if (shortcut is not null) item.KeyboardAcceleratorTextOverride = shortcut;
            item.Click += (_, _) => command(action);
            menu.Items.Add(item);
        }
        if (menu.Items.Count > 0) Separator();
        Add(strings.NewWindow, "newWindow", "\uE8A7", "Ctrl+N");
        if (fullScreen is { } active)
            Add(active ? strings.ExitFullScreen : strings.EnterFullScreen, "fullScreen", active ? "\uE73F" : "\uE740");
        Add(strings.ProvidersDialogTitle, "models", "\uE8D7");
        Add(strings.About, "about", "\uE946");
        Separator();
        Add(strings.TrayQuit, "quit", "\uE7E8", "Ctrl+Q");
    }

}
