using System.Text;
using System.Text.Json;
using Margent;

var profile = Directory.CreateTempSubdirectory("margent-check-");
try
{
    await CheckSubscriptions(profile.FullName);
    CheckEndpoints(profile.FullName);
    CheckOutline();
    ShellMessagesCheck.Run();
    await CheckUpdates();
    Console.WriteLine("Windows account, endpoint, contents, message and release checks passed.");
}
finally
{
    profile.Delete(recursive: true);
}

static void Check(bool condition, string invariant)
{
    if (!condition) throw new InvalidOperationException(invariant);
}

static async Task CheckSubscriptions(string path)
{
    const string provider = "plan-openai-codex";
    var store = new ModelCredentialsStore(path);
    var device = store.SubscriptionDevice;
    Check(device == new ModelCredentialsStore(path).SubscriptionDevice, "Device identity changed on restart");
    var sent = new List<JsonElement>();
    var shown = new List<SignInStep>();
    var login = new SubscriptionLogin(store, message =>
    {
        sent.Add(JsonSerializer.SerializeToElement(message, JsonSerializerOptions.Web));
        return Task.CompletedTask;
    });
    login.Connect([new(provider, "OpenAI Codex", true), new("openai", "OpenAI")]);
    string LastId() => sent[^1].GetProperty("id").GetString()!;
    string Account(Guid id, string user) => JsonSerializer.Serialize(new
    {
        type = "oauth", access = "simulated-access-" + new string('a', 34000), refresh = "simulated-refresh",
        expires = 123456789, margentLogin = user, margentId = id,
    });
    string? Stored()
    {
        var current = new ModelCredentialsStore(path);
        var result = JsonSerializer.SerializeToElement(current.BuildServiceHandover(), JsonSerializerOptions.Web);
        return result.GetProperty("credentials").TryGetProperty(provider, out var account) ? account.GetString() : null;
    }
    var firstId = Guid.NewGuid();
    var first = Account(firstId, "first");
    await login.StartAsync("openai", shown.Add);
    Check(sent.Count == 0, "An API key provider accepted a subscription");
    await login.StartAsync(provider, shown.Add);
    var attempt = LastId();
    await login.ReceiveAsync(new(attempt, provider, "select", "choose", ["browser", "device_code"]));
    Check(shown[^1].Step == "select", "Codex should offer both sign-in methods");
    await login.AnswerAsync(shown.Add, "device_code");
    Check(sent[^1].GetProperty("prompt").GetString() == "choose", "Lost prompt identity");
    await login.ReceiveAsync(new(attempt, provider, "device", Url: "https://example.com/device", Code: "ABCD"));
    Check(shown[^1].Code == "ABCD", "Device code missing");
    await login.CancelAsync(shown.Add);
    await login.ReceiveAsync(new(attempt, provider, "complete", Credential: first));
    Check(Stored() is null && !login.Busy, "A cancelled attempt saved a credential");

    await login.StartAsync(provider, shown.Add);
    await login.ReceiveAsync(new(LastId(), provider, "complete", Credential: "{}"));
    Check(shown[^1].Step == "failed" && store.NeedsBuiltInAgreement(provider)
        && Stored() is null && !login.Busy, "Malformed sign-in left a provider authorized");

    await login.StartAsync(provider, shown.Add);
    attempt = LastId();
    await login.ReceiveAsync(new(attempt, provider, "browser", Url: "http://example.com"));
    Check(shown[^1].Step == "failed" && !login.Busy, "Unexpected browser URL accepted");
    await login.StartAsync(provider, shown.Add);
    attempt = LastId();
    await login.ReceiveAsync(new(attempt, provider, "browser", Url: "https://example.com/signin"));
    await login.ReceiveAsync(new(attempt, provider, "manual", "redirect"));
    Check(shown[^1].Browser?.Host == "example.com", "Manual form lost the original link");
    await login.AnswerAsync(shown.Add, "test-redirect");
    await login.ReceiveAsync(new(attempt, provider, "complete", Credential: first));
    Check(shown[^1].Step == "complete" && Stored() == first, "Login did not survive restart");
    Check(!store.NeedsBuiltInAgreement(provider), "Consent missing");
    var warnings = new List<string[]>();
    login.WarningsChanged += () => warnings.Add(login.SignInRequired);
    await login.ReceiveAsync(new("failed-refresh", provider, "reconnect"));
    await login.ReceiveAsync(new("duplicate", provider, "reconnect"));
    await login.ReceiveAsync(new("wrong-access", "openai", "reconnect"));
    Check(warnings.Count == 1 && warnings[0].SequenceEqual([provider]), "Missing or unrelated reconnect warning");
    await login.ReceiveAsync(new("recovered", provider, "connected"));
    Check(warnings.Count == 2 && warnings[^1].Length == 0, "Reconnected account still showed a warning");
    foreach (var file in Directory.GetFiles(path, "*", SearchOption.AllDirectories))
        Check(!Encoding.UTF8.GetString(File.ReadAllBytes(file)).Contains("simulated-"), "Plaintext credential on disk");

    await login.StartAsync(provider, shown.Add);
    await login.ReceiveAsync(new(LastId(), provider, "complete", Credential: "{}"));
    Check(Stored() == first && shown[^1].Reason == "save", "Invalid replacement lost the original account");
    var nextId = Guid.NewGuid();
    var next = Account(nextId, "first");
    await login.ReceiveAsync(new("rotate", provider, "refresh", Credential: next, Expected: firstId.ToString()));
    Check(Stored() == next && sent[^1].GetProperty("accepted").GetBoolean(), "Refresh was not persisted");
    var another = Account(Guid.NewGuid(), "another");
    Check(store.SaveSubscription(provider, another), "Could not replace the account");
    await login.ReceiveAsync(new("late", provider, "refresh", Credential: next, Expected: nextId.ToString()));
    Check(!sent[^1].GetProperty("accepted").GetBoolean() && Stored() == another, "Late refresh replaced a new login");
    var drain = login.DrainAsync();
    Check(!drain.IsCompleted && sent[^1].GetProperty("action").GetString() == "drain", "Shutdown did not wait for saves");
    await login.ReceiveAsync(new(LastId(), "", "drained"));
    await drain.WaitAsync(TimeSpan.FromSeconds(2));

    var protectedFile = Directory.GetFiles(Path.Combine(path, "Credentials")).Single();
    byte[] broken = [0, 1, 2, 3];
    File.WriteAllBytes(protectedFile, broken);
    store.BuildServiceHandover();
    Check(store.AccountUnavailable(provider) && Stored() is null, "Unreadable account used");
    Check(login.SignInRequired.SequenceEqual([provider]), "Unreadable account did not request sign-in");
    Check(File.ReadAllBytes(protectedFile).SequenceEqual(broken), "Unreadable account overwritten");
    store.RemoveBuiltInKey(provider);
    login.CredentialsChanged();
    Check(warnings[^1].Length == 0, "Sign-out kept the reconnect prompt");
    Check(!store.HasBuiltInCredential(provider) && !store.SaveSubscription(provider, next, firstId), "Sign-out undone by refresh");
}

