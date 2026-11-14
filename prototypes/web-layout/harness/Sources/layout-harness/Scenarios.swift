import Foundation

struct PageSpec: Codable {
    let fontSize: Double
    let pageWidth: Double
    let pageHeight: Double
    let padding: Double

    static let regular = (width: 480.0, height: 680.0, padding: 36.0)
    static let narrow = (width: 300.0, height: 520.0, padding: 20.0)

    static func regular(_ fontSize: Double) -> PageSpec {
        PageSpec(fontSize: fontSize, pageWidth: regular.width, pageHeight: regular.height, padding: regular.padding)
    }

    static func narrow(_ fontSize: Double) -> PageSpec {
        PageSpec(fontSize: fontSize, pageWidth: narrow.width, pageHeight: narrow.height, padding: narrow.padding)
    }
}

struct PaginateRequest: Encodable {
    let spec: PageSpec
    let anchorBlockId: String?
}

struct Boundary: Codable {
    let kind: String
    let page: Int
    let endBlockId: String
    let startBlockId: String
}

struct PaginateSummary: Decodable {
    let pageCount: Int
    let passed: Bool
    let boundaries: [Boundary]
}

struct BlockPoint: Codable, Equatable {
    let blockId: String
    let offset: Int
    let clamped: Bool
}

struct ProbePoint: Codable {
    let x: Double
    let y: Double
    let expected: BlockPoint?

    var point: CGPoint { CGPoint(x: x, y: y) }
}

struct BlockRange: Codable, Equatable {
    let blockId: String
    let start: Int
    let end: Int
}

struct MappedSelection: Codable {
    let start: BlockPoint
    let end: BlockPoint
    let blockRange: BlockRange?
    let text: String
    let domText: String
}

struct FragmentRange: Decodable {
    let blockId: String
    let textStart: Int
    let textEnd: Int
}

struct ExpectedSelection: Codable {
    let startBlockId: String
    let startOffset: Int
    let endBlockId: String
    let endOffset: Int
    /// When set, any end offset from `endOffset` through `endOffsetMax` matches.
    var endOffsetMax: Int? = nil

    func matches(_ selection: MappedSelection?) -> Bool {
        guard let selection else { return false }
        return selection.start.blockId == startBlockId && selection.start.offset == startOffset
            && selection.end.blockId == endBlockId
            && (endOffset...(endOffsetMax ?? endOffset)).contains(selection.end.offset)
    }
}

struct SelectionCase: Encodable {
    let scenario: String
    let boundary: Boundary
    let method: String
    let from: ProbePoint?
    let to: ProbePoint?
    let expected: ExpectedSelection
    let observed: MappedSelection?
    let matched: Bool
    let snapshot: String?
    /// For mouse input: whether the harness window was key during the drag.
    var windowWasKey: Bool? = nil
}

struct PaginatorScenario {
    let name: String
    let spec: PageSpec
    let anchorBlockId: String?
}

let paginatorScenarios: [PaginatorScenario] = [
    PaginatorScenario(name: "regular-18px", spec: .regular(18), anchorBlockId: nil),
    PaginatorScenario(name: "regular-24px", spec: .regular(24), anchorBlockId: nil),
    PaginatorScenario(name: "regular-36px", spec: .regular(36), anchorBlockId: nil),
    PaginatorScenario(name: "regular-48px", spec: .regular(48), anchorBlockId: nil),
    PaginatorScenario(name: "narrow-18px", spec: .narrow(18), anchorBlockId: nil),
    PaginatorScenario(name: "narrow-24px", spec: .narrow(24), anchorBlockId: nil),
    PaginatorScenario(name: "narrow-36px", spec: .narrow(36), anchorBlockId: nil),
    PaginatorScenario(name: "regular-18px-anchor-b07", spec: .regular(18), anchorBlockId: "b07"),
    PaginatorScenario(name: "narrow-36px-anchor-b09", spec: .narrow(36), anchorBlockId: "b09"),
]

@MainActor
struct Scenarios {
    let host: WebHost
    let output: URL

