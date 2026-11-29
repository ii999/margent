import AppKit
import SwiftUI

/// The three warm paper themes of the content plane, synced between AppKit window chrome,
/// WKWebView under-page background, and the web core's CSS design tokens.
nonisolated enum PaperTheme: String, CaseIterable, Identifiable, Sendable {
    case light
    case sepia
    case dark

    var id: String { rawValue }

    static var current: PaperTheme {
        PaperTheme(rawValue: DevicePreferences.theme) ?? .light
    }

    var appearanceName: NSAppearance.Name {
        switch self {
        case .light, .sepia: .aqua
        case .dark: .darkAqua
        }
    }

    /// Paper canvas background matching `--paper` in `packages/web/src/styles.css`.
    var paperNSColor: NSColor {
        switch self {
        case .light: NSColor(srgbRed: 0.980, green: 0.973, blue: 0.953, alpha: 1) // #FAF8F3
        case .sepia: NSColor(srgbRed: 0.957, green: 0.925, blue: 0.863, alpha: 1) // #F4ECDC
        case .dark: NSColor(srgbRed: 0.094, green: 0.090, blue: 0.082, alpha: 1)  // #181715
        }
    }

    /// Disciplined agent teal matching `--agent` for the single prominent action pill.
    var accentNSColor: NSColor {
        switch self {
        case .light: NSColor(srgbRed: 0.110, green: 0.431, blue: 0.467, alpha: 1) // #1C6E77
        case .sepia: NSColor(srgbRed: 0.106, green: 0.400, blue: 0.435, alpha: 1) // #1B666F
        case .dark: NSColor(srgbRed: 0.345, green: 0.741, blue: 0.780, alpha: 1)  // #58BDC7
        }
    }

    var paperColor: Color {
        switch self {
        case .light: Color(red: 0.980, green: 0.973, blue: 0.953)
        case .sepia: Color(red: 0.957, green: 0.925, blue: 0.863)
        case .dark: Color(red: 0.094, green: 0.090, blue: 0.082)
        }
    }

    var inkColor: Color {
        switch self {
        case .light: Color(red: 0.110, green: 0.106, blue: 0.098)
        case .sepia: Color(red: 0.196, green: 0.149, blue: 0.098)
        case .dark: Color(red: 0.914, green: 0.898, blue: 0.871)
        }
    }

    var localizedTitle: String {
        switch self {
        case .light: Localized.string("appearance.theme.light")
        case .sepia: Localized.string("appearance.theme.sepia")
        case .dark: Localized.string("appearance.theme.dark")
        }
    }
}

nonisolated enum SettingsTab: String, CaseIterable, Identifiable, Sendable {
    case general
    case models
    case memory
    case safety
    case insights

    var id: String { rawValue }

    var localizedTitle: String {
        switch self {
        case .general: Localized.string("settings.tab.general")
        case .models: Localized.string("settings.tab.models")
        case .memory: Localized.string("settings.tab.memory")
        case .safety: Localized.string("settings.tab.safety")
        case .insights: Localized.string("settings.tab.insights")
        }
    }

    var symbolName: String {
        switch self {
        case .general: "gearshape"
        case .models: "key"
        case .memory: "brain"
        case .safety: "shield"
        case .insights: "chart.bar"
        }
    }
}

nonisolated enum FolioTab: String, Sendable {
    case patches
    case detached
    case rules
    case versions
}

nonisolated enum LibraryFilter: String, CaseIterable, Sendable {
    case all
    case books
    case docs
    case own

    var localizedTitle: String {
        switch self {
        case .all: Localized.string("toolbar.filter.all")
        case .books: Localized.string("toolbar.filter.books")
        case .docs: Localized.string("toolbar.filter.docs")
        case .own: Localized.string("toolbar.filter.own")
        }
    }
}

nonisolated struct ChromeHeading: Identifiable, Equatable, Sendable {
    let blockId: String
    let level: Int
    let text: String

    var id: String { blockId }
}

nonisolated struct ChromeChapter: Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let headings: [ChromeHeading]
}

nonisolated struct LibraryChromeState: Equatable, Sendable {
    let filter: LibraryFilter
    let search: String
    let totalCount: Int
}

nonisolated struct ReaderChromeState: Equatable, Sendable {
    let title: String
    let authors: [String]
    let chapters: [ChromeChapter]
    let chapterId: String?
    let readOnly: Bool
    let canGoBack: Bool
    let detachedCount: Int
    let ruleCount: Int
    let patchCount: Int
    let chatOpen: Bool
}

