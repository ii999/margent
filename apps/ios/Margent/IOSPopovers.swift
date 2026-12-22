import SwiftUI

// MARK: - Contents & File Tree Sheet

private struct OutlineFileItem: Sendable {
    let chapter: ChromeChapter
    let path: String?
    let fileName: String?
    let headings: [ChromeHeading]
    let forceExpandHeadings: Bool
}

private struct OutlineFolderItem: Sendable {
    let path: String
    let name: String
    let children: [OutlineNode]
    let fileCount: Int
    let containsCurrent: Bool
}

private enum OutlineNode: Sendable {
    case folder(OutlineFolderItem)
    case file(OutlineFileItem)
}

private struct OutlineTree: Sendable {
    let nodes: [OutlineNode]
    let hasFolders: Bool
    let hasPaths: Bool
    let matchedFiles: Int
    let allFolderPaths: [String]
}

private enum OutlineRow: Identifiable, Sendable {
    case folder(path: String, name: String, depth: Int, fileCount: Int, containsCurrent: Bool, isExpanded: Bool)
    case file(item: OutlineFileItem, depth: Int)
    case heading(chapterId: String, heading: ChromeHeading, depth: Int)

    var id: String {
        switch self {
        case .folder(let path, _, _, _, _, _): "folder:\(path)"
        case .file(let item, _): "file:\(item.chapter.id)"
        case .heading(let chapterId, let heading, _): "heading:\(chapterId):\(heading.blockId)"
        }
    }
}

private enum OutlineTreeBuilder {
    private static let autoExpandAllLimit = 12

    private final class FolderDraft {
        let path: String
        let name: String
        var children: [ChildDraft] = []
        var subFolders: [String: FolderDraft] = [:]

        init(path: String, name: String) {
            self.path = path
            self.name = name
        }
    }

    private enum ChildDraft {
        case folder(FolderDraft)
        case file(OutlineFileItem)
    }

    static func build(
        chapters: [ChromeChapter],
        currentChapterId: String?,
        query: String
    ) -> OutlineTree {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let hasPaths = chapters.contains { $0.path?.isEmpty == false }
        let hasFolders = chapters.contains { $0.path?.contains("/") == true }

        var rootChildren: [ChildDraft] = []
        var rootFolders: [String: FolderDraft] = [:]
        var matchedFiles = 0

        for chapter in chapters {
            let dedupedHeadings: [ChromeHeading] = if chapter.headings.first?.text == chapter.title {
                Array(chapter.headings.dropFirst())
            } else {
                chapter.headings
            }
            let rawPath = chapter.path?.isEmpty == false ? chapter.path : nil

            let visibleHeadings: [ChromeHeading]
            let forceExpandHeadings: Bool
            if needle.isEmpty {
                visibleHeadings = dedupedHeadings
                forceExpandHeadings = false
            } else {
                let titleMatches = chapter.title.lowercased().contains(needle)
                let pathMatches = rawPath?.lowercased().contains(needle) ?? false
                let matchedHeadings = dedupedHeadings.filter { $0.text.lowercased().contains(needle) }
                if !titleMatches && !pathMatches && matchedHeadings.isEmpty {
                    continue
                }
                visibleHeadings = (titleMatches || pathMatches) ? dedupedHeadings : matchedHeadings
                forceExpandHeadings = !matchedHeadings.isEmpty
            }

            matchedFiles += 1
            let segments = rawPath?.split(separator: "/").map(String.init) ?? []
            let dirSegments = segments.count > 1 ? Array(segments.dropLast()) : []
            let fileName = segments.last

            let fileItem = OutlineFileItem(
                chapter: chapter,
                path: rawPath,
                fileName: fileName,
                headings: visibleHeadings,
                forceExpandHeadings: forceExpandHeadings
            )

            if !hasFolders || dirSegments.isEmpty {
                rootChildren.append(.file(fileItem))
                continue
            }

            var prefix = ""
            var currentFolder: FolderDraft?
            for segment in dirSegments {
                prefix = prefix.isEmpty ? segment : "\(prefix)/\(segment)"
                if let parent = currentFolder {
                    if let existing = parent.subFolders[segment] {
                        currentFolder = existing
                    } else {
                        let created = FolderDraft(path: prefix, name: segment)
                        parent.subFolders[segment] = created
                        parent.children.append(.folder(created))
                        currentFolder = created
                    }
                } else {
                    if let existing = rootFolders[segment] {
                        currentFolder = existing
                    } else {
                        let created = FolderDraft(path: prefix, name: segment)
                        rootFolders[segment] = created
                        rootChildren.append(.folder(created))
                        currentFolder = created
                    }
                }
            }
            currentFolder?.children.append(.file(fileItem))
        }

        var allFolderPaths: [String] = []
        let nodes = rootChildren.map { finalize($0, currentChapterId: currentChapterId, allFolderPaths: &allFolderPaths) }
        return OutlineTree(
            nodes: nodes,
            hasFolders: hasFolders,
            hasPaths: hasPaths,
            matchedFiles: matchedFiles,
            allFolderPaths: allFolderPaths
        )
    }

