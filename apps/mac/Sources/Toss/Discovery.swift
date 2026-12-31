import Foundation

/// Finds TVs on the local network, plus the ADB services they announce once debugging is on.
@Observable
final class Discovery: NSObject {
    struct Service: Hashable {
        let name: String, host: String, port: Int
        /// What the owner called it, when that differs from the service name.
        var title: String?
    }

    private(set) var androidTVs: [Service] = []
    private(set) var fireTVs: [Service] = []
    private(set) var wireless: [Service] = []
    private(set) var pairing: [Service] = []
    private(set) var isBlocked = false

    @ObservationIgnored private var browsers: [NetServiceBrowser] = []
    @ObservationIgnored private var resolving: Set<NetService> = []

    private static let androidTV = "_androidtvremote2._tcp."
    private static let fireTV = "_amzn-wplay._tcp."
    private static let wireless = "_adb-tls-connect._tcp."
    private static let pairing = "_adb-tls-pairing._tcp."

    func start() {
        browsers.forEach { $0.stop() }
        browsers = [Self.androidTV, Self.fireTV, Self.wireless, Self.pairing].map { type in
            let browser = NetServiceBrowser()
            browser.delegate = self
            browser.searchForServices(ofType: type, inDomain: "local.")
            return browser
        }
    }

    private func update(_ type: String, _ change: (inout [Service]) -> Void) {
        switch type {
        case Self.androidTV: change(&androidTVs)
        case Self.fireTV: change(&fireTVs)
        case Self.wireless: change(&wireless)
        case Self.pairing: change(&pairing)
        default: break
        }
    }

    private static func ipv4(_ service: NetService) -> String? {
        for data in service.addresses ?? [] {
            let address = data.withUnsafeBytes { raw -> String? in
                guard raw.count >= MemoryLayout<sockaddr_in>.size,
                      raw.loadUnaligned(as: sockaddr.self).sa_family == AF_INET else { return nil }
                return String(cString: inet_ntoa(raw.loadUnaligned(as: sockaddr_in.self).sin_addr))
            }
            if let address { return address }
        }
        return nil
    }
}

extension Discovery: @preconcurrency NetServiceBrowserDelegate, @preconcurrency NetServiceDelegate {
    func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
        isBlocked = false
        resolving.insert(service)
        service.delegate = self
        service.resolve(withTimeout: 8)
    }

    func netServiceBrowser(_ browser: NetServiceBrowser, didRemove service: NetService, moreComing: Bool) {
        update(service.type) { $0.removeAll { $0.name == service.name } }
    }

    func netServiceBrowser(_ browser: NetServiceBrowser, didNotSearch errorDict: [String: NSNumber]) {
        // kDNSServiceErr_PolicyDenied: local network access is off for this app.
        if errorDict[NetService.errorCode]?.intValue == -65570 { isBlocked = true }
    }

    func netServiceDidResolveAddress(_ service: NetService) {
        guard let host = Self.ipv4(service) else { return }
        resolving.remove(service)
        let record = service.txtRecordData().map(NetService.dictionary(fromTXTRecord:))
        let title = record?["n"].map { String(decoding: $0, as: UTF8.self) }
        let found = Service(name: service.name, host: host, port: service.port, title: title)
        update(service.type) { list in
            list.removeAll { $0.name == found.name }
            list.append(found)
        }
    }

    func netService(_ service: NetService, didNotResolve errorDict: [String: NSNumber]) {
        resolving.remove(service)
    }
}
