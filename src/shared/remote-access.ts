import { machineCopy } from './machine-words'

/**
 * WHERE A MACHINE'S SCREEN STANDS, AND WHAT TO DO NEXT.
 *
 * One model, read by the card, the picker's sheet, the device page and the
 * phone alike. Main decides the state (main/remote-desk.ts); this says it. A
 * state is one sentence and the next action, never a bare "offline".
 *
 * WHERE THE READER IS CHANGES THE WORDS, NOT THE STATE. System Settings only
 * helps someone at the Mac, so away from it a jump says plainly that it needs
 * them there and is offered as what it really is: opening it for later.
 *
 * THE NAME IS THE ONE THE READER WILL SEE. macOS files a permission under the
 * app responsible for a process, which follows the launch: `npm run dev` in
 * iTerm is listed as iTerm, not Cookrew or Electron. So `settingsName` comes
 * from that answer and a sentence never promises a row that is not there.
 */

export type RemoteStateId =
  | 'ready'
  | 'locked'
  | 'needs-screen-recording'
  | 'needs-restart'
  | 'needs-accessibility'
  | 'display-asleep'
  | 'unreachable'
  | 'window-closed'
  | 'unsupported'
  | 'stopped'

export type RemoteWhere = 'here' | 'away'

export interface RemoteBuild {
  /** What System Settings lists this build as. */
  readonly settingsName: string
  /** The other app that row belongs to, when this build is listed under what started it. */
  readonly startedFrom?: string | null
  readonly sourceBuild: boolean
  /** `self`: it can relaunch itself. `by-hand`: someone has to start it again. */
  readonly restart: 'self' | 'by-hand'
  /** What a restart does to agents: proved per host in tests/restart-keeps-agents.integration.test.ts. */
  readonly agents: 'keep' | 'keep-not-served' | 'stop'
}

/** The machines a screen is shared from: a Mac, an X11 session, a PC under the MyGo app. */
export type RemotePlatform = 'darwin' | 'linux' | 'win32'

export interface RemoteState {
  readonly id: RemoteStateId
  readonly platform: RemotePlatform
  readonly build: RemoteBuild
  /** What will stand in the way after this: a lock hides a permission that is off. */
  readonly then: RemoteStateId | null
  /** The sentence of a state only its source can word: an unsupported session, a closed window. */
  readonly detail: string | null
  /** When a real frame last arrived. */
  readonly lastSeenAt: number | null
  /** When a session stopped at the Mac can be opened again. */
  readonly until: number | null
  /** Someone away asked to be told when this clears. */
  readonly waiting: boolean
}

export type RemoteActionId = 'unlock' | 'set-up-unlock' | 'open-screen-settings' | 'open-accessibility-settings' | 'check-again' | 'restart' | 'wake-display' | 'show-the-screen' | 'pick-another'

export interface RemoteConfirm {
  readonly title: string
  readonly sentence: string
  readonly yes: string
}

export interface RemoteAction {
  readonly id: RemoteActionId
  readonly label: string
  readonly confirm?: RemoteConfirm
}

export interface RemoteView {
  readonly title: string
  readonly sentence: string
  /** The state after this one, in a line. */
  readonly next: string | null
  readonly actions: readonly RemoteAction[]
  /** Nothing can be done from a screen somewhere else. */
  readonly needsYouThere: boolean
  readonly note: string | null
}

/** Who is watching or driving, as far as a credential can say. */
export interface ViewerWho {
  /** One per device: `mac`, `root`, `device:<id>`. */
  readonly key: string
  readonly name: string
  /** The Mac's own window: at the machine, so not a remote session. */
  readonly here: boolean
  /** Host-local identity for the credential used by this connection; never sent to the viewer. */
  readonly admission?: string
}

export const MAC_VIEWER: ViewerWho = { key: 'mac', name: 'This Mac', here: true }

/** What a viewer of one card may do, in that viewer's own terms. */
export interface CardControl {
  /** The machine switch: off means nobody takes control, from anywhere. */
  readonly switchOn: boolean
  /** This viewer holds control until then. */
  readonly until: number | null
  /** Another device holds it. */
  readonly heldBy: string | null
  /** The Mac is held awake because someone is watching. */
  readonly awake: boolean
  /** So a viewer words this for the machine it is looking at. */
  readonly machine: RemotePlatform
}

export interface RemoteControlFacts {
  /** False where nothing can drive this machine at all (Wayland, a machine with no screen to share). */
  readonly available: boolean
  readonly switchOn: boolean
  /** What lets it send input: the Accessibility grant on a Mac, xdotool on Linux. */
  readonly accessibility: boolean
  /** The unlock key in six words, for comparing with what a phone shows. */
  readonly unlockWords?: readonly string[]
}

