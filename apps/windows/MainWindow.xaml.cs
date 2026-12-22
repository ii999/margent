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
    private const int Attempts = 3;
    private static readonly JsonSerializerOptions ChromeJson = new(JsonSerializerDefaults.Web);
    private readonly string _dataFolder;
    private readonly CancellationTokenSource _shutdown = new();
    private Task _run = Task.CompletedTask;
    private ReaderHost? _host;
    private ReaderPreferences? _preferences;
    private ModelCredentialsStore? _credentialsStore;
    private CredentialsDialog? _credentialsDialog;
    private readonly SemaphoreSlim _phoneRequests = new(1, 1);
    private readonly PhoneSettingsBridge _phoneSettings = new();
    private MobileAccessClient? _mobileClient;
    private bool _mobileHosting;
    private bool _checkingClose;
    private readonly HostingTrayIcon _tray;
    private WindowsStrings _strings = WindowsStrings.ForLanguage("system");
    private bool _closing;
    private string? _screen;
    private bool _showLibraryDialog;
    private double _paneWidth;
    private Control? _dialogOpener;
    private bool _connected;
    private string? _outlineJson;
    private string? _activeChapter;
    private OutlineEntry[] _outline = [];
    private int _chapterCount;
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

    public MainWindow(string dataFolder)
    {
        InitializeComponent();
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
        _dataFolder = dataFolder;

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
            DispatcherQueue, () => _strings, BringToFront, () => _ = QuitAsync());
        ConfigureCustomTitleBar();
        ApplyLocalization(_strings);

        Library.ActionRequested += action => _host?.SendAction(action);
        Library.PreferenceRequested += ChangePreference;
        Toolbar.ActionRequested += SendReadingAction;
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

            if (_preferences?.LoadWindowBounds() is { } saved)
            {
                var display = DisplayArea.GetFromRect(
                    new RectInt32(saved.X, saved.Y, saved.Width, saved.Height),
                    DisplayAreaFallback.Primary);
                var work = display.WorkArea;
                var width = Math.Clamp(saved.Width, (int)Math.Round(680 * scale), work.Width);
                var height = Math.Clamp(saved.Height, (int)Math.Round(500 * scale), work.Height);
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

    public async Task StartAsync()
    {
        _run = RunAsync(_shutdown.Token);
        await _run;
    }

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

    private async Task RunAsync(CancellationToken stopping)
    {
        if (_host is null)
        {
            ShowStatus(_strings.Starting);
            try
            {
                Directory.CreateDirectory(_dataFolder);
                var preferences = new ReaderPreferences(_dataFolder, AppWindow.Id);
                var credentialsStore = new ModelCredentialsStore(_dataFolder);
                _preferences = preferences;
                _credentialsStore = credentialsStore;
                ApplyAppearance();
                var host = new ReaderHost(Reader, AppWindow, preferences);
                await host.InitializeAsync(_dataFolder);
                if (stopping.IsCancellationRequested)
                {
                    return;
                }
                _host = host;
                Library.GetCoverAsync = host.GetCoverAsync;
                Library.RasterizeCoverAsync = host.RasterizeCoverAsync;
                host.PreferencesChanged += ApplyAppearance;
                host.ChromeChanged += ApplyChrome;
                host.ContentsRequested += ToggleContents;
                host.FullScreenRequested += exitOnly => SetFullScreen(!exitOnly && !FullScreen);
                host.CredentialsRequested += OpenCredentialsDialog;
                host.PhoneSettingsRequested = HandlePhoneSettingsAsync;
                preferences.SystemChanged += () => DispatcherQueue.TryEnqueue(() =>
                {
                    ApplyAppearance();
                    host.SendPreferences();
                });
                ApplyAppearance();
            }
            catch (Exception error) when (error.HResult == unchecked((int)0x80070002))
            {
                ShowStatus(_strings.WebView2Missing, failed: true);
                return;
            }
            catch (Exception error)
            {
                Trace.WriteLine(error, "Margent");
                ShowStatus(_strings.OpenFailed, failed: true);
                return;
            }
        }

        var reconnecting = false;
        string? failure = null;
        for (var attempt = 0; attempt < Attempts && !stopping.IsCancellationRequested; attempt++)
        {
            ShowStatus(reconnecting ? _strings.Reconnecting : _strings.Starting);
            try
            {
                if (attempt > 0)
                {
                    await Task.Delay(TimeSpan.FromMilliseconds(400 * attempt), stopping);
                }
                var initialHandover = _credentialsStore!.BuildServiceHandover();
                await using var child = await ServiceProcess.StartAsync(_dataFolder, initialHandover, stopping);
                var mobile = new MobileAccessClient(child);
                _mobileClient = mobile;
                mobile.HostingChanged += enabled => UpdateMobileHosting(mobile, enabled);
                try
                {
                    Trace.WriteLine($"Started service PID {child.Id} at {child.Origin}", "Margent");
                    var mobileReady = RefreshMobileHostingAsync(mobile, stopping);
                    Library.ClearCoverCache();
                    await _host!.ConnectAsync(child, stopping);
                    await mobileReady;
                    ShowReader();
                    var lifetime = Stopwatch.StartNew();
                    await child.WaitForExitAsync(stopping);
                    if (lifetime.Elapsed >= TimeSpan.FromSeconds(10))
                    {
                        attempt = -1;
                    }
                    reconnecting = true;
                    failure = _strings.ServiceStoppedRepeatedly;
                }
                finally
                {
                    _phoneSettings.ClearCode();
                    _mobileClient = null;
                    _host!.Disconnect();
                }
            }
            catch (OperationCanceledException) when (stopping.IsCancellationRequested)
            {
                return;
            }
            catch (Exception error)
            {
                Trace.WriteLine(error, "Margent");
                failure = error is InvalidOperationException ? error.Message : _strings.ServiceStartFailed;
            }
        }

        if (!stopping.IsCancellationRequested)
        {
            ShowStatus(failure ?? _strings.ServiceStartFailed, failed: true);
        }
    }

    private void ApplyLocalization(WindowsStrings strings)
    {
        _strings = strings;
        Library.ApplyLocalization(strings);
        Toolbar.ApplyLocalization(strings);
        OutlineSearch.PlaceholderText = strings.FilterContents;
        AutomationProperties.SetName(OutlineSearch, strings.FilterContents);
        NoSections.Text = strings.NoSections;
        ContentsPaneTitle.Text = strings.Contents;
        AutomationProperties.SetName(Outline, strings.Contents);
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
        if (_closing || _credentialsStore is null || _host is null || Root.XamlRoot is null)
        {
            return;
        }
        _credentialsDialog ??= new CredentialsDialog(
            Root.XamlRoot,
            () => Root.ActualTheme,
            () => _preferences?.HighContrast == true,
            () => _strings,
            _credentialsStore,
            () => _host.OfferedProviders,
            () => _host.PushCredentialsAsync(_credentialsStore.BuildServiceHandover()));
        _ = _credentialsDialog.ShowAsync(provider);
    }

    private async Task<object?> HandlePhoneSettingsAsync(JsonElement message)
    {
        if (_closing || _checkingClose || _mobileClient is not { } client) return null;
        await _phoneRequests.WaitAsync();
        try
        {
            if (_closing || _checkingClose || !ReferenceEquals(client, _mobileClient)) return null;
            return await _phoneSettings.HandleAsync(client, message);
        }
        finally
        {
            _phoneRequests.Release();
        }
    }

    private void UpdateMobileHosting(MobileAccessClient client, bool enabled)
    {
        if (_closing || !ReferenceEquals(client, _mobileClient)) return;
        _mobileHosting = enabled;
        if (!_tray.SetVisible(enabled))
        {
            Trace.WriteLine("Could not show the notification-area icon.", "Margent");
        }
        if (!enabled && !AppWindow.IsVisible) BringToFront();
    }

    private static async Task RefreshMobileHostingAsync(MobileAccessClient client, CancellationToken stopping)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(stopping);
        deadline.CancelAfter(TimeSpan.FromSeconds(2));
        try
        {
            await client.GetStatusAsync(deadline.Token);
        }
        catch (Exception error) when (error is HttpRequestException or OperationCanceledException or JsonException or IOException)
        {
            Trace.WriteLine(error.GetType().Name, "Margent mobile access status");
        }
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
                SetFullScreen(false);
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
                if (closingDialog)
                {
                    _dialogOpener?.Focus(FocusState.Programmatic);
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
                ContentsPaneTitle.Text = reading.IsFileSet ? _strings.Files : _strings.Contents;
                AutomationProperties.SetName(Outline, ContentsPaneTitle.Text);
                ToolTipService.SetToolTip(PageContents, ContentsPaneTitle.Text);
                UpdateOutline(reading);
                PageContents.IsHitTestVisible = PageContents.IsTabStop = _outline.Length > 0;
                Toolbar.Apply(reading, _outline.Length > 0);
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
        if (_screen != "reader" || enabled == FullScreen) return;
        if (enabled)
        {
            _windowedPresenter = AppWindow.Presenter;
            AppWindow.SetPresenter(AppWindowPresenterKind.FullScreen);
            if (_toolsVisible) _host?.SendAction(new { type = "toggleReaderTools" });
        }
        else if (_windowedPresenter is { } presenter)
        {
            AppWindow.SetPresenter(presenter);
            _windowedPresenter = null;
        }
        Grid.SetRow(ReadingArea, FullScreen ? 0 : 1);
        Grid.SetRowSpan(ReadingArea, FullScreen ? 2 : 1);
        Toolbar.ShowFullScreenState(FullScreen);
        RefreshChrome();
        Reader.Focus(FocusState.Programmatic);
    }

    private void SetPaginationVisible(bool visible)
    {
        _showPagination = visible;
        Pagination.Visibility = visible && !ReadingArea.IsPaneOpen ? Visibility.Visible : Visibility.Collapsed;
    }

    private void UpdateOutline(ReadingChrome reading)
    {
        var json = reading.Chapters.GetRawText();
        var changed = json != _outlineJson;
        if (changed)
        {
            var chapters = reading.Chapters.Deserialize<ReadingChapter[]>(ChromeJson) ?? [];
            _chapterCount = chapters.Length;
            var entries = new List<OutlineEntry>();
            foreach (var chapter in chapters)
            {
                var showChapter = chapters.Length > 1 || chapter.Headings.Length == 0;
                if (showChapter)
                {
                    entries.Add(new OutlineEntry(chapter.Id, null, chapter.Title, chapter.Path ?? "", 0, IsChapter: true));
                }
                var firstHeading = chapter.Headings.FirstOrDefault();
                var start = showChapter && firstHeading is not null &&
                    string.Equals(firstHeading.Text.Trim(), chapter.Title.Trim(), StringComparison.OrdinalIgnoreCase)
                    ? 1 : 0;
                foreach (var heading in chapter.Headings.Skip(start))
                {
                    var depth = Math.Clamp(heading.Level - (chapters.Length > 1 ? 0 : 1), 0, 3);
                    entries.Add(new OutlineEntry(chapter.Id, heading.BlockId, heading.Text, "", depth, IsChapter: !showChapter && depth == 0));
                }
            }
            _outline = entries.ToArray();
            OutlineSearch.Visibility = _outline.Length > 4 ? Visibility.Visible : Visibility.Collapsed;
            OutlineSearch.Text = "";
            ApplyOutlineFilter();
            _outlineJson = json;
            if (_outline.Length == 0)
            {
                ReadingArea.IsPaneOpen = false;
            }
        }
        if (changed || reading.ChapterId != _activeChapter)
        {
            _activeChapter = reading.ChapterId;
            Outline.SelectedItem = Outline.Items.OfType<OutlineEntry>().FirstOrDefault(entry => entry.ChapterId == _activeChapter);
        }
    }

    private void FilterOutline(object sender, TextChangedEventArgs args) => ApplyOutlineFilter();

    private void ApplyOutlineFilter()
    {
        var query = OutlineSearch.Text.Trim();
        var matches = query.Length == 0 ? _outline : _outline.Where(entry =>
            entry.Title.Contains(query, StringComparison.CurrentCultureIgnoreCase) ||
            entry.Detail.Contains(query, StringComparison.CurrentCultureIgnoreCase)).ToArray();
        ChapterCountText.Visibility = query.Length > 0 || _chapterCount > 1 ? Visibility.Visible : Visibility.Collapsed;
        ChapterCountText.Text = (query.Length > 0 ? matches.Length : _chapterCount).ToString();
        Outline.ItemsSource = matches;
        NoSections.Visibility = matches.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        Outline.SelectedItem = matches.FirstOrDefault(entry => entry.ChapterId == _activeChapter);
        if (matches.Length > 0 && ReadingArea.IsPaneOpen)
        {
            Outline.ScrollIntoView(query.Length == 0 ? Outline.SelectedItem ?? matches[0] : matches[0]);
        }
    }

    private void OutlineSearchKeyDown(object sender, KeyRoutedEventArgs args)
    {
        if (args.Key == VirtualKey.Escape && OutlineSearch.Text.Length > 0)
        {
            OutlineSearch.Text = "";
            args.Handled = true;
        }
        else if (args.Key == VirtualKey.Enter && Outline.Items.Count > 0 && Outline.Items[0] is OutlineEntry entry)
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
        if (!_connected || _screen != "reader" || _outline.Length == 0)
        {
            return;
        }
        ReadingArea.IsPaneOpen = !ReadingArea.IsPaneOpen;
        if (ReadingArea.IsPaneOpen)
        {
            OutlineSearch.Text = "";
            if (Outline.SelectedItem is { } entry)
            {
                Outline.ScrollIntoView(entry);
            }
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
        if (ReferenceEquals(focused, Reader))
        {
            return;
        }

        var ctrl = InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Control)
            .HasFlag(Windows.UI.Core.CoreVirtualKeyStates.Down);
        var shift = InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Shift)
            .HasFlag(Windows.UI.Core.CoreVirtualKeyStates.Down);
        var alt = InputKeyboardSource.GetKeyStateForCurrentThread(VirtualKey.Menu)
            .HasFlag(Windows.UI.Core.CoreVirtualKeyStates.Down);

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

        if (_screen == "library" && !_showLibraryDialog && ctrl && !alt && !shift && args.Key == VirtualKey.E)
        {
            Library.FocusSearch();
            args.Handled = true;
            return;
        }

        if (_screen != "reader")
        {
            return;
        }

        if (!ctrl && !alt && !shift && (args.Key == VirtualKey.F11 || (args.Key == VirtualKey.Escape && FullScreen && !_readerOverlayOpen)))
        {
            if (!args.KeyStatus.WasKeyDown) SetFullScreen(!FullScreen);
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

    private void ShowStatus(string message, bool failed = false)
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

    private async void Retry(object sender, RoutedEventArgs args) => await StartAsync();

    private async void HandleClosing(AppWindow sender, AppWindowClosingEventArgs args)
    {
        args.Cancel = true;
        if (_closing || _checkingClose)
        {
            return;
        }
        _checkingClose = true;
        try
        {
            // Let an in-flight change settle before deciding whether to keep hosting in the tray.
            await _phoneRequests.WaitAsync();
            _phoneRequests.Release();
            if (_closing) return;
            if (_mobileClient is { } mobile) await RefreshMobileHostingAsync(mobile, _shutdown.Token);
            if (_closing) return;
            // Without a running service there is nothing to host, so closing quits.
            if (_mobileClient is not null && _mobileHosting && _tray.SetVisible(true))
            {
                SaveCurrentWindowBounds();
                AppWindow.Hide();
                return;
            }
            await QuitAsync();
        }
        finally
        {
            _checkingClose = false;
        }
    }

    private async Task QuitAsync()
    {
        if (_closing) return;
        _closing = true;
        _tray.Dispose();
        SaveCurrentWindowBounds();
        try
        {
            if (_host is not null)
            {
                await _host.SavePositionAsync();
            }
        }
        catch (Exception error)
        {
            Trace.WriteLine(error, "Margent");
        }
        finally
        {
            _shutdown.Cancel();
            await _run;
            Reader.Close();
            AppWindow.Closing -= HandleClosing;
            Close();
        }
    }

    private void SaveCurrentWindowBounds()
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
