// ClamAV, kept entirely in one folder: no admin rights, no service, gone when the folder is.
import crypto, { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createReadStream, existsSync, statSync } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { FileSource, ZipArchive } from './zip.js'

const VERSION = '1.5.5'
const PACKAGE = {
  url: `https://github.com/Cisco-Talos/clamav/releases/download/clamav-${VERSION}/clamav-${VERSION}.win.x64.zip`,
  // Published with the release. Anything else is refused.
  sha256: '90169f5e551010bfbd0208b50d9b2fa8988ef396cccbd46b0cc8cae03e22a4a4',
  size: 226_000_000,
}
const WANTED = /^[^/]+\/(?:(clamscan\.exe|freshclam\.exe|[^/]+\.dll)|certs\/(clamav\.crt))$/
const DEFINITIONS_MB = 108

export class ScanError extends Error {
  constructor(code, detail = '') { super(`${code} ${detail}`.trim()); this.code = code }
}

/** Turns freshclam's per-file "12.30MiB/84.95MiB" output into one overall fraction. */
export function meter(expected = DEFINITIONS_MB) {
  let finished = 0, current = 0, total = 0
  return text => {
    for (const [, now, size] of text.matchAll(/([\d.]+)(?:B|KiB|MiB)\/([\d.]+)MiB/g)) {
      if (Number(size) !== total) { finished += current; total = Number(size) }
      current = Math.min(Number(now), total)
    }
    return Math.min(1, (finished + current) / expected)
  }
}

/** `files` are the ones that have to be in there. A file that vanished before it was read must not pass. */
export function verdict(status, output, files = []) {
  const lines = output.split(/\r?\n/), names = lines.flatMap(line => /: (\S+) FOUND$/.exec(line)?.[1] ?? [])
  const threat = names.find(name => !/^Heuristics\.(Limits\.Exceeded|Encrypted)/.test(name))
  if (threat) return { threat }
  // Part of the file couldn't be looked at, so a clean result can't be trusted. ClamAV may say OK even so.
  if (names.length || /^LibClamAV Error/m.test(output)) throw new ScanError('INCOMPLETE')
  if (status !== 0 || !files.every(file => lines.includes(`${file}: OK`) || lines.includes(`${file}: Empty file`))) throw new ScanError('SCAN_FAILED', output.slice(-400))
  return { threat: null }
}

function run(tool, args, { cwd, env, signal, onOutput = () => {} }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ScanError('ABORTED'))
    const child = spawn(tool, args, { cwd, env: { ...process.env, ...env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const stop = () => child.kill()
    signal?.addEventListener('abort', stop)
    let output = ''
    const read = data => { const text = data.toString(); output += text; onOutput(text) }
    child.stdout.on('data', read)
    child.stderr.on('data', read)
    child.on('error', error => reject(new ScanError('SETUP_FAILED', error.message)))
    child.on('close', status => {
      signal?.removeEventListener('abort', stop)
      signal?.aborted ? reject(new ScanError('ABORTED')) : resolve({ status, output })
    })
  })
}

export async function hash(file) {
  const sum = crypto.createHash('sha256')
  for await (const chunk of createReadStream(file, { highWaterMark: 1 << 20 })) sum.update(chunk)
  return sum.digest('hex')
}

export class Scanner {
  /** `tools` lets tests point at a ClamAV that runs on the machine they're on. */
  constructor(folder, tools = {}) {
    this.folder = folder
    this.clamscan = tools.clamscan ?? (dir => path.join(dir, 'clamscan.exe'))
    this.fresh = tools.freshclam ?? (dir => path.join(dir, 'freshclam.exe'))
    this.env = tools.env ?? (dir => ({ CVD_CERTS_DIR: path.join(dir, 'certs') }))
  }

  get stamp() { return path.join(this.folder, `ready-${VERSION}`) }
  get isInstalled() { return existsSync(this.stamp) }
  /** When the definitions were last checked for updates. */
  get updatedAt() { try { return statSync(this.stamp).mtimeMs } catch { return null } }

