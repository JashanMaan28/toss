import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { newKey, publicKey, sign } from '../src/adb.js'
import { parseReply, question } from '../src/discovery.js'
import { parseAddress } from '../src/model.js'
import { fit, openPackage } from '../src/package.js'
import { meter, scanMeter, verdict } from '../src/scanner.js'

const sample = new URL('sample.apk', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')

test('key is in Android’s format and its signatures verify', () => {
  const pem = newKey(), text = publicKey(pem, 'me').toString()
  const raw = Buffer.from(text.split(' ')[0], 'base64')
  assert.equal(raw.length, 524)
  assert.equal(raw.readUInt32LE(0), 64)
  const n = BigInt('0x' + Buffer.from(raw.subarray(8, 264)).reverse().toString('hex'))
  assert.equal((n * BigInt(raw.readUInt32LE(4)) + 1n) % (1n << 32n), 0n)
  assert.equal(BigInt('0x' + Buffer.from(raw.subarray(264, 520)).reverse().toString('hex')), (1n << 4096n) % n)
  assert.ok(text.endsWith(' me\0'))
  const token = crypto.randomBytes(20)
  const digestInfo = crypto.publicDecrypt(crypto.createPublicKey(pem), sign(pem, token))
  assert.deepEqual(digestInfo.subarray(-20), token)
})

test('reads an app’s name, version, needs and icon', async () => {
  const app = await openPackage(sample)
  assert.equal(app.info.label, 'Sample App')
  assert.equal(app.info.package, 'com.toss.sample')
  assert.equal(app.info.version, '1.0')
  assert.equal(app.info.minSDK, 24)
  assert.equal(app.info.isForTV, false)
  assert.equal(app.info.art.isBanner, false)
  assert.match(app.info.art.src, /^data:image\/svg/)
  await app.close()
})

test('refuses files that aren’t apps', async () => {
  const file = path.join(os.tmpdir(), `toss-test-${crypto.randomUUID()}.apk`)
  await fs.writeFile(file, 'not a zip')
  await assert.rejects(openPackage(file), { code: 'UNREADABLE' })
  await fs.rm(file)
})

test('picks the split for the TV’s chip', () => {
  const app = { info: { minSDK: 24, abis: ['x86', 'arm64-v8a', 'armeabi-v7a'] }, parts: [{}, { abi: 'x86' }, { abi: 'arm64-v8a' }, { abi: 'armeabi-v7a' }] }
  assert.deepEqual(fit(app, { sdk: 30, abis: ['armeabi-v7a', 'armeabi'] }).parts, [{}, { abi: 'armeabi-v7a' }])
  assert.throws(() => fit(app, { sdk: 22, abis: ['x86'] }), { code: 'TOO_OLD' })
  assert.throws(() => fit(app, { sdk: 30, abis: ['riscv64'] }), { code: 'WRONG_CHIP' })
})

test('reads discovery replies and survives broken ones', () => {
  const service = ['_androidtvremote2', '_tcp', 'local'], asked = question([[service, 12]])
  const reply = Buffer.concat([asked, Buffer.from([0xc0, 12, 0, 12, 0, 1, 0, 0, 0, 9, 0, 8, 5]), Buffer.from('Couch'), Buffer.from([0xc0, 12])])
  reply.writeUInt16BE(1, 6)
  const [record] = parseReply(reply)
  assert.deepEqual(record.target, ['Couch', ...service])
  for (let i = 0; i < reply.length; i++) parseReply(reply.subarray(0, i))
  for (let i = 0; i < 2000; i++) parseReply(crypto.randomBytes(60))
})

test('checks addresses', () => {
  assert.deepEqual(parseAddress(' 192.168.1.20 '), { host: '192.168.1.20', port: 5555 })
  assert.deepEqual(parseAddress('10.0.0.2:4444'), { host: '10.0.0.2', port: 4444 })
  for (const bad of ['', 'tv', '1.2.3', '1.2.3.400', '1.2.3.4:', '1.2.3.4:99999', '1.2.3.4; rm']) assert.equal(parseAddress(bad), null)
})

test('never calls an unfinished scan clean', () => {
  assert.deepEqual(verdict(0, ''), { threat: null })
  assert.deepEqual(verdict(1, 'scan-1.apk: Andr.Trojan.X-1 FOUND\r\n'), { threat: 'Andr.Trojan.X-1' })
  assert.deepEqual(verdict(1, 'a: Heuristics.Limits.Exceeded.MaxFileSize FOUND\na: Win.Test-1 FOUND\n'), { threat: 'Win.Test-1' })
  assert.throws(() => verdict(1, 'a: Heuristics.Limits.Exceeded.MaxFileSize FOUND\n'), { code: 'INCOMPLETE' })
  assert.throws(() => verdict(1, 'a: Heuristics.Encrypted.Zip FOUND\n'), { code: 'INCOMPLETE' })
  assert.throws(() => verdict(0, 'LibClamAV Error: index_local_file_headers: Invalid offset\na: OK\n', ['a']), { code: 'INCOMPLETE' })
  const proof = 'b: Toss.Read.UNOFFICIAL FOUND\n'
  assert.deepEqual(verdict(1, `a: OK\n${proof}`, ['a'], ['b']), { threat: null })
  assert.deepEqual(verdict(1, `a: OK\n${proof}b: Win.Test-1 FOUND\n`, ['a'], ['b']), { threat: 'Win.Test-1' })
  for (const output of ['a: OK\nb: OK\n', `a: OK\n${proof}b: Heuristics.Limits.Exceeded.MaxScanSize FOUND\n`, `a: OK\n${proof}b: Heuristics.Encrypted.Zip FOUND\n`]) assert.throws(() => verdict(1, output, ['a'], ['b']), { code: 'INCOMPLETE' })
  assert.throws(() => verdict(1, proof, ['a'], ['b']), { code: 'SCAN_FAILED' })
  assert.throws(() => verdict(0, 'a: OK\nb: OK\n', ['a'], ['b']))
  assert.throws(() => verdict(2, 'ERROR: no database'), { code: 'SCAN_FAILED' })
  assert.deepEqual(verdict(0, 'a: OK\r\nb: Empty file\r\n', ['a', 'b']), { threat: null })
  assert.throws(() => verdict(0, 'a: OK\n', ['a', 'b']), { code: 'SCAN_FAILED' }, 'a file that went missing')
})

test('scan progress keeps moving, never goes back and never ends early', () => {
  let now = 0, last = -1
  const meter = scanMeter([10_000_000, 10_000_000], () => now)
  const wait = seconds => { while (seconds--) { now++; const { fraction } = meter; assert.ok(fraction > last && fraction < 1); last = fraction } }
  wait(20)
  assert.ok(last < 0.599)
  now += 10
  meter.finish(1)
  assert.ok(Math.abs(meter.fraction - 15.1 / 25.2) < 0.001)
  wait(40)
  meter.finish(2)
  assert.equal(meter.fraction, 1)
})

test('adds up download progress across files', () => {
  const read = meter(100)
  assert.equal(read('10.00MiB/50.00MiB'), 0.1)
  assert.equal(read('50.00MiB/50.00MiB'), 0.5)
  assert.equal(read('25.00MiB/40.00MiB'), 0.75)
})
