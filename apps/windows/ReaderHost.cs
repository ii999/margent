using System.Diagnostics;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml.Controls;
using Microsoft.Web.WebView2.Core;
using Microsoft.Windows.Storage.Pickers;

namespace Margent;

internal sealed class ReaderHost
{
    private static readonly Regex RasterCoverPath = new(
        @"\A/api/sources/[a-z0-9]{10}/versions/[a-z0-9]{10}/assets/[a-f0-9]{32}\.(png|jpg|gif|webp|avif)\z");
    private static readonly Regex CoverAssetPath = new(
        @"\A/api/sources/[a-z0-9]{10}/versions/[a-z0-9]{10}/assets/[a-f0-9]{32}\.(png|jpg|gif|webp|avif|svg)\z");
    private static readonly TimeSpan RasterizeTimeout = TimeSpan.FromSeconds(8);
    private static readonly HttpClient Covers = new(new HttpClientHandler
    {
        AllowAutoRedirect = false,
        UseCookies = false,
        UseProxy = false,
    })
    {
        MaxResponseContentBufferSize = 8 * 1024 * 1024,
        Timeout = TimeSpan.FromSeconds(8),
    };
    private const string BridgeScript = """
        (() => {
          if (window !== window.top || location.protocol !== "http:" || location.hostname !== "127.0.0.1") return;
          const channel = window.chrome.webview;
          let nextId = 0;
          const pending = new Map();
          const rasterizeCover = async (path, width, height) => {
            const img = new Image();
            img.decoding = "sync";
            const loaded = new Promise((resolve, reject) => {
              img.onload = () => resolve();
              img.onerror = () => reject(new Error("load"));
            });
            img.src = path;
            await loaded;
            if (typeof img.decode === "function") {
              await img.decode().catch(() => {});
            }
            const nw = img.naturalWidth || width;
            const nh = img.naturalHeight || height;
            if (nw <= 0 || nh <= 0) return null;
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext("2d");
            if (!ctx) return null;
            const scale = Math.max(width / nw, height / nh);
            const drawW = nw * scale;
            const drawH = nh * scale;
            ctx.drawImage(img, (width - drawW) / 2, (height - drawH) / 2, drawW, drawH);
            const dataUrl = canvas.toDataURL("image/png");
            const comma = dataUrl.indexOf(",");
            if (comma === -1) return null;
            const base64 = dataUrl.slice(comma + 1);
            return base64.length <= 3_500_000 ? base64 : null;
          };
          channel.addEventListener("message", ({ data }) => {
            if (data.type === "preferencesChanged") {
              window.margent?.preferencesChanged(data.preferences);
              return;
            }
            if (data.type === "action") {
              window.margent?.dispatchAction(data.action);
              return;
            }
            if (data.type === "rasterizeCover") {
              rasterizeCover(data.path, data.width, data.height)
                .then((pngBase64) =>
                  channel.postMessage({ type: "rasterizeCoverResult", requestId: data.requestId, pngBase64 }))
                .catch(() =>
                  channel.postMessage({ type: "rasterizeCoverResult", requestId: data.requestId, pngBase64: null }));
              return;
            }
            const resolve = pending.get(data.id);
            if (!resolve) return;
            pending.delete(data.id);
            resolve(data.value);
          });
          window.__margentWindows = {
            postMessage(message) {
              return new Promise((resolve) => {
                const id = ++nextId;
                pending.set(id, resolve);
                channel.postMessage({ id, message });
              });
            },
          };
        })();
        """;

    private const int MaximumMessageLength = 4_000_000;

    private readonly ReaderMicrophone _microphone = new(TimeProvider.System);
    private readonly WebView2 _view;
    private readonly AppWindow _window;
    private readonly ReaderPreferences _preferences;
    private readonly Dictionary<int, TaskCompletionSource<byte[]?>> _pendingRasterizations = new();
    private CoreWebView2 _core = null!;
    private Uri? _origin;
    private ServiceProcess? _service;
    private TaskCompletionSource? _ready;
    private int _nextRasterizeId;
    private string _route = "";
    private bool _closing;

    public ReaderHost(WebView2 view, AppWindow window, ReaderPreferences preferences)
    {
        _view = view;
        _window = window;
        _preferences = preferences;
    }

