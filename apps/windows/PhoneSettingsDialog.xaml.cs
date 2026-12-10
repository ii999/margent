using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media.Imaging;
using QRCoder;

namespace Margent;

internal sealed partial class PhoneSettingsDialog : ContentDialog
{
    private const int DefaultPort = 48620;
    private static readonly int[] CandidatePorts = [DefaultPort, 18620, 28620, 38620, 8443, 58620];
    private readonly WindowsStrings _strings;
    private readonly Func<MobileAccessClient?> _getClient;
    private readonly DispatcherQueueTimer _timer;
    private readonly CancellationTokenSource _watch = new();
    private MobileAccessClient? _client;
    private MobileHostStatus? _status;
    private MobileDevice? _confirming;
    private Button? _revokeOpener;
    private DateTimeOffset _codeExpires;
    private bool _busy;
    private Task _refresh = Task.CompletedTask;
    private bool _refreshFailed;
    private bool _closed;

    public Task PendingOperation { get; private set; } = Task.CompletedTask;

    public PhoneSettingsDialog(FrameworkElement parent, WindowsStrings strings, bool highContrast, Func<MobileAccessClient?> getClient)
    {
        _strings = strings;
        _getClient = getClient;
        InitializeComponent();
        XamlRoot = parent.XamlRoot;
        WindowsPalette.StyleDialog(this, parent.ActualTheme, highContrast);
        Scroller.MaxHeight = Math.Clamp(XamlRoot.Size.Height - 156, 200, 500);

        Title = strings.Phones;
        CloseButtonText = strings.DoneButton;
        AccessTitle.Text = strings.PhoneAccess;
        AccessHint.Text = strings.PhoneAccessHint;
        AccessStatus.Text = strings.PhoneAccessLoading;
        Address.Header = strings.PhoneAddress;
        Port.Header = strings.PhonePort;
        Port.InputScope = new InputScope();
        Port.InputScope.Names.Add(new InputScopeName { NameValue = InputScopeNameValue.Digits });
        PortHint.Text = strings.PhonePortHint;
        DisableAccess.Content = strings.PhoneAccessDisable;
        PairingTitle.Text = strings.PhonePairing;
        PairingHint.Text = strings.PhonePairingHint;
        AutomationProperties.SetName(CodeImage, strings.PhonePairingCode);
        DevicesTitle.Text = strings.PairedPhones;
        NoPhones.Text = strings.PairedPhonesEmpty;
        ConfirmRevoke.Content = strings.RevokePhone;
        CancelRevoke.Content = strings.Cancel;
        RenderControls();

        _timer = DispatcherQueue.CreateTimer();
        _timer.Interval = TimeSpan.FromSeconds(1);
        _timer.Tick += (_, _) => Refresh();
        Opened += (_, _) =>
        {
            _timer.Start();
            Refresh();
        };
        Closed += (_, _) =>
        {
            _closed = true;
            _timer.Stop();
            _watch.Cancel();
            _watch.Dispose();
            ClearCode();
        };
    }

    private MobileEndpoint? Draft => Address.SelectedItem is string address && ValidPort(out var port)
        ? new MobileEndpoint(address, port)
        : null;

    private bool ValidPort(out int port) =>
        int.TryParse(Port.Text, NumberStyles.None, CultureInfo.InvariantCulture, out port) && port is >= 1024 and <= 65535;

    private bool IsCurrent(MobileAccessClient client) => !_closed && ReferenceEquals(client, _getClient());

    private void Refresh()
    {
        if (!_closed && !_busy && _refresh.IsCompleted)
        {
            _refresh = RefreshAsync();
        }
    }

    private async Task RefreshAsync()
    {
        if (_codeExpires <= DateTimeOffset.UtcNow && CodeImage.Source is not null)
        {
            ClearCode();
            RenderControls();
        }
        if (_getClient() is not { } client)
        {
            LoseStatus();
            return;
        }

        try
        {
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(_watch.Token);
            deadline.CancelAfter(TimeSpan.FromSeconds(3));
            await ReadStatusAsync(client, deadline.Token);
        }
        catch (Exception error) when (RequestFailed(error))
        {
            if (IsCurrent(client))
            {
                LoseStatus();
            }
        }
    }

    private async Task ReadStatusAsync(MobileAccessClient client, CancellationToken token = default)
    {
        var status = await client.GetStatusAsync(token);
        if (!IsCurrent(client))
        {
            return;
        }

        var previous = ReferenceEquals(_client, client) ? _status : null;
        _client = client;
        _status = status;
        _refreshFailed = false;
        if (!status.Online || !status.PairingCodeActive || previous?.Endpoint != status.Endpoint)
        {
            ClearCode();
        }
        if (previous is null || !previous.Addresses.SequenceEqual(status.Addresses))
        {
            var address = previous is null ? status.Endpoint?.Address : Address.SelectedItem as string;
            Address.ItemsSource = status.Addresses;
            Address.SelectedItem = address is not null && status.Addresses.Contains(address)
                ? address
                : status.Addresses.FirstOrDefault(value => !value.Contains(':')) ?? status.Addresses.FirstOrDefault();
        }
        if (previous is null)
        {
            var selectedAddress = Address.SelectedItem as string;
            var initialPort = status.Endpoint?.Port
                ?? await ProbeInitialPortAsync(selectedAddress, token);
            if (!IsCurrent(client))
            {
                return;
            }
            Port.Text = initialPort.ToString(CultureInfo.InvariantCulture);
        }
        if (previous is null || !previous.Devices.SequenceEqual(status.Devices))
        {
            RenderDevices(status.Devices);
        }
        RenderControls();
    }

