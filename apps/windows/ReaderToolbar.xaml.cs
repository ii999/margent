using System.Numerics;
using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;

namespace Margent;

public sealed partial class ReaderToolbar : UserControl
{
    private static readonly IReadOnlyDictionary<string, string> Defaults = new Dictionary<string, string>
    {
        ["theme"] = "light",
        ["fontFamily"] = "serif",
        ["contentWidth"] = "standard",
        ["lineHeight"] = "standard",
        ["paragraphSpacing"] = "standard",
        ["letterSpacing"] = "normal",
        ["textAlign"] = "start",
        ["pageTurnAnimation"] = "none",
    };

    private bool _applying;
    private WindowsStrings _strings = WindowsStrings.English;
    private string _view = "scroll";
    private bool _ready;
    private bool _hasAuthors;
    private double _toolbarWidth = 1180;

    public ReaderToolbar()
    {
        InitializeComponent();
        AppearanceScrollBar.Attach(AppearanceScroll);
    }

    internal UIElement TitleBarDragElement => DragRegion;

    internal event Action<object, bool>? ActionRequested;
    internal event Action<string, string>? PreferenceRequested;
    internal event Action? ResetTypographyRequested;
    internal event Action? ContentsRequested;

    internal void SetTitleBarRightInset(double logicalRightInset) =>
        HeaderBar.Padding = new Thickness(10, 0, Math.Max(140, logicalRightInset + 10), 0);

    internal void ApplyThemeResources(bool highContrast) =>
        WindowsPalette.ApplyControlThemeResources(AppearanceFlyoutRoot.Resources, highContrast);