static void CheckEndpoints(string path)
{
    var store = new ModelCredentialsStore(path);
    var first = new ModelEndpoint(ModelEndpoint.NewId(), "Reader", "https://first.example/v1", [new("gemini-4-carbon", 128000, 8192)]);
    var second = first with { BaseUrl = "https://other.example/v1" };
    string? Sent()
    {
        var data = JsonSerializer.SerializeToElement(store.BuildServiceHandover(), JsonSerializerOptions.Web);
        return data.GetProperty("credentials").TryGetProperty(first.Id, out var value) ? value.GetString() : null;
    }
    try
    {
        store.SaveEndpoint(first, "example-key-1", agreeing: false);
        Check(Sent() is null && store.NeedsEndpointAgreement(first), "Unapproved endpoint sent a key");
        store.SaveEndpoint(first, null, agreeing: true);
        Check(Sent() == "example-key-1" && store.NeedsEndpointAgreement(second), "Endpoint consent lost its origin");
        store.SaveEndpoint(second, "example-key-2", agreeing: true);
        var rejected = false;
        try { store.SaveEndpoint(first, null, agreeing: true); }
        catch (InvalidOperationException) { rejected = true; }
        Check(rejected && Sent() == "example-key-2" && store.GetEndpoints().Single().Origin == second.Origin,
            "A stale editor reused a replacement key for the wrong origin");
    }
    finally
    {
        store.RemoveEndpoint(first.Id);
    }
    Check(Sent() is null && !store.HasEndpointCredential(first.Id), "Removed endpoint kept its key");
}

