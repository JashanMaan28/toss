// A small ADB client that talks straight to the TV over Wi-Fi, so nothing else has to be installed.
import crypto from 'node:crypto'
import net from 'node:net'

const CNXN = 0x4e584e43, AUTH = 0x48545541, OPEN = 0x4e45504f, OKAY = 0x59414b4f, CLSE = 0x45534c43, WRTE = 0x45545257, STLS = 0x534c5453
const VERSION = 0x01000001, MAX_DATA = 1024 * 1024
const SHA1_PREFIX = Buffer.from('3021300906052b0e03021a05000414', 'hex')

export class AdbError extends Error {
  constructor(code) { super(code); this.code = code }
}

export function newKey() {
  return crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicExponent: 65537 }).privateKey.export({ type: 'pkcs8', format: 'pem' })
}

/** Android's own public key layout: word count, -1/n mod 2^32, modulus, R^2 mod n, exponent. */
export function publicKey(pem, name) {
  const n = BigInt('0x' + Buffer.from(crypto.createPublicKey(pem).export({ format: 'jwk' }).n, 'base64url').toString('hex'))
  const word = 1n << 32n
  let inverse = 1n
  for (let i = 0; i < 5; i++) inverse = (inverse * (2n - (n % word) * inverse)) % word
  const little = value => Buffer.from(value.toString(16).padStart(512, '0'), 'hex').reverse()
  const out = Buffer.alloc(524)
  out.writeUInt32LE(64, 0)
  out.writeUInt32LE(Number((word - ((inverse % word) + word) % word) % word), 4)
  little(n).copy(out, 8)
  little((1n << 4096n) % n).copy(out, 264)
  out.writeUInt32LE(65537, 520)
  return Buffer.concat([Buffer.from(`${out.toString('base64')} ${name}`), Buffer.from([0])])
}

