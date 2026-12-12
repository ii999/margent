import Foundation

/// The two native requests of the pairing protocol, made over a pinned connection.
nonisolated struct HostClient: Sendable {
    enum Check: Equatable, Sendable {
        /// The credential is enrolled and the versions are compatible.
        case ready(DesktopRoutes?)
        /// The pinned host answered 401: the enrollment no longer exists.
        case revoked
        case incompatible(UpdateTarget)
        /// A host at the endpoint presented a key other than the pinned one.
        case identityChanged
        /// No answer; the enrollment is unknown and the credential stays.
        case unreachable(URLError.Code?)
    }

    enum Pairing: Equatable, Sendable {
        case paired(deviceID: String, credential: String)
        /// The code expired, was used, or this address is throttled.
        case refused
        case incompatible(UpdateTarget)
        case identityChanged
        case unreachable(URLError.Code?)
    }

    let connection: PinnedConnection

    func checkSession(credential: String, timeout: TimeInterval = 8) async -> Check {
        guard await connection.prepare() else { return .unreachable(.cannotConnectToHost) }
        var request = post("mobile/session", body: MobileVersions.body)
        request.timeoutInterval = timeout
        request.setValue("Bearer " + credential, forHTTPHeaderField: "Authorization")
        let mismatches = connection.mismatches
        do {
            let (data, response) = try await connection.data(for: request)
            switch (response as? HTTPURLResponse)?.statusCode {
            case 200:
                guard let response = try? JSONDecoder().decode(Session.self, from: data) else {
                    return .unreachable(.badServerResponse)
                }
                return .ready(response.routes)
            case 401: return .revoked
            case 409:
                let body = try? JSONDecoder().decode(Incompatible.self, from: data)
                return .incompatible(body?.update ?? .phone)
            default: return .unreachable(.badServerResponse)
            }
        } catch {
            if connection.mismatches > mismatches { return .identityChanged }
            let code = (error as? URLError)?.code
            connection.unanswered(request.url, code: code)
            return .unreachable(code)
        }
    }

    /// `proof` is the saved credential for this pin, sent only after it checked out at this
    /// endpoint, so that the desktop keeps the phone's device ID and positions.
    func pair(secret: String, name: String, proof: String?) async -> Pairing {
        guard await connection.prepare() else { return .unreachable(.cannotConnectToHost) }
        var request = post("mobile/pair", body: [
            "version": connection.pairingVersion,
            "name": name,
            "secret": secret,
            "versions": MobileVersions.body,
        ] as [String: Any])
        if let proof { request.setValue("Bearer " + proof, forHTTPHeaderField: "Authorization") }
        let mismatches = connection.mismatches
        do {
            let (data, response) = try await connection.data(for: request)
            switch (response as? HTTPURLResponse)?.statusCode {
            case 200:
                guard let body = try? JSONDecoder().decode(Enrollment.self, from: data),
                      body.credential.wholeMatch(of: /[0-9a-f]{64}/) != nil
                else { return .unreachable(.badServerResponse) }
                return .paired(deviceID: body.deviceId, credential: body.credential)
            case 403: return .refused
            case 409:
                let body = try? JSONDecoder().decode(Incompatible.self, from: data)
                return .incompatible(body?.update ?? .phone)
            default: return .unreachable(.badServerResponse)
            }
        } catch {
            if connection.mismatches > mismatches { return .identityChanged }
            let code = (error as? URLError)?.code
            connection.unanswered(request.url, code: code)
            return .unreachable(code)
        }
    }

    private func post(_ path: String, body: Any) -> URLRequest {
        var request = URLRequest(url: connection.endpoint.appending(path: path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        return request
    }

    private struct Session: Decodable {
        let deviceId: String
        let routes: DesktopRoutes?
    }
    private struct Incompatible: Decodable { let update: UpdateTarget }
    private struct Enrollment: Decodable {
        let deviceId: String
        let credential: String
    }
}
