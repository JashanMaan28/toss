import Foundation
import Testing
@testable import TossCore

private let environment = ProcessInfo.processInfo.environment

/// Runs against a disposable emulator: TOSS_TEST_SERIAL=emulator-5554 TOSS_TEST_FIXTURES=/path
@Suite(.serialized, .enabled(if: environment["TOSS_TEST_SERIAL"] != nil)) struct OnDevice {
    let tv = TVConnection(serial: environment["TOSS_TEST_SERIAL"] ?? "")
    let folder = URL(filePath: environment["TOSS_TEST_FIXTURES"] ?? "")
    let sample = "com.toss.sample"

    private func install(_ name: String, report: @escaping @Sendable (TVConnection.InstallStep) -> Void = { _ in }) async throws {
        let details = try await tv.details()
        let package = try await AppPackage.open(folder.appending(path: name))
        defer { package.removeScratch() }
        try await tv.install(try package.fitted(to: details), sdk: details.sdk, step: report)
    }

    private func failure(_ name: String) async -> String? {
        do { try await install(name); return nil } catch let error as InstallFailure { return error.code } catch { return "\(error)" }
    }

    private func version() async throws -> String {
        try await tv.run("dumpsys package \(sample) | grep versionCode")
    }

    @Test func `full life of an app`() async throws {
        _ = try? await tv.remove(sample)
        try await install("v1.apk")
        var app = try #require(try await tv.apps().first { $0.package == sample })

        let info = try await tv.info(for: app)
        #expect(info.label == "Sample App" && info.version == "1.0")
        #expect(info.artwork?.isBanner == false)
        if let out = environment["TOSS_TEST_ART"] { try info.artwork?.png.write(to: URL(filePath: out)) }

        try await install("v2.apk")
        #expect(try await version().contains("versionCode=2"))
        #expect(await failure("v1.apk") == "INSTALL_FAILED_VERSION_DOWNGRADE")
        #expect(await failure("other.apk") == "INSTALL_FAILED_UPDATE_INCOMPATIBLE")

        try await tv.open(sample)
        try await Task.sleep(for: .seconds(1))
        #expect(try await tv.run("dumpsys activity activities | grep -m1 ResumedActivity").contains(sample))

        try await install("bundle.xapk")
        #expect(try await version().contains("versionCode=3"))
        let paths = try await tv.run("pm path \(sample)")
        #expect(paths.contains("arm64") && !paths.contains("x86"))
        #expect(try await tv.run("stat -c %s /sdcard/Android/obb/\(sample)/main.3.\(sample).obb") == "5000000")

        try await tv.remove(sample)
        #expect(try await !tv.apps().contains { $0.package == sample })
        app.info = nil
    }

    @Test func `apps that can't run are caught before sending`() async throws {
        #expect(await failure("x86only.apk")?.contains("wrongChip") == true)
        #expect(await failure("future.apk")?.contains("tooOld") == true)
    }

    @Test func `cancelling mid-transfer stops and leaves nothing behind`() async throws {
        let big = try #require(environment["TOSS_TEST_APK"])
        let package = try await AppPackage.open(URL(filePath: big))
        let before = try await tv.apps().map(\.package)
        let (steps, continuation) = AsyncStream.makeStream(of: Void.self)
        let task = Task {
            try await tv.install(package, sdk: 34) { if case .sending(let sent, _) = $0, sent > 2_000_000 { continuation.yield() } }
        }
        for await _ in steps { break }
        task.cancel()
        await #expect(throws: (any Error).self) { try await task.value }
        #expect(try await tv.apps().map(\.package) == before)
        let sessions = try await tv.run("dumpsys package installs | sed -n '/Active install sessions/,/Finalized/p' | grep -c 'Session [0-9]'")
        #expect(sessions == "0")
    }
}
