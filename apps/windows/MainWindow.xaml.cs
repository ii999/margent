using System.Diagnostics;
using System.Numerics;
using System.Text.Json;
using Windows.Graphics;
using Windows.System;
using Windows.UI;
using Microsoft.UI;
using Microsoft.UI.Input;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;

namespace Margent;

public sealed partial class MainWindow : Window
{
    private static readonly JsonSerializerOptions ChromeJson = new(JsonSerializerDefaults.Web);
    private readonly DesktopSession _session;
    private readonly SavedWindowBounds? _cascadeBounds;
    private ReaderHost? _host;
    private ReaderPreferences? _preferences;
    private CredentialsDialog? _credentialsDialog;
    private bool _checkingClose;
    private int _connectionGeneration;
    private readonly HostingTrayIcon _tray;
    private WindowsStrings _strings = WindowsStrings.ForLanguage("system");
    private bool _closing;
    private string? _screen;
    private bool _showLibraryDialog;
    private double _paneWidth;
    private Control? _dialogOpener;
    private bool _connected;
    private string? _outlineJson;
    private ReadingOutline _outline = new([], null, false);
    private OutlineEntry? _firstMatch;
    private bool _canGoBack;
    private bool _readOnly;
    private string _viewMode = "scroll";
    private bool _readerReady;
    private bool _toolsVisible;
    private bool _readerOverlayOpen;
    private AppWindowPresenter? _windowedPresenter;
    private bool FullScreen => AppWindow.Presenter.Kind == AppWindowPresenterKind.FullScreen;
    private bool _showPagination;
    private bool _readerRevealFallbackElapsed;
    private bool _sideSheetClosing;
    private int _sideSheetOpenGeneration;
    private readonly ScalarTransition _frameOpacityTransition = new() { Duration = TimeSpan.FromMilliseconds(140) };
    private readonly Vector3Transition _frameTranslationTransition = new() { Duration = TimeSpan.FromMilliseconds(160) };
    private readonly Microsoft.UI.Dispatching.DispatcherQueueTimer _sideSheetCleanupTimer;
    private readonly Microsoft.UI.Dispatching.DispatcherQueueTimer _readerRevealTimer;
    private RectInt32 _lastNormalBounds;
    private UIElement? _activeDragElement;

    internal MainWindow(DesktopSession session, MainWindow? previous)
    {
        _session = session;
        if (previous?.AppWindow is { } prior)
        {
            var offset = (int)Math.Round(28 * (previous.Root.XamlRoot?.RasterizationScale ?? 1));
            _cascadeBounds = new(prior.Position.X + offset, prior.Position.Y + offset,
                prior.Size.Width, prior.Size.Height, false);
        }
        InitializeComponent();
        // The empty library and a just-dismissed banner can leave no child to bubble KeyDown.
        RegisterWindowAccelerator(VirtualKey.N, "newWindow");
        RegisterWindowAccelerator(VirtualKey.W, "closeWindow");
        RegisterWindowAccelerator(VirtualKey.Q, "quit");
        OutlineScrollBar.Attach(Outline);
        ReadingArea.RegisterPropertyChangedCallback(SplitView.IsPaneOpenProperty,
            (_, _) =>
            {
                Toolbar.SetContentsOpen(ReadingArea.IsPaneOpen);
                Pagination.Visibility = _showPagination && !ReadingArea.IsPaneOpen ? Visibility.Visible : Visibility.Collapsed;
                if (!ReadingArea.IsPaneOpen && _screen == "reader" && Reader.IsTabStop)
                {
                    Reader.Focus(FocusState.Programmatic);
                }
            });

        _sideSheetCleanupTimer = DispatcherQueue.CreateTimer();
        _sideSheetCleanupTimer.Interval = TimeSpan.FromMilliseconds(170);
        _sideSheetCleanupTimer.IsRepeating = false;
        _sideSheetCleanupTimer.Tick += (_, _) =>
        {
            _sideSheetClosing = false;
            if (_screen == "library" && !_showLibraryDialog)
            {
                SnapReaderFrameFullBleedHidden();
            }
        };

        _readerRevealTimer = DispatcherQueue.CreateTimer();
        _readerRevealTimer.Interval = TimeSpan.FromMilliseconds(170);
        _readerRevealTimer.IsRepeating = false;
        _readerRevealTimer.Tick += (_, _) =>
        {
            if (_screen == "reader" && !_readerReady)
            {
                _readerRevealFallbackElapsed = true;
                RefreshChrome();
            }
        };

        AppWindow.SetIcon(Path.Combine(AppContext.BaseDirectory, "Assets", "Margent.ico"));
        _tray = new HostingTrayIcon(WinRT.Interop.WindowNative.GetWindowHandle(this),
            DispatcherQueue, () => _strings, session.BringToFront, session.OpenMobileSettings, () => _ = session.QuitAsync());
        ConfigureCustomTitleBar();
        ApplyLocalization(_strings);

        Library.ActionRequested += action => _host?.SendAction(action);
        Library.WindowCommandRequested += WindowCommand;
        Library.DismissUpdateRequested += session.DismissUpdate;
        Library.DismissWelcomeRequested += () => _host?.ChangePreferences(JsonSerializer.SerializeToElement(new { welcomeClosed = true }));
        Library.PreferenceRequested += ChangePreference;
        Toolbar.ActionRequested += SendReadingAction;
        Toolbar.WindowCommandRequested += WindowCommand;
        Toolbar.VoiceRequested += active =>
        {
            if (_screen != "reader" || !_readerReady) return;
            Reader.Focus(FocusState.Programmatic);
            _host?.ToggleVoice(active);
        };
        Toolbar.FullScreenRequested += () => SetFullScreen(!FullScreen);
        Toolbar.PreferenceRequested += ChangePreference;
        Toolbar.ResetTypographyRequested += ResetTypography;
        Toolbar.ContentsRequested += ToggleContents;

        AppWindow.Changed += HandleAppWindowChanged;
        AppWindow.Closing += HandleClosing;
        Root.Loaded += (_, _) =>
        {
            ConfigureInitialWindowPlacement();
            UpdateTitleBarInsets();
            UpdateActiveTitleBar();
        };
    }

