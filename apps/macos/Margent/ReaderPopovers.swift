import SwiftUI

/// Observable state backing the native Index (table of contents) `NSPopover`.
@Observable
final class IndexPopoverModel {
    var chapters: [ChromeChapter] = []
    var currentChapterId: String?
    var query: String = ""
    var languageRevision: Int = 0
    var onSelect: ((_ chapterId: String, _ blockId: String?) -> Void)?
}

/// Native macOS `NSPopover` content for document navigation. Leaves its background transparent so
/// macOS 26/27 Liquid Glass popover refraction applies automatically with zero nested glass.
struct IndexPopoverView: View {
    @Bindable var model: IndexPopoverModel

    private var filteredChapters: [(chapter: ChromeChapter, headings: [ChromeHeading])] {
        let needle = model.query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !needle.isEmpty else {
            return model.chapters.map { ($0, $0.headings) }
        }
        return model.chapters.compactMap { chapter in
            let titleMatches = chapter.title.lowercased().contains(needle)
            let matchedHeadings = chapter.headings.filter { $0.text.lowercased().contains(needle) }
            if titleMatches {
                return (chapter, chapter.headings)
            }
            if !matchedHeadings.isEmpty {
                return (chapter, matchedHeadings)
            }
            return nil
        }
    }

    var body: some View {
        let _ = model.languageRevision
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(.secondary)
                    .font(.system(size: 12))
                TextField(Localized.string("index.filterPlaceholder"), text: $model.query)
                    .textFieldStyle(.plain)
                    .font(.system(size: 13))
                if !model.query.isEmpty {
                    Button {
                        model.query = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(.secondary)
                            .font(.system(size: 12))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Localized.string("action.clear"))
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(.quaternary.opacity(0.6), in: RoundedRectangle(cornerRadius: 8, style: .continuous))

            if filteredChapters.isEmpty {
                ContentUnavailableView {
                    Label(Localized.string("index.empty"), systemImage: "list.bullet")
                        .font(.subheadline)
                }
                .frame(maxWidth: .infinity, minHeight: 120)
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 2) {
                        ForEach(filteredChapters, id: \.chapter.id) { entry in
                            let isCurrent = entry.chapter.id == model.currentChapterId
                            Button {
                                model.onSelect?(entry.chapter.id, nil)
                            } label: {
                                HStack(spacing: 8) {
                                    Text(verbatim: entry.chapter.title)
                                        .font(.system(size: 13, weight: isCurrent ? .semibold : .regular))
                                        .foregroundStyle(isCurrent ? Color.accentColor : Color.primary)
                                        .lineLimit(2)
                                        .multilineTextAlignment(.leading)
                                    Spacer(minLength: 4)
                                    if isCurrent {
                                        Circle()
                                            .fill(Color.accentColor)
                                            .frame(width: 6, height: 6)
                                    }
                                }
                                .padding(.horizontal, 8)
                                .padding(.vertical, 6)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(
                                    isCurrent ? Color.accentColor.opacity(0.12) : Color.clear,
                                    in: RoundedRectangle(cornerRadius: 7, style: .continuous)
                                )
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)

                            ForEach(entry.headings) { heading in
                                Button {
                                    model.onSelect?(entry.chapter.id, heading.blockId)
                                } label: {
                                    Text(verbatim: heading.text)
                                        .font(.system(size: 12))
                                        .foregroundStyle(.secondary)
                                        .lineLimit(2)
                                        .multilineTextAlignment(.leading)
                                        .padding(.leading, heading.level >= 3 ? 28 : 18)
                                        .padding(.trailing, 8)
                                        .padding(.vertical, 4)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                    .padding(.vertical, 2)
                }
                .frame(maxHeight: 360)
            }
        }
        .padding(12)
        .frame(width: 308)
    }
}

/// Observable state backing the native `Aa` Appearance `NSPopover`.
@Observable
final class AppearancePopoverModel {
    var theme: PaperTheme = .current
    var textSize: Int = DevicePreferences.textSize
    var view: String = DevicePreferences.view
    var insertedBlockStyle: String = DevicePreferences.insertedBlockStyle
    var marginNoteStyle: String = DevicePreferences.marginNoteStyle
    var languageRevision: Int = 0

    var onApply: (([String: Any]) -> Void)?

    func syncFromPreferences() {
        theme = .current
        textSize = DevicePreferences.textSize
        view = DevicePreferences.view
        insertedBlockStyle = DevicePreferences.insertedBlockStyle
        marginNoteStyle = DevicePreferences.marginNoteStyle
    }
}

/// Native macOS `NSPopover` content for paper theme, typography size, view form, and inline patch styles.
struct AppearancePopoverView: View {
    @Bindable var model: AppearancePopoverModel

    var body: some View {
        let _ = model.languageRevision
        let minSize = DevicePreferences.textSizeSteps.first ?? 14
        let maxSize = DevicePreferences.textSizeSteps.last ?? 32

        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 8) {
                Text(verbatim: Localized.string("appearance.paper"))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                HStack(spacing: 10) {
                    ForEach(PaperTheme.allCases) { option in
                        let selected = model.theme == option
                        Button {
                            model.theme = option
                            model.onApply?(["theme": option.rawValue])
                        } label: {
                            VStack(spacing: 5) {
                                ZStack {
                                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                                        .fill(option.paperColor)
                                        .frame(height: 44)
                                        .overlay(
                                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                                .strokeBorder(
                                                    selected ? Color.accentColor : Color.primary.opacity(0.16),
                                                    lineWidth: selected ? 2 : 1
                                                )
                                        )
                                    Text(verbatim: "Aa")
                                        .font(.system(size: 16, weight: .semibold, design: .serif))
                                        .foregroundStyle(option.inkColor)
                                }
                                Text(verbatim: option.localizedTitle)
                                    .font(.caption2.weight(selected ? .semibold : .regular))
                                    .foregroundStyle(selected ? .primary : .secondary)
                            }
                            .frame(maxWidth: .infinity)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }

            Divider()

            HStack {
                Text(verbatim: Localized.string("appearance.textSize"))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                Spacer()
                HStack(spacing: 4) {
                    Button {
                        let next = DevicePreferences.steppedTextSize(direction: -1)
                        model.textSize = next
                        model.onApply?(["textSize": next])
                    } label: {
                        Text(verbatim: "A−")
                            .font(.system(size: 12, weight: .medium))
                            .frame(width: 30, height: 24)
                    }
                    .buttonStyle(.bordered)
                    .disabled(model.textSize <= minSize)
                    .accessibilityLabel(Localized.string("menu.smallerText"))

                    Text(verbatim: "\(model.textSize) px")
                        .font(.system(size: 12, weight: .medium).monospacedDigit())
                        .frame(minWidth: 46)
                        .multilineTextAlignment(.center)

                    Button {
                        let next = DevicePreferences.steppedTextSize(direction: 1)
                        model.textSize = next
                        model.onApply?(["textSize": next])
                    } label: {
                        Text(verbatim: "A+")
                            .font(.system(size: 12, weight: .medium))
                            .frame(width: 30, height: 24)
                    }
                    .buttonStyle(.bordered)
                    .disabled(model.textSize >= maxSize)
                    .accessibilityLabel(Localized.string("menu.largerText"))
                }
            }

            VStack(alignment: .leading, spacing: 6) {
                Text(verbatim: Localized.string("appearance.view"))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                Picker("", selection: Binding(
                    get: { model.view },
                    set: { value in
                        model.view = value
                        model.onApply?(["view": value])
                    }
                )) {
                    Text(verbatim: Localized.string("appearance.view.scroll")).tag("scroll")
                    Text(verbatim: Localized.string("appearance.view.pages")).tag("pages")
                }
                .labelsHidden()
                .pickerStyle(.segmented)
            }

            Divider()

            VStack(alignment: .leading, spacing: 6) {
                Text(verbatim: Localized.string("appearance.insertedBlocks"))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                Picker("", selection: Binding(
                    get: { model.insertedBlockStyle },
                    set: { value in
                        model.insertedBlockStyle = value
                        model.onApply?(["insertedBlockStyle": value])
                    }
                )) {
                    Text(verbatim: Localized.string("appearance.style.rule")).tag("rule")
                    Text(verbatim: Localized.string("appearance.style.sheet")).tag("sheet")
                    Text(verbatim: Localized.string("appearance.style.indented")).tag("indented")
                }
                .labelsHidden()
                .pickerStyle(.segmented)
            }

            VStack(alignment: .leading, spacing: 6) {
                Text(verbatim: Localized.string("appearance.marginNotes"))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                Picker("", selection: Binding(
                    get: { model.marginNoteStyle },
                    set: { value in
                        model.marginNoteStyle = value
                        model.onApply?(["marginNoteStyle": value])
                    }
                )) {
                    Text(verbatim: Localized.string("appearance.style.rule")).tag("rule")
                    Text(verbatim: Localized.string("appearance.style.card")).tag("card")
                    Text(verbatim: Localized.string("appearance.style.plain")).tag("plain")
                }
                .labelsHidden()
                .pickerStyle(.segmented)
            }
        }
        .padding(14)
        .frame(width: 284)
    }
}
