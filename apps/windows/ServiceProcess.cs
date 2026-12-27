using System.Diagnostics;
using System.Reflection;
using System.Net.NetworkInformation;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Margent;

internal sealed class ServiceProcess : IAsyncDisposable
{
    private static readonly UTF8Encoding Utf8 = new(encoderShouldEmitUTF8Identifier: false);
    private static readonly JsonSerializerOptions PipeJson = new(JsonSerializerDefaults.Web);
    private static readonly TimeSpan StartupTimeout = TimeSpan.FromSeconds(15);
    private static readonly TimeSpan ShutdownTimeout = TimeSpan.FromSeconds(5);
    private readonly Process _process;
    private readonly SemaphoreSlim _stdinLock = new(1, 1);
    private readonly Task _stdout;
    private readonly Task _stderr;
    private readonly MobilePublication _publication = new();
    private bool _watchingNetwork;
    private Timer? _networkPoll;

    private ServiceProcess(Process process, string secret, ModelCredentialsStore credentials)
    {
        _process = process;
        Secret = secret;
        Login = new SubscriptionLogin(credentials, message => SendAsync(message, CancellationToken.None));
        _stdout = ReadEventsAsync();
        _stderr = ReadDiagnosticsAsync();
    }

    private TaskCompletionSource<(int Port, OfferedProvider[] Providers)> Listening { get; } =
        new(TaskCreationOptions.RunContinuationsAsynchronously);

    public string Secret { get; }
    public SubscriptionLogin Login { get; }
    public Uri Origin { get; private set; } = null!;
    public IReadOnlyList<OfferedProvider> OfferedProviders { get; private set; } = [];
    public int Id => _process.Id;

    public static async Task<ServiceProcess> StartAsync(
        string dataFolder,
        ModelCredentialsStore credentials,
        CancellationToken stopping)
    {
        var runtime = Path.Combine(AppContext.BaseDirectory, "runtime");
        var node = Path.Combine(runtime, "node.exe");
        var serviceFile = Path.Combine(runtime, "service.mjs");
        var webRoot = Path.Combine(runtime, "web");
        if (!File.Exists(node) || !File.Exists(serviceFile) || !File.Exists(Path.Combine(webRoot, "index.html")))
        {
            throw new InvalidOperationException("The Margent runtime files are missing. Rebuild or reinstall Margent.");
        }

        var startInfo = new ProcessStartInfo(node)
        {
            WorkingDirectory = dataFolder,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardInputEncoding = Utf8,
            StandardOutputEncoding = Utf8,
            StandardErrorEncoding = Utf8,
        };
        startInfo.ArgumentList.Add(serviceFile);
        var environment = new[] { "SystemRoot", "WINDIR", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA" };
        startInfo.Environment.Clear();
        foreach (var key in environment)
        {
            if (Environment.GetEnvironmentVariable(key) is { } value)
            {
                startInfo.Environment[key] = value;
            }
        }
        startInfo.Environment["PATH"] = string.Join(Path.PathSeparator, runtime, Environment.SystemDirectory);
        // Used only to locate installed language tools. The service and supervisor retain
        // their private search paths, and the listing never inherits either variable.
        startInfo.Environment["MARGENT_TOOL_PATH"] = Environment.GetEnvironmentVariable("PATH") ?? "";

        stopping.ThrowIfCancellationRequested();
        var secret = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
        var process = Process.Start(startInfo) ?? throw new InvalidOperationException("Margent could not start its service.");
        var child = new ServiceProcess(process, secret, credentials);
        try
        {
            var version = typeof(ServiceProcess).Assembly
                .GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0];
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(stopping);
            deadline.CancelAfter(StartupTimeout);
            var token = deadline.Token;
            await child.SendAsync(new
            {
                secret, webRoot, dataFolder, version, mobileKeychain = true,
                subscriptionDevice = credentials.SubscriptionDevice, stableIPv6 = AvailableIPv6(),
            }, token);
            var (port, providers) = await child.Listening.Task.WaitAsync(token);
            child.Origin = new Uri($"http://127.0.0.1:{port}/");
            child.OfferedProviders = providers;
            child.Login.Connect(providers);
            await child.SendCredentialsAsync(credentials.BuildServiceHandover(), token);
            child.WatchNetwork();
            return child;
        }
        catch (OperationCanceledException) when (!stopping.IsCancellationRequested)
        {
            await child.DisposeAsync();
            throw new TimeoutException("The Margent service did not become ready in time.");
        }
        catch
        {
            await child.DisposeAsync();
            throw;
        }
    }

    public Task WaitForExitAsync(CancellationToken token) => _process.WaitForExitAsync(token);

    public async Task SendCredentialsAsync(object handover, CancellationToken token = default)
    {
        if (_process.HasExited)
        {
            return;
        }
        try
        {
            await SendAsync(handover, token);
            Login.CredentialsChanged();
        }
        catch (Exception error) when (error is IOException or ObjectDisposedException or InvalidOperationException)
        {
            // Ignore write errors if the child process is terminating.
        }
    }

    private async Task SendAsync<T>(T message, CancellationToken token)
    {
        await _stdinLock.WaitAsync(token);
        try
        {
            var json = JsonSerializer.Serialize(message, PipeJson);
            await _process.StandardInput.WriteLineAsync(json.AsMemory(), token);
            await _process.StandardInput.FlushAsync(token);
        }
        finally
        {
            _stdinLock.Release();
        }
    }

