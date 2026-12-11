import AppKit
import SwiftUI

// MARK: - 1. General Tab

struct GeneralSettingsTab: View {
    @Bindable var store: SettingsStore

    var body: some View {
        Form {
            Section(Localized.string("settings.general.interface")) {
                Picker(Localized.string("settings.general.language"), selection: Binding(
                    get: { store.language },
                    set: { value in
                        store.updateDevicePreferences(["language": value])
                    }
                )) {
                    Text(verbatim: Localized.string("settings.general.language.system")).tag("system")
                    Text(verbatim: "English").tag("en")
                    Text(verbatim: "简体中文").tag("zh-Hans")
                }

                VStack(alignment: .leading, spacing: 8) {
                    Text(verbatim: Localized.string("appearance.paper"))
                        .font(.body)
                    HStack(spacing: 10) {
                        let activeAccent = store.accent.swatchColor(for: store.theme)
                        ForEach(PaperTheme.allCases) { option in
                            let selected = store.theme == option
                            Button {
                                store.updateDevicePreferences(["theme": option.rawValue])
                            } label: {
                                VStack(spacing: 5) {
                                    ZStack {
                                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                                            .fill(option.paperColor)
                                            .frame(width: 78, height: 46)
                                            .overlay(
                                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                                    .strokeBorder(
                                                        selected ? activeAccent : Color.primary.opacity(0.18),
                                                        lineWidth: selected ? 2 : 1
                                                    )
                                            )
                                        Text(verbatim: "Aa")
                                            .font(.system(size: 15, weight: .semibold, design: .serif))
                                            .foregroundStyle(option.inkColor)
                                    }
                                    Text(verbatim: option.localizedTitle)
                                        .font(.caption.weight(selected ? .semibold : .regular))
                                        .foregroundStyle(selected ? .primary : .secondary)
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.vertical, 4)
                }

                AccentColorSwatchRow(
                    theme: store.theme,
                    selected: store.accent,
                    compact: false
                ) { next in
                    store.updateDevicePreferences(["accent": next.rawValue])
                }

                AgentColorSwatchRow(
                    theme: store.theme,
                    accent: store.accent,
                    selected: store.agentColor,
                    compact: false
                ) { next in
                    store.updateDevicePreferences(["agentColor": next.rawValue])
                }
            }

            Section {
                ReaderFontPickerRow(
                    theme: store.theme,
                    accent: store.accent,
                    selected: store.fontFamily,
                    compact: false
                ) { next in
                    store.updateDevicePreferences(["fontFamily": next.rawValue])
                }

                let minSize = DevicePreferences.textSizeSteps.first ?? 14
                let maxSize = DevicePreferences.textSizeSteps.last ?? 32
                HStack {
                    Text(verbatim: Localized.string("appearance.textSize"))
                    Spacer()
                    AdaptiveGlassContainer(spacing: 6) {
                        HStack(spacing: 6) {
                            Button {
                                let next = DevicePreferences.steppedTextSize(direction: -1)
                                store.updateDevicePreferences(["textSize": next])
                            } label: {
                                Text(verbatim: "A−")
                                    .font(.system(size: 12, weight: .medium))
                                    .frame(width: 30, height: 22)
                            }
                            .liquidGlassButton()
                            .buttonBorderShape(.capsule)
                            .disabled(store.textSize <= minSize)
                            .accessibilityLabel(Localized.string("menu.smallerText"))

                            Text(verbatim: "\(store.textSize) px")
                                .font(.system(size: 13, weight: .medium).monospacedDigit())
                                .frame(minWidth: 48)
                                .multilineTextAlignment(.center)
                                .contentTransition(.numericText())

                            Button {
                                let next = DevicePreferences.steppedTextSize(direction: 1)
                                store.updateDevicePreferences(["textSize": next])
                            } label: {
                                Text(verbatim: "A+")
                                    .font(.system(size: 12, weight: .medium))
                                    .frame(width: 30, height: 22)
                            }
                            .liquidGlassButton()
                            .buttonBorderShape(.capsule)
                            .disabled(store.textSize >= maxSize)
                            .accessibilityLabel(Localized.string("menu.largerText"))
                        }
                    }
                }

                Picker(Localized.string("appearance.lineHeight"), selection: Binding(
                    get: { store.lineHeight },
                    set: { value in
                        store.updateDevicePreferences(["lineHeight": value])
                    }
                )) {
                    Text(verbatim: Localized.string("appearance.lineHeight.compact")).tag("compact")
                    Text(verbatim: Localized.string("appearance.lineHeight.standard")).tag("standard")
                    Text(verbatim: Localized.string("appearance.lineHeight.relaxed")).tag("relaxed")
                    Text(verbatim: Localized.string("appearance.lineHeight.loose")).tag("loose")
                }
                .pickerStyle(.segmented)

                Picker(Localized.string("appearance.paragraphSpacing"), selection: Binding(
                    get: { store.paragraphSpacing },
                    set: { value in
                        store.updateDevicePreferences(["paragraphSpacing": value])
                    }
                )) {
                    Text(verbatim: Localized.string("appearance.paragraphSpacing.tight")).tag("tight")
                    Text(verbatim: Localized.string("appearance.paragraphSpacing.standard")).tag("standard")
                    Text(verbatim: Localized.string("appearance.paragraphSpacing.wide")).tag("wide")
                }
                .pickerStyle(.segmented)

                Picker(Localized.string("appearance.letterSpacing"), selection: Binding(
                    get: { store.letterSpacing },
                    set: { value in
                        store.updateDevicePreferences(["letterSpacing": value])
                    }
                )) {
                    Text(verbatim: Localized.string("appearance.letterSpacing.normal")).tag("normal")
                    Text(verbatim: Localized.string("appearance.letterSpacing.relaxed")).tag("relaxed")
                    Text(verbatim: Localized.string("appearance.letterSpacing.wide")).tag("wide")
                }
                .pickerStyle(.segmented)

                Picker(Localized.string("appearance.contentWidth"), selection: Binding(
                    get: { store.contentWidth },
                    set: { value in
                        store.updateDevicePreferences(["contentWidth": value])
                    }
                )) {
                    Text(verbatim: Localized.string("appearance.contentWidth.narrow")).tag("narrow")
                    Text(verbatim: Localized.string("appearance.contentWidth.standard")).tag("standard")
                    Text(verbatim: Localized.string("appearance.contentWidth.wide")).tag("wide")
                }
                .pickerStyle(.segmented)

                Picker(Localized.string("appearance.textAlign"), selection: Binding(
                    get: { store.textAlign },
                    set: { value in
                        store.updateDevicePreferences(["textAlign": value])
                    }
                )) {
                    Text(verbatim: Localized.string("appearance.textAlign.start")).tag("start")
                    Text(verbatim: Localized.string("appearance.textAlign.justify")).tag("justify")
                }
                .pickerStyle(.segmented)
            } header: {
                HStack {
                    Text(verbatim: Localized.string("appearance.typography"))
                    Spacer()
                    if !store.isDefaultTypography {
                        Button(Localized.string("appearance.resetTypography")) {
                            store.updateDevicePreferences(DevicePreferences.defaultTypographyPreferences())
                        }
                        .liquidGlassButton()
                        .buttonBorderShape(.capsule)
                        .controlSize(.small)
                    }
                }
            }

            Section(Localized.string("settings.general.updates")) {
                Toggle(Localized.string("settings.general.updateCheck"), isOn: Binding(
                    get: { store.updateCheck },
                    set: { value in
                        store.updateDevicePreferences(["updateCheck": value])
                    }
                ))
            }

            Section(Localized.string("settings.general.library")) {
                Picker(Localized.string("library.display.layout"), selection: Binding(
                    get: { store.libraryLayout },
                    set: { value in
                        store.updateDevicePreferences(["libraryLayout": value])
                    }
                )) {
                    Text(verbatim: Localized.string("library.display.layout.grid")).tag("grid")
                    Text(verbatim: Localized.string("library.display.layout.list")).tag("list")
                }
                .pickerStyle(.segmented)

                Picker(Localized.string("library.display.size"), selection: Binding(
                    get: { store.librarySize },
                    set: { value in
                        store.updateDevicePreferences(["librarySize": value])
                    }
                )) {
                    Text(verbatim: Localized.string("library.display.size.small")).tag("small")
                    Text(verbatim: Localized.string("library.display.size.medium")).tag("medium")
                    Text(verbatim: Localized.string("library.display.size.large")).tag("large")
                }
                .pickerStyle(.segmented)

                Picker(Localized.string("library.display.sort"), selection: Binding(
                    get: { store.librarySort },
                    set: { value in
                        store.updateDevicePreferences(["librarySort": value])
                    }
                )) {
                    Text(verbatim: Localized.string("library.display.sort.recent")).tag("recent")
                    Text(verbatim: Localized.string("library.display.sort.title")).tag("title")
                    Text(verbatim: Localized.string("library.display.sort.author")).tag("author")
                }

                if let libraryPath = store.settings?.library {
                    HStack(alignment: .center, spacing: 10) {
                        Text(verbatim: libraryPath)
                            .font(.system(.callout, design: .monospaced))
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                            .lineLimit(2)
                        Spacer()
                        Button(Localized.string("settings.general.revealInFinder")) {
                            guard libraryPath.hasPrefix("/") else { return }
                            NSWorkspace.shared.activateFileViewerSelecting([URL(filePath: libraryPath)])
                        }
                        .liquidGlassButton()
                    }
                } else {
                    Text(verbatim: Localized.string("credentials.serviceStarting"))
                        .foregroundStyle(.secondary)
                }
            }
        }
        .formStyle(.grouped)
        .liquidGlassScrollEdge(.top)
    }
}

// MARK: - 2. Models & Credentials Tab

struct ModelsSettingsTab: View {
    @Bindable var store: SettingsStore

    private static let defaultModelTag = "__default__"

    private var selectedModelTag: String {
        guard let chosen = store.agent?.chosen else { return Self.defaultModelTag }
        return "\(chosen.provider)/\(chosen.id)"
    }

    var body: some View {
        let credentials = store.credentials
        Form {
            Section(Localized.string("settings.models.activeModel")) {
                if let agent = store.agent {
                    if agent.models.isEmpty {
                        Text(verbatim: Localized.string("settings.models.noActiveModel"))
                            .foregroundStyle(.secondary)
                    } else {
                        Picker(Localized.string("settings.models.model"), selection: Binding(
                            get: { selectedModelTag },
                            set: { tag in
                                if tag == Self.defaultModelTag {
                                    Task { await store.setModel(nil) }
                                } else if let match = agent.models.first(where: { "\($0.provider)/\($0.id)" == tag }) {
                                    Task { await store.setModel(match.choice) }
                                }
                            }
                        )) {
                            Text(verbatim: Localized.string("settings.models.defaultOption"))
                                .tag(Self.defaultModelTag)
                            ForEach(agent.models, id: \.uniqueID) { model in
                                let providerName = agent.providers.first(where: { $0.id == model.provider })?.name
                                    ?? model.provider
                                Text(verbatim: "\(providerName) — \(model.name)")
                                    .tag(model.uniqueID)
                            }
                        }

                        if let chosen = agent.chosen,
                           !agent.models.contains(where: { $0.provider == chosen.provider && $0.id == chosen.id })
                        {
                            Label(
                                Localized.string("settings.models.chosenUnavailable", chosen.id),
                                systemImage: "exclamationmark.triangle"
                            )
                            .font(.caption)
                            .foregroundStyle(.orange)
                            .fixedSize(horizontal: false, vertical: true)
                        }
                    }

                    if !agent.refusedEndpoints.isEmpty {
                        Label(
                            Localized.string("settings.models.refusedEndpoints", agent.refusedEndpoints.count),
                            systemImage: "exclamationmark.triangle"
                        )
                        .font(.caption)
                        .foregroundStyle(.orange)
                        .fixedSize(horizontal: false, vertical: true)
                    }
                } else {
                    Text(verbatim: Localized.string("credentials.serviceStarting"))
                        .foregroundStyle(.secondary)
                }
            }

            Section {
                Text(verbatim: Localized.string("credentials.intro"))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)

                if credentials.providers.isEmpty {
                    Text(verbatim: Localized.string("credentials.serviceStarting"))
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(credentials.providers) { provider in
                        let hasKey = credentials.withCredential.contains(provider.id)
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: provider.name)
                                    .font(.body.weight(.medium))
                                Text(verbatim: Localized.string(hasKey ? "credentials.stored" : "credentials.none"))
                                    .font(.caption)
                                    .foregroundStyle(hasKey ? store.accent.swatchColor(for: store.theme) : Color.secondary)
                            }
                            Spacer()
                            AdaptiveGlassContainer(spacing: 6) {
                                HStack(spacing: 6) {
                                    if hasKey {
                                        Button(Localized.string("credentials.remove")) {
                                            credentials.remove(provider)
                                        }
                                        .liquidGlassButton()
                                    }
                                    Button(Localized.string(hasKey ? "credentials.replace" : "credentials.add")) {
                                        credentials.adding = provider
                                    }
                                    .liquidGlassButton(prominent: !hasKey)
                                }
                            }
                        }
                    }
                }

                if let credError = credentials.error {
                    Text(verbatim: credError)
                        .font(.caption)
                        .foregroundStyle(.red)
                }
            } header: {
                Text(verbatim: Localized.string("credentials.title"))
            }

            Section {
                Text(verbatim: Localized.string("credentials.endpoints.intro"))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)

                if credentials.endpoints.isEmpty {
                    Text(verbatim: Localized.string("credentials.endpoints.none"))
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(credentials.endpoints) { endpoint in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(verbatim: endpoint.name)
                                    .font(.body.weight(.medium))
                                Text(verbatim: endpointStatus(endpoint, credentials: credentials))
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(2)
                                    .truncationMode(.middle)
                            }
                            Spacer()
                            AdaptiveGlassContainer(spacing: 6) {
                                HStack(spacing: 6) {
                                    Button(Localized.string("credentials.remove")) {
                                        credentials.remove(endpoint)
                                    }
                                    .liquidGlassButton()
                                    Button(Localized.string("credentials.endpoint.edit")) {
                                        credentials.editing = EndpointDraft(endpoint: endpoint)
                                    }
                                    .liquidGlassButton()
                                }
                            }
                        }
                    }
                }

                HStack {
                    Spacer()
                    Button(Localized.string("credentials.endpoint.add")) {
                        credentials.editing = EndpointDraft(endpoint: nil)
                    }
                    .liquidGlassButton()
                    .disabled(credentials.endpoints.count >= ModelEndpoints.limit)
                }
            } header: {
                Text(verbatim: Localized.string("credentials.endpoints"))
            }
        }
        .formStyle(.grouped)
        .liquidGlassScrollEdge(.top)
    }

    private func endpointStatus(_ endpoint: ModelEndpoint, credentials: CredentialsModel) -> String {
        let stateKey = !credentials.withCredential.contains(ModelEndpoints.keyAccount(for: endpoint.id))
            ? "credentials.none"
            : credentials.agreedEndpoints.contains(endpoint.id)
                ? "credentials.stored"
                : "credentials.endpoint.unagreed"
        return "\(endpoint.baseUrl) · \(Localized.string(stateKey))"
    }
}

