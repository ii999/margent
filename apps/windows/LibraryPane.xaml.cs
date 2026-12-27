using System.Numerics;
using System.Collections.ObjectModel;
using Windows.ApplicationModel.DataTransfer;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media.Imaging;

namespace Margent;

public sealed partial class LibraryPane : UserControl
{
    private readonly record struct CoverKey(string Path, int DecodeWidth);

    private const int MaxCachedCovers = 96;
    private readonly ObservableCollection<LibraryRow> _items = [];
    private readonly Dictionary<string, byte[]> _coverCache = new(StringComparer.Ordinal);
    private readonly LinkedList<string> _coverOrder = new();
    private readonly Dictionary<string, Task<byte[]?>> _inFlightCovers = new(StringComparer.Ordinal);
    private readonly Dictionary<string, Task<byte[]?>> _inFlightRasterizations = new(StringComparer.Ordinal);
    private readonly ObservableCollection<LibraryNotice> _noticeItems = [];
    private LibraryNotice[] _notices = [];
    private bool _showSetup;
    private bool _fullScreen;
    private AvailableUpdate? _update;
    private const int ReleaseNotice = -1;
    private const int SetupNotice = -2;
    private int _coverCacheGeneration;
    private bool _applying;
    private (string Filter, string Search, string Sort)? _lastQuery;
    private WindowsStrings _strings = WindowsStrings.English;
    private readonly ScalarTransition _coverTransition = new() { Duration = TimeSpan.FromMilliseconds(150) };
    private readonly Vector3Transition _liftTransition = new() { Duration = TimeSpan.FromMilliseconds(140) };

    // Only move the artwork. Its hit target and the title stay still.
    private void CoverPointerEntered(object sender, PointerRoutedEventArgs args)
    {
        if (AnimationsEnabled && !HighContrast && args.Pointer.PointerDeviceType == Microsoft.UI.Input.PointerDeviceType.Mouse
            && sender is Grid stage && stage.Children[0] is Grid cover)
        {
            cover.TranslationTransition = _liftTransition;
            cover.Translation = new Vector3(0, -3, 12);
        }
    }

    private void CoverPointerExited(object sender, PointerRoutedEventArgs args) => ResetCover(sender, AnimationsEnabled);
    private void CoverUnloaded(object sender, RoutedEventArgs args) => ResetCover(sender, false);

    private static void ResetCover(object sender, bool animate)
    {
        if (sender is Grid stage && stage.Children.Count > 0 && stage.Children[0] is Grid cover)
        {
            if (!animate) cover.TranslationTransition = null;
            cover.Translation = new Vector3(0, 0, 12);
        }
    }

    internal bool AnimationsEnabled { get; set; } = true;
    internal bool HighContrast { get; set; }

    public LibraryPane()
    {
        InitializeComponent();
        Tiles.ItemsSource = _items;
        Rows.ItemsSource = _items;
        Notices.ItemsSource = _noticeItems;
        NoticeScrollBar.Attach(NoticeScroll);
        TilesScrollBar.Attach(Tiles);
        RowsScrollBar.Attach(Rows);
        SettingsButton.KeyboardAccelerators.Clear();
        SettingsButton.KeyboardAccelerators.Add(new KeyboardAccelerator
        {
            Key = (Windows.System.VirtualKey)188,
            Modifiers = Windows.System.VirtualKeyModifiers.Control,
        });
    }

    internal UIElement TitleBarDragElement => DragRegion;

    internal event Action<object>? ActionRequested;
    internal event Action<string>? WindowCommandRequested;
    internal event Action<string>? DismissUpdateRequested;
    internal event Action? DismissWelcomeRequested;
    internal event Action<string, string>? PreferenceRequested;
    internal Func<string, Task<byte[]?>>? GetCoverAsync { get; set; }
    internal Func<string, int, int, Task<byte[]?>>? RasterizeCoverAsync { get; set; }

    internal void SetTitleBarRightInset(double logicalRightInset) =>
        HeaderBar.Padding = new Thickness(16, 0, Math.Max(140, logicalRightInset + 12), 0);

