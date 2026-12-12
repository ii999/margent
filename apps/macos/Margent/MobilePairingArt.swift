import SwiftUI

/// The same open book appears on the desktop and the handheld reader.
struct MobilePairingArt: View {
    let accent: Color
    let result: MobileAccessModel.PairingResult?
    @Environment(\.colorScheme) private var scheme

    private var page: Color {
        scheme == .dark ? Color(red: 0.17, green: 0.21, blue: 0.21) : .white
    }

    var body: some View {
        ZStack {
            Circle().fill(accent.opacity(0.07)).frame(width: 128)
            VStack(spacing: 0) {
                screen(width: 131, height: 84, corner: 9) {
                    HStack(spacing: 8) {
                        Image(systemName: "book.pages.fill")
                            .font(.system(size: 33, weight: .regular))
                        VStack(alignment: .leading, spacing: 5) {
                            ForEach([33, 26, 30], id: \.self) { width in
                                Capsule().fill(accent.opacity(0.45)).frame(width: CGFloat(width), height: 3)
                            }
                        }
                    }
                }
                Rectangle().fill(accent.opacity(0.7)).frame(width: 14, height: 10)
                Capsule().fill(accent).frame(width: 44, height: 3)
            }
            .offset(x: -14, y: -3)
            screen(width: 46, height: 82, corner: 10) {
                VStack(spacing: 0) {
                    Capsule().frame(width: 13, height: 3).padding(.top, 6)
                    Spacer()
                    Image(systemName: icon).font(.system(size: 23, weight: .medium))
                    Spacer()
                    Capsule().frame(width: 16, height: 2).padding(.bottom, 5)
                }
            }
            .shadow(color: .black.opacity(0.09), radius: 5, y: 3)
            .offset(x: 53, y: 17)
        }
        .foregroundStyle(accent)
    }

    private var icon: String {
        switch result {
        case .paired: "checkmark.circle.fill"
        case .inactive: "clock.arrow.circlepath"
        case nil: "book.pages"
        }
    }

    private func screen<Content: View>(width: CGFloat, height: CGFloat, corner: CGFloat,
                                       @ViewBuilder content: () -> Content) -> some View {
        content()
            .frame(width: width, height: height)
            .background(page, in: .rect(cornerRadius: corner))
            .overlay {
                RoundedRectangle(cornerRadius: corner, style: .continuous).strokeBorder(accent, lineWidth: 2.5)
            }
    }
}
