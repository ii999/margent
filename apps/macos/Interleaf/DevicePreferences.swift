import Foundation

/// Preferences of this device: the interface language, the theme, and the text size of
/// documents. They belong to the device and not to the library, so the shell keeps them in
/// its user defaults. The web core reads and changes them through `WebCoreView`.
nonisolated enum DevicePreferences {
    static let languages: Set<String> = ["system", "en", "zh-Hans"]
    static let themes: Set<String> = ["light", "sepia", "dark"]
    static let textSizes: ClosedRange<Int> = 10...48

    private static let languageKey = "language"
    private static let themeKey = "theme"
    private static let textSizeKey = "textSize"

    static var language: String? {
        UserDefaults.standard.string(forKey: languageKey).flatMap { languages.contains($0) ? $0 : nil }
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
        let textSize = defaults.integer(forKey: textSizeKey)
        if textSizes.contains(textSize) {
            values[textSizeKey] = textSize
        }
        return values
    }

    /// Stores the valid values among `changes` and ignores the rest. Returns whether the
    /// interface language changed.
    @discardableResult
    static func update(_ changes: [String: Any]) -> Bool {
        let defaults = UserDefaults.standard
        let previousLanguage = language
        if let language = changes[languageKey] as? String, languages.contains(language) {
            defaults.set(language, forKey: languageKey)
        }
        if let theme = changes[themeKey] as? String, themes.contains(theme) {
            defaults.set(theme, forKey: themeKey)
        }
        if let textSize = changes[textSizeKey] as? Int, textSizes.contains(textSize) {
            defaults.set(textSize, forKey: textSizeKey)
        }
        return language != previousLanguage
    }
}
