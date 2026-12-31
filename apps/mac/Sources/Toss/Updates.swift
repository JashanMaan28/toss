import AppKit
import SwiftUI
import TossCore

/// Keeps Toss up to date. New versions download quietly and go in when it quits.
@Observable
final class Updates {
    enum State: Equatable { case idle, checking, downloading, current, ready(String), failed, stuck }

    private(set) var state = State.idle
    var isAutomatic = !UserDefaults.standard.bool(forKey: "manualUpdates") {
        didSet {
            UserDefaults.standard.set(!isAutomatic, forKey: "manualUpdates")
            if isAutomatic { check() }
        }
    }
    let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.0.0"
    static let notes = URL(string: "https://github.com/JashanMaan28/toss/blob/main/CHANGELOG.md")!

    @ObservationIgnored private var staged: StagedApp?
    @ObservationIgnored private var work: Task<Void, Never>?

    private var feed: UpdateFeed {
        #if DEBUG
        if let base = ProcessInfo.processInfo.environment["TOSS_RELEASES"].flatMap(URL.init(string:)) { return UpdateFeed(base: base) }
        #endif
        return UpdateFeed()
    }

    var ready: String? { if case .ready(let version) = state { version } else { nil } }

    func start() {
        // Not when run straight from the build folder.
        guard Bundle.main.bundleURL.pathExtension == "app" else { return }
        Task {
            while true {
                if isAutomatic { check() }
                try? await Task.sleep(for: .seconds(6 * 3600))
            }
        }
    }

    func check() {
        guard work == nil, ready == nil else { return }
        withAnimation(Motion.swap) { state = .checking }
        work = Task {
            let new: State
            do { new = try await fetch() } catch UpdateError.notInstallable { new = .stuck } catch { new = .failed }
            withAnimation(Motion.swap) { state = new }
            work = nil
        }
    }

    private func fetch() async throws -> State {
        let feed = feed
        let release = try await feed.latest()
        guard release.isNewer(than: version) else { return .current }
        withAnimation(Motion.swap) { state = .downloading }
        staged = try await StagedApp.prepare(release, from: feed, replacing: Bundle.main.bundleURL)
        return .ready(release.version)
    }

    func restart() {
        guard installOnQuit() else { return withAnimation(Motion.swap) { state = .stuck } }
        let opener = Process()
        opener.executableURL = URL(filePath: "/bin/sh")
        opener.arguments = ["-c", "while /bin/kill -0 \"$1\" 2>/dev/null; do /bin/sleep 0.1; done; exec /usr/bin/open \"$2\"",
                            "sh", String(ProcessInfo.processInfo.processIdentifier), Bundle.main.bundlePath]
        try? opener.run()
        NSApp.terminate(nil)
    }

    @discardableResult
    func installOnQuit() -> Bool {
        guard let staged else { return false }
        self.staged = nil
        do { try staged.install() } catch {
            staged.discard()
            return false
        }
        return true
    }

    #if DEBUG
    func demo(_ state: State) { self.state = state }
    #endif
}
