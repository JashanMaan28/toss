import CryptoKit
import Foundation

public enum UpdateError: Error { case unreachable, untrusted, notInstallable }

/// A published version. The list is signed, and each file has to match its fingerprint in it.
public struct Release: Decodable, Sendable, Equatable {
    public struct File: Decodable, Sendable, Equatable { let file: String, size: Int, sha256: String }
    public let version: String
    let mac: File

    /// Only plain numbers, so a version can safely be part of an address.
    static func numbers(_ version: String) -> [Int]? {
        let parts = version.split(separator: ".", omittingEmptySubsequences: false).map { Int($0) }
        guard parts.count == 3, version.allSatisfy({ $0.isASCII && ($0.isNumber || $0 == ".") }) else { return nil }
        let numbers = parts.compactMap { $0 }
        return numbers.count == 3 ? numbers : nil
    }

    public func isNewer(than current: String) -> Bool {
        guard let mine = Self.numbers(version), let theirs = Self.numbers(current) else { return false }
        return theirs.lexicographicallyPrecedes(mine)
    }
}

/// Finds new versions on GitHub.
public struct UpdateFeed: Sendable {
    /// Matches the private key that signs releases, which never leaves the computer they're made on.
    static let key = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEQb8DdaTuz3DQJx4DCZw9P2JmM0IvEOqxwlAm8oHa6eo/GeRwYt8DbgD3lNOlcn4hsqg/3/343kSrMWZ0CNzyPA=="
    public static let home = URL(string: "https://github.com/JashanMaan28/toss/releases")!

    let base: URL
    let key: String
    public init(base: URL = Self.home) { self.init(base: base, key: Self.key) }
    init(base: URL, key: String) { self.base = base; self.key = key }

    public func latest() async throws -> Release {
        let list = try await fetch("latest/download/update.json"), signature = try await fetch("latest/download/update.json.sig")
        return try Self.read(list, signature: signature, key: key)
    }

    static func read(_ list: Data, signature: Data, key: String) throws -> Release {
        guard let der = Data(base64Encoded: key), let signer = try? P256.Signing.PublicKey(derRepresentation: der),
              let signature = try? P256.Signing.ECDSASignature(derRepresentation: signature),
              signer.isValidSignature(signature, for: list),
              let release = try? JSONDecoder().decode(Release.self, from: list),
              Release.numbers(release.version) != nil, release.mac.size > 0, release.mac.file.wholeMatch(of: /[A-Za-z0-9][A-Za-z0-9.-]*/) != nil
        else { throw UpdateError.untrusted }
        return release
    }

    @concurrent
    public func download(_ release: Release, to file: URL) async throws {
        let files = FileManager.default, part = file.appendingPathExtension("part")
        defer { try? files.removeItem(at: part) }
        files.createFile(atPath: part.path, contents: nil)
        let handle = try FileHandle(forWritingTo: part)
        defer { try? handle.close() }
        try await receive("download/v\(release.version)/\(release.mac.file)", limit: release.mac.size) { try handle.write(contentsOf: $0) }
        guard try MalwareScanner.hash(of: part) == release.mac.sha256 else { throw UpdateError.untrusted }
        try files.moveItem(at: part, to: file)
    }

    @concurrent
    private func fetch(_ path: String) async throws -> Data {
        var data = Data()
        try await receive(path, limit: 64 << 10) { data += $0 }
        return data
    }

    /// Reads a response in pieces and gives up if it's longer than it should be.
    private func receive(_ path: String, limit: Int, _ use: (Data) throws -> Void) async throws {
        let (bytes, response) = try await Self.session.bytes(from: base.appending(path: path))
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw UpdateError.unreachable }
        var chunk = Data(capacity: 1 << 16), total = 0
        for try await byte in bytes {
            total += 1
            guard total <= limit else { throw UpdateError.untrusted }
            chunk.append(byte)
            if chunk.count == 1 << 16 { try use(chunk); chunk.removeAll(keepingCapacity: true) }
        }
        try use(chunk)
    }

    private static let session: URLSession = {
        let setup = URLSessionConfiguration.ephemeral
        setup.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        setup.timeoutIntervalForRequest = 30
        return URLSession(configuration: setup)
    }()
}

/// A new copy of the app, checked and waiting next to the old one.
public struct StagedApp: Sendable {
    let folder: URL, new: URL, current: URL

    /// False when the app runs from its disk image, or from where macOS moves apps that were never put in a folder.
    public static func canReplace(_ app: URL) -> Bool {
        app.pathExtension == "app" && !app.path.contains("/AppTranslocation/") && FileManager.default.isWritableFile(atPath: app.deletingLastPathComponent().path)
    }

    @concurrent
    public static func prepare(_ release: Release, from feed: UpdateFeed, replacing current: URL) async throws -> StagedApp {
        guard canReplace(current) else { throw UpdateError.notInstallable }
        let files = FileManager.default
        // On the same disk as the app, so the swap is a rename.
        let folder = try files.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: current, create: true)
        do {
            let zip = folder.appending(path: "Toss.zip"), new = folder.appending(path: "new")
            try await feed.download(release, to: zip)
            try await MalwareScanner.expect("/usr/bin/ditto", ["-x", "-k", zip.path, new.path])
            try files.removeItem(at: zip)
            let app = new.appending(path: "Toss.app")
            try await MalwareScanner.expect("/usr/bin/codesign", ["--verify", "--strict", app.path])
            guard let info = NSDictionary(contentsOf: app.appending(path: "Contents/Info.plist")),
                  info["CFBundleShortVersionString"] as? String == release.version else { throw UpdateError.untrusted }
            return StagedApp(folder: folder, new: app, current: current)
        } catch {
            try? files.removeItem(at: folder)
            throw error
        }
    }

    /// Fast enough to run while quitting. Puts the old app back if anything goes wrong.
    public func install() throws {
        let files = FileManager.default, old = folder.appending(path: "old.app")
        try files.moveItem(at: current, to: old)
        do { try files.moveItem(at: new, to: current) } catch {
            try? files.moveItem(at: old, to: current)
            throw error
        }
        try? files.removeItem(at: folder)
    }

    public func discard() { try? FileManager.default.removeItem(at: folder) }
}
