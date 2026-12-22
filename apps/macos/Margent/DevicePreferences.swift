import Foundation

nonisolated enum VoiceModelChoice: String, CaseIterable, Sendable {
    case gptLive = "gpt-live-1.2"
    case geminiLive = "gemini-live-1"
    case geminiDuplex = "gemini-live-duplex-1"
    case realtime = "gpt-realtime-2.1"

    // Resolve older preferences without changing which provider receives the microphone audio.
    var readerModel: Self {
        switch self {
        case .gptLive, .realtime: .gptLive
        case .geminiLive, .geminiDuplex: .geminiLive
        }
    }

    static let selectable = allCases.filter { $0.readerModel == $0 }

    var name: String {
        switch self {
        case .gptLive: "GPT-Live 1.2"
        case .geminiLive: "Gemini Live 1"
        case .geminiDuplex: "Gemini Live Duplex 1"
        case .realtime: "GPT-Realtime 2.1"
        }
    }

    var provider: String {
        switch self {
        case .gptLive, .realtime: "openai"
        case .geminiLive, .geminiDuplex: "google"
        }
    }
}

/// The native settings window and the web reader share these device-local preferences.
nonisolated enum DevicePreferences {
    static let languages: Set<String> = ["system", "en", "zh-Hans"]
    static let themes: Set<String> = ["light", "sepia", "dark", "oled"]
    static let accents: Set<String> = ["system", "teal", "cobalt", "forest", "indigo", "plum", "graphite"]
    static let agentColors: Set<String> = ["match", "teal", "cobalt", "forest", "indigo", "plum", "graphite"]
    static let fontFamilies: Set<String> = ["serif", "charter", "sans", "kai", "mono"]
    static let lineHeights: Set<String> = ["compact", "standard", "relaxed", "loose"]
    static let paragraphSpacings: Set<String> = ["tight", "standard", "wide"]
    static let letterSpacings: Set<String> = ["normal", "relaxed", "wide"]
    static let contentWidths: Set<String> = ["narrow", "standard", "wide"]
    static let textAligns: Set<String> = ["start", "justify"]
    static let textSizes: ClosedRange<Int> = 10...48
    static let textSizeSteps: [Int] = [14, 16, 18, 20, 22, 24, 28, 32]
    static let defaultTextSize = 18
    static let insertedBlockStyles: Set<String> = ["rule", "sheet", "indented"]
    static let marginNoteStyles: Set<String> = ["rule", "card", "plain"]
    static let views: Set<String> = ["scroll", "pages"]
    static let pageTurnAnimations: Set<String> = ["none", "fade", "slide", "cover"]
    static let libraryLayouts: Set<String> = ["grid", "list"]
    static let librarySizes: Set<String> = ["small", "medium", "large"]
    static let librarySorts: Set<String> = ["recent", "title", "author"]

    static func defaultTypographyPreferences() -> [String: Any] {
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

    private static let languageKey = "language"
    private static let themeKey = "theme"
    private static let accentKey = "accent"
    private static let agentColorKey = "agentColor"
    private static let fontFamilyKey = "fontFamily"
    private static let textSizeKey = "textSize"
    private static let lineHeightKey = "lineHeight"
    private static let paragraphSpacingKey = "paragraphSpacing"
    private static let letterSpacingKey = "letterSpacing"
    private static let contentWidthKey = "contentWidth"
    private static let textAlignKey = "textAlign"
    private static let insertedBlockStyleKey = "insertedBlockStyle"
    private static let marginNoteStyleKey = "marginNoteStyle"
    private static let viewKey = "view"
    private static let voiceModelKey = "voiceModel"
    private static let voiceSpeakerKey = "voiceSpeaker"
    private static let voiceAuthorizedKey = "voiceAuthorized"
    private static let twoPageKey = "twoPage"
    private static let pageTurnAnimationKey = "pageTurnAnimation"
    private static let libraryLayoutKey = "libraryLayout"
    private static let librarySizeKey = "librarySize"
    private static let librarySortKey = "librarySort"
    private static let updateCheckKey = "updateCheck"
    private static let welcomeClosedKey = "welcomeClosed"

    /// Whether the application asks GitHub for a newer release; on unless the reader switched it off.
    static var updateCheck: Bool {
        UserDefaults.standard.object(forKey: updateCheckKey) as? Bool ?? true
    }

    static var voiceModel: VoiceModelChoice? {
        UserDefaults.standard.string(forKey: voiceModelKey).flatMap(VoiceModelChoice.init(rawValue:))?.readerModel
    }

    static var voiceSpeaker: Bool {
        UserDefaults.standard.object(forKey: voiceSpeakerKey) as? Bool ?? true
    }

    static var language: String? {
        UserDefaults.standard.string(forKey: languageKey).flatMap { languages.contains($0) ? $0 : nil }
    }

    static var theme: String {
        guard let stored = UserDefaults.standard.string(forKey: themeKey), themes.contains(stored) else {
            return "light"
        }
        return stored
    }

    static var accent: String {
        guard let stored = UserDefaults.standard.string(forKey: accentKey), accents.contains(stored) else {
            return "teal"
        }
        return stored
    }

    static var agentColor: String {
        guard let stored = UserDefaults.standard.string(forKey: agentColorKey), agentColors.contains(stored) else {
            return "teal"
        }
        return stored
    }

    static var fontFamily: String {
        guard let stored = UserDefaults.standard.string(forKey: fontFamilyKey),
              fontFamilies.contains(stored)
        else { return "serif" }
        return stored
    }

    static var textSize: Int {
        let stored = UserDefaults.standard.integer(forKey: textSizeKey)
        return textSizes.contains(stored) ? stored : defaultTextSize
    }

    static var lineHeight: String {
        guard let stored = UserDefaults.standard.string(forKey: lineHeightKey),
              lineHeights.contains(stored)
        else { return "standard" }
        return stored
    }

    static var paragraphSpacing: String {
        guard let stored = UserDefaults.standard.string(forKey: paragraphSpacingKey),
              paragraphSpacings.contains(stored)
        else { return "standard" }
        return stored
    }

    static var letterSpacing: String {
        guard let stored = UserDefaults.standard.string(forKey: letterSpacingKey),
              letterSpacings.contains(stored)
        else { return "normal" }
        return stored
    }

    static var contentWidth: String {
        guard let stored = UserDefaults.standard.string(forKey: contentWidthKey),
              contentWidths.contains(stored)
        else { return "standard" }
        return stored
    }

    static var textAlign: String {
        guard let stored = UserDefaults.standard.string(forKey: textAlignKey),
              textAligns.contains(stored)
        else { return "start" }
        return stored
    }

    static var isDefaultTypography: Bool {
        fontFamily == "serif"
            && textSize == defaultTextSize
            && lineHeight == "standard"
            && paragraphSpacing == "standard"
            && letterSpacing == "normal"
            && contentWidth == "standard"
            && textAlign == "start"
    }

    static var insertedBlockStyle: String {
        guard let stored = UserDefaults.standard.string(forKey: insertedBlockStyleKey),
              insertedBlockStyles.contains(stored)
        else { return "rule" }
        return stored
    }

    static var marginNoteStyle: String {
        guard let stored = UserDefaults.standard.string(forKey: marginNoteStyleKey),
              marginNoteStyles.contains(stored)
        else { return "rule" }
        return stored
    }

    static var view: String {
        guard let stored = UserDefaults.standard.string(forKey: viewKey), views.contains(stored) else {
            return "scroll"
        }
        return stored
    }

    static var pageTurnAnimation: String {
        guard let stored = UserDefaults.standard.string(forKey: pageTurnAnimationKey),
              pageTurnAnimations.contains(stored)
        else { return "none" }
        return stored
    }

    static var libraryLayout: String {
        guard let stored = UserDefaults.standard.string(forKey: libraryLayoutKey),
              libraryLayouts.contains(stored)
        else { return "grid" }
        return stored
    }

    static var librarySize: String {
        guard let stored = UserDefaults.standard.string(forKey: librarySizeKey),
              librarySizes.contains(stored)
        else { return "medium" }
        return stored
    }

    static var librarySort: String {
        guard let stored = UserDefaults.standard.string(forKey: librarySortKey),
              librarySorts.contains(stored)
        else { return "recent" }
        return stored
    }

    /// Steps `textSize` to the next larger or smaller value in `textSizeSteps` and returns the new size.
    static func steppedTextSize(direction: Int) -> Int {
        let current = textSize
        if direction > 0 {
            return textSizeSteps.first(where: { $0 > current }) ?? textSizeSteps.last ?? defaultTextSize
        }
        return textSizeSteps.last(where: { $0 < current }) ?? textSizeSteps.first ?? defaultTextSize
    }

    /// The preferences as the web core receives them; absent values are left out.
    static func current() -> [String: Any] {
        let defaults = UserDefaults.standard
        var values: [String: Any] = [:]
        if let language {
            values[languageKey] = language
        }
        if let theme = defaults.string(forKey: themeKey), themes.contains(theme) {
            values[themeKey] = theme
        }
        if let accent = defaults.string(forKey: accentKey), accents.contains(accent) {
            values[accentKey] = accent
        }
        if let agentColor = defaults.string(forKey: agentColorKey), agentColors.contains(agentColor) {
            values[agentColorKey] = agentColor
        }
        if let fontFamily = defaults.string(forKey: fontFamilyKey), fontFamilies.contains(fontFamily) {
            values[fontFamilyKey] = fontFamily
        }
        let textSize = defaults.integer(forKey: textSizeKey)
        if textSizes.contains(textSize) {
            values[textSizeKey] = textSize
        }
        if let lineHeight = defaults.string(forKey: lineHeightKey), lineHeights.contains(lineHeight) {
            values[lineHeightKey] = lineHeight
        }
        if let spacing = defaults.string(forKey: paragraphSpacingKey), paragraphSpacings.contains(spacing) {
            values[paragraphSpacingKey] = spacing
        }
        if let spacing = defaults.string(forKey: letterSpacingKey), letterSpacings.contains(spacing) {
            values[letterSpacingKey] = spacing
        }
        if let width = defaults.string(forKey: contentWidthKey), contentWidths.contains(width) {
            values[contentWidthKey] = width
        }
        if let align = defaults.string(forKey: textAlignKey), textAligns.contains(align) {
            values[textAlignKey] = align
        }
        if let style = defaults.string(forKey: insertedBlockStyleKey), insertedBlockStyles.contains(style) {
            values[insertedBlockStyleKey] = style
        }
        if let style = defaults.string(forKey: marginNoteStyleKey), marginNoteStyles.contains(style) {
            values[marginNoteStyleKey] = style
        }
        if let voiceModel {
            values[voiceModelKey] = voiceModel.rawValue
            values[voiceAuthorizedKey] = defaults.bool(forKey: voiceAuthorizedKey)
        }
        values[voiceSpeakerKey] = voiceSpeaker
        values[twoPageKey] = defaults.bool(forKey: twoPageKey)
        if let view = defaults.string(forKey: viewKey), views.contains(view) {
            values[viewKey] = view
        }
        if let animation = defaults.string(forKey: pageTurnAnimationKey),
           pageTurnAnimations.contains(animation)
        {
            values[pageTurnAnimationKey] = animation
        }
        if let layout = defaults.string(forKey: libraryLayoutKey), libraryLayouts.contains(layout) {
            values[libraryLayoutKey] = layout
        }
        if let size = defaults.string(forKey: librarySizeKey), librarySizes.contains(size) {
            values[librarySizeKey] = size
        }
        if let sort = defaults.string(forKey: librarySortKey), librarySorts.contains(sort) {
            values[librarySortKey] = sort
        }
        values[updateCheckKey] = updateCheck
        values[welcomeClosedKey] = defaults.bool(forKey: welcomeClosedKey)
        return values
    }

    /// What a change of the preferences changed beyond what the web core shows.
    struct Change {
        let language: Bool
        let theme: Bool
        let accent: Bool
        let agentColor: Bool
        let updateCheck: Bool

        var appearance: Bool { theme || accent || agentColor }
    }

    /// Stores the valid values among `changes` and ignores the rest. Returns whether the
    /// interface language, appearance preferences, and the update check changed.
    @discardableResult
    static func update(_ changes: [String: Any]) -> Change {
        let defaults = UserDefaults.standard
        let previousLanguage = language
        let previousTheme = theme
        let previousAccent = accent
        let previousAgentColor = agentColor
        let previousUpdateCheck = updateCheck
        if let language = changes[languageKey] as? String, languages.contains(language) {
            defaults.set(language, forKey: languageKey)
        }
        if let theme = changes[themeKey] as? String, themes.contains(theme) {
            defaults.set(theme, forKey: themeKey)
        }
        if let accent = changes[accentKey] as? String, accents.contains(accent) {
            defaults.set(accent, forKey: accentKey)
        }
        if let agentColor = changes[agentColorKey] as? String, agentColors.contains(agentColor) {
            defaults.set(agentColor, forKey: agentColorKey)
        }
        if let fontFamily = changes[fontFamilyKey] as? String, fontFamilies.contains(fontFamily) {
            defaults.set(fontFamily, forKey: fontFamilyKey)
        }
        if let textSize = changes[textSizeKey] as? Int, textSizes.contains(textSize) {
            defaults.set(textSize, forKey: textSizeKey)
        }
        if let lineHeight = changes[lineHeightKey] as? String, lineHeights.contains(lineHeight) {
            defaults.set(lineHeight, forKey: lineHeightKey)
        }
        if let spacing = changes[paragraphSpacingKey] as? String, paragraphSpacings.contains(spacing) {
            defaults.set(spacing, forKey: paragraphSpacingKey)
        }
        if let spacing = changes[letterSpacingKey] as? String, letterSpacings.contains(spacing) {
            defaults.set(spacing, forKey: letterSpacingKey)
        }
        if let width = changes[contentWidthKey] as? String, contentWidths.contains(width) {
            defaults.set(width, forKey: contentWidthKey)
        }
        if let align = changes[textAlignKey] as? String, textAligns.contains(align) {
            defaults.set(align, forKey: textAlignKey)
        }
        if let style = changes[insertedBlockStyleKey] as? String, insertedBlockStyles.contains(style) {
            defaults.set(style, forKey: insertedBlockStyleKey)
        }
        if let style = changes[marginNoteStyleKey] as? String, marginNoteStyles.contains(style) {
            defaults.set(style, forKey: marginNoteStyleKey)
        }
        if let view = changes[viewKey] as? String, views.contains(view) {
            defaults.set(view, forKey: viewKey)
        }
        if let animation = changes[pageTurnAnimationKey] as? String,
           pageTurnAnimations.contains(animation)
        {
            defaults.set(animation, forKey: pageTurnAnimationKey)
        }
        if let layout = changes[libraryLayoutKey] as? String, libraryLayouts.contains(layout) {
            defaults.set(layout, forKey: libraryLayoutKey)
        }
        if let size = changes[librarySizeKey] as? String, librarySizes.contains(size) {
            defaults.set(size, forKey: librarySizeKey)
        }
        if let sort = changes[librarySortKey] as? String, librarySorts.contains(sort) {
            defaults.set(sort, forKey: librarySortKey)
        }
        if let id = changes[voiceModelKey] as? String, let model = VoiceModelChoice(rawValue: id) {
            defaults.set(model.rawValue, forKey: voiceModelKey)
        }
        // A JSON boolean arrives as an NSNumber, which a number also does. Only a boolean counts.
        for key in [voiceAuthorizedKey, voiceSpeakerKey, twoPageKey, updateCheckKey, welcomeClosedKey] {
            if let value = changes[key] as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID() {
                defaults.set(value.boolValue, forKey: key)
            }
        }
        return Change(
            language: language != previousLanguage,
            theme: theme != previousTheme,
            accent: accent != previousAccent,
            agentColor: agentColor != previousAgentColor,
            updateCheck: updateCheck != previousUpdateCheck
        )
    }
}
