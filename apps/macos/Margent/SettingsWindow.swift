import AppKit
import SwiftUI
import UniformTypeIdentifiers

/// Native macOS Settings window (`Cmd+,`) with zero sidebar and six tabs in the system's settings
/// toolbar: General, Models & Credentials, Memory, Budget & Safety, Insights & Usage, and Mobile.
///
/// Absorbs `CredentialsWindow` directly into the Models & Credentials tab so API keys
/// remain isolated in the native shell while local-service settings communicate directly over
/// loopback via `ServiceClient`.
final class SettingsWindow: NSObject, NSWindowDelegate, NSToolbarDelegate {
    let store = SettingsStore()
    var onPreferencesChange: ((DevicePreferences.Change) -> Void)?

    private var window: NSWindow?

    override init() {
        super.init()
        store.onPreferencesChange = { [weak self] change in
            self?.onPreferencesChange?(change)
        }
        store.hostWindow = { [weak self] in self?.window }
    }

    /// Supplies the active local service endpoint and launch secret once the service is ready.
    func setService(endpoint: ServiceEndpoint, secret: LaunchSecret) {
        store.setService(endpoint: endpoint, secret: secret)
        if window?.isVisible == true {
            Task { await store.reloadCurrentTab(clearBanner: false) }
        }
    }

    /// Clears the active service client and cancels all outstanding requests immediately when the
    /// service child exits or shuts down.
    func clearService() {
        store.clearService()
    }

    /// Syncs the Settings window appearance and tint to the active paper theme and accent color.
    func applyAppearance(theme: PaperTheme, accent _: AccentColorChoice) {
        store.syncDevicePreferences()
        window?.appearance = NSAppearance(named: theme.appearanceName)
    }

    /// Refreshes SwiftUI labels and window title after an interface language switch.
    func refreshLocalization() {
        store.languageRevision += 1
        for item in window?.toolbar?.items ?? [] { label(item) }
        syncSelectedTab()
    }

    /// Shows the unified Settings window on `tab`, optionally opening the credential/endpoint sheet
    /// for `provider`.
    func show(tab: SettingsTab = .general, addingProvider provider: String? = nil) {
        store.selectedTab = tab
        store.syncDevicePreferences()
        store.credentials.refresh()
        let window = window ?? makeWindow()
        self.window = window
        window.appearance = NSAppearance(named: PaperTheme.current.appearanceName)
        window.makeKeyAndOrderFront(nil)
        Task { await store.reloadCurrentTab() }
        if let provider {
            store.selectedTab = .models
            Task {
                await store.credentials.access.unlock()
                guard window.isVisible, store.selectedTab == .models else { return }
                store.credentials.openForm(for: provider)
            }
        }
        syncSelectedTab()
    }

    private func makeWindow() -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 880, height: 640),
            styleMask: [.titled, .closable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.toolbarStyle = .preference
        let toolbar = NSToolbar(identifier: "MargentSettingsToolbar")
        toolbar.delegate = self
        toolbar.displayMode = .iconAndLabel
        toolbar.allowsUserCustomization = false
        window.toolbar = toolbar
        window.isMovableByWindowBackground = true
        window.minSize = NSSize(width: 840, height: 500)
        window.contentViewController = NSHostingController(rootView: SettingsRootView(store: store))
        // Installing the controller shrinks the window to the smallest size its content accepts.
        window.setContentSize(NSSize(width: 880, height: 640))
        window.setFrameAutosaveName("MargentSettings")
        window.center()
        window.delegate = self
        return window
    }

    // MARK: - Tabs

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        SettingsTab.allCases.map { NSToolbarItem.Identifier($0.rawValue) }
    }

    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        toolbarDefaultItemIdentifiers(toolbar)
    }

    func toolbarSelectableItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        toolbarDefaultItemIdentifiers(toolbar)
    }

    func toolbar(
        _ toolbar: NSToolbar,
        itemForItemIdentifier itemIdentifier: NSToolbarItem.Identifier,
        willBeInsertedIntoToolbar flag: Bool
    ) -> NSToolbarItem? {
        let item = NSToolbarItem(itemIdentifier: itemIdentifier)
        item.target = self
        item.action = #selector(selectTab(_:))
        label(item)
        return item
    }

    private func label(_ item: NSToolbarItem) {
        guard let tab = SettingsTab(rawValue: item.itemIdentifier.rawValue) else { return }
        item.label = tab.localizedTitle
        item.paletteLabel = tab.localizedTitle
        item.image = NSImage(systemSymbolName: tab.symbolName, accessibilityDescription: tab.localizedTitle)
    }

    @objc private func selectTab(_ sender: NSToolbarItem) {
        guard let tab = SettingsTab(rawValue: sender.itemIdentifier.rawValue) else { return }
        store.selectedTab = tab
        syncSelectedTab()
    }

    private func syncSelectedTab() {
        window?.title = store.selectedTab.localizedTitle
        window?.toolbar?.selectedItemIdentifier = NSToolbarItem.Identifier(store.selectedTab.rawValue)
    }

    func windowWillClose(_ notification: Notification) {
        store.mobile.watch(false)
        store.credentials.login.cancel()
        store.credentials.adding = nil
        store.credentials.editing = nil
        store.editingProfileEntry = nil
    }
}