    private void RegisterWindowAccelerator(VirtualKey key, string command)
    {
        var accelerator = new KeyboardAccelerator { Key = key, Modifiers = VirtualKeyModifiers.Control };
        accelerator.Invoked += (_, args) =>
        {
            if (Reader.IsTabStop && ReferenceEquals(FocusManager.GetFocusedElement(Root.XamlRoot), Reader)) return;
            args.Handled = true;
            WindowCommand(command);
        };
        Root.KeyboardAccelerators.Add(accelerator);
    }

    private void ConfigureCustomTitleBar()
    {
        if (!AppWindowTitleBar.IsCustomizationSupported())
        {
            return;
        }
        ExtendsContentIntoTitleBar = true;
        var titleBar = AppWindow.TitleBar;
        titleBar.ExtendsContentIntoTitleBar = true;
        titleBar.PreferredHeightOption = TitleBarHeightOption.Tall;
        titleBar.ButtonBackgroundColor = Colors.Transparent;
        titleBar.ButtonInactiveBackgroundColor = Colors.Transparent;
    }

    private void ConfigureInitialWindowPlacement()
    {
        var scale = Root.XamlRoot?.RasterizationScale ?? 1.0;
        if (AppWindow.Presenter is OverlappedPresenter presenter)
        {
            presenter.PreferredMinimumWidth = (int)Math.Round(680 * scale);
            presenter.PreferredMinimumHeight = (int)Math.Round(500 * scale);

            if ((_cascadeBounds ?? _preferences?.LoadWindowBounds()) is { } saved)
            {
                var display = DisplayArea.GetFromRect(
                    new RectInt32(saved.X, saved.Y, saved.Width, saved.Height),
                    DisplayAreaFallback.Primary);
                var work = display.WorkArea;
                var width = Math.Clamp(saved.Width, Math.Min(work.Width, (int)Math.Round(680 * scale)), work.Width);
                var height = Math.Clamp(saved.Height, Math.Min(work.Height, (int)Math.Round(500 * scale)), work.Height);
                var x = Math.Clamp(saved.X, work.X, Math.Max(work.X, work.X + work.Width - width));
                var y = Math.Clamp(saved.Y, work.Y, Math.Max(work.Y, work.Y + work.Height - height));
                _lastNormalBounds = new RectInt32(x, y, width, height);
                AppWindow.MoveAndResize(_lastNormalBounds);
                if (saved.Maximized)
                {
                    presenter.Maximize();
                }
                return;
            }
        }

        var primaryWork = DisplayArea.GetFromWindowId(AppWindow.Id, DisplayAreaFallback.Primary).WorkArea;
        var initialWidth = Math.Min((int)Math.Round(1180 * scale), Math.Max(680, primaryWork.Width - 48));
        var initialHeight = Math.Min((int)Math.Round(800 * scale), Math.Max(500, primaryWork.Height - 48));
        var initialX = primaryWork.X + (primaryWork.Width - initialWidth) / 2;
        var initialY = primaryWork.Y + (primaryWork.Height - initialHeight) / 2;
        _lastNormalBounds = new RectInt32(initialX, initialY, initialWidth, initialHeight);
        AppWindow.MoveAndResize(_lastNormalBounds);
    }

    private void HandleAppWindowChanged(AppWindow sender, AppWindowChangedEventArgs args)
    {
        if (!args.DidPositionChange && !args.DidSizeChange && !args.DidPresenterChange)
        {
            return;
        }
        if (sender.Presenter is OverlappedPresenter { State: OverlappedPresenterState.Restored })
        {
            _lastNormalBounds = new RectInt32(
                sender.Position.X,
                sender.Position.Y,
                sender.Size.Width,
                sender.Size.Height);
        }
    }

    private void UpdateTitleBarInsets()
    {
        if (!AppWindowTitleBar.IsCustomizationSupported())
        {
            return;
        }
        var scale = Root.XamlRoot?.RasterizationScale ?? 1.0;
        var logicalRight = AppWindow.TitleBar.RightInset / Math.Max(1.0, scale);
        StatusTitleBar.Padding = new Thickness(16, 0, Math.Max(140, logicalRight + 12), 0);
        Library.SetTitleBarRightInset(logicalRight);
        Toolbar.SetTitleBarRightInset(logicalRight);
    }

    private void UpdateActiveTitleBar()
    {
        if (!ExtendsContentIntoTitleBar)
        {
            return;
        }
        var target = StatusPanel.Visibility == Visibility.Visible
            ? StatusDragRegion
            : _screen == "reader"
                ? Toolbar.Visibility == Visibility.Visible ? Toolbar.TitleBarDragElement : ReaderDragRegion
                : Library.TitleBarDragElement;
        if (!ReferenceEquals(_activeDragElement, target))
        {
            _activeDragElement = target;
            SetTitleBar(target);
        }
    }

    internal void Configure(ReaderPreferences preferences)
    {
        _preferences = preferences;
        ApplyAppearance();
        RefreshUpdate();
    }

    internal void RefreshPreferences(bool sendToPage)
    {
        ApplyAppearance();
        if (sendToPage) _host?.SendPreferences();
    }

    internal void RefreshUpdate()
    {
        Library.ShowUpdate(_session.Update);
        _host?.SendUpdate();
    }

    internal bool SetTrayVisible(bool visible) => _tray.SetVisible(visible);

    internal void OpenSettings(string section) =>
        SendReadingAction(new { type = "openLibrarySettings", section }, focusReader: true);

