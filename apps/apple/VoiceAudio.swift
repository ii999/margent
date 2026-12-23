import AVFoundation
import OSLog
import WebKit

/// One reader owns the call. A hardware change replaces just the local audio graph.
@MainActor
final class VoiceAudio {
    private static let log = Logger(subsystem: "app.margent.Margent", category: "voice")
    private let route = VoiceAudioRoute()
    private let makeGraph: @MainActor (Bool) throws -> VoiceAudioGraph
    private weak var view: WKWebView?
    private var owner: String?
    private var graph: VoiceAudioGraph?
    private var starting: VoiceAudioGraph?
    private var recovery: Task<Void, Never>?
    private var muted = false
    private let replies = VoiceReplies()

    init(makeGraph: @escaping @MainActor (Bool) throws -> VoiceAudioGraph = VoiceAudioGraph.init(processing:)) {
        self.makeGraph = makeGraph
    }

    func handle(_ message: [String: Any], in webView: WKWebView) async -> (Any?, String?) {
        guard let id = message["id"] as? String, UUID(uuidString: id) != nil,
              let command = message["command"] as? String else { return (nil, "Invalid audio request.") }
        if command == "start" {
            guard webView.url?.fragment(percentEncoded: false)?.hasPrefix("/read/") == true
            else { return (nil, "Open a document to use voice.") }
            stop()
            owner = id
            view = webView
            muted = false
            let granted = await AVCaptureDevice.requestAccess(for: .audio)
            guard owner == id else { return ("cancelled", nil) }
            guard granted else {
                stop()
                return ("denied", nil)
            }
            do {
                try route.activate(
                    changed: { [weak self] in
                        if self?.owner == id { self?.changeRoute() }
                    },
                    interrupted: { [weak self] in
                        if self?.owner == id { self?.interrupt() }
                    }
                )
                try await connect(id)
                return ("ready", nil)
            } catch {
                guard owner == id else { return ("cancelled", nil) }
                stop()
                return (failureReason(error), nil)
            }
        }
        guard owner == id else { return (nil, command == "stop" ? nil : "Voice session ended.") }
        switch command {
        case "mute":
            muted = message["muted"] as? Bool ?? true
            graph?.mute(muted)
            starting?.mute(muted)
        case "play":
            guard let base64 = message["data"] as? String, let bytes = Data(base64Encoded: base64),
                  let sequence = message["sequence"] as? Int, !bytes.isEmpty,
                  bytes.count.isMultiple(of: 2), bytes.count <= 4 * 1024 * 1024
            else { return (nil, "Invalid playback frame.") }
            if graph?.running == false { changeRoute() }
            do {
                try replies.append(bytes, sequence: sequence)
            } catch {
                // The output can stop after checking isRunning but before starting the player.
                Self.log.warning("Playback could not start. Reopening the current audio route.")
                changeRoute()
            }
        case "cut":
            return (replies.cut(), nil)
        case "stop":
            stop()
        default:
            return (nil, "Unknown audio request.")
        }
        return (true, nil)
    }

    /// Allow transient zero-channel formats to settle, then try independent device formats.
    private func connect(_ id: String) async throws {
        let attempts = [(0, true), (250, true), (650, false), (1_200, false)]
        for (index, attempt) in attempts.enumerated() {
            let (delay, processing) = attempt
            if delay > 0 { try await Task.sleep(for: .milliseconds(delay)) }
            guard owner == id, !Task.isCancelled, AVCaptureDevice.authorizationStatus(for: .audio) == .authorized,
                  view?.url?.fragment(percentEncoded: false)?.hasPrefix("/read/") == true
            else { throw CancellationError() }
            do {
                try await openGraph(processing: processing)
                notify("route", data: processing ? "processed" : "direct")
                return
            } catch {
                guard owner == id, !Task.isCancelled else { throw CancellationError() }
                let failure = error as NSError
                Self.log.warning("Voice graph failed. Processing: \(processing), error: \(failure.domain, privacy: .public) \(failure.code).")
                if index == attempts.count - 1 { throw error }
            }
        }
    }

    private func openGraph(processing: Bool) async throws {
        let next = try makeGraph(processing)
        try next.start(
            muted: muted,
            receive: { [weak self, weak next] data in
                guard let self, let next, self.graph === next, !self.muted else { return }
                guard let data else {
                    self.changeRoute()
                    return
                }
                if !data.isEmpty { self.notify("audio", data: data.base64EncodedString()) }
            },
            changed: { [weak self, weak next] in
                guard let next, self?.graph === next, !next.running else { return }
                self?.changeRoute()
            }
        )
        starting = next
        defer { if starting === next { starting = nil } }
        do {
            if !muted { try await next.waitForInput() }
            guard starting === next, !Task.isCancelled else { throw CancellationError() }
            try replies.attach(next.player) { [weak self] sequence in
                self?.notify("played", data: sequence)
            }
            graph = next
        } catch {
            if starting === next {
                replies.detach()
                next.stop()
            }
            throw error
        }
    }