enum InsightsPeriod: String, CaseIterable, Identifiable {
    case days7
    case days30
    case all

    var id: String { rawValue }

    var localizedTitle: String {
        switch self {
        case .days7: Localized.string("settings.insights.period.7d")
        case .days30: Localized.string("settings.insights.period.30d")
        case .all: Localized.string("settings.insights.period.all")
        }
    }

    func toDTO(now: Date = Date()) -> PeriodDTO {
        let nowMs = Int(now.timeIntervalSince1970 * 1000)
        switch self {
        case .days7:
            return PeriodDTO(from: nowMs - 7 * 24 * 60 * 60 * 1000, to: nil)
        case .days30:
            return PeriodDTO(from: nowMs - 30 * 24 * 60 * 60 * 1000, to: nil)
        case .all:
            return PeriodDTO(from: nil, to: nil)
        }
    }
}

/// Field-level mutations applied serially against the latest server-acknowledged `ServiceSettings`
/// so rapid overlapping edits never overwrite each other with stale form snapshots.
enum SettingsMutation: Sendable {
    case setBudgetMode(String)
    case setLowBudgetImportScan(Bool)
    case setLowBudgetRulesAhead(Bool)
    case setProactive(Bool)
    case setMarkers(Bool)
    case setPrepared(Bool)
    case setTokenBudget(String)
    case setGateLink(Bool)
    case setGateImage(Bool)
    case addOwnWriting([String])
    case removeOwnWriting(String)

    enum Section {
        case budget
        case gate
        case ownWriting
    }

    var section: Section {
        switch self {
        case .setBudgetMode, .setLowBudgetImportScan, .setLowBudgetRulesAhead,
             .setProactive, .setMarkers, .setPrepared, .setTokenBudget: .budget
        case .setGateLink, .setGateImage: .gate
        case .addOwnWriting, .removeOwnWriting: .ownWriting
        }
    }

    func apply(to settings: inout ServiceSettings) {
        switch self {
        case .setBudgetMode(let mode):
            settings.budget.mode = mode
        case .setLowBudgetImportScan(let enabled):
            settings.budget.lowBudget.importScan = enabled
        case .setLowBudgetRulesAhead(let enabled):
            settings.budget.lowBudget.rulesAhead = enabled
        case .setProactive(let enabled):
            settings.budget.proactive = enabled
        case .setMarkers(let enabled):
            settings.budget.lowBudget.markers = enabled
        case .setPrepared(let enabled):
            settings.budget.lowBudget.prepared = enabled
        case .setTokenBudget(let tier):
            settings.budget.tokenBudget = tier
        case .setGateLink(let enabled):
            settings.gate.link = enabled
        case .setGateImage(let enabled):
            settings.gate.image = enabled
        case .addOwnWriting(let additions):
            for path in additions where !settings.ownWriting.contains(path) {
                settings.ownWriting.append(path)
            }
        case .removeOwnWriting(let target):
            settings.ownWriting.removeAll { $0 == target }
        }
    }
}

