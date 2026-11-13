import Foundation
import os

extension FileHandle {
    /// The lines the handle delivers, each as soon as its newline arrives, until end-of-file.
    ///
    /// The readability handler receives whatever data is available, so a line written by
    /// a child process is seen at once rather than when a read buffer fills.
    nonisolated func lines() -> AsyncStream<String> {
        let (lines, continuation) = AsyncStream<String>.makeStream()
        // The handler runs on a background queue; the lock makes the shared buffer safe
        // to reach from it.
        let splitter = OSAllocatedUnfairLock(initialState: LineSplitter())
        readabilityHandler = { handle in
            let data = handle.availableData
            if data.isEmpty {
                handle.readabilityHandler = nil
                if let rest = splitter.withLock({ $0.remainder }) {
                    continuation.yield(rest)
                }
                continuation.finish()
            } else {
                for line in splitter.withLock({ $0.lines(appending: data) }) {
                    continuation.yield(line)
                }
            }
        }
        return lines
    }
}

/// Splits a byte stream into lines terminated by a newline.
nonisolated struct LineSplitter: Sendable {
    private var pending = Data()

    mutating func lines(appending chunk: Data) -> [String] {
        pending.append(chunk)
        var lines: [String] = []
        while let newline = pending.firstIndex(of: UInt8(ascii: "\n")) {
            lines.append(String(decoding: pending[pending.startIndex..<newline], as: UTF8.self))
            pending.removeSubrange(pending.startIndex...newline)
        }
        return lines
    }

    /// The text after the last newline, if any.
    var remainder: String? {
        pending.isEmpty ? nil : String(decoding: pending, as: UTF8.self)
    }
}
