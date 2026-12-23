import SwiftUI

/// Shared popover dimensions keeping reader popovers visually balanced across window sizes.
enum ReaderPopoverLayout {
    static let chapterWidth: CGFloat = 412
    static let fileSetWidth: CGFloat = 460
    static let chapterMaxListHeight: CGFloat = 540
    static let fileSetMaxListHeight: CGFloat = 600
    /// Combined header, filter field, spacing, and outer padding around the Index scroll list.
    static let indexChromeHeight: CGFloat = 90
    static let appearanceMaxHeight: CGFloat = chapterMaxListHeight + indexChromeHeight

    static func availableIndexListHeight(forWindowHeight windowHeight: CGFloat) -> CGFloat {
        max(280, windowHeight - 200)
    }

    static func appearanceHeight(forWindowHeight windowHeight: CGFloat) -> CGFloat {
        min(
            appearanceMaxHeight,
            availableIndexListHeight(forWindowHeight: windowHeight) + indexChromeHeight
        )
    }
}

/// Observable state backing the native Index (table of contents / file tree) `NSPopover`.
@Observable
final class IndexPopoverModel {
    var chapters: [ChromeChapter] = []
    var currentChapterId: String?
    var isFileSet: Bool = false
    var query: String = ""
    var expandedFolders: Set<String> = []
    var openRevision: Int = 0
    var availableListHeight: CGFloat = 600
    var theme: PaperTheme = .current
    var accent: AccentColorChoice = .current
    var languageRevision: Int = 0
    var onSelect: ((_ chapterId: String, _ blockId: String?) -> Void)?

    func syncAppearance(theme: PaperTheme, accent: AccentColorChoice) {
        self.theme = theme
        self.accent = accent
    }

    func prepareToShow(availableListHeight: CGFloat? = nil) {
        if let availableListHeight {
            self.availableListHeight = availableListHeight
        }
        query = ""
        let tree = OutlineTreeBuilder.build(
            chapters: chapters,
            currentChapterId: currentChapterId,
            query: ""
        )
        expandedFolders = OutlineTreeBuilder.defaultExpandedFolders(for: tree, totalFiles: chapters.count)
        openRevision += 1
    }
}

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

/// Native macOS `NSPopover` content for document navigation and folder-grouped Markdown file
/// selection. Leaves its background transparent so macOS 26/27 Liquid Glass popover refraction
/// applies automatically with zero nested glass.
struct IndexPopoverView: View {
    @Bindable var model: IndexPopoverModel
    @FocusState private var searchFocused: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let _ = model.languageRevision
        let isFiltering = !model.query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let fullTree = OutlineTreeBuilder.build(
            chapters: model.chapters,
            currentChapterId: model.currentChapterId,
            query: ""
        )
        let tree = isFiltering
            ? OutlineTreeBuilder.build(
                chapters: model.chapters,
                currentChapterId: model.currentChapterId,
                query: model.query
            )
            : fullTree
        let fullRows = OutlineTreeBuilder.flatten(
            nodes: fullTree.nodes,
            currentChapterId: model.currentChapterId,
            expandedFolders: model.expandedFolders,
            isFiltering: false
        )
        let rows = isFiltering
            ? OutlineTreeBuilder.flatten(
                nodes: tree.nodes,
                currentChapterId: model.currentChapterId,
                expandedFolders: model.expandedFolders,
                isFiltering: true
            )
            : fullRows
        let fileMode = model.isFileSet || fullTree.hasPaths
        let maxListHeight = min(
            fileMode ? ReaderPopoverLayout.fileSetMaxListHeight : ReaderPopoverLayout.chapterMaxListHeight,
            model.availableListHeight
        )
        let listHeight = preferredListHeight(
            fullTree: fullTree,
            fullRows: fullRows,
            fileMode: fileMode,
            maxHeight: maxListHeight
        )
        let allExpanded = !fullTree.allFolderPaths.isEmpty
            && fullTree.allFolderPaths.allSatisfy { model.expandedFolders.contains($0) }
        let activeAccent = model.accent.swatchColor(for: model.theme)

        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Text(verbatim: Localized.string(fileMode ? "index.files" : "toolbar.contents"))
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(.secondary)
                Spacer(minLength: 4)
                if fullTree.hasFolders && !isFiltering {
                    Button {
                        withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) {
                            model.expandedFolders = allExpanded ? [] : Set(fullTree.allFolderPaths)
                        }
                    } label: {
                        Image(systemName: allExpanded
                            ? "rectangle.compress.vertical"
                            : "rectangle.expand.vertical")
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                            .frame(width: 22, height: 22)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help(Localized.string(allExpanded ? "index.collapseFolders" : "index.expandFolders"))
                    .accessibilityLabel(Localized.string(allExpanded ? "index.collapseFolders" : "index.expandFolders"))
                }
                Text(verbatim: isFiltering
                    ? "\(tree.matchedFiles) / \(model.chapters.count)"
                    : "\(model.chapters.count)")
                    .font(.system(size: 11.5).monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            .padding(.horizontal, 2)

            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(.secondary)
                    .font(.system(size: 12))
                TextField(
                    Localized.string(fileMode ? "index.filesFilterPlaceholder" : "index.filterPlaceholder"),
                    text: $model.query
                )
                .textFieldStyle(.plain)
                .focused($searchFocused)
                .onSubmit {
                    guard isFiltering else { return }
                    let needle = model.query.trimmingCharacters(in: .whitespacesAndNewlines)
                    for case .file(let item, _) in rows {
                        let chapterMatches = item.chapter.title.localizedCaseInsensitiveContains(needle)
                            || item.path?.localizedCaseInsensitiveContains(needle) == true
                        model.onSelect?(item.chapter.id, chapterMatches ? nil : item.headings.first?.blockId)
                        break
                    }
                }
                .font(.system(size: 13))
                if !model.query.isEmpty {
                    Button {
                        model.query = ""
                        searchFocused = true
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(.secondary)
                            .font(.system(size: 12))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Localized.string("action.clear"))
                }
            }
            .padding(.horizontal, 11)
            .padding(.vertical, 6)
            .background(.quaternary.opacity(0.55), in: Capsule(style: .continuous))
            .onChange(of: model.openRevision, initial: true) { searchFocused = true }