    private void LoseStatus()
    {
        ClearCode();
        _refreshFailed = true;
        RenderControls();
    }

    private void RenderControls()
    {
        var status = _status;
        var available = status is not null && !_refreshFailed;
        var interactive = available && !_busy;
        var hasAddresses = status?.Addresses.Length > 0;
        var enabled = status?.Enabled == true;
        var online = available && status?.Online == true;
        var connection = _refreshFailed ? _strings.PhoneAccessUnavailable
            : status is null ? _strings.PhoneAccessLoading
            : !enabled ? _strings.PhoneAccessOff
            : online ? _strings.PhoneAccessOnline
            : _strings.PhoneAccessOffline;
        var detail = available
            ? _strings.PhoneAccessProblem(status?.Problem) ?? (hasAddresses ? null : _strings.PhoneAddressesEmpty)
            : null;
        var endpoint = available && enabled ? status?.Endpoint?.Origin : null;
        var statusText = string.Join("\n", new[] { connection, endpoint, detail }.OfType<string>());
        if (AccessStatus.Text != statusText) AccessStatus.Text = statusText;

        Address.IsEnabled = interactive && hasAddresses;
        Port.IsEnabled = interactive && hasAddresses;
        PortHint.Visibility = available && !ValidPort(out _) ? Visibility.Visible : Visibility.Collapsed;
        ApplyEndpoint.Content = enabled ? _strings.PhoneEndpointApply : _strings.PhoneAccessEnable;
        ApplyEndpoint.IsEnabled = interactive && Draft is { } draft
            && (!enabled || status?.Endpoint != draft || !online);
        DisableAccess.Visibility = enabled ? Visibility.Visible : Visibility.Collapsed;
        DisableAccess.IsEnabled = interactive;
        PairingSection.Visibility = online ? Visibility.Visible : Visibility.Collapsed;
        CreateCode.IsEnabled = interactive && online;
        CreateCode.Content = CodeImage.Source is null ? _strings.PhonePairingShow : _strings.PhonePairingRenew;
        PairedSection.Visibility = available ? Visibility.Visible : Visibility.Collapsed;
        foreach (var row in Devices.Children.OfType<Grid>())
        {
            ((Button)row.Children[1]).IsEnabled = interactive && _confirming is null;
        }
        ConfirmRevoke.IsEnabled = interactive;
        CancelRevoke.IsEnabled = !_busy;
    }

    private void RenderDevices(MobileDevice[] devices)
    {
        if (_confirming is { } selected && !devices.Contains(selected)) ClearConfirmation();
        Devices.Children.Clear();
        NoPhones.Visibility = devices.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        foreach (var device in devices)
        {
            var row = new Grid { ColumnSpacing = 12 };
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            var name = new TextBlock
            {
                Text = device.Name,
                VerticalAlignment = VerticalAlignment.Center,
                TextWrapping = TextWrapping.Wrap,
            };
            var revoke = new Button { Content = _strings.RevokePhone };
            if (_confirming == device) _revokeOpener = revoke;
            AutomationProperties.SetName(revoke, $"{_strings.RevokePhone} {device.Name}");
            revoke.Click += (_, _) =>
            {
                _confirming = device;
                _revokeOpener = revoke;
                ConfirmationText.Text = _strings.RevokePhonePrompt(device.Name);
                Confirmation.Visibility = Visibility.Visible;
                RenderControls();
                CancelRevoke.Focus(FocusState.Programmatic);
                Confirmation.StartBringIntoView();
            };
            Grid.SetColumn(revoke, 1);
            row.Children.Add(name);
            row.Children.Add(revoke);
            Devices.Children.Add(row);
        }
    }

    private void ClearCode()
    {
        CodeImage.Source = null;
        CodeImage.Visibility = Visibility.Collapsed;
        _codeExpires = default;
    }

    private void ClearConfirmation()
    {
        _confirming = null;
        _revokeOpener = null;
        Confirmation.Visibility = Visibility.Collapsed;
    }

    private void EndpointEdited(object sender, RoutedEventArgs args)
    {
        if (CancelRevoke is not null) RenderControls();
    }

    private void EnableClicked(object sender, RoutedEventArgs args)
    {
        if (Draft is { } endpoint) ChangeEndpoint(endpoint);
    }

    private void DisableClicked(object sender, RoutedEventArgs args) => ChangeEndpoint(null);