    private static func finalize(
        _ draft: ChildDraft,
        currentChapterId: String?,
        allFolderPaths: inout [String]
    ) -> OutlineNode {
        switch draft {
        case .file(let item):
            return .file(item)
        case .folder(let folderDraft):
            allFolderPaths.append(folderDraft.path)
            var children: [OutlineNode] = []
            var fileCount = 0
            var containsCurrent = false
            for child in folderDraft.children {
                let node = finalize(child, currentChapterId: currentChapterId, allFolderPaths: &allFolderPaths)
                children.append(node)
                switch node {
                case .file(let item):
                    fileCount += 1
                    if item.chapter.id == currentChapterId {
                        containsCurrent = true
                    }
                case .folder(let sub):
                    fileCount += sub.fileCount
                    if sub.containsCurrent {
                        containsCurrent = true
                    }
                }
            }
            return .folder(OutlineFolderItem(
                path: folderDraft.path,
                name: folderDraft.name,
                children: children,
                fileCount: fileCount,
                containsCurrent: containsCurrent
            ))
        }
    }

    static func defaultExpandedFolders(for tree: OutlineTree, totalFiles: Int) -> Set<String> {
        guard tree.hasFolders else { return [] }
        if totalFiles <= autoExpandAllLimit {
            return Set(tree.allFolderPaths)
        }
        var expanded: Set<String> = []
        func collect(_ nodes: [OutlineNode]) {
            for node in nodes {
                guard case .folder(let folder) = node else { continue }
                if folder.containsCurrent {
                    expanded.insert(folder.path)
                }
                collect(folder.children)
            }
        }
        collect(tree.nodes)
        if tree.nodes.count == 1, case .folder(let onlyRoot) = tree.nodes[0] {
            expanded.insert(onlyRoot.path)
        }
        return expanded
    }

    static func flatten(
        nodes: [OutlineNode],
        currentChapterId: String?,
        expandedFolders: Set<String>,
        isFiltering: Bool,
        depth: Int = 0
    ) -> [OutlineRow] {
        var rows: [OutlineRow] = []
        for node in nodes {
            switch node {
            case .folder(let folder):
                let isExpanded = isFiltering || expandedFolders.contains(folder.path)
                rows.append(.folder(
                    path: folder.path,
                    name: folder.name,
                    depth: depth,
                    fileCount: folder.fileCount,
                    containsCurrent: folder.containsCurrent,
                    isExpanded: isExpanded
                ))
                if isExpanded {
                    rows.append(contentsOf: flatten(
                        nodes: folder.children,
                        currentChapterId: currentChapterId,
                        expandedFolders: expandedFolders,
                        isFiltering: isFiltering,
                        depth: depth + 1
                    ))
                }
            case .file(let item):
                rows.append(.file(item: item, depth: depth))
                let isCurrent = item.chapter.id == currentChapterId
                if (isCurrent || item.forceExpandHeadings) && !item.headings.isEmpty {
                    for heading in item.headings {
                        rows.append(.heading(
                            chapterId: item.chapter.id,
                            heading: heading,
                            depth: depth
                        ))
                    }
                }
            }
        }
        return rows
    }
}

