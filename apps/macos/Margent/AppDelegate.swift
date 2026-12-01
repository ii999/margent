import AppKit
import os

final class AppDelegate: NSObject, NSApplicationDelegate {
    private let logger = Logger(subsystem: Logging.subsystem, category: "shell")
    private var iconAppearanceObservation: NSKeyValueObservation?
    private var systemColorsObserver: (any NSObjectProtocol)?
    private var windows: [ReaderWindow] = []
    /// The service run the windows show, once the service is ready.
    private var service: (endpoint: ServiceEndpoint, secret: LaunchSecret)?
    private let settingsWindow = SettingsWindow()
    private let updateCheck = UpdateCheck()
    private lazy var supervisor = ServiceSupervisor { [weak self] event in
        self?.handle(event)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        if #unavailable(macOS 26) {
            observeLegacyDockIconAppearance()
        }
        NSApp.mainMenu = MainMenu.make()
        settingsWindow.onPreferencesChange = { [weak self] change in
            self?.applyPreferencesChange(change, except: nil)
        }
        updateCheck.onChange = { [weak self] update in
            for window in self?.windows ?? [] {
                Task { await window.webCore.updateChanged(update) }
            }
        }
        systemColorsObserver = NotificationCenter.default.addObserver(
            forName: NSColor.systemColorsDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.handleSystemColorsChanged()
            }
        }
        openWindow()
        ModelEndpoints.removeReplacedKeys()
        supervisor.start()
    }

    private func observeLegacyDockIconAppearance() {
        guard let url = Bundle.main.url(forResource: "CeladonNight", withExtension: "icns"),
              let nightIcon = NSImage(contentsOf: url) else {
            logger.error("Could not load CeladonNight.icns for the dark Dock icon.")
            return
        }
        iconAppearanceObservation = NSApp.observe(\.effectiveAppearance, options: [.initial, .new]) { _, _ in
            Task { @MainActor in
                let appearance = NSApp.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua])
                NSApp.applicationIconImage = appearance == .darkAqua ? nightIcon : nil
            }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        true
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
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

    /// Margent > Settings… (Cmd+,): the native unified Settings window.
    @objc func showSettings(_ sender: Any?) {
        settingsWindow.show(tab: .general)
    }

    /// Margent > Model Providers…: opens Settings directly to Models & Credentials.
    @objc func showModelProviders(_ sender: Any?) {
        settingsWindow.show(tab: .models)
    }

    /// File > New Window: another window of the web core on the running service.
    @objc func newWindow(_ sender: Any?) {
        openWindow()
    }

    private func openWindow() {
        let previous = NSApp.keyWindow ?? windows.last?.window
        let window = ReaderWindow(cascadingFrom: windows.isEmpty ? nil : previous)
        window.webCore.onPreferencesChange = { [weak self, weak window] change in
            self?.applyPreferencesChange(change, except: window)
        }
        window.onLocalPreferencesChange = { [weak self] change in
            // Push native popover preference edits to all windows (including the originating one).
            self?.applyPreferencesChange(change, except: nil)
        }
        window.onOpenSettings = { [weak self] tab in
            self?.settingsWindow.show(tab: tab)
        }
        window.webCore.update = { [weak self] in self?.updateCheck.visible }
        window.webCore.onDismissUpdate = { [weak self] version in
            self?.updateCheck.dismiss(version)
        }
        window.webCore.onOpenCredentials = { [weak self] provider in
            self?.settingsWindow.show(tab: .models, addingProvider: provider)
        }
        window.webCore.onOpenSettings = { [weak self] tab in
            self?.settingsWindow.show(tab: tab ?? .general)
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

    private func applyPreferencesChange(_ change: DevicePreferences.Change, except origin: ReaderWindow?) {
        if change.language {
            NSApp.mainMenu = MainMenu.make()
            settingsWindow.refreshLocalization()
            for window in windows {
                window.refreshLocalization()
            }
        }
        if change.appearance {
            let theme = PaperTheme.current
            let accent = AccentColorChoice.current
            settingsWindow.applyAppearance(theme: theme, accent: accent)
            for window in windows {
                window.applyAppearance(theme: theme, accent: accent)
            }
        } else {
            settingsWindow.store.syncDevicePreferences()
            for window in windows {
                window.syncAppearanceControls()
            }
        }
        if change.updateCheck {
            updateCheck.apply()
        }
        for window in windows where window !== origin {
            Task { await window.webCore.preferencesChanged() }
        }
    }

    private func handleSystemColorsChanged() {
        let theme = PaperTheme.current
        let accent = AccentColorChoice.current
        settingsWindow.applyAppearance(theme: theme, accent: accent)
        for window in windows {
            window.applyAppearance(theme: theme, accent: accent)
            Task { await window.webCore.preferencesChanged() }
        }
    }

    private func handle(_ event: ServiceSupervisor.Event) {
        switch event {
        case .ready(let endpoint, let secret):
            service = (endpoint, secret)
            settingsWindow.setService(endpoint: endpoint, secret: secret)
            for window in windows {
                load(window, from: endpoint, secret: secret)
            }
            // The first check runs once the service, and with it the web core, is ready.
            updateCheck.apply()
        case .unavailable:
            service = nil
            settingsWindow.clearService()
        case .failed(let error):
            service = nil
            settingsWindow.clearService()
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