    public void BringToFront()
    {
        if (_closing) return;
        if (!AppWindow.IsVisible) AppWindow.Show();
        if (AppWindow.Presenter is OverlappedPresenter { State: OverlappedPresenterState.Minimized } presenter)
        {
            presenter.Restore();
        }
        Activate();
    }

    internal async Task ConnectAsync(ServiceProcess child, CancellationToken stopping)
    {
        if (_closing) return;
        var generation = ++_connectionGeneration;
        ShowStatus(_host is null ? _strings.Starting : _strings.Reconnecting);
        try
        {
            if (_host is null)
            {
                var host = new ReaderHost(Reader, AppWindow, _session);
                await host.InitializeAsync(_session.DataFolder);
                if (_closing || stopping.IsCancellationRequested || generation != _connectionGeneration) return;
                _host = host;
                Library.GetCoverAsync = host.GetCoverAsync;
                Library.RasterizeCoverAsync = host.RasterizeCoverAsync;
                host.PreferencesChanged += () => _session.PreferencesChanged(this);
                host.ChromeChanged += ApplyChrome;
                host.ContentsRequested += ToggleContents;
                host.FullScreenRequested += exitOnly => SetFullScreen(!exitOnly && !FullScreen);
                host.CredentialsRequested += OpenCredentialsDialog;
                host.PhoneSettingsRequested = message => _checkingClose ? Task.FromResult<object?>(null)
                    : _session.PhoneSettingsAsync(message);
                host.WindowCommandRequested += WindowCommand;
            }
            Library.ClearCoverCache();
            await _host.ConnectAsync(child, stopping);
            if (_closing || stopping.IsCancellationRequested || generation != _connectionGeneration) return;
            ApplyAppearance();
            _host.SendPreferences();
            ShowReader();
        }
        catch (Exception error)
        {
            if (_closing || stopping.IsCancellationRequested || generation != _connectionGeneration) return;
            Trace.WriteLine(error, "Margent reader");
            ShowStatus(error.HResult == unchecked((int)0x80070002) ? _strings.WebView2Missing : _strings.OpenFailed,
                failed: true);
        }
    }

    internal async Task DisconnectAsync(bool restarting)
    {
        _connectionGeneration++;
        if (restarting && !_closing) ShowStatus(_strings.Reconnecting);
        if (_host is not null) await _host.DisconnectAsync(restarting);
    }

    private void ApplyLocalization(WindowsStrings strings)
    {
        _strings = strings;
        Library.ApplyLocalization(strings);
        Toolbar.ApplyLocalization(strings);
        UpdateOutlineLabels();
        ToolTipService.SetToolTip(CloseContentsButton, strings.Close);
        AutomationProperties.SetName(CloseContentsButton, strings.Close);
        ToolTipService.SetToolTip(PreviousPage, strings.PreviousPage);
        AutomationProperties.SetName(PreviousPage, strings.PreviousPage);
        ToolTipService.SetToolTip(NextPage, strings.NextPage);
        AutomationProperties.SetName(NextPage, strings.NextPage);
        RetryButton.Content = strings.Retry;
        StatusSubtext.Text = strings.StartingSubtitle;
    }

    private void ApplyAppearance()
    {
        if (_closing || _preferences is null)
        {
            return;
        }

        var colors = _preferences.ResolvedColors;
        var highContrast = _preferences.HighContrast;
        if (_preferences.Strings != _strings) ApplyLocalization(_preferences.Strings);

        UpdateResourceBrush("MargentAccentBrush", colors.Accent);
        UpdateResourceBrush("MargentAccentForegroundBrush", colors.AccentForeground);
        UpdateResourceBrush("MargentAccentTintBrush", colors.AccentTint);
        UpdateResourceBrush("MargentAccentLineBrush", colors.AccentLine);
        var accentShade = colors.AccentForeground.R > 128 ? Colors.Black : Colors.White;
        UpdateResourceBrush("MargentAccentHoverBrush", WindowsPalette.Mix(colors.Accent, accentShade, 0.92));
        UpdateResourceBrush("MargentAccentPressedBrush", WindowsPalette.Mix(colors.Accent, accentShade, 0.82));
        UpdateResourceBrush("MargentPressedBrush", WindowsPalette.Mix(colors.Chrome, colors.Ink, 0.90));
        UpdateResourceBrush("MargentPaperBrush", colors.Paper);
        UpdateResourceBrush("MargentSurfaceBrush", colors.Surface);
        UpdateResourceBrush("MargentChromeBrush", colors.Chrome);
        UpdateResourceBrush("MargentFlyoutBrush", colors.Flyout);
        UpdateResourceBrush("MargentInkBrush", colors.Ink);
        UpdateResourceBrush("MargentSecondaryInkBrush", colors.SecondaryInk);
        UpdateResourceBrush("MargentStrokeBrush", colors.Stroke);
        UpdateResourceBrush("MargentDividerBrush", colors.Divider);
        UpdateResourceBrush("MargentScrimBrush", colors.Scrim);

        Root.Background = highContrast
            ? null
            : (Brush)Application.Current.Resources["MargentPaperBrush"];
        Library.HighContrast = highContrast;
        Library.AnimationsEnabled = _preferences.AnimationsEnabled;
        SetFrameTransitions(_preferences.AnimationsEnabled);
        LibraryScrim.OpacityTransition = _preferences.AnimationsEnabled ? _frameOpacityTransition : null;

        // Eliminate any white WebView2 flash during startup, resize, or theme switches.
        Reader.DefaultBackgroundColor = highContrast ? Colors.Transparent : colors.Paper;

        Root.RequestedTheme = _preferences.NativeTheme;
        if (AppWindowTitleBar.IsCustomizationSupported())
        {
            var titleBar = AppWindow.TitleBar;
            titleBar.PreferredTheme = Root.RequestedTheme switch
            {
                ElementTheme.Light => TitleBarTheme.Light,
                ElementTheme.Dark => TitleBarTheme.Dark,
                _ => TitleBarTheme.UseDefaultAppMode,
            };
            titleBar.ButtonForegroundColor = colors.Ink;
            titleBar.ButtonInactiveForegroundColor = colors.SecondaryInk;
            titleBar.ButtonHoverForegroundColor = colors.Ink;
            titleBar.ButtonPressedForegroundColor = colors.Ink;
            titleBar.ButtonHoverBackgroundColor = colors.IsDark
                ? Color.FromArgb(24, 255, 255, 255)
                : Color.FromArgb(18, 0, 0, 0);
            titleBar.ButtonPressedBackgroundColor = colors.IsDark
                ? Color.FromArgb(40, 255, 255, 255)
                : Color.FromArgb(30, 0, 0, 0);
        }

        Toolbar.ApplyPreferences(_preferences.Snapshot());
    }