    private static string[] AvailableIPv6()
    {
        try { return MobileTLSIdentity.StableIPv6(); }
        catch (NetworkInformationException)
        {
            Debug.WriteLine("Stable IPv6 addresses are unavailable.");
            return [];
        }
    }

    private async Task ReplyIdentityAsync(string? id)
    {
        MobileTLSIdentity? identity = null;
        try { identity = await Task.Run(() => MobileTLSIdentity.Load(_process.StartInfo.WorkingDirectory)); }
        catch (Exception error) when (error is CryptographicException or System.ComponentModel.Win32Exception or InvalidOperationException or ArgumentException)
        {
            Debug.WriteLine("Desktop pairing identity unavailable.");
        }
        try { await SendAsync(new { type = "mobileIdentity", id, identity }, CancellationToken.None); }
        catch (Exception error) when (error is IOException or InvalidOperationException)
        {
            Debug.WriteLine("The service could not receive the desktop pairing identity.");
        }
    }

    private void WatchNetwork()
    {
        try
        {
            NetworkChange.NetworkAddressChanged += OnNetworkChanged;
            _watchingNetwork = true;
        }
        catch (Exception error) when (error is NetworkInformationException or System.Net.Sockets.SocketException)
        {
            NetworkChange.NetworkAddressChanged -= OnNetworkChanged;
            Trace.WriteLine("Network change notifications unavailable. Polling mobile addresses.", "Margent service");
        }
        // A profile can change category without changing its IP addresses.
        _networkPoll = new Timer(_ => OnNetworkChanged(null, EventArgs.Empty), null,
            TimeSpan.Zero, TimeSpan.FromSeconds(5));
    }

    private async void OnNetworkChanged(object? sender, EventArgs args)
    {
        try
        {
            var networks = PrivateNetworks.Addresses();
            await SendAsync(new { type = "networkAddresses", stableIPv6 = AvailableIPv6(),
                privateAddresses = networks.Keys.ToArray() }, CancellationToken.None);
        }
        catch (Exception error) when (error is IOException or InvalidOperationException or NetworkInformationException)
        {
            Debug.WriteLine("The service could not refresh mobile addresses.");
        }
    }

    private async Task ReadEventsAsync()
    {
        try
        {
            while (await _process.StandardOutput.ReadLineAsync() is { } line)
            {
                using var parsed = JsonDocument.Parse(line);
                var message = parsed.RootElement;
                if (message.GetProperty("event").GetString() == "subscription")
                {
                    if (message.Deserialize<SubscriptionEvent>(PipeJson) is { } subscription)
                        await Login.ReceiveAsync(subscription);
                    continue;
                }
                if (message.GetProperty("event").GetString() == "mobileIdentityRequested")
                {
                    var id = message.GetProperty("id").GetString();
                    _ = ReplyIdentityAsync(id);
                    continue;
                }
                if (message.GetProperty("event").GetString() == "mobilePublication")
                {
                    await _publication.StopAsync();
                    if (message.TryGetProperty("name", out var name))
                    {
                        _publication.Start(name.GetString()!, message.GetProperty("address").GetString()!,
                            message.GetProperty("port").GetUInt16());
                    }
                    continue;
                }
                if (Listening.Task.IsCompleted) continue;
                switch (message.GetProperty("event").GetString())
                {
                    case "listening" when message.GetProperty("port").TryGetInt32(out var port)
                        && port is > 0 and <= 65535:
                        var providers = message.TryGetProperty("providers", out var list) && list.ValueKind == JsonValueKind.Array
                            ? list.Deserialize<OfferedProvider[]>(PipeJson) ?? []
                            : [];
                        Listening.TrySetResult((port, providers));
                        break;
                    case "refused" when message.GetProperty("reason").GetString() == "libraryInUse":
                        Listening.TrySetException(new InvalidOperationException(
                            "The library is open in another Margent service. Close it and retry."));
                        break;
                }
            }
            Listening.TrySetException(new InvalidOperationException("The Margent service exited before it was ready."));
        }
        catch (Exception error) when (error is IOException or JsonException or InvalidOperationException
            or KeyNotFoundException)
        {
            Listening.TrySetException(new InvalidOperationException("The Margent service could not report its status.", error));
        }
        finally
        {
            Login.Disconnect();
            await _publication.StopAsync();
        }
    }

    private async Task ReadDiagnosticsAsync()
    {
        try
        {
            while (await _process.StandardError.ReadLineAsync() is { } line)
            {
                Trace.WriteLine(line, "Margent service");
            }
        }
        catch (IOException error)
        {
            Trace.WriteLine(error.Message, "Margent service");
        }
    }

    public async ValueTask DisposeAsync()
    {
        if (_watchingNetwork) NetworkChange.NetworkAddressChanged -= OnNetworkChanged;
        if (_networkPoll is not null) await _networkPoll.DisposeAsync();
        try
        {
            if (!_process.HasExited) await Login.DrainAsync();
            try
            {
                _process.StandardInput.Close();
            }
            catch (IOException)
            {
                // The child can exit before the pipe is closed.
            }
            using var deadline = new CancellationTokenSource(ShutdownTimeout);
            try
            {
                await _process.WaitForExitAsync(deadline.Token);
            }
            catch (OperationCanceledException)
            {
                try
                {
                    _process.Kill(entireProcessTree: true);
                }
                catch (InvalidOperationException) when (_process.HasExited)
                {
                }
                await _process.WaitForExitAsync();
            }
            await Task.WhenAll(_stdout, _stderr).WaitAsync(ShutdownTimeout);
        }
        finally
        {
            _stdinLock.Dispose();
            _process.Dispose();
        }
    }
}