enum SettingsSyncWarning: Equatable, Sendable {
    /// An edit could not be confirmed (listener unavailable or service restarting); optimistic
    /// settings have been cleared until confirmed settings load from the service.
    case pendingVerification
    /// Fresh server-confirmed settings have loaded after an interrupted edit; prompt the reader
    /// to review the confirmed controls shown below.
    case reviewConfirmed
}

@Observable
final class SettingsStore {
    var selectedTab: SettingsTab = .general
    var languageRevision: Int = 0

    // Device preferences
    var language: String = DevicePreferences.language ?? "system"
    var theme: PaperTheme = .current
    var accent: AccentColorChoice = .current
    var agentColor: AgentColorChoice = .current
    var fontFamily: ReaderFontChoice = .current
    var textSize: Int = DevicePreferences.textSize
    var lineHeight: String = DevicePreferences.lineHeight
    var paragraphSpacing: String = DevicePreferences.paragraphSpacing
    var letterSpacing: String = DevicePreferences.letterSpacing
    var contentWidth: String = DevicePreferences.contentWidth
    var textAlign: String = DevicePreferences.textAlign
    var libraryLayout: String = DevicePreferences.libraryLayout
    var librarySize: String = DevicePreferences.librarySize
    var librarySort: String = DevicePreferences.librarySort
    var voiceModel: VoiceModelChoice? = DevicePreferences.voiceModel
    var voiceSpeaker: Bool = DevicePreferences.voiceSpeaker
    var updateCheck: Bool = DevicePreferences.updateCheck

    var isDefaultTypography: Bool {
        fontFamily == .serif
            && textSize == DevicePreferences.defaultTextSize
            && lineHeight == "standard"
            && paragraphSpacing == "standard"
            && letterSpacing == "normal"
            && contentWidth == "standard"
            && textAlign == "start"
    }

    // Native credentials and endpoints
    let credentials = CredentialsModel()

    // Phone access, administered over loopback
    let mobile = MobileAccessModel()

    // Local service state
    var serviceReady = false
    var settings: ServiceSettings?
    var agent: AgentStatusDTO?
    var profile: [ProfileEntryDTO] = []
    var history: HistoryResponseDTO?
    var period: InsightsPeriod = .days30
    var report: MeasurementReportDTO?
    var usage: UsageSummaryDTO?

    var isLoading = false
    var error: String?
    var settingsWarning: SettingsSyncWarning?
    var statusNotice: String?
    var editingProfileEntry: ProfileEntryDTO?

    var onPreferencesChange: ((DevicePreferences.Change) -> Void)?
    var hostWindow: (() -> NSWindow?)?

    private var client: ServiceClient?
    private var serviceGeneration: UInt64 = 0
    private var eventTask: Task<Void, Never>?

    // Serial FIFO settings mutation state.
    private var settingsMutationQueue: [SettingsMutation] = []
    private var settingsMutationTask: Task<Void, Never>?
    private var settingsRecoveryTask: Task<Void, Never>?
    private var acknowledgedSettings: ServiceSettings?

    // Monotonic response guards so an older fetch cannot clobber a newer response.
    private var settingsSequence: UInt64 = 0
    private var agentSequence: UInt64 = 0
    private var memorySequence: UInt64 = 0
    private var insightsSequence: UInt64 = 0

    private var credentialObserver: NotificationObserverToken?

