using System.Diagnostics;
using System.Text.Json;
using Microsoft.UI.Xaml;

namespace Margent;

/// One desktop installation owns one service, one preferences snapshot and one tray icon.
/// Each reader has its own navigation, selection, pending measurements and WebView2 page.
internal sealed class DesktopSession(string dataFolder)
{
    private readonly List<MainWindow> _windows = [];
    private readonly CancellationTokenSource _shutdown = new();
    private readonly SemaphoreSlim _phoneRequests = new(1, 1);
    private readonly SemaphoreSlim _closingWindows = new(1, 1);
    private readonly PhoneSettingsBridge _phoneSettings = new();
    private readonly UpdateCheck _updates = new();
    private Task _run = Task.CompletedTask;
    private ServiceProcess? _service;
    private MobileAccessClient? _mobileClient;
    private MainWindow? _active;
    private bool _mobileHosting;
    private bool _quitting;

    public string DataFolder => dataFolder;
    public ModelCredentialsStore Credentials { get; } = new(dataFolder);
    public ReaderPreferences Preferences { get; private set; } = null!;
    private WindowsStrings Strings => Preferences.Strings;
    public AvailableUpdate? Update => _updates.Visible;

    public void OpenWindow()
    {
        if (_quitting) return;
        var first = _windows.Count == 0;
        var window = new MainWindow(this, _active);
        if (first)
        {
            Preferences = new ReaderPreferences(dataFolder, window.AppWindow.Id);
            var dispatcher = window.DispatcherQueue;
            Preferences.SystemChanged += () => dispatcher.TryEnqueue(() => PreferencesChanged(null));
            _updates.Changed += _ =>
            {
                foreach (var reader in _windows) reader.RefreshUpdate();
            };
        }
        _windows.Add(window);
        window.Activated += (_, args) =>
        {
            if (args.WindowActivationState != WindowActivationState.Deactivated && _windows.Contains(window))
                _active = window;
        };
        _active = window;
        window.Configure(Preferences);
        window.Activate();
        if (first) _run = RunAsync();
        else if (_service is { } child) _ = window.ConnectAsync(child, _shutdown.Token);
        else if (_run.IsCompleted) Retry(window);
    }

    public void BringToFront() => _active?.BringToFront();

    public void OpenMobileSettings()
    {
        BringToFront();
        _active?.OpenSettings("phones");
    }

    public void PreferencesChanged(MainWindow? origin)
    {
        if (_quitting) return;
        foreach (var window in _windows)
            window.RefreshPreferences(sendToPage: window != origin);
        if (_service is not null) _updates.Apply(Preferences.CheckForUpdates, Preferences.DismissedUpdate);
    }

    public void DismissUpdate(string version)
    {
        if (version != Update?.Version) return;
        try
        {
            Preferences.DismissUpdate(version);
            _updates.Apply(Preferences.CheckForUpdates, version);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            Trace.WriteLine("Unable to save update dismissal.", "Margent");
        }
    }

    public void Retry(MainWindow window)
    {
        if (_quitting) return;
        if (_service is { } child) _ = window.ConnectAsync(child, _shutdown.Token);
        else if (_run.IsCompleted) _run = RunAsync();
    }

