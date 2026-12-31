import { isPackageName, PackageError, readInfo } from './package.js'

export class InstallError extends Error {
  constructor(reply) {
    super(reply)
    this.code = /(INSTALL|DELETE)_[A-Z0-9_]+/.exec(reply)?.[0] ?? 'UNKNOWN'
  }
}

const check = reply => { if (!reply.includes('Success')) throw new InstallError(reply) }

/** Commands for one connected TV. */
export class TV {
  constructor(connection) { this.adb = connection }

  async details() {
    const lines = (await this.adb.run('getprop ro.product.model; getprop ro.build.version.sdk; getprop ro.product.cpu.abilist')).split(/\r?\n/)
    const sdk = parseInt(lines[1])
    if (!sdk || !lines[2]) throw new Error('DISCONNECTED')
    return { model: lines[0], sdk, abis: lines[2].split(',') }
  }

  async apps() {
    // Vendors ship theme overlays as packages. They aren't apps, so leave them out.
    const overlays = new Set((await this.adb.run('cmd overlay list')).split(/\s+/))
    return (await this.adb.run('pm list packages -3 -f')).split(/\r?\n/).flatMap(line => {
      const match = /^package:(.+)=([^=]+)$/.exec(line)
      return match && isPackageName(match[2]) && !overlays.has(match[2]) ? [{ package: match[2], path: match[1] }] : []
    })
  }

  /** Reads name and artwork straight from the TV, fetching only the few parts of the file it needs. */
  async info(app) {
    if (app.path.includes("'")) throw new PackageError('UNREADABLE')
    const file = `'${app.path}'`
    // Fire OS 5 has no `stat`. Its `ls -l` prints mode, owner, group, size.
    const size = Number(await this.adb.run(`stat -c %s ${file}`)) || Number((await this.adb.run(`ls -l ${file}`)).split(/\s+/)[3])
    if (!size) throw new PackageError('UNREADABLE')
    return readInfo({
      size,
      read: async (offset, count) => {
        if (offset < 0 || count < 0 || offset + count > size) throw new Error('DAMAGED')
        if (!count) return Buffer.alloc(0)
        const first = Math.floor(offset / 4096), last = Math.floor((offset + count - 1) / 4096), start = offset - first * 4096
        const data = await this.adb.output(`dd if=${file} bs=4096 skip=${first} count=${last - first + 1} 2>/dev/null`, undefined, undefined, (last - first + 2) * 8192)
        if (data.length < start + count) throw new Error('DAMAGED')
        return data.subarray(start, start + count)
      },
    })
  }

  async open(id) {
    if (!isPackageName(id)) throw new PackageError('UNREADABLE')
    await this.adb.run('input keyevent KEYCODE_WAKEUP')
    for (const category of ['LEANBACK_LAUNCHER', 'LAUNCHER']) {
      const found = await this.adb.run(`cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.${category} ${id}`)
      const activity = found.split(/\r?\n/).at(-1)
      if (!/^[A-Za-z0-9_.]+\/[A-Za-z0-9_.$]+$/.test(activity)) continue
      if (!(await this.adb.run(`am start -n '${activity}'`)).includes('Error')) return
    }
    // Fire OS 5 can't resolve activities by command, but `monkey` launches the app's main one.
    const reply = await this.adb.run(`monkey -p ${id} -c android.intent.category.LAUNCHER 1`)
    if (!reply.includes('Events injected: 1')) throw new InstallError(reply)
  }

  async remove(id) {
    if (!isPackageName(id)) throw new PackageError('UNREADABLE')
    check(await this.adb.run(`pm uninstall ${id}`, 60_000))
  }

  async install(app, sdk, { onStep = () => {}, signal } = {}) {
    const pm = sdk >= 24 ? 'cmd package' : 'pm'
    const apkSize = app.parts.reduce((sum, p) => sum + p.source.size, 0)
    const total = app.dataFiles.reduce((sum, f) => sum + f.source.size, apkSize)
    let sent = 0
    const progress = count => onStep({ kind: 'sending', sent: sent += count, total })
    progress(0)

    const created = await this.adb.run(`${pm} install-create -r -t -S ${apkSize}`)
    const session = /\[(\d+)\]/.exec(created)?.[1]
    if (!session) throw new InstallError(created)
    try {
      for (const [index, { source }] of app.parts.entries()) {
        check(await this.adb.feed(source, `${pm} install-write -S ${source.size} ${session} ${index}.apk -`, { progress, signal }))
      }
      if (!app.dataFiles.length) onStep({ kind: 'finishing' })
      // The TV may ask for confirmation here, so allow plenty of time.
      check(await this.adb.run(`${pm} install-commit ${session}`, 300_000, signal))
    } catch (error) {
      await this.adb.run(`${pm} install-abandon ${session}`, 5000).catch(() => {})
      throw error
    }
    const folder = `/sdcard/Android/obb/${app.info.package}`
    if (app.dataFiles.length) await this.adb.run(`mkdir -p ${folder}`)
    for (const { name, source } of app.dataFiles) {
      const reply = await this.adb.feed(source, `head -c ${source.size} > '${folder}/${name}' && echo Success`, { progress, signal })
      if (!reply.includes('Success')) throw new InstallError('INSTALL_DATA_FILES')
    }
    if (app.dataFiles.length) onStep({ kind: 'finishing' })
  }
}
