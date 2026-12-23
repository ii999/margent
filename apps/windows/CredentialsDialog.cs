using System.Globalization;
using Windows.UI;
using Microsoft.UI;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;

namespace Margent;

internal sealed class CredentialsDialog
{
    private const string NewEndpointToken = "endpoint";

    private static readonly OfferedProvider[] FallbackProviders =
    [
        new("anthropic", "Anthropic"),
        new("openai", "OpenAI"),
        new("google", "Google"),
    ];

    private sealed record EndpointPreset(string Label, string Name, string BaseUrl, string ModelId, int Context, int MaxOut, string DefaultLocalKey = "");

    private static readonly EndpointPreset[] Presets =
    [
        new("DeepSeek", "DeepSeek", "https://api.deepseek.com/v1", "deepseek-chat", 128_000, 8_192),
        new("OpenRouter", "OpenRouter", "https://openrouter.ai/api/v1", "openai/gpt-4.1-mini", 128_000, 8_192),
        new("SiliconFlow", "SiliconFlow", "https://api.siliconflow.cn/v1", "deepseek-ai/DeepSeek-V3", 128_000, 8_192),
        new("Ollama", "Ollama (Local)", "http://127.0.0.1:11434/v1", "qwen2.5:14b", 32_768, 4_096, "ollama"),
        new("LM Studio", "LM Studio (Local)", "http://127.0.0.1:1234/v1", "local-model", 32_768, 4_096, "lm-studio"),
    ];

    private readonly XamlRoot _xamlRoot;
    private readonly Func<ElementTheme> _theme;
    private readonly Func<bool> _highContrast;
    private readonly Func<WindowsStrings> _strings;
    private readonly ModelCredentialsStore _store;
    private readonly Func<IReadOnlyList<OfferedProvider>> _providers;
    private readonly Func<Task> _onChanged;
    private bool _isOpen;

    public CredentialsDialog(
        XamlRoot xamlRoot,
        Func<ElementTheme> theme,
        Func<bool> highContrast,
        Func<WindowsStrings> strings,
        ModelCredentialsStore store,
        Func<IReadOnlyList<OfferedProvider>> providers,
        Func<Task> onChanged)
    {
        _xamlRoot = xamlRoot;
        _theme = theme;
        _highContrast = highContrast;
        _strings = strings;
        _store = store;
        _providers = providers;
        _onChanged = onChanged;
    }

    public async Task ShowAsync(string? target)
    {
        if (_isOpen)
        {
            return;
        }
        _isOpen = true;
        try
        {
            var offered = _providers();
            if (offered.Count == 0)
            {
                offered = FallbackProviders;
            }

            if (string.IsNullOrWhiteSpace(target))
            {
                await ShowManagerLoopAsync(offered);
            }
            else if (target == NewEndpointToken)
            {
                await ShowEndpointEditorAsync(existing: null);
            }
            else if (ModelEndpoint.IsValidId(target))
            {
                var endpoint = _store.GetEndpoints().FirstOrDefault(e => e.Id == target);
                await ShowEndpointEditorAsync(endpoint);
            }
            else if (offered.FirstOrDefault(p => p.Id == target) is { } builtIn)
            {
                await ShowBuiltInKeyDialogAsync(builtIn);
            }
            else
            {
                await ShowManagerLoopAsync(offered);
            }
        }
        finally
        {
            _isOpen = false;
        }
    }