    init() {
        let token = NotificationCenter.default.addObserver(
            forName: DesktopCredentials.didChange,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                // Immediately update local settings. The active model picker refreshes when
                // the service broadcasts `agentChanged` over `/events` after accepting the stdin handover.
                self?.credentials.refresh()
            }
        }
        credentialObserver = NotificationObserverToken(token)
    }

    func setService(endpoint: ServiceEndpoint, secret: LaunchSecret) {
        clearService()
        serviceGeneration &+= 1
        let generation = serviceGeneration
        let nextClient = ServiceClient(endpoint: endpoint, secret: secret)
        client = nextClient
        credentials.providers = endpoint.providers
        mobile.setClient(nextClient)
        serviceReady = true
        startEventStream(client: nextClient, generation: generation)
    }

    /// Invalidates the current loopback client, cancels in-flight requests and queued mutations,
    /// and clears stale service state so nothing can reach a freed port during service restart.
    /// When active or queued Safety/Settings edits are interrupted, records a pending-verification
    /// warning that transitions to review-confirmed once the replacement service supplies fresh
    /// settings.
    func clearService() {
        let hadActiveEdits = settingsMutationTask != nil || !settingsMutationQueue.isEmpty
        serviceGeneration &+= 1
        eventTask?.cancel()
        eventTask = nil
        settingsMutationTask?.cancel()
        settingsMutationTask = nil
        settingsRecoveryTask?.cancel()
        settingsRecoveryTask = nil
        settingsMutationQueue.removeAll()
        acknowledgedSettings = nil
        client?.invalidate()
        client = nil
        mobile.clearClient()
        serviceReady = false
        isLoading = false
        settings = nil
        agent = nil
        profile = []
        history = nil
        report = nil
        usage = nil
        editingProfileEntry = nil
        if hadActiveEdits {
            settingsWarning = .pendingVerification
        }
    }

    private func startEventStream(client: ServiceClient, generation: UInt64) {
        eventTask = Task { [weak self] in
            while !Task.isCancelled {
                for await event in client.eventStream() {
                    guard let self, self.serviceGeneration == generation, !Task.isCancelled else { return }
                    switch event {
                    case .connected:
                        await self.loadAgent()
                        if self.settings == nil
                            && (self.selectedTab == .safety
                                || self.selectedTab == .general
                                || self.settingsWarning == .pendingVerification)
                        {
                            await self.loadSettings()
                        }
                    case .agentChanged:
                        self.credentials.refresh()
                        await self.loadAgent()
                    case .settingsChanged:
                        if self.settingsMutationTask == nil && self.settingsMutationQueue.isEmpty {
                            await self.loadSettings()
                        }
                    case .readerMemoryChanged:
                        if self.selectedTab == .memory {
                            await self.loadMemory()
                        }
                    }
                }
                guard let self, self.serviceGeneration == generation, !Task.isCancelled else { return }
                // Reconnect briefly if the same live service instance dropped the socket.
                try? await Task.sleep(for: .milliseconds(500))
            }
        }
    }

    func syncDevicePreferences() {
        language = DevicePreferences.language ?? "system"
        theme = .current
        accent = .current
        agentColor = .current
        fontFamily = .current
        textSize = DevicePreferences.textSize
        lineHeight = DevicePreferences.lineHeight
        paragraphSpacing = DevicePreferences.paragraphSpacing
        letterSpacing = DevicePreferences.letterSpacing
        contentWidth = DevicePreferences.contentWidth
        textAlign = DevicePreferences.textAlign
        libraryLayout = DevicePreferences.libraryLayout
        librarySize = DevicePreferences.librarySize
        librarySort = DevicePreferences.librarySort
        voiceModel = DevicePreferences.voiceModel
        voiceSpeaker = DevicePreferences.voiceSpeaker
        updateCheck = DevicePreferences.updateCheck
    }

    func updateDevicePreferences(_ changes: [String: Any]) {
        let diff = DevicePreferences.update(changes)
        syncDevicePreferences()
        onPreferencesChange?(diff)
    }

    func reloadCurrentTab(clearBanner: Bool = true) async {
        if clearBanner {
            error = nil
            statusNotice = nil
        }
        switch selectedTab {
        case .general:
            await loadSettings()
        case .models:
            credentials.refresh()
            await loadAgent()
        case .memory:
            await loadMemory()
        case .safety:
            await loadSettings()
        case .insights:
            await loadInsights()
        case .mobile:
            mobile.watch(true)
        }
    }

    // MARK: - Service Loading & Serialized Mutations

    func loadSettings() async {
        guard let client else { return }
        let generation = serviceGeneration
        settingsSequence &+= 1
        let sequence = settingsSequence
        isLoading = true
        defer { if serviceGeneration == generation { isLoading = false } }
        do {
            let loaded = try await client.getSettings()
            guard serviceGeneration == generation, settingsSequence == sequence else { return }
            // Do not clobber optimistic or acknowledged state while local edits are queued or in flight.
            if settingsMutationTask == nil && settingsMutationQueue.isEmpty {
                acknowledgedSettings = loaded
                settings = loaded
                settingsRecoveryTask?.cancel()
                settingsRecoveryTask = nil
                if settingsWarning == .pendingVerification {
                    settingsWarning = .reviewConfirmed
                }
            }
            error = nil
        } catch {
            guard serviceGeneration == generation, settingsSequence == sequence else { return }
            self.error = error.localizedDescription
        }
    }

    func enqueueSettingsMutation(_ mutation: SettingsMutation) {
        guard client != nil else { return }
        // Optimistically apply to visible state so rapid clicks reflect immediately.
        if var optimistic = settings {
            mutation.apply(to: &optimistic)
            settings = optimistic
        }
        settingsMutationQueue.append(mutation)
        if settingsMutationTask == nil {
            let generation = serviceGeneration
            settingsMutationTask = Task { [weak self] in
                await self?.drainSettingsMutations(generation: generation)
            }
        }
    }

    private func drainSettingsMutations(generation: UInt64) async {
        defer {
            if serviceGeneration == generation {
                settingsMutationTask = nil
            }
        }
        while !settingsMutationQueue.isEmpty {
            guard serviceGeneration == generation, let client else {
                settingsMutationQueue.removeAll()
                return
            }
            let next = settingsMutationQueue.removeFirst()
            do {
                var base: ServiceSettings
                if let acknowledged = acknowledgedSettings {
                    base = acknowledged
                } else {
                    let fetched = try await client.getSettings()
                    guard serviceGeneration == generation else { return }
                    acknowledgedSettings = fetched
                    base = fetched
                }

                next.apply(to: &base)
                let confirmed: ServiceSettings = switch next.section {
                case .budget:
                    try await client.setBudget(base.budget)
                case .gate:
                    try await client.setGate(base.gate)
                case .ownWriting:
                    try await client.setOwnWriting(base.ownWriting)
                }
                guard serviceGeneration == generation else { return }
                acknowledgedSettings = confirmed
                // Rebuild visible state from the confirmed server snapshot plus any still-queued edits.
                var projected = confirmed
                for pending in settingsMutationQueue {
                    pending.apply(to: &projected)
                }
                settings = projected
                settingsSequence &+= 1
                error = nil
            } catch {
                guard serviceGeneration == generation else { return }
                // Re-sync visible state with the authoritative server snapshot after a failure.
                if let refreshed = try? await client.getSettings(), serviceGeneration == generation {
                    acknowledgedSettings = refreshed
                    var projected = refreshed
                    for pending in settingsMutationQueue {
                        pending.apply(to: &projected)
                    }
                    settings = projected
                    settingsSequence &+= 1
                    self.error = error.localizedDescription
                } else if serviceGeneration == generation {
                    // Both the write and recovery read failed (for example, the listener closed
                    // while exiting). Clear optimistic controls immediately so no unconfirmed
                    // switch stays visible, drop remaining queued edits, and wait for confirmed
                    // settings on reconnect.
                    settingsMutationQueue.removeAll()
                    acknowledgedSettings = nil
                    settings = nil
                    settingsSequence &+= 1
                    self.error = nil
                    settingsWarning = .pendingVerification
                    scheduleSettingsRecovery(generation: generation)
                    return
                }
            }
        }
    }

    /// Retries loading authoritative settings with bounded backoff independently of whether the
    /// reader dismissed the interruption banner, so controls restore automatically if the live
    /// service recovers from a transient failure.
    private func scheduleSettingsRecovery(generation: UInt64) {
        settingsRecoveryTask?.cancel()
        settingsRecoveryTask = Task { [weak self] in
            let delays: [Duration] = [.seconds(1), .seconds(2), .seconds(4), .seconds(8), .seconds(12)]
            for delay in delays {
                try? await Task.sleep(for: delay)
                guard let self, self.serviceGeneration == generation, !Task.isCancelled else { return }
                guard self.settings == nil else { return }
                await self.loadSettings()
                guard self.serviceGeneration == generation, !Task.isCancelled else { return }
                if self.settings != nil { return }
            }
            if let self, self.serviceGeneration == generation {
                self.settingsRecoveryTask = nil
            }
        }
    }

    func addOwnWriting(directories: Bool) async {
        guard serviceReady else { return }
        let generation = serviceGeneration
        let panel = NSOpenPanel()
        panel.canChooseFiles = !directories
        panel.canChooseDirectories = directories
        panel.allowsMultipleSelection = true
        panel.prompt = Localized.string("settings.safety.ownWriting.choose")
        let response: NSApplication.ModalResponse
        if let window = hostWindow?() {
            response = await panel.beginSheetModal(for: window)
        } else {
            response = panel.runModal()
        }
        guard response == .OK, serviceGeneration == generation else { return }
        let pickedPaths = panel.urls.map { $0.path(percentEncoded: false) }
        guard !pickedPaths.isEmpty else { return }
        enqueueSettingsMutation(.addOwnWriting(pickedPaths))
    }

    func loadAgent() async {
        guard let client else { return }
        let generation = serviceGeneration
        agentSequence &+= 1
        let sequence = agentSequence
        do {
            let loaded = try await client.getAgent()
            guard serviceGeneration == generation, agentSequence == sequence else { return }
            agent = loaded
            error = nil
        } catch {
            guard serviceGeneration == generation, agentSequence == sequence else { return }
            self.error = error.localizedDescription
        }
    }

    func setModel(_ choice: ModelChoiceDTO?) async {
        guard let client else { return }
        let generation = serviceGeneration
        agentSequence &+= 1
        let sequence = agentSequence
        do {
            let updated = try await client.setModel(choice)
            guard serviceGeneration == generation, agentSequence == sequence else { return }
            agent = updated
            error = nil
        } catch {
            guard serviceGeneration == generation, agentSequence == sequence else { return }
            self.error = error.localizedDescription
        }
    }

    func loadMemory() async {
        guard let client else { return }
        let generation = serviceGeneration
        memorySequence &+= 1
        let sequence = memorySequence
        isLoading = true
        defer { if serviceGeneration == generation { isLoading = false } }
        do {
            async let profileResp = client.getProfile()
            async let historyResp = client.getHistory()
            let (p, h) = try await (profileResp, historyResp)
            guard serviceGeneration == generation, memorySequence == sequence else { return }
            profile = p.entries
            history = h
            error = nil
        } catch {
            guard serviceGeneration == generation, memorySequence == sequence else { return }
            self.error = error.localizedDescription
        }
    }

    func addProfileEntry(category: String, text: String) async -> Bool {
        guard let client else { return false }
        let generation = serviceGeneration
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        do {
            _ = try await client.addProfileEntry(category: category, text: trimmed)
            guard serviceGeneration == generation else { return false }
            await loadMemory()
            return true
        } catch {
            guard serviceGeneration == generation else { return false }
            self.error = error.localizedDescription
            return false
        }
    }

    func updateProfileEntry(id: String, category: String, text: String) async -> Bool {
        guard let client else { return false }
        let generation = serviceGeneration
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        do {
            _ = try await client.updateProfileEntry(id: id, category: category, text: trimmed)
            guard serviceGeneration == generation else { return false }
            editingProfileEntry = nil
            await loadMemory()
            return true
        } catch {
            guard serviceGeneration == generation else { return false }
            self.error = error.localizedDescription
            return false
        }
    }

    func deleteProfileEntry(id: String) async {
        guard let client else { return }
        let generation = serviceGeneration
        do {
            try await client.deleteProfileEntry(id: id)
            guard serviceGeneration == generation else { return }
            profile.removeAll { $0.id == id }
            error = nil
        } catch {
            guard serviceGeneration == generation else { return }
            self.error = error.localizedDescription
        }
    }

    func deleteHistoryRecord(id: String) async {
        guard let client else { return }
        let generation = serviceGeneration
        do {
            try await client.deleteHistoryRecord(id: id)
            guard serviceGeneration == generation else { return }
            await loadMemory()
        } catch {
            guard serviceGeneration == generation else { return }
            self.error = error.localizedDescription
        }
    }

    func confirmAndClearHistory() async {
        guard serviceReady else { return }
        let generation = serviceGeneration
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = Localized.string("settings.memory.clearHistory.title")
        alert.informativeText = Localized.string("settings.memory.clearHistory.body")
        let confirm = alert.addButton(withTitle: Localized.string("settings.memory.clearHistory.confirm"))
        confirm.hasDestructiveAction = true
        let cancel = alert.addButton(withTitle: Localized.string("notice.cancel"))
        cancel.keyEquivalent = "\u{1b}"
        let response: NSApplication.ModalResponse
        if let window = hostWindow?() {
            response = await alert.beginSheetModal(for: window)
        } else {
            response = alert.runModal()
        }
        guard response == .alertFirstButtonReturn, serviceGeneration == generation, let client else { return }
        do {
            try await client.clearHistory()
            guard serviceGeneration == generation else { return }
            await loadMemory()
        } catch {
            guard serviceGeneration == generation else { return }
            self.error = error.localizedDescription
        }
    }

    func loadInsights() async {
        guard let client else { return }
        let generation = serviceGeneration
        insightsSequence &+= 1
        let sequence = insightsSequence
        isLoading = true
        defer { if serviceGeneration == generation { isLoading = false } }
        let periodDTO = period.toDTO()
        do {
            async let reportResp = client.measurementReport(period: periodDTO)
            async let usageResp = client.usageSummary(period: periodDTO)
            let (r, u) = try await (reportResp, usageResp)
            guard serviceGeneration == generation, insightsSequence == sequence else { return }
            report = r
            usage = u
            error = nil
        } catch {
            guard serviceGeneration == generation, insightsSequence == sequence else { return }
            self.error = error.localizedDescription
        }
    }

    func exportMeasurements() async {
        guard let client else { return }
        let generation = serviceGeneration
        do {
            let data = try await client.measurementExportData(period: period.toDTO())
            guard serviceGeneration == generation else { return }
            let panel = NSSavePanel()
            panel.nameFieldStringValue = "margent-measurements.json"
            panel.allowedContentTypes = [.json]
            panel.canCreateDirectories = true
            let response: NSApplication.ModalResponse
            if let window = hostWindow?() {
                response = await panel.beginSheetModal(for: window)
            } else {
                response = panel.runModal()
            }
            guard response == .OK, let url = panel.url else { return }
            try data.write(to: url, options: .atomic)
            if serviceGeneration == generation {
                statusNotice = Localized.string("settings.insights.exported")
                error = nil
            }
        } catch {
            guard serviceGeneration == generation else { return }
            self.error = error.localizedDescription
        }
    }
}

