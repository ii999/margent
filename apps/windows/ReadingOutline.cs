namespace Margent;

internal sealed record ReadingChapter(string Id, string Title, string? Path, ReadingHeading[] Headings);
internal sealed record ReadingHeading(string BlockId, int Level, string Text);

public sealed partial record OutlineEntry(
    string? ChapterId, string? BlockId, string Title, string Detail, int Depth,
    string? Folder = null, bool Expanded = false, int FileCount = 0, bool Current = false, bool File = false);

internal sealed record OutlineResults(List<OutlineEntry> Rows, int Matches, OutlineEntry? FirstMatch);

/// The file list keeps source order. A search projects a temporarily expanded tree without
/// changing the reader's disclosure choices. Headings follow the current file or a search hit.
internal sealed class ReadingOutline
{
    private sealed class Node(string title, string? folder, ReadingChapter? chapter)
    {
        public readonly string Title = title;
        public readonly string? Folder = folder;
        public readonly ReadingChapter? Chapter = chapter;
        public readonly List<Node> Children = [];
        public int Files;
        public bool Current;
    }

    private readonly Node _root = new("", null, null);
    private readonly Dictionary<string, Node> _folders = new(StringComparer.Ordinal);
    private readonly HashSet<string> _expanded = new(StringComparer.Ordinal);
    public int Count { get; }
    public bool FileMode { get; }
    public bool HasFolders => _folders.Count != 0;
    public bool AllExpanded => HasFolders && _expanded.Count == _folders.Count;
    public string? Active { get; }
    public int ActiveIndex { get; }
    public ReadingChapter? Location { get; }

    public ReadingOutline(ReadingChapter[] chapters, string? active, bool fileSet)
    {
        Active = active ?? chapters.FirstOrDefault()?.Id;
        ActiveIndex = Array.FindIndex(chapters, chapter => chapter.Id == Active);
        Location = ActiveIndex < 0 ? null : chapters[ActiveIndex];
        Count = chapters.Length;
        FileMode = fileSet || chapters.Any(chapter => !string.IsNullOrEmpty(chapter.Path));
        foreach (var chapter in chapters)
        {
            var parent = _root;
            var parts = chapter.Path?.Split('/', StringSplitOptions.RemoveEmptyEntries) ?? [];
            for (var i = 0; i < parts.Length - 1; i++)
            {
                var path = parent.Folder is null ? parts[i] : $"{parent.Folder}/{parts[i]}";
                if (!_folders.TryGetValue(path, out var folder))
                {
                    folder = new(parts[i], path, null);
                    _folders.Add(path, folder);
                    parent.Children.Add(folder);
                }
                folder.Files++;
                folder.Current |= chapter.Id == Active;
                parent = folder;
            }
            parent.Children.Add(new(chapter.Title, null, chapter));
        }
        ResetExpansion();
    }

    public void ResetExpansion()
    {
        _expanded.Clear();
        foreach (var (path, folder) in _folders)
            if (Count <= 12 || folder.Current) _expanded.Add(path);
        if (_root.Children is [{ Folder: { } only }]) _expanded.Add(only);
    }

    public void ToggleAll()
    {
        if (AllExpanded) _expanded.Clear();
        else _expanded.UnionWith(_folders.Keys);
    }

    public void Toggle(string path)
    {
        if (_folders.ContainsKey(path) && !_expanded.Remove(path)) _expanded.Add(path);
    }

    public OutlineResults Filter(string search)
    {
        var query = search.Trim();
        var filtering = query.Length != 0;
        bool Matches(string? text) => text?.Contains(query, StringComparison.CurrentCultureIgnoreCase) == true;
        List<OutlineEntry> rows = [];
        OutlineEntry? firstMatch = null;

        int Append(Node parent, int depth)
        {
            var count = 0;
            foreach (var node in parent.Children)
            {
                if (node.Folder is { } path)
                {
                    var expanded = filtering || _expanded.Contains(path);
                    var at = rows.Count;
                    rows.Add(new(null, null, node.Title, "", depth, path, expanded, node.Files, node.Current));
                    var files = expanded ? Append(node, depth + 1) : node.Files;
                    if (files == 0) rows.RemoveAt(at);
                    else if (filtering) rows[at] = rows[at] with { FileCount = files };
                    count += files;
                    continue;
                }

                var chapter = node.Chapter!;
                var current = chapter.Id == Active;
                var matchedFile = !filtering || Matches(chapter.Title) || Matches(chapter.Path);
                var headings = chapter.Headings.AsSpan();
                if (headings.Length > 0 && headings[0].Text.Trim().Equals(chapter.Title.Trim(), StringComparison.OrdinalIgnoreCase))
                    headings = headings[1..];
                var matchedHeading = false;
                if (filtering)
                {
                    foreach (var h in headings)
                        if (Matches(h.Text)) { matchedHeading = true; break; }
                }
                if (!matchedFile && !matchedHeading) continue;
                count++;
                var hint = filtering || (!HasFolders && chapter.Path != chapter.Title) ? chapter.Path : null;
                var file = new OutlineEntry(chapter.Id, null, chapter.Title, hint ?? "", depth, Current: current, File: FileMode);
                rows.Add(file);
                if (matchedFile) firstMatch ??= file;
                if (!current && !matchedHeading) continue;
                foreach (var heading in headings)
                {
                    if (!matchedFile && !Matches(heading.Text)) continue;
                    var level = Math.Clamp(heading.Level, 1, 3);
                    var row = new OutlineEntry(chapter.Id, heading.BlockId, heading.Text, "", depth + level + (FileMode ? 1 : 0));
                    rows.Add(row);
                    firstMatch ??= row;
                }
            }
            return count;
        }

        var matches = Append(_root, 0);
        return new(rows, matches, firstMatch);
    }
}