    internal void ApplyLocalization(WindowsStrings strings)
    {
        _strings = strings;

        LibraryButtonText.Text = strings.LibraryTitle;
        ToolTipService.SetToolTip(LibraryButton, strings.BackToLibraryTooltip);
        AutomationProperties.SetName(LibraryButton, strings.LibraryTitle);

        ToolTipService.SetToolTip(Back, strings.GoBackTooltip);
        AutomationProperties.SetName(Back, strings.GoBack);

        ToolTipService.SetToolTip(Contents, strings.ContentsTooltip);
        AutomationProperties.SetName(Contents, strings.Contents);

        ToolTipService.SetToolTip(AppearanceButton, strings.Appearance);
        AutomationProperties.SetName(AppearanceButton, strings.Appearance);

        ToolTipService.SetToolTip(Mode, strings.ReadingMode);
        AutomationProperties.SetName(Mode, strings.ReadingMode);
        ScrollMode.Text = strings.ModeScroll;
        PagesMode.Text = strings.ModePages;
        FlyoutScrollPill.Content = strings.ModeScroll;
        FlyoutPagesPill.Content = strings.ModePages;
        ModeText.Text = !_ready ? strings.ReadingMode : _view == "pages" ? strings.ModePages : strings.ModeScroll;

        ToolTipService.SetToolTip(PatchesButton, strings.Patches);
        AutomationProperties.SetName(PatchesButton, strings.Patches);
        ToolTipService.SetToolTip(RulesButton, strings.Rules);
        AutomationProperties.SetName(RulesButton, strings.Rules);
        ToolTipService.SetToolTip(VersionsButton, strings.Versions);
        AutomationProperties.SetName(VersionsButton, strings.Versions);
        ToolTipService.SetToolTip(Conversation, strings.ConversationTooltip);
        AutomationProperties.SetName(Conversation, strings.Conversation);
        ToolTipService.SetToolTip(FindButton, strings.FindInDocumentTooltip);
        AutomationProperties.SetName(FindButton, strings.FindInDocument);
        ToolTipService.SetToolTip(CommandsButton, strings.CommandPaletteTooltip);
        AutomationProperties.SetName(CommandsButton, strings.CommandPalette);
        ToolTipService.SetToolTip(SettingsButton, strings.SettingsTooltip);
        AutomationProperties.SetName(SettingsButton, strings.Settings);

        // Appearance flyout
        AppearanceTitle.Text = strings.Appearance;
        ResetButton.Content = strings.ResetTypography;
        ThemeHeaderLabel.Text = strings.ThemeHeader;
        ThemeLightText.Text = strings.ThemeLight;
        ThemeSepiaText.Text = strings.ThemeSepia;
        ThemeDarkText.Text = strings.ThemeDark;
        ThemeOledText.Text = strings.ThemeOled;

        ModeHeaderLabel.Text = strings.ReadingMode;
        TypefaceHeaderLabel.Text = strings.TypefaceHeader;
        var sample = strings.IsChinese ? "文" : "Ag";
        FontSerifSample.Text = sample;
        FontCharterSample.Text = sample;
        FontSansSample.Text = sample;
        FontKaiSample.Text = sample;
        FontMonoSample.Text = "Ag";
        FontSerifLabel.Text = strings.FontSerif;
        FontCharterLabel.Text = strings.FontCharter;
        FontSansLabel.Text = strings.FontSans;
        FontKaiLabel.Text = strings.FontKai;
        FontMonoLabel.Text = strings.FontMono;

        TextSizeHeaderLabel.Text = strings.TextSizeHeader;
        ToolTipService.SetToolTip(SmallerTextButton, strings.DecreaseTextSize);
        AutomationProperties.SetName(SmallerTextButton, strings.DecreaseTextSize);
        ToolTipService.SetToolTip(LargerTextButton, strings.IncreaseTextSize);
        AutomationProperties.SetName(LargerTextButton, strings.IncreaseTextSize);

        ColumnWidthLabel.Text = strings.ColumnWidthHeader;
        WidthNarrowPill.Content = strings.WidthNarrow;
        WidthStandardPill.Content = strings.WidthStandard;
        WidthWidePill.Content = strings.WidthWide;

        LineSpacingLabel.Text = strings.LineSpacingHeader;
        AlignmentLabel.Text = strings.AlignmentHeader;
        AlignStartPill.Content = strings.AlignStart;
        AlignJustifyPill.Content = strings.AlignJustify;

        ParagraphSpacingLabel.Text = strings.ParagraphSpacingHeader;
        ParaTightItem.Content = strings.ParagraphTight;
        ParaStandardItem.Content = strings.ParagraphStandard;
        ParaWideItem.Content = strings.ParagraphWide;

        LetterSpacingLabel.Text = strings.LetterSpacingHeader;
        LetterNormalItem.Content = strings.LetterNormal;
        LetterRelaxedItem.Content = strings.LetterRelaxed;
        LetterWideItem.Content = strings.LetterWide;

        PageTurnLabel.Text = strings.PageTurnHeader;
        TurnNoneItem.Content = strings.PageTurnNone;
        TurnFadeItem.Content = strings.PageTurnFade;
        TurnSlideItem.Content = strings.PageTurnSlide;
        TurnCoverItem.Content = strings.PageTurnCover;
    }

    internal void Apply(ReadingChrome state, bool hasContents)
    {
        _ready = state.Ready;
        _view = state.View;

        Title.Text = string.IsNullOrEmpty(state.Title) ? _strings.ReaderFallbackTitle : state.Title;
        ToolTipService.SetToolTip(DragRegion, Title.Text);
        Authors.Text = string.Join(", ", state.Authors);
        _hasAuthors = Authors.Text.Length > 0;
        UpdateCompactLayout();

        Back.Visibility = state.CanGoBack ? Visibility.Visible : Visibility.Collapsed;
        Back.IsEnabled = state.CanGoBack;

        Contents.IsEnabled = hasContents;
        ContentsIcon.Glyph = state.IsFileSet ? "\uE8B7" : "\uE8FD";
        var contentsLabel = state.IsFileSet ? _strings.Files : _strings.Contents;
        AutomationProperties.SetName(Contents, contentsLabel);

        Mode.IsEnabled = state.Ready;
        ModeIcon.Glyph = state.View == "pages" ? "\uE736" : "\uE8A5";
        ModeText.Text = !state.Ready ? _strings.ReadingMode : state.View == "pages" ? _strings.ModePages : _strings.ModeScroll;

        _applying = true;
        try
        {
            ScrollMode.IsChecked = state.View == "scroll";
            PagesMode.IsChecked = state.View == "pages";
            FlyoutScrollPill.IsChecked = state.View == "scroll";
            FlyoutPagesPill.IsChecked = state.View == "pages";
            FlyoutScrollPill.IsEnabled = state.Ready;
            FlyoutPagesPill.IsEnabled = state.Ready;
        }
        finally
        {
            _applying = false;
        }

        DetachedButton.Visibility = state.DetachedCount > 0 ? Visibility.Visible : Visibility.Collapsed;
        if (state.DetachedCount > 0)
        {
            DetachedText.Text = _strings.DetachedPatches(state.DetachedCount);
            ToolTipService.SetToolTip(DetachedButton, _strings.DetachedPatchesTooltip(state.DetachedCount));
        }

        PatchesDot.Visibility = state.PatchCount > 0 ? Visibility.Visible : Visibility.Collapsed;

        RulesButton.Visibility = state.ReadOnly ? Visibility.Collapsed : Visibility.Visible;
        RulesCountText.Visibility = !state.ReadOnly && state.RuleCount > 0 ? Visibility.Visible : Visibility.Collapsed;
        RulesCountText.Text = state.RuleCount.ToString();

        Conversation.Visibility = state.ReadOnly ? Visibility.Collapsed : Visibility.Visible;
        Conversation.IsEnabled = state.Ready && !state.ReadOnly;
        Conversation.IsChecked = state.ChatOpen;
    }

