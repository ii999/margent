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
    /// While phones may connect, the service outlives the last window and a menu bar item offers
    /// Open and Quit.
    private var mobileHosting = false
    private var statusItem: NSStatusItem?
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
        settingsWindow.store.mobile.onHostingChange = { [weak self] hosting in
            self?.setMobileHosting(hosting)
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
        !mobileHosting
    }

    /// The Dock icon reopens a reader window while the app keeps hosting phones without one.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if windows.isEmpty { openWindow() }
        return true
    }

    private func setMobileHosting(_ hosting: Bool) {
        mobileHosting = hosting
        if hosting {
            if statusItem == nil {
                let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
                item.button?.image = NSImage(
                    systemSymbolName: "iphone.radiowaves.left.and.right",
                    accessibilityDescription: Localized.string("statusItem.label")
                )
                item.button?.image?.isTemplate = true
                statusItem = item
            }
            statusItem?.menu = makeStatusMenu()
        } else if let item = statusItem {
            NSStatusBar.system.removeStatusItem(item)
            statusItem = nil
        }
    }

    private func makeStatusMenu() -> NSMenu {
        let menu = NSMenu()
        let status = menu.addItem(withTitle: Localized.string("statusItem.hosting"), action: nil, keyEquivalent: "")
        status.isEnabled = false
        menu.addItem(.separator())
        menu.addItem(withTitle: Localized.string("statusItem.open"), action: #selector(openReader(_:)), keyEquivalent: "")
            .target = self
        menu.addItem(withTitle: Localized.string("statusItem.phones"), action: #selector(showPhoneAccess(_:)), keyEquivalent: "")
            .target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: Localized.string("menu.quit"), action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
        return menu
    }

    /// Menu bar > Open Margent: the frontmost reader window, or a new one when none is open.
    @objc func openReader(_ sender: Any?) {
        NSApp.activate()
        if let window = windows.last?.window {
            window.makeKeyAndOrderFront(nil)
        } else {
            openWindow()
        }
    }

    @objc func showPhoneAccess(_ sender: Any?) {
        NSApp.activate()
        settingsWindow.show(tab: .mobile)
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
            if statusItem != nil { statusItem?.menu = makeStatusMenu() }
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
            setMobileHosting(false)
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
