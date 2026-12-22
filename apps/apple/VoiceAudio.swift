import AVFoundation
import OSLog
import WebKit

/// One reader owns the input tap and the playback clock for the duration of a call.
@MainActor
final class VoiceAudio {
    private static let log = Logger(subsystem: "app.margent.Margent", category: "voice")
    private weak var view: WKWebView?
    private var owner: String?
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var output: AVAudioFormat?
    private var observer: NSObjectProtocol?
    private var muted = false
    #if os(iOS)
    private var activated = false
    private var interruption: NSObjectProtocol?
    #endif
    private var scheduled = 0
    private var lastSequence = 0

    func handle(_ message: [String: Any], in webView: WKWebView) async -> (Any?, String?) {
        guard let id = message["id"] as? String, UUID(uuidString: id) != nil,
              let command = message["command"] as? String else { return (nil, "Invalid audio request.") }
        if command == "start" {
            guard webView.url?.fragment(percentEncoded: false)?.hasPrefix("/read/") == true
            else { return (nil, "Open a document to use voice.") }
            stop()
            owner = id
            view = webView
            let granted = await AVCaptureDevice.requestAccess(for: .audio)
            guard owner == id else { return ("cancelled", nil) }
            guard granted else {
                stop()
                return ("denied", nil)
            }
            do {
                try start(id)
                return ("ready", nil)
            } catch {
                stop()
                return (nil, "Could not start the audio device.")
            }
        }
        guard owner == id else { return (nil, command == "stop" ? nil : "Voice session ended.") }
        switch command {
        case "mute":
            muted = message["muted"] as? Bool ?? true
            engine?.inputNode.isVoiceProcessingInputMuted = muted
        case "play":
            guard let base64 = message["data"] as? String, let bytes = Data(base64Encoded: base64),
                  let sequence = message["sequence"] as? Int, let output, let player,
                  !bytes.isEmpty, bytes.count.isMultiple(of: 2), bytes.count <= 4 * 1024 * 1024,
                  let buffer = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: AVAudioFrameCount(bytes.count / 2)),
                  let channel = buffer.floatChannelData?[0]
            else { return (nil, "Invalid playback frame.") }
            buffer.frameLength = buffer.frameCapacity
            bytes.withUnsafeBytes { raw in
                for index in 0..<Int(buffer.frameLength) {
                    let sample = raw.loadUnaligned(fromByteOffset: index * 2, as: Int16.self)
                    channel[index] = Float(Int16(littleEndian: sample)) / 32768
                }
            }
            scheduled += Int(buffer.frameLength)
            lastSequence = sequence
            player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
                Task { @MainActor in
                    guard let self, self.owner == id, self.lastSequence == sequence else { return }
                    self.notify("played", data: sequence)
                }
            }
            if !player.isPlaying { player.play() }
        case "cut":
            return (cut(), nil)
        case "stop":
            stop()
        default:
            return (nil, "Unknown audio request.")
        }
        return (true, nil)
    }

    private func start(_ id: String) throws {
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker])
        try session.setActive(true)
        activated = true
        interruption = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification, object: session, queue: .main
        ) { [weak self] notification in
            guard let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  AVAudioSession.InterruptionType(rawValue: raw) == .began else { return }
            Task { @MainActor in
                if self?.owner == id { self?.interrupt() }
            }
        }
        #endif

        let engine = AVAudioEngine()
        let input = engine.inputNode
        try input.setVoiceProcessingEnabled(true)
        let source = input.outputFormat(forBus: 0)
        guard source.sampleRate > 0, source.channelCount > 0,
              let tap = VoiceFrames(source: source),
              let output = AVAudioFormat(standardFormatWithSampleRate: 24_000, channels: 1)
        else { throw VoiceAudioError.noDevice }
        let player = AVAudioPlayerNode()
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: output)
        self.engine = engine
        self.player = player
        self.output = output
        muted = false
        input.installTap(onBus: 0, bufferSize: 1024, format: source, block: tap.make { [weak self] data in
            Task { @MainActor in
                guard let self, self.owner == id, !self.muted else { return }
                guard let data else {
                    self.interrupt()
                    return
                }
                self.notify("audio", data: data)
            }
        })
        engine.prepare()
        try engine.start()
        observer = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                if self?.owner == id, self?.engine?.isRunning != true { self?.interrupt() }
            }
        }
    }

    private func notify(_ kind: String, data: Any) {
        guard let owner, let view else { stop(); return }
        Task { @MainActor [weak self] in
            guard kind == "failed" || self?.owner == owner else { return }
            do {
                let delivered = try await view.callAsyncJavaScript(
                    "if (!window.margentVoiceInput) return false; window.margentVoiceInput(id, kind, data); return true",
                    arguments: ["id": owner, "kind": kind, "data": data], contentWorld: .page
                )
                if delivered as? Bool == true { return }
            } catch {
                Self.log.warning("The reader stopped accepting audio. Closing the microphone.")
            }
            if self?.owner == owner { self?.stop() }
        }
    }

    private func cut() -> Int {
        var frames = 0
        if let player, let time = player.lastRenderTime, let position = player.playerTime(forNodeTime: time) {
            frames = min(scheduled, max(0, Int(position.sampleTime)))
        }
        lastSequence = 0
        player?.stop()
        scheduled = 0
        return frames / 24
    }

    func interrupt() {
        guard owner != nil else { return }
        notify("failed", data: 0)
        stop()
    }

    func stop() {
        if let observer { NotificationCenter.default.removeObserver(observer) }
        observer = nil
        owner = nil
        view = nil
        _ = cut()
        player = nil
        output = nil
        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop()
        engine = nil
        #if os(iOS)
        if let interruption { NotificationCenter.default.removeObserver(interruption) }
        interruption = nil
        if activated {
            activated = false
            do {
                try AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            } catch {
                Self.log.error("Could not deactivate the audio session after the microphone stopped.")
            }
        }
        #endif
    }
}

private enum VoiceAudioError: Error { case noDevice }

/// Conversion happens on the serial input tap. Only immutable PCM data crosses to the main actor.
private nonisolated final class VoiceFrames {
    private let converter: AVAudioConverter
    private let format: AVAudioFormat
    private let scale: Double

    init?(source: AVAudioFormat) {
        guard let target = AVAudioFormat(
            commonFormat: .pcmFormatInt16, sampleRate: 24_000, channels: 1, interleaved: false
        ), let converter = AVAudioConverter(from: source, to: target) else { return nil }
        self.converter = converter
        format = target
        scale = target.sampleRate / source.sampleRate
    }

    func make(_ send: @escaping @Sendable (String?) -> Void) -> AVAudioNodeTapBlock {
        { [self] input, _ in
            let size = AVAudioFrameCount(ceil(Double(input.frameLength) * scale)) + 32
            guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: size) else {
                send(nil)
                return
            }
            var fed = false
            var error: NSError?
            let status = converter.convert(to: output, error: &error) { _, sourceStatus in
                if fed {
                    sourceStatus.pointee = .noDataNow
                    return nil
                }
                fed = true
                sourceStatus.pointee = .haveData
                return input
            }
            guard status != .error, let samples = output.int16ChannelData?[0] else {
                send(nil)
                return
            }
            if output.frameLength > 0 {
                send(Data(bytes: samples, count: Int(output.frameLength) * 2).base64EncodedString())
            }
        }
    }
}
