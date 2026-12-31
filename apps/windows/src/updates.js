// Keeps Toss up to date. New versions download quietly and go in when it quits.
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { hash } from './scanner.js'

export const HOME = 'https://github.com/JashanMaan28/toss'
/** Matches the private key that signs releases, which never leaves the computer they're made on. */
const KEY = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEQb8DdaTuz3DQJx4DCZw9P2JmM0IvEOqxwlAm8oHa6eo/GeRwYt8DbgD3lNOlcn4hsqg/3/343kSrMWZ0CNzyPA=='
const HOURS = 3_600_000

/**
 * The portable program is a wrapper that keeps its own file locked until Toss is gone, so something else has to swap it.
 * Both paths arrive as variables: nothing in a file name can become part of the command. No quotes in here, SWAPPER adds them.
 * With nothing to swap in, it only waits for the file, because the wrapper deletes what a second copy would be running from.
 * If the old program is still marked as a download, the new one will be too. Starting it directly keeps Windows from asking again.
 */
const SWAP = `
for ($i = 0; $i -lt 240; $i++) {
  try {
    if ($env:TOSS_NEW) { [IO.File]::Replace($env:TOSS_NEW, $env:TOSS_FILE, [NullString]::Value) }
    else { [IO.File]::Open($env:TOSS_FILE, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None).Close() }
    break
  } catch { [Threading.Thread]::Sleep(250) }
}
if ($env:TOSS_NEW) { [IO.File]::Delete($env:TOSS_NEW) }
if ($env:TOSS_RESTART) { [void][Diagnostics.Process]::Start([Diagnostics.ProcessStartInfo]@{ FileName = $env:TOSS_FILE; UseShellExecute = $false }) }`
/**
 * PowerShell needs a console, so a detached one ends at once without a word. One that isn't detached is closed along with Toss,
 * but whatever that one starts is not. So the first starts the second, out of sight, and Toss waits for it to do so.
 */
const SWAPPER = `[void][Diagnostics.Process]::Start([Diagnostics.ProcessStartInfo]@{
  FileName = "$PSHOME\\powershell.exe"; Arguments = '-NoProfile -NonInteractive -Command ${SWAP}'; UseShellExecute = $false; CreateNoWindow = $true
})`
const POWERSHELL = path.join(process.env.SystemRoot ?? '', 'System32/WindowsPowerShell/v1.0/powershell.exe')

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
  constructor({ version = '0.0.0', app = null, folder, isAutomatic = true, onChange = () => {}, base = `${HOME}/releases`, key = KEY, run = spawn, runSync = spawnSync } = {}) {
    Object.assign(this, { version, app, folder, isAutomatic, onChange, base, key, run, runSync })
  }

  get view() { return { version: this.version, state: this.state, ready: this.ready, isAutomatic: this.isAutomatic } }
  set(state) { this.state = state; this.onChange() }

  start() {
    if (!this.app) return
    // 1.1.0 left one behind each time it closed.
    if (this.app.kind === 'portable') fs.rm(`${this.app.file}.new`, { force: true }, () => {})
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
    if (app.kind === 'windows') {
      // The installer waits for Toss to close, and keeps its settings.
      this.run(staged, ['--updated', '/S', ...(restart ? ['--force-run'] : [])], { detached: true, stdio: 'ignore' }).unref()
      return true
    }
    // Next to the program, so the swap is a rename.
    let next = `${app.file}.new`
    const remove = () => { try { fs.rmSync(next, { force: true }) } catch {} }
    try { fs.copyFileSync(staged, next) } catch {
      remove()
      // Toss can't write here, so the old version opens again.
      if (!restart) return false
      next = ''
    }
    const { status } = this.runSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', SWAPPER],
      { stdio: 'ignore', windowsHide: true, timeout: 20_000, env: { ...process.env, TOSS_NEW: next, TOSS_FILE: app.file, TOSS_RESTART: restart ? '1' : '' } })
    if (status !== 0 && next) remove()
    return status === 0
  }
}