    internal void ApplyPreferences(JsonObject snapshot, Brush accentBrush)
    {
        _applying = true;
        try
        {
            string GetChoice(string key) =>
                snapshot[key] is JsonValue stored && stored.TryGetValue<string>(out var choice)
                    ? choice : Defaults[key];

            var activeTheme = GetChoice("theme");
            foreach (var button in ThemeGrid.Children.OfType<Button>())
            {
                var selected = Equals(button.Tag, activeTheme);
                if (button.Content is Border swatchBorder)
                {
                    swatchBorder.BorderThickness = selected ? new Thickness(2) : new Thickness(1);
                    swatchBorder.BorderBrush = selected
                        ? accentBrush
                        : new SolidColorBrush(
                            Equals(button.Tag, "dark") || Equals(button.Tag, "oled")
                                ? Windows.UI.Color.FromArgb(64, 255, 255, 255)
                                : Windows.UI.Color.FromArgb(44, 30, 28, 25));
                }
            }

            var activeFont = GetChoice("fontFamily");
            SyncToggleGroup(FontGrid, activeFont);

            var size = snapshot["textSize"] is JsonValue number && number.TryGetValue<int>(out var pixels)
                ? pixels : 18;
            TextSizeValue.Text = $"{size} px";
            SmallerTextButton.IsEnabled = size > 13;
            LargerTextButton.IsEnabled = size < 30;

            var width = GetChoice("contentWidth");
            var line = GetChoice("lineHeight");
            var align = GetChoice("textAlign");
            var para = GetChoice("paragraphSpacing");
            var letter = GetChoice("letterSpacing");
            var turn = GetChoice("pageTurnAnimation");

            SyncToggleGroup(WidthGroup, width);
            SyncToggleGroup(LineHeightGroup, line);
            SyncToggleGroup(TextAlignGroup, align);

            LibraryPane.SelectTag(ParagraphSpacingBox, para);
            LibraryPane.SelectTag(LetterSpacingBox, letter);
            LibraryPane.SelectTag(PageTurnBox, turn);

            var isDefaultTypography =
                activeFont == "serif"
                && size == 18
                && width == "standard"
                && line == "standard"
                && para == "standard"
                && letter == "normal"
                && align == "start";
            ResetButton.Visibility = isDefaultTypography ? Visibility.Collapsed : Visibility.Visible;
        }
        finally
        {
            _applying = false;
        }
    }

    private static void SyncToggleGroup(Panel container, string value)
    {
        foreach (var toggle in container.Children.OfType<ToggleButton>())
        {
            toggle.IsChecked = Equals(toggle.Tag, value);
        }
    }

    internal void SetContentsOpen(bool isOpen) => Contents.IsChecked = isOpen;

    private void HandleToolbarSizeChanged(object sender, SizeChangedEventArgs args)
    {
        _toolbarWidth = args.NewSize.Width;
        UpdateCompactLayout();
    }

