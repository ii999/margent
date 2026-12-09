using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

namespace Margent;

internal sealed record MobileTLSIdentity(string Key, string Cert)
{
    private static readonly object KeyLock = new();
    public override string ToString() => "Margent desktop TLS identity";
    internal static MobileTLSIdentity Load(string dataFolder)
    {
        lock (KeyLock) { return ReadOrCreate(dataFolder); }
    }

    private static MobileTLSIdentity ReadOrCreate(string dataFolder)
    {
        var target = AppPaths.InstanceKey(dataFolder) + "/mobile-tls";
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var stored = WindowsVault.Read(target, distinguishMissing: true);
        if (stored is null)
        {
            stored = key.ExportPkcs8PrivateKeyPem();
            WindowsVault.Write(target, stored);
        }
        else
        {
            key.ImportFromPem(stored);
        }
        var request = new CertificateRequest("CN=Margent Desktop", key, HashAlgorithmName.SHA256);
        using var certificate = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-5),
            DateTimeOffset.UtcNow.AddYears(1));
        return new MobileTLSIdentity(stored, certificate.ExportCertificatePem());
    }

    internal static string[] StableIPv6() => NetworkInterface.GetAllNetworkInterfaces()
        .Where(adapter => adapter.OperationalStatus == OperationalStatus.Up)
        .SelectMany(adapter => adapter.GetIPProperties().UnicastAddresses)
        .Where(ip => ip.Address.AddressFamily == AddressFamily.InterNetworkV6
            // Windows marks temporary autoconfigured addresses with this prefix/suffix pair.
            && !(ip.PrefixOrigin == PrefixOrigin.RouterAdvertisement && ip.SuffixOrigin == SuffixOrigin.Random)
            && !ip.IsTransient && ip.DuplicateAddressDetectionState == DuplicateAddressDetectionState.Preferred)
        .Select(ip => ip.Address.ToString()).ToArray();
}
