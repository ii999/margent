using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using Margent;

/// Checks that the window reads every field of the messages in `packages/protocol/fixtures/shell`.
internal static class ShellMessagesCheck
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    public static void Run()
    {
        var states = JsonNode.Parse(File.ReadAllText(Samples("windows")))!.AsArray();
        if (states.Count == 0) throw new InvalidOperationException("windows.json holds no messages");
        foreach (var state in states)
        {
            var message = state!.AsObject();
            var screen = message["screen"]!.GetValue<string>();
            object? decoded = screen switch
            {
                "library" => message.Deserialize<LibraryChrome>(Json),
                "reader" => message.Deserialize<ReadingChrome>(Json),
                _ => null,
            };
            var read = JsonSerializer.SerializeToNode(decoded, Json) as JsonObject
                ?? throw new InvalidOperationException($"Refused a {screen} state");
            if (decoded is ReadingChrome reading)
                read["chapters"] = JsonSerializer.SerializeToNode(
                    reading.Chapters.Deserialize<ReadingChapter[]>(Json), Json);
            message.Remove("screen");
            foreach (var name in message.Select(field => field.Key).Union(read.Select(field => field.Key)))
            {
                if (!JsonNode.DeepEquals(message[name], read[name]))
                    throw new InvalidOperationException(
                        $"{screen} {name}: read {read[name]?.ToJsonString()}, sent {message[name]?.ToJsonString()}");
            }
        }
    }

    private static string Samples(string name, [CallerFilePath] string source = "") => Path.GetFullPath(
        $"../../../packages/protocol/fixtures/shell/{name}.json", Path.GetDirectoryName(source)!);
}
