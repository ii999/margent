using System.Diagnostics;
using System.Net;
using System.Reflection;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Margent;

internal sealed record AvailableUpdate(string Version, string Current, string Url);

/// Observe the same stable GitHub release channel as the Mac app. Only a validated version
/// can form a download link. No cookies, redirects or library details accompany a check.
internal sealed class UpdateCheck : IDisposable
{
    private const string Repository = "ii999/margent";
    private static readonly Regex Stable = new(@"\A(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}\z");
    public static readonly string ApplicationVersion = typeof(UpdateCheck).Assembly
        .GetCustomAttribute<AssemblyInformationalVersionAttribute>()!.InformationalVersion.Split('+')[0];

    private readonly HttpClient _client;
    private readonly string _current;
    private readonly Uri _latest;
    private AvailableUpdate? _found;
    private string? _dismissed;
    private CancellationTokenSource? _polling;
    public event Action<AvailableUpdate?>? Changed;

    public UpdateCheck(HttpMessageHandler? handler = null, string? current = null)
    {
        _current = current ?? ApplicationVersion;
        _client = new HttpClient(handler ?? new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
        {
            Timeout = TimeSpan.FromSeconds(30),
            MaxResponseContentBufferSize = 2 * 1024 * 1024,
        };
        var api = new Uri("https://api.github.com/");
#if DEBUG
        if (Uri.TryCreate(Environment.GetEnvironmentVariable("MARGENT_RELEASES_API"), UriKind.Absolute, out var local)
            && local.IsLoopback && local.Scheme is "http" or "https") api = local;
#endif
        _latest = new Uri(api, $"repos/{Repository}/releases/latest");
    }

    public AvailableUpdate? Visible => _polling is not null && _found is { } update
        && (_dismissed is null || !Stable.IsMatch(_dismissed) || Version.Parse(update.Version) > Version.Parse(_dismissed))
        ? update : null;

    public void Apply(bool enabled, string? dismissed)
    {
        var before = Visible;
        _dismissed = dismissed;
        if (!enabled) Stop();
        else if (_polling is null && Stable.IsMatch(_current))
        {
            _polling = new CancellationTokenSource();
            _ = PollAsync(_polling.Token);
        }
        if (before != Visible) Changed?.Invoke(Visible);
    }

    private async Task PollAsync(CancellationToken token)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromDays(1));
        try
        {
            do { await CheckAsync(token); }
            while (await timer.WaitForNextTickAsync(token));
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { }
    }

    internal async Task CheckAsync(CancellationToken token)
    {
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, _latest);
            request.Headers.UserAgent.ParseAdd($"Margent/{_current}");
            request.Headers.Accept.ParseAdd("application/vnd.github+json");
            request.Headers.AcceptLanguage.ParseAdd("en");
            request.Headers.Add("X-GitHub-Api-Version", "2022-11-28");
            using var response = await _client.SendAsync(request, token);
            AvailableUpdate? next = null;
            if (response.StatusCode == HttpStatusCode.OK)
            {
                using var release = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(token));
                if (release.RootElement.ValueKind != JsonValueKind.Object
                    || !release.RootElement.TryGetProperty("tag_name", out var name)
                    || name.ValueKind != JsonValueKind.String || name.GetString() is not { } tag
                    || !tag.StartsWith('v') || !Stable.IsMatch(tag[1..])) return;
                if (Version.Parse(tag[1..]) > Version.Parse(_current))
                    next = new(tag[1..], _current, $"https://github.com/{Repository}/releases/tag/{tag}");
            }
            else if (response.StatusCode != HttpStatusCode.NotFound) return;

            token.ThrowIfCancellationRequested();
            if (next == _found) return;
            _found = next;
            Changed?.Invoke(Visible);
        }
        catch (Exception error) when (error is OperationCanceledException or HttpRequestException or JsonException)
        {
            if (!token.IsCancellationRequested) Trace.WriteLine("Release check unavailable.", "Margent");
        }
    }

    private void Stop()
    {
        _polling?.Cancel();
        _polling?.Dispose();
        _polling = null;
    }

    public void Dispose()
    {
        Stop();
        _client.Dispose();
    }
}