    private func write(_ data: Data, to name: String) throws -> URL {
        let url = output.appending(path: name)
        let object = try JSONSerialization.jsonObject(with: data)
        let pretty = try JSONSerialization.data(
            withJSONObject: object, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        try pretty.write(to: url)
        return url
    }

    private func paginate(_ scenario: PaginatorScenario) async throws -> (Data, PaginateSummary) {
        let data = try await host.call(
            "paginate", PaginateRequest(spec: scenario.spec, anchorBlockId: scenario.anchorBlockId))
        return (data, try JSONDecoder().decode(PaginateSummary.self, from: data))
    }

    /// Paginates every scenario, saves its result and a snapshot of all its pages.
    func runPaginator() async throws -> [[String: Any]] {
        var summaries: [[String: Any]] = []
        for scenario in paginatorScenarios {
            let (data, summary) = try await paginate(scenario)
            _ = try write(data, to: "paginator-\(scenario.name).json")
            let snapshot = output.appending(path: "paginator-\(scenario.name).png")
            try await host.snapshot(to: snapshot)
            guard var object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                throw HarnessError.scenarioFailed("The paginate result for \(scenario.name) is not an object")
            }
            object["pages"] = nil
            object["lines"] = (object["lines"] as? [String: Any]).map { lines in
                lines.filter { $0.key != "blocks" }
            }
            object["boundaries"] = summary.boundaries.map { "\($0.kind) after page \($0.page + 1)" }
            object["scenario"] = scenario.name
            object["snapshot"] = snapshot.path
            summaries.append(object)
        }
        return summaries
    }

    /// Selects across page boundaries with synthesized mouse input and through the DOM API.
    func runSelection() async throws -> [SelectionCase] {
        var cases: [SelectionCase] = []
        let scenarios = paginatorScenarios.filter {
            ["regular-18px", "regular-36px", "narrow-36px"].contains($0.name)
        }
        for scenario in scenarios {
            let (_, summary) = try await paginate(scenario)
            if let divided = summary.boundaries.first(where: { $0.kind == "divided" }) {
                cases += try await dividedBlockCases(scenario: scenario, boundary: divided)
            }
            if let between = summary.boundaries.first(where: { $0.kind == "between-blocks" }) {
                cases += try await betweenBlocksCases(scenario: scenario.name, boundary: between)
            }
        }
        _ = try await host.call("clearSelection", EmptyArguments())
        return cases
    }

    private struct ShowPages: Encodable { let pages: [Int] }
    private struct Probe: Encodable {
        let page: Int
        let blockId: String
        let line: Int
        let fraction: Double
    }
    private struct PointPair: Encodable {
        struct Point: Encodable { let x: Double; let y: Double }
        let from: Point
        let to: Point
    }
    private struct OffsetPair: Encodable {
        struct End: Encodable { let page: Int; let blockId: String; let offset: Int }
        let start: End
        let end: End
    }
    private struct PageArgument: Encodable { let page: Int }

    private func probe(_ page: Int, _ blockId: String, line: Int, fraction: Double) async throws
        -> ProbePoint
    {
        try await host.call(
            "probe", Probe(page: page, blockId: blockId, line: line, fraction: fraction),
            as: ProbePoint.self)
    }

    private func expected(from: ProbePoint, to: ProbePoint) throws -> ExpectedSelection {
        guard let start = from.expected, let end = to.expected else {
            throw HarnessError.scenarioFailed("A probe point resolved to no block position")
        }
        return ExpectedSelection(
            startBlockId: start.blockId, startOffset: start.offset, endBlockId: end.blockId,
            endOffset: end.offset)
    }

    private func mouseCase(
        scenario: String, boundary: Boundary, method: String, from: ProbePoint, to: ProbePoint,
        expected: ExpectedSelection
    ) async throws -> SelectionCase {
        _ = try await host.call("clearSelection", EmptyArguments())
        try await host.drag(from: from.point, to: to.point)
        let observed = try await host.call("selection", EmptyArguments(), as: MappedSelection?.self)
        let snapshot = output.appending(path: "selection-\(scenario)-\(method).png")
        try await host.snapshot(to: snapshot)
        return SelectionCase(
            scenario: scenario, boundary: boundary, method: method, from: from, to: to,
            expected: expected, observed: observed, matched: expected.matches(observed),
            snapshot: snapshot.path, windowWasKey: host.windowWasKey)
    }