    private static void UpdateResourceBrush(string key, Color color)
    {
        if (Application.Current.Resources.TryGetValue(key, out var resource) && resource is SolidColorBrush brush)
        {
            brush.Color = color;
        }
    }

    private void ChangePreference(string key, string value) => _host?.ChangePreference(key, value);

    private void OpenCredentialsDialog(string? provider)
    {
        if (_closing || _host is null || Root.XamlRoot is null)
        {
            return;
        }
        _credentialsDialog ??= new CredentialsDialog(
            Root.XamlRoot,
            () => Root.ActualTheme,
            () => _preferences?.HighContrast == true,
            () => _strings,
            _session.Credentials,
            () => _host.OfferedProviders,
            () => _host.Login,
            () => _host.PushCredentialsAsync(_session.Credentials.BuildServiceHandover()));
        _ = _credentialsDialog.ShowAsync(provider);
    }

    private void WindowCommand(string command)
    {
        if (_closing || _checkingClose || !_connected) return;
        switch (command)
        {
            case "newWindow": _session.OpenWindow(); break;
            case "closeWindow": _ = _session.CloseAsync(this); break;
            case "quit": _ = _session.QuitAsync(); break;
            case "models": OpenSettings("models"); break;
            case "about": _ = ShowAboutAsync(); break;
            case "fullScreen": SetFullScreen(!FullScreen); break;
        }
    }

    private async Task ShowAboutAsync()
    {
        var dialog = new ContentDialog
        {
            XamlRoot = Root.XamlRoot,
            Title = _strings.About,
            Content = $"Margent {UpdateCheck.ApplicationVersion} · Windows x64",
            CloseButtonText = _strings.Close,
        };
        WindowsPalette.StyleDialog(dialog, Root.ActualTheme, _preferences?.HighContrast == true);
        await dialog.ShowAsync();
    }

    private void ResetTypography()
    {
        if (_host is null)
        {
            return;
        }
        var defaults = JsonSerializer.SerializeToElement(new Dictionary<string, object>
        {
            ["fontFamily"] = "serif",
            ["textSize"] = 18,
            ["lineHeight"] = "standard",
            ["paragraphSpacing"] = "standard",
            ["letterSpacing"] = "normal",
            ["contentWidth"] = "standard",
            ["textAlign"] = "start",
        });
        _host.ChangePreferences(defaults);
    }

    private void SendReadingAction(object action, bool focusReader)
    {
        if (focusReader)
        {
            Reader.Focus(FocusState.Programmatic);
        }
        _host?.SendAction(action);
    }

    private void ApplyChrome(JsonElement message)
    {
        if (!message.TryGetProperty("screen", out var name) || name.ValueKind != JsonValueKind.String)
        {
            return;
        }
        switch (name.GetString())
        {
            case "library" when message.Deserialize<LibraryChrome>(ChromeJson) is { } library:
                _readerRevealTimer.Stop();
                if (_screen == "reader") SetFullScreen(false);
                _readerReady = false;
                _readerRevealFallbackElapsed = false;
                var enteringLibrary = _screen != "library";
                Library.Apply(library, restoreSearch: enteringLibrary);
                var openingDialog = library.ShowWebDialog && !_showLibraryDialog;
                var closingDialog = !library.ShowWebDialog && _showLibraryDialog;
                if (openingDialog)
                {
                    _dialogOpener = FocusManager.GetFocusedElement(Root.XamlRoot) as Control;
                }
                _paneWidth = library.SettingsOpen ? 680 : 464;
                _screen = "library";
                _showLibraryDialog = library.ShowWebDialog;
                Title = _strings.AppName;
                ReadingArea.IsPaneOpen = false;
                SetPaginationVisible(false);
                RefreshChrome(openingDialog, closingDialog, enteringReader: false, enteringLibrary);
                if (openingDialog && _connected)
                {
                    Reader.Focus(FocusState.Programmatic);
                }
                if (_connected && !_showLibraryDialog && (enteringLibrary || closingDialog))
                {
                    if (_dialogOpener?.Focus(FocusState.Programmatic) != true) Library.FocusHeader();
                    _dialogOpener = null;
                }
                break;

            case "reader" when message.Deserialize<ReadingChrome>(ChromeJson) is { } reading:
                var enteringReader = _screen != "reader";
                _screen = "reader";
                _showLibraryDialog = false;
                _sideSheetClosing = false;
                _sideSheetCleanupTimer.Stop();
                if (enteringReader)
                {
                    _readerRevealFallbackElapsed = false;
                    if (!reading.Ready)
                    {
                        _readerRevealTimer.Stop();
                        _readerRevealTimer.Start();
                    }
                }
                if (reading.Ready)
                {
                    _readerRevealTimer.Stop();
                }
                _readerReady = reading.Ready;
                _toolsVisible = reading.ToolsVisible;
                _readerOverlayOpen = reading.OverlayOpen;
                _canGoBack = reading.CanGoBack;
                _readOnly = reading.ReadOnly;
                _viewMode = reading.View;
                Title = string.IsNullOrWhiteSpace(reading.Title)
                    ? _strings.AppName
                    : $"{reading.Title} — {_strings.AppName}";
                UpdateOutline(reading);
                PageContents.IsHitTestVisible = PageContents.IsTabStop = _outline.Count > 0;
                Toolbar.Apply(reading, _outline);
                var page = reading.Ready ? reading.Page : null;
                PageLabel.Text = page?.Label ?? "";
                AutomationProperties.SetName(PageContents, $"{PageLabel.Text} · {ContentsPaneTitle.Text}");
                PreviousPage.IsEnabled = page?.CanTurnBack == true;
                NextPage.IsEnabled = page?.CanTurnForward == true;
                SetPaginationVisible(_toolsVisible && reading.Ready && reading.View == "pages" && !reading.OverlayOpen);
                RefreshChrome(openingSideSheet: false, closingSideSheet: false, enteringReader, enteringLibrary: false);
                break;
        }
    }