    private async Task RunAsync()
    {
        var stopping = _shutdown.Token;
        var starts = new Queue<long>();
        string? failure = null;
        while (!stopping.IsCancellationRequested)
        {
            while (starts.TryPeek(out var start) && Stopwatch.GetElapsedTime(start) > TimeSpan.FromMinutes(1))
                starts.Dequeue();
            if (starts.Count >= 4) break;
            foreach (var window in _windows)
                window.ShowStatus(failure is null ? Strings.Starting : Strings.Reconnecting);
            try
            {
                if (starts.Count > 0) await Task.Delay(400 * starts.Count, stopping);
                starts.Enqueue(Stopwatch.GetTimestamp());
                Directory.CreateDirectory(dataFolder);
                await using var child = await ServiceProcess.StartAsync(dataFolder, Credentials, stopping);
                _service = child;
                var mobile = new MobileAccessClient(child);
                _mobileClient = mobile;
                mobile.HostingChanged += enabled =>
                {
                    if (mobile == _mobileClient && !_quitting) SetHosting(enabled);
                };
                try
                {
                    Trace.WriteLine($"Started service PID {child.Id} at {child.Origin}", "Margent");
                    _updates.Apply(Preferences.CheckForUpdates, Preferences.DismissedUpdate);
                    _ = RefreshMobileHostingAsync(mobile);
                    foreach (var window in _windows.ToArray()) _ = window.ConnectAsync(child, stopping);
                    await child.WaitForExitAsync(stopping);
                    failure = Strings.ServiceStoppedRepeatedly;
                }
                finally
                {
                    _phoneSettings.ClearCode();
                    _mobileClient = null;
                    _service = null;
                    await Task.WhenAll(_windows.ToArray().Select(w => w.DisconnectAsync(restarting: !_quitting)));
                }
            }
            catch (OperationCanceledException) when (stopping.IsCancellationRequested) { return; }
            catch (Exception error)
            {
                Trace.WriteLine(error, "Margent");
                failure = error is InvalidOperationException ? error.Message : Strings.ServiceStartFailed;
            }
        }

        if (!stopping.IsCancellationRequested)
        {
            SetHosting(false);
            foreach (var window in _windows) window.ShowStatus(failure ?? Strings.ServiceStartFailed, failed: true);
        }
    }

    public async Task<object?> PhoneSettingsAsync(JsonElement message)
    {
        if (_quitting || _mobileClient is not { } client) return null;
        await _phoneRequests.WaitAsync();
        try
        {
            if (_quitting || client != _mobileClient) return null;
            return await _phoneSettings.HandleAsync(client, message);
        }
        finally { _phoneRequests.Release(); }
    }

    private void SetHosting(bool enabled)
    {
        _mobileHosting = enabled;
        if (_windows.Count == 0) return;
        if (!_windows[0].SetTrayVisible(enabled))
            Trace.WriteLine("Could not show the notification-area icon.", "Margent");
        if (!enabled && _windows.All(w => !w.AppWindow.IsVisible)) BringToFront();
    }

    private async Task RefreshMobileHostingAsync(MobileAccessClient client)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(_shutdown.Token);
        deadline.CancelAfter(TimeSpan.FromSeconds(2));
        try { await client.GetStatusAsync(deadline.Token); }
        catch (Exception error) when (error is HttpRequestException or OperationCanceledException or JsonException or IOException)
        {
            Trace.WriteLine(error.GetType().Name, "Margent mobile access status");
        }
    }

    public async Task CloseAsync(MainWindow window)
    {
        await _closingWindows.WaitAsync();
        try
        {
            if (_quitting || !_windows.Contains(window)) return;
            if (_windows.Count > 1)
            {
                var wasOwner = _windows[0] == window;
                _windows.Remove(window);
                if (_active == window) _active = _windows[^1];
                if (wasOwner)
                {
                    window.SetTrayVisible(false);
                    Preferences.ObserveWindow(_windows[0].AppWindow.Id);
                    SetHosting(_mobileHosting);
                }
                await window.PrepareToCloseAsync();
                window.FinishClose();
                return;
            }

            // Let a pending mobile change settle before deciding whether to stay in the tray.
            await _phoneRequests.WaitAsync();
            _phoneRequests.Release();
            if (_mobileClient is { } client) await RefreshMobileHostingAsync(client);
            if (_mobileClient is not null && _mobileHosting && window.SetTrayVisible(true))
            {
                window.HideForHosting();
                return;
            }
            await ShutdownAsync();
        }
        finally { _closingWindows.Release(); }
    }

    public async Task QuitAsync()
    {
        await _closingWindows.WaitAsync();
        try { await ShutdownAsync(); }
        finally { _closingWindows.Release(); }
    }

    private async Task ShutdownAsync()
    {
        if (_quitting) return;
        _quitting = true;
        _updates.Dispose();
        _active?.SaveCurrentWindowBounds();
        await Task.WhenAll(_windows.Select(window => window.PrepareToCloseAsync()));
        _shutdown.Cancel();
        await _run;
        foreach (var window in _windows) window.FinishClose();
        _windows.Clear();
        _active = null;
    }
}
