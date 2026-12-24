using System.Runtime.InteropServices;
using Microsoft.UI.Dispatching;

namespace Margent;

/// <summary>Notification-area entry for the existing WinUI window and service.</summary>
internal sealed class HostingTrayIcon(
    nint window,
    DispatcherQueue dispatcher,
    Func<WindowsStrings> strings,
    Action open,
    Action phones,
    Action quit) : IDisposable
{
    private const uint CallbackMessage = 0x8000 + 31;
    private const uint NotificationAdd = 0;
    private const uint NotificationDelete = 2;
    private const uint NotificationSetFocus = 3;
    private const uint NotificationSetVersion = 4;
    private const uint IconId = 1;
    private const uint OpenCommand = 1;
    private const uint QuitCommand = 2;
    private const uint PhonesCommand = 3;
    private readonly uint _taskbarCreated = RegisterWindowMessage("TaskbarCreated");
    private SubclassProc? _subclass;
    private nint _icon;
    private bool _wanted;
    private bool _installed;
    private bool _version4;

    public bool SetVisible(bool visible)
    {
        _wanted = visible;
        if (!visible)
        {
            Remove();
            return true;
        }
        if (_installed) return true;
        if (_subclass is null)
        {
            SubclassProc callback = WindowMessage;
            if (!SetWindowSubclass(window, callback, IconId, 0)) return false;
            _subclass = callback;
        }
        if (_icon == 0)
        {
            const uint loadFromFile = 0x10;
            _icon = LoadImage(0, Path.Combine(AppContext.BaseDirectory, "Assets", "Margent.ico"), 1, 32, 32, loadFromFile);
            if (_icon == 0) return false;
        }

        var data = IconData();
        // NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP
        data.Flags = 0x87;
        data.Callback = CallbackMessage;
        data.Icon = _icon;
        data.Tip = strings().AppName;
        _installed = ShellNotifyIcon(NotificationAdd, ref data);
        if (_installed)
        {
            data.Version = 4;
            _version4 = ShellNotifyIcon(NotificationSetVersion, ref data);
        }
        return _installed;
    }

    private void Remove()
    {
        if (!_installed) return;
        var data = IconData();
        ShellNotifyIcon(NotificationDelete, ref data);
        _installed = false;
    }

    private NotifyIconData IconData() => new()
    {
        Size = (uint)Marshal.SizeOf<NotifyIconData>(),
        Window = window,
        Id = IconId,
        Tip = "",
        Info = "",
        InfoTitle = "",
    };

    private nint WindowMessage(nint handle, uint message, nuint wparam, nint lparam, nuint id, nuint reference)
    {
        if (_taskbarCreated != 0 && message == _taskbarCreated)
        {
            // Explorer discards registered icons when it recreates the taskbar.
            _installed = false;
            if (_wanted && !SetVisible(true)) dispatcher.TryEnqueue(() => open());
        }
        if (message == CallbackMessage && _installed)
        {
            var notification = (ushort)lparam;
            if (notification is 0x0400 or 0x0401 || (!_version4 && notification == 0x0202))
            {
                dispatcher.TryEnqueue(() => open());
            }
            else if (notification == 0x007b || (!_version4 && notification == 0x0205))
            {
                dispatcher.TryEnqueue(() => ShowMenu(wparam));
            }
            return 0;
        }
        return DefSubclassProc(handle, message, wparam, lparam);
    }

    private void ShowMenu(nuint coordinates)
    {
        if (!_installed) return;
        var menu = CreatePopupMenu();
        if (menu == 0) return;
        uint choice;
        try
        {
            var labels = strings();
            AppendMenu(menu, 0, OpenCommand, labels.TrayOpen);
            AppendMenu(menu, 0, PhonesCommand, labels.TrayPhones);
            AppendMenu(menu, 0x800, 0, "");
            AppendMenu(menu, 0, QuitCommand, labels.TrayQuit);
            SetMenuDefaultItem(menu, OpenCommand, false);

            var x = (short)coordinates;
            var y = (short)(coordinates >> 16);
            if (!_version4 || (x == 0 && y == 0) || (x == -1 && y == -1))
            {
                var identifier = new NotifyIconIdentifier
                {
                    Size = (uint)Marshal.SizeOf<NotifyIconIdentifier>(),
                    Window = window,
                    Id = IconId,
                };
                if (ShellNotifyIconGetRect(ref identifier, out var bounds) == 0)
                {
                    x = (short)(bounds.Left + (bounds.Right - bounds.Left) / 2);
                    y = (short)bounds.Top;
                }
                else if (GetCursorPos(out var cursor))
                {
                    x = (short)cursor.X;
                    y = (short)cursor.Y;
                }
            }

            // Foreground ownership lets the native menu dismiss when the reader clicks elsewhere.
            SetForegroundWindow(window);
            const uint bottomAlignRightButtonReturnCommand = 0x20 | 0x02 | 0x100 | 0x80;
            choice = TrackPopupMenuEx(menu, bottomAlignRightButtonReturnCommand, x, y, window, 0);
            PostMessage(window, 0, 0, 0);
        }
        finally
        {
            DestroyMenu(menu);
        }

        if (choice == OpenCommand) open();
        else if (choice == PhonesCommand) phones();
        else if (choice == QuitCommand) quit();
        else if (_installed)
        {
            var data = IconData();
            ShellNotifyIcon(NotificationSetFocus, ref data);
        }
    }

    public void Dispose()
    {
        SetVisible(false);
        if (_subclass is { } callback)
        {
            RemoveWindowSubclass(window, callback, IconId);
            _subclass = null;
        }
        if (_icon != 0)
        {
            DestroyIcon(_icon);
            _icon = 0;
        }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct NotifyIconData
    {
        public uint Size;
        public nint Window;
        public uint Id;
        public uint Flags;
        public uint Callback;
        public nint Icon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Tip;
        public uint State;
        public uint StateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Info;
        public uint Version;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string InfoTitle;
        public uint InfoFlags;
        public Guid Guid;
        public nint BalloonIcon;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NotifyIconIdentifier
    {
        public uint Size;
        public nint Window;
        public uint Id;
        public Guid Guid;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Rectangle
    {
        public int Left, Top, Right, Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Point
    {
        public int X, Y;
    }

    private delegate nint SubclassProc(nint window, uint message, nuint wparam, nint lparam, nuint id, nuint reference);

    [DllImport("comctl32.dll")]
    private static extern bool SetWindowSubclass(nint window, SubclassProc callback, nuint id, nuint reference);
    [DllImport("comctl32.dll")]
    private static extern bool RemoveWindowSubclass(nint window, SubclassProc callback, nuint id);
    [DllImport("comctl32.dll")]
    private static extern nint DefSubclassProc(nint window, uint message, nuint wparam, nint lparam);
    [DllImport("shell32.dll", EntryPoint = "Shell_NotifyIconW")]
    private static extern bool ShellNotifyIcon(uint message, ref NotifyIconData data);
    [DllImport("shell32.dll", EntryPoint = "Shell_NotifyIconGetRect")]
    private static extern int ShellNotifyIconGetRect(ref NotifyIconIdentifier identifier, out Rectangle bounds);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern uint RegisterWindowMessage(string message);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern nint LoadImage(nint instance, string name, uint type, int width, int height, uint flags);
    [DllImport("user32.dll")]
    private static extern bool DestroyIcon(nint icon);
    [DllImport("user32.dll")]
    private static extern nint CreatePopupMenu();
    [DllImport("user32.dll")]
    private static extern bool DestroyMenu(nint menu);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool AppendMenu(nint menu, uint flags, nuint item, string label);
    [DllImport("user32.dll")]
    private static extern bool SetMenuDefaultItem(nint menu, uint item, bool byPosition);
    [DllImport("user32.dll")]
    private static extern uint TrackPopupMenuEx(nint menu, uint flags, int x, int y, nint window, nint parameters);
    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(nint window);
    [DllImport("user32.dll")]
    private static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool PostMessage(nint window, uint message, nuint wparam, nint lparam);
}
