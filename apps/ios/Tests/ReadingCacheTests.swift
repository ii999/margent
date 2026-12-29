import Foundation
import Testing
@testable import Margent

/// Each test uses its own folder in place of Application Support.
final class ReadingCacheTests {
    private let root = FileManager.default.temporaryDirectory.appending(path: "margent-\(UUID().uuidString)")
    private let book = "source0001/version001"
    private let index = ReadingCache.resourceKey("/")!
    private let picture = ReadingCache.resourceKey(
        "/api/sources/source0001/versions/version001/assets/\(String(repeating: "a", count: 32)).png")!
    private let content = ReadingCache.Resource(
        headers: ["Content-Type": "text/html", "Content-Security-Policy": "default-src 'none'"],
        data: Data("Private content".utf8))

    deinit { try? FileManager.default.removeItem(at: root) }

    private func cache(pin: String = "first", device: String = "phone") -> ReadingCache {
        ReadingCache(pin: pin, deviceID: device, root: root)
    }

    private func write(_ cache: ReadingCache, _ key: String, _ value: String) async throws {
        _ = try await cache.perform(["operation": "write", "key": key, "value": value])
    }

    private func read(_ cache: ReadingCache, _ key: String) async throws -> String? {
        try await cache.perform(["operation": "read", "key": key])
    }

    @Test func restoresAnEnrollmentOfflineWithoutSharingItsRecords() async throws {
        let original = cache()
        try await original.store(content, for: index)
        #expect(await !original.canRestore())
        try await write(original, "library", "Private library")
        try await write(original, "\(book)/chapter-9", "Private chapter")
        try await original.store(content, for: picture)

        let restored = cache()
        #expect(await restored.canRestore())
        #expect(try await read(restored, "\(book)/chapter-9") == "Private chapter")
        #expect(await restored.resource(for: index)?.headers == content.headers)
        #expect(await restored.resource(for: picture)?.data == content.data)
        for other in [cache(pin: "second"), cache(device: "another enrollment")] {
            #expect(await !other.canRestore())
            #expect(try await read(other, "library") == nil)
            #expect(await other.resource(for: picture) == nil)
        }
    }

    @Test func keepsThePageFromReplacingReaderCodeAndImages() async throws {
        let cache = cache()
        for key in ["web/index", picture, "../other/library", "\(book)/../../web/index", "/library"] {
            await #expect(throws: CocoaError.self) { try await self.write(cache, key, "other") }
            await #expect(throws: CocoaError.self) {
                _ = try await cache.perform(["operation": "discard", "key": key])
            }
        }
        for path in ["/api/settings", "/mobile/session", "/api/library", "/assets/../index.html"] {
            #expect(ReadingCache.resourceKey(path) == nil)
        }
    }

    @Test func discardsAVersionOrEverythingOfOneComputer() async throws {
        let first = cache()
        let other = cache(pin: "second")
        for cache in [first, other] {
            try await write(cache, "library", "Shelf")
            try await write(cache, "\(book)/outline", "First edition")
            try await write(cache, "source0001/version002/outline", "Second edition")
            try await cache.store(content, for: index)
            try await cache.store(content, for: picture)
        }
        _ = try await first.perform(["operation": "discard", "key": book])
        #expect(await first.resource(for: picture) == nil)
        #expect(try await read(first, "\(book)/outline") == nil)
        #expect(try await read(first, "source0001/version002/outline") == "Second edition")
        #expect(await first.canRestore())

        await ReadingCache.forget(pin: "first", root: root)
        #expect(await !first.canRestore())
        #expect(try await read(first, "source0001/version002/outline") == nil)
        #expect(await other.canRestore())
        #expect(await other.resource(for: picture)?.data == content.data)
    }
}