export interface RemoteAccess {
  readonly state: RemoteState
  readonly control: RemoteControlFacts
}

export interface RemoteSessionRow {
  readonly key: string
  readonly who: string
  readonly card: string
  readonly cardName: string
  readonly mode: 'watching' | 'controlling'
  readonly since: number
}

/** What the host shows while anyone is on this machine. */
export interface RemoteHostView {
  readonly rows: readonly RemoteSessionRow[]
  readonly awake: boolean
  /** The machine switch, for the menu bar: someone at the Mac should be able to see it is on. */
  readonly switchOn?: boolean
}

export const NOBODY_ON_HOST: RemoteHostView = { rows: [], awake: false }

export interface HostWords {
  /** The banner's one line. */
  readonly line: string
  /** The menu bar's few letters. */
  readonly short: string
  readonly rows: readonly string[]
  readonly awake: string | null
}

const rowLine = (row: RemoteSessionRow): string => `${row.who} is ${row.mode} ${row.cardName}`

/** What the host says while someone is on it: control first, because that is what someone at the Mac needs to see. */
export function hostWords(view: RemoteHostView, platform?: string): HostWords | null {
  const rows = [...view.rows].sort((a, b) => Number(b.mode === 'controlling') - Number(a.mode === 'controlling'))
  const [first] = rows
  if (!first) return null
  const more = rows.length - 1
  return {
    line: `${rowLine(first)}${more > 0 ? `, and ${more} more` : ''}`,
    short: first.who,
    rows: rows.map(rowLine),
    awake: view.awake ? machineCopy('Keeping this Mac awake while it is watched', platform) : null
  }
}

export type RemoteRefusal = { readonly ok: false; readonly error: string; readonly state?: RemoteState }
export type RemoteAnswer = { readonly ok: true } | RemoteRefusal

/** How long Take control lasts; then it is off again. */
export const CONTROL_MS = 15 * 60_000

/** The one line that gives a Linux machine its hand (main/linux-input.ts), as the Setup card runs it. */
export const XDOTOOL_INSTALL = 'sudo apt install -y xdotool'
/** What stands in for Accessibility on Linux: the tool that sends the clicks and keys. */
export const LINUX_NO_XDOTOOL = `xdotool is not installed, so nothing can click or type on this machine: install it with ${XDOTOOL_INSTALL}`

/** The Windows tab and a window card on Linux, with no xdotool to ask X which windows there are. */
export const LINUX_WINDOWS_NEED_XDOTOOL = `Showing one window needs xdotool to find it: install it with ${XDOTOOL_INSTALL}`

/**
 * A PC's hand is the Cookrew app's own (main/windows-input.ts): what can be
 * missing there is the app answering, not a tool or a grant.
 */
export const WINDOWS_NO_HAND = 'The Cookrew app on this PC is not answering, so nothing can click or type here: open Cookrew on the PC'

const SCREEN_PANE = 'System Settings › Privacy & Security › Screen & System Audio Recording'
const ACCESSIBILITY_PANE = 'System Settings › Privacy & Security › Accessibility'

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

export function lastSeenWords(at: number | null, now: number): string {
  if (at === null) return 'not seen yet from here'
  const ago = Math.max(0, now - at)
  if (ago < MINUTE) return 'last seen just now'
  if (ago < HOUR) return `last seen ${Math.round(ago / MINUTE)} min ago`
  if (ago < 2 * DAY) return `last seen ${Math.round(ago / HOUR)} h ago`
  return `last seen ${Math.round(ago / DAY)} days ago`
}

const buildName = (build: RemoteBuild): string => (build.sourceBuild ? 'this source build' : 'Cookrew')

/** Why the row is not Cookrew, and that the switch reaches past it. */
const listedWords = (build: RemoteBuild): string =>
  build.startedFrom ? ` macOS lists ${buildName(build)} under ${build.startedFrom}, which started it, so the switch covers everything started from ${build.startedFrom}.` : ''

const AGENTS_STAY = 'Agents keep running: their terminals live outside Cookrew and reconnect when it is back. Asks in flight are cut off and marked interrupted.'

function agentsLine(build: RemoteBuild): string {
  if (build.agents === 'stop') return 'This build runs agents inside Cookrew, so restarting stops them.'
  if (build.agents === 'keep-not-served') return `${AGENTS_STAY} Served sessions run inside Cookrew, so they end.`
  return AGENTS_STAY
}