    private void HandleLibrarySizeChanged(object sender, SizeChangedEventArgs args)
    {
        var width = args.NewSize.Width;
        if (width <= 0)
        {
            return;
        }

        var compactHeader = width < 820;
        FindPassagesLabel.Visibility = compactHeader ? Visibility.Collapsed : Visibility.Visible;
        DisplayLabel.Visibility = compactHeader ? Visibility.Collapsed : Visibility.Visible;

        SearchBoxContainer.Width = compactHeader ? 235 : 288;
        SearchShortcut.Visibility = !compactHeader && Search.Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        BookshelfSurface.Padding = new Thickness(compactHeader ? 18 : 30, args.NewSize.Height < 600 ? 8 : 18, compactHeader ? 18 : 30, 6);
    }

    private void ShelfSizeChanged(object sender, SizeChangedEventArgs args) => FitTiles();

    private void FitTiles()
    {
        if (Tiles.ItemsPanelRoot is not ItemsWrapGrid panel || _items.Count == 0)
        {
            return;
        }
        // Give every column an equal share of the shelf without recreating the bound rows.
        var available = Tiles.ActualWidth - Tiles.Padding.Right;
        var minWidth = _items[0].CoverWidth + 44;
        var columns = Math.Max(1, Math.Floor(available / minWidth));
        panel.ItemWidth = Math.Max(minWidth, Math.Floor(available / columns));
        panel.ItemHeight = _items[0].TileHeight + 16;
    }

    private void SwitchLayoutClicked(object sender, RoutedEventArgs args) =>
        PreferenceRequested?.Invoke("libraryLayout", LayoutListButton.IsChecked == true ? "grid" : "list");

    private void ResetFiltersClicked(object sender, RoutedEventArgs args)
    {
        Search.Text = "";
        ActionRequested?.Invoke(new { type = "setLibraryFilter", filter = "all" });
        FilterAllButton.Focus(FocusState.Programmatic);
    }

    private void SearchKeyDown(object sender, KeyRoutedEventArgs args)
    {
        if (args.Key == Windows.System.VirtualKey.Escape && Search.Text.Length > 0)
        {
            Search.Text = "";
            args.Handled = true;
        }
        else if (args.Key == Windows.System.VirtualKey.Enter && _items.Count > 0 &&
            _lastQuery?.Search == Search.Text)
        {
            if (_items.Count == 1)
            {
                ActionRequested?.Invoke(new { type = "openSource", sourceId = _items[0].Id });
            }
            else
            {
                ListViewBase shelf = Tiles.Visibility == Visibility.Visible ? Tiles : Rows;
                shelf.ScrollIntoView(_items[0]);
                shelf.Focus(FocusState.Keyboard);
            }
            args.Handled = true;
        }
    }

    internal string SearchQuery => Search.Text.Trim();

    internal void FocusHeader() => FindPassagesButton.Focus(FocusState.Programmatic);

    internal void FocusSearch()
    {
        Search.Focus(FocusState.Programmatic);
        Search.SelectAll();
    }

    internal void ClearCoverCache()
    {
        _coverCacheGeneration++;
        _coverCache.Clear();
        _coverOrder.Clear();
        _inFlightCovers.Clear();
        _inFlightRasterizations.Clear();
    }

