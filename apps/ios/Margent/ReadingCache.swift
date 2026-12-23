import CryptoKit
import Foundation
import OSLog

/// All cache I/O runs off the main actor. Removing an enrollment is ordered with its last writes.
@globalActor
actor ReadingDisk {
    static let shared = ReadingDisk()
}

/// Only the pinned transport can write executable resources. The page can save reading records
/// under the current enrollment, but cannot name a local path or replace a script or an image.
nonisolated struct ReadingCache: Sendable {
    struct Resource: Codable, Sendable {
        let headers: [String: String]
        let data: Data
    }

    private static let log = Logger(subsystem: "app.margent.Margent", category: "reading-cache")
    private static var location: URL {
        URL.applicationSupportDirectory.appending(path: "Reading-v1", directoryHint: .isDirectory)
    }

    private static func name(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private let directory: URL

    init(pin: String, deviceID: String, root: URL? = nil) {
        directory = (root ?? Self.location).appending(path: Self.name(pin))
            .appending(path: Self.name(deviceID), directoryHint: .isDirectory)
    }

    @ReadingDisk static func forget(pin: String, root: URL? = nil) {
        let folder = (root ?? location).appending(path: name(pin))
        do {
            try remove(folder)
        } catch {
            log.error("Could not remove the saved books for the forgotten computer: \(error.localizedDescription)")
        }
    }

    @ReadingDisk private static func remove(_ url: URL) throws {
        if FileManager.default.fileExists(atPath: url.path(percentEncoded: false)) {
            try FileManager.default.removeItem(at: url)
        }
    }

    @ReadingDisk private func save(_ data: Data, at path: String) throws {
        try Task.checkCancellation()
        let url = directory.appending(path: path)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        var folder = directory
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        try data.write(to: url, options: [.atomic, .completeFileProtection])
    }

    @ReadingDisk private func read(_ path: String) throws -> Data? {
        do {
            return try Data(contentsOf: directory.appending(path: path))
        } catch CocoaError.fileReadNoSuchFile {
            return nil
        }
    }

    @ReadingDisk func perform(_ request: [String: String]) throws -> String? {
        guard let key = request["key"], let operation = request["operation"] else {
            throw CocoaError(.fileReadInvalidFileName)
        }
        if operation == "discard", key.wholeMatch(of: /[a-z0-9]{10}(?:\/[a-z0-9]{10})?/) != nil {
            try Self.remove(directory.appending(path: key))
            return nil
        }
        guard key.wholeMatch(of: /library|preferences|positions|[a-z0-9]{10}\/[a-z0-9]{10}\/(?:outline|layer|chapter-[0-9]+)/) != nil
        else { throw CocoaError(.fileReadInvalidFileName) }
        switch operation {
        case "read":
            guard let data = try read(key) else { return nil }
            return String(decoding: data, as: UTF8.self)
        case "write":
            guard let value = request["value"] else { throw CocoaError(.fileWriteUnknown) }
            try save(Data(value.utf8), at: key)
            return nil
        default:
            throw CocoaError(.featureUnsupported)
        }
    }

    /// Resources keep the security policy rewritten by the transport, even after a route change.
    static func resourceKey(_ path: String) -> String? {
        if path == "/" { return "web/index" }
        if path.wholeMatch(of: /\/assets\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*/) != nil {
            return "web/" + name(path)
        }
        if let match = path.wholeMatch(of: /\/api\/sources\/([a-z0-9]{10})\/versions\/([a-z0-9]{10})\/assets\/[a-f0-9]{32}\.(?:png|jpg|gif|webp|avif|svg)/) {
            return "\(match.1)/\(match.2)/image-" + name(path)
        }
        if let match = path.wholeMatch(of: /\/api\/sources\/([a-z0-9]{10})\/fetched\/[a-z0-9]{10}\/[a-f0-9]{32}\.(?:png|jpg|gif|webp|avif|svg)/) {
            return "\(match.1)/image-" + name(path)
        }
        return nil
    }

    @ReadingDisk func canRestore() -> Bool {
        FileManager.default.fileExists(atPath: directory.appending(path: "library").path(percentEncoded: false)) &&
            resource(for: "web/index") != nil
    }

    @ReadingDisk func resource(for key: String) -> Resource? {
        do {
            guard let data = try read(key) else { return nil }
            return try PropertyListDecoder().decode(Resource.self, from: data)
        } catch {
            Self.log.error("Could not read a cached reader resource: \(error.localizedDescription)")
            return nil
        }
    }

    @ReadingDisk func store(_ resource: Resource, for key: String) throws {
        let encoder = PropertyListEncoder()
        encoder.outputFormat = .binary
        try save(encoder.encode(resource), at: key)
    }
}
