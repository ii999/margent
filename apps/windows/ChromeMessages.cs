using System.Text.Json;

namespace Margent;

/// The states that the web core sends to the window, as `WindowsChromeState` in
/// `packages/protocol/src/shell.ts` describes them. `ChromeState.cs` adds what the controls show.

public sealed partial record LibraryRow(
    string Id, string Title, string Detail, string KindLabel, string CoverColor, string? CoverPath);

public sealed partial record LibraryNotice(int Id, string Text, bool CanDismiss);

internal sealed record LibraryChrome(
    bool ShowWebDialog, bool SettingsOpen, string Filter, string Search, string Layout, string Size, string Sort,
    LibraryRow[] Rows, string Message, bool CanRetry, bool EmptyLibrary, LibraryNotice[] Notices, bool ShowSetup = false);

internal sealed record ReadingChrome(
    string Title, string[] Authors, string? ChapterId, bool Ready, bool ReadOnly,
    bool CanGoBack, bool ChatOpen, string View, JsonElement Chapters, ReadingPage? Page,
    int PatchCount = 0, int RuleCount = 0, int DetachedCount = 0, bool IsBook = false,
    bool IsFileSet = false, bool OverlayOpen = false, bool ToolsVisible = false,
    bool TwoPage = false, bool CanSpread = false, bool VoiceActive = false);

internal sealed record ReadingPage(string Label, bool CanTurnBack, bool CanTurnForward);
