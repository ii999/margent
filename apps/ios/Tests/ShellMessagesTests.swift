import Foundation
import Testing
@testable import Margent

/// The application reads every field of the messages in `packages/protocol/fixtures/shell`.
struct ShellMessagesTests {
    @Test func readsEveryChromeState() throws {
        for message in try samples("mobile") {
            let state = try #require(IOSChromeState(message: message))
            let decoded: Any = switch state {
            case .library(let library): library
            case .reader(let reader): reader
            }
            let expected = message.filter {
                !["screen", "preferences", "settingsSections"].contains($0.key)
            }
            #expect(plain(decoded) as? NSDictionary == expected as NSDictionary)
        }
    }

    @Test func readsEveryPreference() throws {
        // The web core alone uses these on a phone.
        let unused = [
            "systemAccent", "twoPage", "updateCheck", "voiceAuthorized", "voiceModel", "voiceSpeaker",
            "welcomeClosed",
        ]
        var preferences = IOSPreferences()
        for message in try samples("preferences") where !message.isEmpty {
            preferences.apply(message)
            let expected = message.filter { !unused.contains($0.key) }
            #expect(plain(preferences) as? NSDictionary == expected as NSDictionary)
        }
    }

    /// The simulator reads the samples from the checkout that built the tests.
    private func samples(_ name: String) throws -> [[String: Any]] {
        let file = URL(filePath: #filePath)
            .appending(path: "../../../../packages/protocol/fixtures/shell/\(name).json").standardized
        let value = try JSONSerialization.jsonObject(with: Data(contentsOf: file))
        let messages = try #require(value as? [[String: Any]])
        try #require(!messages.isEmpty)
        return messages
    }

    /// The decoded value in the form of the message it came from; an absent field stays absent.
    private func plain(_ value: Any) -> Any? {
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
}