export function restartConfirm(build: RemoteBuild, where: RemoteWhere): RemoteConfirm {
  const away = where === 'away' ? ' You lose this view for about a minute, and remote control goes off until someone at the Mac turns it on again.' : ''
  return { title: 'Restart Cookrew?', sentence: `${agentsLine(build)}${away}`, yes: 'Restart Cookrew' }
}

const CHECK: RemoteAction = { id: 'check-again', label: 'Check again' }

/**
 * Whether this browser can send a Mac its password: a page the Mac served
 * itself, or one holding the Mac's connect code (shared/remote-unlock.ts).
 * One that cannot is offered the set-up instead (shared/unlock-grant.ts), which
 * works with the Mac locked too, if a device that can already unlock it says yes.
 */
export type UnlockReach = 'ready' | 'unpaired'

export const UNLOCK_NOT_SET_UP = 'This browser cannot unlock this Mac yet if it locks.'

export const SET_UP_UNLOCK: RemoteAction = { id: 'set-up-unlock', label: 'Set up unlock' }

const settingsJump = (id: RemoteActionId, where: RemoteWhere): RemoteAction => ({
  id,
  label: where === 'here' ? 'Open System Settings' : 'Open it on the Mac for later'
})

const NEXT: Partial<Record<RemoteStateId, string>> = {
  'needs-screen-recording': 'After that, Screen Recording is off too.',
  'needs-restart': 'After that, Cookrew needs a restart to finish turning on Screen Recording.'
}

function permissionView(state: RemoteState, where: RemoteWhere, title: string, jump: RemoteActionId, sentence: string): Omit<RemoteView, 'next'> {
  const away = where === 'away'
  // A grant macOS has not applied yet looks the same as no grant to a process
  // that started before it, so the reader is told before they go round in circles.
  const already = jump === 'open-screen-settings' && !away ? `Already on there? macOS applies it when ${buildName(state.build)} next starts.` : null
  return {
    title,
    sentence: away ? `This needs you at the Mac: ${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}` : sentence,
    actions: [settingsJump(jump, where), CHECK],
    needsYouThere: away,
    note: state.waiting ? 'System Settings is open on the Mac. Cookrew will tell you here when it is ready.' : already
  }
}

function restartView(state: RemoteState, where: RemoteWhere): Omit<RemoteView, 'next'> {
  const name = buildName(state.build)
  const title = 'Restart to finish'
  if (state.build.restart === 'self') {
    const restart: RemoteAction = { id: 'restart', label: 'Restart Cookrew', confirm: restartConfirm(state.build, where) }
    return { title, sentence: `Screen Recording is on, and macOS applies it when ${name} next starts.`, actions: [restart, CHECK], needsYouThere: false, note: null }
  }
  const byHand = `Screen Recording is on, but ${name} cannot restart itself: stop it in its terminal and run npm run dev again.`
  return where === 'away'
    ? { title, sentence: `This needs you at the Mac: ${byHand.charAt(0).toLowerCase()}${byHand.slice(1)}`, actions: [CHECK], needsYouThere: true, note: null }
    : { title, sentence: byHand, actions: [CHECK], needsYouThere: false, note: null }
}

