import Foundation

public enum ADBError: Error, Equatable {
    case notInstalled, serverUnavailable, disconnected
    case refused(String)
}

/// Blocking connection to the local ADB server. Only used from `ADB.withSocket`, which runs it off the cooperative pool.
final class ADBSocket: @unchecked Sendable {
    private let descriptor: Int32

    init(timeout: Int) throws {
        descriptor = socket(AF_INET, SOCK_STREAM, 0)
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = UInt16(5037).bigEndian
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        let status = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard status == 0 else { close(descriptor); throw ADBError.serverUnavailable }
        var on: Int32 = 1
        setsockopt(descriptor, SOL_SOCKET, SO_NOSIGPIPE, &on, 4)
        if timeout > 0 {
            var limit = timeval(tv_sec: timeout, tv_usec: 0)
            setsockopt(descriptor, SOL_SOCKET, SO_RCVTIMEO, &limit, socklen_t(MemoryLayout<timeval>.size))
            setsockopt(descriptor, SOL_SOCKET, SO_SNDTIMEO, &limit, socklen_t(MemoryLayout<timeval>.size))
        }
    }

    deinit { close(descriptor) }

    /// Unblocks any pending read or write.
    func interrupt() { shutdown(descriptor, SHUT_RDWR) }

    func send(_ data: Data) throws {
        try data.withUnsafeBytes { buffer in
            var sent = 0
            while sent < buffer.count {
                let n = Darwin.send(descriptor, buffer.baseAddress! + sent, buffer.count - sent, 0)
                guard n > 0 else { throw ADBError.disconnected }
                sent += n
            }
        }
    }

    func readSome(_ limit: Int = 65_536) throws -> Data {
        var buffer = [UInt8](repeating: 0, count: limit)
        let n = recv(descriptor, &buffer, limit, 0)
        guard n >= 0 else { throw ADBError.disconnected }
        return Data(buffer.prefix(n))
    }

    func read(_ count: Int) throws -> Data {
        var data = Data()
        while data.count < count {
            let next = try readSome(count - data.count)
            guard !next.isEmpty else { throw ADBError.disconnected }
            data += next
        }
        return data
    }

    /// Anything longer or slower than this isn't a TV answering a question.
    func readAll(longest: Int = 8 << 20, within limit: Duration = .seconds(120)) throws -> Data {
        var data = Data()
        let end = ContinuousClock.now + limit
        while true {
            let next = try readSome()
            if next.isEmpty { return data }
            data += next
            guard data.count <= longest, .now < end else { throw ADBError.disconnected }
        }
    }

    func readBlock() throws -> String {
        guard let length = Int(String(decoding: try read(4), as: UTF8.self), radix: 16) else { throw ADBError.disconnected }
        return String(decoding: length == 0 ? Data() : try read(length), as: UTF8.self)
    }

    func request(_ service: String) throws {
        let body = Data(service.utf8)
        try send(Data(String(format: "%04x", body.count).utf8) + body)
        if try read(4) != Data("OKAY".utf8) { throw ADBError.refused(try readBlock()) }
    }
}

public struct ADBDevice: Sendable, Hashable {
    public enum State: Sendable { case ready, needsApproval, offline }
    public let serial: String
    public let state: State

    static func list(_ text: String) -> [ADBDevice] {
        text.split(separator: "\n").compactMap { line in
            let fields = line.split(separator: "\t")
            guard fields.count == 2 else { return nil }
            let state: State = switch fields[1] {
            case "device": .ready
            case "unauthorized", "authorizing": .needsApproval
            default: .offline
            }
            return ADBDevice(serial: String(fields[0]), state: state)
        }
    }
}

public enum ADB {
    public static func locate() -> URL? {
        let home = NSHomeDirectory()
        let path = ProcessInfo.processInfo.environment["PATH"]?.split(separator: ":").map(String.init) ?? []
        return (["/opt/homebrew/bin", "/usr/local/bin", "\(home)/Library/Android/sdk/platform-tools"] + path + [folder.path])
            .map { URL(filePath: $0).appending(path: "adb") }
            .first { FileManager.default.isExecutableFile(atPath: $0.path) }
    }

    @concurrent
    public static func startServer() async throws {
        if (try? await query("host:version", timeout: 3)) != nil { return }
        guard let adb = locate() else { throw ADBError.notInstalled }
        let process = Process()
        process.executableURL = adb
        process.arguments = ["start-server"]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, any Error>) in
            process.terminationHandler = { _ in done.resume() }
            do { try process.run() } catch {
                process.terminationHandler = nil
                done.resume(throwing: error)
            }
        }
        _ = try await query("host:version", timeout: 3)
    }

    static func withSocket<T: Sendable>(
        timeout: Int = 20, _ body: @escaping @Sendable (ADBSocket) throws -> T
    ) async throws -> T {
        try Task.checkCancellation()
        let socket = try ADBSocket(timeout: timeout)
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { done in
                DispatchQueue.global(qos: .userInitiated).async {
                    done.resume(with: Result { try body(socket) })
                }
            }
        } onCancel: {
            socket.interrupt()
        }
    }

    static func query(_ service: String, timeout: Int = 20) async throws -> String {
        try await withSocket(timeout: timeout) {
            try $0.request(service)
            return try $0.readBlock()
        }
    }

    /// Emits the device list now and on every change. Ends if the server goes away.
    public static func devices() -> AsyncStream<[ADBDevice]> {
        AsyncStream { continuation in
            let task = Task.detached {
                try? await withSocket(timeout: 0) { socket in
                    try socket.request("host:track-devices")
                    while true { continuation.yield(ADBDevice.list(try socket.readBlock())) }
                }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    /// Returns whether ADB reached the TV, even if it still has to be approved there.
    public static func connect(_ address: String) async -> Bool {
        guard let reply = try? await query("host:connect:\(address)", timeout: 15) else { return false }
        return reply.contains("connected to") || reply.contains("authenticate")
    }

    public static func disconnect(_ address: String) async {
        _ = try? await query("host:disconnect:\(address)", timeout: 5)
    }

    public static func pair(_ address: String, code: String) async -> Bool {
        guard code.allSatisfy(\.isNumber),
              let reply = try? await query("host:pair:\(code):\(address)", timeout: 20) else { return false }
        return reply.contains("Successfully paired")
    }

    /// What a TV does when knocked on. A closed door means it's on, but debugging isn't.
    public enum Answer: Sendable { case open, closed, silent }

    public static func isOpen(_ host: String, port: Int) async -> Bool { await knock(host, port: port) == .open }

    /// Quick reachability check, so a switched-off TV doesn't leave ADB waiting on a long timeout.
    @concurrent
    public static func knock(_ host: String, port: Int) async -> Answer {
        let descriptor = socket(AF_INET, SOCK_STREAM, 0)
        defer { close(descriptor) }
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = UInt16(truncatingIfNeeded: port).bigEndian
        guard inet_pton(AF_INET, host, &address.sin_addr) == 1 else { return .silent }
        _ = fcntl(descriptor, F_SETFL, O_NONBLOCK)
        _ = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        for _ in 0..<12 {
            var item = pollfd(fd: descriptor, events: Int16(POLLOUT), revents: 0)
            if poll(&item, 1, 0) > 0 {
                var failure: Int32 = 0, length = socklen_t(4)
                getsockopt(descriptor, SOL_SOCKET, SO_ERROR, &failure, &length)
                return failure == 0 ? .open : failure == ECONNREFUSED ? .closed : .silent
            }
            try? await Task.sleep(for: .milliseconds(100))
        }
        return .silent
    }
}
