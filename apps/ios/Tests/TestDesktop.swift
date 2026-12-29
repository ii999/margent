import Foundation
import Network
import Security

/// A desktop on the loopback interface: an HTTPS server with a fixed key, which records each
/// request that reaches it and answers with `respond`.
nonisolated final class TestDesktop: Sendable {
    struct Request: Sendable {
        let method: String
        let path: String
        let headers: [String: String]
        let body: Data

        var json: NSDictionary? { try? JSONSerialization.jsonObject(with: body) as? NSDictionary }
    }

    struct Response: Sendable {
        var status = 200
        var headers = [String: String]()
        var body = ""
    }

    /// The SHA-256 of the certificate's public key.
    static let pin = "2f23faeb9abadbdbfaff16192b7f866b398f7e9d68a3e62d126af3d087c4c2a6"

    /// A self-signed certificate and its key, made for these tests and used nowhere else.
    private static let identity = """
        MIIDegIBAzCCAzgGCSqGSIb3DQEHAaCCAykEggMlMIIDITCCAhcGCSqGSIb3DQEHBqCCAggwggIEAgEAMIIB/QYJKoZIhvcN
        AQcBMBwGCiqGSIb3DQEMAQYwDgQInfbeK7RPTPECAggAgIIB0Eq6O4NVJWeaWVbCAIfRn/sgrVhz5rb7+zGTa9izMIfJPIOf
        3pGWKTAUfpgiIl3bOuVfh5TzfafDQLg5kwPzDMsDlrB7oBYFeXOTja4XJNe19YfKpYX9fy1GDJBLbSV90p1L4xNQkoMMQKO4
        VfYoJdaDQQg7JvujF0zdVKYUQDMRQs/AQYw9THCMU+AGSqohDi5JnwxnU7KdOesYUYkg4tcY+Z2R6NrFkJNC15pCJoVjC9cj
        EurZS1gWCsptcsIa91Ni4ruPA8Xtdb2wZ3eoA5b3jukjFD14K3zMlTqefqUJQ9iUFgKNPuPI0CPtyahTvN39QC3Jy42AmRmO
        ZSWPFqu9k0yZK7J5ewpaXptUO8GbvTcnOpXy8ZbVi3k+gzR1VAsjKWUeJ0C0hPRL6SvAoxUiEa1ZkK7NruB9MEow4/hxUBEg
        xsTVhgPK4Au0/4MSFyi3fnqKuT+372vjOPc9nSNljHnRaXTKY/k3DJ7QkVfzb6iqPY2l0sRoXOazipWbt2yhxncSiXT0k/cS
        j4a1OtKlItRBBro8Ig/ON9YgU79A5rUs3EbY+5sXkHh4wI9ek047IFlK8kJ12vpSLJEf81PG05F98ElFD0WPrbTCLEarMIIB
        AgYJKoZIhvcNAQcBoIH0BIHxMIHuMIHrBgsqhkiG9w0BDAoBAqCBtDCBsTAcBgoqhkiG9w0BDAEDMA4ECJ3QAoEiBMEVAgII
        AASBkBkhN+DM8Oo1XiqMEkMg9mk5lL8RM93Ka0MKfLGzDJ969jq3qUBTGnmuRNOWtHrYh3icS3GmPM15LVkqTQ7UesuHI27l
        qGy8nYxKIRs0/vqpBGcG+G6kO7EdJTGuhwSTzBlI3yUF57t20KqOVOKhXSqTLF4oPWtTEsdDao/Wf32e11/+xwmUDw8ckVPq
        jNVm8jElMCMGCSqGSIb3DQEJFTEWBBQjdTy3ElBLzU5eXFvqySuuYd4ZSTA5MCEwCQYFKw4DAhoFAAQUw2btCRmbh6Vlrr2C
        W6BVGk2sogkEEPVNHR8lL5laYlUAHUL2Y7MCAggA
        """

    let endpoint: URL
    private let listener: NWListener
    private let log: Log

    private final class Log: @unchecked Sendable {
        private let lock = NSLock()
        private var stored = [Request]()
        var requests: [Request] { lock.withLock { stored } }
        func append(_ request: Request) { lock.withLock { stored.append(request) } }
    }

    var requests: [Request] { log.requests }

    init(respond: @escaping @Sendable (Request) -> Response) async throws {
        let tls = NWProtocolTLS.Options()
        sec_protocol_options_set_local_identity(tls.securityProtocolOptions, try Self.loadIdentity())
        let parameters = NWParameters(tls: tls)
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let listener = try NWListener(using: parameters)
        let log = Log()
        listener.newConnectionHandler = { connection in
            connection.start(queue: .global())
            Self.receive(on: connection, buffer: Data()) { request in
                log.append(request)
                return respond(request)
            }
        }
        let port: UInt16 = try await withCheckedThrowingContinuation { continuation in
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    listener.stateUpdateHandler = nil
                    continuation.resume(returning: listener.port?.rawValue ?? 0)
                case .failed(let error):
                    listener.stateUpdateHandler = nil
                    continuation.resume(throwing: error)
                default: break
                }
            }
            listener.start(queue: .global())
        }
        self.listener = listener
        self.log = log
        endpoint = URL(string: "https://127.0.0.1:\(port)")!
    }

    deinit { listener.cancel() }

    private static func loadIdentity() throws -> sec_identity_t {
        let data = Data(base64Encoded: identity, options: .ignoreUnknownCharacters)!
        var items: CFArray?
        let status = SecPKCS12Import(
            data as CFData, [kSecImportExportPassphrase as String: "test"] as CFDictionary, &items)
        guard status == errSecSuccess, let first = (items as? [[String: Any]])?.first,
              let value = first[kSecImportItemIdentity as String]
        else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
        return sec_identity_create(value as! SecIdentity)!
    }

    private static func receive(
        on connection: NWConnection, buffer: Data, respond: @escaping @Sendable (Request) -> Response
    ) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { data, _, isComplete, error in
            let buffer = buffer + (data ?? Data())
            guard let request = parse(buffer) else {
                if isComplete || error != nil { connection.cancel() }
                else { receive(on: connection, buffer: buffer, respond: respond) }
                return
            }
            let response = respond(request)
            var head = "HTTP/1.1 \(response.status) Test\r\nConnection: close\r\nContent-Length: \(response.body.utf8.count)\r\n"
            for (name, value) in response.headers { head += "\(name): \(value)\r\n" }
            connection.send(content: Data((head + "\r\n" + response.body).utf8), completion: .contentProcessed { _ in
                connection.cancel()
            })
        }
    }

    /// The request in `buffer`, or nil while part of it is missing.
    private static func parse(_ buffer: Data) -> Request? {
        guard let end = buffer.range(of: Data("\r\n\r\n".utf8)) else { return nil }
        let lines = String(decoding: buffer[..<end.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
        let start = lines[0].split(separator: " ")
        guard start.count == 3 else { return nil }
        var headers = [String: String]()
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":") else { continue }
            headers[line[..<colon].lowercased()] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
        }
        let body = Data(buffer[end.upperBound...])
        guard body.count >= Int(headers["content-length"] ?? "0") ?? 0 else { return nil }
        return Request(method: String(start[0]), path: String(start[1]), headers: headers, body: body)
    }
}
