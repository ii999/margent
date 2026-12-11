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
                if chapters.count > 4 || tree.hasPaths {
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
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(IOSLocalized.string("action.dismiss", language: lang))
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .background(
                        Color.primary.opacity(preferences.theme.isDark ? 0.10 : 0.06),
                        in: Capsule(style: .continuous)
                    )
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
                                }
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.bottom, 24)
                    }
                    .liquidGlassScrollEdge(.vertical)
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
                    Button(IOSLocalized.string("action.done", language: lang), action: onDismiss)
                }
            }
        }
        .environment(\.colorScheme, preferences.theme.colorScheme)
        .tint(preferences.accent.swiftUIColor(for: preferences.theme))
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
                .padding(.leading, CGFloat(10 + depth * 16))
                .padding(.trailing, 12)
                .padding(.vertical, 9)
                .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)

        case .file(let item, let depth):
            let isCurrent = item.chapter.id == currentChapterId
            let showFileName = tree.hasFolders && item.fileName != nil && item.fileName != item.chapter.title
            let showPath = !tree.hasFolders && item.path != nil && item.path != item.chapter.title
            let indent: CGFloat = tree.hasFolders ? CGFloat(24 + depth * 16) : 12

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
                .background(
                    isCurrent ? activeAccent.opacity(preferences.theme.isDark ? 0.18 : 0.12) : Color.clear,
                    in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                )
                .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
            .id("file:\(item.chapter.id)")

        case .heading(let chapterId, let heading, let depth):
            let baseIndent: CGFloat = tree.hasFolders
                ? CGFloat(38 + depth * 16)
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
                        .lineLimit(1)
                    Spacer(minLength: 4)
                }
                .padding(.leading, baseIndent + extraIndent)
                .padding(.trailing, 12)
                .padding(.vertical, 7)
                .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            .buttonStyle(.plain)
        }
    }
}

// MARK: - Appearance (`Aa`) Sheet

/// Translucent iOS 26+ Liquid Glass sheet for reading theme, palettes, typography, and page layout.
@available(iOS 26.0, *)
struct IOSAppearanceSheet: View {
    let session: ReaderSession
    let activeView: String
    let onDismiss: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let prefs = session.preferences
        let lang = prefs.language
        let activeAccent = prefs.accent.swatchColor(for: prefs.theme)
        let minSize = IOSPreferences.textSizeSteps.first ?? 14
        let maxSize = IOSPreferences.textSizeSteps.last ?? 32
        let previewGlyph = IOSLocalized.string("appearance.fontPreview", language: lang)
        let isChinese = previewGlyph != "Aa"
        let currentView = activeView == "pages" ? "pages" : "scroll"

