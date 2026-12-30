import Compression
import Foundation

public enum ZipError: Error { case damaged, tooLarge }

public struct ZipArchive: Sendable {
    public struct Entry: Sendable {
        public let name: String
        let method: Int
        let packedSize: Int
        public let size: Int
        let headerOffset: Int
        var isStored: Bool { method != 8 }
    }

    let source: any ByteSource
    public let entries: [String: Entry]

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
        var p = 0
        while p + 46 <= directory.count, directory.u32(p) == 0x0201_4b50 {
            let nameLength = directory.u16(p + 28)
            let name = String(decoding: directory.slice(p + 46, nameLength), as: UTF8.self)
            found[name] = Entry(
                name: name, method: directory.u16(p + 10), packedSize: directory.u32(p + 20),
                size: directory.u32(p + 24), headerOffset: directory.u32(p + 42))
            p += 46 + nameLength + directory.u16(p + 30) + directory.u16(p + 32)
        }
        entries = found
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

    /// Random access to an entry: a view into the archive when stored, otherwise unpacked into `folder`.
    func open(_ entry: Entry, unpackingInto folder: URL) async throws -> any ByteSource {
        let offset = try await dataOffset(entry)
        if entry.isStored { return SliceSource(base: source, offset: offset, size: entry.size) }

        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appending(path: UUID().uuidString)
        FileManager.default.createFile(atPath: url.path, contents: nil)
        let handle = try FileHandle(forWritingTo: url)
        let filter = try OutputFilter(.decompress, using: .zlib) { if let data = $0 { try handle.write(contentsOf: data) } }
        var position = 0
        while position < entry.packedSize {
            try Task.checkCancellation()
            let count = min(1 << 20, entry.packedSize - position)
            try filter.write(try await source.read(offset + position, count))
            position += count
        }
        try filter.finalize()
        try handle.close()
        return try FileSource(url)
    }
}