// MARK: - 3. Memory Tab

struct MemorySettingsTab: View {
    @Bindable var store: SettingsStore
    @State private var newCategory = "knowledge"
    @State private var newText = ""

    private static let categories = ["knowledge", "style", "environment"]

    var body: some View {
        Form {
            Section {
                Text(verbatim: Localized.string("settings.memory.profileIntro"))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)

                HStack(spacing: 8) {
                    Picker(Localized.string("settings.memory.category"), selection: $newCategory) {
                        ForEach(Self.categories, id: \.self) { category in
                            Text(verbatim: Self.categoryTitle(category)).tag(category)
                        }
                    }
                    .labelsHidden()
                    .fixedSize()

                    TextField(
                        "",
                        text: $newText,
                        prompt: Text(verbatim: Localized.string("settings.memory.addPlaceholder"))
                    )
                    .labelsHidden()
                    .textFieldStyle(.roundedBorder)

                    Button(Localized.string("settings.memory.add")) {
                        let text = newText
                        let category = newCategory
                        Task {
                            if await store.addProfileEntry(category: category, text: text) {
                                newText = ""
                            }
                        }
                    }
                    .liquidGlassButton(prominent: true)
                    .disabled(
                        newText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                            || newText.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count > 500
                            || store.profile.count >= 200
                    )
                }

                if store.profile.isEmpty {
                    Text(verbatim: Localized.string("settings.memory.profileEmpty"))
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(store.profile) { entry in
                        HStack(alignment: .top, spacing: 10) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(verbatim: entry.text)
                                    .fixedSize(horizontal: false, vertical: true)
                                HStack(spacing: 5) {
                                    Text(verbatim: Self.categoryTitle(entry.category))
                                        .font(.caption2.weight(.medium))
                                        .foregroundStyle(.secondary)
                                    Text(verbatim: "·")
                                        .font(.caption2)
                                        .foregroundStyle(.tertiary)
                                    Text(verbatim: Localized.string(
                                        entry.origin == "inferred"
                                            ? "settings.memory.origin.inferred"
                                            : "settings.memory.origin.stated"
                                    ))
                                    .font(.caption2)
                                    .foregroundStyle(.secondary)
                                    if entry.untrustedContext == true {
                                        Text(verbatim: "·")
                                            .font(.caption2)
                                            .foregroundStyle(.tertiary)
                                        Text(verbatim: Localized.string("settings.memory.untrusted"))
                                            .font(.caption2)
                                            .foregroundStyle(.orange)
                                    }
                                }
                            }
                            Spacer()
                            AdaptiveGlassContainer(spacing: 6) {
                                HStack(spacing: 6) {
                                    Button(Localized.string("credentials.endpoint.edit")) {
                                        store.editingProfileEntry = entry
                                    }
                                    .liquidGlassButton()
                                    Button(Localized.string("credentials.remove")) {
                                        Task { await store.deleteProfileEntry(id: entry.id) }
                                    }
                                    .liquidGlassButton()
                                }
                            }
                        }
                        .padding(.vertical, 2)
                    }
                }
            } header: {
                HStack {
                    Text(verbatim: Localized.string("settings.memory.profile"))
                    Spacer()
                    Text(verbatim: "\(store.profile.count) / 200")
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
            }

            Section(Localized.string("settings.memory.history")) {
                if let history = store.history {
                    HStack {
                        Text(verbatim: Localized.string(
                            "settings.memory.historySummary",
                            history.explained.count,
                            history.passages
                        ))
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        Spacer()
                        Button(Localized.string("settings.memory.clearHistory"), role: .destructive) {
                            Task { await store.confirmAndClearHistory() }
                        }
                        .liquidGlassButton()
                        .disabled(history.explained.isEmpty && history.passages == 0)
                    }

                    if history.explained.isEmpty {
                        Text(verbatim: Localized.string("settings.memory.historyEmpty"))
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(history.explained) { item in
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(verbatim: item.term)
                                        .font(.body.weight(.medium))
                                    Text(verbatim: item.sourceTitle)
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                Button(Localized.string("credentials.remove")) {
                                    Task { await store.deleteHistoryRecord(id: item.id) }
                                }
                                .liquidGlassButton()
                            }
                        }
                    }
                } else {
                    Text(verbatim: Localized.string("credentials.serviceStarting"))
                        .foregroundStyle(.secondary)
                }
            }
        }
        .formStyle(.grouped)
        .liquidGlassScrollEdge(.top)
    }

    static func categoryTitle(_ category: String) -> String {
        switch category {
        case "knowledge": Localized.string("settings.memory.category.knowledge")
        case "style": Localized.string("settings.memory.category.style")
        case "environment": Localized.string("settings.memory.category.environment")
        default: category
        }
    }
}

