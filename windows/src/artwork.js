// Turns Android launcher icons into images a browser can show. Vectors and adaptive icons become SVG.
import { number, integer, parseXML, reference } from './resources.js'

const url = (type, data) => `data:${type};base64,${Buffer.from(data).toString('base64')}`

function bitmapType(b) {
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png'
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg'
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  return null
}

export class Artwork {
  // Drawings can refer to each other, so one small file could ask for endless work.
  steps = 400
  bytes = 48 << 20

  constructor(archive, table) { this.archive = archive; this.table = table; this.counter = 0 }

  async read(path, limit) {
    if (--this.steps < 0) return null
    const data = await this.archive.data(path, Math.max(0, Math.min(limit, this.bytes)))
    this.bytes -= data?.length ?? 0
    return data
  }

  /** A data URL, or null. */
  async image(v) {
    for (const file of this.files(v)) {
      const art = await this.file(file, 0).catch(() => null)
      if (!art) continue
      return art.bitmap ?? url('image/svg+xml', `<svg xmlns="http://www.w3.org/2000/svg" width="432" height="432" viewBox="0 0 1 1">${art.markup}</svg>`)
    }
    return null
  }

  /** Best first: scalable XML, then the sharpest bitmap. */
  files(v) {
    return this.table.resolve(v).filter(c => c.value.string)
      .map(c => ({ path: c.value.string, density: c.density, xml: c.value.string.endsWith('.xml') }))
      .sort((a, b) => a.xml === b.xml ? b.density - a.density : a.xml ? -1 : 1).map(c => c.path)
  }

  // Everything below draws into a 1x1 square and returns { markup } or { bitmap }.

  async file(path, depth) {
    if (depth > 4) return null
    const data = await this.read(path, 16 << 20)
    if (!data) return null
    const type = bitmapType(data)
    if (type) {
      const bitmap = url(type, data)
      return { bitmap, markup: `<image href="${bitmap}" width="1" height="1"/>` }
    }
    const node = parseXML(data)
    return node ? this.draw(node, depth) : null
  }

  async layer(node, depth) {
    if (!node) return null
    const drawable = node.attributes.drawable
    if (drawable) {
      const color = this.color(drawable)
      if (color !== undefined) return { markup: `<rect width="1" height="1" ${this.paint('fill', color)}/>` }
      for (const file of this.files(drawable)) {
        const art = await this.file(file, depth + 1)
        if (art) return art
      }
      return null
    }
    return node.children[0] ? this.draw(node.children[0], depth + 1) : null
  }

  async draw(node, depth) {
    if (depth > 4 || --this.steps < 0) return null
    const child = name => node.children.find(c => c.name === name)
    switch (node.name) {
      case 'adaptive-icon': {
        // Layers are 108dp with the middle 72dp visible.
        const back = await this.layer(child('background'), depth), front = await this.layer(child('foreground'), depth)
        if (!back && !front) return null
        return { markup: `<g transform="translate(-0.25 -0.25) scale(1.5)">${back?.markup ?? ''}${front?.markup ?? ''}</g>` }
      }
      case 'layer-list': case 'transition': {
        const layers = []
        for (const item of node.children) layers.push((await this.layer(item, depth))?.markup ?? '')
        return layers.some(Boolean) ? { markup: layers.join('') } : null
      }
      case 'bitmap': {
        const file = this.files(node.attributes.src)[0]
        return file ? this.file(file, depth + 1) : null
      }
      case 'inset': return this.layer(node, depth)
      case 'color': {
        const color = this.color(node.attributes.color)
        return color === undefined ? null : { markup: `<rect width="1" height="1" ${this.paint('fill', color)}/>` }
      }
      case 'shape': {
        const solid = this.color(child('solid')?.attributes.color)
        if (solid !== undefined) return { markup: `<rect width="1" height="1" ${this.paint('fill', solid)}/>` }
        const gradient = child('gradient')?.attributes
        const start = this.color(gradient?.startColor), end = this.color(gradient?.endColor)
        if (start === undefined || end === undefined) return null
        const id = `g${++this.counter}`
        return { markup: `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" ${this.paint('stop', start)}/><stop offset="1" ${this.paint('stop', end)}/></linearGradient><rect width="1" height="1" fill="url(#${id})"/>` }
      }
      case 'vector': {
        const width = number(node.attributes.viewportWidth) ?? 24, height = number(node.attributes.viewportHeight) ?? 24
        if (!(width > 0 && height > 0)) return null
        return { markup: `<g transform="scale(${1 / width} ${1 / height})">${await this.vector(node.children)}</g>` }
      }
      default: return null
    }
  }

