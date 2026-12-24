using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Margent;

/// Subscription responses can be much larger than a Credential Manager entry. Keep each
/// response as a single DPAPI-protected, replaceable record outside the library. The store
/// owns the lock shared by refresh, sign-out, replacement and the service handover.
internal sealed class SubscriptionAccounts(string dataFolder)
{
    private const int MaximumLength = 256 * 1024;
    private readonly string _folder = Path.Combine(dataFolder, "Credentials");

    private string AccountPath(string provider) => Path.Combine(_folder, provider + ".dat");

    private byte[] Scope(string provider) =>
        Encoding.UTF8.GetBytes(AppPaths.InstanceKey(dataFolder) + "/subscription/" + provider);

    public bool Has(string provider) => File.Exists(AccountPath(provider));

    public void Remove(string provider)
    {
        if (Directory.Exists(_folder)) File.Delete(AccountPath(provider));
    }

    public string? Read(string provider)
    {
        if (!Has(provider)) return null;
        var file = AccountPath(provider);
        if (new FileInfo(file).Length > 4 * MaximumLength + 4096) throw new InvalidDataException();
        var bytes = ProtectedData.Unprotect(File.ReadAllBytes(file), Scope(provider), DataProtectionScope.CurrentUser);
        try
        {
            var value = Encoding.UTF8.GetString(bytes);
            _ = VersionOf(value);
            return value;
        }
        finally
        {
            CryptographicOperations.ZeroMemory(bytes);
        }
    }

    private static (Guid Id, string Login) VersionOf(string text)
    {
        if (text.Length > MaximumLength) throw new InvalidDataException();
        using var document = JsonDocument.Parse(text);
        var account = document.RootElement;
        if (account.ValueKind != JsonValueKind.Object
            || !account.TryGetProperty("type", out var kind) || !kind.ValueEquals("oauth")
            || !account.TryGetProperty("access", out var access) || string.IsNullOrEmpty(access.GetString())
            || !account.TryGetProperty("refresh", out var refresh) || refresh.ValueKind != JsonValueKind.String
            || !account.TryGetProperty("expires", out var expires) || !expires.TryGetDouble(out var time) || !double.IsFinite(time)
            || !account.TryGetProperty("margentId", out var id) || !id.TryGetGuid(out var revision)
            || !account.TryGetProperty("margentLogin", out var login) || login.GetString() is not { Length: > 0 } session)
        {
            throw new InvalidDataException();
        }
        return (revision, session);
    }

    public bool Save(string provider, string value, Guid? replacing, Action? beforeCommit)
    {
        var next = VersionOf(value);
        if (replacing is { } expected)
        {
            if (Read(provider) is not { } previous) return false;
            var current = VersionOf(previous);
            if (current.Id != expected || current.Login != next.Login) return false;
        }

        Directory.CreateDirectory(_folder);
        var path = AccountPath(provider);
        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        var bytes = Encoding.UTF8.GetBytes(value);
        try
        {
            var encrypted = ProtectedData.Protect(bytes, Scope(provider), DataProtectionScope.CurrentUser);
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                stream.Write(encrypted);
                stream.Flush(flushToDisk: true);
            }
            var verified = ProtectedData.Unprotect(File.ReadAllBytes(temp), Scope(provider), DataProtectionScope.CurrentUser);
            try
            {
                if (!bytes.AsSpan().SequenceEqual(verified)) throw new InvalidDataException();
            }
            finally
            {
                CryptographicOperations.ZeroMemory(verified);
            }
            // The provider list must never record a first consent for malformed
            // credentials or a record that Windows could not protect and read back.
            beforeCommit?.Invoke();
            File.Move(temp, path, overwrite: true);
            return true;
        }
        finally
        {
            CryptographicOperations.ZeroMemory(bytes);
            File.Delete(temp);
        }
    }
}
