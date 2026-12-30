import Foundation

/// Gets ADB straight from Google, for people who don't already have it.
extension ADB {
    public static let folder = URL.applicationSupportDirectory.appending(path: "\(Bundle.main.bundleIdentifier ?? "Toss")/ADB")
    public static let terms = URL(string: "https://developer.android.com/tools/releases/platform-tools")!
    private static let package = URL(string: "https://dl.google.com/android/repository/platform-tools-latest-darwin.zip")!

    @concurrent
    public static func install(into folder: URL = folder, progress: @escaping @Sendable (Double) -> Void) async throws {
        let files = FileManager.default
        let staging = folder.deletingLastPathComponent().appending(path: "ADB-\(UUID().uuidString)")
        defer { try? files.removeItem(at: staging) }
        try files.createDirectory(at: staging, withIntermediateDirectories: true)
        let zip = staging.appending(path: "tools.zip"), adb = staging.appending(path: "platform-tools/adb")
        try await MalwareScanner.fetch(package, to: zip) { progress($0) }
        try await MalwareScanner.expect("/usr/bin/ditto", ["-x", "-k", zip.path, staging.path])
        // The download always has the latest version, so there's no fingerprint to compare. Google's signature stands in.
        try await MalwareScanner.expect("/usr/bin/codesign", [
            "--verify", "--strict", "-R=anchor apple generic and certificate leaf[subject.OU] = \"EQHXZ8M8AV\"", adb.path,
        ])
        try? files.removeItem(at: folder)
        try files.createDirectory(at: folder, withIntermediateDirectories: true)
        try files.moveItem(at: adb, to: folder.appending(path: "adb"))
    }
}
