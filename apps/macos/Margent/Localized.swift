import Foundation

/// The shell's interface copy in the language the reader chose in the web core's settings.
///
/// The strings are in `Localizable.xcstrings`, in English and Simplified Chinese. The chosen
/// language is a device preference, so the shell looks strings up in that language's bundle
/// rather than in the system's language. Without a choice it follows the same rule as the web
/// core: the first of the system's preferred languages that the interface offers, so Simplified
/// Chinese only when a Chinese language comes before English in that list.
nonisolated enum Localized {
    static var language: String {
        if let chosen = DevicePreferences.language, chosen != "system" {
            return chosen
        }
        return systemLanguage
    }

    /// The language the system's preferences select, read without the reader's setting.
    static var systemLanguage: String {
        for tag in Locale.preferredLanguages.map({ $0.lowercased() }) {
            if tag.hasPrefix("zh") { return "zh-Hans" }
            if tag.hasPrefix("en") { return "en" }
        }
        return "en"
    }

    static func string(_ key: String) -> String {
        string(key, in: language)
    }

    static func string(_ key: String, _ arguments: any CVarArg...) -> String {
        format(key, in: language, arguments)
    }

    /// Copy shown before the shell holds its lock, when it may not read its settings, in the
    /// system's language.
    static func systemString(_ key: String) -> String {
        string(key, in: systemLanguage)
    }

    static func systemString(_ key: String, _ arguments: any CVarArg...) -> String {
        format(key, in: systemLanguage, arguments)
    }

    private static func string(_ key: String, in language: String) -> String {
        bundle(for: language).localizedString(forKey: key, value: nil, table: nil)
    }

    private static func format(_ key: String, in language: String, _ arguments: [any CVarArg]) -> String {
        String(format: string(key, in: language), locale: Locale(identifier: language), arguments: arguments)
    }

    private static func bundle(for language: String) -> Bundle {
        guard
            let path = Bundle.main.path(forResource: language, ofType: "lproj"),
            let bundle = Bundle(path: path)
        else {
            return .main
        }
        return bundle
    }
}