    private async Task ShowManagerLoopAsync(IReadOnlyList<OfferedProvider> offered)
    {
        while (true)
        {
            var s = _strings();
            Func<Task>? nextModalAction = null;
            ContentDialog? dialog = null;

            var root = new StackPanel
            {
                Spacing = 14,
                MinWidth = 340,
                MaxWidth = 468,
                HorizontalAlignment = HorizontalAlignment.Stretch,
                Padding = new Thickness(0, 0, 10, 2),
            };
            root.Children.Add(new TextBlock
            {
                Text = s.ProvidersDialogSubtitle,
                TextWrapping = TextWrapping.Wrap,
                FontSize = 12.5,
                Opacity = 0.78,
            });

            // Built-in providers section
            root.Children.Add(SectionHeader(s.BuiltInProvidersHeader));
            var builtInCard = CardContainer();
            var builtInStack = new StackPanel();
            var providers = offered.Concat(_store.GetRetiredProviders(offered)).ToArray();
            for (var i = 0; i < providers.Length; i++)
            {
                var provider = providers[i];
                var retired = i >= offered.Count;
                if (i > 0)
                {
                    builtInStack.Children.Add(RowDivider());
                }
                var hasKey = retired || _store.HasBuiltInCredential(provider.Id);
                var row = new Grid { Padding = new Thickness(14, 10, 14, 10), ColumnSpacing = 10 };
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

                var info = new StackPanel { Spacing = 2, VerticalAlignment = VerticalAlignment.Center };
                var titleLine = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
                titleLine.Children.Add(StatusDot(hasKey));
                titleLine.Children.Add(new TextBlock
                {
                    Text = provider.Name,
                    FontSize = 13.5,
                    FontWeight = FontWeights.SemiBold,
                    VerticalAlignment = VerticalAlignment.Center,
                });
                info.Children.Add(titleLine);
                info.Children.Add(new TextBlock
                {
                    Text = retired ? s.RetiredProvider : hasKey ? s.HasApiKey : s.NoApiKey,
                    TextWrapping = TextWrapping.Wrap,
                    FontSize = 12,
                    Opacity = hasKey ? 0.9 : 0.65,
                    Margin = new Thickness(16, 0, 0, 0),
                });
                row.Children.Add(info);

                var actions = new StackPanel
                {
                    Orientation = Orientation.Horizontal,
                    Spacing = 6,
                    VerticalAlignment = VerticalAlignment.Center,
                };
                var configureBtn = new Button
                {
                    Content = hasKey ? s.UpdateKeyButton : s.AddKeyButton,
                    CornerRadius = new CornerRadius(6),
                    Padding = new Thickness(10, 4, 10, 4),
                    FontSize = 12.5,
                };
                configureBtn.Click += (_, _) =>
                {
                    nextModalAction = () => ShowBuiltInKeyDialogAsync(provider);
                    dialog?.Hide();
                };
                if (!retired)
                {
                    actions.Children.Add(configureBtn);
                }

                if (hasKey)
                {
                    var removeBtn = new Button
                    {
                        Content = s.RemoveButton,
                        CornerRadius = new CornerRadius(6),
                        Padding = new Thickness(10, 4, 10, 4),
                        FontSize = 12.5,
                        Background = new SolidColorBrush(Colors.Transparent),
                    };
                    removeBtn.Click += (_, _) =>
                    {
                        nextModalAction = () => ApplyAsync(() => _store.RemoveBuiltInKey(provider.Id));
                        dialog?.Hide();
                    };
                    actions.Children.Add(removeBtn);
                }

                Grid.SetColumn(actions, 1);
                row.Children.Add(actions);
                builtInStack.Children.Add(row);
            }
            builtInCard.Child = builtInStack;
            root.Children.Add(builtInCard);

            // Custom OpenAI-compatible endpoints section
            var endpointsHeaderGrid = new Grid();
            endpointsHeaderGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            endpointsHeaderGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            endpointsHeaderGrid.Children.Add(SectionHeader(s.CustomEndpointsHeader));

            var addEndpointBtn = new Button
            {
                Content = s.AddEndpointButton,
                CornerRadius = new CornerRadius(6),
                Padding = new Thickness(10, 4, 10, 4),
                FontSize = 12,
            };
            addEndpointBtn.Click += (_, _) =>
            {
                nextModalAction = () => ShowEndpointEditorAsync(existing: null);
                dialog?.Hide();
            };
            Grid.SetColumn(addEndpointBtn, 1);
            endpointsHeaderGrid.Children.Add(addEndpointBtn);
            root.Children.Add(endpointsHeaderGrid);

            var endpoints = _store.GetEndpoints();
            var endpointsCard = CardContainer();
            if (endpoints.Count == 0)
            {
                endpointsCard.Padding = new Thickness(16, 14, 16, 14);
                endpointsCard.Child = new TextBlock
                {
                    Text = s.NoCustomEndpoints,
                    TextWrapping = TextWrapping.Wrap,
                    FontSize = 12.5,
                    Opacity = 0.7,
                };
            }
            else
            {
                var epStack = new StackPanel();
                for (var i = 0; i < endpoints.Count; i++)
                {
                    var ep = endpoints[i];
                    if (i > 0)
                    {
                        epStack.Children.Add(RowDivider());
                    }
                    var hasKey = _store.HasEndpointCredential(ep.Id);
                    var needsConsent = _store.NeedsEndpointAgreement(ep);

                    var row = new Grid { Padding = new Thickness(14, 10, 14, 10), ColumnSpacing = 10 };
                    row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                    row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

                    var info = new StackPanel { Spacing = 2, VerticalAlignment = VerticalAlignment.Center };
                    var titleLine = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
                    titleLine.Children.Add(StatusDot(hasKey && !needsConsent, warning: needsConsent));
                    titleLine.Children.Add(new TextBlock
                    {
                        Text = ep.Name,
                        FontSize = 13.5,
                        FontWeight = FontWeights.SemiBold,
                    });
                    titleLine.Children.Add(new TextBlock
                    {
                        Text = $"· {s.EndpointModelsSummary(ep.Models.Length)}",
                        FontSize = 12,
                        Opacity = 0.68,
                        VerticalAlignment = VerticalAlignment.Center,
                    });
                    info.Children.Add(titleLine);

                    var statusSuffix = needsConsent
                        ? $" · {s.EndpointNeedsConsent}"
                        : hasKey ? "" : $" · {s.NoApiKey}";
                    info.Children.Add(new TextBlock
                    {
                        Text = ep.BaseUrl + statusSuffix,
                        FontSize = 11.5,
                        Opacity = 0.68,
                        TextTrimming = TextTrimming.CharacterEllipsis,
                        Margin = new Thickness(16, 0, 0, 0),
                    });
                    row.Children.Add(info);

                    var actions = new StackPanel
                    {
                        Orientation = Orientation.Horizontal,
                        Spacing = 6,
                        VerticalAlignment = VerticalAlignment.Center,
                    };
                    var editBtn = new Button
                    {
                        Content = s.EditButton,
                        CornerRadius = new CornerRadius(6),
                        Padding = new Thickness(10, 4, 10, 4),
                        FontSize = 12.5,
                    };
                    editBtn.Click += (_, _) =>
                    {
                        nextModalAction = () => ShowEndpointEditorAsync(ep);
                        dialog?.Hide();
                    };
                    actions.Children.Add(editBtn);

                    var removeBtn = new Button
                    {
                        Content = s.RemoveButton,
                        CornerRadius = new CornerRadius(6),
                        Padding = new Thickness(10, 4, 10, 4),
                        FontSize = 12.5,
                        Background = new SolidColorBrush(Colors.Transparent),
                    };
                    removeBtn.Click += (_, _) =>
                    {
                        nextModalAction = () => ApplyAsync(() => _store.RemoveEndpoint(ep.Id));
                        dialog?.Hide();
                    };
                    actions.Children.Add(removeBtn);

                    Grid.SetColumn(actions, 1);
                    row.Children.Add(actions);
                    epStack.Children.Add(row);
                }
                endpointsCard.Child = epStack;
            }
            root.Children.Add(endpointsCard);

            var scroll = new ScrollViewer
            {
                MaxHeight = 500,
                VerticalScrollBarVisibility = ScrollBarVisibility.Hidden,
                Content = root,
            };

            dialog = new ContentDialog
            {
                XamlRoot = _xamlRoot,
                Title = s.ProvidersDialogTitle,
                Content = SlimScrollBar.Wrap(scroll),
                CloseButtonText = s.DoneButton,
                DefaultButton = ContentDialogButton.Close,
            };
            WindowsPalette.StyleDialog(dialog, _theme(), _highContrast());

            await dialog.ShowAsync();
            if (nextModalAction is not null)
            {
                await nextModalAction();
                continue;
            }
            break;
        }
    }

