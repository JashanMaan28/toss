// Finds TVs by asking the network directly. Replies come back to our own port, so Windows Firewall lets them in
// without a prompt and nothing has to listen on the shared mDNS port.
import dgram from 'node:dgram'
import net from 'node:net'
import os from 'node:os'

const FIRE = '_amzn-wplay._tcp.local', ANDROID = '_androidtvremote2._tcp.local'
const PTR = 12, TXT = 16

export function question(names) {
  const header = Buffer.alloc(12)
  header.writeUInt16BE(names.length, 4)
  return Buffer.concat([header, ...names.map(([labels, type]) => Buffer.concat([
    ...labels.map(label => Buffer.concat([Buffer.from([Buffer.byteLength(label)]), Buffer.from(label)])),
    Buffer.from([0, 0, type, 0x80, 1]),
  ]))])
}

export function parseReply(b) {
  const records = []
  const name = at => {
    const labels = []
    let end
    for (let hops = 0; hops < 64; hops++) {
      const length = b[at]
      if (length === undefined) break
      if ((length & 0xc0) === 0xc0) {
        end ??= at + 2
        at = (length & 0x3f) << 8 | b[at + 1]
      } else if (length === 0) { end ??= at + 1; break }
      else { labels.push(b.toString('utf8', at + 1, at + 1 + length)); at += length + 1 }
    }
    return { labels, end: end ?? b.length }
  }
  if (b.length < 12) return records
  let p = 12
  for (let i = b.readUInt16BE(4); i > 0; i--) p = name(p).end + 4
  for (let i = b.readUInt16BE(6) + b.readUInt16BE(8) + b.readUInt16BE(10); i > 0; i--) {
    const { labels, end } = name(p)
    if (end + 10 > b.length) break
    const type = b.readUInt16BE(end), size = b.readUInt16BE(end + 8), data = end + 10
    const record = { labels, type }
    if (type === PTR) record.target = name(data).labels
    if (type === TXT) {
      record.text = {}
      for (let q = data; q < data + size && q < b.length; q += b[q] + 1) {
        const pair = b.toString('utf8', q + 1, q + 1 + b[q]), split = pair.indexOf('=')
        if (split > 0) record.text[pair.slice(0, split)] = pair.slice(split + 1)
      }
    }
    records.push(record)
    p = data + size
  }
  return records
}

export function isOpen(host, port = 5555, timeout = 1200) {
  return new Promise(resolve => {
    const socket = net.connect({ host, port })
    const done = result => { socket.destroy(); resolve(result) }
    socket.setTimeout(timeout, () => done(false))
    socket.on('connect', () => done(true))
    socket.on('error', () => done(false))
  })
}

export class Discovery {
  found = new Map()
  sockets = []

  constructor(onChange) { this.onChange = onChange }

  get tvs() { return [...this.found.values()].map(({ id, name, host, kind }) => ({ id, name, host, kind })) }

  start() {
    this.search()
    this.timer = setInterval(() => this.search(), 5000)
  }

  stop() {
    clearInterval(this.timer)
    this.sockets.forEach(s => s.close())
    this.sockets = []
  }

  search() {
    this.stopSockets?.()
    const sockets = Object.values(os.networkInterfaces()).flat().filter(a => a.family === 'IPv4' && !a.internal).map(({ address }) => {
      const socket = dgram.createSocket('udp4')
      socket.on('error', () => {})
      socket.on('message', (message, from) => this.receive(socket, message, from.address))
      socket.bind(0, address, () => {
        try { socket.setMulticastInterface(address); socket.setMulticastTTL(4) } catch { return }
        socket.send(question([[FIRE.split('.'), PTR], [ANDROID.split('.'), PTR]]), 5353, '224.0.0.251', () => {})
        socket.send('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: urn:dial-multiscreen-org:service:dial:1\r\n\r\n', 1900, '239.255.255.250', () => {})
      })
      return socket
    })
    const timer = setTimeout(() => this.stopSockets?.(), 4500)
    this.stopSockets = () => {
      clearTimeout(timer)
      this.stopSockets = null
      sockets.forEach(s => { try { s.close() } catch {} })
    }
    const now = Date.now()
    for (const [host, tv] of this.found) if (now - tv.seen > 60_000) { this.found.delete(host); this.onChange() }
  }

  receive(socket, message, host) {
    if (message.toString('latin1', 0, 8).startsWith('HTTP/1.')) return this.receiveDial(message.toString('utf8'), host)
    const records = parseReply(message)
    for (const { type, labels, target } of records) {
      if (type !== PTR || !target?.length) continue
      const service = labels.join('.')
      if (service !== FIRE && service !== ANDROID) continue
      const instance = target.slice(0, -3).join('.')
      const text = records.find(r => r.type === TXT && r.labels.join('.') === target.join('.'))?.text
      if (service === ANDROID) this.add({ id: instance, name: instance, host, kind: 'android' })
      else if (text?.n) this.add({ id: text.n, name: text.n, host, kind: 'fire' })
      else socket.send(question([[target, TXT]]), 5353, '224.0.0.251', () => {})
    }
    for (const { type, labels, text } of records) {
      if (type === TXT && text.n && labels.slice(-3).join('.') === FIRE) this.add({ id: text.n, name: text.n, host, kind: 'fire' })
    }
  }

  /** Fire TVs only answer mDNS sent from its own port, which Windows Firewall would ask about. They answer DIAL too. */
  async receiveDial(message, host) {
    const location = /^location:\s*(\S+)/im.exec(message)?.[1]
    if (!location || this.found.has(host)) return
    try {
      const url = new URL(location)
      if (url.hostname !== host) return
      // Only from the device itself, so nothing can send Toss anywhere else, and only as much as a description needs.
      const response = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'error' }), decoder = new TextDecoder()
      let body = ''
      for await (const chunk of response.body) {
        body += decoder.decode(chunk, { stream: true })
        if (body.length > 1 << 16) return
      }
      const field = tag => new RegExp(`<${tag}>([^<]{1,80})`).exec(body)?.[1]
        .replace(/&(amp|apos|quot|lt|gt);/g, (_, e) => ({ amp: '&', apos: "'", quot: '"', lt: '<', gt: '>' })[e])
      const name = field('friendlyName')
      if (!name || this.found.has(host)) return
      const isFire = /fire ?tv/i.test(name) || /amazon/i.test(body)
      // These answer too, but can't run Android apps.
      if (!isFire && /samsung|\blg\b|roku|vizio|panasonic|sonos|microsoft|sony interactive|google/i.test(field('manufacturer') ?? '') && !await isOpen(host)) return
      if (!this.found.has(host)) this.add({ id: name, name, host, kind: isFire ? 'fire' : 'unknown' })
    } catch {}
  }

  add(tv) {
    const known = this.found.get(tv.host)
    if (!known && this.found.size >= 64) return
    const isNew = !known || known.name !== tv.name || known.kind !== tv.kind
    // Fire TVs can announce both services; the Fire one has the better name.
    if (known?.kind === 'fire' && tv.kind !== 'fire') return void (known.seen = Date.now())
    this.found.set(tv.host, { ...tv, id: tv.id.slice(0, 80), name: tv.name.slice(0, 80), seen: Date.now() })
    if (isNew) this.onChange()
  }
}
