import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import { ScanError, hash } from './scanner.js'
import { ZipArchive } from './zip.js'

const DAY = 86_400_000
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Everything that would go to the TV, in one short text. It changes if anything in there does. */
export async function fingerprint({ parts, dataFiles }) {
  const lines = []
  for (const { source } of parts) lines.push(await hash(source.file))
  for (const { name, source } of dataFiles) lines.push(`${await hash(source.file)} ${name}`)
  return createHash('sha256').update(lines.join('\n')).digest('hex')
}

/** The malware scanner's switch, setup and results. Nothing is downloaded until it's turned on. */
export class Protection {
  state = 'off'
  progress = 0
  cleared = new Set()

  constructor(scanner, onChange) { this.scanner = scanner; this.onChange = onChange }

  get isOn() { return this.state !== 'off' }
  get view() { return { state: this.state, progress: this.progress, updatedAt: this.scanner.updatedAt } }

  set(state, progress = 0) { this.state = state; this.progress = progress; this.onChange() }

  start() {
    if (!this.scanner.isInstalled) return this.setUp()
    this.set('ready')
    this.refresh()
  }

  stop() {
    this.controller?.abort()
    this.cleared.clear()
    this.set('off')
    const pending = this.work
    this.work = (async () => { await pending; if (!this.isOn) await this.scanner.remove().catch(() => {}) })()
  }

  setUp() {
    const previous = this.work, controller = this.controller = new AbortController()
    this.set('settingUp')
    this.work = (async () => {
      await previous
      try {
        if (!this.scanner.isInstalled) await this.scanner.install(done => {
          if (!controller.signal.aborted) this.set('settingUp', Math.min(done, 0.99))
        }, controller.signal)
        if (!controller.signal.aborted) this.set('ready')
      } catch { if (!controller.signal.aborted) this.set('failed') }
    })()
  }

  /** Gets new definitions once a day. Being offline isn't an error: the ones on disk still work. */
  refresh() {
    if (this.state !== 'ready' || Date.now() - (this.scanner.updatedAt ?? 0) < DAY) return
    const controller = this.controller = new AbortController()
    this.set('updating')
    this.work = (async () => {
      try { await this.scanner.update(undefined, controller.signal); this.cleared.clear() } catch {}
      if (!controller.signal.aborted) this.set('ready')
    })()
  }

  /** Waits for setup if it's still running. Throws unless the file was really scanned. */
  async check({ parts, dataFiles }, sum, signal) {
    if (this.state === 'failed') this.setUp()
    this.refresh()
    while (this.isOn && this.state !== 'ready') {
      if (this.state === 'failed') throw new ScanError('SETUP_FAILED')
      if (signal.aborted) throw new ScanError('ABORTED')
      await wait(150)
    }
    if (!this.isOn) throw new ScanError('ABORTED')
    if (this.cleared.has(sum)) return { threat: null }
    // Every part is scanned as it is, and again rewritten. There's only one way to read the second one.
    const files = [...parts, ...dataFiles].map(({ source }) => source.file), plain = []
    try {
      let isOdd = false
      for (const { source } of parts) {
        const archive = await ZipArchive.open(source)
        if (!await archive.isConsistent()) { isOdd = true; continue }
        plain.push(`${source.file}.plain`)
        await archive.rewrite(plain.at(-1), signal)
      }
      const result = await this.scanner.scan([...files, ...plain], signal)
      if (result.threat) return result
      if (isOdd) throw new ScanError('INCOMPLETE')
      this.cleared.add(sum)
      return result
    } finally { for (const file of plain) await fs.rm(file, { force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}) }
  }
}