            if rows.isEmpty {
                ContentUnavailableView {
                    Label(
                        Localized.string(fileMode ? "index.filesEmpty" : "index.empty"),
                        systemImage: fileMode ? "folder" : "list.bullet"
                    )
                    .font(.subheadline)
                }
                .frame(maxWidth: .infinity, minHeight: listHeight, maxHeight: listHeight)
            } else {
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 2) {
                            ForEach(rows) { row in
                                rowView(
                                    row,
                                    fileMode: fileMode,
                                    hasFolders: tree.hasFolders,
                                    isFiltering: isFiltering,
                                    activeAccent: activeAccent
                                )
                                .id(row.id)
                            }
                        }
                        .padding(.vertical, 2)
                    }
                    .scrollIndicators(.never)
                    .liquidGlassScrollEdge(.vertical)
                    .slimAutoHideScrollbar(
                        resetTrigger: model.openRevision,
                        trailingInset: 2,
                        verticalInset: 4
                    )
                    .frame(height: listHeight)
                    .onChange(of: model.query, initial: true) {
                        if isFiltering, let first = rows.first {
                            proxy.scrollTo(first.id, anchor: .top)
                        } else {
                            scrollToCurrent(proxy: proxy)
                        }
                    }
                    .onChange(of: model.openRevision) {
                        scrollToCurrent(proxy: proxy)
                    }
                }
            }
        }
        .padding(14)
        .frame(width: fileMode ? ReaderPopoverLayout.fileSetWidth : ReaderPopoverLayout.chapterWidth)
        .tint(model.accent.swiftUIColor(for: model.theme))
    }

    private func preferredListHeight(
        fullTree: OutlineTree,
        fullRows: [OutlineRow],
        fileMode: Bool,
        maxHeight: CGFloat
    ) -> CGFloat {
        let estimatedRows: CGFloat
        if fullTree.hasFolders {
            let visibleHeight = estimateRowsHeight(fullRows)
            let treeHeight = CGFloat(fullTree.allFolderPaths.count) * 30
                + CGFloat(fullTree.matchedFiles) * 38
                + 8
            estimatedRows = max(visibleHeight, treeHeight)
        } else {
            estimatedRows = estimateRowsHeight(fullRows)
        }
        guard estimatedRows > 0 else { return min(maxHeight, 200) }
        let minHeight: CGFloat = fileMode ? 116 : 86
        return min(maxHeight, max(minHeight, estimatedRows))
    }

    private func estimateRowsHeight(_ rows: [OutlineRow]) -> CGFloat {
        guard !rows.isEmpty else { return 0 }
        var total: CGFloat = 8
        for row in rows {
            switch row {
            case .folder:
                total += 30
            case .file(let item, _):
                let hasSubtitle = item.path != nil
                    && item.fileName != nil
                    && item.fileName != item.chapter.title
                total += (hasSubtitle || item.chapter.title.count > 26) ? 48 : 34
            case .heading(_, let heading, _):
                total += heading.text.count > 30 ? 40 : 26
            }
        }
        return total
    }

    private func scrollToCurrent(proxy: ScrollViewProxy) {
        guard let currentId = model.currentChapterId else { return }
        DispatchQueue.main.async {
            proxy.scrollTo("file:\(currentId)", anchor: .center)
        }
    }

    @ViewBuilder
    private func rowView(
        _ row: OutlineRow,
        fileMode: Bool,
        hasFolders: Bool,
        isFiltering: Bool,
        activeAccent: Color
    ) -> some View {
        switch row {
        case .folder(let path, let name, let depth, let fileCount, let containsCurrent, let isExpanded):
            Button {
                withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) {
                    if model.expandedFolders.contains(path) {
                        model.expandedFolders.remove(path)
                    } else {
                        model.expandedFolders.insert(path)
                    }
                }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 12)
                        .rotationEffect(.degrees(isExpanded ? 90 : 0))
                    Image(systemName: isExpanded ? "folder.fill" : "folder")
                        .font(.system(size: 12))
                        .foregroundStyle(.secondary)
                    Text(verbatim: name)
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(containsCurrent && !isExpanded ? Color.primary : Color.secondary)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    if containsCurrent && !isExpanded {
                        Circle()
                            .fill(activeAccent)
                            .frame(width: 6, height: 6)
                    }
                    Text(verbatim: "\(fileCount)")
                        .font(.system(size: 11).monospacedDigit())
                        .foregroundStyle(.tertiary)
                }
                .padding(.leading, CGFloat(6 + min(depth, 8) * 14))
                .padding(.trailing, 8)
                .padding(.vertical, 5)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(isFiltering)
            .help(path)

        case .file(let item, let depth):
            let isCurrent = item.chapter.id == model.currentChapterId
            let showPathHint = item.path != nil && (
                isFiltering || (!hasFolders && item.fileName != nil && item.fileName != item.chapter.title)
            )
            let pathHint = isFiltering ? item.path : item.fileName
            Button {
                model.onSelect?(item.chapter.id, nil)
            } label: {
                HStack(spacing: 7) {
                    if fileMode {
                        Image(systemName: "doc.text")
                            .font(.system(size: 12))
                            .foregroundStyle(isCurrent ? activeAccent : Color.secondary)
                            .frame(width: 14)
                    }
                    VStack(alignment: .leading, spacing: 1) {
                        Text(verbatim: item.chapter.title)
                            .font(.system(size: 13, weight: isCurrent ? .semibold : .regular))
                            .foregroundStyle(isCurrent ? activeAccent : Color.primary)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                        if showPathHint, let pathHint {
                            Text(verbatim: pathHint)
                                .font(.system(size: 11))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                    }
                    Spacer(minLength: 4)
                    if isCurrent {
                        Circle()
                            .fill(activeAccent)
                            .frame(width: 6, height: 6)
                    }
                }
                .padding(.leading, CGFloat(8 + min(depth, 8) * 14))
                .padding(.trailing, 8)
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    isCurrent ? activeAccent.opacity(0.12) : Color.clear,
                    in: RoundedRectangle(cornerRadius: 7, style: .continuous)
                )
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(isCurrent ? .isSelected : [])
            .help(item.path ?? item.chapter.title)

        case .heading(let chapterId, let heading, let depth):
            Button {
                model.onSelect?(chapterId, heading.blockId)
            } label: {
                Text(verbatim: heading.text)
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                    .padding(.leading, CGFloat(18 + min(depth, 8) * 14 + (heading.level >= 3 ? 10 : 0)))
                    .padding(.trailing, 8)
                    .padding(.vertical, 4)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }
}

