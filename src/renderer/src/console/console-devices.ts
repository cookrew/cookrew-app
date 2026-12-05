/**
 * THE CONSOLE'S MACHINES (0.6.0): the Devices level, with no machine in scope.
 *
 * BEFORE THE GATE the page knows what the registry knows: each machine's
 * name, its platform and whether it holds its line. Nothing from inside any
 * machine is asked for, kept or drawn.
 *
 * PAST THE GATE each machine that can be read is asked for its own summary
 * (`/api/fleet`), at its own address on the relay, with this browser's own
 * key for that machine (relay-machine-call.ts enters its door with the pass
 * when it holds none). One question out per machine, asked again every few
 * seconds WHILE THE LEVEL IS ON SCREEN and at no other time: each question is
 * an exchange through the relay, and a page inside one machine has no use for
 * the others' summaries.
 *
 * A MACHINE THAT CANNOT BE READ SAYS THE ONE THING TO DO, and is not entered:
 * off its line, on a build older than this console speaks to, or refusing
 * this browser in its own words.
 */
import { MIN_MACHINE_VERSION, machineOutdated } from '../../../shared/machine-version'
import { signedOutWords } from '../../../shared/machine-words'
import { sandboxCloudOf, sandboxHostOf, type AccountMachine, type AccountMachines } from '../../../shared/zoom-fleet'
import type { FleetSnapshot } from '../../../shared/fleet'
import { composeFleet, deckOf, snapshotOf, type ZoomCounts, type ZoomFleetMachine } from '../zoom/fleet-compose'
import { machineViewOf } from '../zoom/machine-view'
import type { MachineView } from '../zoom/zoom-model'
import type { MachineBlock } from '../relay-machine-call'
import { needsPairing, SEALED_ONLY_TILE } from '../account-pair-client'

/** A machine's own sentence is shown on the console's page: as its own, and no longer than this. */
const MACHINE_WORDS_MAX = 160

/** The first build that answers at api.cookrew.dev/api/m and lets the console's origin in. */
export { MIN_MACHINE_VERSION }
export const ACCOUNT_EVERY_MS = 60_000
export const SUMMARY_EVERY_MS = 5_000
/** The registry said the session was over: the session renews, and the list is asked for again this soon. */
export const REASK_AFTER_REFUSAL_MS = 5_000

export const DEVICES_COPY = {
  outdated: (name: string): string => `Update Cookrew on ${name}.`,
  offline: (name: string): string => `Open Cookrew on ${name}.`,
  silent: (name: string): string => `${name} is not answering.`,
  reproof: (name: string): string => `${name} did not take this browser’s pass. Sign out and in to prove it’s you again.`,
  says: (name: string, words: string): string => `${name} says: ${words.slice(0, MACHINE_WORDS_MAX)}`,
  noKey: 'This browser has no key for Cookrew. Sign out and in again.',
  unreachable: 'Cookrew’s registry is not answering. What is shown may be out of date.'
} as const

/**
 * locked    before the gate: a name and nothing else
 * offline   not on its line
 * outdated  a build this console cannot talk to
 * blocked   asked, and it did not let this browser in
 * reading   asked, not yet answered
 * live      its own summary is on screen
 */
export type MachineStanding = 'locked' | 'offline' | 'outdated' | 'blocked' | 'reading' | 'live'

export interface ConsoleWorkspace {
  readonly id: string
  readonly name: string
  readonly icon: string | null
  readonly agents: number
  readonly waiting: number
  readonly working: number
}

export interface ConsoleMachine {
  readonly id: string
  readonly name: string
  readonly os: string | null
  readonly online: boolean
  readonly lastSeenAt: number | null
  readonly standing: MachineStanding
  /** The one thing to do about a machine that cannot be read; null otherwise. */
  readonly say: string | null
  readonly workspaces: readonly ConsoleWorkspace[]
  readonly counts: ZoomCounts | null
  /** Live: drawn as the devices stop draws every machine (zoom-model.ts · machineViewOf); null otherwise. */
  readonly view: MachineView | null
  /** A sandbox device: the name of the machine that made it; null for any other. */
  readonly sandboxOn?: string | null
  /** A Cookrew Cloud sandbox: the account that hosts it; null for any other. */
  readonly sandboxCloud?: string | null
}

export interface ConsoleDevicesState {
  readonly status: 'loading' | 'ready' | 'failed'
  readonly machines: readonly ConsoleMachine[]
  readonly error: string | null
}