    private async Task ShowBuiltInKeyDialogAsync(OfferedProvider provider)
    {
        var s = _strings();
        var hasExisting = _store.HasBuiltInCredential(provider.Id);
        var needsAgreement = _store.NeedsBuiltInAgreement(provider.Id);

        var body = new StackPanel
        {
            Spacing = 14,
            MinWidth = 340,
            MaxWidth = 448,
            HorizontalAlignment = HorizontalAlignment.Stretch,
        };

        if (s.ProviderRisk(provider.Id) is { } warning)
        {
            body.Children.Add(BuildNoticeCard(s.ProviderRiskTitle, warning));
        }
        if (needsAgreement)
        {
            body.Children.Add(BuildNoticeCard(s.NoticeTitle(provider.Name), s.NoticeBody(provider.Name)));
        }

        var passwordBox = new PasswordBox
        {
            Header = s.ApiKeyHeader,
            PlaceholderText = s.ApiKeyPlaceholder,
            CornerRadius = new CornerRadius(6),
            IsPasswordRevealButtonEnabled = true,
        };
        AutomationProperties.SetName(passwordBox, s.ApiKeyHeader);
        body.Children.Add(passwordBox);

        var errorText = new TextBlock
        {
            Foreground = new SolidColorBrush(Color.FromArgb(255, 196, 68, 28)),
            FontSize = 12,
            TextWrapping = TextWrapping.Wrap,
            Visibility = Visibility.Collapsed,
        };
        body.Children.Add(errorText);

        var dialog = new ContentDialog
        {
            XamlRoot = _xamlRoot,
            Title = s.AddKeyForTitle(provider.Name),
            Content = body,
            PrimaryButtonText = needsAgreement ? s.AgreeAndSaveKeyButton : s.SaveKeyButton,
            SecondaryButtonText = hasExisting ? s.RemoveKeyButton : "",
            CloseButtonText = s.Cancel,
            DefaultButton = ContentDialogButton.Primary,
            IsPrimaryButtonEnabled = false,
        };
        WindowsPalette.StyleDialog(dialog, _theme(), _highContrast());

        passwordBox.PasswordChanged += (_, _) =>
        {
            var len = passwordBox.Password.Trim().Length;
            dialog.IsPrimaryButtonEnabled = len > 0 && len <= ModelCredentialsStore.MaximumKeyLength;
        };

        var result = await dialog.ShowAsync();
        if (result == ContentDialogResult.Primary)
        {
            await ApplyAsync(() => _store.SaveBuiltInKey(provider.Id, passwordBox.Password));
        }
        else if (result == ContentDialogResult.Secondary && hasExisting)
        {
            await ApplyAsync(() => _store.RemoveBuiltInKey(provider.Id));
        }
    }

