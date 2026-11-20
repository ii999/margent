import AppKit
import os

final class AppDelegate: NSObject, NSApplicationDelegate {
    private let logger = Logger(subsystem: Logging.subsystem, category: "shell")
    private var windows: [ReaderWindow] = []
    /// The service run the windows show, once the service is ready.
    private var service: (endpoint: ServiceEndpoint, secret: LaunchSecret)?
    private let credentialsWindow = CredentialsWindow()
    private lazy var supervisor = ServiceSupervisor { [weak self] event in
        self?.handle(event)
    }

    /// Whether this copy found another copy running and is quitting without having started.
    private var isSecondCopy = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard SingleInstance.acquire() else {
            logger.notice("Another copy of the app is running; bringing it to the front and quitting")
            isSecondCopy = true
            SingleInstance.activateRunningCopy()
            NSApp.terminate(nil)
            return
        }
        NSApp.mainMenu = MainMenu.make()
        openWindow()
        ModelEndpoints.removeReplacedKeys()
        supervisor.start()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if isSecondCopy { return .terminateNow }
        Task {
            await withTaskGroup(of: Void.self) { group in
                for window in windows {
                    group.addTask { await window.webCore.prepareToClose() }
                }
            }
            await supervisor.stop()
            sender.reply(toApplicationShouldTerminate: true)
        }
        return .terminateLater
    }

    /// Interleaf > Model Providers: the window in which the reader adds and removes credentials.
    @objc func showModelProviders(_ sender: Any?) {
        credentialsWindow.show()
    }

    /// File > New Window: another window of the web core on the running service.
    @objc func newWindow(_ sender: Any?) {
        openWindow()
    }

    private func openWindow() {
        let previous = NSApp.keyWindow ?? windows.last?.window
        let window = ReaderWindow(cascadingFrom: windows.isEmpty ? nil : previous)
        window.webCore.onPreferencesChange = { [weak self, weak window] languageChanged in
            if languageChanged {
                NSApp.mainMenu = MainMenu.make()
            }
            self?.preferencesChanged(except: window)
        }
        window.webCore.onOpenCredentials = { [weak self] provider in
            self?.credentialsWindow.show(adding: provider)
        }
        window.onClose = { [weak self] closed in
            self?.windows.removeAll { $0 === closed }
        }
        windows.append(window)
        window.window.makeKeyAndOrderFront(nil)
        if let service {
            load(window, from: service.endpoint, secret: service.secret)
        }
    }

    private func preferencesChanged(except origin: ReaderWindow?) {
        for window in windows where window !== origin {
            Task { await window.webCore.preferencesChanged() }
        }
    }

    private func handle(_ event: ServiceSupervisor.Event) {
        switch event {
        case .ready(let endpoint, let secret):
            service = (endpoint, secret)
            credentialsWindow.setProviders(endpoint.providers)
            for window in windows {
                load(window, from: endpoint, secret: secret)
            }
        case .failed(let error):
            showStartFailure(error)
        }
    }

    private func load(_ window: ReaderWindow, from endpoint: ServiceEndpoint, secret: LaunchSecret) {
        Task {
            do {
                try await window.webCore.load(from: endpoint, secret: secret)
            } catch {
                logger.error("The web core could not be loaded: \(error.localizedDescription, privacy: .public)")
                showStartFailure(error)
            }
        }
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
        if let window = NSApp.keyWindow ?? windows.first?.window {
            alert.beginSheetModal(for: window) { _ in NSApp.terminate(nil) }
        } else {
            alert.runModal()
            NSApp.terminate(nil)
        }
    }
}
