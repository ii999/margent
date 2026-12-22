import AVFoundation
import Synchronization

enum VoiceDeviceError: String, Error {
    case noInput
    case noOutput
    case format
    case stopped
}

/// Voice processing has one shared client format. Ordinary device I/O can have two unrelated clocks.
struct VoiceFormats {
    nonisolated static let sampleRate = 24_000.0
    let capture: AVAudioFormat
    let render: AVAudioFormat

    nonisolated static func available(_ format: AVAudioFormat) -> Bool {
        format.channelCount > 0 && format.sampleRate > 0 && format.sampleRate.isFinite
    }

    init(input: AVAudioFormat, output: AVAudioFormat, processing: Bool) throws {
        guard Self.available(input) else { throw VoiceDeviceError.noInput }
        guard Self.available(output) else { throw VoiceDeviceError.noOutput }
        if processing {
            guard let shared = AVAudioFormat(standardFormatWithSampleRate: input.sampleRate, channels: 1)
            else { throw VoiceDeviceError.format }
            capture = shared
            render = shared
        } else {
            capture = input
            render = output
        }
    }
}

/// The converter belongs to one tap. Do not reuse its sample history across device changes.
nonisolated struct VoiceFrames {
    private let source: AVAudioFormat
    private let converter: AVAudioConverter
    private let scale: Double

    init(source: AVAudioFormat) throws {
        guard VoiceFormats.available(source) else { throw VoiceDeviceError.noInput }
        let mono = source.channelCount == 1
            ? source
            : AVAudioFormat(standardFormatWithSampleRate: source.sampleRate, channels: 1)
        guard let mono, let target = AVAudioFormat(
            commonFormat: .pcmFormatInt16, sampleRate: VoiceFormats.sampleRate, channels: 1, interleaved: false
        ), let converter = AVAudioConverter(from: mono, to: target) else { throw VoiceDeviceError.format }
        self.source = source
        self.converter = converter
        scale = target.sampleRate / source.sampleRate
    }

    // Layout-based downmixing may discard discrete USB channels without speaker labels.
    private func mono(_ input: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        let channels = Int(source.channelCount)
        if channels == 1 { return input }
        guard let mixed = AVAudioPCMBuffer(pcmFormat: converter.inputFormat, frameCapacity: input.frameLength),
              let output = mixed.floatChannelData?[0] else { return nil }
        mixed.frameLength = input.frameLength
        let stride = input.stride
        func mix<T>(_ samples: UnsafePointer<UnsafeMutablePointer<T>>, asFloat: (T) -> Float) {
            for frame in 0..<Int(input.frameLength) {
                var total: Float = 0
                for channel in 0..<channels { total += asFloat(samples[channel][frame * stride]) }
                output[frame] = total / Float(channels)
            }
        }
        if let data = input.floatChannelData { mix(data) { $0 } }
        else if let data = input.int16ChannelData { mix(data) { Float($0) / 32_768 } }
        else if let data = input.int32ChannelData { mix(data) { Float($0) / 2_147_483_648 } }
        else { return nil }
        return mixed
    }

    mutating func convert(_ buffer: AVAudioPCMBuffer) -> Data? {
        if buffer.frameLength == 0 { return Data() }
        // A Bluetooth route may finish switching profiles between setup and the first tap.
        if buffer.format != source {
            guard let updated = try? VoiceFrames(source: buffer.format) else { return nil }
            self = updated
        }
        guard let input = mono(buffer) else { return nil }
        let size = AVAudioFrameCount(ceil(Double(input.frameLength) * scale)) + 32
        guard let output = AVAudioPCMBuffer(pcmFormat: converter.outputFormat, frameCapacity: size)
        else { return nil }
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
        guard status != .error, let samples = output.int16ChannelData?[0] else { return nil }
        return Data(bytes: samples, count: Int(output.frameLength) * 2)
    }

    static func install(
        on input: AVAudioInputNode, format: AVAudioFormat, processing: Bool,
        send: @escaping @Sendable (Data?) -> Void
    ) throws {
        // For unprocessed input, leave channel selection and the sample rate to the device.
        let tapFormat = processing ? format : nil
        if #available(macOS 27, iOS 27, *) {
            let state = Mutex(try VoiceFrames(source: format))
            try input.installAudioTap(onBus: 0, bufferSize: 1024, format: tapFormat) { buffer, _ in
                let data = state.withLock { $0.convert(AVAudioPCMBuffer(copying: buffer)) }
                send(data)
            }
        } else {
            var state = try VoiceFrames(source: format)
            input.installTap(onBus: 0, bufferSize: 1024, format: tapFormat) { buffer, _ in
                send(state.convert(buffer))
            }
        }
    }
}

