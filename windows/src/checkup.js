// Works out which step between this PC and the TV is broken, and what to do about it.
import net from 'node:net'
import os from 'node:os'

/** What a TV does when knocked on. A closed door means it's on, but debugging isn't. */
export function knock(host, port, timeout = 1500) {
  return new Promise(resolve => {
    const socket = net.connect({ host, port, timeout })
    const end = answer => { socket.destroy(); resolve(answer) }
    socket.once('connect', () => end('open'))
    socket.once('timeout', () => end('silent'))
    socket.once('error', error => end(error.code === 'ECONNREFUSED' ? 'closed' : 'silent'))
  })
}
export const isOnline = () => Object.values(os.networkInterfaces()).flat().some(address => address.family === 'IPv4' && !address.internal && !address.address.startsWith('169.254.'))

const NAMES = ['This PC', 'Your TV', 'Debugging', 'Approval']

export function checkup({ online, link, answer, kind }) {
  const isDebugging = link === 'approve' || link === 'ready'
  // A TV that never connected but announces itself is on, even if it ignores the knock.
  const isOn = isDebugging || link === 'setup' || answer === 'open' || answer === 'closed'
  const results = [online, isOn, isDebugging || answer === 'open', link === 'ready']
  const broken = results.indexOf(false) < 0 ? 4 : results.indexOf(false)
  const isChecking = broken === 1 && !['choose', 'searching'].includes(link) && (link === 'connecting' || !answer)
  const steps = NAMES.map((name, i) => ({ name, state: i < broken ? 'good' : i === broken && !isChecking ? 'bad' : 'unknown' }))
  const say = (title, detail, action = null) => ({ title, detail, action, steps })
  if (isChecking) return say('Checking your TV', 'This takes a few seconds.')
  switch (broken) {
    case 0: return say('You’re offline', 'Connect this PC to the same Wi-Fi as your TV.')
    case 1:
      if (link === 'choose') return say('TV not listed?', 'Turn it on and check that debugging is on. Use the same Wi-Fi as this PC.', 'address')
      return say(link === 'searching' ? 'Can’t find your TV' : 'Your TV isn’t answering', 'Turn it on. Use the same Wi-Fi as this PC, without a VPN.', 'address')
    case 2: return say('Debugging is off', kind === 'android'
      ? 'On your TV, open Settings, System, Developer options. Turn on USB debugging.'
      : 'On your TV, open Settings, My Fire TV, Developer options. Turn on ADB debugging.')
    case 3: return say('Your TV hasn’t said yes', 'Tick Always allow on your TV. If it isn’t asking, restart the TV.')
    default: return say('Everything works', 'Can’t find an app on your TV? Open it from the row below.')
  }
}
