'use strict'
const { call } = window.toss
const $ = id => document.getElementById(id)
const calm = matchMedia('(prefers-reduced-motion: reduce)')
const arts = new Map()
let view = null, isHovering = false

/** Makes an element: h('button.main', { onclick }, 'Label', child) */
function h(tag, props = {}, ...children) {
  const [name, ...classes] = tag.split('.')
  const el = document.createElement(name)
  el.className = classes.join(' ')
  for (const [key, value] of Object.entries(props)) key in el ? el[key] = value : el.setAttribute(key, value)
  el.append(...children.filter(c => c != null && c !== false))
  return el
}
const text = (el, value) => { if (el.textContent !== value) el.textContent = value }
const button = (label, onclick, kind = '') => h(`button.button${kind}`, { type: 'button', onclick }, label)
const spinner = () => h('div.spinner', { role: 'img', 'aria-label': 'Waiting' })
const svg = path => { const el = document.createElement('div'); el.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`; return el.firstChild }
const size = bytes => {
  const [value, unit] = bytes >= 1e9 ? [bytes / 1e9, 'gigabyte'] : bytes >= 1e6 ? [bytes / 1e6, 'megabyte'] : [bytes / 1e3, 'kilobyte']
  return value.toLocaleString(undefined, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: unit === 'kilobyte' ? 0 : 1, minimumFractionDigits: unit === 'kilobyte' ? 0 : 1 })
}
const percent = value => value.toLocaleString(undefined, { style: 'percent' })
function ago(time) {
  const minutes = Math.round((time - Date.now()) / 60_000), format = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
  return minutes > -1 ? 'just now' : minutes > -60 ? format.format(minutes, 'minute') : minutes > -1440 ? format.format(Math.round(minutes / 60), 'hour') : format.format(Math.round(minutes / 1440), 'day')
}

// Artwork

/** The app's strongest color. Votes by hue, then averages only the winner, so two-color icons don't blend into mud. */
async function tintOf(src) {
  const image = new Image()
  image.src = src
  await image.decode()
  const canvas = new OffscreenCanvas(24, 24), context = canvas.getContext('2d')
  context.drawImage(image, 0, 0, 24, 24)
  const { data } = context.getImageData(0, 0, 24, 24)
  const votes = Array.from({ length: 12 }, () => ({ weight: 0, sum: [0, 0, 0] }))
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue
    const [r, g, b] = [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255]
    const high = Math.max(r, g, b), chroma = high - Math.min(r, g, b)
    const sector = !chroma ? 0 : high === r ? (g - b) / chroma + 6 : high === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4
    const vote = votes[Math.round(sector * 2) % 12], weight = chroma * chroma + .0005
    vote.weight += weight
    ;[r, g, b].forEach((c, n) => { vote.sum[n] += c * weight })
  }
  const best = votes.reduce((a, b) => b.weight > a.weight ? b : a)
  if (!best.weight) return null
  const color = best.sum.map(c => c / best.weight), top = Math.max(...color, .01)
  return color.map(c => Math.min(1, c / top * Math.max(top, .8)) * 255)
}
const rgb = (color, mix = 1) => `rgb(${color.map(c => Math.round(c * mix)).join(' ')})`

/** An app as the TV's home screen shows it: its banner, or its icon on its own color. */
function drawArt(el, id, name) {
  if (el.dataset.art === String(id)) return
  el.dataset.art = id
  const art = arts.get(id)
  el.classList.toggle('icon', !!art && !art.isBanner)
  el.style.backgroundColor = art?.tint && !art.isBanner ? rgb(art.tint, .55) : ''
  el.querySelector('img, b')?.remove()
  el.prepend(art ? h('img', { src: art.src, alt: '', draggable: false }) : h('b', {}, [...name][0]?.toUpperCase() ?? ''))
}

// What's on the TV

function headline(title, detail) {
  const h1 = h('h1', {}, title), p = h('p.detail', { hidden: !detail }, detail ?? '')
  const el = h('div', {}, h1, p)
  el.set = (title, detail) => { text(h1, title); text(p, detail ?? ''); p.hidden = !detail }
  return el
}
const scrubber = label => {
  const fill = h('i'), el = h('div.scrubber', { role: 'progressbar', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100 }, fill)
  // Null while there's nothing to measure.
  el.set = (value, isWorking = false) => {
    el.classList.toggle('unknown', value === null)
    fill.style.transform = value === null ? '' : `translateX(${(value - 1) * 100}%)`
    value === null ? el.removeAttribute('aria-valuenow') : el.setAttribute('aria-valuenow', Math.round(value * 100))
    el.classList.toggle('working', isWorking)
  }
  el.set(0)
  return el
}
const page = (...children) => ({ el: h('section.page', {}, ...children), update() {} })
const waiting = (title, detail) => () => page(h('div.row.wide', {}, headline(title, detail()), spinner()))
const askHelp = () => call('showHelp', true)
const helpable = (title, detail) => () => page(headline(title, detail()), h('div.row', {}, button('Not working?', askHelp), spinner()))

const links = {
  searching: () => page(headline('Looking for your TV', 'Turn it on and use the same Wi-Fi as this PC.'), h('div.row', {}, button('Enter address', askAddress), button('Not working?', askHelp), spinner())),
  choose: () => {
    const list = h('div.stack'), made = page(headline('Choose your TV'), list, h('button.link.underlined', { type: 'button', onclick: askHelp }, 'Not listed?'))
    made.update = () => {
      const names = view.tvs.slice(0, 4), key = JSON.stringify(names)
      if (list.dataset.key === key) return
      list.dataset.key = key
      list.replaceChildren(...names.map(tv => button(tv.name, () => call('select', tv.id))))
    }
    return made
  },
  connecting: waiting('Connecting', () => view.tv?.name),
  asleep: helpable('Turn on your TV', () => `${view.tv?.name} isn’t answering. If it’s on, check debugging is too.`),
  approve: helpable('Check your TV', () => `Tick Always allow, then choose ${view.tv?.kind === 'fire' ? 'OK' : 'Allow'}.`),
  moved: () => {
    const head = headline('Did your TV move?'), made = page(head, h('div.row', {}, button('Connect', () => call('confirmMove', view.tv?.moved), '.main'), button('Not working?', askHelp)))
    made.update = () => head.set('Did your TV move?', `${view.tv?.name} is now at ${view.tv?.moved}. Check that address in your TV’s network settings.`)
    return made
  },
  setup: setupPage,
  ready: () => page(headline('Drop an app', 'APK, XAPK, APKS or APKM'), button('Choose file', () => call('chooseFiles'), '.main')),
}

const STEPS = {
  fire: [['Open ', 'Settings, My Fire TV, About'], ['Press ', 'your TV’s name', ' 7 times'], ['Go back to ', 'Developer options'], ['Turn on ', 'ADB debugging']],
  android: [['Open ', 'Settings, System, About'], ['Press ', 'Android TV OS build', ' 7 times'], ['Go back to ', 'Developer options'], ['Turn on ', 'USB debugging']],
}
function setupPage() {
  const isGuide = view.guide === 'debugging', kind = view.tv?.kind ?? 'unknown'
  let isFire = (kind === 'unknown' ? view.likelyKind : kind) !== 'android'
  const list = h('ol.steps'), note = h('span.detail'), swap = h('button.link.underlined', { type: 'button', onclick: () => { isFire = !isFire; draw() } })
  const draw = () => {
    list.replaceChildren(...STEPS[isFire ? 'fire' : 'android'].map(([before, strong, after = '']) => h('li', {}, h('div', {}, before, h('b', {}, strong), after))))
    text(swap, isFire ? 'Not a Fire TV?' : 'Have a Fire TV?')
  }
  draw()
  const made = page(headline('Turn on debugging', 'Do this once, on your TV.'), list,
    h('div.row.wide', {}, isGuide ? button('Find my TV', () => call('finishGuide'), '.main') : note, h('div.spring'), swap,
      !isGuide && h('button.link.underlined', { type: 'button', onclick: askHelp }, 'Not working?'), !isGuide && spinner()))
  made.update = () => {
    swap.hidden = (view.tv?.kind ?? 'unknown') !== 'unknown'
    text(note, view.next ? `${view.next} installs once you’re connected.` : 'Toss connects by itself after this.')
  }
  return made
}

const isBusy = () => !!view.job && !['done', 'failed'].includes(view.job.step)
function fraction({ step, sent, total }, { state, progress, scan }) {
  if (step === 'reading') return null
  if (step === 'scanning') return state === 'settingUp' ? progress : scan
  return step === 'finishing' || step === 'done' ? 1 : total ? sent / total : 0
}
function status({ step, sent, total }) {
  if (step === 'scanning') return { settingUp: `Setting up the scanner, ${percent(view.protection.progress)}`, updating: 'Updating the scanner' }[view.protection.state] ?? 'Checking for malware'
  if (step === 'sending') return `${size(sent)} of ${size(total)}${view.waiting ? `, ${view.waiting} more after this` : ''}`
  return step === 'finishing' ? 'Installing. Your TV may ask you to confirm.' : 'Opening'
}
function workingPage() {
  const head = headline(view.job.name), bar = scrubber('Progress')
  const made = page(h('div.row.wide', {}, head, button('Cancel', () => call('cancel'))), bar)
  made.el.setAttribute('aria-live', 'off')
  made.update = () => {
    const { job, protection } = view
    head.set(job.name, status(job))
    bar.set(fraction(job, protection), job.step === 'finishing')
  }
  return made
}
function donePage() {
  const { job, tv } = view
  const detail = !job.isForTV && tv?.kind !== 'fire' ? 'Made for phones, so your TV may hide it. Open it from here.' : null
  return page(headline(`${job.name} is on your TV`, detail), h('div.row', {}, button('Open on TV', () => call('open', job.package), '.main'), button('Done', () => call('dismiss'))))
}
const cleanPage = () => page(headline('No malware found', `Install ${view.job.name} on your TV?`),
  h('div.row', {}, button('Install', () => call('proceed'), '.main'), button('Cancel', () => call('cancel'))))
function failedPage() {
  const { problem } = view.job, fix = { retry: 'Try again', replace: 'Replace', trash: 'Move to Recycle Bin' }[problem.fix]
  return page(headline(problem.title, problem.detail), h('div.row', {}, fix && button(fix, () => call('fix'), '.main'),
    problem.canContinue && button('Continue anyway', () => call('proceed')),
    button('Dismiss', () => call('dismiss'), fix || problem.canContinue ? '' : '.main')))
}

const welcomePage = () => page(headline('What’s your TV?', 'Setup happens once. Toss shows you how.'), h('div.row', {},
  button('Fire TV', () => call('chooseKind', 'fire'), '.main'), button('Google TV or Android TV', () => call('chooseKind', 'android'), '.main'),
  button('Already set up', () => call('finishGuide'))))

const MARKS = { good: ['M5 13l4.5 4.5L19 7', 'OK'], bad: ['M12 5v8M12 19v.01', 'Needs attention'], unknown: ['M6 12h12', 'Not checked yet'] }
function helpPage() {
  const head = headline(' ', ' '), list = h('ol.steps.checks'), done = button('Done', () => call('showHelp', false)), address = button('Enter address', askAddress, '.main')
  const made = page(head, list, h('div.row.wide', {}, h('div.row', {}, done, address), h('button.link.underlined', { type: 'button', onclick: () => call('report') }, 'Report a problem')))
  made.update = () => {
    const { title, detail, action, steps } = view.help
    head.set(title, detail)
    address.hidden = action !== 'address'
    done.classList.toggle('main', !action)
    const key = JSON.stringify(steps)
    if (list.dataset.key === key) return
    list.dataset.key = key
    list.replaceChildren(...steps.map(({ name, state }) => h(`li.${state}`, { 'aria-label': `${name}: ${MARKS[state][1]}` }, svg(MARKS[state][0]), name)))
  }
  return made
}

function settingsPage() {
  const setting = (title, detail, ...controls) => {
    const name = h('b', {}, title), note = h('span', { hidden: !detail }, detail ?? ''), el = h('div.setting', {}, h('div', {}, name, note), ...controls)
    el.name = name
    el.note = note
    return el
  }
  const toggle = (label, action) => {
    const el = h('button.switch', { type: 'button', role: 'switch', 'aria-label': label, onclick: () => call(action, el.getAttribute('aria-checked') !== 'true') })
    el.set = isOn => el.setAttribute('aria-checked', isOn)
    return el
  }
  const scan = toggle('Scan for malware', 'setScan'), open = toggle('Open after installing', 'setOpenAfterInstall')
  const again = button('Try again', () => call('retryScanSetup')), bar = scrubber('Scanner setup')
  const scanRow = setting('Scan for malware', ' ', again, scan, bar)
  const looks = ['system', 'light', 'dark'].map(name => h('button', { type: 'button', role: 'radio', onclick: () => call('setAppearance', name) }, name[0].toUpperCase() + name.slice(1)))
  const auto = toggle('Update automatically', 'setAutomaticUpdates'), look = button('Check', () => call('checkForUpdates')), restart = button('Restart', () => call('restartToUpdate'), '.main')
  const update = setting('Update automatically', ' ', restart, look, auto)
  const tv = setting('TV', 'Forget it to choose another TV.', button('Forget', () => call('forget')))
  const made = page(
    h('header', {}, headline('Settings'), h('div.spring'), button('Help', askHelp), button('Done', () => call('showSettings', false), '.main')), scanRow,
    setting('Open after installing', 'Starts the app on your TV when it’s ready.', open),
    setting('Appearance', null, h('div.choices', { role: 'radiogroup', 'aria-label': 'Appearance' }, ...looks)), update, tv)
  made.el.classList.add('settings')
  made.el.setAttribute('aria-live', 'off')
  made.update = () => {
    const { state, progress, updatedAt } = view.protection
    scan.set(state !== 'off')
    open.set(view.openAfterInstall)
    again.hidden = state !== 'failed'
    bar.hidden = state !== 'settingUp'
    bar.set(progress)
    text(scanRow.note, {
      off: 'Checks apps on this PC before they install. Downloads 330 MB.', settingUp: `Setting up, ${percent(progress)}`,
      updating: 'Getting the latest definitions', failed: 'Couldn’t set up. Check your connection.', ready: updatedAt ? `On. Definitions checked ${ago(updatedAt)}.` : 'On',
    }[state])
    looks.forEach((el, i) => el.setAttribute('aria-checked', ['system', 'light', 'dark'][i] === view.appearance))
    const { version, ready, isAutomatic, state: news } = view.updates
    auto.set(isAutomatic)
    restart.hidden = !ready
    restart.disabled = isBusy()
    look.hidden = !!ready || (isAutomatic && news !== 'failed')
    text(look, news === 'failed' ? 'Try again' : 'Check')
    text(update.note, {
      checking: `Version ${version}. Checking for a new one.`, downloading: `Version ${version}. Getting the new one.`, current: `Version ${version}. That’s the latest.`,
      ready: `Version ${ready} goes in when you quit.`, failed: `Version ${version}. Couldn’t check for a new one.`,
    }[news] ?? `Version ${version}.`)
    tv.hidden = !view.tv
    text(tv.name, view.tv?.name ?? '')
  }
  return made
}
function launchPage() {
  const art = h('div.art'), made = page(art)
  drawArt(art, view.launching.art, view.launching.name)
  made.el.classList.add('launch')
  made.el.setAttribute('aria-label', `Opening ${view.launching.name}`)
  return made
}

/** Which page to show, and a key that changes when it should be swapped for another. */
function choosePage() {
  const { job, launching, link } = view
  if (isHovering) return ['hover', () => page(headline('Let go to install'))]
  if (view.help) return ['help', helpPage]
  if (view.isShowingSettings) return ['settings', settingsPage]
  if (launching) return [`launch ${launching.package}`, launchPage]
  if (job?.step === 'done') return [`done ${job.id}`, donePage]
  if (job?.step === 'clean') return [`clean ${job.id}`, cleanPage]
  if (job?.step === 'failed') return [`failed ${job.id}`, failedPage]
  if (job) return [`job ${job.id}`, workingPage]
  if (view.guide === 'welcome') return ['welcome', welcomePage]
  if (view.guide) return ['guide', setupPage]
  return [`${link} ${['searching', 'choose', 'ready'].includes(link) ? '' : view.tv?.id}`, links[link]]
}
let current = { key: null }
function drawPage() {
  const [key, make] = choosePage()
  if (key !== current.key) {
    const old = current
    current = { key, ...make() }
    const hadFocus = old.el?.contains(document.activeElement)
    if (old.el) {
      old.el.inert = true
      old.el.classList.add('leaving')
      setTimeout(() => old.el.remove(), 180)
    }
    current.update()
    $('pages').append(current.el)
    // Keyboard users carry on from the new page. Mouse users see no ring.
    if (hadFocus) current.el.querySelector('button')?.focus()
  }
  current.update()
}

// The app's banner, thrown from where it was dropped onto the screen

/** A spring as a CSS easing, so the browser can run it off the main thread. */
function spring(duration, bounce) {
  const damping = 1 - bounce, w = 2 * Math.PI / duration, wd = w * Math.sqrt(1 - damping * damping), total = duration * 1.9, points = []
  for (let i = 0; i <= 48; i++) {
    const t = i / 48 * total
    points.push(+(1 - Math.exp(-damping * w * t) * (Math.cos(wd * t) + damping * w / wd * Math.sin(wd * t))).toFixed(4))
  }
  points[48] = 1
  return { duration: total * 1000, easing: `linear(${points.join(',')})`, fill: 'backwards' }
}
let thrown = null
function drawThrown() {
  const { job } = view
  const isShown = job?.hasInfo && !view.launching && !isHovering && !view.isShowingSettings && !view.help
  if (thrown && thrown.id !== job?.id) {
    const { el } = thrown
    el.classList.add('off')
    setTimeout(() => el.remove(), 260)
    thrown = null
  }
  if (!job?.hasInfo) return
  if (!thrown) {
    const art = h('div.art'), y = h('div.y', {}, art), el = h('div', {}, y)
    drawArt(art, job.art, job.name)
    art.append(h('div.beam'))
    $('thrown').append(el)
    thrown = { id: job.id, el, art }
    if (job.origin && !calm.matches && isShown) {
      const box = el.getBoundingClientRect()
      const dx = job.origin.x - box.x - box.width / 2, dy = job.origin.y - box.y - box.height / 2
      // Separate springs per axis bend the path into an arc.
      el.animate({ transform: [`translateX(${dx}px)`, 'none'] }, spring(.6, .12))
      y.animate({ transform: [`translateY(${dy}px)`, 'none'] }, spring(.5, .28))
      art.animate({ transform: [`scale(1.25) rotate(${Math.max(-9, Math.min(9, dx / 28))}deg)`, 'none'], boxShadow: ['0 18px 48px rgb(0 0 0 / .5)', '0 4px 16px rgb(0 0 0 / .35)'] }, spring(.55, .1))
    } else el.animate({ opacity: [0, 1] }, { duration: 260, easing: 'ease-out' })
  }
  thrown.el.classList.toggle('off', !isShown)
  thrown.art.classList.toggle('scanning', job.step === 'scanning' && view.protection.state !== 'settingUp')
}

// The room

function drawRoom() {
  const { job, launching, link, tv } = view
  const tint = arts.get(launching?.art ?? job?.art)?.tint
  const level = isHovering || launching ? .85 : !job ? (link === 'ready' ? .45 : .28) : job.step === 'failed' ? .2 : job.step === 'done' ? 1 : job.step === 'clean' ? .6 : .25 + .6 * (fraction(job, {}) ?? 0)
  for (const el of document.querySelectorAll('[data-tint]')) el.style.backgroundColor = tint ? rgb(tint) : ''
  document.querySelector('.glow.wide').style.opacity = level * .6
  document.querySelector('.glow.near').style.opacity = level * .75
  document.querySelector('.shelf .light').style.opacity = level
  document.querySelector('.screen .tint').style.opacity = job || isHovering ? .4 : .22
  document.body.classList.toggle('hovering', isHovering)
  $('slot').classList.toggle('off', link !== 'ready' || !!launching || !(isHovering || (!job && !view.isShowingSettings && !view.help)))
  $('update').hidden = !view.updates.ready || isBusy()
  $('update').title = `Version ${view.updates.ready}`
  $('steps').classList.toggle('off', !view.setupStep || isHovering)
  $('steps').setAttribute('aria-label', view.setupStep ? `Step ${view.setupStep} of 3` : '')
  if (view.setupStep) [...$('steps').children].forEach((el, i) => el.classList.toggle('on', i < view.setupStep))
  $('gear').classList.toggle('on', view.isShowingSettings)
  $('gear').setAttribute('aria-pressed', view.isShowingSettings)
  text($('picker-name'), tv?.name ?? 'Choose TV')
  $('picker').setAttribute('aria-label', `TV: ${tv?.name ?? 'none'}, ${link === 'ready' ? 'connected' : 'not connected'}`)
  document.querySelector('.dot').classList.toggle('on', link === 'ready')
}

// Apps on the shelf

const tiles = new Map()
function makeTile(app) {
  const art = h('div.art'), name = h('div.name', {}, app.name)
  const open = h('button.open', { type: 'button', title: 'Open on TV', onclick: () => call('open', app.package) }, art)
  const x = h('button.x', { type: 'button', title: 'Remove', onclick: () => askRemove(view.apps.find(a => a.package === app.package)) }, svg('M6 6l12 12M18 6 6 18'))
  return { el: h('li', {}, open, x, name), art, name, open, x }
}
function drawShelf() {
  const isReady = view.link === 'ready', list = $('tiles'), apps = isReady ? view.apps : []
  $('shelf-title').hidden = !isReady
  $('shelf-note').hidden = !isReady || apps.length > 0
  text($('shelf-note'), view.appsLoaded ? 'Apps you install show up here.' : 'Loading')
  const before = new Map([...tiles].map(([id, tile]) => [id, tile.el.getBoundingClientRect().x])), isFirst = !tiles.size
  const land = { duration: 450, easing: 'cubic-bezier(.34, 1.3, .64, 1)' }
  for (const [id, tile] of tiles) {
    if (apps.some(app => app.package === id)) continue
    tiles.delete(id)
    const { el } = tile, x = el.offsetLeft - list.scrollLeft
    // Leaves the row at once, so the rest can close the gap while it fades.
    Object.assign(el.style, { position: 'absolute', left: `${x}px` })
    el.inert = true
    el.animate({ opacity: 0, transform: calm.matches ? 'none' : 'scale(.92)' }, { duration: 180, easing: 'ease-out', fill: 'forwards' }).finished.then(() => el.remove())
  }
  apps.forEach((app, i) => {
    let tile = tiles.get(app.package)
    const isNew = !tile
    if (isNew) tiles.set(app.package, tile = makeTile(app))
    text(tile.name, app.name)
    drawArt(tile.art, app.art, app.name)
    tile.open.setAttribute('aria-label', `Open ${app.name} on TV`)
    tile.x.setAttribute('aria-label', `Remove ${app.name}`)
    tile.el.classList.toggle('removing', !!app.isRemoving)
    const here = [...list.children].filter(el => !el.inert)[i]
    if (here !== tile.el) list.insertBefore(tile.el, here ?? null)
    if (isNew) tile.el.animate(calm.matches ? { opacity: [0, 1] } : { opacity: [0, 1], transform: [isFirst ? 'translateY(-14px)' : 'translateY(-70px) scale(.92)', 'none'] }, { ...land, delay: isFirst ? Math.min(i, 6) * 35 : 0, fill: 'backwards' })
  })
  if (!calm.matches) for (const [id, x] of before) {
    const el = tiles.get(id)?.el, moved = el && x - el.getBoundingClientRect().x
    if (moved && Math.abs(moved) > 1) el.animate({ transform: [`translateX(${moved}px)`, 'none'] }, land)
  }
}
$('tiles').addEventListener('wheel', event => { if (!event.deltaX) $('tiles').scrollLeft += event.deltaY }, { passive: true })

// Menu and dialogs

$('update').onclick = () => call('restartToUpdate')

$('gear').onclick = () => view && call('showSettings', !view.isShowingSettings)
$('menu').addEventListener('beforetoggle', event => { if (event.newState !== 'open') return; view ? drawMenu() : event.preventDefault() })
$('menu').addEventListener('toggle', event => { if (event.newState === 'open') $('menu').querySelector('button').focus() })
$('menu').addEventListener('keydown', event => {
  const items = [...$('menu').querySelectorAll('button')], step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
  if (step) { event.preventDefault(); items.at((items.indexOf(document.activeElement) + step) % items.length).focus() }
})
function drawMenu() {
  const item = (label, onclick, props = {}) => h('button', { type: 'button', role: 'menuitem', ...props, onclick: () => { $('menu').hidePopover(); onclick() } }, label)
  $('menu').replaceChildren(
    ...view.tvs.map(tv => item(tv.name, () => call('select', tv.id), { role: 'menuitemradio', 'aria-checked': tv.id === view.tv?.id })),
    ...(view.tvs.length ? [h('hr')] : []), item('Enter address', askAddress))
}

function askAddress() {
  const dialog = $('address'), input = dialog.querySelector('input')
  input.value = ''
  text(dialog.querySelector('.error'), '')
  dialog.returnValue = ''
  dialog.showModal()
  input.focus()
}
$('address').querySelector('form').addEventListener('submit', async event => {
  if (event.submitter?.value === 'cancel') return
  event.preventDefault()
  if (await call('addAddress', $('address').querySelector('input').value)) $('address').close()
  else text($('address').querySelector('.error'), 'Enter four numbers, like 192.168.1.20.')
})
function askRemove(app) {
  const dialog = $('remove')
  text(dialog.querySelector('h2'), `Remove ${app.name}?`)
  dialog.returnValue = ''
  dialog.onclose = () => { if (dialog.returnValue === 'ok') call('remove', app.package) }
  dialog.showModal()
}
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !document.querySelector('dialog[open], :popover-open')) {
    if (view?.help) call('showHelp', false)
    else if (view?.isShowingSettings) call('showSettings', false)
  }
  if (event.key === 'F1') askHelp()
  if (event.key === 'o' && event.ctrlKey) call('chooseFiles')
})
// Enter in the address box connects, although Cancel comes first in the form.
$('address').querySelector('input').addEventListener('keydown', event => {
  if (event.key === 'Enter') { event.preventDefault(); $('address').querySelector('.main').click() }
})

// Dropping files

let depth = 0
const hover = isOn => { if (isHovering !== isOn) { isHovering = isOn; draw() } }
const hasFiles = event => event.dataTransfer?.types.includes('Files')
addEventListener('dragenter', event => { event.preventDefault(); if (hasFiles(event) && !document.querySelector('dialog[open]')) { depth++; hover(true) } })
addEventListener('dragleave', event => { if (hasFiles(event) && --depth <= 0) { depth = 0; hover(false) } })
addEventListener('dragover', event => { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = isHovering ? 'copy' : 'none' })
addEventListener('drop', event => {
  event.preventDefault()
  const files = [...event.dataTransfer.files], wasHovering = isHovering
  depth = 0
  hover(false)
  if (wasHovering && files.length) window.toss.installDropped(files, { x: event.clientX, y: event.clientY })
})

function draw() {
  if (!view) return
  drawRoom()
  drawPage()
  drawThrown()
  drawShelf()
}
window.toss.onView(next => { view = next; draw() })
window.toss.onArt(async ({ id, src, isBanner }) => {
  arts.set(id, { src, isBanner })
  try { arts.get(id).tint = await tintOf(src) } catch { return }
  for (const el of document.querySelectorAll(`.art[data-art="${id}"]`)) { delete el.dataset.art; drawArt(el, id, '') }
  draw()
})
call('ready')