struct EditProfileEntrySheet: View {
    let entry: ProfileEntryDTO
    let onSave: (String, String) -> Void
    let onCancel: () -> Void

    @State private var category: String
    @State private var text: String

    init(entry: ProfileEntryDTO, onSave: @escaping (String, String) -> Void, onCancel: @escaping () -> Void) {
        self.entry = entry
        self.onSave = onSave
        self.onCancel = onCancel
        _category = State(initialValue: entry.category)
        _text = State(initialValue: entry.text)
    }

    var body: some View {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        VStack(alignment: .leading, spacing: 14) {
            Text(verbatim: Localized.string("settings.memory.editTitle"))
                .font(.headline)
            Picker(Localized.string("settings.memory.category"), selection: $category) {
                Text(verbatim: MemorySettingsTab.categoryTitle("knowledge")).tag("knowledge")
                Text(verbatim: MemorySettingsTab.categoryTitle("style")).tag("style")
                Text(verbatim: MemorySettingsTab.categoryTitle("environment")).tag("environment")
            }
            TextEditor(text: $text)
                .font(.body)
                .scrollContentBackground(.hidden)
                .padding(6)
                .frame(height: 108)
                .background(
                    Color(nsColor: .textBackgroundColor),
                    in: RoundedRectangle(cornerRadius: 6, style: .continuous)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .strokeBorder(Color.secondary.opacity(0.3), lineWidth: 1)
                )
            AdaptiveGlassContainer(spacing: 8) {
                HStack {
                    Spacer()
                    Button(Localized.string("notice.cancel"), role: .cancel, action: onCancel)
                        .liquidGlassButton()
                        .keyboardShortcut(.cancelAction)
                    Button(Localized.string("endpoint.save")) {
                        onSave(category, trimmed)
                    }
                    .liquidGlassButton(prominent: true)
                    .keyboardShortcut(.defaultAction)
                    .disabled(trimmed.isEmpty || trimmed.utf16.count > 500)
                }
            }
        }
        .padding(20)
        .frame(width: 440)
    }
}