    private func changeRoute() {
        // A second switch can invalidate a candidate before its first microphone buffer.
        if let starting {
            starting.stop()
            return
        }
        guard let id = owner, let old = graph else { return }
        graph = nil
        replies.detach()
        old.stop()
        notify("route", data: "switching")
        recovery = Task { [weak self] in
            do {
                // Input and output notifications can arrive separately for the same accessory.
                try await Task.sleep(for: .milliseconds(150))
                try await self?.connect(id)
            } catch {
                guard let self, self.owner == id, !Task.isCancelled else { return }
                self.notify("failed", data: self.failureReason(error))
                self.stop()
            }
        }
    }

    private func failureReason(_ error: Error) -> String {
        let failure = error as NSError
        Self.log.error("Voice audio unavailable (\(failure.domain, privacy: .public), \(failure.code)).")
        return (error as? VoiceDeviceError)?.rawValue ?? "audio"
    }

    private func notify(_ kind: String, data: Any) {
        guard let owner, let view else { stop(); return }
        Task { @MainActor [weak self, weak graph] in
            guard kind == "failed" || self?.owner == owner else { return }
            if kind == "audio", graph == nil || self?.graph !== graph || self?.muted != false { return }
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

    func interrupt() {
        guard owner != nil else { return }
        notify("failed", data: 0)
        stop()
    }

    func stop() {
        owner = nil
        view = nil
        recovery?.cancel()
        recovery = nil
        starting?.stop()
        starting = nil
        _ = replies.cut()
        replies.detach()
        graph?.stop()
        graph = nil
        route.deactivate()
    }
}

/// Keep only unplayed reply audio during a device switch. The playhead stays in model frames.
@MainActor
private final class VoiceReplies {
    private struct Packet {
        let data: Data
        let sequence: Int
        let end: Int
    }

    private var player: AVAudioPlayerNode?
    private var drained: ((Int) -> Void)?
    private var pending: [Packet] = []
    private var scheduled = 0
    private var completed = 0
    private var startFrame = 0

    func append(_ data: Data, sequence: Int) throws {
        scheduled += data.count / 2
        let packet = Packet(data: data, sequence: sequence, end: scheduled)
        pending.append(packet)
        if let player { try schedule(packet, on: player) }
    }

    func attach(_ player: AVAudioPlayerNode, drained: @escaping (Int) -> Void) throws {
        self.player = player
        self.drained = drained
        for packet in pending { try schedule(packet, on: player) }
    }

    private func schedule(_ packet: Packet, on player: AVAudioPlayerNode) throws {
        let frames = min(packet.data.count / 2, packet.end - startFrame)
        guard frames > 0, player.engine?.isRunning == true,
              let buffer = AVAudioPCMBuffer(pcmFormat: player.outputFormat(forBus: 0), frameCapacity: AVAudioFrameCount(frames)),
              let channel = buffer.floatChannelData?[0]
        else { throw VoiceDeviceError.stopped }
        buffer.frameLength = buffer.frameCapacity
        packet.data.withUnsafeBytes { raw in
            let start = raw.count - frames * 2
            for index in 0..<frames {
                let sample = raw.loadUnaligned(fromByteOffset: start + index * 2, as: Int16.self)
                channel[index] = Float(Int16(littleEndian: sample)) / 32768
            }
        }
        let sequence = packet.sequence
        player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self, weak player] _ in
            Task { @MainActor in
                guard let self, let player, self.player === player, player.engine?.isRunning == true,
                      let index = self.pending.firstIndex(where: { $0.sequence == sequence }) else { return }
                self.completed = self.pending[index].end
                self.pending.removeFirst(index + 1)
                if self.pending.isEmpty { self.drained?(sequence) }
            }
        }
        if !player.isPlaying {
            if #available(macOS 27, iOS 27, *) { try player.playAudio() }
            else { player.play() }
        }
    }

    private var position: Int {
        guard let player, let time = player.lastRenderTime, let clock = player.playerTime(forNodeTime: time)
        else { return completed }
        return min(scheduled, max(completed, startFrame + Int(clock.sampleTime)))
    }

    func detach() {
        completed = position
        startFrame = completed
        if let last = pending.last, last.end <= completed { drained?(last.sequence) }
        pending.removeAll { $0.end <= completed }
        player = nil
        drained = nil
    }

    func cut() -> Int {
        let frames = position
        pending.removeAll()
        player?.stop()
        scheduled = 0
        completed = 0
        startFrame = 0
        return Int(Double(frames) * 1_000 / VoiceFormats.sampleRate)
    }
}