nonisolated enum ChromeState: Equatable, Sendable {
    case library(LibraryChromeState)
    case reader(ReaderChromeState)

    private static let maxChapters = 5000
    private static let maxHeadingsPerChapter = 500
    private static let maxStringLength = 500

    init?(message: [String: Any]) {
        guard let screen = message["screen"] as? String else { return nil }
        switch screen {
        case "library":
            let filterRaw = message["filter"] as? String ?? LibraryFilter.all.rawValue
            let filter = LibraryFilter(rawValue: filterRaw) ?? .all
            let search = Self.cappedString(message["search"], maxLength: 200) ?? ""
            let totalCount = max(0, message["totalCount"] as? Int ?? 0)
            self = .library(LibraryChromeState(filter: filter, search: search, totalCount: totalCount))

        case "reader":
            let title = Self.cappedString(message["title"], maxLength: Self.maxStringLength) ?? ""
            let rawAuthors = (message["authors"] as? [Any] ?? []).prefix(50)
            let authors = rawAuthors.compactMap { Self.cappedString($0, maxLength: 200) }
            let rawChapters = (message["chapters"] as? [Any] ?? []).prefix(Self.maxChapters)
            let chapters: [ChromeChapter] = rawChapters.compactMap { item in
                guard let dict = item as? [String: Any],
                      let id = Self.cappedString(dict["id"], maxLength: 200), !id.isEmpty,
                      let chapterTitle = Self.cappedString(dict["title"], maxLength: Self.maxStringLength)
                else { return nil }
                let rawHeadings = (dict["headings"] as? [Any] ?? []).prefix(Self.maxHeadingsPerChapter)
                let headings: [ChromeHeading] = rawHeadings.compactMap { headingItem in
                    guard let hDict = headingItem as? [String: Any],
                          let blockId = Self.cappedString(hDict["blockId"], maxLength: 200), !blockId.isEmpty,
                          let text = Self.cappedString(hDict["text"], maxLength: Self.maxStringLength)
                    else { return nil }
                    let level = min(6, max(1, hDict["level"] as? Int ?? 2))
                    return ChromeHeading(blockId: blockId, level: level, text: text)
                }
                return ChromeChapter(id: id, title: chapterTitle, headings: headings)
            }
            let chapterId = Self.cappedString(message["chapterId"], maxLength: 200)
            self = .reader(ReaderChromeState(
                title: title,
                authors: authors,
                chapters: chapters,
                chapterId: chapterId?.isEmpty == true ? nil : chapterId,
                readOnly: Self.boolValue(message["readOnly"]),
                canGoBack: Self.boolValue(message["canGoBack"]),
                detachedCount: max(0, message["detachedCount"] as? Int ?? 0),
                ruleCount: max(0, message["ruleCount"] as? Int ?? 0),
                patchCount: max(0, message["patchCount"] as? Int ?? 0),
                chatOpen: Self.boolValue(message["chatOpen"])
            ))

        default:
            return nil
        }
    }

    private static func cappedString(_ value: Any?, maxLength: Int) -> String? {
        guard let text = value as? String else { return nil }
        return text.count <= maxLength ? text : String(text.prefix(maxLength))
    }

    private static func boolValue(_ value: Any?) -> Bool {
        guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else {
            return false
        }
        return number.boolValue
    }
}

/// A validated item passed by the web core to render a native AppKit `NSMenu`.
nonisolated struct NativeMenuItem: Sendable {
    let id: String
    let title: String
    let symbol: String?
    let destructive: Bool
    let separatorBefore: Bool

    private static let maxItems = 50
    private static let maxLength = 200

    static func parseList(from value: Any?) -> [NativeMenuItem]? {
        guard let raw = value as? [Any], !raw.isEmpty, raw.count <= maxItems else { return nil }
        var items: [NativeMenuItem] = []
        items.reserveCapacity(raw.count)
        for entry in raw {
            guard let dict = entry as? [String: Any],
                  let id = dict["id"] as? String, !id.isEmpty, id.count <= maxLength,
                  let title = dict["title"] as? String, !title.isEmpty, title.count <= maxLength
            else { return nil }
            var validatedSymbol: String?
            if let symbol = dict["symbol"] as? String, !symbol.isEmpty, symbol.count <= 80,
               symbol.wholeMatch(of: /[A-Za-z0-9._-]+/) != nil
            {
                validatedSymbol = symbol
            }
            let destructive = (dict["destructive"] as? NSNumber)
                .map { CFGetTypeID($0) == CFBooleanGetTypeID() && $0.boolValue } ?? false
            let separatorBefore = (dict["separatorBefore"] as? NSNumber)
                .map { CFGetTypeID($0) == CFBooleanGetTypeID() && $0.boolValue } ?? false
            items.append(NativeMenuItem(
                id: id,
                title: title,
                symbol: validatedSymbol,
                destructive: destructive,
                separatorBefore: separatorBefore
            ))
        }
        return items
    }
}

/// A validated destructive confirmation request passed by the web core to render an `NSAlert`.
nonisolated struct ConfirmDestructiveRequest: Sendable {
    let title: String
    let message: String
    let confirmLabel: String
    let cancelLabel: String

    private static let maxRawLength = 50_000

    init?(message body: [String: Any]) {
        guard let rawTitle = body["title"] as? String, !rawTitle.isEmpty, rawTitle.count <= Self.maxRawLength,
              let rawMessage = body["message"] as? String, !rawMessage.isEmpty, rawMessage.count <= Self.maxRawLength,
              let rawConfirm = body["confirmLabel"] as? String, !rawConfirm.isEmpty, rawConfirm.count <= Self.maxRawLength,
              let rawCancel = body["cancelLabel"] as? String, !rawCancel.isEmpty, rawCancel.count <= Self.maxRawLength
        else { return nil }
        self.title = Self.truncate(rawTitle, limit: 240)
        self.message = Self.truncate(rawMessage, limit: 2000)
        self.confirmLabel = Self.truncate(rawConfirm, limit: 100)
        self.cancelLabel = Self.truncate(rawCancel, limit: 100)
    }

    private static func truncate(_ value: String, limit: Int) -> String {
        guard value.count > limit else { return value }
        return String(value.prefix(max(1, limit - 1))) + "…"
    }
}
