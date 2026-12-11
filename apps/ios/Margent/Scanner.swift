import AVFoundation
import SwiftUI
import VisionKit

/// Scans the desktop's pairing code with the camera, or explains how to allow the camera.
struct PairingScanner: View {
    let onScan: (Data) -> Void
    let onCancel: () -> Void
    @State private var access = AVCaptureDevice.authorizationStatus(for: .video)
    @State private var scanFeedbackCount = 0

    var body: some View {
        NavigationStack {
            Group {
                if !DataScannerViewController.isSupported {
                    unavailable
                } else if access == .authorized {
                    ZStack(alignment: .bottom) {
                        CodeScanner(onScan: deliverScan).ignoresSafeArea(edges: .bottom)
                        AdaptiveGlassContainer {
                            Text(verbatim: L("scan.help"))
                                .font(.callout)
                                .multilineTextAlignment(.center)
                                .padding(.horizontal, 18)
                                .padding(.vertical, 11)
                                .liquidGlassCapsule()
                        }
                        .padding(24)
                    }
                } else if access == .notDetermined {
                    ProgressView()
                } else {
                    unavailable
                }
            }
            .navigationTitle(Text(verbatim: L("scan.title")))
            .navigationBarTitleDisplayMode(.inline)
            .sensoryFeedback(.success, trigger: scanFeedbackCount)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L("action.cancel"), action: onCancel)
                }
                ToolbarItem(placement: .primaryAction) {
                    Button(L("scan.paste"), action: pasteFromClipboard)
                        .keyboardShortcut("v", modifiers: .command)
                }
            }
        }
        .task {
            if access == .notDetermined && DataScannerViewController.isSupported {
                _ = await AVCaptureDevice.requestAccess(for: .video)
                access = AVCaptureDevice.authorizationStatus(for: .video)
            }
        }
    }

    private var unavailable: some View {
        ContentUnavailableView {
            Label {
                Text(verbatim: L("scan.camera.title"))
            } icon: {
                Image(systemName: "camera")
            }
        } description: {
            Text(verbatim: DataScannerViewController.isSupported ? L("scan.camera.denied") : L("scan.camera.unsupported"))
        } actions: {
            AdaptiveGlassContainer(spacing: 10) {
                if DataScannerViewController.isSupported {
                    Button(L("action.openSettings")) {
                        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                    }
                    .liquidGlassButton(prominent: true)
                    .buttonBorderShape(.capsule)
                    Button(action: pasteFromClipboard) {
                        Label(L("scan.paste"), systemImage: "doc.on.clipboard")
                    }
                    .liquidGlassButton()
                    .buttonBorderShape(.capsule)
                } else {
                    Button(action: pasteFromClipboard) {
                        Label(L("scan.paste"), systemImage: "doc.on.clipboard")
                    }
                    .liquidGlassButton(prominent: true)
                    .buttonBorderShape(.capsule)
                }
            }
        }
    }

    private func deliverScan(_ payload: Data) {
        scanFeedbackCount &+= 1
        onScan(payload)
    }

    private func pasteFromClipboard() {
        if let text = UIPasteboard.general.string {
            deliverScan(Data(text.utf8))
        }
    }
}

private struct CodeScanner: UIViewControllerRepresentable {
    let onScan: (Data) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onScan: onScan) }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            qualityLevel: .balanced,
            isHighlightingEnabled: true
        )
        scanner.delegate = context.coordinator
        try? scanner.startScanning()
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {}

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) {
        scanner.stopScanning()
    }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let onScan: (Data) -> Void
        private var done = false
        init(onScan: @escaping (Data) -> Void) { self.onScan = onScan }

        func dataScanner(_ scanner: DataScannerViewController, didAdd added: [RecognizedItem], allItems: [RecognizedItem]) {
            guard !done else { return }
            for case .barcode(let code) in added {
                guard let payload = code.payloadStringValue else { continue }
                done = true
                scanner.stopScanning()
                onScan(Data(payload.utf8))
                return
            }
        }
    }
}
