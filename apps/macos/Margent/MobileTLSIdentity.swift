import Foundation

struct MobileTLSIdentity: Codable, Sendable {
    let key: String
    let cert: String

    /// Renew the certificate with the same key so paired devices keep their public-key pin.
    @concurrent
    nonisolated static func issue(using key: String) async throws -> Self {
        let signer = Process()
        let input = Pipe(), output = Pipe()
        signer.executableURL = URL(fileURLWithPath: "/usr/bin/openssl")
        signer.arguments = ["req", "-new", "-x509", "-sha256", "-days", "365", "-subj",
                            "/CN=Margent Desktop", "-key", "/dev/stdin"]
        signer.standardInput = input
        signer.standardOutput = output
        signer.standardError = FileHandle.nullDevice
        try signer.run()
        defer { if signer.isRunning { signer.terminate() } }
        try input.fileHandleForWriting.write(contentsOf: Data(key.utf8))
        try input.fileHandleForWriting.close()
        let bytes = try output.fileHandleForReading.readToEnd()
        signer.waitUntilExit()
        guard signer.terminationStatus == 0, let bytes, let cert = String(data: bytes, encoding: .utf8)
        else { throw failure() }
        return Self(key: key, cert: cert)
    }

    private nonisolated static func failure() -> NSError {
        NSError(domain: "Margent.MobileIdentity", code: 1)
    }
}
