import AppKit
import WebKit

/// Runs the layout prototypes in a WKWebView and prints their results as JSON.
///
/// Usage: layout-harness [paginator|selection|measure|all] [--build DIR] [--out DIR]
///
/// `--build` is the Vite output directory (default `dist`), and `--out` receives
/// JSON results and PNG snapshots (default `out`). Both are relative to the
/// current directory.
struct Options {
    var command = "all"
    var buildDirectory = URL(filePath: "dist")
    var outputDirectory = URL(filePath: "out")

    static func parse(_ arguments: [String]) throws -> Options {
        var options = Options()
        var remaining = arguments.dropFirst()
        while let argument = remaining.popFirst() {
            switch argument {
            case "paginator", "selection", "measure", "all":
                options.command = argument
            case "--build", "--out":
                guard let value = remaining.popFirst() else {
                    throw HarnessError.usage("\(argument) needs a directory")
                }
                let url = URL(filePath: value, directoryHint: .isDirectory)
                if argument == "--build" { options.buildDirectory = url } else { options.outputDirectory = url }
            default:
                throw HarnessError.usage(
                    "Unknown argument \(argument). Usage: layout-harness [paginator|selection|measure|all] [--build DIR] [--out DIR]"
                )
            }
        }
        return options
    }
}

@MainActor
func run(_ options: Options) async throws {
    let index = options.buildDirectory.appending(path: "index.html")
    guard FileManager.default.fileExists(atPath: index.path) else {
        throw HarnessError.missingBuild(index)
    }
    try FileManager.default.createDirectory(at: options.outputDirectory, withIntermediateDirectories: true)

    let host = WebHost(buildDirectory: options.buildDirectory, size: CGSize(width: 1400, height: 900))
    try await host.load()
    let scenarios = Scenarios(host: host, output: options.outputDirectory)

    var report: [String: Any] = [:]
    let environment = try await host.call("environment", EmptyArguments())
    report["environment"] = try JSONSerialization.jsonObject(with: environment)
    report["macOS"] = ProcessInfo.processInfo.operatingSystemVersionString
    report["date"] = ISO8601DateFormatter().string(from: Date())

    if ["paginator", "all"].contains(options.command) {
        report["paginator"] = try await scenarios.runPaginator()
    }
    if ["selection", "all"].contains(options.command) {
        let cases = try await scenarios.runSelection()
        let data = try JSONEncoder().encode(cases)
        try data.write(to: options.outputDirectory.appending(path: "selection.json"))
        report["selection"] = try JSONSerialization.jsonObject(with: data)
    }
    if ["measure", "all"].contains(options.command) {
        report["measurement"] = try await scenarios.runMeasurement()
    }

    let output = try JSONSerialization.data(
        withJSONObject: report, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
    FileHandle.standardOutput.write(output)
    FileHandle.standardOutput.write(Data("\n".utf8))
}

let application = NSApplication.shared
application.setActivationPolicy(.regular)
Task { @MainActor in
    do {
        try await run(try Options.parse(CommandLine.arguments))
        exit(0)
    } catch {
        FileHandle.standardError.write(Data("layout-harness: \(error)\n".utf8))
        exit(1)
    }
}
application.run()
