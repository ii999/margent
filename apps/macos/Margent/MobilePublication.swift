import Darwin
import Foundation
import OSLog
import dnssd

/// Publish only on the interface where the mobile TLS listener actually bound.
final class MobilePublication {
    private var registration: DNSServiceRef?
    private var retry: Task<Void, Never>?
    private var desired: (name: String, address: String, port: UInt16)?
    private var delay = 1
    private let logger = Logger(subsystem: Logging.subsystem, category: "discovery")

    func start(name: String, address: String, port: Int) {
        stop()
        guard let port = UInt16(exactly: port) else { return }
        desired = (name, address, port)
        register()
    }

    private func register() {
        guard let desired else { return }
        guard let index = interfaceIndex(for: desired.address), index != 0 else {
            retryRegistration()
            return
        }
        let result = DNSServiceRegister(
            &registration, 0, index, desired.name, "_margent._tcp", "local.", nil, desired.port.bigEndian,
            0, nil, { _, _, error, _, _, _, context in
                guard let context else { return }
                let owner = Unmanaged<MobilePublication>.fromOpaque(context).takeUnretainedValue()
                // Registration callbacks and withdrawal are serialized on the main queue.
                MainActor.assumeIsolated {
                    if error == 0 {
                        owner.delay = 1
                    } else {
                        owner.logger.error("Bonjour registration failed (\(error))")
                        owner.retryRegistration()
                    }
                }
            }, Unmanaged.passUnretained(self).toOpaque())
        guard result == 0, let registration,
              DNSServiceSetDispatchQueue(registration, .main) == 0 else {
            retryRegistration()
            return
        }
    }

    private func retryRegistration() {
        guard desired != nil else { return }
        withdraw()
        let seconds = delay
        delay = min(seconds * 2, 30)
        logger.warning("Retrying Bonjour publication in \(seconds) seconds")
        retry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled else { return }
            self?.register()
        }
    }

    private func withdraw() {
        retry?.cancel()
        retry = nil
        if let registration { DNSServiceRefDeallocate(registration) }
        registration = nil
    }

    func stop() {
        desired = nil
        delay = 1
        withdraw()
    }

    private func interfaceIndex(for address: String) -> UInt32? {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0, let list else { return nil }
        defer { freeifaddrs(list) }
        var cursor: UnsafeMutablePointer<ifaddrs>? = list
        while let entry = cursor?.pointee {
            cursor = entry.ifa_next
            guard let socket = entry.ifa_addr, [AF_INET, AF_INET6].contains(Int32(socket.pointee.sa_family))
            else { continue }
            var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            if getnameinfo(socket, socklen_t(socket.pointee.sa_len), &host, socklen_t(host.count),
                           nil, 0, NI_NUMERICHOST) == 0,
               String(decoding: host.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self) == address {
                return if_nametoindex(entry.ifa_name)
            }
        }
        return nil
    }
}
