import SwiftUI
import TossCore

/// The malware scanner's switch, setup and results. Nothing is downloaded until it's turned on.
@Observable
final class Protection {
    enum State: Equatable { case off, settingUp(Double), updating, ready, failed }

    private(set) var state = State.off
    private(set) var updatedAt: Date?
    /// Of the scan that's running. Nil when there's none.
    private(set) var scanProgress: Double?

    @ObservationIgnored private var setup: Task<Void, any Error>?
    @ObservationIgnored private var cleared: Set<String> = []
    private let scanner = MalwareScanner(
        folder: .applicationSupportDirectory.appending(path: "\(Bundle.main.bundleIdentifier ?? "Toss")/Scanner"))

    var isOn: Bool { state != .off }
    var setupProgress: Double? {
        if case .settingUp(let done) = state { min(done, 0.99) } else { nil }
    }

    func start() {
        guard UserDefaults.standard.bool(forKey: "scan") else { return }
        updatedAt = scanner.updatedAt
        if scanner.isInstalled { state = .ready; refreshIfNeeded() } else { setUp() }
    }

    func toggle(_ on: Bool) {
        guard on != isOn else { return }
        UserDefaults.standard.set(on, forKey: "scan")
        if on { return setUp() }
        let pending = setup
        setup = nil
        pending?.cancel()
        cleared = []
        withAnimation(Motion.swap) { state = .off }
        Task {
            _ = await pending?.result
            if !isOn { scanner.remove() }
        }
    }

    func setUp() {
        let previous = setup
        withAnimation(Motion.swap) { state = .settingUp(0) }
        setup = Task {
            _ = await previous?.result
            try Task.checkCancellation()
            do {
                if !scanner.isInstalled {
                    let (values, report) = AsyncStream.makeStream(of: Double.self, bufferingPolicy: .bufferingNewest(1))
                    async let installing: Void = {
                        defer { report.finish() }
                        try await scanner.install { report.yield($0) }
                    }()
                    for await value in values where !Task.isCancelled { state = .settingUp(value) }
                    try await installing
                }
                try Task.checkCancellation()
                updatedAt = scanner.updatedAt
                withAnimation(Motion.swap) { state = .ready }
            } catch {
                if !Task.isCancelled { withAnimation(Motion.swap) { state = .failed } }
                throw error
            }
        }
    }

    /// Gets new definitions once a day. Being offline isn't an error: the ones on disk still work.
    private func refreshIfNeeded() {
        guard state == .ready, updatedAt.map({ $0.timeIntervalSinceNow < -86_400 }) ?? true else { return }
        state = .updating
        setup = Task {
            if (try? await scanner.update()) != nil { cleared = [] }
            try Task.checkCancellation()
            updatedAt = scanner.updatedAt
            state = .ready
        }
    }

    /// Waits for setup if it's still running. Throws unless the file was really scanned.
    func check(_ package: AppPackage, hash: String) async throws -> MalwareScanner.Verdict {
        if state == .failed { setUp() }
        refreshIfNeeded()
        while isOn, state != .ready {
            if state == .failed { throw ScanError.setupFailed("") }
            try await Task.sleep(for: .milliseconds(150))
        }
        guard isOn else { throw CancellationError() }
        if cleared.contains(hash) { return .clean }
        let (values, report) = AsyncStream.makeStream(of: Double.self, bufferingPolicy: .bufferingNewest(1))
        defer { scanProgress = nil }
        async let scanning = {
            defer { report.finish() }
            return try await scanner.scan(package) { report.yield($0) }
        }()
        for await value in values { withAnimation(.linear(duration: 0.12)) { scanProgress = value } }
        let verdict = try await scanning
        if verdict == .clean { cleared.insert(hash) }
        return verdict
    }

    #if DEBUG
    func demo(_ state: State, scan: Double? = nil) { self.state = state; updatedAt = .now; scanProgress = scan }
    #endif
}
