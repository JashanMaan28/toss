import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { checkup, knock } from '../src/checkup.js'
import { Updates, isNewer, readList } from '../src/updates.js'

const signer = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
const key = signer.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
const program = crypto.randomBytes(300_000), sha256 = crypto.createHash('sha256').update(program).digest('hex')
const list = (version, sum = sha256, file = 'Toss-Setup.exe') => Buffer.from(JSON.stringify({ version, windows: { file, size: program.length, sha256: sum }, portable: { file: 'Toss-Portable.exe', size: program.length, sha256: sum } }))
const sign = (data, by = signer) => crypto.sign('sha256', data, by.privateKey)

let server, base, folder, files
before(async () => {
  server = http.createServer((request, response) => {
    const file = files[request.url]
    if (typeof file === 'function') return file(request, response)
    response.writeHead(file ? 200 : 404).end(file)
  }).listen(0, '127.0.0.1')
  await new Promise(resolve => server.on('listening', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})
after(() => { server.closeAllConnections(); server.close() })

function publish(version, { sum, signature } = {}) {
  const data = list(version, sum)
  files = { '/latest/download/update.json': data, '/latest/download/update.json.sig': signature ?? sign(data),
    [`/download/v${version}/Toss-Setup.exe`]: program, [`/download/v${version}/Toss-Portable.exe`]: program }
}
function make(kind = 'windows', status = 0) {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'toss-update-'))
  const file = path.join(folder, "Töss テレビ 1 & 'x' $a %TEMP% !b^ [c] (d).exe"), runs = [], run = (...args) => { runs.push(args); return { status, unref() {} } }
  fs.writeFileSync(file, 'old')
  const updates = new Updates({ version: '1.1.0', app: { kind, file }, folder: path.join(folder, 'updates'), base, key, run, runSync: run })
  return { updates, file, runs }
}

test('versions compare as numbers', () => {
  assert.ok(isNewer('1.10.0', '1.9.9') && isNewer('2.0.0', '1.99.0'))
  assert.ok(!isNewer('1.1.0', '1.1.0') && !isNewer('1.0.9', '1.1.0') && !isNewer('1.2', '1.1.0') && !isNewer('x', '1.1.0'))
})

test('only a signed list is read', () => {
  const data = list('1.2.0')
  assert.equal(readList(data, sign(data), key).version, '1.2.0')
  assert.throws(() => readList(list('9.9.9'), sign(data), key))
  assert.throws(() => readList(data, sign(data, crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })), key))
  assert.throws(() => readList(data, sign(data)), 'signed by someone who isn’t us')
  const odd = list('1.2.0', sha256, '../../evil.exe')
  assert.throws(() => readList(odd, sign(odd), key))
})

test('an update downloads, then the installer runs on the way out', async () => {
  publish('1.2.0')
  const { updates, runs } = make()
  await updates.check()
  assert.deepEqual([updates.view.state, updates.view.ready], ['ready', '1.2.0'])
  assert.ok(updates.install({ restart: true }))
  assert.deepEqual(fs.readFileSync(runs[0][0]), program)
  assert.deepEqual(runs[0][1], ['--updated', '/S', '--force-run'])
  assert.equal(updates.install(), false, 'only once')
})

test('a portable copy is swapped once it’s closed', async () => {
  publish('1.2.0')
  const { updates, file, runs } = make('portable')
  await updates.check()
  assert.ok(updates.install({ restart: true }))
  assert.equal(fs.readFileSync(file, 'utf8'), 'old', 'still in use')
  assert.deepEqual(fs.readFileSync(`${file}.new`), program)
  const [[tool, args, { env }]] = runs
  assert.match(tool, /powershell\.exe$/)
  assert.ok(!args.join().includes(file))
  assert.deepEqual([env.TOSS_NEW, env.TOSS_FILE, env.TOSS_RESTART], [`${file}.new`, file, '1'])
})

test('a swap that can’t start leaves everything as it was', async () => {
  publish('1.2.0')
  const { updates, file } = make('portable', 1)
  await updates.check()
  assert.equal(updates.install(), false)
  assert.equal(fs.readFileSync(file, 'utf8'), 'old')
  assert.ok(!fs.existsSync(`${file}.new`))
})

test('Toss opens again if it can’t be swapped', async () => {
  publish('1.2.0')
  const { updates, runs } = make('portable')
  updates.app.file = path.join(folder, 'gone', 'Toss.exe')
  await updates.check()
  const { staged } = updates
  assert.equal(updates.install(), false)
  assert.equal(runs.length, 0, 'only when asked')
  updates.staged = staged
  assert.ok(updates.install({ restart: true }))
  const { env } = runs[0][2]
  assert.deepEqual([env.TOSS_NEW, env.TOSS_FILE, env.TOSS_RESTART], ['', updates.app.file, '1'])
})

