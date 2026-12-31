import Foundation

/// Random-access bytes. Lets one ZIP/APK reader work on local files, files nested in bundles, and files on the TV.
public protocol ByteSource: Sendable {
    var size: Int { get }
    func read(_ offset: Int, _ count: Int) async throws -> Data
}

public final class FileSource: ByteSource {
    public let url: URL
    public let size: Int
    private let descriptor: Int32

    public init(_ url: URL) throws {
        self.url = url
        descriptor = open(url.path, O_RDONLY)
        guard descriptor >= 0 else { throw CocoaError(.fileReadNoSuchFile) }
        size = Int(lseek(descriptor, 0, SEEK_END))
    }

    deinit { close(descriptor) }

    public func read(_ offset: Int, _ count: Int) async throws -> Data {
        guard offset >= 0, count >= 0, offset + count <= size else { throw ZipError.damaged }
        var data = Data(count: count)
        var filled = 0
        while filled < count {
            let got = data.withUnsafeMutableBytes {
                pread(descriptor, $0.baseAddress! + filled, count - filled, off_t(offset + filled))
            }
            guard got > 0 else { throw ZipError.damaged }
            filled += got
        }
        return data
    }
}

public struct SliceSource: ByteSource {
    let base: any ByteSource
    let offset: Int
    public let size: Int

    public func read(_ offset: Int, _ count: Int) async throws -> Data {
        guard offset >= 0, count >= 0, offset + count <= size else { throw ZipError.damaged }
        return try await base.read(self.offset + offset, count)
    }
}

/// Limits how much work one file can ask for. A few bytes can describe any amount, and real apps need very little.
final class Budget {
    private var left: Int
    init(_ amount: Int) { left = amount }
    func take(_ amount: Int = 1) -> Bool {
        guard amount >= 0, left >= amount else { left = 0; return false }
        left -= amount
        return true
    }
}

/// Little-endian reads that return 0 past the end, so malformed files can't crash the parser.
struct Bytes {
    let raw: [UInt8]
    init(_ data: Data) { raw = [UInt8](data) }
    var count: Int { raw.count }

    func u8(_ i: Int) -> Int { i >= 0 && i < raw.count ? Int(raw[i]) : 0 }
    func u16(_ i: Int) -> Int { u8(i) | u8(i + 1) << 8 }
    func u32(_ i: Int) -> Int { u16(i) | u16(i + 2) << 16 }
    func slice(_ start: Int, _ length: Int) -> ArraySlice<UInt8> {
        guard start >= 0, length > 0, start < raw.count else { return [] }
        return raw[start..<min(raw.count, start + length)]
    }
}
