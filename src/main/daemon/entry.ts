/**
 * cookrewd's entry: close the debugger door, refuse to boot unless isolated
 * (isolation.ts) or when launched from a pane of its own session
 * (self-host-guard.ts), then load the main process. The checks run before a
 * single main-process module is evaluated, because those modules start working
 * as they load. A refusal leaves with EXIT_REFUSED, which the app shows as one,
 * never as a crash (exit-refused.ts).
 */
// FIRST: takes SIGUSR1 so no inspector can be opened from outside (no-inspector.ts).
import { currentInspectorProblems } from './no-inspector'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isolationProblems } from './isolation'
import { holdLeash } from './leash'
import { EXIT_REFUSED } from './exit-refused'
import { refuseSelfHostedLaunch } from '../self-host-guard'
import { HERDR_SESSION } from '../herdr-session'

const problems = [
  ...currentInspectorProblems(),
  ...isolationProblems({
    env: process.env,
    liveUserData: path.join(homedir(), 'Library', 'Application Support', 'cookrew'),
    entry: fileURLToPath(import.meta.url)
  })
]

if (problems.length > 0) {
  console.error(`[cookrewd] refusing to boot:\n  - ${problems.join('\n  - ')}\nRun it through \`npm run daemon:smoke\`, which isolates it.`)
  process.exit(EXIT_REFUSED)
}

// Launched from a pane of the very session it would adopt: an `open -a` from a
// Cookrew card hands the app that card's environment, and the app hands it on.
// Refused here, before main's modules load and start working: they would count
// this start's usage, and take an update's `update_installed` with them (#141).
refuseSelfHostedLaunch(process.env, HERDR_SESSION, (code) => process.exit(code))

/**
 * The parent holds our stdin open; when it goes (quit, killed, crashed), so do
 * we, instead of being left listening on the network with nobody to stop us —
 * as a quit, whose drain closes the cards' browsers, within a bound (leash.ts).
 */
const leash = process.env.COOKREWD_PARENT_PIPE === '1' ? holdLeash(process.stdin) : null

/** The owner's end of a socket pair, passed as an extra stdio descriptor (owner-link.ts). */
const ownerFd = Number(process.env.COOKREWD_OWNER_FD ?? '')

await import('../index')

if (leash) {
  // Main is loaded: from here a dropped leash quits it (now, if it dropped while main loaded).
  const shim = await import('./electron-shim')
  leash.quitWith(() => shim.app.quit())
}

if (Number.isInteger(ownerFd) && ownerFd > 2) {
  const { Socket } = await import('node:net')
  const { startOwnerLink } = await import('./owner-link')
  const shim = await import('./electron-shim')
  const pipe = new Socket({ fd: ownerFd, readable: true, writable: true })
  const link = startOwnerLink(pipe, pipe, shim.ownerDispatch)
  // The daemon's own asks go to the app's hands, and its answers come back (owner-link.ts · ask).
  // The timeout goes through: a person's answer (a dialog, a finger) waits longer than a frame.
  shim.setShellAsk((channel, args, timeoutMs) => link.ask(channel, args, timeoutMs))
  // Events the window sent before this line are held by the shim and handed over now.
  shim.connectOwner((channel, args, essential) => link.emit(channel, args, essential === true))
  // The owner's app launched this daemon; when it lets go, the daemon goes,
  // as the app's main process did when its window closed for good.
  void link.closed.then(() => {
    shim.connectOwner(null)
    shim.app.quit()
  })
}
