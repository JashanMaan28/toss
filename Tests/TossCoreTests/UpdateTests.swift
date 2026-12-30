import CryptoKit
import Foundation
import Testing
@testable import TossCore

@Suite struct Updating {
    let signer = P256.Signing.PrivateKey()
    var key: String { signer.publicKey.derRepresentation.base64EncodedString() }

    private func list(_ version: String = "1.2.0", file: String = "Toss-mac.zip") -> Data {
        Data(#"{"version":"\#(version)","mac":{"file":"\#(file)","size":3,"sha256":"ab"},"later":{}}"#.utf8)
    }
    private func signature(_ data: Data) throws -> Data { try signer.signature(for: data).derRepresentation }

    @Test func `a signed list is read`() throws {
        let release = try UpdateFeed.read(list(), signature: signature(list()), key: key)
        #expect(release.version == "1.2.0")
    }

    @Test func `a changed list is refused`() throws {
        let good = try signature(list())
        #expect(throws: UpdateError.self) { try UpdateFeed.read(list("9.9.9"), signature: good, key: key) }
    }

    @Test func `someone else’s signature is refused`() throws {
        let other = try P256.Signing.PrivateKey().signature(for: list()).derRepresentation
        #expect(throws: UpdateError.self) { try UpdateFeed.read(list(), signature: other, key: key) }
        #expect(throws: UpdateError.self) { try UpdateFeed.read(list(), signature: Data(), key: key) }
    }

    @Test(arguments: ["../../x", "", ".hidden", "a/b.zip"]) func `odd file names are refused`(_ name: String) throws {
        let data = list(file: name), signed = try signature(data)
        #expect(throws: UpdateError.self) { try UpdateFeed.read(data, signature: signed, key: key) }
    }

    @Test(arguments: [("1.2.0", "1.1.9", true), ("1.10.0", "1.9.0", true), ("2.0.0", "1.99.99", true), ("1.1.0", "1.1.0", false), ("1.0.9", "1.1.0", false), ("1.2", "1.1.0", false), ("1.2.0", "junk", false)])
    func `only newer versions count`(_ new: String, _ current: String, _ isNewer: Bool) throws {
        let release = try JSONDecoder().decode(Release.self, from: list(new))
        #expect(release.isNewer(than: current) == isNewer)
    }

    @Test func `apps outside a normal folder can’t be replaced`() {
        #expect(!StagedApp.canReplace(URL(filePath: "/private/var/folders/x/AppTranslocation/y/d/Toss.app")))
        #expect(!StagedApp.canReplace(URL(filePath: "/Volumes/Toss-that-is-not-there/Toss.app")))
    }

    @Test(.enabled(if: ProcessInfo.processInfo.environment["TOSS_TEST_ADB"] != nil), .timeLimit(.minutes(2)))
    func `ADB arrives from Google and runs`() async throws {
        let folder = FileManager.default.temporaryDirectory.appending(path: "Toss-ADB-\(UUID().uuidString)/ADB")
        defer { try? FileManager.default.removeItem(at: folder.deletingLastPathComponent()) }
        try await ADB.install(into: folder) { _ in }
        try await MalwareScanner.expect(folder.appending(path: "adb").path, ["version"])
    }
}
