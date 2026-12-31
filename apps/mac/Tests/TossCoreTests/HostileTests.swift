import Compression
import Foundation
import Testing
@testable import TossCore

private func little(_ value: Int, _ size: Int) -> Data { Data((0..<size).map { UInt8(truncatingIfNeeded: value >> ($0 * 8)) }) }
private func words(_ values: Int...) -> Data { values.reduce(Data()) { $0 + little($1, 4) } }
private func shorts(_ values: Int...) -> Data { values.reduce(Data()) { $0 + little($1, 2) } }

private struct Blob: ByteSource {
    let data: Data
    var size: Int { data.count }
    func read(_ offset: Int, _ count: Int) async throws -> Data {
        guard offset >= 0, count >= 0, offset + count <= size else { throw ZipError.damaged }
        return data.subdata(in: offset..<offset + count)
    }
}

/// What one of a ZIP's two descriptions of a file says. Whatever is left out is told truthfully.
private struct Says { var method: Int?, flags = 0, packed: Int?, size: Int?, at: Int? }
private struct Item { let name: String, data: Data; var isPacked = false, local = Says(), index = Says() }

private func deflate(_ data: Data) throws -> Data {
    var output = Data()
    let filter = try OutputFilter(.compress, using: .zlib) { if let data = $0 { output += data } }
    try filter.write(data)
    try filter.finalize()
    return output
}

private func zip(_ items: [Item]) throws -> Data {
    var body = Data(), index = Data()
    for item in items {
        let raw = item.isPacked ? try deflate(item.data) : item.data, name = Data(item.name.utf8)
        let header = { (says: Says) in
            shorts(20, says.flags, says.method ?? (item.isPacked ? 8 : 0), 0, 0x21) + words(0, says.packed ?? raw.count, says.size ?? item.data.count) + shorts(name.count, 0)
        }
        index += words(0x0201_4b50) + shorts(20) + header(item.index) + shorts(0, 0, 0) + words(0, item.index.at ?? body.count) + name
        body += words(0x0403_4b50) + header(item.local) + name + raw
    }
    return body + index + words(0x0605_4b50) + shorts(0, 0, items.count, items.count) + words(index.count, body.count) + shorts(0)
}

private func chunk(_ type: Int, _ head: Int, _ parts: Data...) -> Data {
    let body = parts.reduce(Data(), +)
    return shorts(type, 8 + head) + words(8 + body.count) + body
}

/// `name` is the package's own name and, if it has a `label`, that points at a table entry.
private func manifest(package: String, label: Int? = nil) -> Data {
    let texts = ["label", "package", "manifest", "application", package].map { Data([UInt8($0.utf8.count), UInt8($0.utf8.count)]) + Data($0.utf8) + Data([0]) }
    var offsets = Data(), text = Data()
    for next in texts { offsets += words(text.count); text += next }
    text += Data(count: -text.count & 3)
    let tag = { (name: Int, key: Int, type: Int, value: Int) in
        chunk(0x0102, 8, words(1, -1, -1, name), shorts(20, 20, 1, 0, 0, 0), words(-1, key, -1), shorts(8, type << 8), words(value))
    }
    let end = { (name: Int) in chunk(0x0103, 8, words(1, -1, -1, name)) }
    return chunk(3, 0, chunk(1, 20, words(5, 0, 0x100, 28 + offsets.count, 0), offsets, text), chunk(0x0180, 0, words(0x0101_0001)),
                 tag(2, 1, 3, 4), tag(3, 0, 1, label ?? 0), end(3), end(2))
}

/// A table where one name has `count` versions, and every one of them points back at the name.
private func circular(_ count: Int, id: Int) -> Data {
    let version = chunk(0x0201, 76, words(1, 1, 88, 64), Data(count: 60), words(0), shorts(8, 0), words(0), shorts(8, 0x0100), words(id))
    return chunk(2, 4, words(1), chunk(0x0200, 280, words(0x7f), Data(count: 276), (0..<count).reduce(Data()) { all, _ in all + version }))
}