    internal void ApplyLocalization(WindowsStrings strings)
    {
        _strings = strings;

        HeaderTitle.Text = strings.LibraryTitle;
        FindPassagesLabel.Text = strings.FindPassages;
        ToolTipService.SetToolTip(FindPassagesButton, strings.FindPassagesTooltip);
        AutomationProperties.SetName(FindPassagesButton, strings.FindPassages);

        DisplayLabel.Text = strings.DisplayOptions;
        ToolTipService.SetToolTip(DisplayButton, strings.DisplayOptionsTitle);
        DisplayFlyoutTitle.Text = strings.DisplayOptionsTitle;
        LayoutLabel.Text = strings.LayoutHeader;
        LayoutGridText.Text = strings.LayoutGrid;
        LayoutListText.Text = strings.LayoutList;
        SizeLabel.Text = strings.SizeHeader;
        SizeSmallButton.Content = strings.SizeSmall;
        SizeMediumButton.Content = strings.SizeMedium;
        SizeLargeButton.Content = strings.SizeLarge;
        Sort.Header = strings.SortHeader;
        SortRecentItem.Content = strings.SortRecent;
        SortTitleItem.Content = strings.SortTitle;
        SortAuthorItem.Content = strings.SortAuthor;

        ImportLabel.Text = strings.Import;
        AutomationProperties.SetName(ImportButton, strings.Import);
        ImportFilesItem.Text = strings.ImportFiles;
        ImportFolderItem.Text = strings.ImportFolder;
        ImportWebItem.Text = strings.ImportWebPage;

        ToolTipService.SetToolTip(SettingsButton, strings.SettingsTooltip);
        AutomationProperties.SetName(SettingsButton, strings.Settings);
        ToolTipService.SetToolTip(MoreActionsButton, strings.MoreActions);
        AutomationProperties.SetName(MoreActionsButton, strings.MoreActions);
        ShowFullScreenState(_fullScreen);
        RefreshNotices();

        FilterAllButton.Content = strings.FilterAll;
        FilterBooksButton.Content = strings.FilterBooks;
        FilterDocsButton.Content = strings.FilterDocs;
        FilterOwnButton.Content = strings.FilterOwn;

        Search.PlaceholderText = strings.SearchLibraryPlaceholder;
        ToolTipService.SetToolTip(Search, $"{strings.SearchLibraryPlaceholder} (Ctrl+E)");
        AutomationProperties.SetName(Search, strings.SearchLibraryPlaceholder);
        AutomationProperties.SetName(FilterBar, strings.FilterSources);
        AutomationProperties.SetName(DisplayButton, strings.DisplayOptionsTitle);
        AutomationProperties.SetName(Tiles, strings.LayoutGrid);
        AutomationProperties.SetName(Rows, strings.LayoutList);
        ResetFilters.Content = strings.ResetFilters;

        FirstImportLabel.Text = strings.ImportFirst;
        AutomationProperties.SetName(FirstImport, strings.ImportFirst);
        Reload.Content = strings.Retry;
        EmptySubtitle.Text = strings.EmptyLibrarySubtitle;
        DropTitle.Text = strings.DropHintTitle;
        DropSubtitle.Text = strings.DropHintSubtitle;

        CountText.Text = strings.ItemCount(_items.Count);
    }

    internal void Apply(LibraryChrome state, bool restoreSearch)
    {
        _applying = true;
        try
        {
            if (restoreSearch)
            {
                if (Search.Text != state.Search)
                {
                    Search.Text = state.Search;
                }
            }
            SearchShortcut.Visibility = ActualWidth >= 820 && Search.Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed;

            SyncFilterPills(state.Filter);

            LayoutGridButton.IsChecked = state.Layout == "grid";
            LayoutListButton.IsChecked = state.Layout == "list";
            SwitchLayoutIcon.Glyph = state.Layout == "list" ? "\uF0E2" : "\uE8FD";
            var nextLayout = state.Layout == "list" ? _strings.LayoutGrid : _strings.LayoutList;
            ToolTipService.SetToolTip(SwitchLayout, nextLayout);
            AutomationProperties.SetName(SwitchLayout, nextLayout);

            SizeSmallButton.IsChecked = state.Size == "small";
            SizeMediumButton.IsChecked = state.Size == "medium";
            SizeLargeButton.IsChecked = state.Size == "large";

            SelectTag(Sort, state.Sort);

            var targetRows = state.Rows.Select(row => row with
            {
                Size = state.Size,
                MenuLabel = $"{_strings.MoreActions} · {row.Title}",
            }).ToArray();
            SyncRows(targetRows);

            CountBadge.Visibility = !state.EmptyLibrary && !state.CanRetry && (targetRows.Length > 0 || state.Message.Length > 0) ? Visibility.Visible : Visibility.Collapsed;
            CountText.Text = _strings.ItemCount(targetRows.Length);

            _showSetup = state.ShowSetup;
            _notices = state.Notices;
            RefreshNotices();

            Tiles.Visibility = state.Layout == "grid" && state.Message.Length == 0
                ? Visibility.Visible : Visibility.Collapsed;
            Rows.Visibility = state.Layout == "list" && state.Message.Length == 0
                ? Visibility.Visible : Visibility.Collapsed;

            FitTiles();
            var query = (state.Filter, state.Search, state.Sort);
            if (query != _lastQuery && _items.Count > 0)
            {
                ListViewBase shelf = state.Layout == "grid" ? Tiles : Rows;
                shelf.ScrollIntoView(_items[0], ScrollIntoViewAlignment.Leading);
            }
            _lastQuery = query;
            ToolbarRowGrid.Visibility = state.EmptyLibrary ? Visibility.Collapsed : Visibility.Visible;
            StateIcon.Visibility = state.EmptyLibrary ? Visibility.Collapsed : Visibility.Visible;
            StateIcon.Glyph = state.CanRetry ? "\uE7BA" : "\uE721";
            ResetFilters.Visibility = !state.CanRetry && !state.EmptyLibrary &&
                (state.Search.Length > 0 || state.Filter != "all") ? Visibility.Visible : Visibility.Collapsed;
            Message.Text = state.Message;
            EmptyState.Visibility = state.Message.Length == 0 ? Visibility.Collapsed : Visibility.Visible;
            LibraryMark.Visibility = FirstImport.Visibility = EmptySubtitle.Visibility =
                state.EmptyLibrary ? Visibility.Visible : Visibility.Collapsed;
            Reload.Visibility = state.CanRetry ? Visibility.Visible : Visibility.Collapsed;
        }
        finally
        {
            _applying = false;
        }
    }

