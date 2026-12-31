// Files, TVs and networks that mean harm. Each of these got through once.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { crc32, deflateRawSync } from 'node:zlib'
import { AdbConnection } from '../src/adb.js'
import { Discovery } from '../src/discovery.js'
import { Model } from '../src/model.js'
import { openPackage } from '../src/package.js'
import { Protection, fingerprint } from '../src/protection.js'
import { TV } from '../src/tv.js'
import { FileSource, ZipArchive } from '../src/zip.js'

const sample = fs.readFileSync(new URL('sample.apk', import.meta.url))
const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'toss-hostile-'))
const save = (data, name = 'app.apk') => { const file = path.join(scratch(), name); fs.writeFileSync(file, data); return file }

/** `local` and `index` replace what a well-made ZIP would say in either place. */
function zip(files) {
  const parts = [], index = []
  let at = 0
  for (const { name, data, method = 0, local = {}, index: listed = {} } of files) {
    const raw = method === 8 ? deflateRawSync(data) : data
    const header = (signature, size, says) => {
      const { method: m, flags, packed, size: whole } = { method, flags: 0, packed: raw.length, size: data.length, ...says }
      const h = Buffer.alloc(size), shift = size === 46 ? 2 : 0
      h.writeUInt32LE(signature, 0); h.writeUInt16LE(20, 4 + shift); h.writeUInt16LE(flags, 6 + shift); h.writeUInt16LE(m, 8 + shift)
      h.writeUInt16LE(0x21, 12 + shift); h.writeUInt32LE(crc32(data), 14 + shift); h.writeUInt32LE(packed, 18 + shift); h.writeUInt32LE(whole, 22 + shift)
      h.writeUInt16LE(Buffer.byteLength(name), 26 + shift)
      return h
    }
    const inIndex = header(0x02014b50, 46, listed)
    inIndex.writeUInt32LE(listed.at ?? at, 42)
    index.push(inIndex, Buffer.from(name))
    parts.push(header(0x04034b50, 30, local), Buffer.from(name), raw)
    at += 30 + Buffer.byteLength(name) + raw.length
  }
  const list = Buffer.concat(index), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(list.length, 12); end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, list, end])
}

const chunk = (type, head, ...rest) => {
  const body = Buffer.concat(rest), h = Buffer.alloc(8)
  h.writeUInt16LE(type, 0); h.writeUInt16LE(8 + head, 2); h.writeUInt32LE(8 + body.length, 4)
  return Buffer.concat([h, body])
}
const words = (...values) => { const b = Buffer.alloc(values.length * 4); values.forEach((v, i) => b.writeUInt32LE(v >>> 0, i * 4)); return b }
const shorts = (...values) => { const b = Buffer.alloc(values.length * 2); values.forEach((v, i) => b.writeUInt16LE(v, i * 2)); return b }
/** An app whose name has `count` versions, and every one of them points at all the others. */
function circular(count) {
  const texts = ['label', 'package', 'manifest', 'application', 'com.toss.loop'].map(t => Buffer.concat([Buffer.from([t.length, t.length]), Buffer.from(t + '\0')]))
  let at = 0
  const offsets = words(...texts.map(t => (at += t.length) - t.length)), data = Buffer.concat([...texts, Buffer.alloc(-at & 3)])
  const pool = chunk(1, 20, words(5, 0, 0x100, 28 + offsets.length, 0), offsets, data), id = 0x7f010000
  const tag = (name, ...attribute) => chunk(0x0102, 8, words(1, -1, -1, name), shorts(20, 20, 1, 0, 0, 0), words(-1, attribute[0], -1), shorts(8, attribute[1] << 8), words(attribute[2]))
  const end = name => chunk(0x0103, 8, words(1, -1, -1, name))
  const manifest = chunk(3, 0, pool, chunk(0x0180, 0, words(0x01010001)), tag(2, 1, 3, 4), tag(3, 0, 1, id), end(3), end(2))
  const variant = chunk(0x0201, 76, words(1, 1, 88, 64), Buffer.alloc(60), words(0), shorts(8, 0), words(0), shorts(8, 0x0100), words(id))
  const table = chunk(2, 4, words(1), chunk(0x0200, 280, words(0x7f), Buffer.alloc(276), ...Array(count).fill(variant)))
  return zip([{ name: 'AndroidManifest.xml', data: manifest }, { name: 'resources.arsc', data: table }])
}

test('names that point at each other don’t hang it', { timeout: 10_000 }, async () => {
  const app = await openPackage(save(circular(2000)))
  assert.equal(app.info.label, 'com.toss.loop')
  await app.close()
})