        NavigationStack {
            ScrollView(.vertical) {
                VStack(alignment: .leading, spacing: 16) {
                    // Paper theme & color palettes
                    insetCard(theme: prefs.theme) {
                        VStack(alignment: .leading, spacing: 14) {
                            sectionLabel(IOSLocalized.string("appearance.paper", language: lang))

                            HStack(spacing: 8) {
                                ForEach(PaperTheme.allCases) { option in
                                    let selected = prefs.theme == option
                                    Button {
                                        session.applyPreferences(["theme": option.rawValue])
                                    } label: {
                                        VStack(spacing: 6) {
                                            ZStack {
                                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                                    .fill(option.paperColor)
                                                    .frame(height: 46)
                                                    .overlay(
                                                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                                                            .strokeBorder(
                                                                selected ? activeAccent : Color.primary.opacity(0.16),
                                                                lineWidth: selected ? 2 : 1
                                                            )
                                                    )
                                                Text(verbatim: "Aa")
                                                    .font(.system(size: 16, weight: .semibold, design: .serif))
                                                    .foregroundStyle(option.inkColor)
                                            }
                                            Text(verbatim: option.localizedTitle(language: lang))
                                                .font(.caption.weight(selected ? .semibold : .regular))
                                                .foregroundStyle(selected ? .primary : .secondary)
                                                .lineLimit(1)
                                        }
                                        .frame(maxWidth: .infinity)
                                        .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .sensoryFeedback(.selection, trigger: selected)
                                }
                            }

                            Divider()

                            VStack(alignment: .leading, spacing: 8) {
                                HStack {
                                    sectionLabel(IOSLocalized.string("appearance.accent", language: lang))
                                    Spacer()
                                    Text(verbatim: prefs.accent.localizedTitle(language: lang))
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                ScrollView(.horizontal, showsIndicators: false) {
                                    HStack(spacing: 12) {
                                        ForEach(AccentColorChoice.allCases) { option in
                                            IOSSwatchDot(
                                                fill: option.swatchColor(for: prefs.theme),
                                                foreground: option.swatchForeground(for: prefs.theme),
                                                ringColor: activeAccent,
                                                selected: option == prefs.accent,
                                                symbol: option == .system ? "iphone" : nil,
                                                label: option.localizedTitle(language: lang)
                                            ) {
                                                session.applyPreferences(["accent": option.rawValue])
                                            }
                                        }
                                    }
                                    .padding(.vertical, 4)
                                    .padding(.horizontal, 4)
                                }
                            }

                            VStack(alignment: .leading, spacing: 8) {
                                HStack {
                                    sectionLabel(IOSLocalized.string("appearance.agentColor", language: lang))
                                    Spacer()
                                    Text(verbatim: prefs.agentColor.localizedTitle(language: lang))
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                }
                                ScrollView(.horizontal, showsIndicators: false) {
                                    HStack(spacing: 12) {
                                        ForEach(AgentColorChoice.allCases) { option in
                                            IOSSwatchDot(
                                                fill: option.swatchColor(for: prefs.theme, accent: prefs.accent),
                                                foreground: option.swatchForeground(for: prefs.theme, accent: prefs.accent),
                                                ringColor: activeAccent,
                                                selected: option == prefs.agentColor,
                                                symbol: option == .match ? "link" : nil,
                                                label: option.localizedTitle(language: lang)
                                            ) {
                                                session.applyPreferences(["agentColor": option.rawValue])
                                            }
                                        }
                                    }
                                    .padding(.vertical, 4)
                                    .padding(.horizontal, 4)
                                }
                            }
                        }
                    }

                    // Reading mode & page turn animation
                    insetCard(theme: prefs.theme) {
                        VStack(alignment: .leading, spacing: 14) {
                            VStack(alignment: .leading, spacing: 6) {
                                sectionLabel(IOSLocalized.string("appearance.view", language: lang))
                                Picker("", selection: Binding(
                                    get: { currentView },
                                    set: { next in
                                        // The web core decides whether this changes the book-wide
                                        // preference or only the open document's view.
                                        session.dispatchAction(["type": "setView", "view": next])
                                    }
                                )) {
                                    Text(verbatim: IOSLocalized.string("appearance.view.scroll", language: lang))
                                        .tag("scroll")
                                    Text(verbatim: IOSLocalized.string("appearance.view.pages", language: lang))
                                        .tag("pages")
                                }
                                .labelsHidden()
                                .pickerStyle(.segmented)
                            }

                            if currentView == "pages" {
                                VStack(alignment: .leading, spacing: 6) {
                                    sectionLabel(IOSLocalized.string("appearance.pageTurnAnimation", language: lang))
                                    Picker("", selection: Binding(
                                        get: { prefs.pageTurnAnimation },
                                        set: { next in
                                            session.applyPreferences(["pageTurnAnimation": next])
                                        }
                                    )) {
                                        Text(verbatim: IOSLocalized.string("appearance.pageTurnAnimation.none", language: lang))
                                            .tag("none")
                                        Text(verbatim: IOSLocalized.string("appearance.pageTurnAnimation.fade", language: lang))
                                            .tag("fade")
                                        Text(verbatim: IOSLocalized.string("appearance.pageTurnAnimation.slide", language: lang))
                                            .tag("slide")
                                        Text(verbatim: IOSLocalized.string("appearance.pageTurnAnimation.cover", language: lang))
                                            .tag("cover")
                                    }
                                    .labelsHidden()
                                    .pickerStyle(.segmented)
                                }
                                .transition(.opacity.combined(with: .move(edge: .top)))
                            }
                        }
                        .animation(reduceMotion ? nil : .snappy(duration: 0.2), value: currentView)
                    }

                    // Typography & spacing
                    insetCard(theme: prefs.theme) {
                        VStack(alignment: .leading, spacing: 14) {
                            HStack {
                                sectionLabel(IOSLocalized.string("appearance.typography", language: lang))
                                Spacer()
                                if !prefs.isDefaultTypography {
                                    Button {
                                        withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) {
                                            session.applyPreferences(IOSPreferences.defaultTypographyDictionary())
                                        }
                                    } label: {
                                        Label(
                                            IOSLocalized.string("appearance.resetTypography", language: lang),
                                            systemImage: "arrow.counterclockwise"
                                        )
                                        .font(.caption.weight(.medium))
                                    }
                                    .buttonStyle(.glass)
                                    .buttonBorderShape(.capsule)
                                    .controlSize(.small)
                                }
                            }

                            VStack(alignment: .leading, spacing: 8) {
                                sectionLabel(IOSLocalized.string("appearance.font", language: lang))
                                HStack(spacing: 6) {
                                    ForEach(ReaderFontChoice.allCases) { option in
                                        let isSelected = option == prefs.fontFamily
                                        Button {
                                            session.applyPreferences(["fontFamily": option.rawValue])
                                        } label: {
                                            VStack(spacing: 4) {
                                                Text(verbatim: previewGlyph)
                                                    .font(option.previewFont(isChinese: isChinese, size: 16))
                                                    .foregroundStyle(isSelected ? .primary : .secondary)
                                                Text(verbatim: option.localizedTitle(language: lang))
                                                    .font(.caption2.weight(isSelected ? .semibold : .regular))
                                                    .foregroundStyle(isSelected ? .primary : .secondary)
                                                    .lineLimit(1)
                                            }
                                            .frame(maxWidth: .infinity)
                                            .padding(.vertical, 8)
                                            .padding(.horizontal, 2)
                                            .background(
                                                isSelected ? activeAccent.opacity(0.15) : Color.primary.opacity(0.04),
                                                in: RoundedRectangle(cornerRadius: 11, style: .continuous)
                                            )
                                            .overlay(
                                                RoundedRectangle(cornerRadius: 11, style: .continuous)
                                                    .strokeBorder(
                                                        isSelected ? activeAccent : Color.primary.opacity(0.10),
                                                        lineWidth: isSelected ? 1.5 : 1
                                                    )
                                            )
                                            .contentShape(Rectangle())
                                        }
                                        .buttonStyle(.plain)
                                        .sensoryFeedback(.selection, trigger: isSelected)
                                    }
                                }
                            }

                            HStack {
                                sectionLabel(IOSLocalized.string("appearance.textSize", language: lang))
                                Spacer()
                                GlassEffectContainer(spacing: 8) {
                                    HStack(spacing: 8) {
                                        Button {
                                            let next = prefs.steppedTextSize(direction: -1)
                                            session.applyPreferences(["textSize": next])
                                        } label: {
                                            Text(verbatim: "A−")
                                                .font(.subheadline.weight(.semibold))
                                                .frame(width: 34, height: 26)
                                        }
                                        .buttonStyle(.glass)
                                        .buttonBorderShape(.capsule)
                                        .disabled(prefs.textSize <= minSize)
                                        .accessibilityLabel(IOSLocalized.string("menu.smallerText", language: lang))

                                        Text(verbatim: "\(prefs.textSize) px")
                                            .font(.subheadline.weight(.medium).monospacedDigit())
                                            .frame(minWidth: 52)
                                            .multilineTextAlignment(.center)
                                            .contentTransition(.numericText())

                                        Button {
                                            let next = prefs.steppedTextSize(direction: 1)
                                            session.applyPreferences(["textSize": next])
                                        } label: {
                                            Text(verbatim: "A+")
                                                .font(.subheadline.weight(.semibold))
                                                .frame(width: 34, height: 26)
                                        }
                                        .buttonStyle(.glass)
                                        .buttonBorderShape(.capsule)
                                        .disabled(prefs.textSize >= maxSize)
                                        .accessibilityLabel(IOSLocalized.string("menu.largerText", language: lang))
                                    }
                                }
                            }
                            .sensoryFeedback(.impact(weight: .light), trigger: prefs.textSize)

                            segmentedRow(
                                title: IOSLocalized.string("appearance.lineHeight", language: lang),
                                selection: Binding(
                                    get: { prefs.lineHeight },
                                    set: { session.applyPreferences(["lineHeight": $0]) }
                                ),
                                options: [
                                    ("compact", IOSLocalized.string("appearance.lineHeight.compact", language: lang)),
                                    ("standard", IOSLocalized.string("appearance.lineHeight.standard", language: lang)),
                                    ("relaxed", IOSLocalized.string("appearance.lineHeight.relaxed", language: lang)),
                                    ("loose", IOSLocalized.string("appearance.lineHeight.loose", language: lang)),
                                ]
                            )

                            segmentedRow(
                                title: IOSLocalized.string("appearance.paragraphSpacing", language: lang),
                                selection: Binding(
                                    get: { prefs.paragraphSpacing },
                                    set: { session.applyPreferences(["paragraphSpacing": $0]) }
                                ),
                                options: [
                                    ("tight", IOSLocalized.string("appearance.paragraphSpacing.tight", language: lang)),
                                    ("standard", IOSLocalized.string("appearance.paragraphSpacing.standard", language: lang)),
                                    ("wide", IOSLocalized.string("appearance.paragraphSpacing.wide", language: lang)),
                                ]
                            )

                            segmentedRow(
                                title: IOSLocalized.string("appearance.letterSpacing", language: lang),
                                selection: Binding(
                                    get: { prefs.letterSpacing },
                                    set: { session.applyPreferences(["letterSpacing": $0]) }
                                ),
                                options: [
                                    ("normal", IOSLocalized.string("appearance.letterSpacing.normal", language: lang)),
                                    ("relaxed", IOSLocalized.string("appearance.letterSpacing.relaxed", language: lang)),
                                    ("wide", IOSLocalized.string("appearance.letterSpacing.wide", language: lang)),
                                ]
                            )

                            segmentedRow(
                                title: IOSLocalized.string("appearance.contentWidth", language: lang),
                                selection: Binding(
                                    get: { prefs.contentWidth },
                                    set: { session.applyPreferences(["contentWidth": $0]) }
                                ),
                                options: [
                                    ("narrow", IOSLocalized.string("appearance.contentWidth.narrow", language: lang)),
                                    ("standard", IOSLocalized.string("appearance.contentWidth.standard", language: lang)),
                                    ("wide", IOSLocalized.string("appearance.contentWidth.wide", language: lang)),
                                ]
                            )

                            segmentedRow(
                                title: IOSLocalized.string("appearance.textAlign", language: lang),
                                selection: Binding(
                                    get: { prefs.textAlign },
                                    set: { session.applyPreferences(["textAlign": $0]) }
                                ),
                                options: [
                                    ("start", IOSLocalized.string("appearance.textAlign.start", language: lang)),
                                    ("justify", IOSLocalized.string("appearance.textAlign.justify", language: lang)),
                                ]
                            )
                        }
                    }

                    // Annotation & inserted block styles
                    insetCard(theme: prefs.theme) {
                        VStack(alignment: .leading, spacing: 14) {
                            segmentedRow(
                                title: IOSLocalized.string("appearance.insertedBlocks", language: lang),
                                selection: Binding(
                                    get: { prefs.insertedBlockStyle },
                                    set: { session.applyPreferences(["insertedBlockStyle": $0]) }
                                ),
                                options: [
                                    ("rule", IOSLocalized.string("appearance.style.rule", language: lang)),
                                    ("sheet", IOSLocalized.string("appearance.style.sheet", language: lang)),
                                    ("indented", IOSLocalized.string("appearance.style.indented", language: lang)),
                                ]
                            )

                            segmentedRow(
                                title: IOSLocalized.string("appearance.marginNotes", language: lang),
                                selection: Binding(
                                    get: { prefs.marginNoteStyle },
                                    set: { session.applyPreferences(["marginNoteStyle": $0]) }
                                ),
                                options: [
                                    ("rule", IOSLocalized.string("appearance.style.rule", language: lang)),
                                    ("card", IOSLocalized.string("appearance.style.card", language: lang)),
                                    ("plain", IOSLocalized.string("appearance.style.plain", language: lang)),
                                ]
                            )
                        }
                    }
                }
                .padding(.top, 8)
                .padding(.horizontal, 16)
                .padding(.bottom, 28)
            }
            .liquidGlassScrollEdge(.vertical)
            .navigationTitle(Text(verbatim: IOSLocalized.string("toolbar.appearance", language: lang)))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(IOSLocalized.string("action.done", language: lang), action: onDismiss)
                }
            }
        }
        .environment(\.colorScheme, prefs.theme.colorScheme)
        .tint(prefs.accent.swiftUIColor(for: prefs.theme))
    }

    private func sectionLabel(_ title: String) -> some View {
        Text(verbatim: title)
            .font(.footnote.weight(.medium))
            .foregroundStyle(.secondary)
    }

    private func segmentedRow(
        title: String,
        selection: Binding<String>,
        options: [(tag: String, label: String)]
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            sectionLabel(title)
            Picker("", selection: selection) {
                ForEach(options, id: \.tag) { option in
                    Text(verbatim: option.label).tag(option.tag)
                }
            }
            .labelsHidden()
            .pickerStyle(.segmented)
        }
    }

    private func insetCard<Content: View>(
        theme: PaperTheme,
        @ViewBuilder content: () -> Content
    ) -> some View {
        content()
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                Color.primary.opacity(theme.isDark ? 0.09 : 0.045),
                in: RoundedRectangle(cornerRadius: 18, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(Color.primary.opacity(theme.isDark ? 0.14 : 0.08), lineWidth: 1)
            )
    }
}