export interface DevicesDeps {
  /** The account's machines, from the registry. */
  readonly account: () => Promise<AccountMachines>
  /** One machine's own summary, or null. */
  readonly fleetOf: (machineId: string) => Promise<unknown | null>
  /** What stood in the way the last time that machine was asked. */
  readonly why: (machineId: string) => MachineBlock | null
  readonly gateOpen: () => boolean
  /** A machine turned the pass away: the gate looks at whether it still holds one. Never clears it. */
  readonly onReproof: () => void
  /** The registry says the session is over. */
  readonly onSignedOut: () => void
  /**
   * Whether the tab is out of sight, and word when that changes. Out of sight
   * nobody is asked anything: the account's list and every machine's summary
   * went on every 60 s and 5 s in a hidden tab (bytes 0.6.2); back in sight both
   * are asked at once. Absent: always in sight.
   */
  readonly sight?: { readonly hidden: () => boolean; readonly watch: (changed: () => void) => () => void }
}

export interface ConsoleDevices {
  get(): ConsoleDevicesState
  subscribe(listener: () => void): () => void
  /** Signed in: know the account's machines, and keep knowing. Returns its stop. */
  start(): () => void
  /** The level is on screen: read each machine's own summary, and keep reading. Returns its stop. */
  watch(): () => void
  /** The gate opened or closed. */
  gateChanged(): void
  refresh(): void
}

const outdated = machineOutdated

/**
 * THE LINE OVER THE MACHINES WHEN ONE ASKS THIS BROWSER TO PAIR (owner 2026-12-05: a sealed-only machine
 * is opened by pairing, never by signing in). Its tile says one short line and cannot be pressed; this
 * line names it, says the way that exists, and comes with the pair page's link. Null when none asks.
 */
export function pairingBanner(machines: readonly { readonly name: string; readonly say: string | null }[]): string | null {
  const names = machines.filter((machine) => machine.say === SEALED_ONLY_TILE).map((machine) => machine.name)
  if (names.length === 0) return null
  const named = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  const one = names.length === 1
  return `${named} ${one ? 'takes' : 'take'} only sealed connections, and this browser is not paired with ${one ? 'it' : 'them'} yet. On ${one ? 'it' : 'each'}, New device → A phone shows a code; type it on the pair page.`
}

/** Where one machine stands, and what it says about itself when it cannot be read. */
export function standingOf(row: AccountMachine, at: { open: boolean; read: boolean; block: MachineBlock | null }): { standing: MachineStanding; say: string | null } {
  // Signed out is not off (owner 2026-11-11): the registry says which, and each asks for a different thing.
  if (!row.online) return { standing: 'offline', say: row.signedIn === false ? signedOutWords(row.name, row.profile?.os) : DEVICES_COPY.offline(row.name) }
  if (outdated(row.appVersion)) return { standing: 'outdated', say: DEVICES_COPY.outdated(row.name) }
  if (!at.open) return { standing: 'locked', say: null }
  if (at.read) return { standing: 'live', say: null }
  if (at.block?.kind === 'refused') return { standing: 'blocked', say: DEVICES_COPY.says(row.name, at.block.message) }
  // The page's own sentence: whole, and not put in the machine's mouth.
  // A pairing sentence is the banner's to say in full, with its button: the tile says it in one line.
  if (at.block?.kind === 'page') return { standing: 'blocked', say: needsPairing(at.block.message) ? SEALED_ONLY_TILE : at.block.message }
  if (at.block?.kind === 'offline') return { standing: 'blocked', say: DEVICES_COPY.silent(row.name) }
  // One machine not taking the pass is about that machine: the gate, and the others, stand.
  if (at.block?.kind === 'needs-proof') return { standing: 'blocked', say: DEVICES_COPY.reproof(row.name) }
  if (at.block?.kind === 'no-device') return { standing: 'blocked', say: DEVICES_COPY.noKey }
  return { standing: 'reading', say: null }
}

/** A read machine as the devices stop draws it (zoom-model.ts · machineViewOf): its tiles, faces, counts and decks. */
const tilesOf = (m: ZoomFleetMachine): MachineView =>
  machineViewOf({
    id: m.id,
    name: m.name,
    local: false,
    online: m.online,
    detail: m.detail,
    appVersion: m.appVersion,
    os: m.profile?.os ?? null,
    display: m.display ?? null,
    // Each agent by id, name and state, as the desktop's devices stop reads them (use-zoom-fleet.ts · fleetViewOf):
    // its face is then one the keys stand on and a press pops its card (owner, 2026-11-28), not a picture of one.
    workspaces: m.workspaces.map((w) => ({
      id: w.id,
      name: w.name,
      agents: w.agents.map((a) => ({ id: a.id, name: a.name, harness: a.harness, phase: a.phase, task: a.task, reply: a.reply, orch: a.orch, attachments: a.attachments ?? [] })),
      counts: w.counts,
      deck: deckOf(w).map((d) => ({ id: d.id, kind: d.kind, title: d.title, host: d.host ?? null }))
    }))
  })

