using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;

namespace Margent;

/// Private stdout events. Neither these messages nor the sign-in form cross the web bridge.
internal sealed record SubscriptionEvent(string Id, string Provider, string Step,
    string? Prompt = null, string[]? Choices = null, string? Url = null, string? Code = null,
    string? Reason = null, string? Credential = null, string? Expected = null)
{
    public override string ToString() => $"Subscription event ({Step})";
}

internal sealed record SignInStep(string Step, Uri? Browser = null, string? Code = null,
    string? Reason = null)
{
    public override string ToString() => $"Sign-in ({Step})";
}

/// Each service has one sign-in owner. A replacement service cannot finish an old attempt.
/// UI actions and incoming lines run on the dispatcher that started the service.
internal sealed class SubscriptionLogin(ModelCredentialsStore store, Func<object, Task> send)
{
    private readonly HashSet<string> _supported = new(StringComparer.Ordinal);
    private readonly HashSet<string> _reconnect = new(StringComparer.Ordinal);
    private readonly TaskCompletionSource _drained = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private string? _drainId;
    private string? _id;
    private string? _provider;
    private string? _prompt;
    private Uri? _browser;
    private Action<SignInStep>? _show;
    private bool _closed;
    private bool _saving;

    public bool Busy => _show is not null;
    public bool NeedsSignIn(string provider) => _reconnect.Contains(provider) || store.AccountUnavailable(provider);
    public string[] SignInRequired => _supported.Where(id => NeedsSignIn(id) && store.HasBuiltInCredential(id)).ToArray();
    public event Action? WarningsChanged;

    public void CredentialsChanged()
    {
        _reconnect.RemoveWhere(id => !store.HasBuiltInCredential(id));
        WarningsChanged?.Invoke();
    }

    public void Connect(IEnumerable<OfferedProvider> providers)
    {
        foreach (var provider in providers)
        {
            if (provider.Subscription && provider.Id.StartsWith("plan-", StringComparison.Ordinal))
                _supported.Add(provider.Id);
        }
    }

    public async Task StartAsync(string provider, Action<SignInStep> show)
    {
        if (Busy || _closed || _drainId is not null || !_supported.Contains(provider))
        {
            show(new("failed", Reason: Busy ? "busy" : "disconnected"));
            return;
        }
        _provider = provider;
        _id = Guid.NewGuid().ToString();
        _show = show;
        show(new("waiting"));
        await SendAttemptAsync(new { type = "subscription", action = "start", id = _id, provider });
    }

    public async Task AnswerAsync(Action<SignInStep> owner, string value)
    {
        if (_show != owner || _prompt is not { } prompt || value.Length > 65536) return;
        _prompt = null;
        owner(new("waiting"));
        await SendAttemptAsync(new { type = "subscription", action = "answer", id = _id, prompt, value });
    }

    public async Task CancelAsync(Action<SignInStep> owner)
    {
        if (_show != owner || _saving) return;
        var id = _id;
        Clear();
        await TrySendAsync(new { type = "subscription", action = "cancel", id });
    }

    public async Task ReceiveAsync(SubscriptionEvent message)
    {
        if (message.Step == "drained" && _drainId is not null && message.Id == _drainId)
        {
            _drained.TrySetResult();
            return;
        }
        if (_closed || !_supported.Contains(message.Provider)) return;
        switch (message.Step)
        {
            case "reconnect":
                if (_reconnect.Add(message.Provider)) WarningsChanged?.Invoke();
                return;
            case "connected":
                if (_reconnect.Remove(message.Provider)) WarningsChanged?.Invoke();
                return;
            case "refresh":
                var accepted = Guid.TryParseExact(message.Expected, "D", out var revision)
                    && Save(message, revision);
                await TrySendAsync(new { type = "subscription", action = "saved", id = message.Id, accepted });
                return;
        }

        if (_show is not { } show || _id != message.Id || _provider != message.Provider || _saving) return;
        _prompt = message.Prompt;
        switch (message.Step)
        {
            case "select" when _prompt is not null && message.Choices is ["browser", "device_code"]:
            case "domain" when _prompt is not null && message.Provider == "plan-github-copilot":
                show(new(message.Step));
                break;
            case "browser" or "device" when Uri.TryCreate(message.Url, UriKind.Absolute, out var url)
                && url.Scheme == Uri.UriSchemeHttps && url.Host.Length > 0 && url.UserInfo.Length == 0
                && (message.Step != "device" || message.Code is { Length: > 0 }):
                _browser = url;
                show(new(message.Step, url, message.Code));
                break;
            case "manual" when _prompt is not null:
                show(new("manual", _browser));
                break;
            case "progress":
                show(new("waiting"));
                break;
            case "complete":
                _saving = true;
                show(new("saving"));
                if (!Save(message, null))
                {
                    Finish(new("failed", Reason: "save"));
                    return;
                }
                _reconnect.Remove(message.Provider);
                CredentialsChanged();
                // Persist first so a service restart picks up the same login.
                try
                {
                    if (await TrySendAsync(store.BuildServiceHandover())) Finish(new("complete"));
                    else Finish(new("failed", Reason: "disconnected"));
                }
                catch (Exception error) when (StorageFailure(error))
                {
                    // Failure to reopen another credential must not terminate the
                    // service's event reader or leave this dialog in a saving state.
                    Finish(new("failed", Reason: "save"));
                }
                break;
            case "failed":
                Finish(new("failed", Reason: message.Reason));
                break;
            default:
                Finish(new("failed"));
                await TrySendAsync(new { type = "subscription", action = "cancel", id = message.Id });
                break;
        }
    }

    private static bool StorageFailure(Exception error) =>
        error is CryptographicException or IOException or UnauthorizedAccessException
            or InvalidDataException or InvalidOperationException or JsonException or ArgumentException
            or System.ComponentModel.Win32Exception;

    private bool Save(SubscriptionEvent message, Guid? expected)
    {
        try
        {
            return message.Credential is { } text && store.SaveSubscription(message.Provider, text, expected);
        }
        catch (Exception error) when (StorageFailure(error))
        {
            Trace.WriteLine("A subscription could not be saved.", "Margent credentials");
            return false;
        }
    }

    private async Task SendAttemptAsync(object command)
    {
        var id = _id;
        if (!await TrySendAsync(command) && id == _id) Finish(new("failed", Reason: "disconnected"));
    }

    private async Task<bool> TrySendAsync(object command)
    {
        if (_closed) return false;
        try
        {
            await send(command);
            return true;
        }
        catch (Exception error) when (error is IOException or InvalidOperationException or OperationCanceledException)
        {
            return false;
        }
    }

    private void Clear()
    {
        _show = null;
        _id = _provider = _prompt = null;
        _browser = null;
        _saving = false;
    }

    private void Finish(SignInStep result)
    {
        var show = _show;
        Clear();
        show?.Invoke(result);
    }

    public void Disconnect()
    {
        _closed = true;
        _drained.TrySetResult();
        Finish(new("failed", Reason: "disconnected"));
    }

    public async Task DrainAsync()
    {
        if (_closed || (!Busy && !_supported.Any(store.HasBuiltInCredential))) return;
        _drainId = Guid.NewGuid().ToString();
        if (!await TrySendAsync(new { type = "subscription", action = "drain", id = _drainId })) return;
        // Keep the pipe open through the provider refresh and the service's save acknowledgement.
        try { await _drained.Task.WaitAsync(TimeSpan.FromSeconds(46)); }
        catch (TimeoutException) { Trace.WriteLine("Timed out waiting for subscription saves.", "Margent"); }
    }
}