    private void SyncFilterPills(string activeFilter)
    {
        foreach (var button in FilterBar.Children.OfType<ToggleButton>())
        {
            button.IsChecked = Equals(button.Tag, activeFilter);
        }
    }

    private void SyncRows(LibraryRow[] next)
    {
        if (_items.Count == next.Length)
        {
            var identical = true;
            for (var i = 0; i < next.Length; i++)
            {
                if (_items[i] != next[i])
                {
                    identical = false;
                    break;
                }
            }
            if (identical)
            {
                return;
            }
        }

        // Fast in-place update preserving scroll offset and live containers whenever possible.
        var common = Math.Min(_items.Count, next.Length);
        for (var i = 0; i < common; i++)
        {
            if (_items[i] != next[i])
            {
                _items[i] = next[i];
            }
        }
        while (_items.Count > next.Length)
        {
            _items.RemoveAt(_items.Count - 1);
        }
        for (var i = common; i < next.Length; i++)
        {
            _items.Add(next[i]);
        }
    }

    internal void ShowFullScreenState(bool fullScreen)
    {
        _fullScreen = fullScreen;
        WindowMenuItems.Populate(WindowMenu, _strings, command => WindowCommandRequested?.Invoke(command), fullScreen);
    }

    internal void ShowUpdate(AvailableUpdate? update)
    {
        _update = update;
        RefreshNotices();
    }

    private void RefreshNotices()
    {
        var next = new List<LibraryNotice>();
        if (_update is { } update)
            next.Add(new(ReleaseNotice, _strings.ReleaseNotice(update.Version, update.Current), true)
                { ActionLabel = _strings.ViewRelease, DismissLabel = _strings.Dismiss });
        if (_showSetup)
            next.Add(new(SetupNotice, _strings.SetupHint, true)
                { ActionLabel = _strings.SetupModels, DismissLabel = _strings.Dismiss });
        next.AddRange(_notices.Select(notice => notice with { DismissLabel = _strings.Dismiss }));
        NoticeScroll.Visibility = next.Count == 0 ? Visibility.Collapsed : Visibility.Visible;
        if (_noticeItems.SequenceEqual(next))
        {
            return;
        }
        _noticeItems.Clear();
        foreach (var notice in next)
        {
            _noticeItems.Add(notice);
        }
    }

    internal static void SelectTag(ComboBox box, string value)
    {
        if (box.SelectedItem is ComboBoxItem { Tag: string tag } && tag == value)
        {
            return;
        }
        var item = box.Items.OfType<ComboBoxItem>().FirstOrDefault(choice => Equals(choice.Tag, value));
        if (item is not null)
        {
            box.SelectedItem = item;
        }
    }

    private void FilterPillClicked(object sender, RoutedEventArgs args)
    {
        if (sender is ToggleButton { Tag: string filter })
        {
            ActionRequested?.Invoke(new { type = "setLibraryFilter", filter });
        }
    }

    private void SelectLayoutPill(object sender, RoutedEventArgs args)
    {
        if (sender is ToggleButton { Tag: string layout })
        {
            PreferenceRequested?.Invoke("libraryLayout", layout);
        }
    }

    private void SelectSizePill(object sender, RoutedEventArgs args)
    {
        if (sender is ToggleButton { Tag: string size })
        {
            PreferenceRequested?.Invoke("librarySize", size);
        }
    }

