/**
 * cookrewd's entry: close the debugger door, refuse to boot unless isolated
 * (isolation.ts), then load the main process. The checks run before a single
 * main-process module is evaluated, because those modules start working as
 * they load.
 */
// FIRST: takes SIGUSR1 so no inspector can be opened from outside (no-inspector.ts).
import { currentInspectorProblems } from './no-inspector'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { isolationProblems, liveUserDataOf } from './isolation'
import { holdLeash } from './leash'

const EX_CONFIG = 78

const problems = [
  ...currentInspectorProblems(),
  ...isolationProblems({
    env: process.env,
    liveUserData: liveUserDataOf(process.platform, process.env, homedir()),
    entry: fileURLToPath(import.meta.url)
  })
]

if (problems.length > 0) {
  console.error(`[cookrewd] refusing to boot:\n  - ${problems.join('\n  - ')}\nRun it through \`npm run daemon:smoke\`, which isolates it.`)
  process.exit(EX_CONFIG)
}

/**
 * The parent holds our stdin open; when it goes (quit, killed, crashed), so do
 * we, instead of being left listening on the network with nobody to stop us —
 * as a quit, whose drain closes the cards' browsers, within a bound (leash.ts).
 */
const leash = process.env.COOKREWD_PARENT_PIPE === '1' ? holdLeash(process.stdin) : null

/** The owner's end of a socket pair, passed as an extra stdio descriptor (owner-link.ts). */
const ownerFd = Number(process.env.COOKREWD_OWNER_FD ?? '')

/**
 * On Windows a child gets no descriptors past stdio, so the owner link is a named
 * pipe the app made for this daemon alone (native/core/daemon/owner_windows.go),
 * named in COOKREWD_OWNER_PIPE. It is connected now, before main loads, as the
 * descriptor is there from the start: the app holds what it writes until then.
 * Lost before the link takes it over, the app is gone, and so is the daemon.
 */
const ownerPipeName = process.platform === 'win32' ? (process.env.COOKREWD_OWNER_PIPE ?? '') : ''
const ownerPipe = ownerPipeName ? (await import('node:net')).connect(ownerPipeName) : null
const ownerPipeLost = (error: Error): void => {
  console.error(`[cookrewd] the owner pipe: ${error.message}`)
  process.exit(0)
}
ownerPipe?.once('error', ownerPipeLost)

await import('../index')

if (leash) {
  // Main is loaded: from here a dropped leash quits it (now, if it dropped while main loaded).
  const shim = await import('./electron-shim')
  leash.quitWith(() => shim.app.quit())
}

if (ownerPipe || (Number.isInteger(ownerFd) && ownerFd > 2)) {
  const { Socket } = await import('node:net')
  const { startOwnerLink } = await import('./owner-link')
  const shim = await import('./electron-shim')
  ownerPipe?.off('error', ownerPipeLost)
  const pipe = ownerPipe ?? new Socket({ fd: ownerFd, readable: true, writable: true })
  const link = startOwnerLink(pipe, pipe, shim.ownerDispatch)
  // The daemon's own asks go to the app's hands, and its answers come back (owner-link.ts · ask).
  shim.setShellAsk((channel, args) => link.ask(channel, args))
  // Events the window sent before this line are held by the shim and handed over now.
  shim.connectOwner((channel, args, essential) => link.emit(channel, args, essential === true))
  // The owner's app launched this daemon; when it lets go, the daemon goes,
  // as the app's main process did when its window closed for good.
  void link.closed.then(() => {
    shim.connectOwner(null)
    shim.app.quit()
  })
}
