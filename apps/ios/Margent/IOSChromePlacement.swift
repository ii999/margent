import SwiftUI
import UIKit

/// Where the floating bars go in the current window. All insets are measured from the edges of the
/// full window, ignoring the safe area.
struct ChromePlacement: Equatable {
    enum Bar: Equatable {
        /// The bar floats over the top of the page, inside the safe area.
        case overlay
        /// The bar sits beside the status items above the page, as on an iPhone Duo held upright
        /// and open.
        case top(EdgeInsets)
        /// The bar stands in the column the system reserves beside the page for the status items.
        case side(HorizontalEdge, EdgeInsets)

        /// Whether the bar covers none of the page.
        var isReserved: Bool { self != .overlay }
    }

    /// The thickness of a bar in reserved space, which is that of the system's own bars.
    static let barExtent: CGFloat = 48
    static let buttonHeight: CGFloat = 44
    static let columnSpacing: CGFloat = 11

    // The full reader column has five grouped buttons, the index button and three gaps
    // around the index and spacer. The two groups add 2 and 3 points at each end.
    static let minimumColumnHeight = 5 * buttonHeight + barExtent + 3 * columnSpacing + 2 * (2 + 3)

    var bar = Bar.overlay
    /// What a control at the bottom of the page adds to its horizontal margins so that it stays on
    /// one side of a partly folded display.
    var foldClearance = EdgeInsets()
    /// Minimum gutter between equal-width pages, measured inside the safe area.
    var hingeGap: CGFloat = 0
}

/// Reports the window's `ChromePlacement`. The system describes its reserved space to UIKit views,
/// so a view that fills the window reads it whenever it is laid out.
@available(iOS 27.1, *)
struct ChromePlacementReader: UIViewRepresentable {
    @Binding var placement: ChromePlacement

    func makeUIView(context: Context) -> ReaderView {
        let view = ReaderView()
        view.isUserInteractionEnabled = false
        return view
    }

    func updateUIView(_ view: ReaderView, context: Context) {
        view.report = { if placement != $0 { placement = $0 } }
    }

    final class ReaderView: UIView {
        var report: ((ChromePlacement) -> Void)?

        override init(frame: CGRect) {
            super.init(frame: frame)
            // Folding the display part way changes neither the size nor the safe area.
            addInteraction(UIHingeInteraction { [weak self] _, _ in self?.setNeedsLayout() })
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("ReaderView is created in code") }

        override func safeAreaInsetsDidChange() {
            super.safeAreaInsetsDidChange()
            setNeedsLayout()
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            guard window != nil, !bounds.isEmpty else { return }
            let hinge = verticalHinge
            let placement = ChromePlacement(bar: bar, foldClearance: hinge.clearance, hingeGap: hinge.gap)
            // SwiftUI may be in the middle of the update that laid this view out.
            Task { [weak self] in self?.report?(placement) }
        }

        private var bar: ChromePlacement.Bar {
            switch traitCollection.verticalBarEdge {
            case .leading: column(.leading)
            case .trailing: column(.trailing)
            default: topBar
            }
        }

        private func column(_ edge: HorizontalEdge) -> ChromePlacement.Bar {
            let insets = insets(forBarOn: edge == .leading ? .leading : .trailing)
            guard bounds.height - insets.top - insets.bottom >= ChromePlacement.minimumColumnHeight else {
                return .overlay
            }
            return .side(edge, insets)
        }

        private var topBar: ChromePlacement.Bar {
            let insets = insets(forBarOn: .top)
            // A phone whose status bar spans the width leaves no room above the page.
            return insets.top + ChromePlacement.barExtent <= safeAreaInsets.top ? .top(insets) : .overlay
        }

        private func insets(forBarOn edge: NSDirectionalRectEdge) -> EdgeInsets {
            EdgeInsets(directionalEdgeInsets(for: .bar(onEdge: edge, extent: ChromePlacement.barExtent)))
        }

        private var verticalHinge: (clearance: EdgeInsets, gap: CGFloat) {
            let page = bounds.inset(by: safeAreaInsets)
            guard let fold = reservedRegions(kind: .division).first(where: { $0.isActive })?.frame,
                  fold.height > fold.width, fold.minX > page.minX, fold.maxX < page.maxX
            else { return (EdgeInsets(), 0) }
            let left = fold.minX - page.minX
            let right = page.maxX - fold.maxX
            let rightToLeft = effectiveUserInterfaceLayoutDirection == .rightToLeft
            let clearance = left >= right
                ? EdgeInsets(top: 0, leading: rightToLeft ? page.maxX - fold.minX : 0, bottom: 0,
                             trailing: rightToLeft ? 0 : page.maxX - fold.minX)
                : EdgeInsets(top: 0, leading: rightToLeft ? 0 : fold.maxX - page.minX, bottom: 0,
                             trailing: rightToLeft ? fold.maxX - page.minX : 0)
            let halfGap = max(page.midX - fold.minX, fold.maxX - page.midX) + 10
            return (clearance, ceil(2 * halfGap))
        }
    }
}
