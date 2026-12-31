'use strict'
const $ = id => document.getElementById(id)
const room = $('room'), wall = room.querySelector('.wall'), set = wall.querySelector('.set'), tv = set.querySelector('.tv')
const screen = tv.querySelector('.screen'), slot = tv.querySelector('.slot'), shelf = $('apps')
const calm = matchMedia('(prefers-reduced-motion: reduce)')
const NEUTRAL = '#86afcb'

/** Makes an element: h('a.button', { href }, 'Label', child) */
function h(tag, props = {}, ...children) {
  const [name, ...classes] = tag.split('.')
  const el = Object.assign(document.createElement(name), props)
  el.classList.add(...classes)
  el.append(...children.filter(Boolean))
  return el
}

// Your system first

const system = /Android/.test(navigator.userAgent) ? 'android' : /Windows/.test(navigator.userAgent) ? 'windows'
  : /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints < 2 ? 'mac' : null
const mine = system && document.querySelector(`[data-system=${system}]`)
if (mine) {
  mine.parentElement.prepend(mine)
  const link = mine.querySelector('.button')
  link.classList.add('main')
  $('get').href = link.href
  $('get').textContent = link.textContent
  $('needs').textContent = mine.querySelector('.needs').textContent
}

// What's on the TV

let page = null
/** Swaps the words on the TV. `on` drives everything else in the room through CSS. */
function show(on, next = null) {
  const old = page
  if (old === next && room.dataset.on === on) return
  room.dataset.on = on
  page = next
  if (old && old !== next) {
    old.inert = true
    old.classList.add('leaving')
    setTimeout(() => old.remove(), 180)
  }
  if (next && next !== old) screen.append(next)
}
const words = (kind, title, ...rest) => h(`div.page.new${kind}`, {}, h('p.title', { textContent: title }), ...rest)

/** Lays a new color over the old one and fades it in. */
function light(tint) {
  for (const el of document.querySelectorAll('.lights')) {
    const old = [...el.children], next = h('i')
    next.style.color = tint
    el.append(next)
    setTimeout(() => old.forEach(i => i.remove()), 750)
  }
}

const getToss = () => mine && h('a.button.main', { href: $('get').href, textContent: $('get').textContent, onclick: explain })
/** The download has started, so the TV says what happens next. */
function explain() {
  const done = h('button.button.main', { type: 'button', textContent: 'Done', onclick: () => {
    if (current) return void drop()
    show('idle')
    $('status').textContent = ''
    $('get').focus({ preventScroll: true })
  } })
  const next = mine.querySelector('.first').textContent
  show('note', words(current ? '.note' : '', 'When it’s downloaded', h('p', { textContent: next }), h('p.row', {}, done)))
  $('status').textContent = next
  done.focus({ preventScroll: true })
}
if (mine) $('get').addEventListener('click', explain)

// Flying. While held, an app follows the pointer exactly. Once let go, springs take over at the speed it was moving.

const apps = [...shelf.children].map(li => {
  const img = li.querySelector('img'), name = li.textContent.trim()
  const button = h('button.app', { type: 'button', ariaPressed: 'false' }, h('span.place', {}, img), h('span', { textContent: name }))
  li.replaceChildren(button)
  return { ...li.dataset, name, button, img, src: img.getAttribute('src') }
})
const flights = new Set()
let current = null, lastFrame = 0, geo

/** Where something sits in the room, ignoring any transform it has right now. */
function centerOf(el) {
  let x = el.offsetWidth / 2, y = el.offsetHeight / 2
  for (let n = el; n && n !== room; n = n.offsetParent) { x += n.offsetLeft; y += n.offsetTop }
  return { x, y, w: el.offsetWidth }
}
function measure() {
  const s = centerOf(slot), t = centerOf(tv)
  geo = { slot: s, floor: t.y + tv.offsetHeight / 2, full: { x: t.x, y: t.y, s: screen.offsetWidth / s.w } }
}
function homeOf(app) {
  const { x, y, w } = centerOf(app.img.parentElement)
  return { x: x - shelf.scrollLeft, y, s: w / geo.slot.w }
}