/// Observable state backing the native `Aa` Appearance `NSPopover`.
@Observable
final class AppearancePopoverModel {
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
    var view: String = DevicePreferences.view
    var canSpread = false
    var twoPage = false
    var pageTurnAnimation: String = DevicePreferences.pageTurnAnimation
    var insertedBlockStyle: String = DevicePreferences.insertedBlockStyle
    var marginNoteStyle: String = DevicePreferences.marginNoteStyle
    var availablePopoverHeight: CGFloat = ReaderPopoverLayout.appearanceMaxHeight
    var openRevision: Int = 0
    var languageRevision: Int = 0

    var onApply: (([String: Any]) -> Void)?
    var onSetView: ((String) -> Void)?

    var isDefaultTypography: Bool {
        fontFamily == .serif
            && textSize == DevicePreferences.defaultTextSize
            && lineHeight == "standard"
            && paragraphSpacing == "standard"
            && letterSpacing == "normal"
            && contentWidth == "standard"
            && textAlign == "start"
    }

    func prepareToShow(view activeView: String? = nil, availablePopoverHeight: CGFloat? = nil) {
        if let availablePopoverHeight {
            self.availablePopoverHeight = availablePopoverHeight
        }
        syncFromPreferences(view: activeView)
        openRevision += 1
    }

    func syncFromPreferences(view activeView: String? = nil) {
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
        view = activeView ?? DevicePreferences.view
        pageTurnAnimation = DevicePreferences.pageTurnAnimation
        insertedBlockStyle = DevicePreferences.insertedBlockStyle
        marginNoteStyle = DevicePreferences.marginNoteStyle
    }
}

/// Native macOS `NSPopover` content for paper theme, interface accent color, agent annotation
/// color, reading typeface and spacing controls, view form, and inline patch styles.
struct AppearancePopoverView: View {
    @Bindable var model: AppearancePopoverModel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let _ = model.languageRevision
        let popoverHeight = min(ReaderPopoverLayout.appearanceMaxHeight, model.availablePopoverHeight)

