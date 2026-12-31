// Runs against a disposable emulator: TOSS_TEST_TV=127.0.0.1:15555 TOSS_TEST_KEY=key.pem TOSS_TEST_FIXTURES=/path
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { Model } from '../src/model.js'
import { Scanner } from '../src/scanner.js'

const { TOSS_TEST_TV: address, TOSS_TEST_KEY: key, TOSS_TEST_FIXTURES: fixtures } = process.env
const skip = !address
const id = 'com.toss.sample'
let model

const until = (check, what, timeout = 15_000) => new Promise((resolve, reject) => {
  const start = Date.now()
  const look = () => check() ? resolve() : Date.now() - start > timeout ? reject(new Error(`Timed out: ${what}`)) : setTimeout(look, 10)
  look()
})
async function install(name, step = 'done') {
  model.install([path.join(fixtures, name)])
  await until(() => model.job && !model.isBusy, `${name} ${model.job?.step}`)
  assert.equal(model.job.step, step, JSON.stringify(model.job.problem))
  return model.job
}

before(async () => {
  if (skip) return
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'toss-test-'))
  fs.copyFileSync(key, path.join(folder, 'key.pem'))
  model = new Model({ folder, scanner: new Scanner(path.join(folder, 'scanner')), discovery: { tvs: [], start() {}, stop() {} }, trash() {}, retry: 200 })
  model.start()
  model.add(address)
  await until(() => model.link === 'ready' && model.appsLoaded, 'connecting')
  if (model.apps.some(a => a.package === id)) await model.remove(id)
})
after(() => model?.stop())

test('full life of an app', { skip }, async () => {
  const seen = []
  model.on('change', view => { if (view.job) seen.push(view.job.step) })
  await install('v1.apk')
  await until(() => model.apps[0]?.package === id, 'showing up')
  assert.equal(model.view.apps[0].name, 'Sample App')
  assert.equal(model.view.job.isForTV, false)
  model.dismiss()

  await install('v2.apk')
  assert.equal((await install('v1.apk', 'failed')).problem.title, 'Your TV has a newer version')
  assert.equal((await install('other.apk', 'failed')).problem.fix, 'replace')
  await model.fix()
  await until(() => model.job?.step === 'done', 'replacing')
  await model.remove(id)
  assert.ok(!model.apps.some(a => a.package === id))
  assert.equal((await install('future.apk', 'failed')).problem.title, 'Sample App needs Android 20')
  assert.equal((await install('x86only.apk', 'failed')).problem.title, 'Wrong version for this TV')

  await install('bundle.xapk')
  const files = await model.tv.adb.run(`pm path ${id}; ls -l /sdcard/Android/obb/${id}`)
  assert.match(files, /split_config\.arm64_v8a/)
  assert.doesNotMatch(files, /split_config\.x86/)
  assert.match(files, /5000000 .*main\.3\.com\.toss\.sample\.obb/)
  assert.ok(seen.includes('sending') && seen.includes('finishing'))

  const opening = model.open(id)
  assert.equal(model.view.launching.package, id)
  await opening
  assert.match(await model.tv.adb.run('dumpsys activity activities | grep -m1 ResumedActivity'), /com\.toss\.sample/)
  await model.remove(id)
})

test('asks after every scan', { skip }, async () => {
  const { scanner } = model.protection
  let threat = null
  model.protection.scanner = { isInstalled: true, updatedAt: Date.now(), scan: async () => ({ threat }), remove: async () => {} }
  model.protection.set('ready')
  const scan = async name => {
    model.install([path.join(fixtures, name)])
    await until(() => ['clean', 'failed'].includes(model.job?.step), 'scanning')
    return model.job
  }
  try {
    await scan('v1.apk')
    model.install([path.join(fixtures, 'v2.apk')])
    assert.equal(model.job.step, 'clean', 'another file must not answer for you')
    model.cancel()
    await until(() => model.job?.step === 'clean' && model.job.file.endsWith('v2.apk'), 'asking about the next one')
    model.cancel()
    assert.equal(model.job, null)
    assert.ok(!(await model.tv.apps()).some(a => a.package === id))

    await scan('v1.apk')
    model.proceed()
    await until(() => model.job?.step === 'done', 'installing')

    // A yes is only for what was scanned. Swapping the file afterwards means asking again.
    const swapped = path.join(model.folder, 'swapped.apk')
    fs.copyFileSync(path.join(fixtures, 'v1.apk'), swapped)
    model.dismiss()
    model.install([swapped])
    await until(() => model.job?.step === 'clean', 'scanning')
    fs.copyFileSync(path.join(fixtures, 'v2.apk'), swapped)
    const first = model.job.scanned
    model.proceed()
    await until(() => model.job?.step === 'clean' && model.job.scanned !== first, 'scanning again and asking again')
    assert.match(await model.tv.adb.run(`dumpsys package ${id} | grep versionCode`), /versionCode=1 /)
    model.cancel()

    threat = 'Test.Threat-1'
    model.protection.cleared.clear()
    // Going on stays agreed to, even if the old copy has to be replaced first.
    const bad = await scan('other.apk')
    assert.equal(bad.problem.title, 'Malware found')
    model.proceed()
    await until(() => model.job?.problem?.fix === 'replace', 'the conflict')
    await model.fix()
    await until(() => model.job?.step === 'done', 'replacing')
    await model.remove(id)
  } finally {
    model.protection.scanner = scanner
    model.protection.set('off')
  }
})

test('cancelling leaves nothing behind', { skip }, async () => {
  model.install([path.join(fixtures, 'bundle.xapk')])
  await until(() => model.job?.step === 'sending' && model.job.sent > 0, 'sending')
  model.cancel()
  await until(() => !model.job, 'cancelling')
  assert.doesNotMatch(await model.tv.adb.run('dumpsys package | grep -A3 "Active install sessions"'), /toss/)
  assert.ok(!(await model.tv.apps()).some(a => a.package === id))
})

test('reconnects after losing the TV', { skip }, async () => {
  model.tv.adb.close()
  await until(() => model.link !== 'ready', 'noticing')
  await until(() => model.link === 'ready', 'reconnecting')
})