    private sealed class ModelRowInputs
    {
        public required Grid RowElement { get; init; }
        public required TextBox IdBox { get; init; }
        public required TextBox ContextBox { get; init; }
        public required TextBox MaxOutBox { get; init; }
        public required Button RemoveButton { get; init; }
    }

    private async Task ShowEndpointEditorAsync(ModelEndpoint? existing)
    {
        var s = _strings();
        var endpointId = existing?.Id ?? ModelEndpoint.NewId();
        var hasStoredKey = existing is not null && _store.HasEndpointCredential(existing.Id);

        var root = new StackPanel
        {
            Spacing = 12,
            MinWidth = 340,
            MaxWidth = 468,
            HorizontalAlignment = HorizontalAlignment.Stretch,
            Padding = new Thickness(0, 0, 10, 2),
        };

        var nameBox = new TextBox
        {
            Header = s.EndpointNameHeader,
            PlaceholderText = s.EndpointNamePlaceholder,
            Text = existing?.Name ?? "",
            CornerRadius = new CornerRadius(6),
        };
        var urlBox = new TextBox
        {
            Header = s.EndpointBaseUrlHeader,
            PlaceholderText = "https://api.example.com/v1",
            Text = existing?.BaseUrl ?? "",
            CornerRadius = new CornerRadius(6),
        };
        var urlHelp = new TextBlock
        {
            Text = s.EndpointBaseUrlHelp,
            FontSize = 11.5,
            Opacity = 0.7,
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, -6, 0, 0),
        };
        var unencryptedWarn = new TextBlock
        {
            Text = s.EndpointUnencryptedWarning,
            FontSize = 12,
            Foreground = new SolidColorBrush(Color.FromArgb(255, 198, 125, 10)),
            TextWrapping = TextWrapping.Wrap,
            Visibility = Visibility.Collapsed,
        };
        var keyBox = new PasswordBox
        {
            Header = s.ApiKeyHeader,
            PlaceholderText = hasStoredKey ? s.EndpointKeyKeepPlaceholder : s.ApiKeyPlaceholder,
            CornerRadius = new CornerRadius(6),
            IsPasswordRevealButtonEnabled = true,
        };
        var localKeyHint = new TextBlock
        {
            Text = s.EndpointKeyLocalHint,
            FontSize = 11.5,
            Opacity = 0.7,
            TextWrapping = TextWrapping.Wrap,
            Margin = new Thickness(0, -6, 0, 0),
        };