        ScrollView(.vertical) {
            VStack(alignment: .leading, spacing: 14) {
                ReaderTextSizeRow(size: model.textSize, compact: true) { next in
                    model.textSize = next
                    model.onApply?(["textSize": next])
                }

                ReaderPaperPicker(theme: model.theme, accent: model.accent, font: model.fontFamily, compact: true) { next in
                    model.theme = next
                    model.onApply?(["theme": next.rawValue])
                }

                AccentColorSwatchRow(
                    theme: model.theme,
                    selected: model.accent,
                    compact: true
                ) { next in
                    model.accent = next
                    model.onApply?(["accent": next.rawValue])
                }

                AgentColorSwatchRow(
                    theme: model.theme,
                    accent: model.accent,
                    selected: model.agentColor,
                    compact: true
                ) { next in
                    model.agentColor = next
                    model.onApply?(["agentColor": next.rawValue])
                }

                Divider()

                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text(verbatim: Localized.string("appearance.typography"))
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.secondary)
                        Spacer()
                        if !model.isDefaultTypography {
                            Button {
                                withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) {
                                    model.fontFamily = .serif
                                    model.textSize = DevicePreferences.defaultTextSize
                                    model.lineHeight = "standard"
                                    model.paragraphSpacing = "standard"
                                    model.letterSpacing = "normal"
                                    model.contentWidth = "standard"
                                    model.textAlign = "start"
                                }
                                model.onApply?(DevicePreferences.defaultTypographyPreferences())
                            } label: {
                                Label(
                                    Localized.string("appearance.resetTypography"),
                                    systemImage: "arrow.counterclockwise"
                                )
                                .font(.caption2.weight(.medium))
                            }
                            .liquidGlassButton()
                            .controlSize(.small)
                            .transition(.opacity.combined(with: .scale(scale: 0.94)))
                        }
                    }
                    .animation(reduceMotion ? nil : .snappy(duration: 0.18), value: model.isDefaultTypography)

                    ReaderFontPickerRow(
                        theme: model.theme,
                        accent: model.accent,
                        selected: model.fontFamily,
                        compact: true
                    ) { next in
                        model.fontFamily = next
                        model.onApply?(["fontFamily": next.rawValue])
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        Text(verbatim: Localized.string("appearance.lineHeight"))
                            .font(.caption.weight(.medium))
                            .foregroundStyle(.secondary)
                        Picker("", selection: Binding(
                            get: { model.lineHeight },
                            set: { value in
                                model.lineHeight = value
                                model.onApply?(["lineHeight": value])
                            }
                        )) {
                            Text(verbatim: Localized.string("appearance.lineHeight.compact")).tag("compact")
                            Text(verbatim: Localized.string("appearance.lineHeight.standard")).tag("standard")
                            Text(verbatim: Localized.string("appearance.lineHeight.relaxed")).tag("relaxed")
                            Text(verbatim: Localized.string("appearance.lineHeight.loose")).tag("loose")
                        }
                        .labelsHidden()
                        .glassSegments(filling: true)
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        Text(verbatim: Localized.string("appearance.paragraphSpacing"))
                            .font(.caption.weight(.medium))
                            .foregroundStyle(.secondary)
                        Picker("", selection: Binding(
                            get: { model.paragraphSpacing },
                            set: { value in
                                model.paragraphSpacing = value
                                model.onApply?(["paragraphSpacing": value])
                            }
                        )) {
                            Text(verbatim: Localized.string("appearance.paragraphSpacing.tight")).tag("tight")
                            Text(verbatim: Localized.string("appearance.paragraphSpacing.standard")).tag("standard")
                            Text(verbatim: Localized.string("appearance.paragraphSpacing.wide")).tag("wide")
                        }
                        .labelsHidden()
                        .glassSegments(filling: true)
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        Text(verbatim: Localized.string("appearance.letterSpacing"))
                            .font(.caption.weight(.medium))
                            .foregroundStyle(.secondary)
                        Picker("", selection: Binding(
                            get: { model.letterSpacing },
                            set: { value in
                                model.letterSpacing = value
                                model.onApply?(["letterSpacing": value])
                            }
                        )) {
                            Text(verbatim: Localized.string("appearance.letterSpacing.normal")).tag("normal")
                            Text(verbatim: Localized.string("appearance.letterSpacing.relaxed")).tag("relaxed")
                            Text(verbatim: Localized.string("appearance.letterSpacing.wide")).tag("wide")
                        }
                        .labelsHidden()
                        .glassSegments(filling: true)
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        Text(verbatim: Localized.string("appearance.contentWidth"))
                            .font(.caption.weight(.medium))
                            .foregroundStyle(.secondary)
                        Picker("", selection: Binding(
                            get: { model.contentWidth },
                            set: { value in
                                model.contentWidth = value
                                model.onApply?(["contentWidth": value])
                            }
                        )) {
                            Text(verbatim: Localized.string("appearance.contentWidth.narrow")).tag("narrow")
                            Text(verbatim: Localized.string("appearance.contentWidth.standard")).tag("standard")
                            Text(verbatim: Localized.string("appearance.contentWidth.wide")).tag("wide")
                        }
                        .labelsHidden()
                        .glassSegments(filling: true)
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        Text(verbatim: Localized.string("appearance.textAlign"))
                            .font(.caption.weight(.medium))
                            .foregroundStyle(.secondary)
                        Picker("", selection: Binding(
                            get: { model.textAlign },
                            set: { value in
                                model.textAlign = value
                                model.onApply?(["textAlign": value])
                            }
                        )) {
                            Text(verbatim: Localized.string("appearance.textAlign.start")).tag("start")
                            Text(verbatim: Localized.string("appearance.textAlign.justify")).tag("justify")
                        }
                        .labelsHidden()
                        .glassSegments(filling: true)
                    }
                }

                Divider()

                VStack(alignment: .leading, spacing: 6) {
                    Text(verbatim: Localized.string("appearance.view"))
                        .font(.caption.weight(.medium))
                        .foregroundStyle(.secondary)
                    Picker("", selection: Binding(
                        get: { model.view },
                        set: { value in
                            withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) {
                                model.view = value
                            }
                            if let onSetView = model.onSetView {
                                onSetView(value)
                            } else {
                                model.onApply?(["view": value])
                            }
                        }
                    )) {
                        Text(verbatim: Localized.string("appearance.view.scroll")).tag("scroll")
                        Text(verbatim: Localized.string("appearance.view.pages")).tag("pages")
                    }
                    .labelsHidden()
                    .glassSegments(filling: true)
                }

                if model.view == "pages" {
                    Toggle(Localized.string("appearance.twoPage"), isOn: Binding(
                        get: { model.canSpread && model.twoPage },
                        set: { value in
                            model.twoPage = value
                            model.onApply?(["twoPage": value])
                        }
                    ))
                    .toggleStyle(.switch)
                    .disabled(!model.canSpread)
                    if !model.canSpread {
                        Text(verbatim: Localized.string("appearance.needsLandscape"))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        Text(verbatim: Localized.string("appearance.pageTurnAnimation"))
                            .font(.caption.weight(.medium))
                            .foregroundStyle(.secondary)
                        Picker("", selection: Binding(
                            get: { model.pageTurnAnimation },
                            set: { value in
                                model.pageTurnAnimation = value
                                model.onApply?(["pageTurnAnimation": value])
                            }
                        )) {
                            Text(verbatim: Localized.string("appearance.pageTurnAnimation.none")).tag("none")
                            Text(verbatim: Localized.string("appearance.pageTurnAnimation.fade")).tag("fade")
                            Text(verbatim: Localized.string("appearance.pageTurnAnimation.slide")).tag("slide")
                            Text(verbatim: Localized.string("appearance.pageTurnAnimation.cover")).tag("cover")
                        }
                        .labelsHidden()
                        .glassSegments(filling: true)
                    }
                    .transition(.opacity.combined(with: .move(edge: .top)))
                }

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
                    .glassSegments(filling: true)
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
                    .glassSegments(filling: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(14)
        }
        .scrollIndicators(.never)
        .liquidGlassScrollEdge(.vertical)
        .slimAutoHideScrollbar(
            resetTrigger: model.openRevision,
            trailingInset: 3,
            verticalInset: 10
        )
        .frame(width: ReaderPopoverLayout.chapterWidth, height: popoverHeight)
        .tint(model.accent.swiftUIColor(for: model.theme))
    }
}

