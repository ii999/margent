import AVFoundation
import OSLog
#if os(macOS)
import CoreAudio
#endif

/// Follow the system's selected devices. Engine notifications cover format changes on the same device.
@MainActor
final class VoiceAudioRoute {
    private static let log = Logger(subsystem: "app.margent.Margent", category: "voice")

    #if os(macOS)
    private let system = AudioObjectID(kAudioObjectSystemObject)
    private var listeners: [(AudioObjectPropertyAddress, AudioObjectPropertyListenerBlock)] = []

    func activate(changed: @escaping @MainActor () -> Void, interrupted: @escaping @MainActor () -> Void) throws {
        for selector in [kAudioHardwarePropertyDefaultInputDevice, kAudioHardwarePropertyDefaultOutputDevice] {
            var address = AudioObjectPropertyAddress(
                mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain
            )
            let listener: AudioObjectPropertyListenerBlock = { _, _ in
                Task { @MainActor in changed() }
            }
            let status = AudioObjectAddPropertyListenerBlock(system, &address, .main, listener)
            if status == noErr {
                listeners.append((address, listener))
            } else {
                Self.log.warning("Default device monitoring failed (\(status)). Listening for engine changes only.")
            }
        }
    }

    func deactivate() {
        for (var address, listener) in listeners {
            let status = AudioObjectRemovePropertyListenerBlock(system, &address, .main, listener)
            if status != noErr { Self.log.warning("Could not remove audio device listener (\(status)).") }
        }
        listeners.removeAll()
    }
    #else
    private let session = AVAudioSession.sharedInstance()
    private var active = false
    private var observers: [NSObjectProtocol] = []
    private var ports: [String] = []

    private var currentPorts: [String] {
        let route = session.currentRoute
        return (route.inputs + route.outputs).map(\.uid)
    }

    func activate(changed: @escaping @MainActor () -> Void, interrupted: @escaping @MainActor () -> Void) throws {
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP, .allowBluetoothA2DP])
        try session.setActive(true)
        active = true
        // The temporary speaker override expires when an accessory becomes the new route.
        let route = session.currentRoute
        if route.inputs.first?.portType == .builtInMic, route.outputs.first?.portType == .builtInReceiver {
            do {
                try session.overrideOutputAudioPort(.speaker)
            } catch {
                Self.log.warning("Could not select the built-in speaker. Keeping the system audio route.")
            }
        }
        ports = currentPorts
        let center = NotificationCenter.default
        observers.append(center.addObserver(
            forName: AVAudioSession.routeChangeNotification, object: session, queue: nil
        ) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.active else { return }
                let next = self.currentPorts
                guard next != self.ports else { return }
                self.ports = next
                changed()
            }
        })
        observers.append(center.addObserver(
            forName: AVAudioSession.interruptionNotification, object: session, queue: nil
        ) { notification in
            guard let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  AVAudioSession.InterruptionType(rawValue: raw) == .began else { return }
            Task { @MainActor in interrupted() }
        })
    }

    func deactivate() {
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers.removeAll()
        guard active else { return }
        active = false
        do {
            try session.setActive(false, options: .notifyOthersOnDeactivation)
        } catch {
            Self.log.error("Could not deactivate the audio session after the microphone stopped.")
        }
    }
    #endif
}