export function sign(pem, token) {
  return crypto.privateEncrypt({ key: pem, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.concat([SHA1_PREFIX, token]))
}

/** Longest answer to a command. Anything longer isn't a TV. */
const LONGEST = 8 << 20

class Stream {
  constructor(connection, id, signal) {
    this.connection = connection
    this.signal = signal
    this.id = id
    this.remote = 0
    this.chunks = []
    this.room = LONGEST
    this.closed = false
    this.waiters = new Set()
    this.ready = false
  }

  wake() { for (const waiter of [...this.waiters]) waiter() }

  /** `timeout` is for silence, `limit` for the whole wait. */
  async until(done, timeout, limit = Infinity) {
    const { connection } = this, end = Date.now() + limit
    while (!done()) {
      if (connection.error) throw connection.error
      if (this.signal?.aborted) throw new AdbError('ABORTED')
      await new Promise((resolve, reject) => {
        const finish = error => {
          clearTimeout(timer)
          this.waiters.delete(finish)
          this.signal?.removeEventListener('abort', finish)
          error instanceof Error ? reject(error) : resolve()
        }
        const timer = setTimeout(() => finish(new AdbError('TIMEOUT')), Math.min(timeout, Math.max(0, end - Date.now())))
        this.waiters.add(finish)
        this.signal?.addEventListener('abort', finish)
      })
    }
  }

  /** Resolves once the TV has taken the data. False if it closed the stream instead. */
  async write(data, timeout) {
    await this.until(() => this.ready || this.closed, timeout)
    if (this.closed) return false
    this.ready = false
    await this.connection.send(WRTE, this.id, this.remote, data)
    return true
  }

  async readAll(timeout) {
    await this.until(() => this.closed, timeout, Math.max(timeout, 120_000))
    return Buffer.concat(this.chunks)
  }

  close() {
    if (!this.closed && this.remote && !this.connection.error) this.connection.send(CLSE, this.id, this.remote).catch(() => {})
    this.closed = true
    this.connection.streams.delete(this.id)
    this.wake()
  }
}

export class AdbConnection {
  streams = new Map()
  nextID = 1
  pending = Buffer.alloc(0)
  parts = []
  partsSize = 0
  error = null
  onClose = () => {}

  /** `onApproval` runs if the TV has to ask its owner first. Connecting then waits for the answer. */
  static connect({ host, port = 5555, key, name = 'toss', timeout = 5000, onApproval = () => {}, signal }) {
    return new Promise((resolve, reject) => {
      const connection = new AdbConnection()
      const socket = net.connect({ host, port })
      connection.socket = socket
      socket.setNoDelay(true)
      socket.setKeepAlive(true, 10_000)
      let timer = setTimeout(() => connection.fail(new AdbError('UNREACHABLE')), timeout)
      const settle = action => { clearTimeout(timer); signal?.removeEventListener('abort', abort); action() }
      const abort = () => connection.fail(new AdbError('ABORTED'))
      signal?.addEventListener('abort', abort)
      let signed = false, asked = false

      connection.onHandshake = (command, arg0, arg1, data) => {
        if (command === STLS) return connection.fail(new AdbError('NEEDS_PAIRING'))
        if (command === AUTH && arg0 === 1) {
          if (!signed) {
            signed = true
            connection.send(AUTH, 2, 0, sign(key, data))
          } else {
            if (!asked) {
              asked = true
              clearTimeout(timer)
              timer = setTimeout(() => connection.fail(new AdbError('NOT_APPROVED')), 120_000)
              onApproval()
            }
            connection.send(AUTH, 3, 0, publicKey(key, name))
          }
        }
        if (command === CNXN) {
          connection.maxData = Math.min(arg1, MAX_DATA)
          connection.onHandshake = null
          settle(() => resolve(connection))
        }
      }
      connection.onFail = error => settle(() => reject(error))
      socket.on('connect', () => connection.send(CNXN, VERSION, MAX_DATA, Buffer.from('host::features=cmd,shell_v2\0')))
      socket.on('data', chunk => connection.receive(chunk))
      socket.on('error', () => connection.fail(new AdbError('UNREACHABLE')))
      socket.on('close', () => connection.fail(new AdbError('DISCONNECTED')))
    })
  }

  fail(error) {
    if (this.error) return
    this.error = error
    this.socket.destroy()
    for (const stream of this.streams.values()) stream.wake()
    if (this.onHandshake) this.onFail(error)
    else this.onClose(error)
  }

  close() { this.fail(new AdbError('DISCONNECTED')) }

  send(command, arg0, arg1, data = Buffer.alloc(0)) {
    const header = Buffer.alloc(24)
    header.writeUInt32LE(command, 0)
    header.writeUInt32LE(arg0, 4)
    header.writeUInt32LE(arg1, 8)
    header.writeUInt32LE(data.length, 12)
    let sum = 0
    for (let i = 0; i < data.length; i++) sum += data[i]
    header.writeUInt32LE(sum >>> 0, 16)
    header.writeUInt32LE((command ^ 0xffffffff) >>> 0, 20)
    return new Promise((resolve, reject) => {
      if (this.error) return reject(this.error)
      this.socket.write(header)
      this.socket.write(data, error => error ? reject(new AdbError('DISCONNECTED')) : resolve())
    })
  }

  receive(chunk) {
    this.parts.push(chunk)
    this.partsSize += chunk.length
    for (;;) {
      const have = this.pending.length + this.partsSize
      const need = this.pending.length >= 24 ? 24 + this.pending.readUInt32LE(12) : 24
      if (have < need) return
      if (this.parts.length) {
        this.pending = Buffer.concat([this.pending, ...this.parts])
        this.parts = []
        this.partsSize = 0
      }
      const size = this.pending.readUInt32LE(12)
      if (size > MAX_DATA || (this.pending.readUInt32LE(0) ^ 0xffffffff) >>> 0 !== this.pending.readUInt32LE(20)) {
        return this.fail(new AdbError('DISCONNECTED'))
      }
      if (this.pending.length < 24 + size) continue
      const message = this.pending.subarray(0, 24 + size)
      this.pending = this.pending.subarray(24 + size)
      this.handle(message.readUInt32LE(0), message.readUInt32LE(4), message.readUInt32LE(8), message.subarray(24))
      if (this.error) return
    }
  }

  handle(command, arg0, arg1, data) {
    if (this.onHandshake) return this.onHandshake(command, arg0, arg1, data)
    const stream = this.streams.get(arg1)
    if (!stream) {
      if (command === WRTE) this.send(CLSE, arg1, arg0).catch(() => {})
      return
    }
    if (command === OKAY) {
      stream.remote = arg0
      stream.ready = true
    } else if (command === WRTE) {
      if ((stream.room -= data.length + 64) < 0) return this.fail(new AdbError('DISCONNECTED'))
      stream.chunks.push(Buffer.from(data))
      this.send(OKAY, stream.id, arg0).catch(() => {})
    } else if (command === CLSE) {
      stream.closed = true
      this.streams.delete(stream.id)
      this.send(CLSE, stream.id, arg0).catch(() => {})
    }
    stream.wake()
  }

  async open(service, timeout = 20_000, signal) {
    if (this.error) throw this.error
    const stream = new Stream(this, this.nextID++, signal)
    this.streams.set(stream.id, stream)
    await this.send(OPEN, stream.id, 0, Buffer.from(service + '\0'))
    await stream.until(() => stream.ready || stream.closed, timeout)
    if (!stream.remote) throw new AdbError('REFUSED')
    return stream
  }

  async output(command, timeout = 20_000, signal, longest = LONGEST) {
    const stream = await this.open(`exec:${command}`, timeout, signal)
    stream.room = Math.max(stream.room, longest)
    try { return await stream.readAll(timeout) } finally { stream.close() }
  }

  async run(command, timeout, signal) { return (await this.output(`${command} 2>&1`, timeout, signal)).toString('utf8').trim() }

  /** Streams a source into a command's input and returns what the command printed. */
  async feed(source, command, { progress = () => {}, signal } = {}) {
    const stream = await this.open(`exec:${command}`, 20_000, signal)
    try {
      const size = Math.min(this.maxData, 256 * 1024)
      for (let position = 0; position < source.size;) {
        if (signal?.aborted) throw new AdbError('ABORTED')
        const chunk = await source.read(position, Math.min(size, source.size - position))
        if (!await stream.write(chunk, 120_000)) break
        position += chunk.length
        progress(chunk.length)
      }
      return (await stream.readAll(120_000)).toString('utf8').trim()
    } finally { stream.close() }
  }
}