    public async Task InitializeAsync(string dataFolder)
    {
        var environment = await CoreWebView2Environment.CreateWithOptionsAsync(
            "", Path.Combine(dataFolder, "WebView2"), new CoreWebView2EnvironmentOptions());
        await _view.EnsureCoreWebView2Async(environment);
        _core = _view.CoreWebView2;
        _core.Settings.AreHostObjectsAllowed = false;
        _core.Settings.AreDevToolsEnabled = false;
        _core.Settings.AreDefaultContextMenusEnabled = false;
        _core.Settings.IsStatusBarEnabled = false;
        _core.Settings.IsZoomControlEnabled = false;
        _core.FrameNavigationStarting += (_, args) => args.Cancel = true;
        _core.DownloadStarting += (_, args) => args.Cancel = true;
        _core.SourceChanged += (_, _) => _microphone.Cancel();
        _core.PermissionRequested += (sender, args) =>
        {
            // The service uses an ephemeral port. A profile grant would outlive that origin.
            args.SavesInProfile = false;
            args.State = !_closing && _ready?.Task.IsCompletedSuccessfully == true
                && args.PermissionKind == CoreWebView2PermissionKind.Microphone
                && MatchesOrigin(args.Uri) && MatchesOrigin(sender.Source)
                ? _microphone.Permission(sender.Source, args.IsUserInitiated, _preferences.VoiceAuthorized)
                : CoreWebView2PermissionState.Deny;
        };
        _core.NewWindowRequested += (_, args) =>
        {
            args.Handled = true;
            if (args.IsUserInitiated && _origin is not null && !MatchesOrigin(args.Uri))
            {
                OpenExternal(args.Uri);
            }
        };
        _core.NavigationStarting += (_, args) =>
        {
            if (MatchesOrigin(args.Uri))
            {
                return;
            }
            args.Cancel = true;
            if (args.IsUserInitiated && _origin is not null)
            {
                OpenExternal(args.Uri);
            }
        };
        _core.NavigationCompleted += (_, args) =>
        {
            if (!args.IsSuccess && args.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled)
            {
                _ready?.TrySetException(new InvalidOperationException("WebView2 could not open the reader."));
            }
        };
        _core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
            CoreWebView2WebResourceRequestSourceKinds.All);
        _core.WebResourceRequested += (_, args) =>
        {
            if (!MatchesOrigin(args.Request.Uri, args.ResourceContext == CoreWebView2WebResourceContext.Websocket))
            {
                args.Response = _core.Environment.CreateWebResourceResponse(
                    null, 403, "Forbidden", "Content-Type: text/plain");
            }
        };
        _core.WebMessageReceived += HandleMessage;
        await _core.AddScriptToExecuteOnDocumentCreatedAsync(BridgeScript);
    }

    public async Task ConnectAsync(ServiceProcess service, CancellationToken stopping)
    {
        _service = service;
        _origin = service.Origin;
        _ready = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var cookies = _core.CookieManager;
        cookies.DeleteCookiesWithDomainAndPath("margent_secret", "127.0.0.1", "/");
        var cookie = cookies.CreateCookie("margent_secret", service.Secret, "127.0.0.1", "/");
        cookie.IsHttpOnly = true;
        cookie.SameSite = CoreWebView2CookieSameSiteKind.Strict;
        cookies.AddOrUpdateCookie(cookie);
        _core.Navigate(new Uri(_origin, _route).AbsoluteUri);
        await _ready.Task.WaitAsync(TimeSpan.FromSeconds(15), stopping);
    }

    public void Disconnect()
    {
        if (_origin is not null && Uri.TryCreate(_core.Source, UriKind.Absolute, out var previous)
            && MatchesOrigin(previous.AbsoluteUri))
        {
            _route = previous.Fragment;
        }
        _microphone.Cancel();
        _origin = null;
        _service = null;
        _ready = null;
        foreach (var pending in _pendingRasterizations.Values)
        {
            pending.TrySetResult(null);
        }
        _pendingRasterizations.Clear();
        _core.CookieManager.DeleteCookiesWithDomainAndPath("margent_secret", "127.0.0.1", "/");
    }

    public IReadOnlyList<OfferedProvider> OfferedProviders => _service?.OfferedProviders ?? [];

    public Task PushCredentialsAsync(object handover) =>
        _service?.SendCredentialsAsync(handover) ?? Task.CompletedTask;

    public void SendPreferences()
    {
        if (_origin is not null && _ready?.Task.IsCompletedSuccessfully == true)
        {
            Send(new { type = "preferencesChanged", preferences = _preferences.Snapshot() });
        }
    }

    public void ToggleVoice(bool active)
    {
        _microphone.Cancel();
        if (!active && !_closing && _preferences.VoiceAuthorized && MatchesOrigin(_core.Source))
        {
            _microphone.RequestFromToolbar(_core.Source);
        }
        SendAction(new { type = active ? "stopVoice" : "toggleVoice" });
    }

    public void SendAction(object action)
    {
        if (!_closing && _origin is not null && _ready?.Task.IsCompletedSuccessfully == true)
        {
            Send(new { type = "action", action });
        }
    }

    public async Task<byte[]?> GetCoverAsync(string path)
    {
        var service = _service;
        if (service is null || !RasterCoverPath.IsMatch(path))
        {
            return null;
        }
        using var request = new HttpRequestMessage(HttpMethod.Get, new Uri(service.Origin, path));
        request.Headers.Add("Cookie", $"margent_secret={service.Secret}");
        using var response = await Covers.SendAsync(request);
        if (!response.IsSuccessStatusCode || !ReferenceEquals(service, _service))
        {
            return null;
        }
        return await response.Content.ReadAsByteArrayAsync();
    }

    public async Task<byte[]?> RasterizeCoverAsync(string path, int width, int height)
    {
        var service = _service;
        if (_closing || service is null || _origin is null || !CoverAssetPath.IsMatch(path))
        {
            return null;
        }
        var clampedWidth = Math.Clamp(width, 48, 640);
        var clampedHeight = Math.Clamp(height, 48, 960);
        var requestId = ++_nextRasterizeId;
        var completion = new TaskCompletionSource<byte[]?>(TaskCreationOptions.RunContinuationsAsynchronously);
        _pendingRasterizations[requestId] = completion;
        try
        {
            Send(new
            {
                type = "rasterizeCover",
                requestId,
                path,
                width = clampedWidth,
                height = clampedHeight,
            });
            var bytes = await completion.Task.WaitAsync(RasterizeTimeout);
            return ReferenceEquals(service, _service) ? bytes : null;
        }
        catch (TimeoutException)
        {
            return null;
        }
        finally
        {
            _pendingRasterizations.Remove(requestId);
        }
    }

    public void ChangePreference(string key, string value) =>
        ChangePreferences(JsonSerializer.SerializeToElement(new Dictionary<string, string> { [key] = value }));

    public void ChangePreferences(JsonElement changes)
    {
        try
        {
            if (!_preferences.Merge(changes)) return;
        }
        catch (IOException error)
        {
            Trace.WriteLine(error.Message, "Margent preferences");
        }
        PreferencesChanged?.Invoke();
        SendPreferences();
    }

    public async Task SavePositionAsync()
    {
        _closing = true;
        if (_origin is not null && _ready?.Task.IsCompletedSuccessfully == true)
        {
            await _core.CallDevToolsProtocolMethodAsync("Runtime.evaluate",
                """{"expression":"window.margent?.prepareToClose()","awaitPromise":true}""")
                .AsTask()
                .WaitAsync(TimeSpan.FromSeconds(2));
        }
    }

    private bool MatchesOrigin(string? source, bool webSocket = false) =>
        _origin is not null && Uri.TryCreate(source, UriKind.Absolute, out var uri)
        && uri.Scheme == (webSocket ? "ws" : _origin.Scheme)
        && uri.Host == _origin.Host && uri.Port == _origin.Port && uri.UserInfo.Length == 0;

    private async void HandleMessage(CoreWebView2 sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        if (_closing || !MatchesOrigin(args.Source) || !MatchesOrigin(sender.Source))
        {
            return;
        }

        var origin = _origin;
        var navigation = _ready;
        using var document = JsonDocument.Parse(args.WebMessageAsJson);
        var envelope = document.RootElement;
        if (envelope.ValueKind == JsonValueKind.Object
            && envelope.TryGetProperty("type", out var messageType)
            && messageType.ValueKind == JsonValueKind.String
            && messageType.GetString() == "rasterizeCoverResult")
        {
            CompleteRasterizeCover(envelope, args.WebMessageAsJson.Length <= MaximumMessageLength);
            return;
        }
        if (envelope.ValueKind != JsonValueKind.Object
            || !envelope.TryGetProperty("id", out var requestId)
            || requestId.ValueKind != JsonValueKind.Number || !requestId.TryGetInt32(out var id)
            || !envelope.TryGetProperty("message", out var message) || message.ValueKind != JsonValueKind.Object
            || !message.TryGetProperty("command", out var command) || command.ValueKind != JsonValueKind.String)
        {
            return;
        }

        object? value = null;
        try
        {
            // Oversized requests are refused with a null reply so the page's promise still settles.
            if (args.WebMessageAsJson.Length <= MaximumMessageLength)
            {
                value = command.GetString() switch
                {
                    "readerReady" => navigation?.TrySetResult(),
                    "getPreferences" => _preferences.Snapshot(),
                    "setPreferences" => SetPreferences(message),
                    "updateWindowsChrome" => UpdateWindowsChrome(message),
                    "toggleWindowsContents" => ToggleWindowsContents(),
                    "windowsFullScreen" => ChangeFullScreen(message.TryGetProperty("exitOnly", out var exit) && exit.ValueKind == JsonValueKind.True),
                    "openCredentials" => OpenCredentials(StringProperty(message, "provider")),
                    "phoneSettings" when PhoneSettingsRequested is { } request => await request(message),
                    "chooseFiles" => await ChooseFilesAsync(),
                    "chooseFolder" => await ChooseFolderAsync(),
                    "openExternal" => OpenExternal(StringProperty(message, "url")),
                    "saveFile" => await SaveFileAsync(message),
                    _ => null,
                };
            }
        }
        catch (Exception error)
        {
            Trace.WriteLine(error.GetType().Name, "Margent reader command");
        }

        if (!_closing && ReferenceEquals(origin, _origin) && ReferenceEquals(navigation, _ready))
        {
            Send(new { id, value });
        }
    }

    private void Send<T>(T message) => _core.PostWebMessageAsJson(JsonSerializer.Serialize(message));

    private void CompleteRasterizeCover(JsonElement envelope, bool withinLimit)
    {
        if (!envelope.TryGetProperty("requestId", out var idElement)
            || idElement.ValueKind != JsonValueKind.Number
            || !idElement.TryGetInt32(out var requestId)
            || !_pendingRasterizations.Remove(requestId, out var completion))
        {
            return;
        }
        if (withinLimit
            && envelope.TryGetProperty("pngBase64", out var dataElement)
            && dataElement.ValueKind == JsonValueKind.String
            && dataElement.GetString() is { Length: > 0 } base64)
        {
            try
            {
                completion.TrySetResult(Convert.FromBase64String(base64));
                return;
            }
            catch (FormatException)
            {
            }
        }
        completion.TrySetResult(null);
    }

    private bool SetPreferences(JsonElement message)
    {
        if (!message.TryGetProperty("preferences", out var changes) || changes.ValueKind != JsonValueKind.Object)
        {
            return false;
        }
        if (_preferences.Merge(changes)) PreferencesChanged?.Invoke();
        return true;
    }

    public event Action? PreferencesChanged;
    public event Action<JsonElement>? ChromeChanged;
    public event Action? ContentsRequested;
    public event Action<bool>? FullScreenRequested;
    public event Action<string?>? CredentialsRequested;
    public Func<JsonElement, Task<object?>>? PhoneSettingsRequested { get; set; }

    private bool OpenCredentials(string? provider)
    {
        CredentialsRequested?.Invoke(provider);
        return true;
    }

    private bool UpdateWindowsChrome(JsonElement message)
    {
        if (!message.TryGetProperty("state", out var state) || state.ValueKind != JsonValueKind.Object)
        {
            return false;
        }
        if (!state.TryGetProperty("voiceActive", out var active) || active.ValueKind != JsonValueKind.True)
        {
            _microphone.Cancel();
        }
        ChromeChanged?.Invoke(state);
        return true;
    }

    private bool ChangeFullScreen(bool exitOnly)
    {
        FullScreenRequested?.Invoke(exitOnly);
        return true;
    }

    private bool ToggleWindowsContents()
    {
        ContentsRequested?.Invoke();
        return true;
    }

    private async Task<string[]> ChooseFilesAsync()
    {
        var picker = new FileOpenPicker(_window.Id);
        foreach (var ext in new[] { ".epub", ".azw3", ".mobi", ".azw", ".md", ".markdown", ".txt", "*" })
        {
            picker.FileTypeFilter.Add(ext);
        }
        var files = await picker.PickMultipleFilesAsync();
        return files.Select(file => file.Path).ToArray();
    }

    private async Task<string[]> ChooseFolderAsync()
    {
        var picker = new FolderPicker(_window.Id);
        var folder = await picker.PickSingleFolderAsync();
        return folder is null ? [] : [folder.Path];
    }

    private async Task<bool> SaveFileAsync(JsonElement message)
    {
        var contents = StringProperty(message, "contents");
        if (contents is null)
        {
            return false;
        }
        var picker = new FileSavePicker(_window.Id)
        {
            SuggestedFileName = Path.GetFileName(StringProperty(message, "name") ?? "Margent report.json"),
        };
        if (picker.SuggestedFileName.EndsWith(".md", StringComparison.OrdinalIgnoreCase))
        {
            picker.FileTypeChoices.Add("Markdown", [".md"]);
        }
        else
        {
            picker.FileTypeChoices.Add("JSON", [".json"]);
        }
        var result = await picker.PickSaveFileAsync();
        if (result is null)
        {
            return false;
        }
        await File.WriteAllTextAsync(result.Path, contents);
        return true;
    }

    private static string? StringProperty(JsonElement element, string key) =>
        element.TryGetProperty(key, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString() : null;

    private static bool OpenExternal(string? address)
    {
        if (!Uri.TryCreate(address, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https" or "mailto"))
        {
            return false;
        }
        try
        {
            using var process = Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
            return true;
        }
        catch (System.ComponentModel.Win32Exception)
        {
            return false;
        }
    }
}
