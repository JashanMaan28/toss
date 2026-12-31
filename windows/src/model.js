// Everything the app knows and does. The window only draws `view` and calls the methods.
import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { AdbConnection, newKey } from './adb.js'
import { checkup, isOnline, knock } from './checkup.js'
import { fit, isApp, openPackage } from './package.js'
import { infected, notAnApp, problem, titleOf } from './problem.js'
import { Protection, fingerprint } from './protection.js'
import { TV } from './tv.js'
import { Updates } from './updates.js'

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const digest = text => createHash('sha256').update(text).digest('hex')

export function parseAddress(text) {
  const match = /^(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?$/.exec(text.trim())
  if (!match || match[1].split('.').some(n => n > 255) || (match[2] && !(match[2] > 0 && match[2] < 65536))) return null
  return { host: match[1], port: Number(match[2] ?? 5555) }
}

const addressOf = ({ host, port }) => port === 5555 ? host : `${host}:${port}`

export class Model extends EventEmitter {
  link = 'searching'
  details = null
  apps = []
  appsLoaded = false
  job = null
  queue = []
  launching = null
  removing = new Set()
  isShowingSettings = false
  isShowingHelp = false
  /** What the TV last did when knocked on. Only checked while help is open. */
  answer = null
  arts = new Map()
  started = Date.now()
  hasTried = false
  tv = null

  /** `discovery` needs `tvs`, `start` and `stop`. `updates` is what `Updates` takes. */
  constructor({ folder, scanner, discovery, trash, updates, onFinish = () => {}, retry = 1500 }) {
    super()
    Object.assign(this, { folder, discovery, trash, onFinish, retry })
    fs.mkdirSync(path.join(folder, 'apps'), { recursive: true })
    this.store = { addresses: [], known: [], homes: {}, ...this.readJSON('settings.json') }
    this.protection = new Protection(scanner, () => this.changed())
    this.updates = new Updates({ ...updates, folder: path.join(folder, 'updates'), isAutomatic: !this.store.manualUpdates, onChange: () => this.changed() })
    // First-run questions, before there's any TV to talk about.
    this.guide = this.store.tv || this.store.known.length || this.store.welcomed ? null : 'welcome'
    for (const name of fs.readdirSync(folder)) if (name.startsWith('incoming-')) fs.rmSync(path.join(folder, name), { recursive: true, force: true })
  }

  // Storage

  readJSON(name) { try { return JSON.parse(fs.readFileSync(path.join(this.folder, name), 'utf8')) } catch { return null } }
  writeJSON(name, value) { try { fs.writeFileSync(path.join(this.folder, name), JSON.stringify(value)) } catch {} }
  save(changes) { Object.assign(this.store, changes); this.writeJSON('settings.json', this.store); this.changed() }

  get key() {
    const file = path.join(this.folder, 'key.pem')
    if (!fs.existsSync(file)) fs.writeFileSync(file, newKey(), { mode: 0o600 })
    return fs.readFileSync(file, 'utf8')
  }

  // What the window sees

  changed() {
    this.pendingChange ??= setTimeout(() => { this.pendingChange = null; this.emit('change', this.view) }, 16)
  }

  /** Artwork is big, so it's sent once and then referred to by name. */
  art(info) {
    if (!info?.art) return null
    const id = digest(info.art.src).slice(0, 16)
    if (!this.arts.has(id)) { this.arts.set(id, info.art); this.emit('art', { id, ...info.art }) }
    return id
  }

  get tvs() {
    const { store } = this, list = []
    for (const tv of this.discovery.tvs) {
      const place = { port: 5555, ...tv }, address = addressOf(place)
      // Whoever was chosen by address stays known by it.
      list.push({ ...place, address, id: store.tv === address && store.addresses.includes(address) ? address : tv.id })
    }
    for (const id of store.addresses) {
      const place = parseAddress(id), address = place && addressOf(place)
      if (place && !list.some(tv => tv.address === address)) list.push({ id, name: id, kind: 'unknown', address, ...place })
    }
    // Any device can use any name, so ones with the same name stay apart, and the one that was chosen keeps it.
    const isHome = tv => this.home(tv.id) === tv.address, taken = new Set()
    return list.sort((a, b) => isHome(b) - isHome(a)).map(tv => {
      const other = `${tv.id} (${tv.address})`
      if (!isHome(tv) && (taken.has(tv.id) || this.home(other))) return { ...tv, id: other, name: `${tv.name} (${tv.address})` }
      taken.add(tv.id)
      return tv
    })
  }

  /** Where a TV was when it was chosen. */
  home(id) { return Object.hasOwn(this.store.homes, id) ? this.store.homes[id] : this.store.addresses.includes(id) ? id : null }
  setHome({ id, address }) { this.save({ homes: { ...this.store.homes, [id]: address } }) }

  get selected() { return this.tvs.find(tv => tv.id === this.store.tv) }
  /**
   * The new address, if the chosen TV shows up somewhere else. A name proves nothing: another device could borrow it
   * and use Toss's approval to get into the real TV. So Toss stays away until the person says it's theirs.
   */
  get moved() {
    const { selected } = this, home = selected && this.home(selected.id)
    return home && home !== selected.address ? selected.address : null
  }
  get kind() {
    // Fire TV models all start with AFT.
    if (this.details?.model.startsWith('AFT')) return 'fire'
    return this.selected?.kind ?? 'unknown'
  }

  /** Where the person is on the way to their first connected TV, out of three. Null once they've been there. */
  get setupStep() {
    if (this.store.known.length || this.job || this.isShowingSettings || this.isShowingHelp || this.guide === 'welcome') return null
    if (this.guide === 'debugging') return 1
    return { setup: 1, searching: 2, choose: 2, connecting: 2, approve: 3 }[this.link] ?? null
  }

  get view() {
    const { job, store } = this
    const app = a => ({ package: a.package, name: a.info?.label ?? a.package, art: this.art(a.info), isRemoving: this.removing.has(a.package) })
    return {
      link: this.link,
      tvs: this.tvs.map(({ id, name }) => ({ id, name })),
      tv: store.tv ? { id: store.tv, name: this.selected?.name ?? store.tv, kind: this.kind, moved: this.moved } : null,
      apps: this.apps.map(app),
      appsLoaded: this.appsLoaded,
      launching: this.launching && app(this.launching),
      job: job && {
        id: job.id, name: job.info?.label ?? titleOf(job.file), art: this.art(job.info), hasInfo: !!job.info, origin: job.origin,
        step: job.step, sent: job.sent, total: job.total, problem: job.problem, package: job.info?.package,
        isForTV: job.info?.isForTV ?? true,
      },
      waiting: this.queue.length,
      next: this.queue[0] ? titleOf(this.queue[0].file) : null,
      isShowingSettings: this.isShowingSettings,
      help: this.isShowingHelp ? checkup({ online: isOnline(), link: this.link, answer: this.answer, kind: this.kind === 'unknown' ? store.kind : this.kind }) : null,
      guide: this.guide,
      setupStep: this.setupStep,
      likelyKind: store.kind ?? 'fire',
      updates: this.updates.view,
      protection: this.protection.view,
      openAfterInstall: !!store.openAfterInstall,
      appearance: store.appearance ?? 'system',
    }
  }

  // Connecting

  start() {
    if (this.store.scan) this.protection.start()
    this.updates.start()
    this.discovery.start()
    this.isRunning = true
    this.loop = this.keepConnected()
  }

  async stop() {
    this.isRunning = false
    this.discovery.stop()
    clearInterval(this.knocking)
    clearInterval(this.updates.timer)
    this.job?.controller.abort()
    this.connecting?.abort()
    this.protection.controller?.abort()
    this.tv?.adb.close()
    this.wake?.()
    await this.loop
  }

  async keepConnected() {
    while (this.isRunning) {
      if (!this.tv) await this.tryConnecting()
      else if (Date.now() - this.lastSeen > 10_000 && (!this.isBusy || this.job.step === 'clean')) await this.checkAlive()
      this.refreshLink()
      await Promise.race([wait(this.retry), new Promise(resolve => { this.wake = resolve })])
    }
  }

  /** A TV that's switched off doesn't say goodbye, so ask now and then. */
  async checkAlive() {
    const { tv } = this
    try { await tv.adb.run('echo', 4000); this.lastSeen = Date.now() } catch { tv.adb.close() }
  }

  async tryConnecting() {
    const target = this.selected
    if (!target || this.moved) return
    const controller = this.connecting = new AbortController()
    try {
      const adb = await AdbConnection.connect({
        host: target.host, port: target.port, key: this.key, name: 'toss@windows', timeout: 4000, signal: controller.signal,
        onApproval: () => { if (this.store.tv === target.id) { this.isApproving = true; this.refreshLink() } },
      })
      const tv = new TV(adb)
      adb.onClose = () => { if (this.tv === tv) { this.tv = null; this.refreshLink(); this.wake?.() } }
      const details = await tv.details().catch(error => { adb.close(); throw error })
      if (this.store.tv !== target.id || !this.isRunning) return adb.close()
      this.isApproving = false
      this.tv = tv
      this.details = details
      this.lastSeen = Date.now()
      if (!this.store.known.includes(target.id)) this.save({ known: [...this.store.known, target.id] })
      if (!this.home(target.id)) this.setHome(target)
      this.setLink('ready')
      this.loadApps()
      this.startNext()
    } catch {} finally {
      this.isApproving = false
      if (this.store.tv === target.id) this.hasTried = true
    }
  }

  refreshLink() {
    const { tv, known } = this.store
    if (this.tv) return this.setLink('ready')
    if (this.isApproving) return this.setLink('approve')
    if (!this.selected) {
      // Gives the TV used last time a moment to show up before offering others.
      const isAwaiting = tv && Date.now() - this.started < 6000
      if (tv && known.includes(tv) && !isAwaiting) return this.setLink('asleep')
      return this.setLink(!this.tvs.length || isAwaiting ? 'searching' : 'choose')
    }
    if (this.moved) return this.setLink('moved')
    this.setLink(!this.hasTried ? 'connecting' : known.includes(tv) ? 'asleep' : 'setup')
  }

  setLink(link) { this.link = link; this.changed() }

  disconnect() {
    this.job?.controller.abort()
    this.connecting?.abort()
    const { tv } = this
    Object.assign(this, { tv: null, details: null, apps: [], appsLoaded: false, job: null, launching: null, hasTried: false, isApproving: false })
    tv?.adb.close()
  }

  select(id) {
    this.finishGuide()
    const place = this.tvs.find(tv => tv.id === id)
    if (id === this.store.tv || !place) return
    this.disconnect()
    this.save({ tv: id })
    if (!this.home(id) && !this.store.known.includes(id)) this.setHome(place)
    this.setLink('connecting')
    this.wake?.()
  }

  /** The person says the TV really is at this new address. */
  confirmMove(address) {
    if (!address || address !== this.moved) return
    this.hasTried = false
    this.setHome(this.selected)
    this.refreshLink()
    this.wake?.()
  }

  add(text) {
    const place = parseAddress(text)
    if (!place) return false
    const found = this.tvs.find(tv => tv.host === place.host && tv.port === place.port)
    if (found) { this.select(found.id); return true }
    const id = place.port === 5555 ? place.host : `${place.host}:${place.port}`
    this.save({ addresses: [...this.store.addresses, id] })
    this.select(id)
    return true
  }

  forget() {
    const { tv, known, addresses, homes: { [tv]: _, ...homes } } = this.store
    this.disconnect()
    this.isShowingSettings = false
    this.save({ tv: null, known: known.filter(id => id !== tv), addresses: addresses.filter(id => id !== tv), homes })
    this.refreshLink()
  }

  // Setting up

  chooseKind(kind) {
    if (kind !== 'fire' && kind !== 'android') return
    this.guide = 'debugging'
    this.save({ kind })
  }
  finishGuide() {
    if (!this.guide) return
    this.guide = null
    this.save({ welcomed: true })
  }

  // Help

  showHelp(isShown) {
    clearInterval(this.knocking)
    Object.assign(this, { isShowingHelp: isShown, answer: null })
    if (isShown) {
      this.isShowingSettings = false
      const ask = async () => {
        const target = this.selected
        const answer = target && !this.moved ? await knock(target.host, target.port) : null
        if (this.isShowingHelp && this.selected?.id === target?.id) { this.answer = answer; this.changed() }
      }
      ask()
      this.knocking = setInterval(ask, 2500)
    }
    this.changed()
  }

  // Installing

  get isBusy() { return !!this.job && !['done', 'failed'].includes(this.job.step) }

  install(files, origin = null) {
    const apps = files.filter(isApp)
    if (!apps.length) {
      if (files[0] && !this.isBusy) this.fail(files[0], notAnApp())
      return
    }
    this.queue.push(...apps.map(file => ({ file, origin })))
    this.isShowingSettings = false
    this.showHelp(false)
    this.startNext()
  }

  newJob(file, more) { return { id: randomUUID(), file, controller: new AbortController(), step: 'reading', sent: 0, total: 0, ...more } }
  fail(file, problem) { this.job = this.newJob(file, { step: 'failed', problem }); this.changed() }

  startNext() {
    if (!this.tv || this.isBusy || !this.queue.length) return
    const job = this.job = this.newJob(...(({ file, ...more }) => [file, more])(this.queue.shift()))
    this.changed()
    this.perform(job, this.tv, this.details)
  }

  async perform(job, tv, details) {
    const { signal } = job.controller
    const update = changes => { if (this.job === job) { Object.assign(job, changes); this.changed() } }
    const incoming = path.join(this.folder, `incoming-${randomUUID()}`)
    const isScanning = this.protection.isOn
    let app, { file } = job
    try {
      if (isScanning) {
        // What's scanned has to be what's installed, so nothing else gets to touch it in between.
        fs.mkdirSync(incoming, { mode: 0o700 })
        file = path.join(incoming, path.basename(job.file))
        await fs.promises.copyFile(job.file, file, fs.constants.COPYFILE_FICLONE)
      }
      app = await openPackage(file, { folder: isScanning ? incoming : undefined, signal })
      update({ info: app.info })
      const fitted = fit(app, details), sum = isScanning ? await fingerprint(fitted) : null
      if (sum && sum !== job.approved) {
        update({ step: 'scanning', scanned: sum })
        const { threat } = await this.protection.check(fitted, sum, signal)
        if (signal.aborted) throw new Error('ABORTED')
        if (threat) return update({ step: 'failed', problem: infected(threat) })
        this.onFinish()
        return update({ step: 'clean' })
      }
      if (signal.aborted) throw new Error('ABORTED')
      await tv.install(fitted, details.sdk, { signal, onStep: ({ kind, ...step }) => update({ step: kind, ...step }) })
      this.lastSeen = Date.now()
      if (this.job !== job) return
      update({ step: 'done' })
      this.onFinish()
      await this.loadApps(app.info)
      if (this.job !== job) return
      if (this.queue.length) await wait(1200)
      else if (this.store.openAfterInstall) this.open(app.info.package)
    } catch (error) {
      if (this.job !== job) return
      if (signal.aborted) { this.job = null; this.changed() }
      else return update({ step: 'failed', problem: problem(error, { file: job.file, app: app?.info, tv: details }) })
    } finally {
      await app?.close()
      await fs.promises.rm(incoming, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
    }
    this.startNext()
  }

  cancel() {
    this.job?.controller.abort()
    if (this.job?.step === 'clean') this.dismiss()
  }

  dismiss() {
    if (this.isBusy && this.job.step !== 'clean') return
    this.job = null
    this.changed()
    this.startNext()
  }

  again(file, more) {
    this.job = null
    this.queue.unshift({ file, origin: null, ...more })
    this.changed()
    this.startNext()
  }

  /** Installs after a scan, whatever it found. */
  proceed() {
    const { job, tv } = this
    if (job?.step !== 'clean' && !job?.problem?.canContinue) return
    // Only for exactly what was scanned. If the file has changed since, it's scanned again.
    const approved = job.scanned
    if (!tv) return this.again(job.file, { approved })
    Object.assign(job, { approved, step: 'reading', problem: null })
    this.changed()
    this.perform(job, tv, this.details)
  }

  async fix() {
    const { job, tv } = this
    switch (job?.problem?.fix) {
      case 'retry': return this.again(job.file, { approved: job.approved })
      case 'trash': await this.trash(job.file); return this.dismiss()
      case 'replace':
        if (!tv) return
        await tv.remove(job.info.package).catch(() => {})
        if (this.job === job) this.again(job.file, { approved: job.approved })
    }
  }

  // Settings

  showSettings(isShown) { this.showHelp(false); this.isShowingSettings = isShown; this.changed() }
  setAutomaticUpdates(isOn) { this.save({ manualUpdates: !isOn }); this.updates.setAutomatic(isOn) }
  setScan(isOn) {
    if (isOn === this.protection.isOn) return
    this.save({ scan: isOn })
    isOn ? this.protection.setUp() : this.protection.stop()
  }
  retryScanSetup() { if (this.protection.state === 'failed') this.protection.setUp() }
  setOpenAfterInstall(isOn) { this.save({ openAfterInstall: isOn }) }
  setAppearance(appearance) { this.save({ appearance }) }

  // Apps on the TV

  /** Names and artwork by install path, which Android changes on every update. */
  cached(app) { return this.readJSON(`apps/${digest(app.path)}.json`) }
  cache(app, info) { this.writeJSON(`apps/${digest(app.path)}.json`, info) }

  async loadApps(justInstalled) {
    const { tv } = this
    try {
      const list = await tv.apps()
      if (this.tv !== tv) return
      const order = this.apps.map(a => a.package)
      for (const app of list) {
        if (app.package === justInstalled?.package) this.cache(app, app.info = justInstalled)
        else app.info = this.apps.find(a => a.path === app.path)?.info ?? this.cached(app)
      }
      // New apps go first; everything else keeps its place.
      const rank = app => app.package === justInstalled?.package ? -1 : order.indexOf(app.package) + 1 || order.length + 1
      const name = app => app.info?.label ?? app.package
      this.apps = list.sort((a, b) => rank(a) - rank(b) || name(a).localeCompare(name(b)))
      this.appsLoaded = true
      this.changed()
      for (const app of list) {
        if (app.info) continue
        const info = await tv.info(app).catch(() => null)
        if (this.tv !== tv) return
        if (info) { this.cache(app, app.info = info); this.changed() }
      }
    } catch {}
  }

  async open(id) {
    const { tv, job } = this
    // Right after installing, the list may not have caught up yet.
    const app = this.apps.find(a => a.package === id) ?? (job?.info?.package === id ? { package: id, path: job.file, info: job.info } : null)
    if (!tv || !app) return
    const launch = this.launch = {}
    if (!this.isBusy) this.job = null
    this.isShowingSettings = false
    this.showHelp(false)
    this.launching = app
    this.changed()
    try { await tv.open(id); await wait(2200) } catch {
      if (this.launch === launch && !this.job) {
        this.fail(app.path, { title: `Couldn’t open ${app.info?.label ?? id}`, detail: 'Open it from your TV instead.' })
      }
    }
    if (this.launch !== launch) return
    this.launching = null
    this.changed()
    this.startNext()
  }

  async remove(id) {
    const { tv } = this, app = this.apps.find(a => a.package === id)
    if (!tv || !app || this.removing.has(id)) return
    this.removing.add(id)
    this.changed()
    try {
      await tv.remove(id)
      this.apps = this.apps.filter(a => a.package !== id)
      if (this.job?.info?.package === id) this.dismiss()
    } catch {
      if (!this.isBusy) this.fail(app.path, { title: `Couldn’t remove ${app.info?.label ?? id}`, detail: 'Remove it in your TV’s settings.' })
    }
    this.removing.delete(id)
    this.changed()
  }
}
