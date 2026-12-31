// Something went wrong, in words that say what to do next.
import path from 'node:path'
import { AdbError } from './adb.js'
import { PackageError } from './package.js'
import { ScanError } from './scanner.js'
import { InstallError } from './tv.js'

const NAMES = { 21: '5', 22: '5.1', 23: '6', 24: '7', 25: '7.1', 26: '8', 27: '8.1', 28: '9', 29: '10', 30: '11', 31: '12', 32: '12L' }
export const androidVersion = sdk => NAMES[sdk] ?? (sdk > 32 ? String(sdk - 20) : '4')

export const titleOf = file => path.basename(file, path.extname(file))
const make = (title, detail, fix) => ({ title, detail, fix })

export const notAnApp = () => make('That’s not an Android app', 'Drop an APK, XAPK, APKS or APKM file.')
export const infected = threat => ({ ...make('Malware found', `It matches ${threat}. Nothing was sent to your TV.`, 'trash'), canContinue: true })

export function problem(error, { file, app, tv }) {
  const name = app?.label ?? titleOf(file), chip = tv?.abis[0] ?? 'armeabi-v7a'
  if (error instanceof PackageError) {
    switch (error.code) {
      case 'WRONG_CHIP': return make('Wrong version for this TV', `This file is for ${[...error.detail].sort().join(' or ')}. Look for ${chip}.`)
      case 'TOO_OLD': return make(`${name} needs Android ${androidVersion(error.detail)}`, `Your TV has Android ${androidVersion(tv?.sdk ?? 0)}. Look for an older version.`)
      case 'NO_SPACE': return make('Not enough space', 'Free up space on this PC, then try again.', 'retry')
      case 'LOCKED': return make('This bundle is locked', 'Get the app as an APK or XAPK instead.')
    }
  }
  if (error instanceof ScanError) {
    if (error.code === 'INCOMPLETE') return { ...make('Couldn’t check all of it', 'Parts of this app can’t be scanned.'), canContinue: true }
    return make('Couldn’t scan this app', 'Try again, or turn off scanning in Settings.', 'retry')
  }
  if (error instanceof InstallError) {
    switch (error.code) {
      case 'INSTALL_FAILED_INSUFFICIENT_STORAGE': return make('Your TV is full', 'Remove an app below, then try again.', 'retry')
      case 'INSTALL_FAILED_UPDATE_INCOMPATIBLE': return make('Another copy is installed', 'Replace it to continue. Its data will be deleted.', 'replace')
      case 'INSTALL_FAILED_VERSION_DOWNGRADE': return make('Your TV has a newer version', 'Replace it to continue. Its data will be deleted.', 'replace')
      case 'INSTALL_FAILED_VERIFICATION_FAILURE':
      case 'INSTALL_FAILED_ABORTED':
      case 'INSTALL_FAILED_USER_RESTRICTED': return make('Your TV blocked it', 'Allow the install on your TV, then try again.', 'retry')
      case 'INSTALL_FAILED_MISSING_SPLIT': return make('Part of this app is missing', 'Get the full bundle as an XAPK or APKS.')
      case 'INSTALL_FAILED_NO_MATCHING_ABIS': return make('Wrong version for this TV', `Look for ${chip}.`)
      case 'INSTALL_FAILED_INVALID_APK': return make('This file is damaged', 'Download it again.')
      case 'INSTALL_DATA_FILES': return make('Couldn’t copy the app’s data', 'Check your TV has space, then try again.', 'retry')
    }
    if (error.code.startsWith('INSTALL_PARSE_FAILED')) return make('This file is damaged', 'Download it again.')
    return make(`Couldn’t install ${name}`, error.code, 'retry')
  }
  if (error instanceof AdbError) return make('Lost your TV', 'Check it’s on, then try again.', 'retry')
  return make('Can’t read this file', 'Download it again.')
}