/** Leaves the way Toss does. Windows closes most of what a program started along with it. */
const LEAVE = `
import { Updates } from ${JSON.stringify(new URL('../src/updates.js', import.meta.url))}
const updates = new Updates({ app: { kind: 'portable', file: process.env.HELD } })
updates.staged = process.env.STAGED
process.exit(updates.install() ? 0 : 1)`

test('the swap waits for the file to be let go', { skip: process.platform !== 'win32' }, async () => {
  publish('1.2.0')
  const { updates, file } = make('portable'), env = { ...process.env, HELD: file }
  await updates.check()
  // Only the owner can hold a file the way a running program does.
  const holder = spawn('powershell.exe', ['-NoProfile', '-Command', '$f = [IO.File]::Open($env:HELD, "Open", "Read", "Read"); "held"; [void][Console]::In.ReadLine(); $f.Close()'], { env })
  try {
    await once(holder.stdout, 'data')
    assert.equal(spawnSync(process.execPath, ['--input-type=module', '--eval', LEAVE], { env: { ...env, STAGED: updates.staged } }).status, 0)
    await new Promise(resolve => setTimeout(resolve, 5000))
    assert.equal(fs.readFileSync(file, 'utf8'), 'old')
  } finally { holder.stdin.end('\n') }
  const end = Date.now() + 20_000, isSwapped = () => !fs.existsSync(`${file}.new`) && fs.readFileSync(file).equals(program)
  while (!isSwapped() && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 200))
  assert.ok(isSwapped(), 'never swapped')
})

test('nothing bad or old is ever installed', async () => {
  for (const [version, trick, state] of [['1.1.0', {}, 'current'], ['1.0.0', {}, 'current'], ['1.2.0', { sum: 'f'.repeat(64) }, 'failed'], ['1.2.0', { signature: Buffer.from('no') }, 'failed']]) {
    publish(version, trick)
    const { updates } = make()
    await updates.check()
    assert.equal(updates.state, state)
    assert.equal(updates.install(), false)
    assert.deepEqual(fs.existsSync(updates.folder) ? fs.readdirSync(updates.folder) : [], [])
  }
  files = {}
  const { updates } = make()
  await updates.check()
  assert.equal(updates.state, 'failed')
})

test('a download that never ends is dropped', async () => {
  const endless = (request, response) => { const more = () => { while (response.write(Buffer.alloc(1 << 16))); response.once('drain', more) }; more() }
  const check = async where => {
    publish('1.2.0')
    files[where] = endless
    const { updates } = make()
    await updates.check()
    assert.equal(updates.state, 'failed')
    assert.deepEqual(fs.existsSync(updates.folder) ? fs.readdirSync(updates.folder) : [], [])
  }
  await check('/latest/download/update.json')
  await check('/download/v1.2.0/Toss-Setup.exe')
})

test('knocking tells off, closed and open apart', async () => {
  const door = net.createServer().listen(0, '127.0.0.1')
  await new Promise(resolve => door.on('listening', resolve))
  const { port } = door.address()
  assert.equal(await knock('127.0.0.1', port), 'open')
  await new Promise(resolve => door.close(resolve))
  assert.equal(await knock('127.0.0.1', port, 5000), 'closed')
})

test('help points at the first thing that’s wrong', () => {
  const look = more => { const { title, steps, action } = checkup({ online: true, link: 'asleep', answer: 'silent', kind: 'fire', ...more }); return [title, steps.map(s => s.state[0]).join(''), action] }
  assert.deepEqual(look({ online: false }), ['You’re offline', 'buuu', null])
  assert.deepEqual(look({ link: 'searching', answer: null }), ['Can’t find your TV', 'gbuu', 'address'])
  assert.deepEqual(look({}), ['Your TV isn’t answering', 'gbuu', 'address'])
  assert.deepEqual(look({ answer: null }), ['Checking your TV', 'guuu', null])
  assert.deepEqual(look({ answer: 'closed' }), ['Debugging is off', 'ggbu', null])
  assert.deepEqual(look({ link: 'setup' }), ['Debugging is off', 'ggbu', null])
  assert.deepEqual(look({ link: 'approve' }), ['Your TV hasn’t said yes', 'gggb', null])
  assert.deepEqual(look({ link: 'ready' }), ['Everything works', 'gggg', null])
})

test('every app has the same version', () => {
  const version = fs.readFileSync(new URL('../../../VERSION', import.meta.url), 'utf8').trim()
  assert.equal(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url))).version, version)
})
