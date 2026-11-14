import Foundation

/// The shell's interface copy in the language the reader chose in the web core's settings.
///
/// The strings are in `Localizable.xcstrings`, in English and Simplified Chinese. The chosen
/// language is a device preference, so the shell looks strings up in that language's bundle
/// rather than in the system's language. Without a choice it follows the same rule as the web
/// core: Simplified Chinese when the system prefers any Chinese, English otherwise.
nonisolated enum Localized {
    static var language: String {
        if let chosen = DevicePreferences.language, chosen != "system" {
            return chosen
        }
        let prefersChinese = Locale.preferredLanguages.contains { $0.lowercased().hasPrefix("zh") }
        return prefersChinese ? "zh-Hans" : "en"
    }

    static func string(_ key: String) -> String {
        bundle.localizedString(forKey: key, value: nil, table: nil)
    }

    static func string(_ key: String, _ arguments: any CVarArg...) -> String {
        String(format: string(key), locale: Locale(identifier: language), arguments: arguments)
    }

    private static var bundle: Bundle {
        guard
            let path = Bundle.main.path(forResource: language, ofType: "lproj"),
            let bundle = Bundle(path: path)
        else {
            return .main
        }
        return bundle
    }
}
