import Foundation

/// A typed value from binary XML or a resource table.
struct ResourceValue {
    let type: Int
    let data: Int
    var string: String?

    var reference: Int? { type == 0x01 && data != 0 ? data : nil }
    var color: Int? { (0x1c...0x1f).contains(type) ? data : nil }
    var int: Int? { type == 0x10 || type == 0x11 ? data : nil }
    var bool: Bool? { type == 0x12 ? data != 0 : nil }
    var number: Double? {
        switch type {
        case 0x04: Double(Float(bitPattern: UInt32(truncatingIfNeeded: data)))
        case 0x05:
            Double(Int32(truncatingIfNeeded: data) >> 8) / [1, 128, 32768, 8_388_608][(data >> 4) & 3]
        case 0x10, 0x11: Double(Int32(truncatingIfNeeded: data))
        default: string.flatMap(Double.init)
        }
    }
}

struct StringPool {
    private let bytes: Bytes
    private let start: Int
    let count: Int
    private let base: Int
    private let isUTF8: Bool
    /// Files can point at the same long text again and again.
    private let budget = Budget(64 << 20)

    init(_ bytes: Bytes, at start: Int) {
        self.bytes = bytes
        self.start = start
        count = bytes.u32(start + 8)
        isUTF8 = bytes.u32(start + 16) & 0x100 != 0
        base = start + bytes.u32(start + 20)
    }

    subscript(index: Int) -> String? {
        guard index >= 0, index < count else { return nil }
        var p = base + bytes.u32(start + bytes.u16(start + 2) + index * 4)
        if isUTF8 {
            p += bytes.u8(p) & 0x80 != 0 ? 2 : 1
            var length = bytes.u8(p)
            if length & 0x80 != 0 { length = (length & 0x7f) << 8 | bytes.u8(p + 1); p += 1 }
            guard budget.take(length) else { return nil }
            return String(decoding: bytes.slice(p + 1, length), as: UTF8.self)
        }
        var length = bytes.u16(p)
        if length & 0x8000 != 0 { length = (length & 0x7fff) << 16 | bytes.u16(p + 2); p += 2 }
        guard length < bytes.count, budget.take(length * 2) else { return nil }
        return String(decoding: (0..<length).map { UInt16(bytes.u16(p + 2 + $0 * 2)) }, as: UTF16.self)
    }
}

final class XMLNode {
    let name: String
    let attributes: [String: ResourceValue]
    fileprivate(set) var children: [XMLNode] = []

    init(name: String, attributes: [String: ResourceValue]) {
        self.name = name
        self.attributes = attributes
    }

    subscript(attribute: String) -> ResourceValue? { attributes[attribute] }

    var descendants: [XMLNode] { children.flatMap { [$0] + $0.descendants } }
}

enum BinaryXML {
    /// Obfuscators can blank attribute names, but not these framework IDs.
    private static let knownAttributes: [Int: String] = [
        0x0101_0001: "label", 0x0101_0002: "icon", 0x0101_0003: "name", 0x0101_020c: "minSdkVersion",
        0x0101_021b: "versionCode", 0x0101_021c: "versionName", 0x0101_03f2: "banner", 0x0101_0199: "drawable",
    ]

    static func parse(_ data: Data) -> XMLNode? {
        let bytes = Bytes(data)
        guard bytes.count > 16 else { return nil }
        var strings: StringPool?
        var ids: [Int] = []
        let root = XMLNode(name: "", attributes: [:])
        var stack = [root]
        var p = max(8, bytes.u16(2))

        while p + 8 <= bytes.count {
            let type = bytes.u16(p), size = bytes.u32(p + 4)
            guard size >= 8 else { break }
            switch type {
            case 0x0001 where strings == nil:
                strings = StringPool(bytes, at: p)
            case 0x0180:
                ids = (0..<min(size, bytes.count) / 4).dropFirst(2).map { bytes.u32(p + $0 * 4) }
            case 0x0102:
                let body = p + bytes.u16(p + 2)
                let first = body + bytes.u16(body + 8)
                let stride = max(20, bytes.u16(body + 10))
                var attributes: [String: ResourceValue] = [:]
                for i in 0..<bytes.u16(body + 12) {
                    let a = first + i * stride
                    guard a + 20 <= min(bytes.count, p + size) else { break }
                    let nameIndex = bytes.u32(a + 4)
                    let known = nameIndex < ids.count ? knownAttributes[ids[nameIndex]] : nil
                    guard let name = known ?? strings?[nameIndex] else { continue }
                    let valueType = bytes.u8(a + 15), value = bytes.u32(a + 16)
                    attributes[name] = ResourceValue(
                        type: valueType, data: value, string: valueType == 0x03 ? strings?[value] : nil)
                }
                let node = XMLNode(name: strings?[bytes.u32(body + 4)] ?? "", attributes: attributes)
                stack.last?.children.append(node)
                if stack.count < 64 { stack.append(node) }
            case 0x0103 where stack.count > 1:
                stack.removeLast()
            default: break
            }
            p += size
        }
        return root.children.first
    }
}