    private void SetFullScreen(bool enabled)
    {
        if (_screen is not ("reader" or "library") || enabled == FullScreen) return;
        if (enabled)
        {
            _windowedPresenter = AppWindow.Presenter;
            AppWindow.SetPresenter(AppWindowPresenterKind.FullScreen);
            if (_screen == "reader" && _toolsVisible) _host?.SendAction(new { type = "toggleReaderTools" });
        }
        else if (_windowedPresenter is { } presenter)
        {
            AppWindow.SetPresenter(presenter);
            _windowedPresenter = null;
        }
        Library.ShowFullScreenState(FullScreen);
        Toolbar.ShowFullScreenState(FullScreen);
        RefreshChrome();
        if (_screen == "reader") Reader.Focus(FocusState.Programmatic);
    }

    private void SetPaginationVisible(bool visible)
    {
        _showPagination = visible;
        Pagination.Visibility = visible && !ReadingArea.IsPaneOpen ? Visibility.Visible : Visibility.Collapsed;
    }

    private void UpdateOutline(ReadingChrome reading)
    {
        var json = reading.Chapters.GetRawText();
        if (json == _outlineJson && reading.ChapterId == _outline.Active) return;
        var chapters = reading.Chapters.Deserialize<ReadingChapter[]>(ChromeJson) ?? [];
        _outline = new(chapters, reading.ChapterId, reading.IsFileSet);
        if (json != _outlineJson) OutlineSearch.Text = "";
        _outlineJson = json;
        ApplyOutlineFilter();
        if (_outline.Count == 0) ReadingArea.IsPaneOpen = false;
    }

    private void UpdateOutlineLabels()
    {
        var files = _outline.FileMode;
        ContentsPaneTitle.Text = files ? _strings.Files : _strings.Contents;
        AutomationProperties.SetName(Outline, ContentsPaneTitle.Text);
        ToolTipService.SetToolTip(PageContents, ContentsPaneTitle.Text);
        OutlineSearch.PlaceholderText = files ? _strings.FilterFiles : _strings.FilterContents;
        AutomationProperties.SetName(OutlineSearch, OutlineSearch.PlaceholderText);
        NoSections.Text = files ? _strings.NoFiles : _strings.NoSections;
        var toggle = _outline.AllExpanded ? _strings.CollapseFolders : _strings.ExpandFolders;
        ToggleFoldersIcon.Glyph = _outline.AllExpanded ? "\uE70E" : "\uE70D";
        ToolTipService.SetToolTip(ToggleFoldersButton, toggle);
        AutomationProperties.SetName(ToggleFoldersButton, toggle);
    }

    private void ToggleFolders(object sender, RoutedEventArgs args)
    {
        _outline.ToggleAll();
        ApplyOutlineFilter();
    }

    private void FilterOutline(object sender, TextChangedEventArgs args) => ApplyOutlineFilter();

    private void ApplyOutlineFilter(string? focusFolder = null)
    {
        UpdateOutlineLabels();
        var query = OutlineSearch.Text.Trim();
        var (rows, matches, firstMatch) = _outline.Filter(query);
        _firstMatch = firstMatch;
        ToggleFoldersButton.Visibility = _outline.HasFolders && query.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        ChapterCountText.Text = query.Length == 0 ? _outline.Count.ToString() : $"{matches} / {_outline.Count}";
        ChapterCountText.Visibility = _outline.FileMode || _outline.Count > 1 ? Visibility.Visible : Visibility.Collapsed;
        NoSections.Visibility = rows.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        Outline.ItemsSource = rows;
        var current = rows.FirstOrDefault(row => row.Current && row.Folder is null)
            ?? rows.LastOrDefault(row => row.Current);
        var target = focusFolder is null ? current : rows.FirstOrDefault(row => row.Folder == focusFolder);
        Outline.SelectedItem = target;
        if (!ReadingArea.IsPaneOpen || rows.Count == 0) return;
        Outline.ScrollIntoView(query.Length == 0 ? target ?? rows[0] : rows[0]);
        if (focusFolder is not null && target is not null)
        {
            DispatcherQueue.TryEnqueue(() =>
            {
                if (ReadingArea.IsPaneOpen && Outline.ContainerFromItem(target) is ListViewItem item)
                    item.Focus(FocusState.Keyboard);
            });
        }
    }

    private void OutlineKeyDown(object sender, KeyRoutedEventArgs args)
    {
        if (args.Key is not (VirtualKey.Left or VirtualKey.Right) || OutlineSearch.Text.Trim().Length != 0
            || Outline.SelectedItem is not OutlineEntry row) return;
        if (row.Folder is not null && row.Expanded == (args.Key == VirtualKey.Left))
        {
            NavigateToEntry(row);
            args.Handled = true;
        }
        else if (args.Key == VirtualKey.Left && row.Depth > 0)
        {
            var parent = Outline.Items.Take(Outline.SelectedIndex).OfType<OutlineEntry>()
                .LastOrDefault(entry => entry.Depth < row.Depth && entry.BlockId is null);
            if (parent is null) return;
            Outline.SelectedItem = parent;
            Outline.ScrollIntoView(parent);
            (Outline.ContainerFromItem(parent) as ListViewItem)?.Focus(FocusState.Keyboard);
            args.Handled = true;
        }
    }

