using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Margent;

internal sealed record OfferedProvider(string Id, string Name, bool Subscription = false);

internal sealed record EndpointModel(string Id, int ContextWindow, int MaxTokens);

internal sealed record ModelEndpoint(string Id, string Name, string BaseUrl, EndpointModel[] Models)
{
    public const int DefaultContextWindow = 128_000;
    public const int DefaultMaxTokens = 16_384;

    private static readonly Regex ValidIdRegex = new(@"\Aendpoint-[0-9a-f]{12}\z", RegexOptions.Compiled);

    public static string NewId() => "endpoint-" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(6));

    public static bool IsValidId(string? id) => id is not null && ValidIdRegex.IsMatch(id);

    public string? Origin
    {
        get
        {
            if (!TryParseCleanBaseUri(BaseUrl, out var uri) || uri is null)
            {
                return null;
            }
            var portPart = uri.IsDefaultPort ? "" : $":{uri.Port.ToString(CultureInfo.InvariantCulture)}";
            return $"{uri.Scheme.ToLowerInvariant()}://{uri.Host.ToLowerInvariant()}{portPart}";
        }
    }

    public string Host =>
        Uri.TryCreate(BaseUrl.Trim(), UriKind.Absolute, out var uri) && !string.IsNullOrEmpty(uri.Host)
            ? uri.Host
            : BaseUrl.Trim();

    public bool IsUnencryptedRemote
    {
        get
        {
            if (!Uri.TryCreate(BaseUrl.Trim(), UriKind.Absolute, out var uri)
                || !string.Equals(uri.Scheme, "http", StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }
            var host = uri.Host.ToLowerInvariant();
            if (host == "localhost" || host.EndsWith(".localhost", StringComparison.Ordinal)
                || host is "::1" or "[::1]")
            {
                return false;
            }
            if (IPAddress.TryParse(host.Trim('[', ']'), out var ip) && IPAddress.IsLoopback(ip))
            {
                return false;
            }
            return true;
        }
    }

    public HashSet<string> Problems()
    {
        var problems = new HashSet<string>(StringComparer.Ordinal);
        if (!IsValidId(Id))
        {
            problems.Add("id");
        }
        var trimmedName = Name.Trim();
        if (trimmedName.Length == 0 || Name.Length > 100 || HasControlChar(Name))
        {
            problems.Add("name");
        }
        if (!TryParseCleanBaseUri(BaseUrl, out _))
        {
            problems.Add("baseUrl");
        }
        if (Models.Length is 0 or > 50)
        {
            problems.Add("models");
        }
        else
        {
            var seenIds = new HashSet<string>(StringComparer.Ordinal);
            foreach (var model in Models)
            {
                if (string.IsNullOrEmpty(model.Id) || model.Id.Length > 200 || HasControlChar(model.Id)
                    || !seenIds.Add(model.Id)
                    || model.ContextWindow is < 1024 or > 10_000_000
                    || model.MaxTokens < 1 || model.MaxTokens > model.ContextWindow)
                {
                    problems.Add("models");
                    break;
                }
            }
        }
        return problems;
    }

    public ModelEndpoint Normalized()
    {
        var baseTrimmed = BaseUrl.Trim();
        if (TryParseCleanBaseUri(baseTrimmed, out var uri) && uri is not null)
        {
            baseTrimmed = uri.AbsoluteUri.TrimEnd('/');
        }
        return new ModelEndpoint(
            Id,
            Name.Trim(),
            baseTrimmed,
            Models.Select(m => new EndpointModel(m.Id.Trim(), m.ContextWindow, m.MaxTokens)).ToArray());
    }

    private static bool HasControlChar(string text)
    {
        foreach (var ch in text)
        {
            if (ch < 0x20 || ch == 0x7F)
            {
                return true;
            }
        }
        return false;
    }

    public static bool TryParseCleanBaseUri(string? raw, out Uri? result)
    {
        result = null;
        if (string.IsNullOrWhiteSpace(raw) || raw.Length > 2048 || raw.IndexOfAny(['?', '#', '@']) >= 0)
        {
            return false;
        }
        if (!Uri.TryCreate(raw, UriKind.Absolute, out var uri))
        {
            return false;
        }
        if (uri.Scheme is not ("http" or "https") || string.IsNullOrEmpty(uri.Host))
        {
            return false;
        }
        if (!string.IsNullOrEmpty(uri.UserInfo) || !string.IsNullOrEmpty(uri.Query) || !string.IsNullOrEmpty(uri.Fragment))
        {
            return false;
        }
        var afterScheme = raw.IndexOf("//", StringComparison.Ordinal);
        var authority = afterScheme >= 0 ? raw[(afterScheme + 2)..].Split('/')[0] : "";
        if (authority.Contains('%'))
        {
            return false;
        }
        var writtenHost = authority.StartsWith('[') ? authority : authority.Split(':')[0];
        if (Regex.IsMatch(uri.Host, @"^\d+(\.\d+){3}$") && !string.Equals(writtenHost, uri.Host, StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }
        result = uri;
        return true;
    }
}

internal sealed class ModelCredentialsStore
{
    public const int MaximumKeyLength = 4096;
    public const int MaximumEndpoints = 50;

    private static readonly Regex ProviderIdRegex = new(@"\A[a-z0-9][a-z0-9-]{0,49}\z", RegexOptions.Compiled);
    private static readonly JsonSerializerOptions WebJson = new(JsonSerializerDefaults.Web) { WriteIndented = true };

    private readonly string _settingsFile;
    private readonly string _targetPrefix;
    private readonly object _gate = new();
    private readonly SubscriptionAccounts _accounts;
    private readonly HashSet<string> _unreadable = new(StringComparer.Ordinal);

    private sealed class StoredProviderSettings
    {
        public Guid? SubscriptionDevice { get; set; }
        public List<string> AgreedProviders { get; set; } = [];
        public List<ModelEndpoint> Endpoints { get; set; } = [];
        public Dictionary<string, string> AgreedOrigins { get; set; } = new(StringComparer.Ordinal);
        public Dictionary<string, string> KeyAccounts { get; set; } = new(StringComparer.Ordinal);
    }

    public ModelCredentialsStore(string dataFolder)
    {
        _settingsFile = Path.Combine(dataFolder, "model-providers.json");
        _accounts = new SubscriptionAccounts(dataFolder);
        var defaultFolder = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Margent");
        var isDefault = string.Equals(
            Path.TrimEndingDirectorySeparator(Path.GetFullPath(dataFolder)),
            Path.TrimEndingDirectorySeparator(Path.GetFullPath(defaultFolder)),
            StringComparison.OrdinalIgnoreCase);
        _targetPrefix = isDefault
            ? "Margent/model/"
            : $"Margent-{AppPaths.InstanceKey(dataFolder)[8..16]}/model/";
    }

    public Guid SubscriptionDevice
    {
        get
        {
            lock (_gate)
            {
                var settings = LoadSettingsLocked();
                if (settings.SubscriptionDevice is { } id) return id;
                var device = Guid.NewGuid();
                settings.SubscriptionDevice = device;
                WriteSettingsLocked(settings);
                return device;
            }
        }
    }

    private static bool IsPlan(string id) => id.StartsWith("plan-", StringComparison.Ordinal);
    private static bool IsBuiltIn(string id) => ProviderIdRegex.IsMatch(id) && !ModelEndpoint.IsValidId(id);

    public bool AccountUnavailable(string provider)
    {
        lock (_gate) return _unreadable.Contains(provider);
    }

    public bool SaveSubscription(string provider, string credential, Guid? replacing = null)
    {
        if (!IsBuiltIn(provider) || !IsPlan(provider)) return false;
        lock (_gate)
        {
            var settings = LoadSettingsLocked();
            var agreed = settings.AgreedProviders.Contains(provider, StringComparer.Ordinal);
            if (!agreed && replacing is not null) return false;
            void RecordAgreement()
            {
                if (agreed) return;
                settings.AgreedProviders.Add(provider);
                settings.AgreedProviders.Sort(StringComparer.Ordinal);
                WriteSettingsLocked(settings);
            }
            if (!_accounts.Save(provider, credential, replacing, RecordAgreement)) return false;
            _unreadable.Remove(provider);
            return true;
        }
    }

    public IReadOnlyList<ModelEndpoint> GetEndpoints()
    {
        lock (_gate)
        {
            return LoadSettingsLocked().Endpoints.ToArray();
        }
    }

    public HashSet<string> GetAgreedBuiltInProviders()
    {
        lock (_gate)
        {
            return new HashSet<string>(
                LoadSettingsLocked().AgreedProviders.Where(IsBuiltIn),
                StringComparer.Ordinal);
        }
    }

    /// <summary>Saved keys of providers that this version no longer offers.</summary>
    public IReadOnlyList<OfferedProvider> GetRetiredProviders(IReadOnlyList<OfferedProvider> offered) =>
        GetAgreedBuiltInProviders()
            .Where(id => offered.All(provider => provider.Id != id) && HasBuiltInCredential(id))
            .Order(StringComparer.Ordinal)
            .Select(id => new OfferedProvider(id, id == "zai" ? "Z.AI" : id, IsPlan(id)))
            .ToArray();

    public bool HasBuiltInCredential(string providerId)
    {
        if (!IsBuiltIn(providerId))
        {
            return false;
        }
        lock (_gate)
        {
            return IsPlan(providerId) ? _accounts.Has(providerId) : WindowsVault.Has(_targetPrefix + providerId);
        }
    }

    public bool HasEndpointCredential(string endpointId)
    {
        if (!ModelEndpoint.IsValidId(endpointId))
        {
            return false;
        }
        string account;
        lock (_gate)
        {
            var settings = LoadSettingsLocked();
            account = ResolveKeyAccount(settings, endpointId);
        }
        return WindowsVault.Has(_targetPrefix + account);
    }

    public bool NeedsBuiltInAgreement(string providerId)
    {
        lock (_gate)
        {
            return !LoadSettingsLocked().AgreedProviders.Contains(providerId, StringComparer.Ordinal);
        }
    }

    public bool NeedsEndpointAgreement(ModelEndpoint endpoint)
    {
        var origin = endpoint.Origin;
        if (origin is null)
        {
            return true;
        }
        lock (_gate)
        {
            var settings = LoadSettingsLocked();
            return !settings.AgreedOrigins.TryGetValue(endpoint.Id, out var agreed)
                || !string.Equals(agreed, origin, StringComparison.Ordinal);
        }
    }

    public void SaveBuiltInKey(string providerId, string key)
    {
        var trimmed = key.Trim();
        if (!IsBuiltIn(providerId) || IsPlan(providerId) || trimmed.Length is 0 or > MaximumKeyLength)
        {
            throw new ArgumentException("The API key or provider identifier is invalid.");
        }
        lock (_gate)
        {
            var settings = LoadSettingsLocked();
            if (!settings.AgreedProviders.Contains(providerId, StringComparer.Ordinal))
            {
                settings.AgreedProviders.Add(providerId);
                settings.AgreedProviders.Sort(StringComparer.Ordinal);
                WriteSettingsLocked(settings);
            }
            WindowsVault.Write(_targetPrefix + providerId, trimmed);
        }
    }

    public void RemoveBuiltInKey(string providerId)
    {
        if (!IsBuiltIn(providerId))
        {
            return;
        }
        lock (_gate)
        {
            if (IsPlan(providerId))
            {
                _accounts.Remove(providerId);
                _unreadable.Remove(providerId);
            }
            else WindowsVault.Delete(_targetPrefix + providerId);
        }
    }

    public void SaveEndpoint(ModelEndpoint rawEndpoint, string? newKey, bool agreeing)
    {
        var endpoint = rawEndpoint.Normalized();
        if (endpoint.Problems().Count > 0)
        {
            throw new ArgumentException("The endpoint configuration is incomplete or invalid.");
        }
        var trimmedKey = string.IsNullOrWhiteSpace(newKey) ? null : newKey.Trim();
        if (trimmedKey is { Length: > MaximumKeyLength })
        {
            throw new ArgumentException("The API key exceeds the maximum allowed length.");
        }

        lock (_gate)
        {
            var settings = LoadSettingsLocked();
            var existingIndex = settings.Endpoints.FindIndex(item => item.Id == endpoint.Id);
            if (existingIndex < 0 && settings.Endpoints.Count >= MaximumEndpoints)
            {
                throw new InvalidOperationException("The maximum number of custom endpoints has been reached.");
            }

            var previous = existingIndex >= 0 ? settings.Endpoints[existingIndex] : null;
            if (trimmedKey is null && (previous is null || !string.Equals(previous.Origin, endpoint.Origin, StringComparison.Ordinal)))
            {
                // Another window can replace or remove this endpoint while its editor is open.
                throw new InvalidOperationException("A new origin requires its own key.");
            }
            var previousAccount = ResolveKeyAccount(settings, endpoint.Id);
            var nextAccount = previousAccount;
            string? oldAccountToDelete = null;

            if (trimmedKey is not null && previous is not null && !string.Equals(previous.Origin, endpoint.Origin, StringComparison.Ordinal))
            {
                nextAccount = $"{endpoint.Id}.{Guid.NewGuid():D}";
                WindowsVault.Write(_targetPrefix + nextAccount, trimmedKey);
                oldAccountToDelete = previousAccount;
            }

            if (existingIndex >= 0)
            {
                settings.Endpoints[existingIndex] = endpoint;
            }
            else
            {
                settings.Endpoints.Add(endpoint);
            }

            if (nextAccount == endpoint.Id)
            {
                settings.KeyAccounts.Remove(endpoint.Id);
            }
            else
            {
                settings.KeyAccounts[endpoint.Id] = nextAccount;
            }

            if (agreeing && endpoint.Origin is { } origin)
            {
                settings.AgreedOrigins[endpoint.Id] = origin;
            }
            else if (!settings.AgreedOrigins.TryGetValue(endpoint.Id, out var existingOrigin)
                     || !string.Equals(existingOrigin, endpoint.Origin, StringComparison.Ordinal))
            {
                settings.AgreedOrigins.Remove(endpoint.Id);
            }

            WriteSettingsLocked(settings);

            if (trimmedKey is not null && nextAccount == previousAccount)
            {
                WindowsVault.Write(_targetPrefix + nextAccount, trimmedKey);
            }
            if (oldAccountToDelete is not null && oldAccountToDelete != nextAccount)
            {
                WindowsVault.Delete(_targetPrefix + oldAccountToDelete);
            }
        }
    }

    public void RemoveEndpoint(string endpointId)
    {
        if (!ModelEndpoint.IsValidId(endpointId))
        {
            return;
        }
        lock (_gate)
        {
            var settings = LoadSettingsLocked();
            var account = ResolveKeyAccount(settings, endpointId);
            WindowsVault.Delete(_targetPrefix + account);
            if (account != endpointId)
            {
                WindowsVault.Delete(_targetPrefix + endpointId);
            }
            settings.Endpoints.RemoveAll(item => item.Id == endpointId);
            settings.AgreedOrigins.Remove(endpointId);
            settings.KeyAccounts.Remove(endpointId);
            WriteSettingsLocked(settings);
        }
    }

    public object BuildServiceHandover()
    {
        // Keep the origin, consent and secret on the same revision, even during token rotation.
        lock (_gate)
        {
            return BuildHandoverLocked(LoadSettingsLocked());
        }
    }

    private object BuildHandoverLocked(StoredProviderSettings settings)
    {
        var seenIds = new HashSet<string>(StringComparer.Ordinal);
        var validEndpoints = new List<ModelEndpoint>();
        foreach (var endpoint in settings.Endpoints)
        {
            if (seenIds.Add(endpoint.Id) && endpoint.Problems().Count == 0 && validEndpoints.Count < MaximumEndpoints)
            {
                validEndpoints.Add(endpoint.Normalized());
            }
        }

        var agreed = new HashSet<string>(
            settings.AgreedProviders.Where(IsBuiltIn),
            StringComparer.Ordinal);

        foreach (var endpoint in validEndpoints)
        {
            if (endpoint.Origin is { } origin
                && settings.AgreedOrigins.TryGetValue(endpoint.Id, out var agreedOrigin)
                && string.Equals(agreedOrigin, origin, StringComparison.Ordinal))
            {
                agreed.Add(endpoint.Id);
            }
        }

        var endpointSet = new HashSet<string>(validEndpoints.Select(e => e.Id), StringComparer.Ordinal);
        var credentials = new Dictionary<string, string>(StringComparer.Ordinal);
        _unreadable.Clear();
        foreach (var providerId in agreed)
        {
            if (IsPlan(providerId))
            {
                try
                {
                    if (_accounts.Read(providerId) is { } subscription) credentials[providerId] = subscription;
                }
                catch (Exception error) when (error is CryptographicException or InvalidDataException
                    or IOException or UnauthorizedAccessException or InvalidOperationException or JsonException)
                {
                    _unreadable.Add(providerId);
                    Trace.WriteLine("A saved subscription could not be opened.", "Margent credentials");
                }
                continue;
            }
            var account = endpointSet.Contains(providerId)
                ? ResolveKeyAccount(settings, providerId)
                : providerId;
            if (WindowsVault.Read(_targetPrefix + account) is { Length: > 0 and <= MaximumKeyLength } secret)
            {
                credentials[providerId] = secret;
            }
        }

        return new
        {
            type = "credentials",
            credentials,
            agreed = agreed.OrderBy(id => id, StringComparer.Ordinal).ToArray(),
            endpoints = validEndpoints,
        };
    }

    private static string ResolveKeyAccount(StoredProviderSettings settings, string endpointId)
    {
        if (settings.KeyAccounts.TryGetValue(endpointId, out var account)
            && account.StartsWith(endpointId + ".", StringComparison.Ordinal))
        {
            return account;
        }
        return endpointId;
    }

    private StoredProviderSettings LoadSettingsLocked()
    {
        try
        {
            if (!File.Exists(_settingsFile))
            {
                return new StoredProviderSettings();
            }
            var parsed = JsonSerializer.Deserialize<StoredProviderSettings>(File.ReadAllText(_settingsFile), WebJson);
            if (parsed is null)
            {
                return new StoredProviderSettings();
            }
            parsed.AgreedProviders ??= [];
            parsed.Endpoints ??= [];
            parsed.AgreedOrigins ??= new(StringComparer.Ordinal);
            parsed.KeyAccounts ??= new(StringComparer.Ordinal);
            parsed.AgreedProviders.RemoveAll(id => id is null);
            parsed.Endpoints.RemoveAll(e => e is null || !ModelEndpoint.IsValidId(e.Id)
                || e.Name is null || e.BaseUrl is null || e.Models is null
                || e.Models.Any(model => model is null || model.Id is null));
            foreach (var key in parsed.AgreedOrigins.Keys.Where(k => !ModelEndpoint.IsValidId(k)).ToArray())
            {
                parsed.AgreedOrigins.Remove(key);
            }
            foreach (var key in parsed.KeyAccounts.Keys.Where(k => !ModelEndpoint.IsValidId(k)).ToArray())
            {
                parsed.KeyAccounts.Remove(key);
            }
            return parsed;
        }
        catch (JsonException error)
        {
            // Keep the unreadable file so the next write cannot silently erase its endpoints.
            var preserved = $"{_settingsFile}.unreadable-{DateTime.UtcNow:yyyyMMddHHmmss}";
            File.Move(_settingsFile, preserved, overwrite: true);
            Trace.WriteLine(
                $"model-providers.json could not be read ({error.Message}); it was moved to {preserved}.",
                "Margent model settings");
            return new StoredProviderSettings();
        }
    }

    private void WriteSettingsLocked(StoredProviderSettings settings)
    {
        var pending = _settingsFile + ".tmp";
        File.WriteAllText(pending, JsonSerializer.Serialize(settings, WebJson));
        File.Move(pending, _settingsFile, overwrite: true);
    }
}

/// <summary>
/// Per-user encrypted secret storage backed directly by the Windows OS Credential Manager (Advapi32).
/// Never logs or persists key material to disk files.
/// </summary>
internal static class WindowsVault
{
    private const uint CredTypeGeneric = 1;
    private const uint CredPersistLocalMachine = 2;
    private const int ChunkByteSize = 2400; // Below Win32 CRED_MAX_CREDENTIAL_BLOB_SIZE (2560 bytes)
    private const int MaxChunks = 8;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct NativeCredential
    {
        public uint Flags;
        public uint Type;
        public IntPtr TargetName;
        public IntPtr Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        public IntPtr TargetAlias;
        public IntPtr UserName;
    }

    [DllImport("Advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredWrite(ref NativeCredential userCredential, uint flags);

    [DllImport("Advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredRead(string target, uint type, uint reservedFlag, out IntPtr credentialPtr);

    [DllImport("Advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool CredDelete(string target, uint type, uint flags);

    [DllImport("Advapi32.dll", EntryPoint = "CredFree")]
    private static extern void CredFree(IntPtr cred);

    public static bool Has(string target)
    {
        if (!CredRead(target, CredTypeGeneric, 0, out var ptr) || ptr == IntPtr.Zero)
        {
            return false;
        }
        CredFree(ptr);
        return true;
    }

    public static string? Read(string target, bool distinguishMissing = false)
    {
        var (firstBytes, chunkCount) = ReadSingleBlob(target, distinguishMissing);
        if (firstBytes is null)
        {
            return null;
        }
        try
        {
            if (chunkCount <= 1)
            {
                return Encoding.UTF8.GetString(firstBytes);
            }
            using var combined = new MemoryStream();
            combined.Write(firstBytes, 0, firstBytes.Length);
            for (var index = 1; index < chunkCount && index < MaxChunks; index++)
            {
                var (part, _) = ReadSingleBlob($"{target}#{index.ToString(CultureInfo.InvariantCulture)}");
                if (part is null)
                {
                    return null;
                }
                try
                {
                    combined.Write(part, 0, part.Length);
                }
                finally
                {
                    CryptographicOperations.ZeroMemory(part);
                }
            }
            var merged = combined.ToArray();
            try
            {
                return Encoding.UTF8.GetString(merged);
            }
            finally
            {
                CryptographicOperations.ZeroMemory(merged);
            }
        }
        finally
        {
            CryptographicOperations.ZeroMemory(firstBytes);
        }
    }

    public static void Write(string target, string secret)
    {
        var utf8 = Encoding.UTF8.GetBytes(secret);
        try
        {
            var chunks = Math.Max(1, (utf8.Length + ChunkByteSize - 1) / ChunkByteSize);
            if (chunks > MaxChunks)
            {
                throw new InvalidOperationException("Credential exceeds Windows Vault chunk capacity.");
            }
            for (var index = 0; index < chunks; index++)
            {
                var offset = index * ChunkByteSize;
                var length = Math.Min(ChunkByteSize, utf8.Length - offset);
                var entryTarget = index == 0 ? target : $"{target}#{index.ToString(CultureInfo.InvariantCulture)}";
                var comment = index == 0 && chunks > 1 ? $"chunks:{chunks.ToString(CultureInfo.InvariantCulture)}" : null;
                WriteSingleBlob(entryTarget, utf8.AsSpan(offset, length), comment);
            }
            for (var stale = chunks; stale < MaxChunks; stale++)
            {
                _ = CredDelete($"{target}#{stale.ToString(CultureInfo.InvariantCulture)}", CredTypeGeneric, 0);
            }
        }
        finally
        {
            CryptographicOperations.ZeroMemory(utf8);
        }
    }

    public static void Delete(string target)
    {
        _ = CredDelete(target, CredTypeGeneric, 0);
        for (var index = 1; index < MaxChunks; index++)
        {
            _ = CredDelete($"{target}#{index.ToString(CultureInfo.InvariantCulture)}", CredTypeGeneric, 0);
        }
    }

    private static void WriteSingleBlob(string target, ReadOnlySpan<byte> bytes, string? comment)
    {
        var targetPtr = Marshal.StringToCoTaskMemUni(target);
        var userPtr = Marshal.StringToCoTaskMemUni("Margent");
        var commentPtr = comment is null ? IntPtr.Zero : Marshal.StringToCoTaskMemUni(comment);
        var blobPtr = Marshal.AllocHGlobal(Math.Max(1, bytes.Length));
        try
        {
            if (bytes.Length > 0)
            {
                Marshal.Copy(bytes.ToArray(), 0, blobPtr, bytes.Length);
            }
            var cred = new NativeCredential
            {
                Type = CredTypeGeneric,
                TargetName = targetPtr,
                Comment = commentPtr,
                CredentialBlobSize = (uint)bytes.Length,
                CredentialBlob = blobPtr,
                Persist = CredPersistLocalMachine,
                UserName = userPtr,
            };
            if (!CredWrite(ref cred, 0))
            {
                var code = Marshal.GetLastWin32Error();
                throw new InvalidOperationException($"Windows Credential Manager refused to store the key (error {code}).");
            }
        }
        finally
        {
            for (var i = 0; i < bytes.Length; i++)
            {
                Marshal.WriteByte(blobPtr, i, 0);
            }
            Marshal.FreeHGlobal(blobPtr);
            Marshal.FreeCoTaskMem(targetPtr);
            Marshal.FreeCoTaskMem(userPtr);
            if (commentPtr != IntPtr.Zero)
            {
                Marshal.FreeCoTaskMem(commentPtr);
            }
        }
    }

    private static (byte[]? Data, int Chunks) ReadSingleBlob(string target, bool distinguishMissing = false)
    {
        if (!CredRead(target, CredTypeGeneric, 0, out var ptr) || ptr == IntPtr.Zero)
        {
            var error = Marshal.GetLastWin32Error();
            if (distinguishMissing && error != 1168) throw new System.ComponentModel.Win32Exception(error);
            return (null, 0);
        }
        try
        {
            var cred = Marshal.PtrToStructure<NativeCredential>(ptr);
            var size = (int)cred.CredentialBlobSize;
            var buffer = size > 0 && cred.CredentialBlob != IntPtr.Zero ? new byte[size] : [];
            if (size > 0 && cred.CredentialBlob != IntPtr.Zero)
            {
                Marshal.Copy(cred.CredentialBlob, buffer, 0, size);
            }
            var chunks = 1;
            if (cred.Comment != IntPtr.Zero)
            {
                var comment = Marshal.PtrToStringUni(cred.Comment);
                if (comment is not null && comment.StartsWith("chunks:", StringComparison.Ordinal)
                    && int.TryParse(comment[7..], NumberStyles.Integer, CultureInfo.InvariantCulture, out var parsed)
                    && parsed > 1)
                {
                    chunks = parsed;
                }
            }
            return (buffer, chunks);
        }
        finally
        {
            CredFree(ptr);
        }
    }
}
