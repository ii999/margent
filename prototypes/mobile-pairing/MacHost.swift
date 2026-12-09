import AppKit

@MainActor
final class HostWindow: NSObject, NSApplicationDelegate {
    private let window = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: 500, height: 580),
        styleMask: [.titled, .closable], backing: .buffered, defer: false)
    private let address = NSTextField(string: "")
    private let status = NSTextField(
        wrappingLabelWithString: "Choose the Mac's local IPv4 address.")
    private let qr = NSImageView()
    private var child: Process?
    private let input = Pipe()
    private var directory: URL?

    func applicationDidFinishLaunching(_ notification: Notification) {
        window.title = "Margent Pairing Probe"
        address.placeholderString = "Local IPv4 address"
        let start = NSButton(title: "Start pairing", target: self, action: #selector(startHost))
        let fresh = NSButton(title: "New code", target: self, action: #selector(newCode))
        let stack = NSStackView(views: [address, start, qr, fresh, status])
        stack.orientation = .vertical
        stack.edgeInsets = NSEdgeInsets(top: 16, left: 16, bottom: 16, right: 16)
        qr.imageScaling = .scaleProportionallyUpOrDown
        qr.widthAnchor.constraint(equalToConstant: 380).isActive = true
        qr.heightAnchor.constraint(equalToConstant: 380).isActive = true
        address.widthAnchor.constraint(equalToConstant: 300).isActive = true
        window.contentView = stack
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    @objc func newCode() {
        guard child?.isRunning == true else { return }
        do { try input.fileHandleForWriting.write(contentsOf: Data("code\n".utf8)) } catch {
            status.stringValue = "Could not request a new code."
        }
    }

    @objc func startHost() {
        guard child == nil else { return }
        let proc = Process()
        proc.executableURL = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/node")
        proc.arguments = [
            Bundle.main.resourceURL!.appendingPathComponent("probe/host.mjs").path,
            address.stringValue,
        ]
        proc.standardInput = input
        let output = Pipe()
        proc.standardOutput = output
        proc.terminationHandler = { _ in
            Task { @MainActor in
                self.qr.image = nil
                self.child = nil
                self.status.stringValue = "Host stopped. Check the selected interface address."
            }
        }
        do {
            try proc.run()
            child = proc
            Task {
                do {
                    for try await line in output.fileHandleForReading.bytes.lines {
                        let start = "Fresh pairing code in "
                        if line.hasPrefix(start),
                            let end = line.range(of: " (120 s)", options: .backwards)
                        {
                            let path = String(
                                line[
                                    line.index(
                                        line.startIndex, offsetBy: start.count)..<end.lowerBound])
                            self.qr.image = NSImage(
                                contentsOfFile: (path as NSString).appendingPathComponent(
                                    "pair.png"))
                            self.status.stringValue =
                                "Scan this code on the iPhone within two minutes."
                        } else if line == "pair accepted" {
                            self.qr.image = nil
                            self.status.stringValue = "Phone paired."
                        }
                    }
                } catch { self.status.stringValue = "The host output stream closed." }
            }
        } catch { status.stringValue = "Cannot start the bundled service." }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) {
        try? input.fileHandleForWriting.close()
    }
}

@main
enum MacHost {
    @MainActor static func main() throws {
        if CommandLine.arguments.dropFirst().first == "--console" {
            let process = Process()
            process.executableURL = Bundle.main.bundleURL.appendingPathComponent(
                "Contents/Helpers/node")
            process.arguments =
                [Bundle.main.resourceURL!.appendingPathComponent("probe/host.mjs").path]
                + Array(CommandLine.arguments.dropFirst(2))
            let input = Pipe()
            process.standardInput = input
            try process.run()
            while process.isRunning, let command = readLine() {
                try input.fileHandleForWriting.write(contentsOf: Data((command + "\n").utf8))
                if command == "quit" { break }
            }
            try input.fileHandleForWriting.close()
            process.waitUntilExit()
            exit(process.terminationStatus)
        }
        let delegate = HostWindow()
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        app.delegate = delegate
        withExtendedLifetime(delegate) { app.run() }
    }
}
