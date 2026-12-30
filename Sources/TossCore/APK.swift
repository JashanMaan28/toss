import Foundation

public struct APKInfo: Sendable, Codable, Equatable {
    public var package: String
    public var label: String
    public var version: String
    public var minSDK: Int
    /// Chip types the app has native code for. Empty means it runs on any.
    public var abis: Set<String>
    /// Shows up on the TV's home screen.
    public var isForTV: Bool
    public var splitName: String?
    public var artwork: Artwork?

    public static func isValid(package: String) -> Bool {
        package.wholeMatch(of: /[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)+/) != nil
    }

    @concurrent
    public static func read(_ source: any ByteSource) async throws -> APKInfo {
        let archive = try await ZipArchive(source)
        guard let manifestData = try await archive.data("AndroidManifest.xml"),
              let manifest = BinaryXML.parse(manifestData), manifest.name == "manifest",
              let package = manifest["package"]?.string, isValid(package: package)
        else { throw PackageError.unreadable }

        let table = ResourceTable(try await archive.data("resources.arsc", limit: 128 << 20) ?? Data())
        let application = manifest.children.first { $0.name == "application" }
        let categories = manifest.descendants.filter { $0.name == "category" }.compactMap { $0["name"]?.string }
        let launcher = manifest.descendants.first { node in
            (node.name == "activity" || node.name == "activity-alias") && node.descendants.contains {
                $0.name == "category" && $0["name"]?.string == "android.intent.category.LEANBACK_LAUNCHER"
            }
        }

        let renderer = DrawableRenderer(archive: archive, table: table)
        var artwork: Artwork?
        if let banner = await renderer.image(for: launcher?["banner"] ?? application?["banner"]),
           Double(banner.width) / Double(banner.height) > 1.4 {
            artwork = Artwork(banner, isBanner: true)
        } else if let icon = await renderer.image(for: application?["icon"]) {
            artwork = Artwork(icon, isBanner: false)
        }

        let libraries = archive.entries.keys.compactMap { name -> String? in
            let parts = name.split(separator: "/")
            return parts.count == 3 && parts[0] == "lib" ? String(parts[1]) : nil
        }
        return APKInfo(
            package: package,
            label: table.string(application?["label"]) ?? package,
            version: table.string(manifest["versionName"]) ?? "",
            minSDK: manifest.children.first { $0.name == "uses-sdk" }?["minSdkVersion"]?.int ?? 1,
            abis: Set(libraries),
            isForTV: categories.contains("android.intent.category.LEANBACK_LAUNCHER"),
            splitName: manifest["split"]?.string,
            artwork: artwork)
    }
}

public enum PackageError: Error, Equatable {
    case unreadable, encrypted
    case wrongChip(needs: Set<String>)
    case tooOld(needs: Int)
}

/// Something you can drop: a single APK, or a bundle of split APKs with optional data files.
public struct AppPackage: Sendable {
    public struct Part: Sendable {
        public let source: any ByteSource
        let abi: String?
    }
    public struct DataFile: Sendable {
        public let name: String
        public let source: any ByteSource
    }

    public static let extensions = ["apk", "apks", "xapk", "apkm"]

    public var info: APKInfo
    public var parts: [Part]
    public var dataFiles: [DataFile] = []
    var scratch: URL?

    public func removeScratch() {
        if let scratch { try? FileManager.default.removeItem(at: scratch) }
    }

    @concurrent
    public static func open(_ url: URL) async throws -> AppPackage {
        let file = try FileSource(url)
        let archive: ZipArchive
        do { archive = try await ZipArchive(file) } catch { throw PackageError.unreadable }
        if archive.entries["AndroidManifest.xml"] != nil {
            return AppPackage(info: try await APKInfo.read(file), parts: [Part(source: file, abi: nil)])
        }
        return try await openBundle(archive)
    }

    private static func openBundle(_ archive: ZipArchive) async throws -> AppPackage {
        let scratch = FileManager.default.temporaryDirectory.appending(path: "Toss-\(UUID().uuidString)")
        do {
            var names = archive.entries.keys.filter { $0.hasSuffix(".apk") }.sorted()
            // bundletool output has both splits and prebuilt standalones. Only one set can be installed.
            if names.contains("universal.apk") { names = ["universal.apk"] }
            else if names.contains(where: { $0.hasPrefix("splits/") }) { names.removeAll { !$0.hasPrefix("splits/") } }
            guard !names.isEmpty else { throw PackageError.unreadable }

            var base: APKInfo?, parts: [Part] = [], splitABIs: Set<String> = []
            for name in names {
                let source = try await archive.open(archive.entries[name]!, unpackingInto: scratch)
                let info: APKInfo
                do { info = try await APKInfo.read(source) } catch is ZipError { throw PackageError.encrypted }
                if info.splitName == nil {
                    // XAPKs without splits can hold several apps; the first is the main one.
                    if base != nil { continue }
                    base = info
                    parts.insert(Part(source: source, abi: nil), at: 0)
                } else {
                    let abi = info.abis.count == 1 ? info.abis.first : nil
                    splitABIs.formUnion(info.abis)
                    parts.append(Part(source: source, abi: abi))
                }
            }
            guard var info = base else { throw PackageError.unreadable }
            info.abis.formUnion(splitABIs)

            var package = AppPackage(info: info, parts: parts, scratch: scratch)
            for (name, entry) in archive.entries where name.hasSuffix(".obb") {
                let file = name.split(separator: "/").last.map(String.init) ?? ""
                guard file.wholeMatch(of: /[A-Za-z0-9_.\-]+/) != nil else { continue }
                package.dataFiles.append(DataFile(
                    name: file, source: try await archive.open(entry, unpackingInto: scratch)))
            }
            return package
        } catch {
            try? FileManager.default.removeItem(at: scratch)
            throw error
        }
    }

    /// Drops splits for other chips, or explains why the app can't run on this TV.
    public func fitted(to tv: TVDetails) throws -> AppPackage {
        guard info.minSDK <= tv.sdk else { throw PackageError.tooOld(needs: info.minSDK) }
        guard !info.abis.isEmpty else { return self }
        guard let best = tv.abis.first(where: info.abis.contains) else { throw PackageError.wrongChip(needs: info.abis) }
        var copy = self
        copy.parts.removeAll { $0.abi != nil && $0.abi != best }
        return copy
    }
}

public struct TVDetails: Sendable, Equatable {
    public var model: String
    public var sdk: Int
    public var abis: [String]

    public init(model: String, sdk: Int, abis: [String]) {
        self.model = model
        self.sdk = sdk
        self.abis = abis
    }

    public static func androidVersion(_ sdk: Int) -> String {
        let names = [21: "5", 22: "5.1", 23: "6", 24: "7", 25: "7.1", 26: "8", 27: "8.1", 28: "9", 29: "10", 30: "11", 31: "12", 32: "12L"]
        return names[sdk] ?? (sdk > 32 ? String(sdk - 20) : "4")
    }
}
