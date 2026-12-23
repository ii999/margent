import SwiftUI
import UIKit

/// Resolves localized strings from `Localizable.xcstrings`, respecting an explicit interface
/// language chosen inside Margent (`"en"` or `"zh-Hans"`) or falling back to system locale.
enum IOSLocalized {
    static func string(_ key: String, language: String? = nil) -> String {
        if let code = resolvedLanguageCode(language),
           let path = Bundle.main.path(forResource: code, ofType: "lproj"),
           let bundle = Bundle(path: path)
        {
            return bundle.localizedString(forKey: key, value: nil, table: nil)
        }
        return Bundle.main.localizedString(forKey: key, value: nil, table: nil)
    }

    static func isChinese(language: String? = nil) -> Bool {
        if let code = resolvedLanguageCode(language) {
            return code.hasPrefix("zh")
        }
        return Locale.preferredLanguages.first?.hasPrefix("zh") == true
    }

    private static func resolvedLanguageCode(_ language: String?) -> String? {
        switch language {
        case "en": "en"
        case "zh-Hans": "zh-Hans"
        default: nil
        }
    }
}

/// The four paper themes of the reading surface, matching `--paper` in `packages/web/src/styles.css`.
enum PaperTheme: String, CaseIterable, Identifiable, Sendable {
    case light
    case sepia
    case dark
    case oled

    var id: String { rawValue }

    var isDark: Bool {
        switch self {
        case .light, .sepia: false
        case .dark, .oled: true
        }
    }

    var colorScheme: ColorScheme {
        isDark ? .dark : .light
    }

    var paperColor: Color {
        switch self {
        case .light: Color(red: 0.980, green: 0.973, blue: 0.953)
        case .sepia: Color(red: 0.957, green: 0.925, blue: 0.863)
        case .dark: Color(red: 0.094, green: 0.090, blue: 0.082)
        case .oled: Color(red: 0.000, green: 0.000, blue: 0.000)
        }
    }

    var inkColor: Color {
        switch self {
        case .light: Color(red: 0.118, green: 0.110, blue: 0.098)
        case .sepia: Color(red: 0.204, green: 0.165, blue: 0.118)
        case .dark: Color(red: 0.918, green: 0.898, blue: 0.863)
        case .oled: Color(red: 0.898, green: 0.882, blue: 0.847)
        }
    }

    func localizedTitle(language: String?) -> String {
        IOSLocalized.string("appearance.theme.\(rawValue)", language: language)
    }
}

/// Curated ink palettes calibrated across all four paper themes to match `packages/web/src/palette.ts`.
enum ColorPreset: String, CaseIterable, Identifiable, Sendable {
    case teal
    case cobalt
    case forest
    case indigo
    case plum
    case graphite

    var id: String { rawValue }

    func rgb(for theme: PaperTheme) -> (r: CGFloat, g: CGFloat, b: CGFloat) {
        switch (self, theme) {
        case (.teal, .light): (0x1C / 255.0, 0x6E / 255.0, 0x77 / 255.0)
        case (.teal, .sepia): (0x1B / 255.0, 0x61 / 255.0, 0x5D / 255.0)
        case (.teal, .dark), (.teal, .oled): (0x78 / 255.0, 0xC6 / 255.0, 0xCE / 255.0)

        case (.cobalt, .light): (0x1F / 255.0, 0x56 / 255.0, 0x8A / 255.0)
        case (.cobalt, .sepia): (0x21 / 255.0, 0x50 / 255.0, 0x7E / 255.0)
        case (.cobalt, .dark), (.cobalt, .oled): (0x7B / 255.0, 0xB5 / 255.0, 0xEB / 255.0)

        case (.forest, .light): (0x23 / 255.0, 0x68 / 255.0, 0x4A / 255.0)
        case (.forest, .sepia): (0x24 / 255.0, 0x5F / 255.0, 0x43 / 255.0)
        case (.forest, .dark), (.forest, .oled): (0x75 / 255.0, 0xC7 / 255.0, 0x9F / 255.0)

        case (.indigo, .light): (0x46 / 255.0, 0x49 / 255.0, 0x98 / 255.0)
        case (.indigo, .sepia): (0x43 / 255.0, 0x44 / 255.0, 0x8A / 255.0)
        case (.indigo, .dark), (.indigo, .oled): (0x9F / 255.0, 0xA3 / 255.0, 0xEF / 255.0)

        case (.plum, .light): (0x7D / 255.0, 0x35 / 255.0, 0x59 / 255.0)
        case (.plum, .sepia): (0x73 / 255.0, 0x32 / 255.0, 0x52 / 255.0)
        case (.plum, .dark), (.plum, .oled): (0xDD / 255.0, 0x90 / 255.0, 0xB6 / 255.0)

        case (.graphite, .light): (0x3D / 255.0, 0x3A / 255.0, 0x35 / 255.0)
        case (.graphite, .sepia): (0x46 / 255.0, 0x3C / 255.0, 0x30 / 255.0)
        case (.graphite, .dark): (0xCD / 255.0, 0xC6 / 255.0, 0xBC / 255.0)
        case (.graphite, .oled): (0xD1 / 255.0, 0xCB / 255.0, 0xC1 / 255.0)
        }
    }