  color(v) {
    if (!v) return undefined
    if (v.type >= 0x1c && v.type <= 0x1f) return v.data
    const framework = { 0x0106000b: 0xffffffff, 0x0106000c: 0xff000000, 0x0106000d: 0 }[reference(v)]
    if (framework !== undefined) return framework
    return reference(v) ? this.table.resolve(v).find(c => c.value.type >= 0x1c && c.value.type <= 0x1f)?.value.data : undefined
  }

  paint(kind, color, alpha = 1) {
    const hex = '#' + (color & 0xffffff).toString(16).padStart(6, '0'), opacity = (color >>> 24) / 255 * alpha
    return kind === 'stop' ? `stop-color="${hex}" stop-opacity="${opacity}"` : `${kind}="${hex}" ${kind}-opacity="${opacity}"`
  }

  path(node) {
    const d = this.table.string(node.attributes.pathData)
    return d && /^[MmLlHhVvCcSsQqTtAaZzEe0-9+\-.,\s]+$/.test(d) ? d : null
  }

  async vector(nodes) {
    let out = '', clip = ''
    for (const node of nodes) {
      const a = node.attributes, n = (key, fallback) => number(a[key]) ?? fallback
      if (node.name === 'group') {
        const x = n('pivotX', 0), y = n('pivotY', 0)
        out += `<g transform="translate(${n('translateX', 0) + x} ${n('translateY', 0) + y}) rotate(${n('rotation', 0)}) scale(${n('scaleX', 1)} ${n('scaleY', 1)}) translate(${-x} ${-y})"${clip}>${await this.vector(node.children)}</g>`
      } else if (node.name === 'clip-path') {
        const d = this.path(node)
        if (!d) continue
        const id = `c${++this.counter}`
        out += `<clipPath id="${id}"><path d="${d}"/></clipPath>`
        clip = ` clip-path="url(#${id})"`
      } else if (node.name === 'path') {
        const d = this.path(node)
        if (!d) continue
        let style = 'fill="none"'
        const fill = this.color(a.fillColor)
        if (fill !== undefined) style = this.paint('fill', fill, n('fillAlpha', 1))
        else if (a.fillColor) {
          const gradient = await this.gradient(a.fillColor)
          if (gradient) { out += gradient.markup; style = `fill="url(#${gradient.id})"` }
        }
        if (integer(a.fillType) === 1) style += ' fill-rule="evenodd"'
        const stroke = this.color(a.strokeColor), width = n('strokeWidth', 0)
        if (stroke !== undefined && width > 0) {
          style += ` ${this.paint('stroke', stroke, n('strokeAlpha', 1))} stroke-width="${width}"`
          style += ` stroke-linecap="${['butt', 'round', 'square'][integer(a.strokeLineCap)] ?? 'butt'}" stroke-linejoin="${['miter', 'round', 'bevel'][integer(a.strokeLineJoin)] ?? 'miter'}"`
        }
        out += `<path d="${d}" ${style}${clip}/>`
      }
    }
    return out
  }

  async gradient(v) {
    for (const file of this.files(v)) {
      const data = await this.read(file, 1 << 20), node = data && parseXML(data)
      if (node?.name !== 'gradient') continue
      const a = node.attributes, n = key => number(a[key]) ?? 0
      let stops = node.children.filter(c => c.name === 'item')
        .map(c => ({ offset: number(c.attributes.offset) ?? 0, color: this.color(c.attributes.color) }))
      if (!stops.length) stops = [['startColor', 0], ['centerColor', 0.5], ['endColor', 1]].map(([key, offset]) => ({ offset, color: this.color(a[key]) }))
      const inner = stops.filter(s => s.color !== undefined).map(s => `<stop offset="${s.offset}" ${this.paint('stop', s.color)}/>`).join('')
      const id = `g${++this.counter}`
      return {
        id,
        markup: integer(a.type) === 1
          ? `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${n('centerX')}" cy="${n('centerY')}" r="${n('gradientRadius')}">${inner}</radialGradient>`
          : `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${n('startX')}" y1="${n('startY')}" x2="${n('endX')}" y2="${n('endY')}">${inner}</linearGradient>`,
      }
    }
    return null
  }
}