/// Observable state backing the native Library Display Options `NSPopover`.
@Observable
final class LibraryDisplayPopoverModel {
    var theme: PaperTheme = .current
    var accent: AccentColorChoice = .current
    var layout: String = DevicePreferences.libraryLayout
    var size: String = DevicePreferences.librarySize
    var sort: String = DevicePreferences.librarySort
    var languageRevision: Int = 0

    var onApply: (([String: Any]) -> Void)?

    func syncFromPreferences() {
        theme = .current
        accent = .current
        layout = DevicePreferences.libraryLayout
        size = DevicePreferences.librarySize
        sort = DevicePreferences.librarySort
    }
}

/// Native macOS `NSPopover` content for Library layout (grid vs list), item size, and sort order.
struct LibraryDisplayPopoverView: View {
    @Bindable var model: LibraryDisplayPopoverModel

    var body: some View {
        let _ = model.languageRevision

        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 6) {
                Text(verbatim: Localized.string("library.display.layout"))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                Picker("", selection: Binding(
                    get: { model.layout },
                    set: { value in
                        model.layout = value
                        model.onApply?(["libraryLayout": value])
                    }
                )) {
                    Text(verbatim: Localized.string("library.display.layout.grid")).tag("grid")
                    Text(verbatim: Localized.string("library.display.layout.list")).tag("list")
                }
                .labelsHidden()
                .glassSegments(filling: true)
            }

            VStack(alignment: .leading, spacing: 6) {
                Text(verbatim: Localized.string("library.display.size"))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                Picker("", selection: Binding(
                    get: { model.size },
                    set: { value in
                        model.size = value
                        model.onApply?(["librarySize": value])
                    }
                )) {
                    Text(verbatim: Localized.string("library.display.size.small")).tag("small")
                    Text(verbatim: Localized.string("library.display.size.medium")).tag("medium")
                    Text(verbatim: Localized.string("library.display.size.large")).tag("large")
                }
                .labelsHidden()
                .glassSegments(filling: true)
            }

            Divider()

            HStack(spacing: 12) {
                Text(verbatim: Localized.string("library.display.sort"))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                Spacer(minLength: 8)
                Picker("", selection: Binding(
                    get: { model.sort },
                    set: { value in
                        model.sort = value
                        model.onApply?(["librarySort": value])
                    }
                )) {
                    Text(verbatim: Localized.string("library.display.sort.recent")).tag("recent")
                    Text(verbatim: Localized.string("library.display.sort.title")).tag("title")
                    Text(verbatim: Localized.string("library.display.sort.author")).tag("author")
                }
                .labelsHidden()
                .pickerStyle(.menu)
                .buttonBorderShape(.capsule)
                .fixedSize()
            }
        }
        .frame(width: 256, alignment: .leading)
        .padding(14)
        .fixedSize()
        .tint(model.accent.swiftUIColor(for: model.theme))
    }
}

struct ReaderPaperPicker: View {
    let theme: PaperTheme
    let accent: AccentColorChoice
    let font: ReaderFontChoice
    let compact: Bool
    let onSelect: (PaperTheme) -> Void