private struct SettingsRootView: View {
    @Bindable var store: SettingsStore
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let _ = store.languageRevision
        Group {
            if #available(macOS 26.0, *) {
                tabContent
                    .safeAreaBar(edge: .top, spacing: 0) { bannersView }
            } else {
                tabContent
                    .safeAreaInset(edge: .top, spacing: 0) { bannersView }
            }
        }
        .animation(reduceMotion ? nil : .snappy(duration: 0.2), value: store.settingsWarning)
        .animation(reduceMotion ? nil : .snappy(duration: 0.2), value: store.error != nil)
        .animation(reduceMotion ? nil : .snappy(duration: 0.2), value: store.statusNotice != nil)
        .onChange(of: store.selectedTab) { _, _ in
            Task { await store.reloadCurrentTab() }
        }
        .sheet(item: Bindable(store.credentials.login).provider, onDismiss: { store.credentials.login.cancel() }) { provider in
            SubscriptionLoginSheet(login: store.credentials.login, provider: provider)
                .interactiveDismissDisabled(store.credentials.login.step == .saving)
        }
        .sheet(item: Bindable(store.credentials).adding) { provider in
            AddCredentialView(
                provider: provider,
                needsAgreement: !store.credentials.agreed.contains(provider.id),
                error: store.credentials.error,
                onAdd: { key in store.credentials.add(key, for: provider) },
                onCancel: { store.credentials.adding = nil }
            )
            .disabled(store.credentials.access.busy)
            .interactiveDismissDisabled(store.credentials.access.busy)
        }
        .sheet(item: Bindable(store.credentials).editing) { draft in
            EndpointForm(
                draft: draft,
                hasStoredKey: draft.endpoint.map {
                    store.credentials.withCredential.contains(ModelEndpoints.keyAccount(for: $0.id))
                } ?? false,
                error: store.credentials.error,
                onSave: { endpoint, key, agreeing in
                    store.credentials.save(endpoint, key: key, agreeing: agreeing)
                },
                onCancel: { store.credentials.editing = nil }
            )
            .disabled(store.credentials.access.busy)
            .interactiveDismissDisabled(store.credentials.access.busy)
        }
        .sheet(item: $store.editingProfileEntry) { entry in
            EditProfileEntrySheet(
                entry: entry,
                onSave: { category, text in
                    Task { _ = await store.updateProfileEntry(id: entry.id, category: category, text: text) }
                },
                onCancel: { store.editingProfileEntry = nil }
            )
        }
        .tint(store.accent.swiftUIColor(for: store.theme))
    }

    private var hasBanners: Bool {
        store.settingsWarning != nil || store.error != nil || store.statusNotice != nil
    }

    @ViewBuilder
    private var bannersView: some View {
        if hasBanners {
            AdaptiveGlassContainer(spacing: 8) {
                VStack(spacing: 6) {
                    if let warning = store.settingsWarning {
                        let messageKey = switch warning {
                        case .pendingVerification: "settings.error.unconfirmed"
                        case .reviewConfirmed: "settings.error.interrupted"
                        }
                        HStack(spacing: 8) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .foregroundStyle(.orange)
                            Text(verbatim: Localized.string(messageKey))
                                .font(.callout)
                                .foregroundStyle(.primary)
                            Spacer()
                            Button(Localized.string("action.dismiss")) {
                                store.settingsWarning = nil
                            }
                            .liquidGlassButton()
                            .controlSize(.small)
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)
                        .liquidGlassCard(tint: .orange.opacity(0.16))
                    }

                    if let error = store.error {
                        HStack(spacing: 8) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .foregroundStyle(.red)
                            Text(verbatim: error)
                                .font(.callout)
                                .foregroundStyle(.primary)
                            Spacer()
                            Button(Localized.string("action.dismiss")) {
                                store.error = nil
                            }
                            .liquidGlassButton()
                            .controlSize(.small)
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)
                        .liquidGlassCard(tint: .red.opacity(0.14))
                    } else if let notice = store.statusNotice {
                        HStack(spacing: 8) {
                            Image(systemName: "checkmark.circle.fill")
                                .foregroundStyle(.green)
                            Text(verbatim: notice)
                                .font(.callout)
                            Spacer()
                            Button(Localized.string("action.dismiss")) {
                                store.statusNotice = nil
                            }
                            .liquidGlassButton()
                            .controlSize(.small)
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)
                        .liquidGlassCard(tint: .green.opacity(0.14))
                    }
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 8)
        }
    }

    private var tabContent: some View {
        Group {
            switch store.selectedTab {
            case .general:
                GeneralSettingsTab(store: store)
            case .models:
                ModelsSettingsTab(store: store)
            case .memory:
                MemorySettingsTab(store: store)
            case .safety:
                SafetySettingsTab(store: store)
            case .insights:
                InsightsSettingsTab(store: store)
            case .mobile:
                MobileSettingsTab(model: store.mobile, accent: store.accent.swiftUIColor(for: store.theme) ?? .accentColor)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// Releases a `NotificationCenter` block observer token on deallocation without touching
/// actor-isolated state inside `deinit`.
private nonisolated final class NotificationObserverToken: @unchecked Sendable {
    private let token: any NSObjectProtocol

    init(_ token: any NSObjectProtocol) {
        self.token = token
    }

    deinit {
        NotificationCenter.default.removeObserver(token)
    }
}
