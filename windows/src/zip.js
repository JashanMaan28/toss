import fs from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createInflateRaw, inflateRawSync } from 'node:zlib'

export class FileSource {
  static async open(file) {
    const source = new FileSource()
    source.file = file
    source.handle = await fs.open(file, 'r')
    source.size = (await source.handle.stat()).size
    return source
  }
  async read(offset, count) {
    if (offset < 0 || count < 0 || offset + count > this.size) throw new Error('DAMAGED')
    const buffer = Buffer.alloc(count)
    let filled = 0
    while (filled < count) {
      const { bytesRead } = await this.handle.read(buffer, filled, count - filled, offset + filled)
      if (!bytesRead) throw new Error('DAMAGED')
      filled += bytesRead
    }
    return buffer
  }
  close() { return this.handle.close().catch(() => {}) }
}

class SliceSource {
  constructor(base, offset, size) { this.base = base; this.offset = offset; this.size = size }
  async read(offset, count) {
    if (offset < 0 || count < 0 || offset + count > this.size) throw new Error('DAMAGED')
    return this.base.read(this.offset + offset, count)
  }
  close() {}
}

/** Reads ZIP entries from anything with `size` and `read(offset, count)`: a file, a file in a file, or a file on the TV. */
export class ZipArchive {
  static async open(source) {
    const tailSize = Math.min(source.size, 65557)
    const tail = await source.read(source.size - tailSize, tailSize)
    let end = tailSize - 22
    while (end >= 0 && tail.readUInt32LE(end) !== 0x06054b50) end--
    if (end < 0) throw new Error('DAMAGED')
    const comment = tail.readUInt16LE(end + 20)
    const length = tail.readUInt32LE(end + 12), start = tail.readUInt32LE(end + 16)
    if (length > 64 << 20) throw new Error('DAMAGED')
    const directory = await source.read(start, length)
    const archive = new ZipArchive()
    archive.source = source
    archive.entries = new Map()
    let p = 0, count = 0
    while (p + 46 <= length && directory.readUInt32LE(p) === 0x02014b50) {
      count++
      const nameLength = directory.readUInt16LE(p + 28)
      const name = directory.toString('utf8', p + 46, p + 46 + nameLength)
      archive.entries.set(name, {
        name, method: directory.readUInt16LE(p + 10), flags: directory.readUInt16LE(p + 8), packed: directory.readUInt32LE(p + 20),
        size: directory.readUInt32LE(p + 24), header: directory.readUInt32LE(p + 42),
        get stored() { return this.method !== 8 },
      })
      p += 46 + nameLength + directory.readUInt16LE(p + 30) + directory.readUInt16LE(p + 32)
    }
    // Nothing repeated, and nothing before, between or after the index and the end of the file.
    const at = source.size - tailSize + end
    archive.isTidy = p === length && start + length === at && at + 22 + comment === source.size && archive.entries.size === count
    return archive
  }

  /**
   * A ZIP describes every file twice: in the index, and right before its data. Android goes by the index and a malware
   * scanner may go by the other, so when they disagree they can be looking at different things.
   */
  async isConsistent() {
    if (!this.isTidy) return false
    const strange = 0x2041 // Encrypted, strongly encrypted, or with parts of the header hidden.
    let window = Buffer.alloc(0), from = 0
    for (const entry of [...this.entries.values()].sort((a, b) => a.header - b.header)) {
      if (entry.header + 30 > this.source.size) return false
      if (entry.header < from || entry.header + 30 > from + window.length) {
        from = entry.header
        window = await this.source.read(from, Math.min(1 << 16, this.source.size - from))
      }
      const h = window.subarray(entry.header - from), flags = h.readUInt16LE(6), packed = h.readUInt32LE(18), size = h.readUInt32LE(22)
      if (h.readUInt32LE(0) !== 0x04034b50 || h.readUInt16LE(8) !== entry.method || ![0, 8].includes(entry.method)) return false
      if ((flags | entry.flags) & strange || (entry.method === 0 && entry.packed !== entry.size)) return false
      // Sizes may also come after the data. Then they're left at zero here.
      const isLater = flags & 8 && !packed && !size
      if (!isLater && (packed !== entry.packed || size !== entry.size)) return false
    }
    return true
  }

  async dataOffset(entry) {
    const header = await this.source.read(entry.header, 30)
    return entry.header + 30 + header.readUInt16LE(26) + header.readUInt16LE(28)
  }

  async data(name, limit = 128 << 20) {
    const entry = this.entries.get(name)
    if (!entry) return null
    if (entry.size > limit || entry.packed > limit) throw new Error('DAMAGED')
    const raw = await this.source.read(await this.dataOffset(entry), entry.stored ? entry.size : entry.packed)
    return entry.stored ? raw : inflateRawSync(raw, { maxOutputLength: Math.max(1, entry.size) })
  }

  async *raw(entry) {
    const offset = await this.dataOffset(entry)
    for (let p = 0; p < entry.packed; p += 1 << 20) yield await this.source.read(offset + p, Math.min(1 << 20, entry.packed - p))
  }

  async extract(entry, file, signal) {
    const steps = [Readable.from(this.raw(entry))]
    if (!entry.stored) steps.push(createInflateRaw())
    // A few bytes can unpack to any amount, so stop at what the index promised.
    let left = entry.size
    steps.push(async function* (chunks) {
      for await (const chunk of chunks) {
        if ((left -= chunk.length) < 0) throw new Error('DAMAGED')
        yield chunk
      }
      if (left) throw new Error('DAMAGED')
    })
    await pipeline(...steps, createWriteStream(file), { signal })
  }

  /** Random access to an entry: in place when stored, otherwise unpacked into `folder`. `asFile` always unpacks. */
  async nested(entry, folder, { asFile = false, signal } = {}) {
    if (entry.stored && !asFile) return new SliceSource(this.source, await this.dataOffset(entry), entry.size)
    await fs.mkdir(folder, { recursive: true })
    const file = path.join(folder, randomUUID())
    await this.extract(entry, file, signal)
    return FileSource.open(file)
  }
}
