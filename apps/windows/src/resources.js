// Readers for Android's binary XML and resource tables. Reads past the end give 0, so bad files can't crash them.
class Bytes {
  constructor(buffer) { this.b = buffer; this.length = buffer.length }
  u8(i) { return this.b[i] ?? 0 }
  u16(i) { return this.u8(i) | this.u8(i + 1) << 8 }
  u32(i) { return (this.u16(i) | this.u16(i + 2) << 16) >>> 0 }
}

class StringPool {
  constructor(bytes, start) {
    this.bytes = bytes
    this.start = start
    this.count = bytes.u32(start + 8)
    this.utf8 = (bytes.u32(start + 16) & 0x100) !== 0
    this.base = start + bytes.u32(start + 20)
    // Files can point at the same long text again and again. Nothing real needs this much.
    this.left = 64 << 20
  }
  get(index) {
    const { bytes } = this
    if (!(index >= 0 && index < this.count)) return undefined
    let p = this.base + bytes.u32(this.start + bytes.u16(this.start + 2) + index * 4)
    if (this.utf8) {
      p += bytes.u8(p) & 0x80 ? 2 : 1
      let length = bytes.u8(p)
      if (length & 0x80) { length = (length & 0x7f) << 8 | bytes.u8(p + 1); p++ }
      return this.take(length) ? bytes.b.toString('utf8', p + 1, p + 1 + length) : undefined
    }
    let length = bytes.u16(p)
    if (length & 0x8000) { length = (length & 0x7fff) << 16 | bytes.u16(p + 2); p += 2 }
    length = Math.min(length * 2, Math.max(0, bytes.length - p - 2))
    return this.take(length) ? bytes.b.toString('utf16le', p + 2, p + 2 + length) : undefined
  }
  take(length) { return (this.left -= length) >= 0 }
}

const value = (type, data, strings) => ({ type, data, string: type === 0x03 ? strings?.get(data) : undefined })

export const reference = v => v && v.type === 0x01 && v.data ? v.data : undefined
export const integer = v => v && (v.type === 0x10 || v.type === 0x11) ? v.data : undefined
export const number = v => {
  if (!v) return undefined
  if (v.type === 0x04) return new Float32Array(new Uint32Array([v.data]).buffer)[0]
  if (v.type === 0x05) return (v.data >> 8) / [1, 128, 32768, 8388608][(v.data >> 4) & 3]
  if (v.type === 0x10 || v.type === 0x11) return v.data | 0
  const parsed = parseFloat(v.string)
  return Number.isFinite(parsed) ? parsed : undefined
}

// Obfuscators can blank attribute names, but not these framework IDs.
const KNOWN = {
  0x01010001: 'label', 0x01010002: 'icon', 0x01010003: 'name', 0x0101020c: 'minSdkVersion',
  0x0101021b: 'versionCode', 0x0101021c: 'versionName', 0x010103f2: 'banner', 0x01010199: 'drawable',
}

export function parseXML(buffer) {
  const bytes = new Bytes(buffer)
  if (bytes.length <= 16) return null
  const root = { name: '', attributes: {}, children: [] }
  const stack = [root]
  let strings, ids = []
  for (let p = Math.max(8, bytes.u16(2)); p + 8 <= bytes.length;) {
    const type = bytes.u16(p), size = bytes.u32(p + 4)
    if (size < 8) break
    if (type === 0x0001 && !strings) strings = new StringPool(bytes, p)
    else if (type === 0x0180) ids = Array.from({ length: Math.max(0, Math.min(size, bytes.length) / 4 - 2) | 0 }, (_, i) => bytes.u32(p + 8 + i * 4))
    else if (type === 0x0102) {
      const body = p + bytes.u16(p + 2), first = body + bytes.u16(body + 8), stride = Math.max(20, bytes.u16(body + 10))
      const attributes = {}
      for (let i = 0; i < bytes.u16(body + 12); i++) {
        const a = first + i * stride
        if (a + 20 > Math.min(bytes.length, p + size)) break
        const index = bytes.u32(a + 4), name = KNOWN[ids[index]] ?? strings?.get(index)
        if (name) attributes[name] = value(bytes.u8(a + 15), bytes.u32(a + 16), strings)
      }
      const node = { name: strings?.get(bytes.u32(body + 4)) ?? '', attributes, children: [] }
      stack.at(-1).children.push(node)
      if (stack.length < 64) stack.push(node)
    } else if (type === 0x0103 && stack.length > 1) stack.pop()
    p += size
  }
  return root.children[0] ?? null
}

