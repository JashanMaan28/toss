import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { Artwork } from './artwork.js'
import { ResourceTable, descendants, integer, parseXML } from './resources.js'
import { FileSource, ZipArchive } from './zip.js'

export const EXTENSIONS = ['apk', 'apks', 'xapk', 'apkm']
export const isApp = file => EXTENSIONS.includes(path.extname(file).slice(1).toLowerCase())
export const isPackageName = name => typeof name === 'string' && /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)+$/.test(name)

export class PackageError extends Error {
  constructor(code, detail) { super(code); this.code = code; this.detail = detail }
}

export async function readInfo(source) {
  const archive = await ZipArchive.open(source)
  const data = await archive.data('AndroidManifest.xml'), manifest = data && parseXML(data)
  const id = manifest?.attributes.package?.string
  if (manifest?.name !== 'manifest' || !isPackageName(id)) throw new PackageError('UNREADABLE')

  const table = new ResourceTable(await archive.data('resources.arsc') ?? Buffer.alloc(0))
  const application = manifest.children.find(c => c.name === 'application')?.attributes
  const isTV = node => node.name === 'category' && node.attributes.name?.string === 'android.intent.category.LEANBACK_LAUNCHER'
  const launcher = descendants(manifest).find(n => /^activity(-alias)?$/.test(n.name) && descendants(n).some(isTV))
  const art = new Artwork(archive, table)
  const banner = await art.image(launcher?.attributes.banner ?? application?.banner)
  const src = banner ?? await art.image(application?.icon)
  const libraries = [...archive.entries.keys()].map(n => n.split('/')).filter(p => p.length === 3 && p[0] === 'lib')
  return {
    package: id,
    label: table.string(application?.label) ?? id,
    version: table.string(manifest.attributes.versionName) ?? '',
    minSDK: integer(manifest.children.find(c => c.name === 'uses-sdk')?.attributes.minSdkVersion) ?? 1,
    abis: [...new Set(libraries.map(p => p[1]))],
    isForTV: descendants(manifest).some(isTV),
    split: manifest.attributes.split?.string,
    art: src && { src, isBanner: !!banner },
  }
}

/** Opens a single APK, or a bundle of split APKs with optional data files. */
export async function openPackage(file) {
  const source = await FileSource.open(file)
  let archive
  try { archive = await ZipArchive.open(source) } catch { await source.close(); throw new PackageError('UNREADABLE') }
  const scratch = path.join(os.tmpdir(), `toss-${randomUUID()}`)
  const opened = [source]
  const close = async () => {
    await Promise.all(opened.map(s => s.close()))
    await fs.rm(scratch, { recursive: true, force: true })
  }
  try {
    if (archive.entries.has('AndroidManifest.xml')) {
      return { info: await readInfo(source), parts: [{ source }], dataFiles: [], close }
    }
    let names = [...archive.entries.keys()].filter(n => n.endsWith('.apk')).sort()
    // bundletool output has both splits and prebuilt standalones. Only one set can be installed.
    if (names.includes('universal.apk')) names = ['universal.apk']
    else if (names.some(n => n.startsWith('splits/'))) names = names.filter(n => n.startsWith('splits/'))

    let info, parts = [], abis = new Set()
    for (const name of names) {
      const part = await archive.nested(archive.entries.get(name), scratch)
      opened.push(part)
      let read
      try { read = await readInfo(part) } catch (error) {
        throw error instanceof PackageError ? error : new PackageError('LOCKED')
      }
      if (!read.split) {
        if (info) continue
        info = read
        parts.unshift({ source: part })
      } else {
        read.abis.forEach(abi => abis.add(abi))
        parts.push({ source: part, abi: read.abis.length === 1 ? read.abis[0] : undefined })
      }
    }
    if (!info) throw new PackageError('UNREADABLE')
    info.abis = [...new Set([...info.abis, ...abis])]
    const dataFiles = []
    for (const [name, entry] of archive.entries) {
      const base = name.split('/').at(-1)
      if (!name.endsWith('.obb') || !/^[A-Za-z0-9_.-]+$/.test(base)) continue
      const data = await archive.nested(entry, scratch)
      opened.push(data)
      dataFiles.push({ name: base, source: data })
    }
    return { info, parts, dataFiles, close }
  } catch (error) {
    await close()
    throw error
  }
}

/** Drops splits for other chips, or explains why the app can't run on this TV. */
export function fit(app, tv) {
  if (app.info.minSDK > tv.sdk) throw new PackageError('TOO_OLD', app.info.minSDK)
  if (!app.info.abis.length) return app
  const best = tv.abis.find(abi => app.info.abis.includes(abi))
  if (!best) throw new PackageError('WRONG_CHIP', app.info.abis)
  return { ...app, parts: app.parts.filter(p => !p.abi || p.abi === best) }
}
