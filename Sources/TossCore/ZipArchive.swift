import Compression
import Foundation

public enum ZipError: Error { case damaged, tooLarge }

public struct ZipArchive: Sendable {
    public struct Entry: Sendable {
        public let name: String
        let method: Int
        let flags: Int
        let packedSize: Int
        public let size: Int
        let headerOffset: Int
        var isStored: Bool { method != 8 }
    }

    let source: any ByteSource
    public let entries: [String: Entry]
    /// Nothing repeated, and nothing before, between or after the index and the end of the file.
    private let isTidy: Bool

    public init(_ source: any ByteSource) async throws {
        self.source = source
        let tailSize = min(source.size, 65_557)
        let tail = Bytes(try await source.read(source.size - tailSize, tailSize))
        guard tailSize >= 22,
              let end = stride(from: tailSize - 22, through: 0, by: -1).first(where: { tail.u32($0) == 0x0605_4b50 })
        else { throw ZipError.damaged }

        let length = tail.u32(end + 12), start = tail.u32(end + 16)
        guard length < 64 << 20 else { throw ZipError.tooLarge }
        let directory = Bytes(try await source.read(start, length))

        var found: [String: Entry] = [:]
        var p = 0, count = 0
        while p + 46 <= directory.count, directory.u32(p) == 0x0201_4b50 {
            count += 1
            let nameLength = directory.u16(p + 28)
            let name = String(decoding: directory.slice(p + 46, nameLength), as: UTF8.self)
            found[name] = Entry(
                name: name, method: directory.u16(p + 10), flags: directory.u16(p + 8), packedSize: directory.u32(p + 20),
                size: directory.u32(p + 24), headerOffset: directory.u32(p + 42))
            p += 46 + nameLength + directory.u16(p + 30) + directory.u16(p + 32)
        }
        entries = found
        let at = source.size - tailSize + end
        isTidy = p == length && start + length == at && at + 22 + tail.u16(end + 20) == source.size && found.count == count
    }

    /// A ZIP describes every file twice: in the index, and right before its data. Android goes by the index and a malware
    /// scanner may go by the other, so when they disagree they can be looking at different things.
    func isConsistent() async throws -> Bool {
        guard isTidy else { return false }
        let strange = 0x2041 // Encrypted, strongly encrypted, or with parts of the header hidden.
        var window = Bytes(Data()), from = 0
        for entry in entries.values.sorted(by: { $0.headerOffset < $1.headerOffset }) {
            try Task.checkCancellation()
            guard entry.headerOffset + 30 <= source.size else { return false }
            if entry.headerOffset < from || entry.headerOffset + 30 > from + window.count {
                from = entry.headerOffset
                window = Bytes(try await source.read(from, min(1 << 16, source.size - from)))
            }
            let h = entry.headerOffset - from, flags = window.u16(h + 6), packed = window.u32(h + 18), size = window.u32(h + 22)
            guard window.u32(h) == 0x0403_4b50, window.u16(h + 8) == entry.method, entry.method == 0 || entry.method == 8,
                  (flags | entry.flags) & strange == 0, entry.method == 8 || entry.packedSize == entry.size else { return false }
            // Sizes may also come after the data. Then they're left at zero here.
            let isLater = flags & 8 != 0 && packed == 0 && size == 0
            guard isLater || (packed == entry.packedSize && size == entry.size) else { return false }
        }
        return true
    }

    private func dataOffset(_ entry: Entry) async throws -> Int {
        let header = Bytes(try await source.read(entry.headerOffset, 30))
        return entry.headerOffset + 30 + header.u16(26) + header.u16(28)
    }

    public func data(_ name: String, limit: Int = 64 << 20) async throws -> Data? {
        guard let entry = entries[name] else { return nil }
        guard entry.size <= limit, entry.packedSize <= limit else { throw ZipError.tooLarge }
        let offset = try await dataOffset(entry)
        if entry.isStored { return try await source.read(offset, entry.size) }
        guard entry.size > 0 else { return Data() }
        guard entry.packedSize > 0 else { throw ZipError.damaged }

        let packed = try await source.read(offset, entry.packedSize)
        var output = Data(count: entry.size)
        let written = output.withUnsafeMutableBytes { out in
            packed.withUnsafeBytes { input in
                compression_decode_buffer(
                    out.bindMemory(to: UInt8.self).baseAddress!, entry.size,
                    input.bindMemory(to: UInt8.self).baseAddress!, entry.packedSize, nil, COMPRESSION_ZLIB)
            }
        }
        guard written == entry.size else { throw ZipError.damaged }
        return output
    }

    /// Random access to an entry: a view into the archive when stored, otherwise unpacked into `folder`. `asFile` always unpacks.
    func open(_ entry: Entry, unpackingInto folder: URL, asFile: Bool = false) async throws -> any ByteSource {
        let offset = try await dataOffset(entry)
        if entry.isStored, !asFile { return SliceSource(base: source, offset: offset, size: entry.size) }

        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appending(path: UUID().uuidString)
        FileManager.default.createFile(atPath: url.path, contents: nil)
        let handle = try FileHandle(forWritingTo: url)
        defer { try? handle.close() }
        // A few bytes can unpack to any amount, so stop at what the index promised.
        var written = 0
        let write = { (data: Data) in
            written += data.count
            guard written <= entry.size else { throw ZipError.damaged }
            try handle.write(contentsOf: data)
        }
        let filter = entry.isStored ? nil : try OutputFilter(.decompress, using: .zlib) { if let data = $0 { try write(data) } }
        let packedSize = entry.isStored ? entry.size : entry.packedSize
        var position = 0
        while position < packedSize {
            try Task.checkCancellation()
            let chunk = try await source.read(offset + position, min(1 << 20, packedSize - position))
            if let filter { try filter.write(chunk) } else { try write(chunk) }
            position += chunk.count
        }
        try filter?.finalize()
        guard written == entry.size else { throw ZipError.damaged }
        return try FileSource(url)
    }
}