/// Owns a single device configuration. A new route gets new engines, taps and converters.
@MainActor
final class VoiceAudioGraph {
    let processing: Bool
    let capture = AVAudioEngine()
    let playback: AVAudioEngine
    let player = AVAudioPlayerNode()
    private var observing: [NSObjectProtocol] = []
    private var installed = false
    private var hasInput = false
    private var conversionFailed = false

    init(processing: Bool) {
        self.processing = processing
        #if os(macOS)
        playback = processing ? capture : AVAudioEngine()
        #else
        playback = capture
        #endif
    }

    var running: Bool { capture.isRunning && playback.isRunning }

    func start(
        muted: Bool,
        receive: @escaping @MainActor (Data?) -> Void,
        changed: @escaping @MainActor () -> Void
    ) throws {
        do {
            let input = capture.inputNode
            guard VoiceFormats.available(input.inputFormat(forBus: 0)) else { throw VoiceDeviceError.noInput }
            if processing { try input.setVoiceProcessingEnabled(true) }
            let output = playback.outputNode
            // Query the active hardware before the mixer negotiates its own connection format.
            let formats = try VoiceFormats(
                input: input.outputFormat(forBus: 0),
                output: output.outputFormat(forBus: 0),
                processing: processing
            )
            try connectPlayback(formats)
            if processing { input.isVoiceProcessingInputMuted = muted }
            try VoiceFrames.install(on: input, format: formats.capture, processing: processing) { [weak self] data in
                Task { @MainActor in
                    guard let self, self.installed else { return }
                    if data == nil { self.conversionFailed = true }
                    if data?.isEmpty == false { self.hasInput = true }
                    receive(data)
                }
            }
            installed = true
            try playback.start()
            if playback !== capture { try capture.start() }
            guard running else { throw VoiceDeviceError.stopped }
            for engine in capture === playback ? [capture] : [capture, playback] {
                let observer = NotificationCenter.default.addObserver(
                    forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil
                ) { _ in
                    // Core Audio may still hold its configuration lock until this callback returns.
                    Task { @MainActor in changed() }
                }
                observing.append(observer)
            }
        } catch {
            stop()
            throw error
        }
    }

    /// A device can report a running engine before it delivers any buffers. Silence is a valid buffer.
    func waitForInput() async throws {
        let deadline = ContinuousClock.now + .seconds(2)
        while running && !hasInput && !conversionFailed && ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        guard running else { throw VoiceDeviceError.stopped }
        guard !conversionFailed else { throw VoiceDeviceError.format }
        guard hasInput else { throw VoiceDeviceError.noInput }
    }

    func connectPlayback(_ formats: VoiceFormats) throws {
        guard let wire = AVAudioFormat(standardFormatWithSampleRate: VoiceFormats.sampleRate, channels: 1)
        else { throw VoiceDeviceError.format }
        playback.attach(player)
        let mixer = playback.mainMixerNode
        try connect(player, to: mixer, format: wire)
        if processing { try connect(mixer, to: playback.outputNode, format: formats.render) }
    }

    private func connect(_ source: AVAudioNode, to destination: AVAudioNode, format: AVAudioFormat) throws {
        if #available(macOS 27, iOS 27, *) {
            try playback.connectNode(source, to: destination, format: format)
        } else {
            playback.connect(source, to: destination, format: format)
        }
    }

    func mute(_ muted: Bool) {
        if processing { capture.inputNode.isVoiceProcessingInputMuted = muted }
    }

    func stop() {
        for observer in observing { NotificationCenter.default.removeObserver(observer) }
        observing.removeAll()
        if installed {
            capture.inputNode.removeTap(onBus: 0)
            installed = false
        }
        if player.engine != nil { player.stop() }
        capture.stop()
        if capture !== playback { playback.stop() }
    }
}
