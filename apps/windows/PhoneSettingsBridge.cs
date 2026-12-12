using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using QRCoder;

namespace Margent;

internal sealed class PhoneSettingsBridge
{
    private readonly PairingClipboard _clipboard = new();
    private string? _payload;
    private int _codeId;
    private const int DefaultPort = 48620;
    // Ask Windows for an ephemeral port if all the preferred ports are in use or reserved.
    private static readonly int[] CandidatePorts = [DefaultPort, 18620, 28620, 38620, 8443, 58620, 0];

    public async Task<object?> HandleAsync(MobileAccessClient client, JsonElement message)
    {
        var action = message.GetProperty("action").GetString();
        string? generated = null;
        switch (action)
        {
            case "status":
            case "copy":
                break;
            case "configure":
                var endpoint = message.GetProperty("endpoint").Deserialize<MobileEndpoint>(JsonSerializerOptions.Web);
                if (endpoint is not null && (endpoint.Port is < 1024 or > 65535
                    || (endpoint.Address != "auto" && !IPAddress.TryParse(endpoint.Address, out _)))) return null;
                ClearCode();
                await client.SetEndpointAsync(endpoint);
                break;
            case "pair":
                ClearCode();
                generated = await client.CreatePairingCodeAsync();
                break;
            case "revoke":
                var id = message.GetProperty("deviceId").GetString();
                if (id is null || id.Length != 32 || !id.All(char.IsAsciiHexDigit)) return null;
                await client.RevokeAsync(id);
                break;
            default:
                return null;
        }

        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(3));
        var status = await client.GetStatusAsync(deadline.Token);
        object? code = null;
        if (!status.Online || !status.PairingCodeActive)
        {
            ClearCode();
        }
        else if (generated is not null)
        {
            // Keep the original wire text in the shell. A copy must match the image on screen.
            code = PairingImage(generated, ++_codeId);
            _payload = generated;
            _ = ExpireAsync(_codeId);
        }
        var copied = action == "copy" && _payload is not null
            && message.GetProperty("codeId").GetInt32() == _codeId
            && _clipboard.TryCopy(_payload);
        MobileEndpoint? suggested = null;
        if (status.Endpoint is null && message.TryGetProperty("suggestPort", out var probe) && probe.GetBoolean())
        {
            var address = status.Addresses.FirstOrDefault(value => !value.Contains(':')) ?? status.Addresses.FirstOrDefault();
            if (address is not null)
            {
                var port = await Task.Run(() => ChooseAvailablePort(address), deadline.Token);
                suggested = new MobileEndpoint(address, port);
            }
        }
        return JsonSerializer.SerializeToElement(new { status, suggested, code, copied }, JsonSerializerOptions.Web);
    }

    // Polling stops when the tab closes. Still release an unused code at the protocol deadline.
    private async Task ExpireAsync(int id)
    {
        await Task.Delay(TimeSpan.FromMinutes(2));
        if (id == _codeId) ClearCode();
    }

    public void ClearCode()
    {
        _payload = null;
        _clipboard.ClearIfUnchanged();
    }

    // Return only geometry. Inline SVG keeps the quiet zone at every DPI without a data URL or
    // relaxing the reader's same-origin image policy.
    private static object PairingImage(string payload, int id)
    {
        using var data = QRCodeGenerator.GenerateQrCode(payload, QRCodeGenerator.ECCLevel.M);
        var path = new StringBuilder();
        var size = data.ModuleMatrix.Count;
        for (var y = 0; y < size; y++)
        {
            var row = data.ModuleMatrix[y];
            for (var x = 0; x < size;)
            {
                if (!row[x])
                {
                    x++;
                    continue;
                }
                var start = x;
                while (x < size && row[x]) x++;
                path.Append($"M{start} {y}H{x}v1H{start}Z");
            }
        }
        return new { id, size, path = path.ToString() };
    }

    private static int ChooseAvailablePort(string address)
    {
        if (!IPAddress.TryParse(address, out var ip)) return DefaultPort;
        foreach (var candidate in CandidatePorts)
        {
            try
            {
                using var listener = new TcpListener(ip, candidate) { ExclusiveAddressUse = true };
                if (ip.AddressFamily == AddressFamily.InterNetworkV6)
                {
                    listener.Server.DualMode = false;
                }
                listener.Start();
                var assigned = ((IPEndPoint)listener.LocalEndpoint).Port;
                if (assigned >= 1024) return assigned;
            }
            catch (SocketException)
            {
                // Try the next port.
            }
        }
        return DefaultPort;
    }
}
