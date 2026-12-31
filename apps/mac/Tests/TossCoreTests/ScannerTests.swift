import Foundation
import Synchronization
import Testing
@testable import TossCore

private let environment = ProcessInfo.processInfo.environment

@Suite struct ScanResults {
    @Test func `clean, infected and failed scans are told apart`() throws {
        #expect(try MalwareScanner.verdict(status: 0, output: "") == .clean)
        #expect(try MalwareScanner.verdict(status: 1, output: "/a b/x.apk: Andr.Trojan.X-1 FOUND\n") == .infected("Andr.Trojan.X-1"))
        #expect(throws: ScanError.self) { try MalwareScanner.verdict(status: 2, output: "ERROR: no database") }
        #expect(throws: ScanError.self) { try MalwareScanner.verdict(status: 15, output: "") }
    }

    @Test func `skipped content never counts as clean`() {
        #expect(throws: ScanError.incomplete) {
            try MalwareScanner.verdict(status: 1, output: "x.apk: Heuristics.Limits.Exceeded.MaxFileSize FOUND\n")
        }
    }

    @Test func `parts that claim to be encrypted aren't clean`() {
        #expect(throws: ScanError.incomplete) {
            try MalwareScanner.verdict(status: 1, output: "x.apk: Heuristics.Encrypted.Zip FOUND\n")
        }
    }

    @Test func `a real threat wins over a skipped part`() throws {
        let output = "x.apk: Heuristics.Limits.Exceeded.MaxFileSize FOUND\nx.apk: Andr.Trojan.X-1 FOUND\n"
        #expect(try MalwareScanner.verdict(status: 1, output: output) == .infected("Andr.Trojan.X-1"))
    }

    @Test func `scan progress keeps moving, never goes back and never ends early`() {
        let now = Mutex(0.0), meter = ScanMeter(sizes: [10_000_000, 10_000_000]) { now.withLock { $0 } }
        var last = -1.0
        func wait(_ seconds: Int) {
            for _ in 0..<seconds {
                now.withLock { $0 += 1 }
                #expect(meter.fraction > last && meter.fraction < 1)
                last = meter.fraction
            }
        }
        wait(20)
        #expect(last < 0.599)
        now.withLock { $0 += 10 }
        meter.finish(1)
        #expect(abs(meter.fraction - 15.1 / 25.2) < 0.001)
        wait(40)
        meter.finish(2)
        #expect(meter.fraction == 1)
    }

    @Test func `download progress spans several files`() {
        let meter = DownloadMeter(expected: 100)
        #expect(meter.read("  10.00MiB/20.00MiB") == 0.1)
        #expect(meter.read("  20.00MiB/20.00MiB") == 0.2)
        #expect(meter.read("  0B/80.00MiB") == 0.2)
        #expect(meter.read("  80.00MiB/80.00MiB") == 1)
    }
}

/// Downloads the real scanner: TOSS_TEST_SCANNER=/empty/folder TOSS_TEST_SCAN_FILES=/folder/with/clean.apk+bad.apk+bad.xapk+posing.apk
@Suite(.enabled(if: environment["TOSS_TEST_SCANNER"] != nil)) struct RealScanner {
    @Test func `sets up, catches the test virus, and removes itself`() async throws {
        let scanner = MalwareScanner(folder: URL(filePath: environment["TOSS_TEST_SCANNER"]!).appending(path: "Scan ner"))
        let files = URL(filePath: environment["TOSS_TEST_SCAN_FILES"]!)
        #expect(!scanner.isInstalled)
        try await scanner.install { _ in }
        #expect(scanner.isInstalled)

        async let clean = scanner.scan([files.appending(path: "clean.apk")])
        async let bad = scanner.scan([files.appending(path: "clean.apk"), files.appending(path: "bad.apk")])
        async let nested = scanner.scan([files.appending(path: "bad.xapk")])
        #expect(try await clean == .clean)
        #expect(try await bad == .infected("Eicar-Test-Signature"))
        #expect(try await nested == .infected("Eicar-Test-Signature"))

        // Android runs entries that claim to be encrypted, so the scanner mustn't skip them quietly.
        let locked = files.appending(path: "locked.apk")
        var data = try Data(contentsOf: files.appending(path: "clean.apk"))
        for (signature, flags) in [([0x50, 0x4B, 3, 4], 6), ([0x50, 0x4B, 1, 2], 8)] as [([UInt8], Int)] {
            var start = data.startIndex
            while let found = data.range(of: Data(signature), in: start..<data.endIndex) {
                data[found.lowerBound + flags] |= 1
                start = found.upperBound
            }
        }
        try data.write(to: locked)
        await #expect(throws: ScanError.incomplete) { try await scanner.scan([locked]) }

        // The way the app does it.
        let package = try await AppPackage.open(files.appending(path: "clean.apk"))
        #expect(try await scanner.scan(package) == .clean)
        // Looks like a TAR as well, so ClamAV never opens it and says OK. In the copy it does.
        let posing = try await AppPackage.open(files.appending(path: "posing.apk"))
        #expect(try await scanner.scan(posing) == .infected("Eicar-Test-Signature"))

        scanner.remove()
        #expect(!FileManager.default.fileExists(atPath: scanner.folder.path))
    }

    @Test func `turning it off during setup leaves nothing behind`() async throws {
        let parent = URL(filePath: environment["TOSS_TEST_SCANNER"]!).appending(path: "cancel")
        let scanner = MalwareScanner(folder: parent.appending(path: "Scanner"))
        let (started, report) = AsyncStream.makeStream(of: Void.self)
        let setup = Task { try await scanner.install { if $0 > 0.03 { report.yield() } } }
        for await _ in started { break }
        setup.cancel()
        await #expect(throws: (any Error).self) { try await setup.value }
        #expect(try FileManager.default.contentsOfDirectory(atPath: parent.path).isEmpty)
    }
}