    func color(for theme: PaperTheme) -> Color {
        let c = rgb(for: theme)
        return Color(red: c.r, green: c.g, blue: c.b)
    }
}

enum AccentColorChoice: String, CaseIterable, Identifiable, Sendable {
    case system
    case teal
    case cobalt
    case forest
    case indigo
    case plum
    case graphite

    var id: String { rawValue }

    var preset: ColorPreset? {
        ColorPreset(rawValue: rawValue)
    }

    func swiftUIColor(for theme: PaperTheme) -> Color? {
        preset?.color(for: theme)
    }

    func swatchColor(for theme: PaperTheme) -> Color {
        preset?.color(for: theme) ?? Color.accentColor
    }

    func swatchForeground(for theme: PaperTheme) -> Color {
        guard let preset else { return .white }
        let c = preset.rgb(for: theme)
        let luminance = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
        return luminance > 0.45 ? Color(red: 0.08, green: 0.08, blue: 0.07) : .white
    }

    func localizedTitle(language: String?) -> String {
        IOSLocalized.string("appearance.color.\(rawValue)", language: language)
    }
}

enum AgentColorChoice: String, CaseIterable, Identifiable, Sendable {
    case match
    case teal
    case cobalt
    case forest
    case indigo
    case plum
    case graphite

    var id: String { rawValue }

    var preset: ColorPreset? {
        ColorPreset(rawValue: rawValue)
    }

    func swatchColor(for theme: PaperTheme, accent: AccentColorChoice) -> Color {
        preset?.color(for: theme) ?? accent.swatchColor(for: theme)
    }

    func swatchForeground(for theme: PaperTheme, accent: AccentColorChoice) -> Color {
        guard let preset else { return accent.swatchForeground(for: theme) }
        let c = preset.rgb(for: theme)
        let luminance = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
        return luminance > 0.45 ? Color(red: 0.08, green: 0.08, blue: 0.07) : .white
    }

    func localizedTitle(language: String?) -> String {
        IOSLocalized.string("appearance.color.\(rawValue)", language: language)
    }
}

enum ReaderFontChoice: String, CaseIterable, Identifiable, Sendable {
    case serif
    case charter
    case sans
    case kai
    case mono

    var id: String { rawValue }

    func localizedTitle(language: String?) -> String {
        IOSLocalized.string("appearance.font.\(rawValue)", language: language)
    }

    func previewFont(isChinese: Bool, size: CGFloat = 16) -> Font {
        let candidates: [String] = switch (self, isChinese) {
        case (.serif, false): ["IowanOldStyle-Roman", "Georgia"]
        case (.serif, true): ["HiraMinProN-W3", "Georgia"]
        case (.charter, false): ["Charter-Roman", "Georgia"]
        case (.charter, true): ["Charter-Roman", "HiraMinProN-W3"]
        case (.sans, false): ["AvenirNext-Regular", "HelveticaNeue"]
        case (.sans, true): ["PingFangSC-Regular", "HelveticaNeue"]
        case (.kai, false): ["Palatino-Roman", "Georgia"]
        case (.kai, true): ["STKaiti", "Kaiti SC", "Palatino-Roman"]
        case (.mono, _): ["Menlo-Regular"]
        }
        for name in candidates where UIFont(name: name, size: size) != nil {
            return .custom(name, size: size)
        }
        let design: Font.Design = switch self {
        case .serif, .charter, .kai: .serif
        case .sans: .default
        case .mono: .monospaced
        }
        return .system(size: size, design: design)
    }
}

enum LibraryFilter: String, CaseIterable, Identifiable, Sendable {
    case all
    case books
    case docs
    case own

