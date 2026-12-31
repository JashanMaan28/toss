// Keeps Toss up to date. New versions download quietly and go in when it quits.
import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { hash } from './scanner.js'

export const HOME = 'https://github.com/JashanMaan28/toss'
/** Matches the private key that signs releases, which never leaves the computer they're made on. */
const KEY = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEQb8DdaTuz3DQJx4DCZw9P2JmM0IvEOqxwlAm8oHa6eo/GeRwYt8DbgD3lNOlcn4hsqg/3/343kSrMWZ0CNzyPA=='
const HOURS = 3_600_000

const numbers = version => /^\d+\.\d+\.\d+$/.test(version ?? '') ? version.split('.').map(Number) : null
export function isNewer(version, current) {
  const a = numbers(version), b = numbers(current)
  if (!a || !b) return false
  const i = a.findIndex((n, i) => n !== b[i])
  return i >= 0 && a[i] > b[i]
}

/** Reads a release's list of files. Throws unless it's signed. */
export function readList(list, signature, key = KEY) {
  const signer = crypto.createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' })
  if (!crypto.verify('sha256', list, { key: signer, dsaEncoding: 'der' }, signature)) throw new Error('UNTRUSTED')
  const release = JSON.parse(list)
  if (!numbers(release.version)) throw new Error('UNTRUSTED')
  for (const kind of ['windows', 'portable']) {
    if (!/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(release[kind]?.file ?? '') || !(release[kind].size > 0)) throw new Error('UNTRUSTED')
  }
  return release
}

/** A response's bytes, but never more than `most` of them. */
async function* limited(response, most) {
  for await (const chunk of response.body) {
    if ((most -= chunk.length) < 0) throw new Error('UNTRUSTED')
    yield chunk
  }
}

export class Updates {
  state = 'idle'
  ready = null

  /** `app` is { kind: 'windows' | 'portable', file }. Without it nothing is ever checked, as when run from source. */
  constructor({ version = '0.0.0', app = null, folder, isAutomatic = true, onChange = () => {}, base = `${HOME}/releases`, key = KEY, run = spawn } = {}) {
    Object.assign(this, { version, app, folder, isAutomatic, onChange, base, key, run })
  }

  get view() { return { version: this.version, state: this.state, ready: this.ready, isAutomatic: this.isAutomatic } }
  set(state) { this.state = state; this.onChange() }

  start() {
    if (!this.app) return
    // Left over from the last update.
    if (this.app.kind === 'portable') fs.rm(`${this.app.file}.old`, { force: true }, () => {})
    if (this.isAutomatic) this.check()
    this.timer = setInterval(() => { if (this.isAutomatic) this.check() }, 6 * HOURS)
    this.timer.unref?.()
  }

  setAutomatic(isOn) {
    this.isAutomatic = isOn
    if (isOn) this.check()
    this.onChange()
  }

  check() {
    if (!this.app || this.ready) return
    return this.work ??= this.fetch().then(state => this.set(state), () => this.set('failed')).finally(() => { this.work = null })
  }

  async fetch() {
    this.set('checking')
    const get = async file => {
      const response = await fetch(`${this.base}/latest/download/${file}`, { cache: 'no-store', signal: AbortSignal.timeout(30_000) })
      if (!response.ok) throw new Error('UNREACHABLE')
      const chunks = []
      for await (const chunk of limited(response, 64 << 10)) chunks.push(chunk)
      return Buffer.concat(chunks)
    }
    const release = readList(await get('update.json'), await get('update.json.sig'), this.key)
    const old = await fs.promises.readdir(this.folder).catch(() => [])
    const name = `${release.version}-${release[this.app.kind].file}`
    await Promise.all(old.filter(file => file !== name || !isNewer(release.version, this.version)).map(file => fs.promises.rm(path.join(this.folder, file), { force: true }).catch(() => {})))
    if (!isNewer(release.version, this.version)) return 'current'
    this.set('downloading')
    this.staged = await this.download(release, path.join(this.folder, name))
    this.ready = release.version
    return 'ready'
  }

  async download(release, file) {
    const { file: name, sha256, size } = release[this.app.kind]
    // Already here if Toss was closed before it could go in.
    if (fs.existsSync(file) && await hash(file) === sha256) return file
    await fs.promises.mkdir(this.folder, { recursive: true })
    const response = await fetch(`${this.base}/download/v${release.version}/${name}`)
    if (!response.ok) throw new Error('UNREACHABLE')
    const part = `${file}.part`
    const out = await fs.promises.open(part, 'w')
    let isWhole = false
    try { for await (const chunk of limited(response, size)) await out.write(chunk); isWhole = true } finally { await out.close(); if (!isWhole) await fs.promises.rm(part, { force: true }) }
    if (await hash(part) !== sha256) { await fs.promises.rm(part, { force: true }); throw new Error('UNTRUSTED') }
    await fs.promises.rename(part, file)
    return file
  }

  /** The last thing Toss does before it closes. */
  install({ restart = false } = {}) {
    if (!this.staged) return false
    const { staged, app } = this
    this.staged = null
    const go = (file, args = []) => this.run(file, args, { detached: true, stdio: 'ignore' }).unref()
    if (app.kind === 'windows') {
      // The installer waits for Toss to close, and keeps its settings.
      go(staged, ['--updated', '/S', ...(restart ? ['--force-run'] : [])])
      return true
    }
    // Windows won't delete a running program, but it can be moved out of the way.
    const next = `${app.file}.new`, old = `${app.file}.old`
    try {
      fs.copyFileSync(staged, next)
      fs.rmSync(old, { force: true })
      fs.renameSync(app.file, old)
      try { fs.renameSync(next, app.file) } catch (error) { fs.renameSync(old, app.file); throw error }
    } catch { fs.rmSync(next, { force: true }); return false }
    fs.rmSync(staged, { force: true })
    if (restart) go(app.file)
    return true
  }
}