    private void SearchChanged(object sender, TextChangedEventArgs args)
    {
        SearchShortcut.Visibility = ActualWidth >= 820 && Search.Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        if (!_applying)
        {
            ActionRequested?.Invoke(new { type = "setLibrarySearch", query = Search.Text });
        }
    }

    private void DisplayChanged(object sender, SelectionChangedEventArgs args)
    {
        if (!_applying && sender is ComboBox { Tag: string key, SelectedItem: ComboBoxItem { Tag: string value } })
        {
            PreferenceRequested?.Invoke(key, value);
        }
    }

    private void ImportFiles(object sender, RoutedEventArgs args)
    {
        if (sender is MenuFlyoutItem { Tag: string kind })
        {
            ActionRequested?.Invoke(new { type = "import", kind });
        }
    }

    private async void ImportAddress(object sender, RoutedEventArgs args)
    {
        var input = new TextBox
        {
            Header = _strings.WebAddressHeader,
            PlaceholderText = "https://",
            CornerRadius = new CornerRadius(6),
            InputScope = new InputScope { Names = { new InputScopeName(InputScopeNameValue.Url) } },
        };
        var body = new StackPanel { Spacing = 12, MinWidth = 360 };
        body.Children.Add(new TextBlock
        {
            Text = _strings.ImportWebDialogBody,
            TextWrapping = TextWrapping.Wrap,
            FontSize = 13,
            Opacity = 0.8,
        });
        body.Children.Add(input);

        var dialog = new ContentDialog
        {
            XamlRoot = XamlRoot,
            Title = _strings.ImportWebDialogTitle,
            Content = body,
            PrimaryButtonText = _strings.Import,
            CloseButtonText = _strings.Cancel,
            DefaultButton = ContentDialogButton.Primary,
            IsPrimaryButtonEnabled = false,
        };
        WindowsPalette.StyleDialog(dialog, ActualTheme, HighContrast);
        input.TextChanged += (_, _) =>
            dialog.IsPrimaryButtonEnabled = Uri.TryCreate(input.Text.Trim(), UriKind.Absolute, out var url)
                && url.Scheme is "http" or "https";
        if (await dialog.ShowAsync() == ContentDialogResult.Primary)
        {
            ActionRequested?.Invoke(new { type = "importAddress", url = input.Text.Trim() });
        }
    }

    private void OpenSource(object sender, ItemClickEventArgs args)
    {
        if (args.ClickedItem is LibraryRow source)
        {
            ActionRequested?.Invoke(new { type = "openSource", sourceId = source.Id });
        }
    }

    private void OpenItemMenuButton(object sender, RoutedEventArgs args)
    {
        if (sender is FrameworkElement { DataContext: LibraryRow source } anchor)
        {
            ShowSourceMenu(source, anchor);
        }
    }

    private void SourceContextRequested(UIElement sender, ContextRequestedEventArgs args)
    {
        if (args.OriginalSource is not FrameworkElement { DataContext: LibraryRow source } anchor)
        {
            return;
        }
        ShowSourceMenu(source, anchor, args.TryGetPosition(anchor, out var point) ? point : null);
        args.Handled = true;
    }

    private void ShowSourceMenu(LibraryRow source, FrameworkElement anchor, Windows.Foundation.Point? position = null)
    {
        var openItem = new MenuFlyoutItem
        {
            Text = _strings.OpenSource,
            Icon = new FontIcon { Glyph = "\uE736" },
        };
        openItem.Click += (_, _) => ActionRequested?.Invoke(new { type = "openSource", sourceId = source.Id });

        var detailsItem = new MenuFlyoutItem
        {
            Text = _strings.SourceDetails,
            Icon = new FontIcon { Glyph = "\uE946" },
        };
        detailsItem.Click += (_, _) => ActionRequested?.Invoke(new { type = "showSourceDetails", sourceId = source.Id });

        var menu = new MenuFlyout();
        if (!HighContrast
            && Application.Current.Resources.TryGetValue("MargentMenuFlyoutPresenterStyle", out var style)
            && style is Style presenterStyle)
        {
            menu.MenuFlyoutPresenterStyle = presenterStyle;
        }
        menu.Items.Add(openItem);
        menu.Items.Add(new MenuFlyoutSeparator());
        menu.Items.Add(detailsItem);

        if (position is { } pt)
        {
            menu.ShowAt(anchor, pt);
        }
        else
        {
            menu.ShowAt(anchor);
        }
    }