    var id: String { rawValue }

    var symbolName: String {
        switch self {
        case .all: "books.vertical"
        case .books: "book.closed"
        case .docs: "doc.text"
        case .own: "square.and.pencil"
        }
    }

    func localizedTitle(language: String?) -> String {
        IOSLocalized.string("toolbar.filter.\(rawValue)", language: language)
    }
}

enum FolioTab: String, Sendable {
    case patches
    case detached
    case rules
    case versions
}

/// Active reading and library display preferences synchronized with the web core on iOS.
struct IOSPreferences: Equatable, Sendable {
    static let defaultTextSize = 18
    static let textSizeSteps = [14, 16, 18, 20, 22, 24, 28, 32]

    var language: String = "system"
    var theme: PaperTheme = .light
    var accent: AccentColorChoice = .teal
    var agentColor: AgentColorChoice = .teal
    var fontFamily: ReaderFontChoice = .serif
    var textSize: Int = defaultTextSize
    var lineHeight: String = "standard"
    var paragraphSpacing: String = "standard"
    var letterSpacing: String = "normal"
    var contentWidth: String = "standard"
    var textAlign: String = "start"
    var view: String = "scroll"
    var pageTurnAnimation: String = "slide"
    var insertedBlockStyle: String = "rule"
    var marginNoteStyle: String = "rule"
    var libraryLayout: String = "grid"
    var librarySize: String = "medium"
    var librarySort: String = "recent"

    init() {}

    init(dictionary: [String: Any]) {
        apply(dictionary)
    }

    var isDefaultTypography: Bool {
        fontFamily == .serif
            && textSize == Self.defaultTextSize
            && lineHeight == "standard"
            && paragraphSpacing == "standard"
            && letterSpacing == "normal"
            && contentWidth == "standard"
            && textAlign == "start"
    }

    static func defaultTypographyDictionary() -> [String: Any] {
        [
            "fontFamily": "serif",
            "textSize": defaultTextSize,
            "lineHeight": "standard",
            "paragraphSpacing": "standard",
            "letterSpacing": "normal",
            "contentWidth": "standard",
            "textAlign": "start",
        ]
    }

    func steppedTextSize(direction: Int) -> Int {
        let index = Self.textSizeSteps.firstIndex(of: textSize)
            ?? Self.textSizeSteps.firstIndex(where: { $0 >= textSize })
            ?? 2
        let next = min(Self.textSizeSteps.count - 1, max(0, index + direction))
        return Self.textSizeSteps[next]
    }

    mutating func apply(_ dict: [String: Any]) {
        if let raw = dict["language"] as? String, ["system", "en", "zh-Hans"].contains(raw) {
            language = raw
        }
        if let raw = dict["theme"] as? String, let parsed = PaperTheme(rawValue: raw) {
            theme = parsed
        }
        if let raw = dict["accent"] as? String, let parsed = AccentColorChoice(rawValue: raw) {
            accent = parsed
        }
        if let raw = dict["agentColor"] as? String, let parsed = AgentColorChoice(rawValue: raw) {
            agentColor = parsed
        }
        if let raw = dict["fontFamily"] as? String, let parsed = ReaderFontChoice(rawValue: raw) {
            fontFamily = parsed
        }
        if let raw = dict["textSize"] as? Int, Self.textSizeSteps.contains(raw) {
            textSize = raw
        } else if let raw = dict["textSize"] as? Double, Self.textSizeSteps.contains(Int(raw)) {
            textSize = Int(raw)
        }
        if let raw = dict["lineHeight"] as? String,
           ["compact", "standard", "relaxed", "loose"].contains(raw)
        {
            lineHeight = raw
        }
        if let raw = dict["paragraphSpacing"] as? String,
           ["tight", "standard", "wide"].contains(raw)
        {
            paragraphSpacing = raw
        }
        if let raw = dict["letterSpacing"] as? String,
           ["normal", "relaxed", "wide"].contains(raw)
        {
            letterSpacing = raw
        }
        if let raw = dict["contentWidth"] as? String,
           ["narrow", "standard", "wide"].contains(raw)
        {
            contentWidth = raw
        }
        if let raw = dict["textAlign"] as? String, ["start", "justify"].contains(raw) {
            textAlign = raw
        }
        if let raw = dict["view"] as? String, ["scroll", "pages"].contains(raw) {
            view = raw
        }
        if let raw = dict["pageTurnAnimation"] as? String,
           ["none", "fade", "slide", "cover"].contains(raw)
        {
            pageTurnAnimation = raw
        }
        if let raw = dict["insertedBlockStyle"] as? String,
           ["rule", "sheet", "indented"].contains(raw)
        {
            insertedBlockStyle = raw
        }
        if let raw = dict["marginNoteStyle"] as? String,
           ["rule", "card", "plain"].contains(raw)
        {
            marginNoteStyle = raw
        }
        if let raw = dict["libraryLayout"] as? String, ["grid", "list"].contains(raw) {
            libraryLayout = raw
        }
        if let raw = dict["librarySize"] as? String, ["small", "medium", "large"].contains(raw) {
            librarySize = raw
        }
        if let raw = dict["librarySort"] as? String, ["recent", "title", "author"].contains(raw) {
            librarySort = raw
        }
    }
}