private func inFolder<T>(_ body: (URL) async throws -> T) async throws -> T {
    let folder = FileManager.default.temporaryDirectory.appending(path: "Toss-hostile-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    return try await body(folder)
}
private func save(_ data: Data, in folder: URL, as name: String = "app.xapk") throws -> URL {
    let file = folder.appending(path: name)
    try data.write(to: file)
    return file
}
private let app = Item(name: "AndroidManifest.xml", data: manifest(package: "com.toss.sample"))

/// Files that mean harm. Each of these got through once.
@Suite struct HostileFiles {
    @Test(.timeLimit(.minutes(1))) func `names that point at each other don’t hang it`() async throws {
        let id = 0x7f01_0000
        let data = try zip([Item(name: "AndroidManifest.xml", data: manifest(package: "com.toss.loop", label: id)), Item(name: "resources.arsc", data: circular(2000, id: id))])
        #expect(try await APKInfo.read(Blob(data: data)).label == "com.toss.loop")
    }

    @Test(arguments: [1, 32 << 20 + 1]) func `a small file can’t unpack into a huge one`(_ size: Int) async throws {
        let bomb = try await ZipArchive(Blob(data: zip([Item(name: "base.apk", data: Data(count: 32 << 20), isPacked: true, index: Says(size: size))])))
        try await inFolder { folder in
            await #expect(throws: (any Error).self) { try await bomb.open(bomb.entries["base.apk"]!, unpackingInto: folder) }
            for file in try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.fileSizeKey]) {
                #expect(try file.resourceValues(forKeys: [.fileSizeKey]).fileSize! <= size)
            }
        }
    }

    @Test func `a bundle can’t claim more than fits`() async throws {
        let bundle = try zip((0..<20).map { Item(name: "\($0).apk", data: Data(count: 99), isPacked: true, index: Says(size: 0xffff_fff0)) })
        try await inFolder { folder in
            let file = try save(bundle, in: folder)
            await #expect(throws: PackageError.noSpace) { try await AppPackage.open(file) }
        }
    }

    @Test func `an empty manifest that claims to hold something is refused`() async throws {
        let file = try zip([Item(name: "AndroidManifest.xml", data: Data(), index: Says(method: 8, packed: 0, size: 1))])
        await #expect(throws: (any Error).self) { try await APKInfo.read(Blob(data: file)) }
    }

    @Test func `an ordinary ZIP agrees with itself`() async throws {
        let file = Item(name: "classes.dex", data: Data(repeating: 97, count: 99), isPacked: true)
        var later = file
        later.local = Says(flags: 8, packed: 0, size: 0)
        #expect(try await ZipArchive(Blob(data: zip([file]))).isConsistent())
        #expect(try await ZipArchive(Blob(data: zip([later]))).isConsistent())
        #expect(try await ZipArchive(Blob(data: zip((0..<2000).map { Item(name: "res/\($0)", data: Data(count: $0)) }))).isConsistent())
    }

    @Test(arguments: [(Says(method: 0), Says()), (Says(), Says(method: 0)), (Says(method: 99), Says(method: 99)), (Says(flags: 1), Says()),
                      (Says(), Says(flags: 1)), (Says(packed: 1), Says()), (Says(size: 5), Says())])
    fileprivate func `a ZIP that says two different things is noticed`(_ local: Says, _ index: Says) async throws {
        let file = Item(name: "classes.dex", data: Data(repeating: 97, count: 99), isPacked: true, local: local, index: index)
        #expect(try await !ZipArchive(Blob(data: zip([file]))).isConsistent())
    }

    @Test func `repeats and leftovers are noticed`() async throws {
        #expect(try await !ZipArchive(Blob(data: zip([app, app]))).isConsistent())
        #expect(try await !ZipArchive(Blob(data: zip([app]) + Data("more".utf8))).isConsistent())
        let elsewhere = Says(packed: 0xffff_ffff, size: 0xffff_ffff)
        #expect(try await !ZipArchive(Blob(data: zip([Item(name: "a", data: Data([1]), local: elsewhere, index: elsewhere)]))).isConsistent())
        // One file inside another, and something before the first.
        let inside = try zip([Item(name: "b", data: Data([1]))]).prefix(32)
        #expect(try await !ZipArchive(Blob(data: zip([Item(name: "a", data: inside), Item(name: "b", data: Data([1]), index: Says(at: 31))]))).isConsistent())
        #expect(try await !ZipArchive(Blob(data: zip([Item(name: "a", data: inside, index: Says(at: 31))]))).isConsistent())
    }

    @Test func `the plain copy for the scanner holds the same`() async throws {
        let files = [app, Item(name: "a", data: Data(repeating: 97, count: 5000), isPacked: true), Item(name: "empty", data: Data())]
        let archive = try await ZipArchive(Blob(data: zip(files)))
        try await inFolder { folder in
            let file = folder.appending(path: "app.apk.plain")
            let proof = Data("proof".utf8)
            try await archive.rewrite(to: file, proof: proof)
            let plain = try await ZipArchive(FileSource(file))
            #expect(try await plain.isConsistent())
            var held: Set<Data> = []
            for name in plain.entries.keys { held.insert(try await plain.data(name)!) }
            #expect(held == Set(files.map(\.data) + [Data(count: 1 << 17), proof]))
            // Nothing from the app where file types are told apart, and the proof after everything else.
            let data = try Data(contentsOf: file)
            #expect(data.prefix(40_000).dropFirst(31).allSatisfy { $0 == 0 })
            #expect(data.range(of: proof)!.lowerBound > data.range(of: app.data)!.lowerBound)
        }
    }

    @Test func `what’s scanned is what’s installed, however the bundle around it lies`() async throws {
        let inner = try zip([app])
        try await inFolder { folder in
            let bundle = { (data: String) in
                try save(zip([Item(name: "base.apk", data: inner, local: Says(method: 8)), Item(name: "main.1.x.obb", data: Data(data.utf8))]), in: folder)
            }
            let first = try await AppPackage.open(bundle("data"), unpackingInto: folder)
            #expect(try first.files.map { try Data(contentsOf: $0) } == [inner, Data("data".utf8)])
            let mark = try await first.fingerprint()
            first.removeScratch()
            let second = try await AppPackage.open(bundle("other"), unpackingInto: folder)
            #expect(try await second.fingerprint() != mark)
        }
    }

    @Test func `an error isn’t clean, even when ClamAV says OK`() {
        #expect(throws: ScanError.incomplete) {
            try MalwareScanner.verdict(status: 0, output: "LibClamAV Error: index_local_file_headers: Invalid offset\n/a: OK\n", files: ["/a"])
        }
    }

    @Test func `ClamAV has to prove it looked inside`() throws {
        let proof = "/b: Toss.Read.UNOFFICIAL FOUND\n"
        let ask = { (output: String) in try MalwareScanner.verdict(status: 1, output: output, files: ["/a"], copies: ["/b"]) }
        #expect(try ask("/a: OK\n" + proof) == .clean)
        #expect(try ask("/a: OK\n" + proof + "/b: Win.Test-1 FOUND\n") == .infected("Win.Test-1"))
        #expect(throws: ScanError.incomplete) { try ask("/a: OK\n/b: OK\n") }
        for alert in ["Encrypted.Zip", "Limits.Exceeded.MaxScanSize"] {
            #expect(throws: ScanError.incomplete) { try ask("/a: OK\n" + proof + "/b: Heuristics.\(alert) FOUND\n") }
        }
        #expect(throws: ScanError.self) { try ask(proof) }
        #expect(throws: ScanError.self) { try MalwareScanner.verdict(status: 0, output: "/a: OK\n/b: OK\n", files: ["/a"], copies: ["/b"]) }
    }

    @Test func `sees files that ClamAV would leave out`() async throws {
        let huge = Says(packed: 1, size: 2000 << 20)
        let archive = try await ZipArchive(Blob(data: zip([app, Item(name: "a", data: Data([1]), local: huge, index: huge)])))
        #expect(archive.largest == 2000 << 20)
    }

    @Test func `a file that vanished isn’t clean`() throws {
        #expect(try MalwareScanner.verdict(status: 0, output: "/a: OK\n/b: Empty file\n", files: ["/a", "/b"]) == .clean)
        #expect(throws: ScanError.self) { try MalwareScanner.verdict(status: 0, output: "/a: OK\n", files: ["/a", "/b"]) }
    }
}