    private async void LoadCover(object sender, RoutedEventArgs args)
    {
        if (sender is Image image)
        {
            await SetCoverAsync(image, thumbnail: false);
        }
    }

    private async void CoverChanged(FrameworkElement sender, DataContextChangedEventArgs args)
    {
        if (sender is Image { IsLoaded: true } image)
        {
            await SetCoverAsync(image, thumbnail: false);
        }
    }

    private async void LoadThumbnail(object sender, RoutedEventArgs args)
    {
        if (sender is Image image)
        {
            await SetCoverAsync(image, thumbnail: true);
        }
    }

    private async void ThumbnailChanged(FrameworkElement sender, DataContextChangedEventArgs args)
    {
        if (sender is Image { IsLoaded: true } image)
        {
            await SetCoverAsync(image, thumbnail: true);
        }
    }

    private async Task SetCoverAsync(Image image, bool thumbnail)
    {
        image.OpacityTransition = AnimationsEnabled ? _coverTransition : null;
        if (image.DataContext is not LibraryRow { CoverPath: { Length: > 0 } path } row
            || (GetCoverAsync is null && RasterizeCoverAsync is null))
        {
            ClearCoverImage(image);
            return;
        }

        var scale = XamlRoot?.RasterizationScale ?? 1.0;
        var logicalWidth = thumbnail ? row.ThumbnailWidth : row.CoverWidth;
        var decodeWidth = Math.Max(48, (int)Math.Ceiling(logicalWidth * scale));
        var renderWidth = Math.Clamp(Math.Max(decodeWidth, (int)Math.Ceiling(160 * scale)), 320, 512);
        var renderHeight = (int)Math.Ceiling(renderWidth * 1.5);
        var key = new CoverKey(path, decodeWidth);

        if (image.Source is not null && image.Tag is CoverKey currentKey && currentKey == key)
        {
            image.Opacity = 1;
            return;
        }

        var generation = _coverCacheGeneration;
        var isSvg = IsSvgPath(path);
        try
        {
            if (!_coverCache.TryGetValue(path, out var content))
            {
                ClearCoverImage(image);
                content = isSvg
                    ? await LoadRasterizedCoverAsync(path, renderWidth, renderHeight, generation)
                    : await LoadCoverBytesAsync(path, generation);
            }

            if (content is not { Length: > 0 } || !ReferenceEquals(image.DataContext, row))
            {
                if (ReferenceEquals(image.DataContext, row))
                {
                    ClearCoverImage(image);
                }
                return;
            }

            BitmapImage? bitmap = null;
            try
            {
                bitmap = await DecodeBitmapAsync(content, decodeWidth);
            }
            catch (Exception error) when (!isSvg && RasterizeCoverAsync is not null)
            {
                System.Diagnostics.Trace.WriteLine(error.GetType().Name, "Margent cover decode fallback");
                var rasterized = await LoadRasterizedCoverAsync(path, renderWidth, renderHeight, generation);
                if (rasterized is { Length: > 0 } && ReferenceEquals(image.DataContext, row))
                {
                    bitmap = await DecodeBitmapAsync(rasterized, decodeWidth);
                }
            }

            if (bitmap is not null && ReferenceEquals(image.DataContext, row))
            {
                image.Tag = key;
                image.Source = bitmap;
                image.Opacity = 1;
            }
            else if (ReferenceEquals(image.DataContext, row))
            {
                ClearCoverImage(image);
            }
        }
        catch (Exception error)
        {
            System.Diagnostics.Trace.WriteLine(error.GetType().Name, "Margent cover");
            if (ReferenceEquals(image.DataContext, row))
            {
                ClearCoverImage(image);
            }
        }
    }

    private static bool IsSvgPath(string path) =>
        path.EndsWith(".svg", StringComparison.OrdinalIgnoreCase);

    private static void ClearCoverImage(Image image)
    {
        image.Tag = null;
        image.Opacity = 0;
        image.Source = null;
    }

    private static async Task<BitmapImage> DecodeBitmapAsync(byte[] content, int decodeWidth)
    {
        var bitmap = new BitmapImage { DecodePixelWidth = decodeWidth };
        using var stream = new MemoryStream(content);
        await bitmap.SetSourceAsync(stream.AsRandomAccessStream());
        return bitmap;
    }