/// Translucent iOS 26+ Liquid Glass sheet for table of contents and folder-grouped Markdown navigation.
@available(iOS 26.0, *)
struct IOSIndexSheet: View {
    let chapters: [ChromeChapter]
    let currentChapterId: String?
    let isFileSet: Bool
    let preferences: IOSPreferences
    let onSelect: (_ chapterId: String, _ blockId: String?) -> Void
    let onDismiss: () -> Void

    @State private var query = ""
    @State private var expandedFolders: Set<String> = []
    @State private var didInitializeFolders = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let lang = preferences.language
        let activeAccent = preferences.accent.swatchColor(for: preferences.theme)
        let isFiltering = !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let fullTree = OutlineTreeBuilder.build(
            chapters: chapters,
            currentChapterId: currentChapterId,
            query: ""
        )
        let tree = isFiltering
            ? OutlineTreeBuilder.build(
                chapters: chapters,
                currentChapterId: currentChapterId,
                query: query
            )
            : fullTree
        let rows = OutlineTreeBuilder.flatten(
            nodes: tree.nodes,
            currentChapterId: currentChapterId,
            expandedFolders: expandedFolders,
            isFiltering: isFiltering
        )
        let allExpanded = tree.hasFolders && !tree.allFolderPaths.isEmpty
            && tree.allFolderPaths.allSatisfy { expandedFolders.contains($0) }

