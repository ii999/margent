import AVFoundation
import SwiftUI
import VisionKit

/// Scans the desktop's pairing code with the camera, or explains how to allow the camera.
struct PairingScanner: View {
    let onScan: (Data) -> Void
    let onCancel: () -> Void
    @State private var access = AVCaptureDevice.authorizationStatus(for: .video)

    var body: some View {
        NavigationStack {
            Group {
                if !DataScannerViewController.isSupported {
                    unavailable
                } else if access == .authorized {
                    ZStack(alignment: .bottom) {
                        CodeScanner(onScan: onScan).ignoresSafeArea(edges: .bottom)
                        Text(verbatim: L("scan.help"))
                            .font(.callout)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 16)
                            .padding(.vertical, 10)
                            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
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
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L("action.cancel"), action: onCancel)
                }
                #if DEBUG
                ToolbarItem(placement: .primaryAction) {
                    // Development builds accept a code from the clipboard, which the simulator
                    // can receive with `xcrun simctl pbcopy`.
                    Button(L("scan.paste")) {
                        if let text = UIPasteboard.general.string { onScan(Data(text.utf8)) }
                    }
                }
                #endif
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
            if DataScannerViewController.isSupported {
                Button(L("action.openSettings")) {
                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                }
                .buttonStyle(.borderedProminent)
            }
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