    private async Task<byte[]?> LoadCoverBytesAsync(string path, int generation)
    {
        var fetch = GetCoverAsync;
        if (fetch is null)
        {
            return null;
        }
        if (!_inFlightCovers.TryGetValue(path, out var task))
        {
            task = fetch(path);
            _inFlightCovers[path] = task;
        }
        try
        {
            var bytes = await task;
            if (bytes is { Length: > 0 } && generation == _coverCacheGeneration)
            {
                CacheCover(path, bytes);
            }
            return bytes;
        }
        finally
        {
            if (_inFlightCovers.TryGetValue(path, out var current) && ReferenceEquals(current, task))
            {
                _inFlightCovers.Remove(path);
            }
        }
    }

    private async Task<byte[]?> LoadRasterizedCoverAsync(string path, int width, int height, int generation)
    {
        var rasterize = RasterizeCoverAsync;
        if (rasterize is null)
        {
            return null;
        }
        if (!_inFlightRasterizations.TryGetValue(path, out var task))
        {
            task = rasterize(path, width, height);
            _inFlightRasterizations[path] = task;
        }
        try
        {
            var bytes = await task;
            if (bytes is { Length: > 0 } && generation == _coverCacheGeneration)
            {
                CacheCover(path, bytes);
            }
            return bytes;
        }
        finally
        {
            if (_inFlightRasterizations.TryGetValue(path, out var current) && ReferenceEquals(current, task))
            {
                _inFlightRasterizations.Remove(path);
            }
        }
    }

    private void CacheCover(string path, byte[] bytes)
    {
        if (_coverCache.ContainsKey(path))
        {
            _coverCache[path] = bytes;
            return;
        }
        while (_coverCache.Count >= MaxCachedCovers && _coverOrder.First is { } oldest)
        {
            _coverCache.Remove(oldest.Value);
            _coverOrder.RemoveFirst();
        }
        _coverCache[path] = bytes;
        _coverOrder.AddLast(path);
    }

    private void HandleDragOver(object sender, DragEventArgs args)
    {
        if (args.DataView.Contains(StandardDataFormats.StorageItems))
        {
            args.AcceptedOperation = DataPackageOperation.Copy;
            args.DragUIOverride.Caption = _strings.Import;
            DropOverlay.Visibility = Visibility.Visible;
        }
        else
        {
            args.AcceptedOperation = DataPackageOperation.None;
        }
    }

    private void HandleDragLeave(object sender, DragEventArgs args) =>
        DropOverlay.Visibility = Visibility.Collapsed;

    private async void HandleDrop(object sender, DragEventArgs args)
    {
        DropOverlay.Visibility = Visibility.Collapsed;
        if (!args.DataView.Contains(StandardDataFormats.StorageItems))
        {
            return;
        }
        try
        {
            var items = await args.DataView.GetStorageItemsAsync();
            var paths = items
                .Select(item => item.Path)
                .Where(path => !string.IsNullOrWhiteSpace(path))
                .ToArray();
            if (paths.Length > 0)
            {
                ActionRequested?.Invoke(new { type = "importPaths", paths });
            }
        }
        catch (Exception error)
        {
            System.Diagnostics.Trace.WriteLine(error.GetType().Name, "Margent drop");
        }
    }

    private void DismissNotice(object sender, RoutedEventArgs args)
    {
        if (sender is Button { Tag: int id })
        {
            if (id == ReleaseNotice && _update is { } update) DismissUpdateRequested?.Invoke(update.Version);
            else if (id == SetupNotice) DismissWelcomeRequested?.Invoke();
            else ActionRequested?.Invoke(new { type = "dismissImport", id });
        }
    }

    private void NoticeAction(object sender, RoutedEventArgs args)
    {
        if (sender is not Button { Tag: int id }) return;
        if (id == ReleaseNotice && _update is { } update) ReaderHost.OpenExternal(update.Url);
        else if (id == SetupNotice) WindowCommandRequested?.Invoke("models");
    }

    private void RetryLibrary(object sender, RoutedEventArgs args) =>
        ActionRequested?.Invoke(new { type = "refreshLibrary" });

    private void FindInLibrary(object sender, RoutedEventArgs args) =>
        ActionRequested?.Invoke(new { type = "openFind", query = SearchQuery });

    private void OpenSettings(object sender, RoutedEventArgs args) =>
        ActionRequested?.Invoke(new { type = "openLibrarySettings" });
}
