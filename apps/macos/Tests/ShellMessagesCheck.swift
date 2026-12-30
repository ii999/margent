import Foundation

/// A standalone check that the shell reads every field of the messages in
/// `packages/protocol/fixtures/shell`, run from the root of the repository. Only the localized
/// strings are supplied by the test executable.
nonisolated enum Localized {
    static func string(_ key: String, _ arguments: any CVarArg...) -> String { key }
}

@main
enum ShellMessagesCheck {
    static func main() throws {
        for message in try samples("macos") {
            let decoded: Any? = switch ChromeState(message: message) {
            case .library(let state): state
            case .reader(let state): state
            case nil: nil
            }
            var expected = message
            expected["screen"] = nil
            check(decoded.flatMap(plain), expected, "a \(message["screen"] ?? "missing") state")
        }

        // The process name is the domain of the defaults, which the reader's application never uses.
        let domain = ProcessInfo.processInfo.processName
        UserDefaults.standard.removePersistentDomain(forName: domain)
        defer { UserDefaults.standard.removePersistentDomain(forName: domain) }
        for message in try samples("preferences") where !message.isEmpty {
            _ = DevicePreferences.update(message)
            var stored = DevicePreferences.current()
            var expected = message
            // The system supplies its own accent color, which the web core only reads.
            stored["systemAccent"] = nil
            expected["systemAccent"] = nil
            // A saved voice model stands for the one that the picker still offers.
            expected["voiceModel"] = (message["voiceModel"] as? String)
                .flatMap(VoiceModelChoice.init(rawValue:))?.readerModel.rawValue
            check(stored, expected, "preferences")
        }
        print("The macOS shell reads every sample of the shared messages.")
    }

    private static func samples(_ name: String) throws -> [[String: Any]] {
        let file = URL(filePath: "packages/protocol/fixtures/shell/\(name).json")
        let value = try JSONSerialization.jsonObject(with: Data(contentsOf: file))
        guard let messages = value as? [[String: Any]], !messages.isEmpty else {
            fatalError("\(name).json holds no messages")
        }
        return messages
    }

    /// The decoded value in the form of the message it came from; an absent field stays absent.
    private static func plain(_ value: Any) -> Any? {
        if let choice = value as? any RawRepresentable { return choice.rawValue }
        let mirror = Mirror(reflecting: value)
        switch mirror.displayStyle {
        case .optional: return mirror.children.first.flatMap { plain($0.value) }
        case .collection: return mirror.children.compactMap { plain($0.value) }
        case .struct where !(value is String || value is Int || value is Bool):
            return Dictionary(uniqueKeysWithValues: mirror.children.compactMap { child in
                plain(child.value).map { (child.label ?? "", $0) }
            })
        default: return value
        }
    }

    private static func check(_ decoded: Any?, _ expected: [String: Any], _ subject: String) {
        guard let decoded = decoded as? [String: Any] else { fatalError("Refused \(subject)") }
        if NSDictionary(dictionary: decoded).isEqual(to: expected) { return }
        let keys = Set(decoded.keys).union(expected.keys).sorted()
        for key in keys where !NSArray(object: decoded[key] ?? NSNull())
            .isEqual(to: [expected[key] ?? NSNull()])
        {
            print("\(key): read \(decoded[key] ?? "nothing"), sent \(expected[key] ?? "nothing")")
        }
        fatalError("The shell and the contract disagree about \(subject)")
    }
}