const clamp = (value, limit) => Math.max(-limit, Math.min(limit, value))
/** One step of a damped spring. `state[key]` moves to `to`, `state.v[key]` is its speed. */
function pull(state, key, to, stiffness, damping, dt) {
  state.v[key] += (stiffness * (to - state[key]) - 2 * damping * Math.sqrt(stiffness) * state.v[key]) * dt
  state[key] += state.v[key] * dt
}

function launch(app, from) {
  const el = h('div.flyer', { ariaHidden: 'true' }, h('img', { src: app.src, draggable: false, alt: '' }))
  const flight = { app, el, x: from.x, y: from.y, s: from.s, turn: 0, lean: 0, v: { x: 0, y: 0, s: 0, turn: 0, lean: 0 }, to: null, held: null }
  el.style.width = `${geo.slot.w}px`
  el.style.height = `${geo.slot.w * 9 / 16}px`
  room.append(el)
  app.button.classList.add('away')
  grabbable(el, () => flight, 0)
  if (!flights.size) { lastFrame = performance.now(); requestAnimationFrame(frame) }
  flights.add(flight)
  draw(flight)
  return flight
}
function draw({ el, x, y, s, turn, lean }) {
  el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%) perspective(900px) rotateX(${lean}deg) rotate(${turn}deg) scale(${s})`
}

function frame(now) {
  const time = Math.min(.034, (now - lastFrame) / 1000), steps = Math.max(1, Math.ceil(time * 240)), dt = time / steps
  lastFrame = now
  for (const f of flights) {
    if (f.held) {
      // Swings behind the pointer, and grows into a TV tile on the way up.
      const { px, py, grab } = f.held, home = homeOf(f.app)
      const speed = { x: (px - f.held.lx) / (time || .016), y: (py - f.held.ly) / (time || .016) }
      f.held.lx = px
      f.held.ly = py
      const risen = Math.max(0, Math.min(1, (home.y - f.y) / (home.y - geo.slot.y)))
      for (let i = 0; i < steps; i++) {
        pull(f, 's', home.s * 1.14 + (1 - home.s * 1.14) * risen, 260, .85, dt)
        pull(f, 'turn', clamp(speed.x * .014, 16), 130, .55, dt)
        pull(f, 'lean', clamp(-speed.y * .012, 22), 130, .6, dt)
      }
      f.x = px - grab.x * f.s
      f.y = py - grab.y * f.s
    } else {
      const to = f.to === 'tv' ? { ...geo.slot, s: 1 } : homeOf(f.app)
      for (let i = 0; i < steps; i++) {
        pull(f, 'x', to.x, 170, .9, dt)
        pull(f, 'y', to.y, 210, .8, dt)
        pull(f, 's', to.s, 220, .95, dt)
        pull(f, 'turn', 0, 120, .5, dt)
        pull(f, 'lean', 0, 120, .55, dt)
      }
      const left = Math.hypot(to.x - f.x, to.y - f.y), speed = Math.hypot(f.v.x, f.v.y)
      if (f.to === 'tv' && !f.landed && left < geo.slot.w * .07) land(f, speed)
      if (left < .4 && speed < 12 && Math.abs(f.v.s) < .02 && Math.abs(f.turn) < .1) {
        if (f.to === 'home') put(f)
        else Object.assign(f, { x: to.x, y: to.y, s: 1, turn: 0, lean: 0 })
      }
    }
    draw(f)
  }
  if (flights.size) requestAnimationFrame(frame)
}
/** Back on the shelf. */
function put(f) {
  flights.delete(f)
  f.el.remove()
  if (current?.app !== f.app) f.app.button.classList.remove('away')
}

function goHome(f, v = { x: 0, y: 0 }) {
  f.to = 'home'
  f.landed = false
  f.held = null
  Object.assign(f.v, { x: clamp(v.x, 3000), y: clamp(v.y, 3000) })
  f.el.classList.remove('held')
  if (calm.matches) put(f)
}
function goTv(f, v) {
  f.to = 'tv'
  f.landed = false
  f.held = null
  Object.assign(f.v, { x: clamp(v.x, 3000), y: clamp(v.y, 3600), s: f.v.s + 1.4, turn: f.v.turn + clamp((geo.slot.x - f.x) * .25 + v.x * .05, 150) })
  f.el.classList.remove('held')
  if (current && current.app !== f.app) drop(true)
  show('aim', words('', ''))
  current = { app: f.app, flight: f }
  for (const app of apps) app.button.ariaPressed = app === f.app
  if (!calm.matches) return
  Object.assign(f, { ...geo.slot, s: 1, turn: 0, lean: 0, v: { x: 0, y: 0, s: 0, turn: 0, lean: 0 } })
  f.el.animate({ opacity: [0, 1] }, 250)
}

/** Takes the app off the TV and lets it fall back to the shelf. Returns its flight, so it can be caught. */
function drop(isReplaced = false) {
  const { app, flight, splash, bar } = current
  current = null
  bar?.cancel()
  app.button.ariaPressed = 'false'
  const hadFocus = page?.contains(document.activeElement)
  if (isReplaced) show('aim', words('', ''))
  else {
    show('idle')
    light(NEUTRAL)
  }
  $('status').textContent = ''
  if (hadFocus) app.button.focus({ preventScroll: true })
  const f = flight ?? launch(app, geo.full)
  splash?.remove()
  goHome(f)
  return f
}

/** The app reaches the screen: the TV takes the knock, then the room takes the color. */
function land(f, speed) {
  f.landed = true
  if (!calm.matches) knock(Math.min(2.6, .7 + speed / 900), clamp(f.v.x / 1400, .5))
  navigator.vibrate?.(10)
  light(f.app.tint)
  const total = +f.app.size, fill = h('i'), sent = h('p')
  const bar = fill.animate({ transform: ['scaleX(0)', 'scaleX(1)'] }, { duration: 1150, easing: 'cubic-bezier(.45, .1, .4, 1)', fill: 'both' })
  current.bar = bar
  show('job', words('', f.app.name, sent, h('div.scrubber', {}, fill)))
  const count = () => {
    sent.textContent = `${(total * (bar.effect.getComputedTiming().progress ?? 0)).toFixed(1)} MB of ${total.toFixed(1)} MB`
    if (bar.playState === 'running') requestAnimationFrame(count)
  }
  count()
  bar.finished.then(() => open(f), () => {})
}
function knock(degrees, side) {
  // Landscape has the words on the screen, so they lean with it.
  const el = getComputedStyle(tv.nextElementSibling).position === 'absolute' ? set : tv, frames = []
  for (let i = 0; i <= 30; i++) {
    const t = i / 30, swing = Math.exp(-4.6 * t) * Math.sin(t * 15) * (1 - t)
    frames.push({ transform: `perspective(1400px) rotateX(${(degrees * 1.6 * swing).toFixed(3)}deg) rotate(${(side * swing).toFixed(3)}deg)` })
  }
  el.style.transformOrigin = '50% 100%'
  el.animate(frames, 750)
}

/** The app opens: its tile grows to fill the screen. */
async function open(f) {
  const { app } = f, splash = h('img.splash', { src: app.src, alt: '', draggable: false })
  await splash.decode().catch(() => {})
  if (current?.flight !== f || f.held || f.to !== 'tv') return
  slot.after(splash)
  if (calm.matches) splash.animate({ opacity: [0, 1] }, 250)
  else {
    const scale = slot.offsetWidth / screen.offsetWidth, corner = parseFloat(getComputedStyle(slot).borderRadius) / scale
    splash.animate({
      transform: [`translate(${slot.offsetLeft}px, ${slot.offsetTop}px) scale(${scale})`, 'none'], clipPath: [`inset(0 round ${corner}px)`, 'inset(0 round 0px)'],
    }, { duration: 640, easing: 'cubic-bezier(.32, .72, 0, 1)' })
  }
  flights.delete(f)
  f.el.remove()
  current = { app, splash }
  if (room.dataset.on !== 'note') show('open', words('.open', `${app.name}\nis on your TV`, h('p.row', {}, getToss(), h('button.button', { type: 'button', textContent: 'Put it back', onclick: () => drop() }))))
  $('status').textContent = `${app.name} is on your TV`
  $('echo').src = app.src
  $('echo-name').textContent = `${app.name}\nis on your TV`
}

// Hands

/** Lets `el` be dragged. `take` gives the flight to hold, once the pointer has moved past `slack`. */
function grabbable(el, take, slack) {
  el.addEventListener('pointerdown', down => {
    if (down.button || !down.isPrimary || (slack && down.target.closest('a, .button'))) return
    const at = event => { const r = room.getBoundingClientRect(); return { x: event.clientX - r.x, y: event.clientY - r.y } }
    const start = at(down), trail = []
    let f = null
    const hold = () => {
      f = take()
      if (!f) return
      f.held = { px: start.x, py: start.y, lx: start.x, ly: start.y, grab: { x: (start.x - f.x) / f.s, y: (start.y - f.y) / f.s } }
      f.el.classList.add('held')
      document.documentElement.classList.add('holding')
      if (current?.app === f.app) {
        // Caught on its way in, or pulled back off the screen.
        current.bar?.cancel()
        current = null
        f.app.button.ariaPressed = 'false'
        light(NEUTRAL)
      }
      aim(f)
    }
    const aim = f => show(f.y < geo.floor ? 'aim' : 'idle', f.y < geo.floor ? (page?.classList.contains('letgo') ? page : words('.letgo', 'Let go to install')) : null)
    const move = event => {
      if (event.pointerId !== down.pointerId) return
      const p = at(event)
      trail.push({ ...p, t: event.timeStamp })
      while (trail.length > 2 && event.timeStamp - trail[0].t > 90) trail.shift()
      if (!f && Math.hypot(p.x - start.x, p.y - start.y) >= slack) hold()
      if (!f) return
      f.held.px = p.x
      f.held.py = p.y
      aim(f)
    }
    const end = event => {
      if (event.pointerId !== down.pointerId) return
      el.removeEventListener('pointermove', move)
      for (const type of ['pointerup', 'pointercancel']) el.removeEventListener(type, end)
      document.documentElement.classList.remove('holding')
      if (!f) return
      dragged = true
      setTimeout(() => { dragged = false })
      const first = trail[0], last = trail.at(-1), isMoving = last && last.t > first.t && event.timeStamp - last.t < 60
      const v = isMoving ? { x: (last.x - first.x) / (last.t - first.t) * 1000, y: (last.y - first.y) / (last.t - first.t) * 1000 } : { x: 0, y: 0 }
      // Where the throw is heading, not where the pointer stopped.
      if (event.type === 'pointerup' && f.y + v.y * .25 < geo.floor && v.y < 400) goTv(f, v)
      else { show('idle'); goHome(f, v) }
    }
    el.setPointerCapture(down.pointerId)
    el.addEventListener('pointermove', move)
    for (const type of ['pointerup', 'pointercancel']) el.addEventListener(type, end)
    if (!slack) hold()
  })
}
let dragged = false

for (const app of apps) {
  const flying = () => [...flights].find(f => f.app === app)
  const take = () => flying() ?? (current?.app === app ? null : (hop?.cancel(), launch(app, homeOf(app))))
  grabbable(app.button, take, 6)
  app.button.addEventListener('dragstart', event => event.preventDefault())
  app.button.addEventListener('click', () => {
    if (dragged) return
    if (current?.app === app) return void drop()
    goTv(take(), { x: 0, y: -900 })
  })
}
// A mouse can also pull the app back off the screen. A finger there is scrolling.
grabbable(screen, () => {
  if (!current?.splash || !matchMedia('(pointer: fine)').matches) return null
  const f = drop()
  return Object.assign(f, { ...geo.full })
}, 6)

measure()
new ResizeObserver(() => {
  measure()
  for (const f of flights) Object.assign(f.el.style, { width: `${geo.slot.w}px`, height: `${geo.slot.w * 9 / 16}px` })
}).observe(room)

// The first app hops once, to show it isn't nailed down.
let hop = null
setTimeout(() => {
  if (calm.matches || flights.size || current || scrollY > 200) return
  hop = apps[0].img.animate({ transform: ['none', 'translateY(-18px) rotate(-4deg)', 'none', 'translateY(-5px) rotate(1deg)', 'none'], easing: ['cubic-bezier(.2, .6, .35, 1)', 'cubic-bezier(.6, 0, .8, .4)', 'cubic-bezier(.2, .6, .35, 1)', 'cubic-bezier(.6, 0, .8, .4)', 'linear'] }, 720)
}, 1800)