test('a small file can’t unpack into a huge one', async () => {
  const bomb = Buffer.alloc(64 << 20), folder = scratch()
  for (const size of [1, bomb.length + 1]) {
    const source = await FileSource.open(save(zip([{ name: 'base.apk', data: bomb, method: 8, index: { size } }])))
    const archive = await ZipArchive.open(source)
    await assert.rejects(archive.nested(archive.entries.get('base.apk'), folder), /DAMAGED/)
    await source.close()
    for (const name of fs.readdirSync(folder)) assert.ok(fs.statSync(path.join(folder, name)).size <= size)
  }
  const claims = Array.from({ length: 20 }, (_, i) => ({ name: `${i}.apk`, data: sample, method: 8, index: { size: 0xfffffff0 } }))
  await assert.rejects(openPackage(save(zip(claims))), { code: 'NO_SPACE' })
  await assert.rejects(openPackage(save(zip([{ name: 'AndroidManifest.xml', data: Buffer.alloc(0), method: 8, index: { size: 1, packed: 0 } }]))))
})

test('notices when a ZIP says two different things', async () => {
  const check = async data => { const source = await FileSource.open(save(data)); try { return await (await ZipArchive.open(source)).isConsistent() } finally { await source.close() } }
  const file = more => [{ name: 'classes.dex', data: Buffer.from('a'.repeat(99)), method: 8, ...more }]
  assert.ok(await check(sample))
  assert.ok(await check(zip(file())))
  assert.ok(await check(zip(file({ local: { flags: 8, packed: 0, size: 0 }, index: { flags: 8 } }))), 'sizes after the data are fine')
  assert.ok(await check(zip(Array.from({ length: 3000 }, (_, i) => ({ name: `res/${i}`, data: Buffer.alloc(i) })))))
  for (const lie of [{ local: { method: 0 } }, { index: { method: 0 } }, { index: { method: 99 }, local: { method: 99 } }, { local: { flags: 1 } }, { index: { flags: 1 } }, { local: { packed: 1 } }, { local: { size: 5 } }]) {
    assert.equal(await check(zip(file(lie))), false, JSON.stringify(lie))
  }
  assert.equal(await check(zip([...file(), ...file()])), false, 'the same name twice')
  assert.equal(await check(Buffer.concat([zip(file()), Buffer.from('more')])), false, 'something after the end')
  const big = 0xffffffff
  assert.equal(await check(zip([{ name: 'a', data: Buffer.from('a'), local: { packed: big, size: big }, index: { packed: big, size: big } }])), false, 'sizes kept elsewhere')
  const inside = zip([{ name: 'b', data: Buffer.from('b') }]).subarray(0, 32)
  assert.equal(await check(zip([{ name: 'a', data: inside }, { name: 'b', data: Buffer.from('b'), index: { at: 31 } }])), false, 'one inside another')
  assert.equal(await check(zip([{ name: 'a', data: inside, index: { at: 31 } }])), false, 'something before the first')
})

test('scans exactly what would be installed', async () => {
  const files = [{ name: 'base.apk', data: sample, local: { method: 8 } }, { name: 'main.1.x.obb', data: Buffer.from('data') }], seen = []
  const scanner = { isInstalled: true, updatedAt: Date.now(), scan: async files => { seen.push(files.map(f => fs.readFileSync(f))); return { threat: null } } }
  const protection = new Protection(scanner, () => {})
  protection.start()
  const check = async (data, folder = scratch()) => {
    const app = await openPackage(save(data, 'app.xapk'), { folder }), sum = await fingerprint(app)
    try { return [sum, await protection.check(app, sum, new AbortController().signal).catch(error => error.code)] } finally { await app.close(); assert.deepEqual(fs.readdirSync(folder), []) }
  }
  const [first, result] = await check(zip(files))
  assert.deepEqual(result, { threat: null })
  assert.deepEqual(seen[0].slice(0, 2), [sample, Buffer.from('data')], 'the app itself, however the bundle around it lies')
  assert.equal(seen[0].length, 3)
  const [given, plain] = await Promise.all([sample, seen[0][2]].map(async data => {
    const source = await FileSource.open(save(data)), archive = await ZipArchive.open(source), all = []
    for (const name of archive.entries.keys()) all.push(await archive.data(name))
    assert.ok(await archive.isConsistent())
    await source.close()
    return all
  }))
  assert.deepEqual(plain, given, 'the rewritten one holds the same')
  const [second] = await check(zip([files[0], { name: 'main.1.x.obb', data: Buffer.from('other') }]))
  assert.notEqual(first, second)
  assert.equal(seen.length, 2)

  const odd = Buffer.from(sample)
  odd.writeUInt16LE(odd.readUInt16LE(odd.indexOf('PK\x03\x04', 'latin1') + 8) ? 0 : 8, 8)
  assert.equal((await check(zip([{ name: 'base.apk', data: odd }])))[1], 'INCOMPLETE')
})