// MARK: - 4. Budget & Safety Tab

struct SafetySettingsTab: View {
    @Bindable var store: SettingsStore
    @State private var isAdvancedExpanded = false

    var body: some View {
        Form {
            if let settings = store.settings {
                Section(Localized.string("settings.safety.budget")) {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(alignment: .center, spacing: 12) {
                            Text(verbatim: Localized.string("settings.safety.budget.mode"))
                            Spacer()
                            Picker(Localized.string("settings.safety.budget.mode"), selection: Binding(
                                get: { settings.budget.mode },
                                set: { mode in
                                    store.enqueueSettingsMutation(.setBudgetMode(mode))
                                }
                            )) {
                                Text(verbatim: Localized.string("settings.safety.budget.low")).tag("low")
                                Text(verbatim: Localized.string("settings.safety.budget.high")).tag("high")
                            }
                            .labelsHidden()
                            .pickerStyle(.segmented)
                            .fixedSize()
                        }

                        Text(verbatim: Localized.string(
                            settings.budget.mode == "low"
                                ? "settings.safety.budget.lowHelp"
                                : "settings.safety.budget.highHelp"
                        ))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.vertical, 2)

                    if settings.budget.mode == "low" {
                        Toggle(Localized.string("settings.safety.budget.importScan"), isOn: Binding(
                            get: { settings.budget.lowBudget.importScan },
                            set: { value in
                                store.enqueueSettingsMutation(.setLowBudgetImportScan(value))
                            }
                        ))
                        Toggle(Localized.string("settings.safety.budget.rulesAhead"), isOn: Binding(
                            get: { settings.budget.lowBudget.rulesAhead },
                            set: { value in
                                store.enqueueSettingsMutation(.setLowBudgetRulesAhead(value))
                            }
                        ))
                    }

                    let tokenBudget = settings.budget.tokenBudget ?? "medium"
                    Button {
                        withAnimation(.easeInOut(duration: 0.18)) {
                            isAdvancedExpanded.toggle()
                        }
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "chevron.right")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(.secondary)
                                .frame(width: 12, alignment: .center)
                                .rotationEffect(.degrees(isAdvancedExpanded ? 90 : 0))
                            Text(verbatim: Localized.string("settings.safety.budget.advanced"))
                                .foregroundStyle(.primary)
                            Spacer()
                            Text(verbatim: Self.tokenTierTitle(tokenBudget))
                                .foregroundStyle(.secondary)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)

                    if isAdvancedExpanded {
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(alignment: .center, spacing: 12) {
                                Text(verbatim: Localized.string("settings.safety.budget.tokenTier"))
                                Spacer()
                                Picker(Localized.string("settings.safety.budget.tokenTier"), selection: Binding(
                                    get: { tokenBudget },
                                    set: { tier in
                                        store.enqueueSettingsMutation(.setTokenBudget(tier))
                                    }
                                )) {
                                    Text(verbatim: Localized.string("settings.safety.budget.tokenTier.low")).tag("low")
                                    Text(verbatim: Localized.string("settings.safety.budget.tokenTier.medium")).tag("medium")
                                    Text(verbatim: Localized.string("settings.safety.budget.tokenTier.high")).tag("high")
                                    Text(verbatim: Localized.string("settings.safety.budget.tokenTier.max")).tag("max")
                                }
                                .labelsHidden()
                                .pickerStyle(.segmented)
                                .fixedSize()
                            }

                            Text(verbatim: Self.tokenTierHelp(tokenBudget))
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .padding(.vertical, 2)
                    }
                }

                Section(Localized.string("settings.safety.gate")) {
                    Toggle(Localized.string("settings.safety.gate.link"), isOn: Binding(
                        get: { settings.gate.link },
                        set: { value in
                            store.enqueueSettingsMutation(.setGateLink(value))
                        }
                    ))
                    Toggle(Localized.string("settings.safety.gate.image"), isOn: Binding(
                        get: { settings.gate.image },
                        set: { value in
                            store.enqueueSettingsMutation(.setGateImage(value))
                        }
                    ))
                }

                Section(Localized.string("settings.safety.ownWriting")) {
                    Text(verbatim: Localized.string("settings.safety.ownWriting.help"))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)

                    if settings.ownWriting.isEmpty {
                        Text(verbatim: Localized.string("settings.safety.ownWriting.empty"))
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(settings.ownWriting, id: \.self) { path in
                            HStack {
                                Text(verbatim: path)
                                    .font(.system(.callout, design: .monospaced))
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                Spacer()
                                Button(Localized.string("credentials.remove")) {
                                    store.enqueueSettingsMutation(.removeOwnWriting(path))
                                }
                                .liquidGlassButton()
                            }
                        }
                    }

                    AdaptiveGlassContainer(spacing: 8) {
                        HStack {
                            Spacer()
                            Button(Localized.string("settings.safety.ownWriting.addFile")) {
                                Task { await store.addOwnWriting(directories: false) }
                            }
                            .liquidGlassButton()
                            Button(Localized.string("settings.safety.ownWriting.addFolder")) {
                                Task { await store.addOwnWriting(directories: true) }
                            }
                            .liquidGlassButton()
                        }
                    }
                }
            } else {
                Section {
                    HStack {
                        if store.isLoading {
                            ProgressView()
                                .controlSize(.small)
                        }
                        Text(verbatim: Localized.string(
                            store.serviceReady && !store.isLoading
                                ? "settings.error.request"
                                : "credentials.serviceStarting"
                        ))
                        .foregroundStyle(.secondary)
                        Spacer()
                        if store.serviceReady {
                            Button(Localized.string("settings.insights.refresh")) {
                                Task { await store.loadSettings() }
                            }
                            .liquidGlassButton()
                            .disabled(store.isLoading)
                        }
                    }
                }
            }
        }
        .formStyle(.grouped)
        .liquidGlassScrollEdge(.top)
    }

    private static func tokenTierTitle(_ tier: String) -> String {
        switch tier {
        case "low": Localized.string("settings.safety.budget.tokenTier.low")
        case "high": Localized.string("settings.safety.budget.tokenTier.high")
        case "max": Localized.string("settings.safety.budget.tokenTier.max")
        default: Localized.string("settings.safety.budget.tokenTier.medium")
        }
    }

    private static func tokenTierHelp(_ tier: String) -> String {
        switch tier {
        case "low": Localized.string("settings.safety.budget.tokenTier.lowHelp")
        case "high": Localized.string("settings.safety.budget.tokenTier.highHelp")
        case "max": Localized.string("settings.safety.budget.tokenTier.maxHelp")
        default: Localized.string("settings.safety.budget.tokenTier.mediumHelp")
        }
    }
}

