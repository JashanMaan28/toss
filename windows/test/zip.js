import { crc32, deflateRawSync } from 'node:zlib'

/** `local` and `index` replace what a well-made ZIP would say in either place. */
export function zip(files) {
  const parts = [], index = []
  let at = 0
  for (const { name, data, method = 0, local = {}, index: listed = {} } of files) {
    const raw = method === 8 ? deflateRawSync(data) : data
    const header = (signature, size, says) => {
      const { method: m, flags, packed, size: whole } = { method, flags: 0, packed: raw.length, size: data.length, ...says }
      const h = Buffer.alloc(size), shift = size === 46 ? 2 : 0
      h.writeUInt32LE(signature, 0); h.writeUInt16LE(20, 4 + shift); h.writeUInt16LE(flags, 6 + shift); h.writeUInt16LE(m, 8 + shift)
      h.writeUInt16LE(0x21, 12 + shift); h.writeUInt32LE(crc32(data), 14 + shift); h.writeUInt32LE(packed, 18 + shift); h.writeUInt32LE(whole, 22 + shift)
      h.writeUInt16LE(Buffer.byteLength(name), 26 + shift)
      return h
    }
    const inIndex = header(0x02014b50, 46, listed)
    inIndex.writeUInt32LE(listed.at ?? at, 42)
    index.push(inIndex, Buffer.from(name))
    parts.push(header(0x04034b50, 30, local), Buffer.from(name), raw)
    at += 30 + Buffer.byteLength(name) + raw.length
  }
  const list = Buffer.concat(index), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(list.length, 12); end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, list, end])
}
