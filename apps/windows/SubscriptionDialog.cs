using System.Diagnostics;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;

namespace Margent;

internal sealed partial class CredentialsDialog
{
    private Grid ProviderRow(OfferedProvider provider, bool retired, Action<Func<Task>> choose)
    {
        var s = _strings();
        var plan = provider.Subscription;
        var saved = _store.HasBuiltInCredential(provider.Id);
        var reconnect = plan && saved && _login()?.NeedsSignIn(provider.Id) == true;
        var status = retired ? s.RetiredProvider : reconnect ? s.SignInRequired
            : plan ? saved ? s.SignedIn : s.SignedOut : saved ? s.HasApiKey : s.NoApiKey;
        var row = new Grid { Padding = new Thickness(12, 10, 12, 10), ColumnSpacing = 10 };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.ColumnDefinitions.Add(new ColumnDefinition());
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        row.Children.Add(StatusDot(saved, warning: reconnect));
        var info = new StackPanel { Spacing = 2, VerticalAlignment = VerticalAlignment.Center };
        info.Children.Add(new TextBlock
        {
            Text = provider.Name, FontSize = 13.5, FontWeight = FontWeights.SemiBold,
            TextWrapping = TextWrapping.Wrap,
        });
        info.Children.Add(new TextBlock { Text = status, TextWrapping = TextWrapping.Wrap, FontSize = 12, Opacity = 0.78 });
        Grid.SetColumn(info, 1);
        row.Children.Add(info);
        var actions = new StackPanel
        {
            Orientation = Orientation.Horizontal, Spacing = 6, VerticalAlignment = VerticalAlignment.Center,
        };
        void Add(string label, Func<Task> perform)
        {
            var button = new Button
            {
                Content = label, CornerRadius = new CornerRadius(6), Padding = new Thickness(10, 4, 10, 4), FontSize = 12.5,
            };
            AutomationProperties.SetName(button, $"{label} · {provider.Name}");
            button.Click += (_, _) => choose(perform);
            actions.Children.Add(button);
        }
        if (!retired)
        {
            if (plan) Add(saved ? s.SignInAgain : s.SignIn, () => ShowSubscriptionAsync(provider));
            else Add(saved ? s.UpdateKeyButton : s.AddKeyButton, () => ShowBuiltInKeyDialogAsync(provider));
        }
        if (saved)
        {
            Add(plan ? s.SignOut : s.RemoveButton, () => ApplyAsync(() => _store.RemoveBuiltInKey(provider.Id)));
        }
        Grid.SetColumn(actions, 2);
        row.Children.Add(actions);
        return row;
    }

