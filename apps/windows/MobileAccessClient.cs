using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Margent;

internal sealed record MobileEndpoint(
    string Address, int Port,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? PublicOrigin = null);

internal sealed record MobileDevice(string Id, string Name);

internal sealed record MobileHostStatus(
    bool Enabled,
    MobileEndpoint? Endpoint,
    MobileEndpoint? LocalEndpoint,
    bool DomainOnline,
    bool Online,
    bool PairingCodeActive,
    string? Problem,
    string[] Addresses,
    MobileDevice[] Devices);

internal sealed class MobileAccessClient(ServiceProcess service)
{
    private const string Path = "/api/mobile";
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private static readonly HttpClient Http = new(new HttpClientHandler
    {
        AllowAutoRedirect = false,
        UseCookies = false,
        UseProxy = false,
    })
    {
        Timeout = TimeSpan.FromSeconds(12),
    };

    public event Action<bool>? HostingChanged;

    public async Task<MobileHostStatus> GetStatusAsync(CancellationToken token = default)
    {
        using var response = await SendAsync(HttpMethod.Get, Path, token);
        response.EnsureSuccessStatusCode();
        var status = await response.Content.ReadFromJsonAsync<MobileHostStatus>(Json, token)
            ?? throw new JsonException("Missing mobile access status.");
        HostingChanged?.Invoke(status.Enabled);
        return status;
    }

    public async Task SetEndpointAsync(MobileEndpoint? endpoint)
    {
        using var response = await SendAsync(HttpMethod.Put, Path, default, JsonContent.Create(endpoint, options: Json));
        // A bind conflict still saves and enables the selection so the service can retry.
        if (response.StatusCode != HttpStatusCode.Conflict)
        {
            response.EnsureSuccessStatusCode();
        }
        HostingChanged?.Invoke(endpoint is not null);
    }

    public async Task<string> CreatePairingCodeAsync()
    {
        using var response = await SendAsync(HttpMethod.Post, Path + "/code", default);
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadAsStringAsync();
    }

    public async Task RevokeAsync(string deviceId)
    {
        using var response = await SendAsync(HttpMethod.Delete, Path + "/devices/" + Uri.EscapeDataString(deviceId), default);
        if (response.StatusCode != HttpStatusCode.NotFound)
        {
            response.EnsureSuccessStatusCode();
        }
    }

    private async Task<HttpResponseMessage> SendAsync(
        HttpMethod method, string path, CancellationToken token, HttpContent? content = null)
    {
        using var request = new HttpRequestMessage(method, new Uri(service.Origin, path)) { Content = content };
        request.Headers.Add("Cookie", $"margent_secret={service.Secret}");
        return await Http.SendAsync(request, token);
    }
}
