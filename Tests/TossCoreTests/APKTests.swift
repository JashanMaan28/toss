import Foundation
import Testing
@testable import TossCore

private let environment = ProcessInfo.processInfo.environment

private func info(minSDK: Int = 21, abis: Set<String> = []) -> APKInfo {
    APKInfo(package: "com.example.app", label: "Example", version: "1", minSDK: minSDK, abis: abis, isForTV: true)
}

private struct Blob: ByteSource {
    let data: Data
    var size: Int { data.count }
    func read(_ offset: Int, _ count: Int) async throws -> Data {
        guard offset >= 0, count >= 0, offset + count <= size else { throw ZipError.damaged }
        return data.subdata(in: offset..<offset + count)
    }
}

@Suite struct Compatibility {
    let tv = TVDetails(model: "TV", sdk: 28, abis: ["armeabi-v7a", "armeabi"])

    private func package(_ info: APKInfo, parts: [String?] = [nil]) -> AppPackage {
        AppPackage(info: info, parts: parts.map { .init(source: Blob(data: Data()), abi: $0) })
    }

    @Test func `app without native code fits any TV`() throws {
        #expect(try package(info()).fitted(to: tv).parts.count == 1)
    }

    @Test func `64-bit-only app is rejected on a 32-bit TV`() {
        #expect(throws: PackageError.wrongChip(needs: ["arm64-v8a"])) {
            try package(info(abis: ["arm64-v8a"])).fitted(to: tv)
        }
    }

    @Test func `app for a newer Android is rejected`() {
        #expect(throws: PackageError.tooOld(needs: 31)) { try package(info(minSDK: 31)).fitted(to: tv) }
    }

    @Test func `only the matching chip split is kept`() throws {
        let bundle = package(info(abis: ["arm64-v8a", "armeabi-v7a"]), parts: [nil, "arm64-v8a", "armeabi-v7a"])
        #expect(try bundle.fitted(to: tv).parts.map(\.abi) == [nil, "armeabi-v7a"])
    }
}

@Suite struct Parsing {
    @Test(arguments: ["com.example.app", "a.b_c.D9"]) func `valid package names`(_ name: String) {
        #expect(APKInfo.isValid(package: name))
    }

    @Test(arguments: ["", "single", "com.x; reboot", "com.x'y", "$(id).a", "com.x\nid"])
    func `package names that could reach the shell are rejected`(_ name: String) {
        #expect(!APKInfo.isValid(package: name))
    }

    @Test func `device list`() {
        let list = ADBDevice.list("10.0.0.2:5555\tdevice\n10.0.0.3:5555\tunauthorized\nabc\toffline\n")
        #expect(list.map(\.state) == [.ready, .needsApproval, .offline])
        #expect(ADBDevice.list("").isEmpty)
    }

    @Test func `install failure code`() {
        let failure = TVConnection.failure("Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE: no space]")
        #expect(failure.code == "INSTALL_FAILED_INSUFFICIENT_STORAGE")
        #expect(throws: Never.self) { try TVConnection.check("Success: streamed 10 bytes") }
    }

    @Test func `garbage never crashes the parsers`() async {
        var random = SystemRandomNumberGenerator()
        for _ in 0..<300 {
            var bytes = (0..<400).map { _ in UInt8.random(in: 0...255, using: &random) }
            bytes.replaceSubrange(0..<12, with: [2, 0, 12, 0, 144, 1, 0, 0, 1, 0, 0, 0])
            _ = BinaryXML.parse(Data(bytes))
            _ = ResourceTable(Data(bytes)).candidates(0x7f01_0000)
            await #expect(throws: (any Error).self) { try await ZipArchive(Blob(data: Data(bytes))) }
        }
    }
}

/// Runs against a real file: TOSS_TEST_APK=/path/to/app.apk
@Suite(.enabled(if: environment["TOSS_TEST_APK"] != nil)) struct RealFile {
    @Test func `reads name, version and artwork`() async throws {
        let package = try await AppPackage.open(URL(filePath: environment["TOSS_TEST_APK"]!))
        let art = try #require(package.info.artwork)
        #expect(!package.info.label.isEmpty && !package.info.version.isEmpty)
        if let out = environment["TOSS_TEST_ART"] { try art.png.write(to: URL(filePath: out)) }
        var shown = package.info
        shown.artwork = nil
        print(shown, "banner:", art.isBanner, "tint:", art.tint, "parts:", package.parts.count, "data:", package.dataFiles.count)
        package.removeScratch()
    }
}
