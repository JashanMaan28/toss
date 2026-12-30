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
    const length = tail.readUInt32LE(end + 12), start = tail.readUInt32LE(end + 16)
    if (length > 64 << 20) throw new Error('DAMAGED')
    const directory = await source.read(start, length)
    const archive = new ZipArchive()
    archive.source = source
    archive.entries = new Map()
    for (let p = 0; p + 46 <= length && directory.readUInt32LE(p) === 0x02014b50;) {
      const nameLength = directory.readUInt16LE(p + 28)
      const name = directory.toString('utf8', p + 46, p + 46 + nameLength)
      archive.entries.set(name, {
        name, stored: directory.readUInt16LE(p + 10) !== 8, packed: directory.readUInt32LE(p + 20),
        size: directory.readUInt32LE(p + 24), header: directory.readUInt32LE(p + 42),
      })
      p += 46 + nameLength + directory.readUInt16LE(p + 30) + directory.readUInt16LE(p + 32)
    }
    return archive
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
    await pipeline(...steps, createWriteStream(file), { signal })
  }

  /** Random access to an entry: in place when stored, otherwise unpacked into `folder`. */
  async nested(entry, folder) {
    if (entry.stored) return new SliceSource(this.source, await this.dataOffset(entry), entry.size)
    await fs.mkdir(folder, { recursive: true })
    const file = path.join(folder, randomUUID())
    await this.extract(entry, file)
    return FileSource.open(file)
  }
}