        NavigationStack {
            VStack(spacing: 12) {
                if chapters.count > 4 || fullTree.hasPaths || chapters.contains(where: { $0.headings.count > 4 }) {
                    HStack(spacing: 8) {
                        Image(systemName: "magnifyingglass")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                        TextField(
                            IOSLocalized.string(
                                tree.hasPaths ? "index.filesFilterPlaceholder" : "index.filterPlaceholder",
                                language: lang
                            ),
                            text: $query
                        )
                        .font(.subheadline)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        if !query.isEmpty {
                            Button {
                                query = ""
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .foregroundStyle(.secondary)
                                    .frame(width: 44, height: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(IOSLocalized.string("action.clearSearch", language: lang))
                        }
                    }
                    .padding(.leading, 14)
                    .padding(.trailing, query.isEmpty ? 14 : 2)
                    .frame(minHeight: 44)
                    .glassEffect(.regular, in: .capsule)
                    .padding(.horizontal, 16)
                }

                ScrollViewReader { proxy in
                    ScrollView(.vertical) {
                        LazyVStack(alignment: .leading, spacing: 3) {
                            if rows.isEmpty {
                                Text(verbatim: IOSLocalized.string(
                                    tree.hasPaths ? "index.filesEmpty" : "index.empty",
                                    language: lang
                                ))
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, alignment: .center)
                                .padding(.vertical, 36)
                            } else {
                                ForEach(rows) { row in
                                    rowView(row, tree: tree, activeAccent: activeAccent, isFiltering: isFiltering)
                                        .id(row.id)
                                }
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.bottom, 24)
                    }
                    .scrollDismissesKeyboard(.interactively)
                    .liquidGlassScrollEdge(.vertical)
                    .onChange(of: query) {
                        if isFiltering, let first = rows.first {
                            proxy.scrollTo(first.id, anchor: .top)
                        } else if let currentChapterId {
                            proxy.scrollTo("file:\(currentChapterId)", anchor: .center)
                        }
                    }
                    .onAppear {
                        if !didInitializeFolders {
                            didInitializeFolders = true
                            expandedFolders = OutlineTreeBuilder.defaultExpandedFolders(
                                for: fullTree,
                                totalFiles: chapters.count
                            )
                        }
                        if let currentChapterId {
                            DispatchQueue.main.async {
                                proxy.scrollTo("file:\(currentChapterId)", anchor: .center)
                            }
                        }
                    }
                }
            }
            .navigationTitle(Text(verbatim: IOSLocalized.string(
                isFileSet ? "index.files" : "toolbar.contents",
                language: lang
            )))
            .padding(.top, 6)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if tree.hasFolders && !isFiltering {
                    ToolbarItem(placement: .topBarLeading) {
                        Button {
                            withAnimation(reduceMotion ? nil : .snappy(duration: 0.22)) {
                                if allExpanded {
                                    expandedFolders.removeAll()
                                } else {
                                    expandedFolders = Set(tree.allFolderPaths)
                                }
                            }
                        } label: {
                            Image(systemName: allExpanded
                                ? "arrow.down.right.and.arrow.up.left"
                                : "arrow.up.left.and.arrow.down.right")
                        }
                        .accessibilityLabel(IOSLocalized.string(
                            allExpanded ? "index.collapseFolders" : "index.expandFolders",
                            language: lang
                        ))
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    SheetDoneButton(preferences: preferences, action: onDismiss)
                }
            }
        }
    }

    @ViewBuilder
    private func rowView(
        _ row: OutlineRow,
        tree: OutlineTree,
        activeAccent: Color,
        isFiltering: Bool
    ) -> some View {
        switch row {
        case .folder(let path, let name, let depth, let fileCount, let containsCurrent, let isExpanded):
            Button {
                guard !isFiltering else { return }
                withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) {
                    if expandedFolders.contains(path) {
                        expandedFolders.remove(path)
                    } else {
                        expandedFolders.insert(path)
                    }
                }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .rotationEffect(.degrees(isExpanded ? 90 : 0))
                        .frame(width: 14)
                    Image(systemName: "folder")
                        .font(.subheadline)
                        .foregroundStyle(containsCurrent ? activeAccent : .secondary)
                    Text(verbatim: name)
                        .font(.subheadline.weight(containsCurrent ? .semibold : .medium))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Spacer(minLength: 6)
                    Text(verbatim: "\(fileCount)")
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                .padding(.leading, CGFloat(10 + min(depth, 5) * 16))
                .padding(.trailing, 12)
                .padding(.vertical, 9)
                .frame(minHeight: 44)
                .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(isFiltering)

        case .file(let item, let depth):
            let isCurrent = item.chapter.id == currentChapterId
            let showFileName = tree.hasFolders && item.fileName != nil && item.fileName != item.chapter.title
            let showPath = !tree.hasFolders && item.path != nil && item.path != item.chapter.title
            let indent: CGFloat = tree.hasFolders ? CGFloat(24 + min(depth, 5) * 16) : 12

            Button {
                onSelect(item.chapter.id, nil)
                onDismiss()
            } label: {
                HStack(spacing: 10) {
                    if tree.hasPaths {
                        Image(systemName: "doc.text")
                            .font(.subheadline)
                            .foregroundStyle(isCurrent ? activeAccent : .secondary)
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(verbatim: item.chapter.title)
                            .font(.body.weight(isCurrent ? .semibold : .regular))
                            .foregroundStyle(isCurrent ? activeAccent : .primary)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                        if showFileName, let fileName = item.fileName {
                            Text(verbatim: fileName)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        } else if showPath, let path = item.path {
                            Text(verbatim: path)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                    }
                    Spacer(minLength: 8)
                    if isCurrent {
                        Image(systemName: "checkmark")
                            .font(.footnote.weight(.bold))
                            .foregroundStyle(activeAccent)
                    }
                }
                .padding(.leading, indent)
                .padding(.trailing, 12)
                .padding(.vertical, 10)
                .frame(minHeight: 44)
                .background(
                    isCurrent ? activeAccent.opacity(preferences.theme.isDark ? 0.18 : 0.12) : Color.clear,
                    in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                )
                .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(isCurrent ? .isSelected : [])

        case .heading(let chapterId, let heading, let depth):
            let baseIndent: CGFloat = tree.hasFolders
                ? CGFloat(38 + min(depth, 5) * 16)
                : (tree.hasPaths ? 32 : 24)
            let extraIndent = CGFloat(max(0, heading.level - 2)) * 12
            Button {
                onSelect(chapterId, heading.blockId)
                onDismiss()
            } label: {
                HStack(spacing: 8) {
                    Circle()
                        .fill(Color.secondary.opacity(0.45))
                        .frame(width: 4, height: 4)
                    Text(verbatim: heading.text)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                        .multilineTextAlignment(.leading)
                    Spacer(minLength: 4)
                }
                .padding(.leading, baseIndent + extraIndent)
                .padding(.trailing, 12)
                .padding(.vertical, 7)
                .frame(minHeight: 44)
                .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            .buttonStyle(.plain)
        }
    }
}

// MARK: - Appearance (`Aa`) Sheet

/// Translucent iOS 26+ Liquid Glass sheet for reading theme, palettes, typography, and page layout.
@available(iOS 26.0, *)
struct IOSAppearanceOptions: View {
    let session: ReaderSession
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize

    private var prefs: IOSPreferences { session.preferences }
    private var viewMode: String {
        if case .reader(let reader) = session.chromeState { return reader.view }
        return prefs.view
    }

    private func label(_ key: String) -> String {
        IOSLocalized.string("appearance." + key, language: prefs.language)
    }

    var body: some View {
        Form {
            Section {
                textSize
                paperPicker
                Picker(label("view"), selection: Binding(
                    get: { viewMode },
                    set: { next in
                        if case .reader = session.chromeState {
                            session.dispatchAction(["type": "setView", "view": next])
                        } else {
                            session.applyPreferences(["view": next])
                        }
                    }
                )) {
                    Text(verbatim: label("view.scroll")).tag("scroll")
                    Text(verbatim: label("view.pages")).tag("pages")
                }
                if viewMode == "pages" {
                    if case .reader(let reader) = session.chromeState {
                        Toggle(isOn: Binding(
                            get: { reader.canSpread && reader.twoPage },
                            set: { _ in session.dispatchAction(["type": "toggleSpread"]) }
                        )) {
                            Text(verbatim: label("twoPage"))
                            if !reader.canSpread { Text(verbatim: label("needsLandscape")) }
                        }
                        .disabled(!reader.canSpread)
                    }
                    option("pageTurnAnimation", \.pageTurnAnimation, ["none", "fade", "slide", "cover"])
                }
            }
            .readerSettingsRows()
            Section {
                fontPicker
                option("lineHeight", \.lineHeight, ["compact", "standard", "relaxed", "loose"])
                option("paragraphSpacing", \.paragraphSpacing, ["tight", "standard", "wide"])
                option("letterSpacing", \.letterSpacing, ["normal", "relaxed", "wide"])
                option("contentWidth", \.contentWidth, ["narrow", "standard", "wide"])
                option("textAlign", \.textAlign, ["start", "justify"])
            } header: {
                HStack {
                    Text(verbatim: label("typography"))
                    Spacer()
                    if !prefs.isDefaultTypography {
                        Button(label("resetTypography")) {
                            session.applyPreferences(IOSPreferences.defaultTypographyDictionary())
                        }
                        .buttonStyle(.glass)
                        .controlSize(.small)
                        .textCase(nil)
                    }
                }
            }
            .readerSettingsRows()
            Section {
                colors(label("accent"), current: prefs.accent.localizedTitle(language: prefs.language)) {
                    ForEach(AccentColorChoice.allCases) { choice in
                        IOSSwatchDot(
                            fill: choice.swatchColor(for: prefs.theme),
                            foreground: choice.swatchForeground(for: prefs.theme),
                            ringColor: prefs.accent.swatchColor(for: prefs.theme),
                            selected: choice == prefs.accent, symbol: choice == .system ? "iphone" : nil,
                            label: choice.localizedTitle(language: prefs.language)
                        ) { session.applyPreferences(["accent": choice.rawValue]) }
                    }
                }
                colors(label("agentColor"), current: prefs.agentColor.localizedTitle(language: prefs.language)) {
                    ForEach(AgentColorChoice.allCases) { choice in
                        IOSSwatchDot(
                            fill: choice.swatchColor(for: prefs.theme, accent: prefs.accent),
                            foreground: choice.swatchForeground(for: prefs.theme, accent: prefs.accent),
                            ringColor: prefs.accent.swatchColor(for: prefs.theme),
                            selected: choice == prefs.agentColor, symbol: choice == .match ? "link" : nil,
                            label: choice.localizedTitle(language: prefs.language)
                        ) { session.applyPreferences(["agentColor": choice.rawValue]) }
                    }
                }
            }
            .readerSettingsRows()
            Section {
                option("insertedBlocks", \.insertedBlockStyle, ["rule", "sheet", "indented"],
                       preference: "insertedBlockStyle", titles: "style")
                option("marginNotes", \.marginNoteStyle, ["rule", "card", "plain"],
                       preference: "marginNoteStyle", titles: "style")
            }
            .readerSettingsRows()
        }
        .pickerStyle(.menu)
        .readerSettingsList()
        .navigationTitle(Text(verbatim: IOSLocalized.string("toolbar.appearance", language: prefs.language)))
        .navigationBarTitleDisplayMode(.inline)
        .containerBackground(.clear, for: .navigation)
        .sensoryFeedback(.selection, trigger: prefs.theme)
        .sensoryFeedback(.selection, trigger: prefs.fontFamily)
        .animation(reduceMotion ? nil : .snappy(duration: 0.2), value: viewMode)
    }

    private var textSize: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading))
                                                 : AnyLayout(HStackLayout())
        return layout {
            Text(verbatim: label("textSize"))
            if !typeSize.isAccessibilitySize { Spacer() }
            HStack(spacing: 4) {
                sizeButton(-1, symbol: "minus", key: "menu.smallerText")
                Text(verbatim: "\(prefs.textSize) px")
                    .font(.body.weight(.medium).monospacedDigit())
                    .frame(minWidth: 58)
                    .contentTransition(reduceMotion ? .identity : .numericText())
                sizeButton(1, symbol: "plus", key: "menu.largerText")
            }
            .padding(.horizontal, 4)
            .glassEffect(.regular, in: .capsule)
        }
        .sensoryFeedback(.selection, trigger: prefs.textSize)
    }

    private func sizeButton(_ step: Int, symbol: String, key: String) -> some View {
        let size = prefs.steppedTextSize(direction: step)
        return Button {
            session.applyPreferences(["textSize": size])
        } label: {
            Image(systemName: symbol)
                .font(.body.weight(.medium))
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(size == prefs.textSize)
        .accessibilityLabel(IOSLocalized.string(key, language: prefs.language))
    }

    private var paperPicker: some View {
        let count = typeSize >= .xxLarge ? 2 : 4
        let glyph = label("fontPreview")
        return LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: count), spacing: 12) {
            ForEach(PaperTheme.allCases) { theme in
                let selected = prefs.theme == theme
                Button {
                    session.applyPreferences(["theme": theme.rawValue])
                } label: {
                    VStack(spacing: 6) {
                        Text(verbatim: glyph)
                            .font(prefs.fontFamily.previewFont(isChinese: glyph != "Aa", size: 21))
                            .foregroundStyle(theme.inkColor)
                            .frame(maxWidth: .infinity, minHeight: 50)
                            .background(theme.paperColor, in: .rect(cornerRadius: 12))
                            .overlay {
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .strokeBorder(selected ? prefs.accent.swatchColor(for: prefs.theme)
                                                          : Color.primary.opacity(0.14),
                                                  lineWidth: selected ? 2.5 : 1)
                            }
                        Text(verbatim: theme.localizedTitle(language: prefs.language))
                            .font(.caption.weight(selected ? .semibold : .regular))
                            .foregroundStyle(selected ? .primary : .secondary)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel([label("paper"), theme.localizedTitle(language: prefs.language)].joined(separator: ", "))
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .padding(.vertical, 4)
    }

    private var fontPicker: some View {
        let chinese = IOSLocalized.isChinese(language: prefs.language)
        return Picker(label("font"), selection: Binding(
            get: { prefs.fontFamily },
            set: { session.applyPreferences(["fontFamily": $0.rawValue]) }
        )) {
            ForEach(ReaderFontChoice.allCases) { font in
                Text(verbatim: font.localizedTitle(language: prefs.language))
                    .font(font.previewFont(isChinese: chinese, size: 17))
                    .tag(font)
            }
        }
        .pickerStyle(.navigationLink)
    }

    private func option(_ key: String, _ path: KeyPath<IOSPreferences, String>, _ options: [String],
                        preference: String? = nil, titles: String? = nil) -> some View {
        Picker(label(key), selection: Binding(
            get: { prefs[keyPath: path] },
            set: { session.applyPreferences([preference ?? key: $0]) }
        )) {
            ForEach(options, id: \.self) { value in
                Text(verbatim: label((titles ?? key) + "." + value)).tag(value)
            }
        }
    }

    private func colors<Content: View>(_ title: String, current: String,
                                       @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            LabeledContent(title) { Text(verbatim: current) }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 0, content: content)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
    }
}

// MARK: - Library Display Options

@available(iOS 26.0, *)
struct IOSLibraryDisplayOptions: View {
    let session: ReaderSession
    @Environment(\.dynamicTypeSize) private var typeSize

    private var prefs: IOSPreferences { session.preferences }

    private func label(_ key: String) -> String {
        IOSLocalized.string("library.display." + key, language: prefs.language)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                selection("layout", \.libraryLayout, preference: "libraryLayout",
                          choices: ["grid", "list"])
                selection("size", \.librarySize, preference: "librarySize",
                          choices: ["small", "medium", "large"])
                Divider()
                let layout = typeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
                    : AnyLayout(HStackLayout())
                layout {
                    Label(label("sort"), systemImage: "arrow.up.arrow.down")
                        .font(.body)
                    if !typeSize.isAccessibilitySize { Spacer() }
                    Picker(label("sort"), selection: Binding(
                        get: { prefs.librarySort },
                        set: { session.applyPreferences(["librarySort": $0]) }
                    )) {
                        ForEach(["recent", "title", "author"], id: \.self) { value in
                            Text(verbatim: label("sort." + value)).tag(value)
                        }
                    }
                    .labelsHidden()
                    .pickerStyle(.menu)
                    .buttonStyle(.glass)
                    .controlSize(.large)
                }
            }
            .padding(.horizontal, 24)
            .padding(.top, 12)
            .padding(.bottom, 20)
        }
        .scrollBounceBehavior(.basedOnSize)
        .liquidGlassScrollEdge()
        .navigationTitle(Text(verbatim: IOSLocalized.string("toolbar.display", language: prefs.language)))
        .navigationBarTitleDisplayMode(.inline)
        .containerBackground(.clear, for: .navigation)
        .sensoryFeedback(.selection, trigger: prefs.libraryLayout)
        .sensoryFeedback(.selection, trigger: prefs.librarySize)
        .sensoryFeedback(.selection, trigger: prefs.librarySort)
    }

    private func selection(_ key: String, _ path: KeyPath<IOSPreferences, String>,
                           preference: String, choices: [String]) -> some View {
        let picker = Picker(label(key), selection: Binding(
            get: { prefs[keyPath: path] },
            set: { session.applyPreferences([preference: $0]) }
        )) {
            ForEach(choices, id: \.self) { value in
                Text(verbatim: label(key + "." + value)).tag(value)
            }
        }
        return VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: label(key))
                .font(.subheadline.weight(.medium))
                .accessibilityHidden(true)
            if typeSize.isAccessibilitySize {
                picker.labelsHidden().pickerStyle(.menu).buttonStyle(.glass).controlSize(.large)
            } else {
                picker.labelsHidden().pickerStyle(.segmented)
            }
        }
    }
}

// MARK: - Swatch Dot

private struct IOSSwatchDot: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let fill: Color
    let foreground: Color
    let ringColor: Color
    let selected: Bool
    let symbol: String?
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            ZStack {
                Circle()
                    .fill(fill)
                    .frame(width: 28, height: 28)
                    .overlay(
                        Circle()
                            .strokeBorder(Color.primary.opacity(0.18), lineWidth: 1)
                    )
                if selected {
                    Image(systemName: "checkmark")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(foreground)
                } else if let symbol {
                    Image(systemName: symbol)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(foreground)
                }
            }
            .padding(2.5)
            .overlay(
                Circle()
                    .strokeBorder(selected ? ringColor : Color.clear, lineWidth: 2)
            )
            .scaleEffect(selected && !reduceMotion ? 1.05 : 1.0)
            .animation(reduceMotion ? nil : .snappy(duration: 0.18), value: selected)
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .sensoryFeedback(.selection, trigger: selected) { _, newValue in newValue }
    }
}
