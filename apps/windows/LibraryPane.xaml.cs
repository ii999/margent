using System.Collections.ObjectModel;
using System.Numerics;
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
    private readonly ObservableCollection<LibraryNotice> _noticeItems = [];
    private FrameworkElement? _menuOpenContainer;
    private bool _applying;
    private string _filter = "all";
    private string _layout = "grid";
    private string _size = "medium";
    private WindowsStrings _strings = WindowsStrings.English;
    private bool _animationsEnabled = true;
    private bool _highContrast;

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
    internal event Action<string, string>? PreferenceRequested;
    internal Func<string, Task<byte[]?>>? GetCoverAsync { get; set; }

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

        var stackedToolbar = width < 740;
        if (stackedToolbar)
        {
            Grid.SetRow(SearchBoxContainer, 1);
            Grid.SetColumn(SearchBoxContainer, 0);
            Grid.SetColumnSpan(SearchBoxContainer, 3);
            SearchBoxContainer.Width = double.NaN;
            SearchBoxContainer.HorizontalAlignment = HorizontalAlignment.Stretch;
            SearchBoxContainer.Margin = new Thickness(0, 8, 0, 0);
        }
        else
        {
            Grid.SetRow(SearchBoxContainer, 0);
            Grid.SetColumn(SearchBoxContainer, 2);
            Grid.SetColumnSpan(SearchBoxContainer, 1);
            SearchBoxContainer.Width = 248;
            SearchBoxContainer.HorizontalAlignment = HorizontalAlignment.Right;
            SearchBoxContainer.Margin = default;
        }
    }

    internal void SetDialogShielded(bool shielded)
    {
        HeaderActions.IsHitTestVisible = !shielded;
        HeaderActions.Opacity = shielded ? 0.45 : 1.0;
        foreach (var control in HeaderActions.Children.OfType<Control>())
        {
            control.IsEnabled = !shielded;
        }
        BookshelfSurface.IsHitTestVisible = !shielded;
    }

    internal void FocusSearch()
    {
        Search.Focus(FocusState.Programmatic);
        Search.SelectAll();
    }

    internal void ClearCoverCache()
    {
        _coverCache.Clear();
        _coverOrder.Clear();
    }

    internal void ApplyThemeResources(bool highContrast)
    {
        _highContrast = highContrast;
        WindowsPalette.ApplyControlThemeResources(DisplayFlyoutRoot.Resources, highContrast);
    }

    internal void ApplyLocalization(WindowsStrings strings, bool animationsEnabled)
    {
        _strings = strings;
        _animationsEnabled = animationsEnabled;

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

        FilterAllButton.Content = strings.FilterAll;
        FilterBooksButton.Content = strings.FilterBooks;
        FilterDocsButton.Content = strings.FilterDocs;
        FilterOwnButton.Content = strings.FilterOwn;

        Search.PlaceholderText = strings.SearchLibraryPlaceholder;
        AutomationProperties.SetName(Search, strings.SearchLibraryPlaceholder);
        ToolTipService.SetToolTip(ClearSearchButton, strings.ClearSearch);
        AutomationProperties.SetName(ClearSearchButton, strings.ClearSearch);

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
            ClearSearchButton.Visibility = Search.Text.Length > 0 ? Visibility.Visible : Visibility.Collapsed;

            _filter = state.Filter;
            SyncFilterPills(state.Filter);

            _layout = state.Layout;
            LayoutGridButton.IsChecked = state.Layout == "grid";
            LayoutListButton.IsChecked = state.Layout == "list";
            DisplayIcon.Glyph = state.Layout == "list" ? "\uE8FD" : "\uF0E2";

            _size = state.Size;
            SizeSmallButton.IsChecked = state.Size == "small";
            SizeMediumButton.IsChecked = state.Size == "medium";
            SizeLargeButton.IsChecked = state.Size == "large";

            SelectTag(Sort, state.Sort);

            var targetRows = state.Rows.Select(row => row with { Size = state.Size }).ToArray();
            SyncRows(targetRows);

            CountText.Visibility = targetRows.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
            CountText.Text = _strings.ItemCount(targetRows.Length);

            SyncNotices(state.Notices);

            Tiles.Visibility = state.Layout == "grid" && state.Message.Length == 0
                ? Visibility.Visible : Visibility.Collapsed;
            Rows.Visibility = state.Layout == "list" && state.Message.Length == 0
                ? Visibility.Visible : Visibility.Collapsed;
            NoticeScroll.Visibility = _noticeItems.Count == 0 ? Visibility.Collapsed : Visibility.Visible;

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

    private void SyncNotices(LibraryNotice[] next)
    {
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
            SyncFilterPills(filter);
            if (!_applying && filter != _filter)
            {
                _filter = filter;
                ActionRequested?.Invoke(new { type = "setLibraryFilter", filter });
            }
        }
    }

    private void SelectLayoutPill(object sender, RoutedEventArgs args)
    {
        if (sender is ToggleButton { Tag: string layout })
        {
            LayoutGridButton.IsChecked = layout == "grid";
            LayoutListButton.IsChecked = layout == "list";
            if (!_applying && layout != _layout)
            {
                _layout = layout;
                PreferenceRequested?.Invoke("libraryLayout", layout);
            }
        }
    }

    private void SelectSizePill(object sender, RoutedEventArgs args)
    {
        if (sender is ToggleButton { Tag: string size })
        {
            SizeSmallButton.IsChecked = size == "small";
            SizeMediumButton.IsChecked = size == "medium";
            SizeLargeButton.IsChecked = size == "large";
            if (!_applying && size != _size)
            {
                _size = size;
                PreferenceRequested?.Invoke("librarySize", size);
            }
        }
    }

    private void SearchChanged(object sender, TextChangedEventArgs args)
    {
        ClearSearchButton.Visibility = Search.Text.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
        if (!_applying)
        {
            ActionRequested?.Invoke(new { type = "setLibrarySearch", query = Search.Text });
        }
    }

    private void ClearSearch(object sender, RoutedEventArgs args)
    {
        Search.Text = "";
        Search.Focus(FocusState.Programmatic);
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
        WindowsPalette.StyleDialog(dialog, ActualTheme, _highContrast);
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
        if (!_highContrast
            && Application.Current.Resources.TryGetValue("MargentMenuFlyoutPresenterStyle", out var style)
            && style is Style presenterStyle)
        {
            menu.MenuFlyoutPresenterStyle = presenterStyle;
        }
        menu.Items.Add(openItem);
        menu.Items.Add(new MenuFlyoutSeparator());
        menu.Items.Add(detailsItem);

        var hostContainer = FindCardOrRowContainer(anchor);
        _menuOpenContainer = hostContainer;
        menu.Closed += (_, _) =>
        {
            if (ReferenceEquals(_menuOpenContainer, hostContainer))
            {
                _menuOpenContainer = null;
                if (hostContainer is Grid container)
                {
                    if (container.FindName("MoreButton") is Button cardMore)
                    {
                        cardMore.Opacity = 0.0;
                    }
                    if (container.FindName("RowMoreButton") is Button rowMore)
                    {
                        rowMore.Opacity = 0.55;
                    }
                    if (container.FindName("CoverFrame") is Grid cover)
                    {
                        cover.Translation = new Vector3(0f, 0f, 12f);
                        cover.Scale = Vector3.One;
                    }
                }
            }
        };

        if (position is { } pt)
        {
            menu.ShowAt(anchor, pt);
        }
        else
        {
            menu.ShowAt(anchor);
        }
    }

    private static FrameworkElement? FindCardOrRowContainer(DependencyObject? element)
    {
        var cursor = element;
        while (cursor is not null)
        {
            if (cursor is Grid grid && (grid.FindName("MoreButton") is not null || grid.FindName("RowMoreButton") is not null))
            {
                return grid;
            }
            cursor = Microsoft.UI.Xaml.Media.VisualTreeHelper.GetParent(cursor);
        }
        return null;
    }

    private void CardPointerEntered(object sender, PointerRoutedEventArgs args)
    {
        if (sender is Grid card)
        {
            if (card.FindName("MoreButton") is Button more)
            {
                more.Opacity = 1.0;
            }
            if (_animationsEnabled && card.FindName("CoverFrame") is Grid cover)
            {
                cover.CenterPoint = new Vector3((float)(cover.ActualWidth / 2), (float)(cover.ActualHeight / 2), 0f);
                cover.Translation = new Vector3(0f, -3f, 18f);
            }
        }
    }

    private void CardPointerExited(object sender, PointerRoutedEventArgs args)
    {
        if (sender is Grid card)
        {
            if (ReferenceEquals(card, _menuOpenContainer))
            {
                if (card.FindName("CoverFrame") is Grid openCover)
                {
                    openCover.Scale = Vector3.One;
                }
                return;
            }
            if (card.FindName("MoreButton") is Button more)
            {
                more.Opacity = 0.0;
            }
            if (card.FindName("CoverFrame") is Grid cover)
            {
                cover.Translation = new Vector3(0f, 0f, 12f);
                cover.Scale = Vector3.One;
            }
        }
    }

    private void CardPointerPressed(object sender, PointerRoutedEventArgs args)
    {
        if (_animationsEnabled && sender is Grid card && card.FindName("CoverFrame") is Grid cover)
        {
            cover.CenterPoint = new Vector3((float)(cover.ActualWidth / 2), (float)(cover.ActualHeight / 2), 0f);
            cover.Scale = new Vector3(0.98f, 0.98f, 1f);
        }
    }

    private void CardPointerReleased(object sender, PointerRoutedEventArgs args)
    {
        if (_animationsEnabled && sender is Grid card && card.FindName("CoverFrame") is Grid cover)
        {
            cover.Scale = Vector3.One;
        }
    }

    private void RowPointerEntered(object sender, PointerRoutedEventArgs args)
    {
        if (sender is Grid row && row.FindName("RowMoreButton") is Button more)
        {
            more.Opacity = 1.0;
        }
    }

    private void RowPointerExited(object sender, PointerRoutedEventArgs args)
    {
        if (sender is Grid row && !ReferenceEquals(row, _menuOpenContainer) && row.FindName("RowMoreButton") is Button more)
        {
            more.Opacity = 0.55;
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
        if (image.DataContext is not LibraryRow { CoverPath: { Length: > 0 } path } row || GetCoverAsync is null)
        {
            image.Tag = null;
            image.Opacity = 0;
            image.Source = null;
            return;
        }

        var scale = XamlRoot?.RasterizationScale ?? 1.0;
        var logicalWidth = thumbnail ? row.ThumbnailWidth : row.CoverWidth;
        var decodeWidth = Math.Max(48, (int)Math.Ceiling(logicalWidth * scale));
        var key = new CoverKey(path, decodeWidth);

        if (image.Source is not null && image.Tag is CoverKey currentKey && currentKey == key)
        {
            image.Opacity = 1;
            return;
        }

        try
        {
            if (!_coverCache.TryGetValue(path, out var content))
            {
                image.Tag = null;
                image.Opacity = 0;
                image.Source = null;
                content = await GetCoverAsync(path);
                if (content is { Length: > 0 })
                {
                    CacheCover(path, content);
                }
            }

            if (content is { Length: > 0 } && ReferenceEquals(image.DataContext, row))
            {
                var bitmap = new BitmapImage { DecodePixelWidth = decodeWidth };
                using var stream = new MemoryStream(content);
                await bitmap.SetSourceAsync(stream.AsRandomAccessStream());
                if (ReferenceEquals(image.DataContext, row))
                {
                    image.Tag = key;
                    image.Source = bitmap;
                    image.Opacity = 1;
                }
            }
            else if (ReferenceEquals(image.DataContext, row))
            {
                image.Tag = null;
                image.Opacity = 0;
                image.Source = null;
            }
        }
        catch (Exception error)
        {
            System.Diagnostics.Trace.WriteLine(error.GetType().Name, "Margent cover");
        }
    }

    private void CacheCover(string path, byte[] bytes)
    {
        if (_coverCache.ContainsKey(path))
        {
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
            ActionRequested?.Invoke(new { type = "dismissImport", id });
        }
    }

    private void RetryLibrary(object sender, RoutedEventArgs args) =>
        ActionRequested?.Invoke(new { type = "refreshLibrary" });

    private void FindInLibrary(object sender, RoutedEventArgs args) =>
        ActionRequested?.Invoke(new { type = "openFind" });

    private void OpenSettings(object sender, RoutedEventArgs args) =>
        ActionRequested?.Invoke(new { type = "openLibrarySettings" });
}