struct ResourceTable {
    struct Candidate {
        let value: ResourceValue
        let density: Int
        let language: String
    }

    private struct TypeKey: Hashable { let package: Int, type: Int }

    private let bytes: Bytes
    private var strings: StringPool?
    private var chunks: [TypeKey: [Int]] = [:]
    private let budget = Budget(20_000_000)

    init(_ data: Data) {
        bytes = Bytes(data)
        var p = max(8, bytes.u16(2))
        while p + 8 <= bytes.count {
            let type = bytes.u16(p), size = bytes.u32(p + 4)
            guard size >= 8 else { break }
            if type == 0x0001, strings == nil { strings = StringPool(bytes, at: p) }
            if type == 0x0200 {
                let package = bytes.u32(p + 8), end = min(p + size, bytes.count)
                var q = p + bytes.u16(p + 2)
                while q + 8 <= end {
                    let childSize = bytes.u32(q + 4)
                    guard childSize >= 8 else { break }
                    if bytes.u16(q) == 0x0201 {
                        chunks[TypeKey(package: package, type: bytes.u8(q + 8)), default: []].append(q)
                    }
                    q += childSize
                }
            }
            p += size
        }
    }

    func candidates(_ id: Int) -> [Candidate] {
        let index = id & 0xffff
        return (chunks[TypeKey(package: id >> 24 & 0xff, type: id >> 16 & 0xff)] ?? []).compactMap { chunk in
            guard budget.take(), let entry = entryOffset(chunk, index) else { return nil }
            let flags = bytes.u16(entry + 2)
            let value: ResourceValue
            if flags & 0x8 != 0 {
                value = make(type: flags >> 8, data: bytes.u32(entry + 4))
            } else if flags & 0x1 == 0 {
                let v = entry + bytes.u16(entry)
                value = make(type: bytes.u8(v + 3), data: bytes.u32(v + 4))
            } else {
                return nil
            }
            let config = chunk + 20
            return Candidate(
                value: value, density: bytes.u16(config + 14),
                language: bytes.u8(config + 8) == 0 ? "" : String(decoding: bytes.slice(config + 8, 2), as: UTF8.self))
        }
    }

    private func make(type: Int, data: Int) -> ResourceValue {
        ResourceValue(type: type, data: data, string: type == 0x03 ? strings?[data] : nil)
    }

    private func entryOffset(_ chunk: Int, _ index: Int) -> Int? {
        let flags = bytes.u8(chunk + 9), count = bytes.u32(chunk + 12)
        let table = chunk + bytes.u16(chunk + 2), entries = chunk + bytes.u32(chunk + 16)
        if flags & 0x1 != 0 {
            guard budget.take(min(count, 0xffff)) else { return nil }
            for i in 0..<min(count, 0xffff) where bytes.u16(table + i * 4) == index {
                return entries + bytes.u16(table + i * 4 + 2) * 4
            }
            return nil
        }
        guard index < count else { return nil }
        if flags & 0x2 != 0 {
            let offset = bytes.u16(table + index * 2)
            return offset == 0xffff ? nil : entries + offset * 4
        }
        let offset = bytes.u32(table + index * 4)
        return offset == 0xffff_ffff ? nil : entries + offset
    }

    /// Follows references until it reaches plain values. Each one only once, or they could go in circles.
    func resolve(_ value: ResourceValue?) -> [Candidate] {
        var seen: Set<Int> = []
        return resolve(value, &seen)
    }

    private func resolve(_ value: ResourceValue?, _ seen: inout Set<Int>) -> [Candidate] {
        guard let value else { return [] }
        guard let id = value.reference else { return [Candidate(value: value, density: 0, language: "")] }
        guard seen.count < 64, seen.insert(id).inserted else { return [] }
        var found: [Candidate] = []
        for candidate in candidates(id) {
            if candidate.value.reference == nil { found.append(candidate) } else { found += resolve(candidate.value, &seen) }
        }
        return found
    }

    func string(_ value: ResourceValue?) -> String? {
        let options = resolve(value)
        let best = options.first { $0.language == "" } ?? options.first { $0.language == "en" } ?? options.first
        return best?.value.string ?? best?.value.int.map(String.init)
    }
}
