// The real scanner. On Windows: TOSS_TEST_SCANNER=1 (downloads 330 MB).
// Elsewhere point TOSS_TEST_CLAMAV at a folder with bin, lib, certs and db.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { openPackage } from '../src/package.js'
import { Protection } from '../src/protection.js'
import { Scanner, unpack } from '../src/scanner.js'
import { FileSource } from '../src/zip.js'
import { zip } from './zip.js'

const { TOSS_TEST_CLAMAV: clam, TOSS_TEST_SCANNER: full, TOSS_TEST_WINDOWS_ZIP: archive } = process.env
const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'toss-scan-'))
const eicar = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR', '-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join('')

/** ClamAV can't read an app whose sizes are kept in an extra field, but calls it OK. Android runs it. */
function unreadable(data) {
  const name = Buffer.from('classes.dex'), extra = Buffer.alloc(20), header = (signature, size) => {
    const h = Buffer.alloc(size), shift = size === 46 ? 2 : 0
    h.writeUInt32LE(signature, 0); h.writeUInt16LE(45, 4 + shift); h.writeUInt32LE(0xffffffff, 18 + shift); h.writeUInt32LE(0xffffffff, 22 + shift)
    h.writeUInt16LE(name.length, 26 + shift); h.writeUInt16LE(extra.length, 28 + shift)
    return Buffer.concat([h, name, extra])
  }
  extra.writeUInt16LE(1, 0); extra.writeUInt16LE(16, 2); extra.writeUInt32LE(data.length, 4); extra.writeUInt32LE(data.length, 12)
  const local = Buffer.concat([header(0x04034b50, 30), data]), index = header(0x02014b50, 46), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(index.length, 12); end.writeUInt32LE(local.length, 16)
  return Buffer.concat([local, index, end])
}

async function detects(scanner) {
  const folder = scratch(), bad = path.join(folder, 'ünïcode ✓.apk'), good = path.join(folder, 'good.apk')
  // On its own, Defender would take it away before ClamAV gets to see it.
  fs.writeFileSync(bad, zip([{ name: 'classes.dex', data: Buffer.from(eicar), method: 8 }]))
  fs.copyFileSync(new URL('sample.apk', import.meta.url), good)
  const [first, second] = await Promise.all([scanner.scan([good, bad]), scanner.scan([good, good])])
  assert.match(first.threat, /eicar/i)
  assert.equal(second.threat, null)
  // The way the app does it.
  const protection = new Protection(scanner, () => {}), app = await openPackage(good, { folder })
  protection.state = 'ready'
  assert.deepEqual(await protection.check(app, 'any', new AbortController().signal), { threat: null })
  await app.close()
  const ask = async data => {
    const file = path.join(folder, 'odd.apk')
    fs.writeFileSync(file, data)
    const source = await FileSource.open(file)
    try { return await protection.check({ parts: [{ source }], dataFiles: [] }, 'odd', new AbortController().signal) } finally { await source.close() }
  }
  await assert.rejects(ask(unreadable(Buffer.from(eicar))), { code: 'INCOMPLETE' })
  // Looks like a TAR as well, so ClamAV never opens it and says OK. In the copy it does.
  const disguise = Buffer.alloc(512)
  disguise.write('ustar', 257 - 31)
  assert.match((await ask(zip([{ name: 'a', data: disguise }, { name: 'classes.dex', data: Buffer.from(eicar), method: 8 }]))).threat, /eicar/i)
  assert.ok(!fs.readdirSync(scanner.folder).some(name => name.startsWith('scan-')))
}

test('finds a test virus and passes a clean app', { skip: !clam, timeout: 120_000 }, async () => {
  const folder = scratch()
  fs.symlinkSync(path.join(clam, 'db'), path.join(folder, 'db'))
  await detects(new Scanner(folder, {
    clamscan: () => path.join(clam, 'bin/clamscan'),
    env: () => ({ DYLD_LIBRARY_PATH: path.join(clam, 'lib'), CVD_CERTS_DIR: path.join(clam, 'certs') }),
  }))
})

test('takes only the scanner out of the package', { skip: !archive }, async () => {
  const folder = scratch()
  fs.mkdirSync(path.join(folder, 'certs'))
  await unpack(archive, folder)
  const names = fs.readdirSync(folder)
  for (const name of ['clamscan.exe', 'freshclam.exe', 'libclamav.dll', 'libssl-3-x64.dll', 'vcruntime140.dll']) assert.ok(names.includes(name), name)
  assert.ok(!names.some(name => /clamd|sigtool|\.pdb|\.lib/.test(name)))
  assert.deepEqual(fs.readdirSync(path.join(folder, 'certs')), ['clamav.crt'])
})

test('sets up, detects and removes', { skip: !full, timeout: 600_000 }, async () => {
  const folder = path.join(scratch(), 'scanner'), scanner = new Scanner(folder), seen = []
  await scanner.install(done => seen.push(done))
  assert.ok(scanner.isInstalled && seen.at(-1) > 0.9)
  await detects(scanner)
  await scanner.remove()
  assert.ok(!fs.existsSync(folder))
})

test('cancelling setup leaves nothing', { skip: !full, timeout: 60_000 }, async () => {
  const parent = scratch(), stop = new AbortController()
  await assert.rejects(new Scanner(path.join(parent, 'scanner')).install(done => { if (done > 0.01) stop.abort() }, stop.signal), { code: 'ABORTED' })
  assert.deepEqual(fs.readdirSync(parent), [])
})