  async install(progress, signal) {
    const staging = path.join(path.dirname(this.folder), `scanner-${randomUUID()}`)
    try {
      await fs.mkdir(path.join(staging, 'certs'), { recursive: true })
      await fs.mkdir(path.join(staging, 'db'))
      const download = path.join(staging, 'clamav.zip')
      await fetchPackage(download, done => progress(done * 0.64), signal)
      await unpack(download, staging)
      await fs.rm(download)
      progress(0.66)
      const staged = new Scanner(staging, { clamscan: this.clamscan, freshclam: this.fresh, env: this.env })
      await staged.update(done => progress(0.66 + done * 0.34), signal)
      await fs.rm(this.folder, { recursive: true, force: true })
      await fs.rename(staging, this.folder)
    } catch (error) {
      await fs.rm(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
      throw signal?.aborted ? new ScanError('ABORTED') : error
    }
  }

  async update(progress = () => {}, signal) {
    await fs.writeFile(path.join(this.folder, 'freshclam.conf'), 'DatabaseMirror database.clamav.net\n')
    const read = meter()
    // Relative paths, because the tools can't be trusted with every character a Windows user name may have.
    // Freshclam moves into its database folder and then looks for it again, so it has to start out there.
    const { status, output } = await run(this.fresh(this.folder),
      ['--config-file=../freshclam.conf', '--datadir=.', '--stdout', '--show-progress'],
      { cwd: path.join(this.folder, 'db'), env: this.env(this.folder), signal, onOutput: text => progress(read(text)) })
    if (status !== 0) throw new ScanError('SETUP_FAILED', output.slice(-400))
    await fs.writeFile(this.stamp, '')
  }

  remove() { return fs.rm(this.folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) }

  async scan(files, signal) {
    const id = randomUUID(), names = files.map((_, i) => `scan-${id}-${i}.apk`)
    try {
      for (const [i, file] of files.entries()) {
        const copy = path.join(this.folder, names[i])
        await fs.link(file, copy).catch(() => fs.copyFile(file, copy))
      }
      await fs.writeFile(path.join(this.folder, `scan-${id}.txt`), names.join('\n') + '\n')
      // Past its default limits ClamAV skips content and calls it clean. Raise them, and alert if they're still hit.
      // It also skips what claims to be encrypted, which Android runs anyway.
      const { status, output } = await run(this.clamscan(this.folder),
        ['--no-summary', '--stdout', '--alert-exceeds-max=yes', '--alert-encrypted=yes', '--max-filesize=2000M', '--max-scansize=4000M',
          '--max-files=200000', '--max-scantime=900000', '--database=db', `--file-list=scan-${id}.txt`],
        { cwd: this.folder, env: this.env(this.folder), signal })
      return verdict(status, output, names)
    } finally {
      for (const name of [...names, `scan-${id}.txt`]) await fs.rm(path.join(this.folder, name), { force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
    }
  }
}

async function fetchPackage(destination, progress, signal) {
  const response = await fetch(PACKAGE.url, { signal })
  if (!response.ok) throw new ScanError('BAD_DOWNLOAD')
  const sum = crypto.createHash('sha256'), file = await fs.open(destination, 'w')
  try {
    let done = 0
    for await (const chunk of response.body) {
      sum.update(chunk)
      await file.write(chunk)
      progress(Math.min(1, (done += chunk.length) / PACKAGE.size))
    }
  } finally { await file.close() }
  if (sum.digest('hex') !== PACKAGE.sha256) throw new ScanError('BAD_DOWNLOAD')
}

/** Takes only what scanning needs out of the full package. */
export async function unpack(zip, folder) {
  const source = await FileSource.open(zip)
  try {
    const archive = await ZipArchive.open(source)
    for (const [name, entry] of archive.entries) {
      const match = WANTED.exec(name)
      if (match && entry.size < 1 << 29) await archive.extract(entry, match[1] ? path.join(folder, match[1]) : path.join(folder, 'certs', match[2]))
    }
  } finally { await source.close() }
}