    private void OutlineSearchKeyDown(object sender, KeyRoutedEventArgs args)
    {
        if (args.Key == VirtualKey.Escape && OutlineSearch.Text.Length > 0)
        {
            OutlineSearch.Text = "";
            args.Handled = true;
        }
        else if (args.Key == VirtualKey.Enter && OutlineSearch.Text.Trim().Length > 0 && _firstMatch is { } entry)
        {
            NavigateToEntry(entry);
            args.Handled = true;
        }
    }

    private void SetFrameTransitions(bool enabled)
    {
        ReaderFrame.OpacityTransition = enabled ? _frameOpacityTransition : null;
        ReaderFrame.TranslationTransition = enabled ? _frameTranslationTransition : null;
    }

    private void SnapReaderFrameFullBleedHidden()
    {
        ReaderFrame.OpacityTransition = null;
        ReaderFrame.TranslationTransition = null;
        ReaderFrame.HorizontalAlignment = HorizontalAlignment.Stretch;
        ReaderFrame.BorderThickness = new Thickness(0);
        ReaderFrame.CornerRadius = new CornerRadius(0);
        ReaderFrame.Width = double.NaN;
        ReaderFrame.Opacity = 0;
        ReaderFrame.Translation = Vector3.Zero;
        SetFrameTransitions(_preferences?.AnimationsEnabled ?? true);
    }

    private void RefreshChrome(
        bool openingSideSheet = false,
        bool closingSideSheet = false,
        bool enteringReader = false,
        bool enteringLibrary = false)
    {
        var animate = _preferences?.AnimationsEnabled ?? true;
        var immersive = FullScreen && _screen == "reader";
        Grid.SetRow(ReadingArea, immersive ? 0 : 1);
        Grid.SetRowSpan(ReadingArea, immersive ? 2 : 1);
        var waitingForReaderLoad = _screen == "reader" && !_readerReady && !_readerRevealFallbackElapsed;

        Library.Visibility = (_screen == "library" || waitingForReaderLoad)
            ? Visibility.Visible
            : Visibility.Collapsed;
        Library.IsEnabled = _connected && _screen == "library" && !_showLibraryDialog;

        LibraryScrim.IsHitTestVisible = _showLibraryDialog;
        LibraryScrim.Opacity = _showLibraryDialog ? 1.0 : 0.0;

        if (_screen == "reader")
        {
            _sideSheetOpenGeneration++;
            _sideSheetClosing = false;
            _sideSheetCleanupTimer.Stop();

            ReaderFrame.OpacityTransition = null;
            ReaderFrame.TranslationTransition = null;
            ReaderFrame.HorizontalAlignment = HorizontalAlignment.Stretch;
            ReaderFrame.BorderThickness = new Thickness(0);
            ReaderFrame.CornerRadius = new CornerRadius(0);
            ReaderFrame.Width = double.NaN;
            ReaderFrame.Translation = Vector3.Zero;
            ReaderFrame.Opacity = (_connected && !waitingForReaderLoad) ? 1.0 : 0.0;
            SetFrameTransitions(animate);

            Toolbar.Visibility = !waitingForReaderLoad && _toolsVisible ? Visibility.Visible : Visibility.Collapsed;
            ReaderDragRegion.Visibility = !waitingForReaderLoad && !_toolsVisible && !FullScreen
                ? Visibility.Visible : Visibility.Collapsed;
            var interactive = _connected && !waitingForReaderLoad;
            var focusOnReveal = interactive && (enteringReader || !Reader.IsTabStop);
            Reader.IsHitTestVisible = interactive;
            Reader.IsTabStop = interactive;
            if (focusOnReveal && !ReadingArea.IsPaneOpen)
            {
                Reader.Focus(FocusState.Programmatic);
            }
            UpdateActiveTitleBar();
            return;
        }

        Toolbar.Visibility = Visibility.Collapsed;
        ReaderDragRegion.Visibility = Visibility.Collapsed;

        if (_showLibraryDialog)
        {
            var reversingClose = _sideSheetClosing;
            _sideSheetClosing = false;
            _sideSheetCleanupTimer.Stop();

            ReaderFrame.HorizontalAlignment = HorizontalAlignment.Right;
            ReaderFrame.BorderThickness = new Thickness(1, 1, 0, 0);
            ReaderFrame.CornerRadius = new CornerRadius(10, 0, 0, 0);
            UpdatePaneWidth();

            if (openingSideSheet && !reversingClose && animate && _connected)
            {
                var generation = ++_sideSheetOpenGeneration;
                ReaderFrame.OpacityTransition = null;
                ReaderFrame.TranslationTransition = null;
                ReaderFrame.Opacity = 0.0;
                ReaderFrame.Translation = new Vector3(18f, 0f, 24f);
                SetFrameTransitions(animate);

                DispatcherQueue.TryEnqueue(() =>
                {
                    if (generation != _sideSheetOpenGeneration || !_showLibraryDialog || _screen != "library")
                    {
                        return;
                    }
                    ReaderFrame.Opacity = 1.0;
                    ReaderFrame.Translation = new Vector3(0f, 0f, 24f);
                });
            }
            else if (_connected)
            {
                ReaderFrame.Opacity = 1.0;
                ReaderFrame.Translation = new Vector3(0f, 0f, 24f);
            }

            Reader.IsHitTestVisible = _connected;
            Reader.IsTabStop = _connected;
        }
        else if (closingSideSheet && animate)
        {
            _sideSheetOpenGeneration++;
            _sideSheetClosing = true;
            // Keep side-sheet width & right alignment while gliding/fading out so WebView2 never flashes full-window!
            ReaderFrame.Opacity = 0.0;
            ReaderFrame.Translation = new Vector3(16f, 0f, 24f);
            Reader.IsHitTestVisible = false;
            Reader.IsTabStop = false;
            _sideSheetCleanupTimer.Stop();
            _sideSheetCleanupTimer.Start();
        }
        else if (!_sideSheetClosing || enteringLibrary || !animate)
        {
            _sideSheetOpenGeneration++;
            _sideSheetClosing = false;
            _sideSheetCleanupTimer.Stop();
            SnapReaderFrameFullBleedHidden();
            Reader.IsHitTestVisible = false;
            Reader.IsTabStop = false;
        }

        UpdateActiveTitleBar();
    }

