#if os(macOS)
import AppKit
#endif
import AVFoundation
import WebKit

/// Opt-in hardware check. A local, nonpersistent page counts frames and plays only synthetic silence.
@main
struct VoiceAudioCheck {
    private struct Failure: Error, CustomStringConvertible {
        let description: String
        init(_ message: String) { description = message }
    }

    @MainActor
    static func main() async {
        do {
            let arguments = CommandLine.arguments.dropFirst()
            if arguments.elementsEqual(["--formats"]) {
                try checkFormats()
                return
            }
            guard arguments.elementsEqual(["--microphone"]) else {
                throw Failure("Pass --formats for offline checks or --microphone to use the default devices.")
            }
            #if os(macOS)
            NSApplication.shared.setActivationPolicy(.prohibited)
            #endif
            let settings = WKWebViewConfiguration()
            settings.websiteDataStore = .nonPersistent()
            let view = WKWebView(frame: .zero, configuration: settings)
            view.loadHTMLString(
                #"<meta http-equiv="Content-Security-Policy" content="default-src 'none'">"#,
                baseURL: URL(string: "http://127.0.0.1/")
            )
            let deadline = ContinuousClock.now + .seconds(5)
            while view.isLoading && ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(20))
            }
            guard !view.isLoading else { throw Failure("The local test page did not load.") }
            _ = try await view.evaluateJavaScript("location.hash = '/read/audio-check'")
            let devices = Devices()
            let audio = VoiceAudio(makeGraph: devices.makeGraph)
            try await check(audio, devices: devices, in: view)
            devices.refuseProcessing = true
            try await check(audio, devices: devices, in: view)
        } catch {
            print("Voice check failed. \(error)")
            exit(1)
        }
    }

    /// Exercise the real capture converter and the playback mixer without opening any devices.
    private static func checkFormats() throws {
        let devices: [(Double, AVAudioChannelCount, Double)] = [
            (8_000, 1, 8_000), (16_000, 1, 16_000), (22_050, 1, 44_100),
            (24_000, 1, 48_000), (32_000, 1, 48_000), (44_100, 2, 48_000),
            (48_000, 9, 44_100), (88_200, 2, 48_000), (96_000, 4, 44_100), (192_000, 2, 96_000),
        ]
        for (rate, channels, speakerRate) in devices {
            let input: AVAudioFormat
            if channels > 2 {
                let layout = AVAudioChannelLayout(layoutTag: kAudioChannelLayoutTag_DiscreteInOrder | channels)!
                input = AVAudioFormat(standardFormatWithSampleRate: rate, channelLayout: layout)
            } else {
                input = AVAudioFormat(standardFormatWithSampleRate: rate, channels: channels)!
            }
            let output = AVAudioFormat(standardFormatWithSampleRate: speakerRate, channels: 2)!
            for processing in [true, false] {
                let formats = try VoiceFormats(input: input, output: output, processing: processing)
                guard formats.capture.sampleRate == rate,
                      processing ? (formats.capture == formats.render && formats.capture.channelCount == 1)
                                 : (formats.capture == input && formats.render == output)
                else { throw Failure("Incorrect device format negotiation at \(rate) Hz.") }
                try checkCapture(formats.capture)
                try checkPlayback(formats, processing: processing)
            }
            print("Passed \(Int(rate)) Hz / \(channels) channels to \(Int(speakerRate)) Hz.")
        }
        for type in [AVAudioCommonFormat.pcmFormatInt16, .pcmFormatInt32, .pcmFormatFloat32] {
            for interleaved in [false, true] {
                let format = AVAudioFormat(
                    commonFormat: type, sampleRate: 44_100, channels: 2, interleaved: interleaved
                )!
                try checkCapture(format)
            }
        }
        print("Passed interleaved and planar stereo PCM with 16-bit, 32-bit and float samples.")
        let device = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 1)!
        let actual = AVAudioFormat(standardFormatWithSampleRate: 16_000, channels: 1)!
        try checkCapture(actual, initial: device)
        print("The converter followed a changed input format on the first buffer.")
        do {
            _ = try VoiceFormats(input: AVAudioFormat(), output: device, processing: true)
            throw Failure("Missing microphone was accepted.")
        } catch VoiceDeviceError.noInput {}
        do {
            _ = try VoiceFormats(input: device, output: AVAudioFormat(), processing: false)
            throw Failure("Missing playback device was accepted.")
        } catch VoiceDeviceError.noOutput {}
        print("Unavailable input and output were distinguished.")
    }

    private static func checkCapture(_ format: AVAudioFormat, initial: AVAudioFormat? = nil) throws {
        var converter = try VoiceFrames(source: initial ?? format)
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1024)!
        var frames = 0
        var bytes = Data()
        let total = Int(format.sampleRate / 2)
        while frames < total {
            let count = min(1024, total - frames)
            buffer.frameLength = AVAudioFrameCount(count)
            // Only the last channel carries a signal, as on a multichannel USB interface.
            for channel in 0..<Int(format.channelCount) {
                for i in 0..<count {
                    let phase = 440 * Double(frames + i) / format.sampleRate
                    let amplitude = channel == Int(format.channelCount) - 1 ? sin(phase * 2 * .pi) : 0
                    let index = i * buffer.stride
                    switch format.commonFormat {
                    case .pcmFormatFloat32: buffer.floatChannelData![channel][index] = Float(amplitude)
                    case .pcmFormatInt16: buffer.int16ChannelData![channel][index] = Int16(amplitude * 32_767)
                    case .pcmFormatInt32: buffer.int32ChannelData![channel][index] = Int32(amplitude * 2_147_483_647)
                    default: throw Failure("Unsupported test format.")
                    }
                }
            }
            guard let pcm = converter.convert(buffer) else { throw Failure("Could not convert \(format).") }
            bytes.append(pcm)
            frames += count
        }
        let samples = bytes.withUnsafeBytes { Array($0.bindMemory(to: Int16.self)) }
        let cycles = zip(samples, samples.dropFirst()).count { $0.0 <= 0 && $0.1 > 0 }
        guard abs(samples.count - 12_000) < 120, abs(cycles - 220) < 5 else {
            throw Failure("Wrong PCM duration or pitch for \(format). Frames \(samples.count), cycles \(cycles).")
        }
    }

    private static func checkPlayback(_ formats: VoiceFormats, processing: Bool) throws {
        let graph = VoiceAudioGraph(processing: processing)
        let engine = graph.playback
        try engine.enableManualRenderingMode(.offline, format: formats.render, maximumFrameCount: 1024)
        defer { graph.stop() }
        try graph.connectPlayback(formats)
        try engine.start()
        let packet = AVAudioPCMBuffer(pcmFormat: graph.player.outputFormat(forBus: 0), frameCapacity: 4800)!
        packet.frameLength = packet.frameCapacity
        for i in 0..<Int(packet.frameLength) { packet.floatChannelData![0][i] = 0.25 }
        graph.player.scheduleBuffer(packet)
        graph.player.play()
        let out = AVAudioPCMBuffer(pcmFormat: formats.render, frameCapacity: 1024)!
        let status = try engine.renderOffline(1024, to: out)
        guard status == .success, out.frameLength == 1024, abs(out.floatChannelData![0][900]) > 0.05 else {
            throw Failure("The mixer did not render the model audio at \(formats.render).")
        }
    }

    /// Trigger a real engine stop without changing the user's system-wide audio defaults.
    @MainActor
    private final class Devices {
        var refuseProcessing = false
        var attempts = 0
        weak var current: VoiceAudioGraph?

        func makeGraph(processing: Bool) throws -> VoiceAudioGraph {
            attempts += 1
            if processing && refuseProcessing { throw VoiceDeviceError.format }
            let graph = VoiceAudioGraph(processing: processing)
            current = graph
            return graph
        }

        func change() throws {
            guard let current, current.running else { throw Failure("No running audio graph.") }
            current.capture.stop()
            for _ in 0..<2 {
                NotificationCenter.default.post(name: .AVAudioEngineConfigurationChange, object: current.capture)
            }
        }
    }

    @MainActor
    private static func check(_ audio: VoiceAudio, devices: Devices, in view: WKWebView) async throws {
        let id = UUID().uuidString
        _ = try await view.callAsyncJavaScript("""
            window.sampleCount = 0;
            window.played = 0;
            window.failed = false;
            window.switches = 0;
            window.outputMode = '';
            window.margentVoiceInput = (owner, kind, data) => {
                if (owner !== id || kind === 'failed') window.failed = true;
                if (kind === 'audio') window.sampleCount += atob(data).length / 2;
                if (kind === 'played') window.played = data;
                if (kind === 'route') {
                    window.outputMode = data;
                    if (data === 'switching') window.switches++;
                }
            };
            """, arguments: ["id": id], contentWorld: .page)

        @discardableResult
        func send(_ command: String, _ values: [String: Any] = [:]) async throws -> Any? {
            var message = values
            message["command"] = command
            message["id"] = id
            let (result, error) = await audio.handle(message, in: view)
            if let error { throw Failure("\(command) failed. \(error)") }
            return result
        }

        func count() async throws -> Int {
            guard let frames = try await view.evaluateJavaScript("failed ? -1 : sampleCount") as? Int, frames >= 0
            else { throw Failure("The audio bridge stopped or delivered an unexpected frame.") }
            return frames
        }

        func waitFor(_ expression: String) async throws {
            let deadline = ContinuousClock.now + .seconds(7)
            while ContinuousClock.now < deadline {
                if try await view.evaluateJavaScript(expression) as? Bool == true { return }
                try await Task.sleep(for: .milliseconds(40))
            }
            throw Failure("The audio bridge did not reach the expected state (\(expression)).")
        }

        defer { audio.stop() }
        let status = try await send("start")
        guard status as? String == "ready" else {
            throw Failure("The microphone is unavailable or permission was denied.")
        }
        try await send("play", ["sequence": 1, "data": Data(count: 1920).base64EncodedString()])
        try await waitFor("sampleCount > 0 && played === 1")
        let mode = try await view.evaluateJavaScript("outputMode") as? String
        if devices.refuseProcessing && mode != "direct" { throw Failure("No direct audio fallback.") }
        try await send("mute", ["muted": true])
        try await Task.sleep(for: .milliseconds(120))
        let paused = try await count()
        try devices.change()
        try await waitFor("outputMode === 'switching'")
        try await send("play", ["sequence": 2, "data": Data(count: 1920).base64EncodedString()])
        try await waitFor("switches === 1 && outputMode !== 'switching' && played === 2")
        guard try await send("cut") as? Int == 80 else { throw Failure("Lost the playback position at switch.") }
        try await Task.sleep(for: .milliseconds(250))
        guard try await count() == paused else { throw Failure("Input continued while muted.") }
        try await send("mute", ["muted": false])
        try await Task.sleep(for: .milliseconds(450))
        let total = try await count()
        guard total > paused else { throw Failure("Input did not resume.") }
        let attempts = devices.attempts
        try devices.change()
        try await waitFor("outputMode === 'switching'")
        try await send("stop")
        let stopped = try await count()
        try await Task.sleep(for: .milliseconds(250))
        guard try await count() == stopped, devices.attempts == attempts else {
            throw Failure("The microphone resumed after stop.")
        }
        print("Received \(stopped) PCM frames in \(mode ?? "unknown") mode. Playback, muted switch, resume and stop succeeded.")
    }
}