export const descendants = node => node.children.flatMap(child => [child, ...descendants(child)])

export class ResourceTable {
  chunks = new Map()
  /** How much looking around one file gets. Real apps need a tiny part of it. */
  steps = 20_000_000

  constructor(buffer) {
    const bytes = this.bytes = new Bytes(buffer)
    for (let p = Math.max(8, bytes.u16(2)); p + 8 <= bytes.length;) {
      const type = bytes.u16(p), size = bytes.u32(p + 4)
      if (size < 8) break
      if (type === 0x0001 && !this.strings) this.strings = new StringPool(bytes, p)
      if (type === 0x0200) {
        const id = bytes.u32(p + 8), end = Math.min(p + size, bytes.length)
        for (let q = p + bytes.u16(p + 2); q + 8 <= end;) {
          const childSize = bytes.u32(q + 4)
          if (childSize < 8) break
          if (bytes.u16(q) === 0x0201) {
            const key = `${id}:${bytes.u8(q + 8)}`
            if (!this.chunks.has(key)) this.chunks.set(key, [])
            this.chunks.get(key).push(q)
          }
          q += childSize
        }
      }
      p += size
    }
  }

  entry(chunk, index) {
    const { bytes } = this
    const flags = bytes.u8(chunk + 9), count = bytes.u32(chunk + 12)
    const table = chunk + bytes.u16(chunk + 2), entries = chunk + bytes.u32(chunk + 16)
    if (flags & 1) {
      this.steps -= Math.min(count, 0xffff)
      for (let i = 0; i < Math.min(count, 0xffff); i++) {
        if (bytes.u16(table + i * 4) === index) return entries + bytes.u16(table + i * 4 + 2) * 4
      }
      return undefined
    }
    if (index >= count) return undefined
    if (flags & 2) {
      const offset = bytes.u16(table + index * 2)
      return offset === 0xffff ? undefined : entries + offset * 4
    }
    const offset = bytes.u32(table + index * 4)
    return offset === 0xffffffff ? undefined : entries + offset
  }

  candidates(id) {
    const { bytes, strings } = this, found = []
    for (const chunk of this.chunks.get(`${id >>> 24}:${id >>> 16 & 0xff}`) ?? []) {
      if (--this.steps < 0) break
      const entry = this.entry(chunk, id & 0xffff)
      if (entry === undefined) continue
      const flags = bytes.u16(entry + 2)
      let v
      if (flags & 8) v = value(flags >> 8, bytes.u32(entry + 4), strings)
      else if (!(flags & 1)) {
        const at = entry + bytes.u16(entry)
        v = value(bytes.u8(at + 3), bytes.u32(at + 4), strings)
      } else continue
      const config = chunk + 20
      const language = bytes.u8(config + 8) ? bytes.b.toString('latin1', config + 8, config + 10) : ''
      found.push({ value: v, density: bytes.u16(config + 14), language })
    }
    return found
  }

  /** Follows references until it reaches plain values. Each one only once, or they could go in circles. */
  resolve(v, seen = new Set()) {
    if (!v) return []
    const id = reference(v)
    if (!id) return [{ value: v, density: 0, language: '' }]
    if (seen.has(id) || seen.size >= 64) return []
    seen.add(id)
    return this.candidates(id).flatMap(c => reference(c.value) ? this.resolve(c.value, seen) : [c])
  }

  string(v) {
    const options = this.resolve(v)
    const best = options.find(o => !o.language) ?? options.find(o => o.language === 'en') ?? options[0]
    return best?.value.string ?? integer(best?.value)?.toString()
  }
}
