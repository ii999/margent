import AVFoundation
import SwiftUI
import VisionKit

/// The system delivers the selected text only when the reader requests a paste.
struct PairingPasteButton: View {
    let onPaste: (Data) -> Void
    let onMissingCode: () -> Void

    var body: some View {
        PasteButton(payloadType: String.self) { values in
            guard let text = values.first?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !text.isEmpty else {
                onMissingCode()
                return
            }
            onPaste(Data(text.utf8))
        }
        .accessibilityLabel(L("scan.pasteCode"))
        .keyboardShortcut("v", modifiers: .command)
    }
}

/// Scans the desktop's pairing code with the camera, or explains how to allow the camera.
struct PairingScanner: View {
    let onScan: (Data) -> Void
    let onMissingCode: () -> Void
    let onCancel: () -> Void
    @State private var access = AVCaptureDevice.authorizationStatus(for: .video)
    @State private var scannerFailed = false
    @State private var submitted = false

    var body: some View {
        NavigationStack {
            Group {
                if !DataScannerViewController.isSupported || scannerFailed {
                    unavailable
                } else if access == .authorized {
                    ZStack(alignment: .bottom) {
                        CodeScanner(onScan: deliverScan, onFailure: { scannerFailed = true })
                            .ignoresSafeArea(edges: .bottom)
                        AdaptiveGlassContainer {
                            Label(L("scan.help"), systemImage: "qrcode.viewfinder")
                                .font(.callout.weight(.medium))
                                .lineSpacing(2)
                                .fixedSize(horizontal: false, vertical: true)
                                .multilineTextAlignment(.center)
                                .padding(.horizontal, 18)
                                .padding(.vertical, 11)
                                .liquidGlassCard(cornerRadius: 22)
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
            .sensoryFeedback(.impact(weight: .light), trigger: submitted)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L("action.cancel"), action: onCancel)
                }
                if DataScannerViewController.isSupported && access == .authorized && !scannerFailed {
                    ToolbarItem(placement: .primaryAction) {
                        PairingPasteButton(onPaste: deliverScan, onMissingCode: onMissingCode)
                            .labelStyle(.titleOnly)
                    }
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

    private var cameraHelp: String {
        if scannerFailed { return L("scan.camera.failed") }
        return DataScannerViewController.isSupported ? L("scan.camera.denied") : L("scan.camera.unsupported")
    }

    private var unavailable: some View {
        ContentUnavailableView {
            Label {
                Text(verbatim: L("scan.camera.title"))
            } icon: {
                Image(systemName: "camera")
            }
        } description: {
            Text(verbatim: cameraHelp)
        } actions: {
            AdaptiveGlassContainer(spacing: 10) {
                if DataScannerViewController.isSupported && access != .authorized {
                    Button(L("action.openSettings")) {
                        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                    }
                    .liquidGlassButton(prominent: true)
                    .buttonBorderShape(.capsule)
                }
                PairingPasteButton(onPaste: deliverScan, onMissingCode: onMissingCode)
                    .controlSize(.large)
                    .buttonBorderShape(.capsule)
            }
        }
    }

    private func deliverScan(_ payload: Data) {
        guard !submitted else { return }
        submitted = true
        onScan(payload)
    }
}

private struct CodeScanner: UIViewControllerRepresentable {
    let onScan: (Data) -> Void
    let onFailure: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onScan: onScan, onFailure: onFailure) }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            qualityLevel: .balanced,
            isHighlightingEnabled: true
        )
        scanner.delegate = context.coordinator
        do {
            try scanner.startScanning()
        } catch {
            Task { @MainActor in onFailure() }
        }
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {}

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) {
        scanner.stopScanning()
    }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let onScan: (Data) -> Void
        private var done = false
        let onFailure: () -> Void

        init(onScan: @escaping (Data) -> Void, onFailure: @escaping () -> Void) {
            self.onScan = onScan
            self.onFailure = onFailure
        }

        func dataScanner(_ scanner: DataScannerViewController, becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable) {
            guard !done else { return }
            done = true
            onFailure()
        }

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