        var modelsStack = new StackPanel { Spacing = 6 };
        var modelRows = new List<ModelRowInputs>();

        // Quick preset buttons when creating a new endpoint
        if (existing is null)
        {
            var presetSection = new StackPanel { Spacing = 6 };
            presetSection.Children.Add(new TextBlock
            {
                Text = s.QuickPresetsLabel,
                FontSize = 12,
                Opacity = 0.72,
            });
            var presetGrid = new StackPanel { Spacing = 6 };
            StackPanel? currentRow = null;
            for (var index = 0; index < Presets.Length; index++)
            {
                if (index % 3 == 0)
                {
                    currentRow = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 6 };
                    presetGrid.Children.Add(currentRow);
                }
                var preset = Presets[index];
                var chip = new Button
                {
                    Content = preset.Label,
                    Padding = new Thickness(10, 4, 10, 4),
                    CornerRadius = new CornerRadius(6),
                    FontSize = 12,
                };
                chip.Click += (_, _) =>
                {
                    nameBox.Text = preset.Name;
                    urlBox.Text = preset.BaseUrl;
                    if (modelRows.Count > 0)
                    {
                        modelRows[0].IdBox.Text = preset.ModelId;
                        modelRows[0].ContextBox.Text = preset.Context.ToString(CultureInfo.InvariantCulture);
                        modelRows[0].MaxOutBox.Text = preset.MaxOut.ToString(CultureInfo.InvariantCulture);
                    }
                    if (!string.IsNullOrEmpty(preset.DefaultLocalKey) && string.IsNullOrWhiteSpace(keyBox.Password))
                    {
                        keyBox.Password = preset.DefaultLocalKey;
                    }
                };
                currentRow!.Children.Add(chip);
            }
            presetSection.Children.Add(presetGrid);
            root.Children.Add(presetSection);
        }

        root.Children.Add(nameBox);
        root.Children.Add(urlBox);
        root.Children.Add(urlHelp);
        root.Children.Add(unencryptedWarn);
        root.Children.Add(keyBox);
        root.Children.Add(localKeyHint);

        // Models table header
        root.Children.Add(SectionHeader(s.EndpointModelsHeader));
        var colHeader = new Grid { ColumnSpacing = 6 };
        colHeader.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        colHeader.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(90) });
        colHeader.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(82) });
        colHeader.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(30) });

        var h1 = new TextBlock { Text = s.ModelIdHeader, FontSize = 11.5, Opacity = 0.7, TextTrimming = TextTrimming.CharacterEllipsis };
        var h2 = new TextBlock { Text = s.ContextWindowHeader, FontSize = 11.5, Opacity = 0.7, TextTrimming = TextTrimming.CharacterEllipsis };
        var h3 = new TextBlock { Text = s.MaxTokensHeader, FontSize = 11.5, Opacity = 0.7, TextTrimming = TextTrimming.CharacterEllipsis };
        Grid.SetColumn(h2, 1);
        Grid.SetColumn(h3, 2);
        colHeader.Children.Add(h1);
        colHeader.Children.Add(h2);
        colHeader.Children.Add(h3);
        root.Children.Add(colHeader);
        root.Children.Add(modelsStack);

        var addModelBtn = new Button
        {
            Content = s.AddModelRowButton,
            Padding = new Thickness(10, 4, 10, 4),
            CornerRadius = new CornerRadius(6),
            FontSize = 12,
        };
        root.Children.Add(addModelBtn);

        var validationText = new TextBlock
        {
            Text = s.ValidationEndpointError,
            FontSize = 12,
            Foreground = new SolidColorBrush(Color.FromArgb(255, 196, 68, 28)),
            TextWrapping = TextWrapping.Wrap,
            Visibility = Visibility.Collapsed,
        };
        root.Children.Add(validationText);

        var noticeContainer = new ContentControl { HorizontalContentAlignment = HorizontalAlignment.Stretch };
        root.Children.Add(noticeContainer);

        var scroll = new ScrollViewer
        {
            MaxHeight = 520,
            VerticalScrollBarVisibility = ScrollBarVisibility.Hidden,
            Content = root,
        };

        var dialog = new ContentDialog
        {
            XamlRoot = _xamlRoot,
            Title = existing is null ? s.AddEndpointTitle : s.EditEndpointTitle(existing.Name),
            Content = SlimScrollBar.Wrap(scroll),
            PrimaryButtonText = s.SaveEndpointButton,
            SecondaryButtonText = existing is not null ? s.DeleteEndpointButton : "",
            CloseButtonText = s.Cancel,
            DefaultButton = ContentDialogButton.Primary,
            IsPrimaryButtonEnabled = false,
        };
        WindowsPalette.StyleDialog(dialog, _theme(), _highContrast());

        ModelEndpoint BuildDraft()
        {
            var parsedModels = modelRows.Select(row =>
            {
                var ctx = int.TryParse(row.ContextBox.Text.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var c) ? c : 0;
                var max = int.TryParse(row.MaxOutBox.Text.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out var m) ? m : 0;
                return new EndpointModel(row.IdBox.Text.Trim(), ctx, max);
            }).ToArray();
            return new ModelEndpoint(endpointId, nameBox.Text, urlBox.Text.Trim(), parsedModels);
        }

        bool Revalidate()
        {
            var draft = BuildDraft();
            unencryptedWarn.Visibility = draft.IsUnencryptedRemote ? Visibility.Visible : Visibility.Collapsed;

            var problems = draft.Problems();
            var trimmedKey = keyBox.Password.Trim();
            var originChanged = existing is not null && !string.Equals(existing.Origin, draft.Origin, StringComparison.Ordinal);
            var keyMissing = trimmedKey.Length == 0 && (!hasStoredKey || originChanged);
            var keyTooLong = trimmedKey.Length > ModelCredentialsStore.MaximumKeyLength;
            var valid = problems.Count == 0 && !keyMissing && !keyTooLong;

            var needsConsent = problems.Count == 0 && _store.NeedsEndpointAgreement(draft);
            if (needsConsent)
            {
                var targetLabel = s.EndpointNoticeTarget(draft.Name.Trim(), draft.Host);
                noticeContainer.Content = BuildNoticeCard(s.NoticeTitle(targetLabel), s.NoticeBody(targetLabel));
                dialog.PrimaryButtonText = s.AgreeAndSaveEndpointButton;
            }
            else
            {
                noticeContainer.Content = null;
                dialog.PrimaryButtonText = s.SaveEndpointButton;
            }

            var hasUserTyped = nameBox.Text.Length > 0 || urlBox.Text.Length > 0;
            validationText.Visibility = !valid && hasUserTyped ? Visibility.Visible : Visibility.Collapsed;
            dialog.IsPrimaryButtonEnabled = valid;
            addModelBtn.IsEnabled = modelRows.Count < 50;
            foreach (var row in modelRows)
            {
                row.RemoveButton.IsEnabled = modelRows.Count > 1;
            }
            return needsConsent;
        }

        void AddModelRow(string id, int contextWindow, int maxTokens)
        {
            var grid = new Grid { ColumnSpacing = 6 };
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(90) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(82) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(30) });

            var idBox = new TextBox
            {
                PlaceholderText = "gpt-4.1 / deepseek-chat",
                Text = id,
                CornerRadius = new CornerRadius(6),
            };
            var ctxBox = new TextBox
            {
                Text = contextWindow.ToString(CultureInfo.InvariantCulture),
                CornerRadius = new CornerRadius(6),
            };
            var maxBox = new TextBox
            {
                Text = maxTokens.ToString(CultureInfo.InvariantCulture),
                CornerRadius = new CornerRadius(6),
            };
            var removeBtn = new Button
            {
                Width = 30,
                Height = 30,
                Padding = new Thickness(0),
                CornerRadius = new CornerRadius(6),
                Background = new SolidColorBrush(Colors.Transparent),
                BorderThickness = new Thickness(0),
                Content = new FontIcon { Glyph = "\uE711", FontSize = 11 },
            };

            Grid.SetColumn(ctxBox, 1);
            Grid.SetColumn(maxBox, 2);
            Grid.SetColumn(removeBtn, 3);
            grid.Children.Add(idBox);
            grid.Children.Add(ctxBox);
            grid.Children.Add(maxBox);
            grid.Children.Add(removeBtn);

            var entry = new ModelRowInputs
            {
                RowElement = grid,
                IdBox = idBox,
                ContextBox = ctxBox,
                MaxOutBox = maxBox,
                RemoveButton = removeBtn,
            };
            idBox.TextChanged += (_, _) => Revalidate();
            ctxBox.TextChanged += (_, _) => Revalidate();
            maxBox.TextChanged += (_, _) => Revalidate();
            removeBtn.Click += (_, _) =>
            {
                if (modelRows.Count <= 1)
                {
                    return;
                }
                modelRows.Remove(entry);
                modelsStack.Children.Remove(grid);
                _ = Revalidate();
            };

            modelRows.Add(entry);
            modelsStack.Children.Add(grid);
            _ = Revalidate();
        }

        if (existing is { Models.Length: > 0 })
        {
            foreach (var model in existing.Models)
            {
                AddModelRow(model.Id, model.ContextWindow, model.MaxTokens);
            }
        }
        else
        {
            AddModelRow("", ModelEndpoint.DefaultContextWindow, ModelEndpoint.DefaultMaxTokens);
        }

        addModelBtn.Click += (_, _) =>
        {
            if (modelRows.Count < 50)
            {
                AddModelRow("", ModelEndpoint.DefaultContextWindow, ModelEndpoint.DefaultMaxTokens);
            }
        };
        nameBox.TextChanged += (_, _) => Revalidate();
        urlBox.TextChanged += (_, _) => Revalidate();
        keyBox.PasswordChanged += (_, _) => Revalidate();
        _ = Revalidate();

        var result = await dialog.ShowAsync();
        if (result == ContentDialogResult.Primary)
        {
            var finalDraft = BuildDraft();
            var keyToSave = string.IsNullOrWhiteSpace(keyBox.Password) ? null : keyBox.Password.Trim();
            // The primary button reads "Agree & save" whenever the origin still needs consent.
            await ApplyAsync(() => _store.SaveEndpoint(finalDraft, keyToSave, agreeing: true));
        }
        else if (result == ContentDialogResult.Secondary && existing is not null)
        {
            await ApplyAsync(() => _store.RemoveEndpoint(existing.Id));
        }
    }

    /// <summary>
    /// Applies a credential store change and pushes the result to the running service. A refused
    /// change is shown to the reader in its own dialog instead of closing as though it succeeded.
    /// </summary>
    private async Task ApplyAsync(Action change)
    {
        try
        {
            change();
        }
        catch (Exception error) when (error is ArgumentException or InvalidOperationException
            or IOException or UnauthorizedAccessException)
        {
            System.Diagnostics.Trace.WriteLine(error.Message, "Margent credentials");
            await ShowFailureAsync(error.Message);
            return;
        }
        await _onChanged();
    }

    private async Task ShowFailureAsync(string detail)
    {
        var s = _strings();
        var dialog = new ContentDialog
        {
            XamlRoot = _xamlRoot,
            Title = s.CredentialsChangeFailed,
            Content = new TextBlock { Text = detail, TextWrapping = TextWrapping.Wrap, MaxWidth = 420 },
            CloseButtonText = s.Close,
            DefaultButton = ContentDialogButton.Close,
        };
        WindowsPalette.StyleDialog(dialog, _theme(), _highContrast());
        await dialog.ShowAsync();
    }

    private static TextBlock SectionHeader(string text) => new()
    {
        Text = text,
        FontSize = 13,
        FontWeight = FontWeights.SemiBold,
        VerticalAlignment = VerticalAlignment.Center,
    };

    private Border CardContainer() => new()
    {
        CornerRadius = new CornerRadius(8),
        BorderThickness = new Thickness(1),
        BorderBrush = (Brush)Application.Current.Resources[_highContrast() ? "CardStrokeColorDefaultBrush" : "MargentStrokeBrush"],
        Background = (Brush)Application.Current.Resources[_highContrast() ? "CardBackgroundFillColorDefaultBrush" : "MargentSurfaceBrush"],
    };

    private Border RowDivider() => new()
    {
        Height = 1,
        Background = (Brush)Application.Current.Resources[_highContrast() ? "DividerStrokeColorDefaultBrush" : "MargentDividerBrush"],
    };

    private static Border StatusDot(bool active, bool warning = false) => new()
    {
        Width = 8,
        Height = 8,
        CornerRadius = new CornerRadius(4),
        VerticalAlignment = VerticalAlignment.Center,
        Background = warning
            ? new SolidColorBrush(Color.FromArgb(255, 207, 143, 27))
            : active
                ? (Brush)Application.Current.Resources["MargentAccentBrush"]
                : new SolidColorBrush(Color.FromArgb(90, 128, 128, 128)),
    };

    private Border BuildNoticeCard(string title, string body)
    {
        var card = CardContainer();
        card.Padding = new Thickness(14, 12, 14, 12);
        var stack = new StackPanel { Spacing = 6 };
        stack.Children.Add(new TextBlock
        {
            Text = title,
            FontSize = 13,
            FontWeight = FontWeights.SemiBold,
            TextWrapping = TextWrapping.Wrap,
        });
        stack.Children.Add(new TextBlock
        {
            Text = body,
            FontSize = 12,
            Opacity = 0.82,
            LineHeight = 18,
            TextWrapping = TextWrapping.Wrap,
        });
        card.Child = stack;
        return card;
    }
}