struct ChromeHeading: Identifiable, Equatable, Sendable {
    let blockId: String
    let level: Int
    let text: String

    var id: String { blockId }
}

struct ChromeChapter: Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let path: String?
    let headings: [ChromeHeading]
}

struct IOSPageState: Equatable, Sendable {
    let number: Int
    let count: Int
    let label: String
    let canTurnBack: Bool
    let canTurnForward: Bool
}

struct IOSLibraryChromeState: Equatable, Sendable {
    let filter: LibraryFilter
    let search: String
    let totalCount: Int
    let overlayOpen: Bool
}

struct IOSReaderChromeState: Equatable, Sendable {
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
    let view: String
    let toolsVisible: Bool
    let canSpread: Bool
    let twoPage: Bool
    let isBook: Bool
    let isFileSet: Bool
    let ready: Bool
    let overlayOpen: Bool
    let page: IOSPageState?
}

enum IOSChromeState: Equatable, Sendable {
    case library(IOSLibraryChromeState)
    case reader(IOSReaderChromeState)

    var overlayOpen: Bool {
        switch self {
        case .library(let state): state.overlayOpen
        case .reader(let state): state.overlayOpen
        }
    }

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
            let overlayOpen = Self.boolValue(message["overlayOpen"])
            self = .library(IOSLibraryChromeState(
                filter: filter,
                search: search,
                totalCount: totalCount,
                overlayOpen: overlayOpen
            ))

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
                let chapterPath = Self.cappedString(dict["path"], maxLength: Self.maxStringLength)
                return ChromeChapter(
                    id: id,
                    title: chapterTitle,
                    path: chapterPath?.isEmpty == true ? nil : chapterPath,
                    headings: headings
                )
            }
            let chapterId = Self.cappedString(message["chapterId"], maxLength: 200)
            let rawView = message["view"] as? String
            let view = (rawView == "scroll" || rawView == "pages") ? rawView! : "scroll"
            var pageState: IOSPageState?
            if let pageDict = message["page"] as? [String: Any],
               let label = Self.cappedString(pageDict["label"], maxLength: 120)
            {
                pageState = IOSPageState(
                    number: max(1, pageDict["number"] as? Int ?? 1),
                    count: max(1, pageDict["count"] as? Int ?? 1),
                    label: label,
                    canTurnBack: Self.boolValue(pageDict["canTurnBack"]),
                    canTurnForward: Self.boolValue(pageDict["canTurnForward"])
                )
            }
            self = .reader(IOSReaderChromeState(
                title: title,
                authors: authors,
                chapters: chapters,
                chapterId: chapterId?.isEmpty == true ? nil : chapterId,
                readOnly: Self.boolValue(message["readOnly"]),
                canGoBack: Self.boolValue(message["canGoBack"]),
                detachedCount: max(0, message["detachedCount"] as? Int ?? 0),
                ruleCount: max(0, message["ruleCount"] as? Int ?? 0),
                patchCount: max(0, message["patchCount"] as? Int ?? 0),
                chatOpen: Self.boolValue(message["chatOpen"]),
                view: view,
                toolsVisible: Self.boolValue(message["toolsVisible"]),
                canSpread: Self.boolValue(message["canSpread"]),
                twoPage: Self.boolValue(message["twoPage"]),
                isBook: Self.boolValue(message["isBook"]),
                isFileSet: Self.boolValue(message["isFileSet"]),
                ready: Self.boolValue(message["ready"]),
                overlayOpen: Self.boolValue(message["overlayOpen"]),
                page: pageState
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
