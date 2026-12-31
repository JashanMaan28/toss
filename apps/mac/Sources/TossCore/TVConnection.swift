import Foundation

public struct InstallFailure: Error, Equatable {
    public let code: String
    public let detail: String

    public init(code: String, detail: String) {
        self.code = code
        self.detail = detail
    }
}

public struct TVApp: Sendable, Identifiable, Equatable {
    public let package: String
    public let path: String
    public var info: APKInfo?
    public var id: String { package }

    public init(package: String, path: String, info: APKInfo? = nil) {
        self.package = package
        self.path = path
        self.info = info
    }

    public var name: String {
        info?.label ?? package.split(separator: ".").last.map { $0.prefix(1).uppercased() + $0.dropFirst() } ?? package
    }
}

/// Commands for one connected TV.
public struct TVConnection: Sendable, Hashable {
    public let serial: String
    public init(serial: String) { self.serial = serial }

    // MARK: Transport

    private func open(_ socket: ADBSocket, _ command: String) throws {
        try socket.request("host:transport:\(serial)")
        try socket.request("exec:\(command)")
    }

    func output(_ command: String, timeout: Int = 20, longest: Int = 8 << 20) async throws -> Data {
        try await ADB.withSocket(timeout: timeout) { socket in
            try open(socket, command)
            return try socket.readAll(longest: longest, within: .seconds(max(timeout, 120)))
        }
    }