    private void ChangeEndpoint(MobileEndpoint? endpoint) => Run(_strings.PhoneAccessChangeFailed, async client =>
    {
        ClearCode();
        await client.SetEndpointAsync(endpoint);
    });

    private void CreateCodeClicked(object sender, RoutedEventArgs args) => Run(_strings.PhonePairingFailed, async client =>
    {
        ClearCode();
        var requestedAt = DateTimeOffset.UtcNow;
        var payload = await client.CreatePairingCodeAsync();
        if (!IsCurrent(client)) return;

        using var data = QRCodeGenerator.GenerateQrCode(payload, QRCodeGenerator.ECCLevel.M);
        using var qr = new PngByteQRCode(data);
        using var png = new MemoryStream(qr.GetGraphic(6));
        using var bitmapStream = png.AsRandomAccessStream();
        var bitmap = new BitmapImage();
        await bitmap.SetSourceAsync(bitmapStream);
        if (!IsCurrent(client)) return;
        _codeExpires = requestedAt.AddMinutes(2);
        CodeImage.Source = bitmap;
        CodeImage.Visibility = Visibility.Visible;
    });

    private void CodeSizeChanged(object sender, SizeChangedEventArgs args)
    {
        if (args.NewSize.Height == 0 || CodeImage.Source is null) return;
        // The scroll extent includes the code once the image has been laid out.
        DispatcherQueue.TryEnqueue(DispatcherQueuePriority.Low, () =>
        {
            if (!_closed && CodeImage.Source is not null)
            {
                CodeImage.StartBringIntoView(new BringIntoViewOptions { AnimationDesired = false });
            }
        });
    }

    private void RevokeClicked(object sender, RoutedEventArgs args)
    {
        if (_confirming is not { } phone) return;
        Run(_strings.RevokePhoneFailed, async client =>
        {
            await client.RevokeAsync(phone.Id);
            if (IsCurrent(client)) ClearConfirmation();
        });
    }

    private void CancelRevokeClicked(object sender, RoutedEventArgs args)
    {
        var opener = _revokeOpener;
        ClearConfirmation();
        RenderControls();
        opener?.Focus(FocusState.Programmatic);
    }

    private void Run(string failure, Func<MobileAccessClient, Task> operation)
    {
        if (_closed || _busy || _getClient() is not { } client) return;
        PendingOperation = RunAsync(client, failure, operation);
    }

    private async Task RunAsync(MobileAccessClient client, string failure, Func<MobileAccessClient, Task> operation)
    {
        _busy = true;
        ErrorNotice.IsOpen = false;
        RenderControls();
        try
        {
            await _refresh;
            if (!IsCurrent(client)) return;
            try
            {
                await operation(client);
            }
            catch (Exception error) when (RequestFailed(error) || error is ArgumentException)
            {
                if (IsCurrent(client))
                {
                    ErrorNotice.Message = failure;
                    ErrorNotice.IsOpen = true;
                }
            }
            if (IsCurrent(client)) await ReadStatusAsync(client, _watch.Token);
        }
        catch (Exception error) when (RequestFailed(error))
        {
            if (IsCurrent(client)) LoseStatus();
        }
        finally
        {
            _busy = false;
            if (!_closed) RenderControls();
        }
    }

    internal static int ChooseAvailablePort(string? address)
    {
        if (string.IsNullOrWhiteSpace(address) || !IPAddress.TryParse(address, out var ip))
        {
            return DefaultPort;
        }
        foreach (var candidate in CandidatePorts)
        {
            if (CanBindPort(ip, candidate))
            {
                return candidate;
            }
        }
        return BindEphemeralPort(ip) ?? DefaultPort;
    }

    private static Task<int> ProbeInitialPortAsync(string? address, CancellationToken token) =>
        Task.Run(() => ChooseAvailablePort(address), token);

    private static bool CanBindPort(IPAddress ip, int port)
    {
        TcpListener? listener = null;
        try
        {
            listener = new TcpListener(ip, port) { ExclusiveAddressUse = true };
            if (ip.AddressFamily == AddressFamily.InterNetworkV6)
            {
                listener.Server.DualMode = false;
            }
            listener.Start();
            return true;
        }
        catch (SocketException)
        {
            return false;
        }
        finally
        {
            try { listener?.Stop(); } catch (SocketException) { }
        }
    }

    private static int? BindEphemeralPort(IPAddress ip)
    {
        TcpListener? listener = null;
        try
        {
            listener = new TcpListener(ip, 0) { ExclusiveAddressUse = true };
            if (ip.AddressFamily == AddressFamily.InterNetworkV6)
            {
                listener.Server.DualMode = false;
            }
            listener.Start();
            var assigned = ((IPEndPoint)listener.LocalEndpoint).Port;
            return assigned is >= 1024 and <= 65535 ? assigned : null;
        }
        catch (SocketException)
        {
            return null;
        }
        finally
        {
            try { listener?.Stop(); } catch (SocketException) { }
        }
    }

    internal static bool RequestFailed(Exception error) =>
        error is HttpRequestException or OperationCanceledException or JsonException or IOException;
}