function stateView(state: RemoteState, where: RemoteWhere, now: number, reach: UnlockReach): Omit<RemoteView, 'next'> {
  const seen = state.lastSeenAt === null ? '' : ` (${lastSeenWords(state.lastSeenAt, now)})`
  const plain = (title: string, sentence: string, needsYouThere = false, actions: readonly RemoteAction[] = [CHECK]): Omit<RemoteView, 'next'> => ({
    title,
    sentence,
    actions,
    needsYouThere,
    note: null
  })
  const { settingsName: name } = state.build
  switch (state.id) {
    case 'ready':
      return plain('Ready', 'The screen of this Mac can be shared.', false, [])
    case 'locked':
      if (where === 'away' && state.platform === 'darwin') {
        if (reach === 'unpaired') {
          return plain(
            'This Mac is locked',
            `This browser is not set up to unlock it yet. Set it up from here: a device that can already unlock this Mac approves it, or someone at the Mac does${seen}.`,
            false,
            [SET_UP_UNLOCK, CHECK]
          )
        }
        return plain('This Mac is locked', `Unlock it from here with its password, and the picture comes back by itself${seen}.`, false, [{ id: 'unlock', label: 'Unlock' }, CHECK])
      }
      return plain('This Mac is locked', `It needs someone at the Mac to unlock it, and the picture comes back by itself${seen}.`, true)
    case 'needs-screen-recording':
      return permissionView(state, where, 'Screen Recording is off', 'open-screen-settings', `Turn on ${name} in ${SCREEN_PANE}.${listedWords(state.build)}`)
    case 'needs-accessibility':
      // Linux has no System Settings to send anyone to: the fix is a line in a shell there.
      if (state.platform === 'linux') return plain('xdotool is missing', state.detail ?? LINUX_NO_XDOTOOL, where === 'away')
      // A PC has no Settings page to send anyone to either: its hand is the app's.
      if (state.platform === 'win32') return plain('Cannot click or type here', state.detail ?? WINDOWS_NO_HAND, where === 'away')
      return permissionView(state, where, 'Accessibility is off', 'open-accessibility-settings', `Turn on ${name} in ${ACCESSIBILITY_PANE} to control this Mac.${listedWords(state.build)}`)
    case 'needs-restart':
      return restartView(state, where)
    case 'display-asleep':
      return plain('The display is asleep', `Nothing can be seen until it wakes${seen}.`, false, where === 'away' ? [{ id: 'wake-display', label: 'Wake the display' }, CHECK] : [CHECK])
    case 'unreachable':
      return plain('Cannot reach this Mac', `It may be asleep or off the network${seen}.`)
    case 'window-closed':
      return plain('The window closed', state.detail ?? 'The window this card showed has closed.', false, [
        { id: 'show-the-screen', label: 'Show the screen' },
        { id: 'pick-another', label: 'Pick another window' }
      ])
    case 'unsupported':
      return plain('Cannot share this screen', state.detail ?? 'This machine has no way to share its screen yet.', false, [])
    case 'stopped': {
      const minutes = state.until === null ? 0 : Math.max(1, Math.round((state.until - now) / MINUTE))
      return plain('Stopped at the Mac', `Someone at the Mac ended this session; it can be opened again in ${minutes} min.`, true, [])
    }
  }
}

/** The state as this reader should read it. `now` is for tests; a view is drawn at the time it is drawn. */
export function remoteView(state: RemoteState, where: RemoteWhere, now: number = Date.now(), reach: UnlockReach = 'ready'): RemoteView {
  const view = stateView(state, where, now, reach)
  const word = (sentence: string): string => machineCopy(sentence, state.platform)
  const next = state.then ? (NEXT[state.then] ?? null) : null
  return {
    ...view,
    title: word(view.title),
    sentence: word(view.sentence),
    next: next === null ? null : word(next),
    note: view.note === null ? null : word(view.note)
  }
}

const IDS: readonly RemoteStateId[] = ['ready', 'locked', 'needs-screen-recording', 'needs-restart', 'needs-accessibility', 'display-asleep', 'unreachable', 'window-closed', 'unsupported', 'stopped']

const text = (value: unknown, max: number): string | null => (typeof value === 'string' && value.length <= max ? value : null)
const time = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

/** A state off the wire: the viewer draws buttons from it, so it is read, never trusted as shaped. */
export function parseRemoteState(raw: unknown): RemoteState | null {
  if (typeof raw !== 'object' || raw === null) return null
  const s = raw as Record<string, unknown>
  const build = s.build as Record<string, unknown> | null | undefined
  if (!IDS.includes(s.id as RemoteStateId) || (s.platform !== 'darwin' && s.platform !== 'linux' && s.platform !== 'win32') || typeof build !== 'object' || build === null) return null
  const settingsName = text(build.settingsName, 64)
  if (settingsName === null) return null
  if (build.restart !== 'self' && build.restart !== 'by-hand') return null
  if (build.agents !== 'keep' && build.agents !== 'keep-not-served' && build.agents !== 'stop') return null
  return {
    id: s.id as RemoteStateId,
    platform: s.platform,
    build: { settingsName, startedFrom: text(build.startedFrom, 64), sourceBuild: build.sourceBuild === true, restart: build.restart, agents: build.agents },
    then: IDS.includes(s.then as RemoteStateId) ? (s.then as RemoteStateId) : null,
    detail: text(s.detail, 400),
    lastSeenAt: time(s.lastSeenAt),
    until: time(s.until),
    waiting: s.waiting === true
  }
}

export function parseCardControl(raw: unknown): CardControl | null {
  if (typeof raw !== 'object' || raw === null) return null
  const c = raw as Record<string, unknown>
  const machine: RemotePlatform = c.machine === 'linux' || c.machine === 'win32' ? c.machine : 'darwin'
  return { switchOn: c.switchOn === true, until: time(c.until), heldBy: text(c.heldBy, 120), awake: c.awake === true, machine }
}