    public func run(_ command: String, timeout: Int = 20) async throws -> String {
        String(decoding: try await output("\(command) 2>&1", timeout: timeout), as: UTF8.self)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Streams a file into a command's input and returns what the command printed.
    private func feed(
        _ source: any ByteSource, to command: String, progress: @escaping @Sendable (Int) -> Void
    ) async throws -> String {
        let socket = try ADBSocket(timeout: 120)
        return try await withTaskCancellationHandler {
            try await Self.blocking { try open(socket, command) }
            var position = 0
            while position < source.size {
                try Task.checkCancellation()
                let chunk = try await source.read(position, min(256 << 10, source.size - position))
                do {
                    try await Self.blocking { try socket.send(chunk) }
                } catch {
                    // The TV stops reading when it rejects an install. Its reply says why.
                    if let reply = try? await Self.blocking({ try socket.readAll() }), !reply.isEmpty {
                        return String(decoding: reply, as: UTF8.self)
                    }
                    throw error
                }
                position += chunk.count
                progress(chunk.count)
            }
            return String(decoding: try await Self.blocking { try socket.readAll() }, as: UTF8.self)
        } onCancel: {
            socket.interrupt()
        }
    }

    private static func blocking<T: Sendable>(_ body: @escaping @Sendable () throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { done in
            DispatchQueue.global(qos: .userInitiated).async { done.resume(with: Result(catching: body)) }
        }
    }

    // MARK: TV

    public func details() async throws -> TVDetails {
        let lines = try await run(
            "getprop ro.product.model; getprop ro.build.version.sdk; getprop ro.product.cpu.abilist"
        ).components(separatedBy: .newlines)
        guard lines.count >= 3, let sdk = Int(lines[1]) else { throw ADBError.disconnected }
        return TVDetails(model: lines[0], sdk: sdk, abis: lines[2].split(separator: ",").map(String.init))
    }

    public func apps() async throws -> [TVApp] {
        // Vendors ship theme overlays as packages. They aren't apps, so leave them out.
        let overlays = Set(try await run("cmd overlay list").split(whereSeparator: \.isWhitespace).map(String.init))
        return try await run("pm list packages -3 -f").components(separatedBy: .newlines).compactMap { line in
            guard line.hasPrefix("package:"), let split = line.lastIndex(of: "=") else { return nil }
            let package = String(line[line.index(after: split)...])
            let path = String(line[line.index(line.startIndex, offsetBy: 8)..<split])
            return APKInfo.isValid(package: package) && !overlays.contains(package) ? TVApp(package: package, path: path) : nil
        }
    }

    /// Reads name and artwork straight from the TV, fetching only the few parts of the file it needs.
    public func info(for app: TVApp) async throws -> APKInfo {
        guard !app.path.contains("'"), let size = try await size(of: app.path) else {
            throw PackageError.unreadable
        }
        return try await APKInfo.read(RemoteSource(connection: self, path: app.path, size: size))
    }

    private func size(of path: String) async throws -> Int? {
        if let size = Int(try await run("stat -c %s '\(path)'")) { return size }
        // Fire OS 5 has no `stat`. Its `ls -l` prints mode, owner, group, size.
        return try await run("ls -l '\(path)'").split(separator: " ").dropFirst(3).first.flatMap { Int($0) }
    }

    public func open(_ package: String) async throws {
        guard APKInfo.isValid(package: package) else { throw PackageError.unreadable }
        _ = try await run("input keyevent KEYCODE_WAKEUP")
        for category in ["LEANBACK_LAUNCHER", "LAUNCHER"] {
            let found = try await run(
                "cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.\(category) \(package)")
            guard let activity = found.components(separatedBy: .newlines).last,
                  activity.wholeMatch(of: /[A-Za-z0-9_.]+\/[A-Za-z0-9_.$]+/) != nil else { continue }
            let reply = try await run("am start -n '\(activity)'")
            if !reply.contains("Error") { return }
        }
        // Fire OS 5 can't resolve activities by command, but `monkey` launches the app's main one.
        let reply = try await run("monkey -p \(package) -c android.intent.category.LAUNCHER 1")
        if reply.contains("Events injected: 1") { return }
        throw InstallFailure(code: "NO_LAUNCHER", detail: reply)
    }

    public func remove(_ package: String) async throws {
        guard APKInfo.isValid(package: package) else { throw PackageError.unreadable }
        try Self.check(try await run("pm uninstall \(package)", timeout: 60))
    }

    // MARK: Install

    public enum InstallStep: Sendable, Equatable { case sending(Int, of: Int), finishing }

    public func install(_ package: AppPackage, sdk: Int, step: @escaping @Sendable (InstallStep) -> Void) async throws {
        let pm = sdk >= 24 ? "cmd package" : "pm"
        let apkSize = package.parts.reduce(0) { $0 + $1.source.size }
        let total = apkSize + package.dataFiles.reduce(0) { $0 + $1.source.size }
        let counter = Counter()
        let advance: @Sendable (Int) -> Void = { step(.sending(counter.add($0), of: total)) }
        step(.sending(0, of: total))

        let created = try await run("\(pm) install-create -r -t -S \(apkSize)")
        guard let session = created.firstMatch(of: /\[(\d+)\]/)?.1 else { throw Self.failure(created) }
        do {
            for (index, part) in package.parts.enumerated() {
                try Self.check(try await feed(
                    part.source, to: "\(pm) install-write -S \(part.source.size) \(session) \(index).apk -", progress: advance))
            }
            if package.dataFiles.isEmpty { step(.finishing) }
            // Play Protect may ask for confirmation on the TV here, so allow plenty of time.
            try Self.check(try await run("\(pm) install-commit \(session)", timeout: 300))
        } catch {
            await Task { _ = try? await run("\(pm) install-abandon \(session)", timeout: 5) }.value
            throw error
        }

        let folder = "/sdcard/Android/obb/\(package.info.package)"
        if !package.dataFiles.isEmpty { _ = try await run("mkdir -p \(folder)") }
        for file in package.dataFiles {
            let reply = try await feed(
                file.source, to: "head -c \(file.source.size) > '\(folder)/\(file.name)' && echo Success", progress: advance)
            guard reply.contains("Success") else { throw InstallFailure(code: "DATA_FILES", detail: reply) }
        }
        if !package.dataFiles.isEmpty { step(.finishing) }
    }

    static func check(_ reply: String) throws {
        if !reply.contains("Success") { throw failure(reply) }
    }

    static func failure(_ reply: String) -> InstallFailure {
        let code = reply.firstMatch(of: /(INSTALL|DELETE)_[A-Z0-9_]+/).map { String($0.0) } ?? "UNKNOWN"
        return InstallFailure(code: code, detail: reply.trimmingCharacters(in: .whitespacesAndNewlines))
    }
}

private final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var value = 0
    func add(_ n: Int) -> Int { lock.withLock { value += n; return value } }
}

/// A file on the TV, read in pieces.
struct RemoteSource: ByteSource {
    let connection: TVConnection
    let path: String
    let size: Int

    func read(_ offset: Int, _ count: Int) async throws -> Data {
        guard offset >= 0, count >= 0, offset + count <= size else { throw ZipError.damaged }
        guard count > 0 else { return Data() }
        let block = 4096, first = offset / block, last = (offset + count - 1) / block
        let data = try await connection.output(
            "dd if='\(path)' bs=\(block) skip=\(first) count=\(last - first + 1) 2>/dev/null",
            longest: (last - first + 1) * block)
        let start = offset - first * block
        guard data.count >= start + count else { throw ZipError.damaged }
        return data.subdata(in: start..<start + count)
    }
}