    var body: some View {
        let glyph = Localized.string("appearance.fontPreview")
        let highlight = accent.swatchColor(for: theme)
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: Localized.string("appearance.paper"))
                .font(compact ? .caption.weight(.medium) : .body)
                .foregroundStyle(compact ? .secondary : .primary)
            HStack(spacing: 8) {
                ForEach(PaperTheme.allCases) { option in
                    let selected = option == theme
                    Button {
                        onSelect(option)
                    } label: {
                        VStack(spacing: 5) {
                            Text(verbatim: glyph)
                                .font(font.previewFont(isChinese: glyph != "Aa", size: 18))
                                .foregroundStyle(option.inkColor)
                                .frame(maxWidth: .infinity, minHeight: compact ? 42 : 52)
                                .background(option.paperColor, in: RoundedRectangle(cornerRadius: 10))
                                .overlay {
                                    RoundedRectangle(cornerRadius: 10)
                                        .strokeBorder(selected ? highlight : .primary.opacity(0.18), lineWidth: selected ? 2 : 1)
                                }
                            Text(verbatim: option.localizedTitle)
                                .font(.caption.weight(selected ? .semibold : .regular))
                                .foregroundStyle(selected ? .primary : .secondary)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(option.localizedTitle)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
        }
    }
}

struct ReaderTextSizeRow: View {
    let size: Int
    let compact: Bool
    let onChange: (Int) -> Void

    var body: some View {
        HStack {
            Text(verbatim: Localized.string("appearance.textSize"))
                .font(compact ? .caption.weight(.medium) : .body)
                .foregroundStyle(compact ? .secondary : .primary)
            Spacer()
            AdaptiveGlassContainer(spacing: 6) {
                HStack(spacing: 6) {
                    step(-1, label: "menu.smallerText", symbol: "minus")
                    Text(verbatim: "\(size) px")
                        .font(.body.weight(.medium).monospacedDigit())
                        .frame(minWidth: 46)
                    step(1, label: "menu.largerText", symbol: "plus")
                }
            }
        }
    }

    private func step(_ direction: Int, label: String, symbol: String) -> some View {
        let next = DevicePreferences.steppedTextSize(direction: direction)
        return Button {
            onChange(next)
        } label: {
            Image(systemName: symbol)
                .font(.system(size: 12, weight: .semibold))
                .frame(width: 26, height: 24)
        }
        .liquidGlassButton()
        .disabled(next == size)
        .help(Localized.string(label))
        .accessibilityLabel(Localized.string(label))
    }
}

/// Shared 5-tile selector for choosing the reading typeface with live font previews.
struct ReaderFontPickerRow: View {
    let theme: PaperTheme
    let accent: AccentColorChoice
    let selected: ReaderFontChoice
    let compact: Bool
    let onSelect: (ReaderFontChoice) -> Void

    var body: some View {
        let previewGlyph = Localized.string("appearance.fontPreview")
        let isChinese = previewGlyph != "Aa"
        let activeAccent = accent.swatchColor(for: theme)

        VStack(alignment: .leading, spacing: compact ? 6 : 8) {
            Text(verbatim: Localized.string("appearance.font"))
                .font(compact ? .caption.weight(.medium) : .body)
                .foregroundStyle(compact ? .secondary : .primary)
            HStack(spacing: compact ? 6 : 8) {
                ForEach(ReaderFontChoice.allCases) { option in
                    let isSelected = option == selected
                    Button {
                        onSelect(option)
                    } label: {
                        VStack(spacing: 3) {
                            Text(verbatim: previewGlyph)
                                .font(option.previewFont(isChinese: isChinese, size: compact ? 15 : 16))
                                .frame(height: 20)
                                .foregroundStyle(isSelected ? .primary : .secondary)
                            Text(verbatim: option.localizedTitle)
                                .font(.caption2.weight(isSelected ? .semibold : .regular))
                                .foregroundStyle(isSelected ? .primary : .secondary)
                                .lineLimit(1)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, compact ? 6 : 8)
                        .padding(.horizontal, 4)
                        .background(
                            isSelected ? activeAccent.opacity(0.14) : Color.primary.opacity(0.04),
                            in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .strokeBorder(
                                    isSelected ? activeAccent : Color.primary.opacity(0.12),
                                    lineWidth: isSelected ? 1.5 : 1
                                )
                        )
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(option.localizedTitle)
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                }
            }
        }
    }
}

/// Shared circular swatch row for selecting the interface accent color.
struct AccentColorSwatchRow: View {
    let theme: PaperTheme
    let selected: AccentColorChoice
    let compact: Bool
    let onSelect: (AccentColorChoice) -> Void

    var body: some View {
        let ringColor = selected.swatchColor(for: theme)
        VStack(alignment: .leading, spacing: compact ? 6 : 8) {
            HStack {
                Text(verbatim: Localized.string("appearance.accent"))
                    .font(compact ? .caption.weight(.medium) : .body)
                    .foregroundStyle(compact ? .secondary : .primary)
                Spacer()
                Text(verbatim: selected.localizedTitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            HStack(spacing: compact ? 8 : 10) {
                ForEach(AccentColorChoice.allCases) { option in
                    let isSelected = option == selected
                    ColorSwatchDot(
                        fill: option.swatchColor(for: theme),
                        foreground: option.swatchForeground(for: theme),
                        ringColor: ringColor,
                        selected: isSelected,
                        symbol: option == .system ? "desktopcomputer" : nil,
                        size: compact ? 24 : 26,
                        label: option.localizedTitle
                    ) {
                        onSelect(option)
                    }
                }
            }
            .padding(.vertical, compact ? 2 : 3)
        }
    }
}

/// Shared circular swatch row for selecting the independent Agent annotation color.
struct AgentColorSwatchRow: View {
    let theme: PaperTheme
    let accent: AccentColorChoice
    let selected: AgentColorChoice
    let compact: Bool
    let onSelect: (AgentColorChoice) -> Void

    var body: some View {
        let ringColor = accent.swatchColor(for: theme)
        VStack(alignment: .leading, spacing: compact ? 6 : 8) {
            HStack {
                Text(verbatim: Localized.string("appearance.agentColor"))
                    .font(compact ? .caption.weight(.medium) : .body)
                    .foregroundStyle(compact ? .secondary : .primary)
                Spacer()
                Text(verbatim: selected.localizedTitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            HStack(spacing: compact ? 8 : 10) {
                ForEach(AgentColorChoice.allCases) { option in
                    let isSelected = option == selected
                    ColorSwatchDot(
                        fill: option.swatchColor(for: theme, accent: accent),
                        foreground: option.swatchForeground(for: theme, accent: accent),
                        ringColor: ringColor,
                        selected: isSelected,
                        symbol: option == .match ? "link" : nil,
                        size: compact ? 24 : 26,
                        label: option.localizedTitle
                    ) {
                        onSelect(option)
                    }
                }
            }
            .padding(.vertical, compact ? 2 : 3)
        }
    }
}

private struct ColorSwatchDot: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let fill: Color
    let foreground: Color
    let ringColor: Color
    let selected: Bool
    let symbol: String?
    let size: CGFloat
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            ZStack {
                Circle()
                    .fill(fill)
                    .frame(width: size, height: size)
                    .overlay(
                        Circle()
                            .strokeBorder(Color.primary.opacity(0.18), lineWidth: 1)
                    )
                if selected {
                    Image(systemName: "checkmark")
                        .font(.system(size: size * 0.44, weight: .bold))
                        .foregroundStyle(foreground)
                } else if let symbol {
                    Image(systemName: symbol)
                        .font(.system(size: size * 0.42, weight: .semibold))
                        .foregroundStyle(foreground)
                }
            }
            .padding(2)
            .overlay(
                Circle()
                    .strokeBorder(selected ? ringColor : Color.clear, lineWidth: 2)
            )
            .scaleEffect(selected && !reduceMotion ? 1.04 : 1.0)
            .animation(reduceMotion ? nil : .snappy(duration: 0.18), value: selected)
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .help(label)
        .accessibilityLabel(label)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct PopoverScrollMetrics: Equatable, Sendable {
    var offset: CGFloat = 0
    var contentHeight: CGFloat = 0
    var viewportHeight: CGFloat = 0

    var maxScroll: CGFloat {
        max(0, contentHeight - viewportHeight)
    }

    var isScrollable: Bool {
        viewportHeight > 0 && maxScroll > 1
    }
}

/// Replaces the system scrollbar inside popover `ScrollView`s with a slim overlay scrollbar that
/// stays hidden at rest, appears while scrolling or when hovering the scrollbar rail, and supports
/// standard thumb dragging and track click-to-jump interaction.
private struct SlimAutoHideScrollbarModifier: ViewModifier {
    let resetTrigger: Int
    let trailingInset: CGFloat
    let verticalInset: CGFloat

    @State private var scrollPosition = ScrollPosition()
    @State private var metrics = PopoverScrollMetrics()
    @State private var isScrollVisible = false
    @State private var isScrollingPhase = false
    @State private var isHoveringTrack = false
    @State private var isDragging = false
    @State private var dragGrabOffset: CGFloat?
    @State private var suppressRevealUntil = ContinuousClock.now
    @State private var hideTask: Task<Void, Never>?

    private let restingThumbWidth: CGFloat = 3
    private let activeThumbWidth: CGFloat = 5
    private let hitStripWidth: CGFloat = 12
    private let minThumbHeight: CGFloat = 24
    private let hideDelay: Duration = .milliseconds(750)

    private var isShown: Bool {
        metrics.isScrollable && (isScrollVisible || isHoveringTrack || isDragging)
    }

    private var isExpanded: Bool {
        isHoveringTrack || isDragging
    }

    func body(content: Content) -> some View {
        content
            .scrollPosition($scrollPosition)
            .onScrollGeometryChange(for: PopoverScrollMetrics.self) { geometry in
                PopoverScrollMetrics(
                    offset: geometry.contentOffset.y + geometry.contentInsets.top,
                    contentHeight: geometry.contentSize.height + geometry.contentInsets.top + geometry.contentInsets.bottom,
                    viewportHeight: geometry.containerSize.height
                )
            } action: { oldValue, newValue in
                metrics = newValue
                guard newValue.isScrollable else {
                    hideImmediately()
                    return
                }
                let offsetChanged = abs(newValue.offset - oldValue.offset) > 0.5
                let layoutStable = oldValue.contentHeight > 0
                    && abs(newValue.contentHeight - oldValue.contentHeight) < 1
                    && abs(newValue.viewportHeight - oldValue.viewportHeight) < 1
                if offsetChanged && layoutStable && ContinuousClock.now >= suppressRevealUntil {
                    revealFromScroll()
                }
            }
            .onScrollPhaseChange { _, newPhase in
                let active = newPhase.isScrolling
                isScrollingPhase = active
                if active {
                    if newPhase == .tracking || newPhase == .interacting {
                        revealFromScroll()
                    }
                } else if isScrollVisible && !isHoveringTrack && !isDragging {
                    scheduleHide()
                }
            }
            .overlay(alignment: .topTrailing) {
                if metrics.isScrollable {
                    scrollbarRail
                }
            }
            .onAppear {
                resetVisibility()
            }
            .onChange(of: resetTrigger) {
                resetVisibility()
            }
            .onDisappear {
                hideTask?.cancel()
                hideTask = nil
                isScrollVisible = false
                isScrollingPhase = false
                isHoveringTrack = false
                isDragging = false
                dragGrabOffset = nil
            }
    }

    private var scrollbarRail: some View {
        let trackHeight = max(0, metrics.viewportHeight - verticalInset * 2)
        let ratio = min(1, metrics.viewportHeight / max(1, metrics.contentHeight))
        let thumbHeight = max(minThumbHeight, min(trackHeight, trackHeight * ratio))
        let maxThumbTravel = max(0, trackHeight - thumbHeight)
        let progress = min(1, max(0, metrics.offset / max(1, metrics.maxScroll)))
        let thumbTop = verticalInset + progress * maxThumbTravel
        let thumbWidth = isExpanded ? activeThumbWidth : restingThumbWidth
        let thumbOpacity = isDragging ? 0.58 : (isHoveringTrack ? 0.46 : 0.32)

        return ZStack(alignment: .topTrailing) {
            Color.clear

            if isExpanded {
                Capsule()
                    .fill(Color.primary.opacity(0.06))
                    .frame(width: activeThumbWidth + 4, height: trackHeight)
                    .offset(y: verticalInset)
                    .padding(.trailing, max(0, trailingInset - 2))
            }

            Capsule()
                .fill(Color.primary.opacity(thumbOpacity))
                .frame(width: thumbWidth, height: thumbHeight)
                .offset(y: thumbTop)
                .padding(.trailing, trailingInset)
        }
        .frame(width: hitStripWidth, height: metrics.viewportHeight)
        .opacity(isShown ? 1 : 0)
        .animation(
            isShown ? .easeOut(duration: 0.12) : .easeInOut(duration: 0.25),
            value: isShown
        )
        .animation(.easeOut(duration: 0.12), value: isExpanded)
        .contentShape(Rectangle())
        .onHover { hovering in
            isHoveringTrack = hovering
            if hovering {
                hideTask?.cancel()
                hideTask = nil
            } else if !isDragging && !isScrollingPhase {
                if isScrollVisible {
                    scheduleHide()
                }
            }
        }
        .gesture(
            DragGesture(minimumDistance: 0, coordinateSpace: .local)
                .onChanged { value in
                    hideTask?.cancel()
                    hideTask = nil
                    isScrollVisible = true

                    if !isDragging {
                        isDragging = true
                        let startY = value.startLocation.y
                        let insideThumb = startY >= thumbTop - 4 && startY <= thumbTop + thumbHeight + 4
                        if insideThumb {
                            let grabOffset = startY - thumbTop
                            dragGrabOffset = grabOffset
                            if abs(value.location.y - startY) > 0.5 {
                                scrollTo(
                                    thumbTop: value.location.y - grabOffset,
                                    maxThumbTravel: maxThumbTravel
                                )
                            }
                        } else {
                            let grabOffset = thumbHeight / 2
                            dragGrabOffset = grabOffset
                            scrollTo(
                                thumbTop: value.location.y - grabOffset,
                                maxThumbTravel: maxThumbTravel
                            )
                        }
                    } else if let grabOffset = dragGrabOffset {
                        scrollTo(
                            thumbTop: value.location.y - grabOffset,
                            maxThumbTravel: maxThumbTravel
                        )
                    }
                }
                .onEnded { _ in
                    isDragging = false
                    dragGrabOffset = nil
                    if !isHoveringTrack && !isScrollingPhase {
                        scheduleHide()
                    }
                }
        )
    }

    private func scrollTo(thumbTop: CGFloat, maxThumbTravel: CGFloat) {
        guard metrics.maxScroll > 0, maxThumbTravel > 0 else { return }
        let clampedProgress = min(1, max(0, (thumbTop - verticalInset) / maxThumbTravel))
        scrollPosition.scrollTo(y: clampedProgress * metrics.maxScroll)
    }

    private func resetVisibility() {
        hideTask?.cancel()
        hideTask = nil
        isScrollVisible = false
        isScrollingPhase = false
        isHoveringTrack = false
        isDragging = false
        dragGrabOffset = nil
        suppressRevealUntil = ContinuousClock.now.advanced(by: .milliseconds(200))
    }

    private func hideImmediately() {
        hideTask?.cancel()
        hideTask = nil
        isScrollVisible = false
    }

    private func revealFromScroll() {
        guard metrics.isScrollable else { return }
        hideTask?.cancel()
        hideTask = nil
        isScrollVisible = true
        if !isScrollingPhase && !isHoveringTrack && !isDragging {
            scheduleHide()
        }
    }

    private func scheduleHide() {
        hideTask?.cancel()
        hideTask = Task {
            try? await Task.sleep(for: hideDelay)
            guard !Task.isCancelled, !isScrollingPhase, !isHoveringTrack, !isDragging else { return }
            isScrollVisible = false
            hideTask = nil
        }
    }
}

private extension View {
    func slimAutoHideScrollbar(
        resetTrigger: Int,
        trailingInset: CGFloat,
        verticalInset: CGFloat
    ) -> some View {
        modifier(SlimAutoHideScrollbarModifier(
            resetTrigger: resetTrigger,
            trailingInset: trailingInset,
            verticalInset: verticalInset
        ))
    }
}

// MARK: - Shared macOS 26+ Liquid Glass Adaptation Helpers

struct AdaptiveGlassContainer<Content: View>: View {
    var spacing: CGFloat?
    @ViewBuilder var content: Content

    var body: some View {
        if #available(macOS 26.0, *) {
            GlassEffectContainer(spacing: spacing) {
                content
            }
        } else {
            content
        }
    }
}

extension View {
    /// A glass button. Only a prominent one takes the reader's accent: glass fills with whatever
    /// tint it inherits, which would make every action look like the main one.
    @ViewBuilder
    func liquidGlassButton(prominent: Bool = false) -> some View {
        if #available(macOS 26.0, *) {
            if prominent {
                buttonStyle(.glassProminent).buttonBorderShape(.capsule)
            } else {
                buttonStyle(.glass).buttonBorderShape(.capsule).tint(nil as Color?)
            }
        } else {
            if prominent {
                buttonStyle(.borderedProminent)
            } else {
                buttonStyle(.bordered)
            }
        }
    }

    /// A segmented picker in the capsule shape of the toolbar's glass groups. `filling` stretches
    /// the segments over the width the picker is offered.
    @ViewBuilder
    func glassSegments(filling: Bool = false) -> some View {
        if #available(macOS 26.0, *) {
            pickerStyle(.segmented)
                .buttonBorderShape(.capsule)
                .buttonSizing(filling ? .flexible : .automatic)
        } else {
            pickerStyle(.segmented)
                .frame(maxWidth: filling ? .infinity : nil)
        }
    }

    @ViewBuilder
    func liquidGlassScrollEdge(_ edges: Edge.Set = .vertical) -> some View {
        if #available(macOS 26.0, *) {
            scrollEdgeEffectStyle(.soft, for: edges)
        } else {
            self
        }
    }

    @ViewBuilder
    func liquidGlassCard(cornerRadius: CGFloat = 12, tint: Color? = nil) -> some View {
        if #available(macOS 26.0, *) {
            let glass: Glass = if let tint {
                .regular.tint(tint)
            } else {
                .regular
            }
            glassEffect(glass, in: .rect(cornerRadius: cornerRadius))
                .glassEffectTransition(.materialize)
        } else {
            background(
                (tint ?? Color.secondary).opacity(0.10),
                in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
            )
        }
    }
}