const message = (command, arg0, arg1, data = Buffer.alloc(0)) => {
  const h = Buffer.alloc(24)
  h.write(command, 0, 'latin1'); h.writeUInt32LE(arg0, 4); h.writeUInt32LE(arg1, 8); h.writeUInt32LE(data.length, 12); h.writeUInt32LE((h.readUInt32LE(0) ^ 0xffffffff) >>> 0, 20)
  return Buffer.concat([h, data])
}
test('a device can’t send Toss to another address, or keep it reading', { timeout: 10_000 }, async () => {
  let isAsked = false
  const inside = http.createServer((_, reply) => { isAsked = true; reply.end('<friendlyName>Fire TV</friendlyName>') }).listen(0, '127.0.0.1')
  await once(inside, 'listening')
  const answers = {
    '/away': reply => reply.writeHead(302, { location: `http://127.0.0.1:${inside.address().port}/` }).end(),
    '/long': reply => reply.end('<friendlyName>Fire TV</friendlyName>' + 'x'.repeat(1 << 20)),
    '/good': reply => reply.end('<friendlyName>Fire TV</friendlyName>'),
  }
  const device = http.createServer((ask, reply) => answers[ask.url](reply)).listen(0, '127.0.0.1')
  await once(device, 'listening')
  const discovery = new Discovery(() => {}), found = []
  for (const path of Object.keys(answers)) {
    await discovery.receiveDial(`HTTP/1.1 200 OK\r\nLOCATION: http://127.0.0.1:${device.address().port}${path}\r\n\r\n`, '127.0.0.1')
    found.push(discovery.found.size)
  }
  assert.deepEqual(found, [0, 0, 1])
  assert.equal(isAsked, false)
  for (const server of [inside, device]) { server.closeAllConnections(); server.close() }
})

test('a TV that never stops talking is dropped', { timeout: 20_000 }, async () => {
  for (const size of [1 << 20, 0]) {
    const flood = message('WRTE', 7, 1, Buffer.alloc(size, 0x41))
    const server = net.createServer(socket => {
      socket.on('error', () => {})
      socket.once('data', () => {
        socket.write(message('CNXN', 0x01000001, 1 << 20, Buffer.from('device::\0')))
        socket.once('data', () => {
          socket.write(message('OKAY', 7, 1))
          const more = () => { while (!socket.destroyed && socket.write(flood)); if (!socket.destroyed) socket.once('drain', more) }
          more()
        })
      })
    }).listen(0, '127.0.0.1')
    await new Promise(resolve => server.on('listening', resolve))
    const adb = await AdbConnection.connect({ host: '127.0.0.1', port: server.address().port, key: '' })
    await assert.rejects(new TV(adb).details(), { code: 'DISCONNECTED' })
    server.close()
  }
})

const HOME = '192.0.2.10', OTHER = '192.0.2.66', NAME = 'Living Room'
function network(store) {
  const folder = scratch()
  if (store) fs.writeFileSync(path.join(folder, 'settings.json'), JSON.stringify(store))
  const discovery = new Discovery(() => {}), model = new Model({ folder, discovery, scanner: {}, trash() {} })
  const say = (host, name = NAME) => discovery.add({ id: name, name, host, kind: 'android' })
  return { model, discovery, say, address: () => model.selected?.address }
}

test('another device can’t take over a TV’s name', () => {
  const { model, discovery, say, address } = network({ tv: NAME, known: [NAME], homes: { [NAME]: HOME } })
  say(OTHER)
  assert.equal(model.moved, OTHER)
  model.refreshLink()
  assert.equal(model.link, 'moved', 'it asks')
  say(HOME)
  assert.equal(address(), HOME)
  assert.equal(model.moved, null)
  assert.deepEqual(model.tvs.map(tv => tv.name), [NAME, `${NAME} (${OTHER})`])
  say(HOME, 'Renamed')
  assert.equal(model.moved, OTHER)
  discovery.found.clear()
  model.refreshLink()
  assert.equal(model.link, 'searching')
})

test('a TV that really moved connects again after a yes', async () => {
  const { model, say, address } = network({ tv: NAME, known: [NAME], homes: { [NAME]: HOME } })
  say(OTHER)
  model.confirmMove(HOME)
  assert.equal(model.moved, OTHER, 'only the address that was shown')
  model.confirmMove(OTHER)
  assert.equal(model.moved, null)
  assert.equal(address(), OTHER)
  assert.equal(model.store.homes[NAME], OTHER)
  model.forget()
  assert.deepEqual(model.store.homes, {})
})

test('remembers where a TV was from the moment it’s picked', () => {
  const { model, discovery, say } = network()
  say(HOME)
  model.select(NAME)
  assert.equal(model.store.homes[NAME], HOME)
  discovery.found.clear()
  say(OTHER)
  assert.equal(model.moved, OTHER)

  const typed = network()
  typed.model.add(HOME)
  typed.say(HOME)
  assert.deepEqual([typed.model.selected.id, typed.model.selected.name, typed.model.moved], [HOME, NAME, null])
  typed.discovery.found.clear()
  typed.say(OTHER, HOME)
  assert.equal(typed.address(), HOME, 'an address used as a name')
})