    private void WindowSizeChanged(object sender, SizeChangedEventArgs args)
    {
        UpdatePaneWidth();
        UpdateTitleBarInsets();
    }

    private void UpdatePaneWidth()
    {
        if (ReaderFrame is not null)
        {
            var keepPaneSized = _showLibraryDialog || _sideSheetClosing;
            ReaderFrame.Width = keepPaneSized
                ? Math.Min(Math.Max(320, Root.ActualWidth - 24), _paneWidth)
                : double.NaN;
        }
    }

    private void DismissLibraryPane(object sender, TappedRoutedEventArgs args) =>
        _host?.SendAction(new { type = "dismissLibraryPane" });

    private void CloseContentsPane(object sender, RoutedEventArgs args)
    {
        ReadingArea.IsPaneOpen = false;
        Reader.Focus(FocusState.Programmatic);
    }

    private void OpenPageContents(object sender, RoutedEventArgs args) => ToggleContents();

    private void ToggleContents()
    {
        if (!_connected || _screen != "reader" || _outline.Count == 0)
        {
            return;
        }
        ReadingArea.IsPaneOpen = !ReadingArea.IsPaneOpen;
        if (ReadingArea.IsPaneOpen)
        {
            _outline.ResetExpansion();
            OutlineSearch.Text = "";
            ApplyOutlineFilter();
            Outline.Focus(FocusState.Programmatic);
        }
        else
        {
            Reader.Focus(FocusState.Programmatic);
        }
    }

    private void OpenOutlineEntry(object sender, ItemClickEventArgs args)
    {
        if (args.ClickedItem is OutlineEntry entry)
        {
            NavigateToEntry(entry);
        }
    }

    private void NavigateToEntry(OutlineEntry entry)
    {
        if (entry.Folder is { } path)
        {
            if (OutlineSearch.Text.Trim().Length != 0) return;
            _outline.Toggle(path);
            ApplyOutlineFilter(path);
            return;
        }
        ReadingArea.IsPaneOpen = false;
        SendReadingAction(new { type = "openChapter", chapterId = entry.ChapterId, blockId = entry.BlockId }, true);
    }

    private void TurnPage(object sender, RoutedEventArgs args)
    {
        if (sender is Button { Tag: string step } && int.TryParse(step, out var direction))
        {
            _host?.SendAction(new { type = "turnPage", direction });
            // Keep keyboard focus on the reading surface so Arrow/Space paging continues seamlessly.
            Reader.Focus(FocusState.Programmatic);
        }
    }