    private func dividedBlockCases(scenario spec: PaginatorScenario, boundary: Boundary) async throws
        -> [SelectionCase]
    {
        let scenario = spec.name
        let block = boundary.endBlockId
        let first = boundary.page
        let second = boundary.page + 1
        _ = try await host.call("showPages", ShowPages(pages: [first, second]))
        var cases: [SelectionCase] = []

        let from = try await probe(first, block, line: -2, fraction: 0.35)
        let to = try await probe(second, block, line: 1, fraction: 0.6)
        let expectation = try expected(from: from, to: to)
        cases.append(
            try await mouseCase(
                scenario: scenario, boundary: boundary, method: "mouse-divided-block", from: from,
                to: to, expected: expectation))

        _ = try await host.call("clearSelection", EmptyArguments())
        let byPoints = try await host.call(
            "selectPoints",
            PointPair(from: .init(x: from.x, y: from.y), to: .init(x: to.x, y: to.y)),
            as: MappedSelection?.self)
        cases.append(
            SelectionCase(
                scenario: scenario, boundary: boundary, method: "dom-points-divided-block",
                from: from, to: to, expected: expectation, observed: byPoints,
                matched: expectation.matches(byPoints), snapshot: nil))

        let ranges = try await host.call("fragmentRanges", PageArgument(page: first), as: [FragmentRange].self)
        guard let range = ranges.last(where: { $0.blockId == block }) else {
            throw HarnessError.scenarioFailed("Block \(block) has no fragment on page \(first + 1)")
        }
        let startOffset = max(range.textStart, range.textEnd - 20)
        let endOffset = range.textEnd + 15
        let byOffsets = try await host.call(
            "selectOffsets",
            OffsetPair(
                start: .init(page: first, blockId: block, offset: startOffset),
                end: .init(page: second, blockId: block, offset: endOffset)),
            as: MappedSelection?.self)
        let offsetExpectation = ExpectedSelection(
            startBlockId: block, startOffset: startOffset, endBlockId: block, endOffset: endOffset)
        cases.append(
            SelectionCase(
                scenario: scenario, boundary: boundary, method: "dom-offsets-divided-block",
                from: nil, to: nil, expected: offsetExpectation, observed: byOffsets,
                matched: offsetExpectation.matches(byOffsets), snapshot: nil))

        // A drag that ends below the last visible line of the first page. WebKit
        // resolves the end either into the copy's clipped text, which the mapping
        // clamps to the last character the page shows, or to a position on the last
        // visible line. Either way the end must lie in the text this page shows.
        let lastLine = try await probe(first, block, line: -1, fraction: 0.5)
        let belowLastLine = ProbePoint(x: lastLine.x, y: lastLine.y + 0.8 * spec.spec.padding, expected: nil)
        cases.append(
            try await mouseCase(
                scenario: scenario, boundary: boundary, method: "mouse-into-bottom-margin", from: from,
                to: belowLastLine,
                expected: ExpectedSelection(
                    startBlockId: block, startOffset: from.expected?.offset ?? -1, endBlockId: block,
                    endOffset: (from.expected?.offset ?? 0) + 1, endOffsetMax: range.textEnd)))
        return cases
    }

    private func betweenBlocksCases(scenario: String, boundary: Boundary) async throws -> [SelectionCase] {
        _ = try await host.call("showPages", ShowPages(pages: [boundary.page, boundary.page + 1]))
        let from = try await probe(boundary.page, boundary.endBlockId, line: -1, fraction: 0.3)
        let to = try await probe(boundary.page + 1, boundary.startBlockId, line: 0, fraction: 0.5)
        let expectation = try expected(from: from, to: to)
        var cases = [
            try await mouseCase(
                scenario: scenario, boundary: boundary, method: "mouse-between-blocks", from: from,
                to: to, expected: expectation)
        ]
        _ = try await host.call("clearSelection", EmptyArguments())
        let byPoints = try await host.call(
            "selectPoints",
            PointPair(from: .init(x: from.x, y: from.y), to: .init(x: to.x, y: to.y)),
            as: MappedSelection?.self)
        cases.append(
            SelectionCase(
                scenario: scenario, boundary: boundary, method: "dom-points-between-blocks",
                from: from, to: to, expected: expectation, observed: byPoints,
                matched: expectation.matches(byPoints), snapshot: nil))
        return cases
    }

    func runMeasurement() async throws -> [String: Any] {
        let data = try await host.call("measure", EmptyArguments())
        _ = try write(data, to: "measurement.json")
        guard var object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw HarnessError.scenarioFailed("The measurement result is not an object")
        }
        let mismatches = object["mismatches"] as? [Any] ?? []
        object["mismatches"] = "\(mismatches.count) cases; see measurement.json"
        object["options"] = nil
        return object
    }
}
