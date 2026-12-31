// The real scanner. On Windows: TOSS_TEST_SCANNER=1 (downloads 330 MB).
// Elsewhere point TOSS_TEST_CLAMAV at a folder with bin, lib, certs and db.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Scanner, unpack } from '../src/scanner.js'

const { TOSS_TEST_CLAMAV: clam, TOSS_TEST_SCANNER: full, TOSS_TEST_WINDOWS_ZIP: zip } = process.env
const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'toss-scan-'))
const eicar = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR', '-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join('')

async function detects(scanner) {
  const folder = scratch(), bad = path.join(folder, 'ünïcode ✓.apk'), good = path.join(folder, 'good.apk')
  fs.writeFileSync(bad, eicar)
  fs.copyFileSync(new URL('sample.apk', import.meta.url), good)
  const [first, second] = await Promise.all([scanner.scan([good, bad]), scanner.scan([good, good])])
  assert.match(first.threat, /eicar/i)
  assert.equal(second.threat, null)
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

test('takes only the scanner out of the package', { skip: !zip }, async () => {
  const folder = scratch()
  fs.mkdirSync(path.join(folder, 'certs'))
  await unpack(zip, folder)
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