@Suite struct TVNames {
    private let real = TV(id: "Den", name: "Den", host: "192.0.2.10"), other = TV(id: "Den", name: "Den", host: "192.0.2.66")

    @Test func `another device can’t take over a TV’s name`() {
        let homes = Homes(["Den": "192.0.2.10"])
        #expect(homes.moved(homes.arrange([other]).first) == "192.0.2.66")
        for order in [[real, other], [other, real]] {
            let list = homes.arrange(order)
            #expect(list.map(\.id) == ["Den", "Den (192.0.2.66)"])
            #expect(list[0].host == "192.0.2.10" && homes.moved(list[0]) == nil)
        }
    }

    @Test func `a second TV with the same name keeps its own place`() {
        let homes = Homes(["Den": "192.0.2.10", "Den (192.0.2.66)": "192.0.2.66"])
        #expect(homes.arrange([other]).map(\.id) == ["Den (192.0.2.66)"])
    }

    @Test func `nothing on the network passes for a TV on a cable`() {
        var homes = Homes()
        homes.remember(TV(id: "Den", name: "Den"))
        #expect(homes.moved(TV(id: "Den", name: "Den")) == nil)
        #expect(homes.arrange([other]).map(\.id) == ["Den (192.0.2.66)"])
        #expect(homes.moved(other) != nil)
        #expect(Homes().arrange([other], besides: ["Den"]).map(\.id) == ["Den (192.0.2.66)"])
    }

    @Test func `new TVs aren’t in the way`() {
        #expect(Homes().moved(real) == nil)
        #expect(Homes(["usb": "192.0.2.10"]).moved(TV(id: "usb", name: "usb")) == nil)
    }
}