const readable = (row: AccountMachine): boolean => row.online && !outdated(row.appVersion)

export function createConsoleDevices(deps: DevicesDeps): ConsoleDevices {
  const listeners = new Set<() => void>()
  let rows: readonly AccountMachine[] = []
  let answered = false
  let error: string | null = null
  let snapshots: Readonly<Record<string, FleetSnapshot>> = {}
  let state: ConsoleDevicesState = { status: 'loading', machines: [], error: null }
  let running = 0
  let watching = 0
  let accountTimer: ReturnType<typeof setInterval> | null = null
  let summaryTimer: ReturnType<typeof setInterval> | null = null
  let reaskTimer: ReturnType<typeof setTimeout> | null = null
  const asking = new Set<string>()
  let reproofAsked = false
  /** Machines that did not take the pass: not asked again until there is a new proof to show them. */
  let passRefused: ReadonlySet<string> = new Set()
  /** Machines the list calls online that did not answer, for which the list was asked again: once per loss. */
  let lineLost: ReadonlySet<string> = new Set()
  /** When the list was last asked for because of a loss: several losses close together are one question. */
  let lossAskedAt = Number.NEGATIVE_INFINITY
  let gateWasOpen = false
  /** Bumped when a SUMMARY read must not be filed any more (the gate closed, the level left the screen). */
  let era = 0
  /** Bumped when the account's list must not be filed any more (signed out). The gate has no say in that. */
  let listEra = 0

  const compose = (): void => {
    const open = deps.gateOpen()
    // Before the gate nothing a row carries beyond its name, platform and line is drawn, whatever the registry sent.
    const bare = rows.map((row) => ({ ...row, workspaces: [] }))
    const drawn = new Map(composeFleet({ snapshot: null, link: 'none', list: null, name: null, account: { ok: true, machines: bare }, remote: open ? snapshots : {} }).map((machine) => [machine.id, machine]))
    const machines = bare.map((row): ConsoleMachine => {
      const read = open && snapshots[row.id] !== undefined && readable(row)
      const { standing, say } = standingOf(row, { open, read, block: open ? deps.why(row.id) : null })
      const machine = drawn.get(row.id)
      const live = standing === 'live' && machine !== undefined
      return {
        id: row.id,
        // The registry's name for it, always: a machine does not get to rename itself on this page.
        name: row.name,
        os: row.profile?.os ?? null,
        online: row.online,
        lastSeenAt: row.lastSeenAt,
        standing,
        say,
        workspaces: live
          ? machine.workspaces.map((w) => ({ id: w.id, name: w.name, icon: w.icon, agents: w.agents.length, waiting: w.counts?.waiting ?? 0, working: w.counts?.working ?? 0 }))
          : [],
        counts: live ? machine.counts : null,
        view: live ? tilesOf(machine) : null,
        sandboxOn: sandboxHostOf(row, rows),
        sandboxCloud: sandboxCloudOf(row)
      }
    })
    const status = answered ? 'ready' : error !== null ? 'failed' : 'loading'
    const next: ConsoleDevicesState = { status, machines, error }
    if (JSON.stringify(next) === JSON.stringify(state)) return
    state = next
    for (const listener of listeners) listener()
  }

  const hidden = (): boolean => deps.sight?.hidden() === true
  let unwatchSight: (() => void) | null = null

  const askAccount = async (): Promise<void> => {
    if (hidden() || running === 0) return
    const mine = ++listEra
    const answer = await deps.account().catch((): AccountMachines => ({ ok: false, reason: 'failed' }))
    if (mine !== listEra || running === 0) return
    if (answer.ok) {
      rows = answer.machines
      answered = true
      error = null
      const known = new Set(rows.map((row) => row.id))
      snapshots = Object.fromEntries(Object.entries(snapshots).filter(([id]) => known.has(id)))
      compose()
      return void askSummaries()
    }
    error = DEVICES_COPY.unreachable
    compose()
    if (answer.reason !== 'signed-out') return
    // The session's keeper renews it, or learns the sign-in is over (and this is stopped). Renewed,
    // the list is there for the asking: asked again soon, not at the next minute.
    deps.onSignedOut()
    if (reaskTimer === null) {
      reaskTimer = setTimeout(() => {
        reaskTimer = null
        void askAccount()
      }, REASK_AFTER_REFUSAL_MS)
    }
  }

  const askOne = async (id: string): Promise<void> => {
    if (asking.has(id)) return
    const mine = era
    asking.add(id)
    try {
      const read = snapshotOf(await deps.fleetOf(id).catch(() => null))
      if (mine !== era) return
      if (read !== null) snapshots = { ...snapshots, [id]: read }
      else if (snapshots[id] !== undefined) snapshots = Object.fromEntries(Object.entries(snapshots).filter(([held]) => held !== id))
      // OFF ITS LINE SINCE THE LIST WAS READ. The list is asked for once a minute, and a machine
      // closed meanwhile would be drawn as online, and silent, until then. The registry knows
      // already: it is asked now. Once per loss, so a machine the relay cannot reach while the
      // registry still lists it online is not asked about as fast as the two can answer.
      if (read !== null && lineLost.has(id)) lineLost = new Set([...lineLost].filter((held) => held !== id))
      if (read === null && deps.why(id)?.kind === 'offline' && !lineLost.has(id)) {
        lineLost = new Set([...lineLost, id])
        // No faster than the summaries' own clock: two machines letting go in turn would otherwise
        // each start the next round at once, and the registry would be asked as fast as it answers.
        if (Date.now() - lossAskedAt >= SUMMARY_EVERY_MS) {
          lossAskedAt = Date.now()
          void askAccount()
        }
      }
      if (read === null && deps.why(id)?.kind === 'needs-proof') {
        // Not asked again with the same pass: each ask is its door, through the relay.
        passRefused = new Set([...passRefused, id])
        if (!reproofAsked) {
          reproofAsked = true
          deps.onReproof()
        }
      }
      compose()
    } finally {
      if (mine === era) asking.delete(id)
    }
  }

  const askSummaries = async (): Promise<void> => {
    if (running === 0 || watching === 0 || !deps.gateOpen() || hidden()) return
    await Promise.all(rows.filter((row) => readable(row) && !passRefused.has(row.id)).map((row) => askOne(row.id)))
  }

  const forgetInside = (): void => {
    era += 1
    asking.clear()
    snapshots = {}
  }

  return {
    get: () => state,
    refresh: () => void askAccount(),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    start: () => {
      running += 1
      if (running === 1) {
        gateWasOpen = deps.gateOpen()
        void askAccount()
        accountTimer = setInterval(() => void askAccount(), ACCOUNT_EVERY_MS)
        // Back in sight: the list (and with it the summaries) at once, not at the next tick.
        unwatchSight = deps.sight?.watch(() => {
          if (!hidden()) void askAccount()
        }) ?? null
      }
      let stopped = false
      return () => {
        if (stopped) return
        stopped = true
        running -= 1
        if (running > 0) return
        if (accountTimer !== null) clearInterval(accountTimer)
        accountTimer = null
        unwatchSight?.()
        unwatchSight = null
        if (reaskTimer !== null) clearTimeout(reaskTimer)
        reaskTimer = null
        listEra += 1
        era += 1
        asking.clear()
        // Nobody signed in: nothing of the account is kept for whoever signs in here next.
        rows = []
        answered = false
        error = null
        snapshots = {}
        passRefused = new Set()
        lineLost = new Set()
        lossAskedAt = Number.NEGATIVE_INFINITY
        reproofAsked = false
        compose()
      }
    },
    watch: () => {
      watching += 1
      if (watching === 1) {
        void askSummaries()
        summaryTimer = setInterval(() => void askSummaries(), SUMMARY_EVERY_MS)
      }
      let stopped = false
      return () => {
        if (stopped) return
        stopped = true
        watching -= 1
        if (watching > 0) return
        if (summaryTimer !== null) clearInterval(summaryTimer)
        summaryTimer = null
        // Answers still out belong to a level nobody is looking at.
        era += 1
        asking.clear()
      }
    },
    gateChanged: () => {
      const open = deps.gateOpen()
      // A NEW PROOF (closed, then open) is a reason to ask everyone again. The gate saying once
      // more that it is open is not: reset on that, one machine refusing the pass would be asked,
      // refuse, have the gate look, and be asked again, as fast as the relay answers.
      if (open && !gateWasOpen) {
        reproofAsked = false
        passRefused = new Set()
      }
      if (!open) forgetInside()
      const changed = open !== gateWasOpen
      gateWasOpen = open
      compose()
      if (changed) void askSummaries()
    }
  }
}
