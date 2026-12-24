using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Media;

namespace Margent;

public sealed partial class ReaderToolbar : UserControl
{
    private static readonly IReadOnlyDictionary<string, string> Defaults = new Dictionary<string, string>
    {
        ["theme"] = "light",
        ["accent"] = "system",
        ["agentColor"] = "teal",
        ["fontFamily"] = "serif",
        ["contentWidth"] = "standard",
        ["lineHeight"] = "standard",
        ["paragraphSpacing"] = "standard",
        ["letterSpacing"] = "normal",
        ["textAlign"] = "start",
        ["pageTurnAnimation"] = "none",
        ["insertedBlockStyle"] = "rule",
        ["marginNoteStyle"] = "rule",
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
        AddColors(AccentRow, "system");
        AddColors(AgentColorRow, "match");
    }

    internal UIElement TitleBarDragElement => DragRegion;

    internal event Action<object, bool>? ActionRequested;
    internal event Action<string>? WindowCommandRequested;
    internal event Action<string, string>? PreferenceRequested;
    internal event Action? ResetTypographyRequested;
    internal event Action? ContentsRequested;
    internal event Action? FullScreenRequested;
    internal event Action<bool>? VoiceRequested;
    private bool _voiceActive;
    private bool _fullScreen;
    private bool _readOnly;

    private void ToggleVoice(object sender, RoutedEventArgs args) => VoiceRequested?.Invoke(_voiceActive);

    private void ShowVoiceState(bool active)
    {
        _voiceActive = active;
        var label = active ? _strings.EndVoice : _strings.LiveVoice;
        MoreVoice.Text = label;
        AutomationProperties.SetName(VoiceButton, label);
        ToolTipService.SetToolTip(VoiceButton, label);
    }

    private void ToggleFullScreen(object sender, RoutedEventArgs args) => FullScreenRequested?.Invoke();

    internal void ShowFullScreenState(bool fullScreen)
    {
        _fullScreen = fullScreen;
        var label = fullScreen ? _strings.ExitFullScreen : _strings.EnterFullScreen;
        MoreFullScreen.Text = label;
        FullScreenIcon.Glyph = fullScreen ? "\uE73F" : "\uE740";
        AutomationProperties.SetName(FullScreenButton, label);
        ToolTipService.SetToolTip(FullScreenButton, label);
    }

    internal void SetTitleBarRightInset(double logicalRightInset) =>
        HeaderBar.Padding = new Thickness(10, 0, Math.Max(140, logicalRightInset + 10), 0);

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

        ToolTipService.SetToolTip(MoreTools, strings.MoreActions);
        AutomationProperties.SetName(MoreTools, strings.MoreActions);
        MorePatches.Text = strings.Patches;
        MoreRules.Text = strings.Rules;
        MoreVersions.Text = strings.Versions;
        MoreCommands.Text = strings.CommandPalette;
        MoreSettings.Text = strings.Settings;
        MoreToggleTools.Text = strings.ToggleTools;
        MoreSourceUpdate.Text = strings.CheckDocumentUpdates;
        WindowMenuItems.Populate(MoreMenu, strings, command => WindowCommandRequested?.Invoke(command));
        TwoPage.Content = strings.TwoPage;
        SpreadHint.Text = strings.NeedsLandscape;
        ShowVoiceState(_voiceActive);
        ShowFullScreenState(_fullScreen);

