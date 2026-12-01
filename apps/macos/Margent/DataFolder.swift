import Foundation

/// The installation's data folder, `~/Library/Application Support/Margent`, which holds the app
/// lock, the service's settings and writer ID, and by default the library. A Debug build takes
/// another folder from the environment variable `MARGENT_DATA_FOLDER`, so that an acceptance run
/// leaves the reader's own data alone. The device preferences stay in the user defaults.
enum DataFolder {
    nonisolated static var url: URL {
        #if DEBUG
            if let path = ProcessInfo.processInfo.environment["MARGENT_DATA_FOLDER"], path.hasPrefix("/") {
                return URL(filePath: path, directoryHint: .isDirectory)
            }
        #endif
        return URL.applicationSupportDirectory.appending(path: "Margent", directoryHint: .isDirectory)
    }
}