    private void UpdateCompactLayout()
    {
        var compact = _toolbarWidth > 0 && _toolbarWidth < 920;
        var veryCompact = _toolbarWidth > 0 && _toolbarWidth < 770;

        LibraryButtonText.Visibility = compact ? Visibility.Collapsed : Visibility.Visible;
        ModeText.Visibility = compact ? Visibility.Collapsed : Visibility.Visible;
        DetachedText.Visibility = veryCompact ? Visibility.Collapsed : Visibility.Visible;
        Authors.Visibility = _hasAuthors && !veryCompact ? Visibility.Visible : Visibility.Collapsed;
        LeftZone.Spacing = veryCompact ? 1 : 3;
        RightZone.Spacing = veryCompact ? 1 : 3;
        if (_toolbarWidth > 0)
        {
            CenterStack.MaxWidth = Math.Clamp(_toolbarWidth - (compact ? 470 : 620), 72, 420);
        }
    }

    private void ToggleContents(object sender, RoutedEventArgs args) => ContentsRequested?.Invoke();

    private void RunAction(object sender, RoutedEventArgs args)
    {
        if (sender is FrameworkElement { Tag: string type })
        {
            ActionRequested?.Invoke(
                new { type },
                type is "openFind" or "toggleChat" or "openCommandPalette" or "openLibrarySettings");
        }
    }

    private void OpenFolio(object sender, RoutedEventArgs args)
    {
        if (sender is FrameworkElement { Tag: string tab })
        {
            ActionRequested?.Invoke(new { type = "openFolio", tab }, true);
        }
    }

    private void SetMode(object sender, RoutedEventArgs args)
    {
        if (!_applying && sender is RadioMenuFlyoutItem { Tag: string view })
        {
            ActionRequested?.Invoke(new { type = "setView", view }, false);
        }
    }

    private void SetModePill(object sender, RoutedEventArgs args)
    {
        if (sender is ToggleButton { Tag: string view })
        {
            FlyoutScrollPill.IsChecked = view == "scroll";
            FlyoutPagesPill.IsChecked = view == "pages";
            if (!_applying && view != _view)
            {
                ActionRequested?.Invoke(new { type = "setView", view }, false);
            }
        }
    }

    private void SelectThemeSwatch(object sender, RoutedEventArgs args)
    {
        if (!_applying && sender is Button { Tag: string theme })
        {
            PreferenceRequested?.Invoke("theme", theme);
        }
    }

    private void SwatchPointerPressed(object sender, PointerRoutedEventArgs args)
    {
        if (sender is Button { Content: Border swatch })
        {
            swatch.CenterPoint = new Vector3((float)(swatch.ActualWidth / 2), (float)(swatch.ActualHeight / 2), 0f);
            swatch.Scale = new Vector3(0.96f, 0.96f, 1f);
        }
    }

    private void SwatchPointerReleased(object sender, PointerRoutedEventArgs args)
    {
        if (sender is Button { Content: Border swatch })
        {
            swatch.Scale = Vector3.One;
        }
    }

    private void SelectFontPill(object sender, RoutedEventArgs args)
    {
        if (sender is ToggleButton { Tag: string font })
        {
            SyncToggleGroup(FontGrid, font);
            if (!_applying)
            {
                PreferenceRequested?.Invoke("fontFamily", font);
            }
        }
    }

    private void SelectSegmentPreference(object sender, RoutedEventArgs args)
    {
        if (sender is ToggleButton { Tag: string choice, Parent: Panel { Tag: string key } group })
        {
            SyncToggleGroup(group, choice);
            if (!_applying)
            {
                PreferenceRequested?.Invoke(key, choice);
            }
        }
    }

    private void StepTextSize(object sender, RoutedEventArgs args)
    {
        if (sender is Button { Tag: string step } && int.TryParse(step, out var direction))
        {
            ActionRequested?.Invoke(new { type = "stepTextSize", direction }, false);
        }
    }

    private void ResetTypography(object sender, RoutedEventArgs args) =>
        ResetTypographyRequested?.Invoke();

    private void ChangePreference(object sender, SelectionChangedEventArgs args)
    {
        if (!_applying && sender is ComboBox { Tag: string key, SelectedItem: ComboBoxItem { Tag: string value } })
        {
            PreferenceRequested?.Invoke(key, value);
        }
    }
}