// MARK: - Library Display Options Sheet

/// Translucent iOS 26+ Liquid Glass sheet for library layout, card size, and sort order.
@available(iOS 26.0, *)
struct IOSLibraryDisplaySheet: View {
    let session: ReaderSession
    let onDismiss: () -> Void

    var body: some View {
        let prefs = session.preferences
        let lang = prefs.language

        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 14) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(verbatim: IOSLocalized.string("library.display.layout", language: lang))
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(.secondary)
                        Picker("", selection: Binding(
                            get: { prefs.libraryLayout },
                            set: { session.applyPreferences(["libraryLayout": $0]) }
                        )) {
                            Text(verbatim: IOSLocalized.string("library.display.layout.grid", language: lang))
                                .tag("grid")
                            Text(verbatim: IOSLocalized.string("library.display.layout.list", language: lang))
                                .tag("list")
                        }
                        .labelsHidden()
                        .pickerStyle(.segmented)
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        Text(verbatim: IOSLocalized.string("library.display.size", language: lang))
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(.secondary)
                        Picker("", selection: Binding(
                            get: { prefs.librarySize },
                            set: { session.applyPreferences(["librarySize": $0]) }
                        )) {
                            Text(verbatim: IOSLocalized.string("library.display.size.small", language: lang))
                                .tag("small")
                            Text(verbatim: IOSLocalized.string("library.display.size.medium", language: lang))
                                .tag("medium")
                            Text(verbatim: IOSLocalized.string("library.display.size.large", language: lang))
                                .tag("large")
                        }
                        .labelsHidden()
                        .pickerStyle(.segmented)
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        Text(verbatim: IOSLocalized.string("library.display.sort", language: lang))
                            .font(.footnote.weight(.medium))
                            .foregroundStyle(.secondary)
                        Picker("", selection: Binding(
                            get: { prefs.librarySort },
                            set: { session.applyPreferences(["librarySort": $0]) }
                        )) {
                            Text(verbatim: IOSLocalized.string("library.display.sort.recent", language: lang))
                                .tag("recent")
                            Text(verbatim: IOSLocalized.string("library.display.sort.title", language: lang))
                                .tag("title")
                            Text(verbatim: IOSLocalized.string("library.display.sort.author", language: lang))
                                .tag("author")
                        }
                        .labelsHidden()
                        .pickerStyle(.segmented)
                    }
                }
                .padding(16)
                .background(
                    Color.primary.opacity(prefs.theme.isDark ? 0.09 : 0.045),
                    in: RoundedRectangle(cornerRadius: 18, style: .continuous)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 18, style: .continuous)
                        .strokeBorder(Color.primary.opacity(prefs.theme.isDark ? 0.14 : 0.08), lineWidth: 1)
                )

                Spacer(minLength: 0)
            }
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .navigationTitle(Text(verbatim: IOSLocalized.string("toolbar.display", language: lang)))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(IOSLocalized.string("action.done", language: lang), action: onDismiss)
                }
            }
        }
        .environment(\.colorScheme, prefs.theme.colorScheme)
        .tint(prefs.accent.swiftUIColor(for: prefs.theme))
    }
}

// MARK: - Swatch Dot

private struct IOSSwatchDot: View {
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
            .scaleEffect(selected ? 1.05 : 1.0)
            .animation(.snappy(duration: 0.18), value: selected)
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .sensoryFeedback(.selection, trigger: selected)
    }
}
