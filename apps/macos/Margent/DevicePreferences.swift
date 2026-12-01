import Foundation

/// Preferences of this device: the interface language, the theme, the text size of documents,
/// the view in which documents are read, whether the application checks for a newer release, and
/// whether the reader closed the welcome panel. They belong to the device and not to the library, so the shell keeps them in
/// its user defaults. The web core reads and changes them through `WebCoreView`.
nonisolated enum DevicePreferences {
    static let languages: Set<String> = ["system", "en", "zh-Hans"]
    static let themes: Set<String> = ["light", "sepia", "dark", "oled"]
    static let accents: Set<String> = ["system", "teal", "cobalt", "forest", "indigo", "plum", "graphite"]
    static let agentColors: Set<String> = ["match", "teal", "cobalt", "forest", "indigo", "plum", "graphite"]
    static let textSizes: ClosedRange<Int> = 10...48
    static let textSizeSteps: [Int] = [14, 16, 18, 20, 22, 24, 28, 32]
    static let defaultTextSize = 18
    static let insertedBlockStyles: Set<String> = ["rule", "sheet", "indented"]
    static let marginNoteStyles: Set<String> = ["rule", "card", "plain"]
    static let views: Set<String> = ["scroll", "pages"]

    private static let languageKey = "language"
    private static let themeKey = "theme"
    private static let accentKey = "accent"
    private static let agentColorKey = "agentColor"
    private static let textSizeKey = "textSize"
    private static let insertedBlockStyleKey = "insertedBlockStyle"
    private static let marginNoteStyleKey = "marginNoteStyle"
    private static let viewKey = "view"
    private static let updateCheckKey = "updateCheck"
    private static let welcomeClosedKey = "welcomeClosed"

    /// Whether the application asks GitHub for a newer release; on unless the reader switched it off.
    static var updateCheck: Bool {
        UserDefaults.standard.object(forKey: updateCheckKey) as? Bool ?? true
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

    static var textSize: Int {
        let stored = UserDefaults.standard.integer(forKey: textSizeKey)
        return textSizes.contains(stored) ? stored : defaultTextSize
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
        let textSize = defaults.integer(forKey: textSizeKey)
        if textSizes.contains(textSize) {
            values[textSizeKey] = textSize
        }
        if let style = defaults.string(forKey: insertedBlockStyleKey), insertedBlockStyles.contains(style) {
            values[insertedBlockStyleKey] = style
        }
        if let style = defaults.string(forKey: marginNoteStyleKey), marginNoteStyles.contains(style) {
            values[marginNoteStyleKey] = style
        }
        if let view = defaults.string(forKey: viewKey), views.contains(view) {
            values[viewKey] = view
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
        if let textSize = changes[textSizeKey] as? Int, textSizes.contains(textSize) {
            defaults.set(textSize, forKey: textSizeKey)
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
        // A JSON boolean arrives as an NSNumber, which a number also does; only a boolean counts.
        if let value = changes[updateCheckKey] as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID() {
            defaults.set(value.boolValue, forKey: updateCheckKey)
        }
        if let value = changes[welcomeClosedKey] as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID() {
            defaults.set(value.boolValue, forKey: welcomeClosedKey)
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