        // Appearance flyout
        AppearanceTitle.Text = strings.Appearance;
        AccentLabel.Text = strings.AccentColor;
        AgentColorLabel.Text = strings.AgentColor;
        foreach (var button in AccentRow.Children.Concat(AgentColorRow.Children).OfType<SegmentPillButton>())
        {
            var label = strings.ColorName((string)button.Tag);
            ToolTipService.SetToolTip(button, label);
            AutomationProperties.SetName(button, label);
        }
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
        InsertedStyleLabel.Text = strings.InsertedBlocks;
        MarginStyleLabel.Text = strings.MarginNotes;
        InsertedRule.Content = MarginRule.Content = strings.StyleRule;
        InsertedSheet.Content = strings.StyleSheet;
        InsertedIndented.Content = strings.StyleIndented;
        MarginCard.Content = strings.StyleCard;
        MarginPlain.Content = strings.StylePlain;
        TurnNoneItem.Content = strings.PageTurnNone;
        TurnFadeItem.Content = strings.PageTurnFade;
        TurnSlideItem.Content = strings.PageTurnSlide;
        TurnCoverItem.Content = strings.PageTurnCover;
    }

    internal void Apply(ReadingChrome state, ReadingOutline outline)
    {
        _view = state.View;
        _ready = state.Ready;
        if (_voiceActive != state.VoiceActive) ShowVoiceState(state.VoiceActive);

        var document = string.IsNullOrEmpty(state.Title) ? _strings.ReaderFallbackTitle : state.Title;
        var chapter = outline.Count > 1 ? outline.Location : null;
        Title.Text = chapter?.Title ?? document;
        var location = chapter is null ? document :
            $"{document} · {chapter.Path ?? chapter.Title} · {outline.ActiveIndex + 1} / {outline.Count}";
        ToolTipService.SetToolTip(LocationButton, location);
        LocationButton.IsEnabled = outline.Count > 0;
        Authors.Text = chapter is null ? string.Join(", ", state.Authors) : document;
        _hasAuthors = Authors.Text.Length > 0;
        _readOnly = state.ReadOnly;
        MoreSourceUpdate.IsEnabled = state.Ready;
        UpdateCompactLayout();

        Back.Visibility = state.CanGoBack ? Visibility.Visible : Visibility.Collapsed;
        Back.IsEnabled = state.CanGoBack;

        Contents.IsEnabled = outline.Count > 0;
        ContentsIcon.Glyph = state.IsFileSet ? "\uE8B7" : "\uE8FD";
        var contentsLabel = state.IsFileSet ? _strings.Files : _strings.Contents;
        AutomationProperties.SetName(LocationButton, $"{contentsLabel} · {Title.Text}");
        AutomationProperties.SetName(Contents, contentsLabel);
        ToolTipService.SetToolTip(Contents, state.IsFileSet ? contentsLabel : _strings.ContentsTooltip);

        Mode.IsEnabled = state.Ready;
        PageTurnRow.Visibility = state.View == "pages" ? Visibility.Visible : Visibility.Collapsed;
        SpreadRow.Visibility = PageTurnRow.Visibility;
        TwoPage.IsEnabled = state.CanSpread;
        TwoPage.IsChecked = state.CanSpread && state.TwoPage;
        SpreadHint.Visibility = state.CanSpread ? Visibility.Collapsed : Visibility.Visible;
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

        MorePatches.Text = state.PatchCount > 0 ? $"{_strings.Patches} ({state.PatchCount})" : _strings.Patches;
        MoreRules.Text = state.RuleCount > 0 ? $"{_strings.Rules} ({state.RuleCount})" : _strings.Rules;
        PatchesDot.Visibility = state.PatchCount > 0 ? Visibility.Visible : Visibility.Collapsed;

        RulesButton.Visibility = state.ReadOnly ? Visibility.Collapsed : Visibility.Visible;
        RulesCountText.Visibility = !state.ReadOnly && state.RuleCount > 0 ? Visibility.Visible : Visibility.Collapsed;
        RulesCountText.Text = state.RuleCount.ToString();

        Conversation.Visibility = state.ReadOnly ? Visibility.Collapsed : Visibility.Visible;
        Conversation.IsEnabled = state.Ready && !state.ReadOnly;
        Conversation.IsChecked = state.ChatOpen;
    }

    private void AddColors(StackPanel row, string first)
    {
        foreach (var value in new[] { first, "teal", "cobalt", "forest", "indigo", "plum", "graphite" })
        {
            var swatch = new SegmentPillButton
            {
                Tag = value,
                Style = (Style)Application.Current.Resources["MargentToolbarToggleButtonStyle"],
                Width = 36, Height = 36, Padding = new Thickness(3), CornerRadius = new CornerRadius(8),
                Content = new Border
                {
                    Width = 24, Height = 24, CornerRadius = new CornerRadius(12),
                    Child = new FontIcon { Glyph = "\uE73E", FontSize = 12 },
                },
            };
            swatch.Click += SelectSegmentPreference;
            row.Children.Add(swatch);
        }
    }

    private static void SyncColors(StackPanel row, string selected, string theme, string accent, JsonObject system)
    {
        var light = WindowsPalette.ParseHex(system["light"]!.GetValue<string>());
        var dark = WindowsPalette.ParseHex(system["dark"]!.GetValue<string>());
        foreach (var button in row.Children.OfType<SegmentPillButton>())
        {
            var value = (string)button.Tag;
            var palette = WindowsPalette.Resolve(theme, value == "match" ? accent : value, light, dark);
            var circle = (Border)button.Content;
            circle.Background = new SolidColorBrush(palette.Accent);
            var check = (FontIcon)circle.Child;
            check.Foreground = new SolidColorBrush(palette.AccentForeground);
            check.Visibility = selected == value ? Visibility.Visible : Visibility.Collapsed;
            button.IsChecked = selected == value;
        }
    }

    internal void ApplyPreferences(JsonObject snapshot)
    {
        _applying = true;
        try
        {
            string GetChoice(string key) =>
                snapshot[key] is JsonValue stored && stored.TryGetValue<string>(out var choice)
                    ? choice : Defaults[key];

            SyncToggleGroup(ThemeGrid, GetChoice("theme"));
            if (snapshot["systemAccent"] is JsonObject system)
            {
                var theme = GetChoice("theme");
                var accent = GetChoice("accent");
                SyncColors(AccentRow, accent, theme, accent, system);
                SyncColors(AgentColorRow, GetChoice("agentColor"), theme, accent, system);
            }

            var activeFont = GetChoice("fontFamily");
            SyncToggleGroup(FontGrid, activeFont);

            var size = snapshot["textSize"] is JsonValue number && number.TryGetValue<int>(out var pixels)
                ? pixels : 18;
            TextSizeValue.Text = $"{size} px";
            SmallerTextButton.IsEnabled = size > 14;
            LargerTextButton.IsEnabled = size < 32;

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
            LibraryPane.SelectTag(InsertedStyleBox, GetChoice("insertedBlockStyle"));
            LibraryPane.SelectTag(MarginStyleBox, GetChoice("marginNoteStyle"));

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
        var compact = _toolbarWidth > 0 && _toolbarWidth < 1000;
        var veryCompact = _toolbarWidth > 0 && _toolbarWidth < 770;

        FolioGroup.Visibility = ToolsGroup.Visibility = compact ? Visibility.Collapsed : Visibility.Visible;
        var overflow = compact ? Visibility.Visible : Visibility.Collapsed;
        MorePatches.Visibility = MoreVersions.Visibility = MoreFolioDivider.Visibility = overflow;
        MoreRules.Visibility = _readOnly ? Visibility.Collapsed : overflow;
        MoreVoice.Visibility = MoreFullScreen.Visibility = MoreCommands.Visibility = overflow;
        MoreSettings.Visibility = MoreToolsDivider.Visibility = overflow;
        Mode.Visibility = veryCompact ? Visibility.Collapsed : Visibility.Visible;
        LibraryButtonText.Visibility = compact ? Visibility.Collapsed : Visibility.Visible;
        ModeText.Visibility = compact ? Visibility.Collapsed : Visibility.Visible;
        DetachedText.Visibility = _toolbarWidth < 1100 ? Visibility.Collapsed : Visibility.Visible;
        Authors.Visibility = _hasAuthors && !veryCompact ? Visibility.Visible : Visibility.Collapsed;
        LeftZone.Spacing = veryCompact ? 1 : 3;
        RightZone.Spacing = veryCompact ? 1 : 3;
        if (_toolbarWidth > 0)
        {
            CenterStack.MaxWidth = Math.Clamp(_toolbarWidth - (compact ? 470 : 700), 72, 420);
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
            ActionRequested?.Invoke(new { type = "setView", view }, false);
        }
    }

    private void SelectThemeSwatch(object sender, RoutedEventArgs args)
    {
        if (sender is ToggleButton { IsChecked: false, Tag: string theme })
        {
            PreferenceRequested?.Invoke("theme", theme);
        }
    }

    private void SelectFontPill(object sender, RoutedEventArgs args)
    {
        if (sender is ToggleButton { IsChecked: false, Tag: string font })
        {
            PreferenceRequested?.Invoke("fontFamily", font);
        }
    }

    private void SelectSegmentPreference(object sender, RoutedEventArgs args)
    {
        if (sender is ToggleButton { IsChecked: false, Tag: string choice, Parent: Panel { Tag: string key } })
        {
            PreferenceRequested?.Invoke(key, choice);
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
