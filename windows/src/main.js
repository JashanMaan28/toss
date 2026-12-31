import { BrowserWindow, Menu, app, dialog, ipcMain, nativeTheme, shell } from 'electron'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Discovery } from './discovery.js'
import { Model } from './model.js'
import { EXTENSIONS, isApp } from './package.js'
import { Scanner } from './scanner.js'
import { HOME } from './updates.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const filesIn = argv => argv.slice(1).filter(isApp)
let window, model, isRestarting = false

/** The only things the window may ask for. */
const actions = {
  ready: () => { for (const [id, art] of model.arts) send('art', { id, ...art }); send('view', model.view) },
  install: (files, origin) => model.install(files, origin),
  chooseFiles: async () => {
    const { filePaths } = await dialog.showOpenDialog(window, {
      properties: ['openFile', 'multiSelections'], filters: [{ name: 'Android apps', extensions: EXTENSIONS }],
    })
    if (filePaths.length) model.install(filePaths)
  },
  select: id => model.select(id),
  addAddress: text => model.add(text),
  confirmMove: address => model.confirmMove(address),
  forget: () => model.forget(),
  cancel: () => model.cancel(),
  dismiss: () => model.dismiss(),
  fix: () => model.fix(),
  proceed: () => model.proceed(),
  open: id => model.open(id),
  remove: id => model.remove(id),
  showSettings: isShown => model.showSettings(isShown),
  setScan: isOn => model.setScan(isOn),
  retryScanSetup: () => model.retryScanSetup(),
  setOpenAfterInstall: isOn => model.setOpenAfterInstall(isOn),
  chooseKind: kind => model.chooseKind(kind),
  finishGuide: () => model.finishGuide(),
  showHelp: isShown => model.showHelp(isShown),
  /** Fills in the versions, which everyone forgets. Nothing about the TV or the network. */
  report: () => shell.openExternal(`${HOME}/issues/new?${new URLSearchParams({ template: 'bug.yml', version: app.getVersion(), system: `Windows ${os.release()}` })}`),
  checkForUpdates: () => { model.updates.check() },
  setAutomaticUpdates: isOn => model.setAutomaticUpdates(isOn),
  restartToUpdate: () => { if (!model.updates.ready || model.isBusy) return; isRestarting = true; app.quit() },
  setAppearance: name => {
    if (!['system', 'light', 'dark'].includes(name)) return
    model.setAppearance(name)
    nativeTheme.themeSource = name
  },
}

/** The program to replace when updating. Null when run from source. */
function thisApp() {
  if (!app.isPackaged || process.platform !== 'win32') return null
  const portable = process.env.PORTABLE_EXECUTABLE_FILE
  return portable ? { kind: 'portable', file: portable } : { kind: 'windows', file: process.execPath }
}

const send = (channel, value) => { if (window && !window.isDestroyed()) window.webContents.send(channel, value) }
const controls = () => ({ color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#E8EEF2' : '#17222C', height: 44 })
const wall = () => nativeTheme.shouldUseDarkColors ? '#1B2631' : '#DDE4E8'

function openWindow() {
  window = new BrowserWindow({
    width: 980, height: 740, minWidth: 780, minHeight: 580, show: false, title: 'Toss', backgroundColor: wall(),
    titleBarStyle: 'hidden', titleBarOverlay: controls(),
    webPreferences: { preload: path.join(here, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.session.setPermissionRequestHandler((_, __, done) => done(false))
  window.once('ready-to-show', () => window.show())
  window.on('focus', () => window.flashFrame(false))
  window.loadFile(path.join(here, '../ui/index.html'))
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', (_, argv) => {
    if (window.isMinimized()) window.restore()
    window.focus()
    const files = filesIn(argv)
    if (files.length) model.install(files)
  })
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null)
    const folder = app.getPath('userData')
    const discovery = new Discovery(() => model.refreshLink())
    model = new Model({
      folder, discovery, scanner: new Scanner(path.join(folder, 'scanner')),
      trash: file => shell.trashItem(file).catch(() => {}),
      updates: { version: app.getVersion(), app: thisApp() },
      onFinish: () => { if (!window.isFocused()) window.flashFrame(true) },
    })
    model.on('change', view => send('view', view))
    model.on('art', art => send('art', art))
    nativeTheme.themeSource = model.store.appearance ?? 'system'
    nativeTheme.on('updated', () => {
      window.setBackgroundColor(wall())
      if (process.platform !== 'darwin') window.setTitleBarOverlay(controls())
    })
    ipcMain.handle('call', (event, name, ...args) => {
      if (event.senderFrame !== window.webContents.mainFrame || !Object.hasOwn(actions, name)) return
      return actions[name](...args)
    })
    openWindow()
    model.start()
    const files = filesIn(process.argv)
    if (files.length) model.install(files)
  })
  let isStopping = false
  app.on('before-quit', event => {
    if (isStopping || !model) return
    // Lets a half-sent app be cleaned off the TV before leaving.
    event.preventDefault()
    isStopping = true
    Promise.race([model.stop(), new Promise(resolve => setTimeout(resolve, 2000))]).finally(() => {
      app.releaseSingleInstanceLock()
      model.updates.install({ restart: isRestarting })
      app.quit()
    })
  })
  app.on('window-all-closed', () => app.quit())
}
