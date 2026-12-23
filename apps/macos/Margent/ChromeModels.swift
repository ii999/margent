import AppKit
import SwiftUI

/// The four paper themes of the content plane (including true-black OLED), synced between AppKit
/// window chrome, WKWebView under-page background, and the web core's CSS design tokens.
nonisolated enum PaperTheme: String, CaseIterable, Identifiable, Sendable {
    case light
    case sepia
    case dark
    case oled

    var id: String { rawValue }

    static var current: PaperTheme {
        PaperTheme(rawValue: DevicePreferences.theme) ?? .light
    }

    var isDark: Bool {
        switch self {
        case .light, .sepia: false
        case .dark, .oled: true
        }
    }

    var appearanceName: NSAppearance.Name {
        isDark ? .darkAqua : .aqua
    }

    /// Paper canvas background matching `--paper` in `packages/web/src/styles.css`.
    var paperNSColor: NSColor {
        switch self {
        case .light: NSColor(srgbRed: 0.980, green: 0.973, blue: 0.953, alpha: 1) // #FAF8F3
        case .sepia: NSColor(srgbRed: 0.957, green: 0.925, blue: 0.863, alpha: 1) // #F4ECDC
        case .dark: NSColor(srgbRed: 0.094, green: 0.090, blue: 0.082, alpha: 1)  // #181715
        case .oled: NSColor(srgbRed: 0.000, green: 0.000, blue: 0.000, alpha: 1)  // #000000
        }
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

    var localizedTitle: String {
        switch self {
        case .light: Localized.string("appearance.theme.light")
        case .sepia: Localized.string("appearance.theme.sepia")
        case .dark: Localized.string("appearance.theme.dark")
        case .oled: Localized.string("appearance.theme.oled")
        }
    }
}

/// Curated ink palettes calibrated across all four paper themes to match
/// `packages/web/src/palette.ts`.
nonisolated enum ColorPreset: String, CaseIterable, Identifiable, Sendable {
    case teal
    case cobalt
    case forest
    case indigo
    case plum
    case graphite

    var id: String { rawValue }

    private var rgbByTheme: (light: (CGFloat, CGFloat, CGFloat), sepia: (CGFloat, CGFloat, CGFloat), dark: (CGFloat, CGFloat, CGFloat), oled: (CGFloat, CGFloat, CGFloat)) {
        switch self {
        case .teal:
            (
                light: (0x1C / 255.0, 0x6E / 255.0, 0x77 / 255.0), // #1C6E77
                sepia: (0x1B / 255.0, 0x61 / 255.0, 0x5D / 255.0), // #1B615D
                dark: (0x78 / 255.0, 0xC6 / 255.0, 0xCE / 255.0),  // #78C6CE
                oled: (0x78 / 255.0, 0xC6 / 255.0, 0xCE / 255.0)   // #78C6CE
            )
        case .cobalt:
            (
                light: (0x1F / 255.0, 0x56 / 255.0, 0x8A / 255.0), // #1F568A
                sepia: (0x21 / 255.0, 0x50 / 255.0, 0x7E / 255.0), // #21507E
                dark: (0x7B / 255.0, 0xB5 / 255.0, 0xEB / 255.0),  // #7BB5EB
                oled: (0x7B / 255.0, 0xB5 / 255.0, 0xEB / 255.0)   // #7BB5EB
            )
        case .forest:
            (
                light: (0x23 / 255.0, 0x68 / 255.0, 0x4A / 255.0), // #23684A
                sepia: (0x24 / 255.0, 0x5F / 255.0, 0x43 / 255.0), // #245F43
                dark: (0x75 / 255.0, 0xC7 / 255.0, 0x9F / 255.0),  // #75C79F
                oled: (0x75 / 255.0, 0xC7 / 255.0, 0x9F / 255.0)   // #75C79F
            )
        case .indigo:
            (
                light: (0x46 / 255.0, 0x49 / 255.0, 0x98 / 255.0), // #464998
                sepia: (0x43 / 255.0, 0x44 / 255.0, 0x8A / 255.0), // #43448A
                dark: (0x9F / 255.0, 0xA3 / 255.0, 0xEF / 255.0),  // #9FA3EF
                oled: (0x9F / 255.0, 0xA3 / 255.0, 0xEF / 255.0)   // #9FA3EF
            )
        case .plum:
            (
                light: (0x7D / 255.0, 0x35 / 255.0, 0x59 / 255.0), // #7D3559
                sepia: (0x73 / 255.0, 0x32 / 255.0, 0x52 / 255.0), // #733252
                dark: (0xDD / 255.0, 0x90 / 255.0, 0xB6 / 255.0),  // #DD90B6
                oled: (0xDD / 255.0, 0x90 / 255.0, 0xB6 / 255.0)   // #DD90B6
            )
        case .graphite:
            (
                light: (0x3D / 255.0, 0x3A / 255.0, 0x35 / 255.0), // #3D3A35
                sepia: (0x46 / 255.0, 0x3C / 255.0, 0x30 / 255.0), // #463C30
                dark: (0xCD / 255.0, 0xC6 / 255.0, 0xBC / 255.0),  // #CDC6BC
                oled: (0xD1 / 255.0, 0xCB / 255.0, 0xC1 / 255.0)   // #D1CBC1
            )
        }
    }

    func rgb(for theme: PaperTheme) -> (r: CGFloat, g: CGFloat, b: CGFloat) {
        let palette = rgbByTheme
        return switch theme {
        case .light: palette.light
        case .sepia: palette.sepia
        case .dark: palette.dark
        case .oled: palette.oled
        }
    }

    func nsColor(for theme: PaperTheme) -> NSColor {
        let c = rgb(for: theme)
        return NSColor(srgbRed: c.r, green: c.g, blue: c.b, alpha: 1)
    }

    func color(for theme: PaperTheme) -> Color {
        let c = rgb(for: theme)
        return Color(red: c.r, green: c.g, blue: c.b)
    }

    var localizedTitle: String {
        Localized.string("appearance.color.\(rawValue)")
    }
}

/// Interface accent color: follows macOS System Accent Color or selects a curated preset.
nonisolated enum AccentColorChoice: String, CaseIterable, Identifiable, Sendable {
    case system
    case teal
    case cobalt
    case forest
    case indigo
    case plum
    case graphite

    var id: String { rawValue }

    static var current: AccentColorChoice {
        AccentColorChoice(rawValue: DevicePreferences.accent) ?? .teal
    }

    var preset: ColorPreset? {
        ColorPreset(rawValue: rawValue)
    }

    /// Toolbar prominent pill tint for macOS 26+. Returns `nil` for `.system` so AppKit applies
    /// the native macOS system accent tint directly.
    func toolbarTintNSColor(for theme: PaperTheme) -> NSColor? {
        preset?.nsColor(for: theme)
    }

    /// SwiftUI `.tint(_:)` override. Returns `nil` for `.system` so SwiftUI follows the system accent.
    func swiftUIColor(for theme: PaperTheme) -> Color? {
        preset?.color(for: theme)
    }

    /// Concrete display color for swatches and borders in SwiftUI views.
    func swatchColor(for theme: PaperTheme) -> Color {
        preset?.color(for: theme) ?? Color.accentColor
    }

    /// Foreground color for checkmark / glyph icons drawn inside a circular swatch dot.
    func swatchForeground(for theme: PaperTheme) -> Color {
        guard let preset else { return .white }
        let c = preset.rgb(for: theme)
        let luminance = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
        return luminance > 0.45 ? Color(red: 0.08, green: 0.08, blue: 0.07) : .white
    }

    var localizedTitle: String {
        Localized.string("appearance.color.\(rawValue)")
    }

    /// Resolves the active macOS System Accent Color into sRGB `#RRGGBB` strings for both light
    /// and dark appearances so the embedded web core mirrors macOS System Settings accurately.
    @MainActor
    static func resolvedSystemAccentHexes() -> [String: String] {
        [
            "light": resolvedAccentHex(for: .aqua),
            "dark": resolvedAccentHex(for: .darkAqua),
        ]
    }

    @MainActor
    private static func resolvedAccentHex(for appearanceName: NSAppearance.Name) -> String {
        var resolved = NSColor.controlAccentColor
        if let appearance = NSAppearance(named: appearanceName) {
            appearance.performAsCurrentDrawingAppearance {
                resolved = NSColor.controlAccentColor.usingColorSpace(.sRGB) ?? NSColor.controlAccentColor
            }
        }
        guard let srgb = resolved.usingColorSpace(.sRGB) else {
            return appearanceName == .darkAqua ? "#78C6CE" : "#1C6E77"
        }
        let r = Int(round(max(0, min(1, srgb.redComponent)) * 255))
        let g = Int(round(max(0, min(1, srgb.greenComponent)) * 255))
        let b = Int(round(max(0, min(1, srgb.blueComponent)) * 255))
        return String(format: "#%02X%02X%02X", r, g, b)
    }
}

/// Independent color choice for Agent annotations, margin notes, glosses, and chat messages.
nonisolated enum AgentColorChoice: String, CaseIterable, Identifiable, Sendable {
    case match
    case teal
    case cobalt
    case forest
    case indigo
    case plum
    case graphite

    var id: String { rawValue }

    static var current: AgentColorChoice {
        AgentColorChoice(rawValue: DevicePreferences.agentColor) ?? .teal
    }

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

    var localizedTitle: String {
        Localized.string("appearance.color.\(rawValue)")
    }
}

/// Curated reading typeface families matching `packages/web/src/typography.ts`.
nonisolated enum ReaderFontChoice: String, CaseIterable, Identifiable, Sendable {
    case serif
    case charter
    case sans
    case kai
    case mono

    var id: String { rawValue }

    static var current: ReaderFontChoice {
        ReaderFontChoice(rawValue: DevicePreferences.fontFamily) ?? .serif
    }

    var localizedTitle: String {
        Localized.string("appearance.font.\(rawValue)")
    }

    /// Preview font tuned for the active interface script (`Aa` in English, `文` in Chinese).
    func previewFont(isChinese: Bool, size: CGFloat = 15) -> Font {
        let candidates: [String] = switch (self, isChinese) {
        case (.serif, false): ["Iowan Old Style", "Georgia"]
        case (.serif, true): ["Songti SC", "STSong"]
        case (.charter, false): ["Charter", "Georgia"]
        case (.charter, true): ["STFangsong", "Songti SC"]
        case (.sans, false): ["Avenir Next", "Helvetica Neue"]
        case (.sans, true): ["PingFang SC", "Hiragino Sans GB"]
        case (.kai, false): ["Palatino", "Georgia"]
        case (.kai, true): ["Kaiti SC", "STKaiti", "Songti SC"]
        case (.mono, _): ["Menlo"]
        }
        for name in candidates where NSFont(name: name, size: size) != nil {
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

nonisolated enum SettingsTab: String, CaseIterable, Identifiable, Sendable {
    case general
    case models
    case memory
    case safety
    case insights
    case mobile

    var id: String { rawValue }

    var localizedTitle: String {
        switch self {
        case .general: Localized.string("settings.tab.general")
        case .models: Localized.string("settings.tab.models")
        case .memory: Localized.string("settings.tab.memory")
        case .safety: Localized.string("settings.tab.safety")
        case .insights: Localized.string("settings.tab.insights")
        case .mobile: Localized.string("settings.tab.mobile")
        }
    }

    var symbolName: String {
        switch self {
        case .general: "gearshape"
        case .models: "key"
        case .memory: "brain"
        case .safety: "shield"
        case .insights: "chart.bar"
        case .mobile: "iphone"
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
    let path: String?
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
    let view: String
    let canSpread: Bool
    let twoPage: Bool
    let toolsVisible: Bool
    let isBook: Bool
    let isFileSet: Bool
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
                chatOpen: Self.boolValue(message["chatOpen"]),
                view: view,
                canSpread: Self.boolValue(message["canSpread"]),
                twoPage: Self.boolValue(message["twoPage"]),
                toolsVisible: Self.boolValue(message["toolsVisible"]),
                isBook: Self.boolValue(message["isBook"]),
                isFileSet: Self.boolValue(message["isFileSet"])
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
    let disabled: Bool
    let checked: Bool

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
            let disabled = (dict["disabled"] as? NSNumber)
                .map { CFGetTypeID($0) == CFBooleanGetTypeID() && $0.boolValue } ?? false
            let checked = (dict["checked"] as? NSNumber)
                .map { CFGetTypeID($0) == CFBooleanGetTypeID() && $0.boolValue } ?? false
            items.append(NativeMenuItem(
                id: id,
                title: title,
                symbol: validatedSymbol,
                destructive: destructive,
                separatorBefore: separatorBefore,
                disabled: disabled,
                checked: checked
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