    private async Task ShowSubscriptionAsync(OfferedProvider provider)
    {
        var s = _strings();
        var stack = new StackPanel { Spacing = 14, MinWidth = 320, MaxWidth = 432, Padding = new Thickness(0, 0, 8, 2) };
        var dialog = new ContentDialog
        {
            XamlRoot = _xamlRoot,
            Title = s.SignInWith(provider.Name),
            Content = ScrollForm(stack),
            CloseButtonText = s.Cancel,
            DefaultButton = ContentDialogButton.Primary,
        };
        WindowsPalette.StyleDialog(dialog, _theme(), _highContrast());
        SubscriptionLogin? login = null;
        Action? primary = null;
        Action? secondary = null;
        bool saving = false;
        var clipboard = new PairingClipboard();

        TextBlock Label(string text)
        {
            var label = new TextBlock { Text = text, TextWrapping = TextWrapping.Wrap, FontSize = 13 };
            AutomationProperties.SetLiveSetting(label, Microsoft.UI.Xaml.Automation.Peers.AutomationLiveSetting.Polite);
            stack.Children.Add(label);
            return label;
        }

        void Start()
        {
            login = _login();
            if (login is null) Show(new("failed", Reason: "disconnected"));
            else _ = login.StartAsync(provider.Id, Show);
        }

        void Show(SignInStep state)
        {
            saving = state.Step == "saving";
            if (state.Step == "complete")
            {
                dialog.Hide();
                return;
            }
            stack.Children.Clear();
            primary = secondary = null;
            dialog.PrimaryButtonText = dialog.SecondaryButtonText = "";
            dialog.IsPrimaryButtonEnabled = true;
            dialog.CloseButtonText = saving ? "" : s.Cancel;
            void Primary(string text, Action action)
            {
                dialog.PrimaryButtonText = text;
                primary = action;
            }
            void Secondary(string text, Action action)
            {
                dialog.SecondaryButtonText = text;
                secondary = action;
            }
            void Answer(string value) => _ = login?.AnswerAsync(Show, value);
            TextBlock? browserError = null;
            void OpenBrowser()
            {
                if (state.Browser is not { Scheme: "https" } url) return;
                try
                {
                    using var browser = Process.Start(new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true });
                    if (browserError is not null) browserError.Visibility = Visibility.Collapsed;
                }
                catch (Exception error) when (error is System.ComponentModel.Win32Exception or InvalidOperationException)
                {
                    browserError ??= Label(s.SignInError("browser"));
                    browserError.Visibility = Visibility.Visible;
                }
            }
            switch (state.Step)
            {
                case "consent":
                    if (s.ProviderRisk(provider.Id) is { } warning)
                        stack.Children.Add(BuildNoticeCard(s.ProviderRiskTitle, warning));
                    stack.Children.Add(BuildNoticeCard(s.NoticeTitle(provider.Name), s.NoticeBody(provider.Name)));
                    Label(s.PlanPrivacy).Opacity = 0.8;
                    Primary(s.AgreeAndContinue, Start);
                    if (_store.HasBuiltInCredential(provider.Id))
                        dialog.SecondaryButtonText = s.SignOut;
                    break;
                case "select":
                    Label(s.ChooseSignIn);
                    Primary(s.OpenBrowser, () => Answer("browser"));
                    Secondary(s.UseDeviceCode, () => Answer("device_code"));
                    break;
                case "domain":
                    var domain = new TextBox { Header = s.EnterpriseDomain, PlaceholderText = "company.ghe.com", MaxLength = 255 };
                    stack.Children.Add(domain);
                    Primary(s.Next, () => Answer(domain.Text.Trim()));
                    domain.Focus(FocusState.Programmatic);
                    break;
                case "device":
                    Label(s.DeviceCodeHelp(state.Browser!.Host));
                    var code = Label(state.Code!);
                    code.FontFamily = new Microsoft.UI.Xaml.Media.FontFamily("Consolas");
                    code.FontWeight = FontWeights.SemiBold;
                    code.FontSize = 24;
                    var copy = new Button { Content = s.CopyCode };
                    copy.Click += async (_, _) =>
                    {
                        if (!clipboard.TryCopy(state.Code!)) return;
                        copy.Content = s.Copied;
                        copy.IsEnabled = false;
                        await Task.Delay(TimeSpan.FromSeconds(60));
                        clipboard.ClearIfUnchanged();
                        copy.Content = s.CopyCode;
                        copy.IsEnabled = true;
                    };
                    stack.Children.Add(copy);
                    Primary(s.OpenBrowser, OpenBrowser);
                    break;
                case "browser":
                    Label(s.BrowserHelp);
                    Primary(s.OpenBrowser, OpenBrowser);
                    OpenBrowser();
                    break;
                case "manual":
                    Label(s.BrowserHelp);
                    var input = new PasswordBox
                    {
                        Header = new TextBlock { Text = s.ManualCode, TextWrapping = TextWrapping.Wrap },
                        MaxLength = 65536, IsPasswordRevealButtonEnabled = false,
                    };
                    AutomationProperties.SetName(input, s.ManualCode);
                    stack.Children.Add(input);
                    Primary(s.Submit, () => Answer(input.Password.Trim()));
                    dialog.IsPrimaryButtonEnabled = false;
                    input.PasswordChanged += (_, _) => dialog.IsPrimaryButtonEnabled = !string.IsNullOrWhiteSpace(input.Password);
                    if (state.Browser is not null) Secondary(s.OpenBrowser, OpenBrowser);
                    input.Focus(FocusState.Programmatic);
                    break;
                case "failed":
                    Label(s.SignInError(state.Reason));
                    Primary(s.Retry, Start);
                    break;
                default:
                    stack.Children.Add(new ProgressRing { Width = 26, Height = 26, IsActive = true });
                    Label(saving ? s.SavingAccount : s.WaitingForSignIn).HorizontalAlignment = HorizontalAlignment.Center;
                    break;
            }
        }

        Show(new("consent"));
        dialog.PrimaryButtonClick += (_, args) =>
        {
            args.Cancel = true;
            primary?.Invoke();
        };
        dialog.SecondaryButtonClick += (_, args) =>
        {
            if (secondary is null) return;
            args.Cancel = true;
            secondary();
        };
        dialog.Closing += (_, args) => args.Cancel = saving;
        try
        {
            if (await dialog.ShowAsync() == ContentDialogResult.Secondary)
                await ApplyAsync(() => _store.RemoveBuiltInKey(provider.Id));
        }
        finally
        {
            clipboard.ClearIfUnchanged();
            if (login is not null) await login.CancelAsync(Show);
        }
    }
}
