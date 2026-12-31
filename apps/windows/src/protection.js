import { createHash } from 'node:crypto'
import { ScanError, hash } from './scanner.js'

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
  /** Of the scan that's running, or null. */
  scan = null
  cleared = new Set()

  constructor(scanner, onChange) { this.scanner = scanner; this.onChange = onChange }

  get isOn() { return this.state !== 'off' }
  get view() { return { state: this.state, progress: this.progress, scan: this.scan, updatedAt: this.scanner.updatedAt } }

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
    try {
      const result = await this.scanner.check(parts.map(part => part.source), dataFiles.map(file => file.source), signal, done => { this.scan = done; this.onChange() })
      if (!result.threat) this.cleared.add(sum)
      return result
    } finally { this.scan = null }
  }
}
