import AppKit
import os

final class AppDelegate: NSObject, NSApplicationDelegate {
    private let webCore = WebCoreView()
    private let logger = Logger(subsystem: Logging.subsystem, category: "shell")
    private var window: NSWindow?
    private lazy var supervisor = ServiceSupervisor { [weak self] event in
        self?.handle(event)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.mainMenu = MainMenu.make()
        window = makeWindow()
        window?.makeKeyAndOrderFront(nil)
        webCore.onTitleChange = { [weak self] title in
            self?.window?.title = title.isEmpty ? "Interleaf" : title
        }
        webCore.onLanguageChange = {
            NSApp.mainMenu = MainMenu.make()
        }
        supervisor.start()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        Task {
            await webCore.prepareToClose()
            await supervisor.stop()
            sender.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }

    private func handle(_ event: ServiceSupervisor.Event) {
        switch event {
        case .ready(let endpoint, let secret):
            Task {
                do {
                    try await webCore.load(from: endpoint, secret: secret)
                } catch {
                    logger.error("The web core could not be loaded: \(error.localizedDescription, privacy: .public)")
                    showStartFailure(error)
                }
            }
        case .failed(let error):
            showStartFailure(error)
        }
    }

    private func makeWindow() -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1100, height: 760),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Interleaf"
        window.contentView = webCore.webView
        window.setFrameAutosaveName("Main")
        if !window.setFrameUsingName("Main") {
            window.center()
        }
        return window
    }

    private func showStartFailure(_ error: any Error) {
        let alert = NSAlert()
        alert.alertStyle = .critical
        alert.messageText = Localized.string("alert.startFailed.title")
        alert.informativeText = Localized.string(
            "alert.startFailed.body",
            error.localizedDescription,
            Logging.subsystem
        )
        alert.addButton(withTitle: Localized.string("alert.quit"))
        if let window {
            alert.beginSheetModal(for: window) { _ in NSApp.terminate(nil) }
        } else {
            alert.runModal()
            NSApp.terminate(nil)
        }
    }
}