    private void RootKeyDown(object sender, KeyRoutedEventArgs args)
    {
        if (!_connected || args.Handled)
        {
            return;
        }

        // WebView2 handles its own DOM shortcuts when focused; only bridge shortcuts when native XAML holds focus.
        var focused = FocusManager.GetFocusedElement(Root.XamlRoot);
        if (Reader.IsTabStop && ReferenceEquals(focused, Reader))
        {
            return;
        }

        var ctrl = InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Control)
            .HasFlag(Windows.UI.Core.CoreVirtualKeyStates.Down);
        var shift = InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Shift)
            .HasFlag(Windows.UI.Core.CoreVirtualKeyStates.Down);
        var alt = InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Menu)
            .HasFlag(Windows.UI.Core.CoreVirtualKeyStates.Down);

        if (ctrl && !alt && !shift && args.Key is VirtualKey.N or VirtualKey.W or VirtualKey.Q)
        {
            if (!args.KeyStatus.WasKeyDown)
                WindowCommand(args.Key switch { VirtualKey.N => "newWindow", VirtualKey.W => "closeWindow", _ => "quit" });
            args.Handled = true;
            return;
        }

        if (args.Key == VirtualKey.Escape)
        {
            if (ReadingArea.IsPaneOpen)
            {
                ReadingArea.IsPaneOpen = false;
                Reader.Focus(FocusState.Programmatic);
                args.Handled = true;
                return;
            }
            if (_showLibraryDialog)
            {
                _host?.SendAction(new { type = "dismissLibraryPane" });
                args.Handled = true;
                return;
            }
        }

        if (ctrl && !alt && !shift && args.Key == (VirtualKey)188)
        {
            SendReadingAction(new { type = "openLibrarySettings" }, focusReader: true);
            args.Handled = true;
            return;
        }

        if (ctrl && !alt && !shift && args.Key == VirtualKey.F)
        {
            if (ReadingArea.IsPaneOpen && OutlineSearch.Visibility == Visibility.Visible)
            {
                OutlineSearch.Focus(FocusState.Keyboard);
                OutlineSearch.SelectAll();
            }
            else
            {
                SendReadingAction(new { type = "openFind", query = _screen == "library" ? Library.SearchQuery : null }, focusReader: true);
            }
            args.Handled = true;
            return;
        }

        if (_screen == "library" && !_showLibraryDialog && ctrl && !shift
            && ((!alt && args.Key == VirtualKey.E) || (alt && args.Key == VirtualKey.F)))
        {
            Library.FocusSearch();
            args.Handled = true;
            return;
        }

        if (_screen == "library" && !_showLibraryDialog && ctrl && !alt && !shift && args.Key == VirtualKey.I)
        {
            if (!args.KeyStatus.WasKeyDown) _host?.SendAction(new { type = "import", kind = "file" });
            args.Handled = true;
            return;
        }

        if (!ctrl && !alt && !shift && (args.Key == VirtualKey.F11
            || (args.Key == VirtualKey.Escape && FullScreen && (_screen == "library" || !_readerOverlayOpen))))
        {
            if (!args.KeyStatus.WasKeyDown) SetFullScreen(!FullScreen);
            args.Handled = true;
            return;
        }

        if (_screen != "reader")
        {
            return;
        }

        if (ctrl && !alt && !_readOnly && focused is not (TextBox or PasswordBox or RichEditBox)
            && (args.Key == VirtualKey.Z || (!shift && args.Key == VirtualKey.Y)))
        {
            _host?.ChangeHistory(shift || args.Key == VirtualKey.Y);
            args.Handled = true;
        }
        else if (ctrl && !alt && shift && args.Key == VirtualKey.O)
        {
            if (!args.KeyStatus.WasKeyDown) ToggleContents();
            args.Handled = true;
        }
        else if (ctrl && !alt && !shift && args.Key == (VirtualKey)191)
        {
            if (!args.KeyStatus.WasKeyDown) SendReadingAction(new { type = "openFolio", tab = "patches" }, true);
            args.Handled = true;
        }
        else if (!ctrl && !alt && !shift && args.Key == VirtualKey.F6)
        {
            if (!args.KeyStatus.WasKeyDown) SendReadingAction(new { type = "toggleReaderTools" }, focusReader: true);
            args.Handled = true;
        }
        else if (ctrl && !alt && !shift && args.Key == VirtualKey.K)
        {
            if (!args.KeyStatus.WasKeyDown) SendReadingAction(new { type = "openCommandPalette" }, focusReader: true);
            args.Handled = true;
        }
        else if (ctrl && !alt && !shift && args.Key == VirtualKey.J && !_readOnly)
        {
            if (!args.KeyStatus.WasKeyDown) SendReadingAction(new { type = "toggleChat" }, focusReader: true);
            args.Handled = true;
        }
        else if (ctrl && !alt && (args.Key == (VirtualKey)187 || args.Key == VirtualKey.Add))
        {
            SendReadingAction(new { type = "stepTextSize", direction = 1 }, focusReader: false);
            args.Handled = true;
        }
        else if (ctrl && !alt && !shift && (args.Key == (VirtualKey)189 || args.Key == VirtualKey.Subtract))
        {
            SendReadingAction(new { type = "stepTextSize", direction = -1 }, focusReader: false);
            args.Handled = true;
        }
        else if (alt && !ctrl && !shift && args.Key == VirtualKey.Left)
        {
            SendReadingAction(new { type = _canGoBack ? "goBack" : "navigateLibrary" }, focusReader: _canGoBack);
            args.Handled = true;
        }
        else if (!ctrl && !alt && !shift && !ReadingArea.IsPaneOpen && _viewMode == "pages" && focused is not TextBox)
        {
            if (args.Key is VirtualKey.Right or VirtualKey.PageDown)
            {
                SendReadingAction(new { type = "turnPage", direction = 1 }, focusReader: true);
                args.Handled = true;
            }
            else if (args.Key is VirtualKey.Left or VirtualKey.PageUp)
            {
                SendReadingAction(new { type = "turnPage", direction = -1 }, focusReader: true);
                args.Handled = true;
            }
        }
    }

    private void ShowReader()
    {
        _connected = true;
        StatusPanel.Visibility = Visibility.Collapsed;
        Busy.IsActive = false;
        RefreshChrome();
    }

    internal void ShowStatus(string message, bool failed = false)
    {
        _connected = false;
        _screen = null;
        _showLibraryDialog = false;
        ReadingArea.IsPaneOpen = false;
        SetPaginationVisible(false);
        StatusText.Text = message;
        StatusSubtext.Visibility = failed ? Visibility.Collapsed : Visibility.Visible;
        StatusPanel.Visibility = Visibility.Visible;
        Busy.IsActive = !failed;
        Busy.Visibility = failed ? Visibility.Collapsed : Visibility.Visible;
        RetryButton.Visibility = failed ? Visibility.Visible : Visibility.Collapsed;
        RefreshChrome();
        Reader.IsHitTestVisible = false;
        Reader.IsTabStop = false;
    }

    private void Retry(object sender, RoutedEventArgs args) => _session.Retry(this);

    private async void HandleClosing(AppWindow sender, AppWindowClosingEventArgs args)
    {
        args.Cancel = true;
        if (_closing || _checkingClose) return;
        _checkingClose = true;
        try { await _session.CloseAsync(this); }
        finally { _checkingClose = false; }
    }

    internal void HideForHosting()
    {
        SaveCurrentWindowBounds();
        _host?.SendAction(new { type = "stopVoice" });
        AppWindow.Hide();
    }

    internal async Task PrepareToCloseAsync()
    {
        if (_closing) return;
        _closing = true;
        _connectionGeneration++;
        _tray.Dispose();
        _readerRevealTimer.Stop();
        _sideSheetCleanupTimer.Stop();
        try
        {
            if (_host is not null) await _host.SavePositionAsync();
        }
        catch (Exception error)
        {
            Trace.WriteLine(error, "Margent");
        }
    }

    internal void FinishClose()
    {
        Reader.Close();
        AppWindow.Closing -= HandleClosing;
        Close();
    }

    internal void SaveCurrentWindowBounds()
    {
        if (_preferences is null)
        {
            return;
        }
        var maximized = AppWindow.Presenter is OverlappedPresenter { State: OverlappedPresenterState.Maximized };
        var bounds = maximized && _lastNormalBounds.Width >= 640
            ? _lastNormalBounds
            : new RectInt32(AppWindow.Position.X, AppWindow.Position.Y, AppWindow.Size.Width, AppWindow.Size.Height);
        _preferences.SaveWindowBounds(bounds, maximized);
    }
}
