import SwiftUI

/// Keep the presentation controller and the controls it hosts on the same appearance.
/// A local colorScheme environment override doesn't update the sheet's glass.
private struct ReaderSheetStyle: ViewModifier {
    let preferences: IOSPreferences?
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    func body(content: Content) -> some View {
        Group {
            if reduceTransparency {
                content.presentationBackground(Color(uiColor: .systemGroupedBackground))
            } else if let preferences {
                // Limit color bleed from book covers without hiding the system material.
                content.background {
                    preferences.theme.paperColor
                        .opacity(preferences.theme.isDark ? 0.60 : 0.56)
                        .ignoresSafeArea()
                }
            } else {
                content
            }
        }
        .preferredColorScheme(preferences?.theme.colorScheme)
        .tint(preferences.flatMap { $0.accent.swiftUIColor(for: $0.theme) })
        .presentationDragIndicator(.visible)
    }
}

extension View {
    func readerSheetStyle(_ preferences: IOSPreferences?) -> some View {
        modifier(ReaderSheetStyle(preferences: preferences))
    }

    func readerSettingsList() -> some View {
        scrollContentBackground(.hidden)
            .contentMargins(.top, 12, for: .scrollContent)
            .listSectionSpacing(20)
            .liquidGlassScrollEdge(.top)
    }

    func readerSettingsRows() -> some View {
        listRowBackground(Color(uiColor: .secondarySystemGroupedBackground).opacity(0.82))
    }
}

struct SheetDoneButton: View {
    let preferences: IOSPreferences?
    let action: () -> Void

    var body: some View {
        let title = IOSLocalized.string("action.done", language: preferences?.language)
        if #available(iOS 26.0, *) {
            Button(role: .confirm, action: action) {
                Image(systemName: "checkmark")
                    .foregroundStyle(preferences.map { $0.accent.swatchForeground(for: $0.theme) } ?? .white)
            }
            .buttonStyle(.glassProminent)
            .accessibilityLabel(title)
            .accessibilityRemoveTraits(.isSelected)
        } else {
            Button(title, action: action)
        }
    }
}

@available(iOS 26.0, *)
struct IOSSettingsHome: View {
    enum Destination: String, CaseIterable, Identifiable {
        case models, memory, safety, insights
        var id: Self { self }
        var icon: String {
            switch self {
            case .models: "lock.shield"
            case .memory: "brain"
            case .safety: "gauge.with.dots.needle.50percent"
            case .insights: "chart.bar"
            }
        }
    }

    let session: ReaderSession
    let model: AppModel
    let onSection: (Destination?) -> Void
    let onDismiss: () -> Void

    private var computerName: String {
        model.desktops.first { $0.pin == session.desktop.pin }?.name ?? session.desktop.name
    }

    var body: some View {
        let prefs = session.preferences
        let language = prefs.language
        NavigationStack {
            Form {
                Section {
                    NavigationLink {
                        ComputersList(model: model, onSelect: onDismiss)
                            .containerBackground(.clear, for: .navigation)
                    } label: {
                        LabeledContent {
                            Text(verbatim: computerName)
                                .foregroundStyle(Color.primary.opacity(0.72))
                                .lineLimit(1)
                                .truncationMode(.middle)
                        } label: {
                            iconLabel("desktops.title", "desktopcomputer")
                        }
                    }
                    Picker(selection: Binding(
                        get: { prefs.language },
                        set: { session.applyPreferences(["language": $0]) }
                    )) {
                        Text(verbatim: IOSLocalized.string("settings.system", language: language)).tag("system")
                        Text(verbatim: "English").tag("en")
                        Text(verbatim: "简体中文").tag("zh-Hans")
                    } label: {
                        iconLabel("settings.language", "globe")
                    }
                    .pickerStyle(.menu)
                }
                .readerSettingsRows()
                Section {
                    NavigationLink {
                        IOSLibraryDisplayOptions(session: session)
                    } label: {
                        iconLabel("toolbar.display", "square.grid.2x2")
                    }
                    NavigationLink {
                        IOSAppearanceOptions(session: session)
                    } label: {
                        iconLabel("toolbar.appearance", "textformat.size")
                    }
                }
                .readerSettingsRows()
                Section {
                    if session.supportsSettingsSections {
                        ForEach(Destination.allCases) { destination in
                            sectionLink("settings." + destination.rawValue, destination.icon) {
                                onSection(destination)
                            }
                        }
                    } else {
                        sectionLink("settings.all", "slider.horizontal.3") { onSection(nil) }
                    }
                } header: {
                    Text(verbatim: IOSLocalized.string("settings.computer", language: language))
                }
                .readerSettingsRows()
                .disabled(session.streamOffline)
            }
            .readerSettingsList()
            .navigationTitle(Text(verbatim: IOSLocalized.string("toolbar.settings", language: language)))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    SheetDoneButton(preferences: prefs, action: onDismiss)
                }
            }
        }
    }

    private func iconLabel(_ key: String, _ symbol: String) -> some View {
        Label {
            Text(verbatim: IOSLocalized.string(key, language: session.preferences.language))
                .foregroundStyle(.primary)
                .layoutPriority(1)
        } icon: {
            Image(systemName: symbol).foregroundStyle(.tint)
        }
    }

    private func sectionLink(_ key: String, _ symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                iconLabel(key, symbol)
                Spacer()
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
