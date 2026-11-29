import AppKit
import SwiftUI
import UniformTypeIdentifiers

/// Native macOS Settings window (`Cmd+,`) with zero sidebar and five top-segmented tabs:
/// General, Models & Credentials, Memory, Budget & Safety, and Insights & Usage.
///
/// Absorbs `CredentialsWindow` directly into the Models & Credentials tab so Keychain API keys
/// remain isolated in the native shell while local-service settings communicate directly over
/// loopback via `ServiceClient`.
final class SettingsWindow: NSObject, NSWindowDelegate {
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
            Task { await store.reloadCurrentTab() }
        }
    }

    /// Syncs the Settings window appearance to the active paper theme.
    func applyTheme(_ theme: PaperTheme) {
        store.syncDevicePreferences()
        window?.appearance = NSAppearance(named: theme.appearanceName)
    }

    /// Refreshes SwiftUI labels and window title after an interface language switch.
    func refreshLocalization() {
        store.languageRevision += 1
        window?.title = Localized.string("settings.title")
    }

    /// Shows the unified Settings window on `tab`, optionally opening the credential/endpoint sheet
    /// for `provider`.
    func show(tab: SettingsTab = .general, addingProvider provider: String? = nil) {
        store.selectedTab = tab
        store.syncDevicePreferences()
        store.credentials.refresh()
        let window = window ?? makeWindow()
        self.window = window
        window.title = Localized.string("settings.title")
        window.appearance = NSAppearance(named: PaperTheme.current.appearanceName)
        window.makeKeyAndOrderFront(nil)
        Task { await store.reloadCurrentTab() }
        if let provider {
            store.selectedTab = .models
            store.credentials.openForm(for: provider)
        }
    }

    private func makeWindow() -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 760, height: 640),
            styleMask: [.titled, .closable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.titlebarAppearsTransparent = true
        window.toolbarStyle = .unified
        window.minSize = NSSize(width: 640, height: 500)
        window.contentViewController = NSHostingController(rootView: SettingsRootView(store: store))
        window.setFrameAutosaveName("InterleafSettings")
        window.center()
        window.delegate = self
        return window
    }

    func windowWillClose(_ notification: Notification) {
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

@Observable
final class SettingsStore {
    var selectedTab: SettingsTab = .general
    var languageRevision: Int = 0

    // Device preferences
    var language: String = DevicePreferences.language ?? "system"
    var theme: PaperTheme = .current
    var updateCheck: Bool = DevicePreferences.updateCheck

    // Native Keychain credentials & endpoints
    let credentials = CredentialsModel()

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
    var statusNotice: String?
    var editingProfileEntry: ProfileEntryDTO?

    var onPreferencesChange: ((DevicePreferences.Change) -> Void)?
    var hostWindow: (() -> NSWindow?)?

    private var client: ServiceClient?
    private var credentialObserver: NotificationObserverToken?

    init() {
        let token = NotificationCenter.default.addObserver(
            forName: ModelCredentials.didChange,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.credentials.refresh()
                Task {
                    // Allow the service supervisor a moment to hand over updated keys over stdin.
                    try? await Task.sleep(for: .milliseconds(350))
                    await self.loadAgent()
                }
            }
        }
        credentialObserver = NotificationObserverToken(token)
    }

    func setService(endpoint: ServiceEndpoint, secret: LaunchSecret) {
        client = ServiceClient(endpoint: endpoint, secret: secret)
        credentials.providers = endpoint.providers
        serviceReady = true
    }

    func syncDevicePreferences() {
        language = DevicePreferences.language ?? "system"
        theme = .current
        updateCheck = DevicePreferences.updateCheck
    }

    func updateDevicePreferences(_ changes: [String: Any]) {
        let diff = DevicePreferences.update(changes)
        syncDevicePreferences()
        onPreferencesChange?(diff)
    }

    func reloadCurrentTab() async {
        error = nil
        statusNotice = nil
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
        }
    }

    // MARK: - Service Loading & Mutations

    func loadSettings() async {
        guard let client else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            settings = try await client.getSettings()
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    func loadAgent() async {
        guard let client else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            agent = try await client.getAgent()
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    func setModel(_ choice: ModelChoiceDTO?) async {
        guard let client else { return }
        do {
            agent = try await client.setModel(choice)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    func saveBudget(_ budget: BudgetSettingsDTO) async {
        guard let client else { return }
        do {
            settings = try await client.setBudget(budget)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    func saveGate(_ gate: GateSettingsDTO) async {
        guard let client else { return }
        do {
            settings = try await client.setGate(gate)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    func saveOwnWriting(_ paths: [String]) async {
        guard let client else { return }
        do {
            settings = try await client.setOwnWriting(paths)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    func addOwnWriting(directories: Bool) async {
        guard let current = settings else { return }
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
        guard response == .OK else { return }
        var paths = current.ownWriting
        for url in panel.urls {
            let path = url.path(percentEncoded: false)
            if !paths.contains(path) {
                paths.append(path)
            }
        }
        await saveOwnWriting(paths)
    }

    func loadMemory() async {
        guard let client else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            async let profileResp = client.getProfile()
            async let historyResp = client.getHistory()
            let (p, h) = try await (profileResp, historyResp)
            profile = p.entries
            history = h
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    func addProfileEntry(category: String, text: String) async -> Bool {
        guard let client else { return false }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        do {
            _ = try await client.addProfileEntry(category: category, text: trimmed)
            await loadMemory()
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }

    func updateProfileEntry(id: String, category: String, text: String) async -> Bool {
        guard let client else { return false }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        do {
            _ = try await client.updateProfileEntry(id: id, category: category, text: trimmed)
            editingProfileEntry = nil
            await loadMemory()
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }

    func deleteProfileEntry(id: String) async {
        guard let client else { return }
        do {
            try await client.deleteProfileEntry(id: id)
            profile.removeAll { $0.id == id }
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    func deleteHistoryRecord(id: String) async {
        guard let client else { return }
        do {
            try await client.deleteHistoryRecord(id: id)
            await loadMemory()
        } catch {
            self.error = error.localizedDescription
        }
    }

    func confirmAndClearHistory() async {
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
        guard response == .alertFirstButtonReturn, let client else { return }
        do {
            try await client.clearHistory()
            await loadMemory()
        } catch {
            self.error = error.localizedDescription
        }
    }

    func loadInsights() async {
        guard let client else { return }
        isLoading = true
        defer { isLoading = false }
        let periodDTO = period.toDTO()
        do {
            async let reportResp = client.measurementReport(period: periodDTO)
            async let usageResp = client.usageSummary(period: periodDTO)
            let (r, u) = try await (reportResp, usageResp)
            report = r
            usage = u
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    func exportMeasurements() async {
        guard let client else { return }
        do {
            let data = try await client.measurementExportData(period: period.toDTO())
            let panel = NSSavePanel()
            panel.nameFieldStringValue = "interleaf-measurements.json"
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
            statusNotice = Localized.string("settings.insights.exported")
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }
}

private struct SettingsRootView: View {
    @Bindable var store: SettingsStore

    var body: some View {
        let _ = store.languageRevision
        VStack(spacing: 0) {
            // Top segmented navigation strip (zero sidebar).
            HStack {
                Picker("", selection: $store.selectedTab) {
                    ForEach(SettingsTab.allCases) { tab in
                        Text(verbatim: tab.localizedTitle).tag(tab)
                    }
                }
                .labelsHidden()
                .pickerStyle(.segmented)
                .frame(maxWidth: 660)
            }
            .padding(.horizontal, 20)
            .padding(.top, 12)
            .padding(.bottom, 10)

            Divider()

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
                    .buttonStyle(.borderless)
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 8)
                .background(Color.red.opacity(0.08))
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
                    .buttonStyle(.borderless)
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 8)
                .background(Color.green.opacity(0.08))
            }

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
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .onChange(of: store.selectedTab) { _, _ in
            Task { await store.reloadCurrentTab() }
        }
        .sheet(item: Bindable(store.credentials).adding) { provider in
            AddCredentialView(
                provider: provider,
                needsAgreement: !store.credentials.agreed.contains(provider.id),
                onAdd: { key in store.credentials.add(key, for: provider) },
                onCancel: { store.credentials.adding = nil }
            )
        }
        .sheet(item: Bindable(store.credentials).editing) { draft in
            EndpointForm(
                draft: draft,
                hasStoredKey: draft.endpoint.map {
                    store.credentials.withCredential.contains(ModelEndpoints.keyAccount(for: $0.id))
                } ?? false,
                onSave: { endpoint, key, agreeing in
                    store.credentials.save(endpoint, key: key, agreeing: agreeing)
                },
                onCancel: { store.credentials.editing = nil }
            )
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