static void CheckOutline()
{
    ReadingChapter[] chapters = [
        new("one", "Welcome", "guide/start.md", [new("intro", 1, "Welcome"), new("open", 2, "First steps")]),
        new("two", "Searching", "guide/how-to/find.md", [new("filter", 3, "Case folding")]),
        new("three", "工具", "工具/命令.md", [new("cmd", 2, "命令行")]),
    ];
    var outline = new ReadingOutline(chapters, "one", true);
    var all = outline.Filter("");
    Check(outline.FileMode && outline.AllExpanded && all.Matches == 3, "Small folders should open");
    Check(all.Rows[0] is { Folder: "guide", Current: true, FileCount: 2 } &&
        all.Rows.Where(r => r.BlockId != null).Single().BlockId == "open", "Current headings or title deduplication failed");
    outline.Toggle("guide");
    var closed = outline.Filter("");
    Check(closed.Matches == 3 && !closed.Rows.Any(r => r.ChapterId == "one"), "Closed folder leaked its contents");
    var match = outline.Filter("  FOLDING ");
    Check(match.FirstMatch is { ChapterId: "two", BlockId: "filter" } && match.Matches == 1 &&
        match.Rows[0] is { Expanded: true, FileCount: 1 } && match.Rows[2].Detail == "guide/how-to/find.md",
        "Search did not reveal the heading and its parents");
    Check(outline.Filter("命令.md").FirstMatch?.ChapterId == "three" && outline.Filter("missing").Rows.Count == 0,
        "Unicode path search or empty result failed");
    Check(outline.Filter("").Rows.SequenceEqual(closed.Rows), "Search lost the disclosure state");
    outline.ToggleAll();
    Check(outline.AllExpanded, "Expand all failed");
    outline.ToggleAll();
    Check(outline.Filter("").Rows.Count == 2, "Collapse all failed");
    var many = new ReadingOutline(Enumerable.Range(1, 15).Select(i =>
        new ReadingChapter(i.ToString(), $"File {i}", $"docs/{i}/readme.md", [])).ToArray(), "12", true);
    Check(many.Filter("").Rows.Where(row => row.File).Single().ChapterId == "12", "Large tree opened unrelated folders");
    var article = new ReadingOutline([new("id", "Article", null, [new("p", 1, "Part 1")])], null, false);
    Check(!article.HasFolders && article.Filter("part").FirstMatch?.BlockId == "p", "Plain article search failed");
}

static async Task CheckUpdates()
{
    var server = new Releases();
    using var updates = new UpdateCheck(server, "1.2.9");
    updates.Apply(false, null);
    Check(server.Requests == 0, "Update preference ignored");
    updates.Apply(true, null);
    Check(server.Requests == 1 && updates.Visible is { Version: "1.2.10", Current: "1.2.9",
        Url: "https://github.com/ii999/margent/releases/tag/v1.2.10" }, "Stable release missing");
    updates.Apply(true, "1.2.10");
    Check(server.Requests == 1 && updates.Visible is null, "Dismissal repeated a check or left it visible");
    foreach (var tag in new[] { "v1.2.11-beta", "v1.2.012", "1.2.11", "v10.0.0/other", "v123456.0.0", "v1.3.０" })
    {
        server.Tag = tag;
        await updates.CheckAsync(default);
        Check(updates.Visible is null, "Accepted an invalid release");
    }
    server.Tag = "v1.3.0";
    await updates.CheckAsync(default);
    Check(updates.Visible?.Version == "1.3.0", "Dismissal hid a newer release");
    server.Status = System.Net.HttpStatusCode.Redirect;
    await updates.CheckAsync(default);
    Check(updates.Visible?.Version == "1.3.0", "A failed check erased a known update");
    server.Status = System.Net.HttpStatusCode.NotFound;
    await updates.CheckAsync(default);
    Check(updates.Visible is null, "Withdrawn release is still visible");
    updates.Apply(false, null);
}

sealed class Releases : HttpMessageHandler
{
    public int Requests { get; private set; }
    public string Tag { get; set; } = "v1.2.10";
    public System.Net.HttpStatusCode Status { get; set; } = System.Net.HttpStatusCode.OK;

    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
    {
        if (request.RequestUri?.AbsoluteUri != "https://api.github.com/repos/ii999/margent/releases/latest"
            || request.Headers.UserAgent.ToString() != "Margent/1.2.9" || request.Headers.AcceptLanguage.ToString() != "en"
            || request.Headers.Contains("Cookie") || request.Content != null || request.Headers.Authorization != null)
            throw new InvalidOperationException("Release request was not anonymous");
        Requests++;
        return Task.FromResult(new HttpResponseMessage(Status)
        {
            Content = new StringContent(JsonSerializer.Serialize(new { tag_name = Tag })),
        });
    }
}