// MARK: - 5. Insights & Usage Tab

struct InsightsSettingsTab: View {
    @Bindable var store: SettingsStore

    var body: some View {
        Form {
            Section {
                HStack(spacing: 10) {
                    Picker("", selection: $store.period) {
                        ForEach(InsightsPeriod.allCases) { option in
                            Text(verbatim: option.localizedTitle).tag(option)
                        }
                    }
                    .labelsHidden()
                    .pickerStyle(.segmented)
                    .onChange(of: store.period) { _, _ in
                        Task { await store.loadInsights() }
                    }

                    Spacer()

                    AdaptiveGlassContainer(spacing: 8) {
                        HStack(spacing: 8) {
                            Button(Localized.string("settings.insights.refresh")) {
                                Task { await store.loadInsights() }
                            }
                            .liquidGlassButton()
                            Button(Localized.string("settings.insights.export")) {
                                Task { await store.exportMeasurements() }
                            }
                            .liquidGlassButton()
                            .disabled(!store.serviceReady)
                        }
                    }
                }
            }

            if let report = store.report {
                Section(Localized.string("settings.insights.sessions")) {
                    HStack(spacing: 16) {
                        MetricTile(
                            title: Localized.string("settings.insights.sessions.count"),
                            value: "\(report.sessions.count)"
                        )
                        MetricTile(
                            title: Localized.string("settings.insights.sessions.long"),
                            value: "\(report.sessions.long)"
                        )
                        MetricTile(
                            title: Localized.string("settings.insights.sessions.median"),
                            value: Self.formatDuration(report.sessions.medianLength)
                        )
                        MetricTile(
                            title: Localized.string("settings.insights.started"),
                            value: "\(report.started.operations + report.started.conversations + report.started.rules)"
                        )
                    }
                    .padding(.vertical, 4)
                }

                Section(Localized.string("settings.insights.assumptions")) {
                    ThresholdMeterRow(
                        label: Localized.string("settings.insights.share.sessionsWithStart"),
                        share: report.willingness.sessionsWithStart
                    )
                    ThresholdMeterRow(
                        label: Localized.string("settings.insights.share.patchesKept"),
                        share: report.willingness.patchesKept
                    )
                    ThresholdMeterRow(
                        label: Localized.string("settings.insights.share.displayedAgain"),
                        share: report.reuse.displayedAgain
                    )
                    ThresholdMeterRow(
                        label: Localized.string("settings.insights.share.opened"),
                        share: report.reuse.opened
                    )
                    ThresholdMeterRow(
                        label: Localized.string("settings.insights.share.inspected"),
                        share: report.accuracy.inspected
                    )
                    ThresholdMeterRow(
                        label: Localized.string("settings.insights.share.ready"),
                        share: report.pace.ready
                    )

                    let listings = report.accuracy.listings
                    HStack {
                        Text(verbatim: Localized.string("settings.insights.listings"))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Spacer()
                        Text(verbatim: Localized.string(
                            "settings.insights.listingsSummary",
                            listings.verified,
                            listings.failed,
                            listings.pending,
                            listings.unverified
                        ))
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                    }
                }
            }

            if let usage = store.usage {
                Section(Localized.string("settings.insights.usage")) {
                    HStack {
                        Text(verbatim: Localized.string("settings.insights.usage.total"))
                            .font(.body.weight(.medium))
                        Spacer()
                        Text(verbatim: Self.formatUsage(calls: usage.total.calls, input: usage.total.input, output: usage.total.output, cost: usage.total.cost))
                            .font(.callout.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }

                    if !usage.byOperation.isEmpty {
                        ForEach(usage.byOperation) { row in
                            HStack {
                                Text(verbatim: row.operation)
                                    .font(.callout)
                                Spacer()
                                Text(verbatim: Self.formatUsage(calls: row.calls, input: row.input, output: row.output, cost: row.cost))
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }

                    if !usage.bySource.isEmpty {
                        ForEach(usage.bySource) { row in
                            HStack {
                                Text(verbatim: row.title ?? Localized.string("settings.insights.removedSource"))
                                    .font(.callout)
                                    .lineLimit(1)
                                Spacer()
                                Text(verbatim: Self.formatUsage(calls: row.calls, input: row.input, output: row.output, cost: row.cost))
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            } else if store.report == nil {
                Section {
                    Text(verbatim: Localized.string("credentials.serviceStarting"))
                        .foregroundStyle(.secondary)
                }
            }
        }
        .formStyle(.grouped)
        .liquidGlassScrollEdge(.top)
    }

    private static func formatDuration(_ milliseconds: Double?) -> String {
        guard let milliseconds else { return "—" }
        let minutes = Int((milliseconds / 60_000).rounded())
        return "\(minutes)m"
    }

    private static func formatUsage(calls: Int, input: Int, output: Int, cost: Double) -> String {
        let formattedCost = String(format: "$%.4f", cost)
        return "\(calls) · \(input) in / \(output) out · \(formattedCost)"
    }
}

private struct MetricTile: View {
    let title: String
    let value: String

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(verbatim: value)
                .font(.title3.weight(.semibold).monospacedDigit())
            Text(verbatim: title)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct ThresholdMeterRow: View {
    let label: String
    let share: ShareDTO

    var body: some View {
        let percent = share.ratio.map { Int(($0 * 100).rounded()) }
        let targetPercent = Int((share.threshold * 100).rounded())
        let boundPrefix = share.bound == "atMost" ? "≤" : "≥"
        let tint: Color = switch share.isConfirmed {
        case .some(true): AccentColorChoice.current.swatchColor(for: .current)
        case .some(false): Color.orange
        case .none: Color.secondary.opacity(0.4)
        }

        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline) {
                Text(verbatim: label)
                    .font(.callout)
                Spacer()
                Text(verbatim: percent.map { "\($0)%" } ?? "—")
                    .font(.callout.weight(.semibold).monospacedDigit())
                    .foregroundStyle(share.isConfirmed == false ? Color.orange : Color.primary)
                Text(verbatim: "(\(share.count)/\(share.of) · \(boundPrefix)\(targetPercent)%)")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
            }

            GeometryReader { geo in
                let width = max(1, geo.size.width)
                let fillWidth = width * CGFloat(min(1, max(0, share.ratio ?? 0)))
                let tickX = width * CGFloat(min(1, max(0, share.threshold)))
                ZStack(alignment: .leading) {
                    Capsule()
                        .fill(Color.primary.opacity(0.1))
                        .frame(height: 6)
                    if share.ratio != nil {
                        Capsule()
                            .fill(tint)
                            .frame(width: max(4, fillWidth), height: 6)
                    }
                    Rectangle()
                        .fill(Color.primary.opacity(0.65))
                        .frame(width: 1.5, height: 10)
                        .offset(x: tickX - 0.75)
                }
            }
            .frame(height: 10)
        }
        .padding(.vertical, 2)
    }
}
