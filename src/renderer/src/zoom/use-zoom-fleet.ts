/**
 * THE ZOOM'S DEVICES, from real data: what the navigator's "devices" and
 * "device" stops draw. Two feeds, joined per machine:
 *
 *   this desktop   its own fleet feed (subscribeZoomFleet: a snapshot, then
 *                  deltas, folded as /me folds its streams): every workspace,
 *                  focused or background, with its agents, their wired notes
 *                  and browsers, the loose tray and the counts. Until the feed
 *                  lands, or on a surface without one, its workspace list by name.
 *   the account    every desktop the registry lists for the signed-in account
 *                  (zoomFleetMachines): name, presence, kind, workspace names.
 *                  Another Mac's agents are not readable from here — that takes
 *                  that Mac's own pairing token — so its workspaces are names
 *                  with counts unknown (null), never zeros.
 *
 * One store per window, started by its first reader and stopped a moment after
 * its last (StrictMode's mount-unmount-mount must not redial). Out of sight the
 * feed closes (an open stream holds the board's sampler on main) and the
 * account is not asked; in sight again, both come back.
 */
import { registerScopeState, scopeNeedsMachine, subscribeMachineScope } from '../machine-scope'
import { useSyncExternalStore } from 'react'
import type { FleetEvent, FleetSnapshot, MachineDisplay } from '../../../shared/fleet'
import type { AccountMachine, AccountMachines, AccountMachinesRefusal } from '../../../shared/zoom-fleet'
import { foldFleet } from '../../../shared/fleet-fold'
import { machineOutdated } from '../../../shared/machine-version'
import { cookrew, type CookrewApi } from '../api'
import { zoomStore } from './zoom-store'
import { composeFleet, deckOf, snapshotOf, type FleetParts, type ZoomCounts, type ZoomFleet, type ZoomMachineDetail } from './fleet-compose'
import { hitlWant } from './remote-hitl-want'
import { notificationsOn } from '../notify-switch'

export * from './fleet-compose'

export const LOAD_GRACE_MS = 2_500
export const STOP_GRACE_MS = 1_000
/** The registry's presence is asked again on this clock while in sight. */
export const ACCOUNT_REFRESH_MS = 60_000
export const RETRY_MS = 2_000
export const RETRY_MAX_MS = 30_000

export const REMOTE_READ_MS = 5_000
/** The other machines, read for the HITL bar alone (phase 6): a third of the Devices pace. */
export const REMOTE_BACKGROUND_MS = 15_000
/** How often they are read with the window out of sight, for this desktop's notifications alone. */
export const REMOTE_AWAY_MS = 30_000

const ACCOUNT_SENTENCE: Partial<Record<AccountMachinesRefusal, string>> = {
  offline: 'Your other devices could not be listed: cookrew.dev did not answer.',
  refused: 'Your other devices could not be listed: cookrew.dev refused.',
  malformed: 'Your other devices could not be listed: cookrew.dev sent an answer this app cannot read.',
  failed: 'Your other devices could not be asked for.'
}

export const LOCAL_UNREADABLE = 'This desktop’s workspaces could not be read.'

// ── the store ───────────────────────────────────────────────────────────────

export type FleetApi = Partial<Pick<CookrewApi, 'subscribeZoomFleet' | 'zoomFleetMachines' | 'listWorkspaces' | 'machineName' | 'machineFleetOf'>>

/** Whether the window is out of sight, and word when that changes. */
export interface Sight {
  hidden: () => boolean
  watch: (changed: () => void) => () => void
}

export interface FleetStoreOptions {
  graceMs?: number
  stopGraceMs?: number
  refreshMs?: number
  /** The first retry after a refused feed; each next one doubles, up to RETRY_MAX_MS. */
  retryMs?: number
  sight?: Sight | null
  /**
   * Which of the account's other machines may be asked for their fleet. Absent
   * = every one that is online. The console passes its version floor
   * (shared/machine-version.ts): a machine too old is drawn by name and asked
   * nothing, here as on the console's own Devices level.
   */
  readable?: (row: AccountMachine) => boolean
  /**
   * Are the other machines drawn right now? Absent = always. They are read on
   * REMOTE_READ_MS only while they are, and at once when they come into sight
   * (bytes 0.6.2): the page's own store passes the zoom's Devices side
   * (devicesInSight), the one place another machine's fleet is drawn since
   * every device moved onto one canvas. What was read stays drawn meanwhile.
   */
  remoteWanted?: Wanted
  /**
   * Are the other machines wanted for something not drawn, read at the slower
   * REMOTE_BACKGROUND_MS (phase 6): the page's store passes the HITL bar's want
   * (remote-hitl-want.ts). Absent = never. Read at the Devices pace whenever
   * `remoteWanted` holds too; the same reads, tags and 304s either way.
   */
  remoteBackground?: Wanted
  /**
   * Are the other machines wanted while the window is OUT OF SIGHT, read at the
   * slowest REMOTE_AWAY_MS (owner, 2026-11-29: notifications for every machine
   * of the account): the page's store passes "a bar is mounted and this
   * desktop's notifications are on" (remote-notes.ts tells them). Absent =
   * never, as before: hidden, nothing is read.
   */
  remoteAway?: Wanted
}

export interface Wanted {
  now: () => boolean
  watch: (changed: () => void) => () => void
}

/** One other machine of the account as its own fleet answered, for the HITL bar (zoom/remote-hitl.ts). */
export interface RemoteFleetRead {
  readonly id: string
  readonly name: string
  readonly snapshot: FleetSnapshot
}

export interface RemoteFleetReads {
  /** Every other machine read now: online, readable, and answering at the last read. */
  readonly machines: readonly RemoteFleetRead[]
}

export interface ZoomFleetStore {
  subscribe: (listener: () => void) => () => void
  get: () => ZoomFleet
  /**
   * The machine this page talks to is another one now (machine-scope.ts).
   * What was read through the last one is let go of (its feed, its workspace
   * list, its name, and the account's list as it answered it, which says
   * which row is "this one"), the feed is closed, and answers still on their
   * way are dropped; `resume` reads the one now in scope.
   */
  turn: () => void
  resume: () => void
  /** The other machines as last read: the same object until a read or the account's list changes. */
  remoteReads: () => RemoteFleetReads
  /**
   * Told after each read of the other machines, with the ones that answered:
   * the HITL bar's log reads ride this clock (remote-hitl.ts), so one machine
   * is asked on one rhythm, not two.
   */
  onRemoteRound: (listener: (answered: readonly string[]) => void) => () => void
}

const NO_READS: RemoteFleetReads = Object.freeze({ machines: Object.freeze([]) as readonly RemoteFleetRead[] })

/**
 * The other machines that answered, by the account's name for them; never this
 * one, and never one the account now lists offline or that may not be read: what
 * it said last is no news of it now.
 */
function readsOf(parts: Pick<FleetParts, 'account' | 'remote'>, mayRead: (row: AccountMachine) => boolean): RemoteFleetReads {
  const rows = parts.account?.ok ? parts.account.machines : []
  const machines = rows.flatMap((row) => {
    const snapshot = row.current || !row.online || !mayRead(row) ? undefined : parts.remote?.[row.id]
    return snapshot ? [{ id: row.id, name: (row.name || snapshot.machine.name).replace(/\.local$/i, ''), snapshot }] : []
  })
  return machines.length === 0 ? NO_READS : { machines }
}

interface State extends FleetParts {
  listFailed: boolean
  graceOver: boolean
}

const isAnswer = (value: unknown): value is AccountMachines =>
  typeof value === 'object' && value !== null && typeof (value as { ok?: unknown }).ok === 'boolean'

export function createZoomFleetStore(api: () => FleetApi, options: FleetStoreOptions = {}): ZoomFleetStore {
  const { graceMs = LOAD_GRACE_MS, stopGraceMs = STOP_GRACE_MS, refreshMs = ACCOUNT_REFRESH_MS, retryMs = RETRY_MS, sight = null } = options
  const listeners = new Set<() => void>()
  let state: State = { snapshot: null, link: 'connecting', list: null, name: null, account: null, listFailed: false, graceOver: false }
  let fleet: ZoomFleet = { machines: composeFleet(state), error: null, loading: true }
  let accountKey = ''
  let running = false
  let release: (() => void) | null = null
  let generation = 0
  let retries = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let graceTimer: ReturnType<typeof setTimeout> | null = null
  let stopTimer: ReturnType<typeof setTimeout> | null = null
  let refreshTimer: ReturnType<typeof setInterval> | null = null
  let remoteTimer: ReturnType<typeof setInterval> | null = null
  /** The pace the other machines are read at now; null while they are not. */
  let remoteEvery: number | null = null
  let reads: { account: FleetParts['account']; remote: FleetParts['remote']; readable: string; value: RemoteFleetReads } | null = null
  const roundListeners = new Set<(answered: readonly string[]) => void>()
  const mayRead = options.readable ?? ((): boolean => true)
  let remoteKey = ''
  let readingRemote = false
  let unwatch: (() => void) | null = null
  let asking = false
  /**
   * Which machine's turn this is. Every question below is put to "this
   * machine" or names which row is it; an answer that comes back after the
   * machine changed (`turn`) belongs to the last one and is dropped.
   */
  let turns = 0

  const derive = (s: State): ZoomFleet => {
    const hasAccount = typeof api().zoomFleetMachines === 'function'
    const localSettled = s.snapshot !== null || (s.link === 'none' && (s.list !== null || s.listFailed))
    const accountSettled = !hasAccount || s.account !== null
    const localError = s.snapshot === null && s.list === null && s.listFailed && s.link === 'none' ? LOCAL_UNREADABLE : null
    const accountError = s.account && !s.account.ok ? (ACCOUNT_SENTENCE[s.account.reason] ?? null) : null
    return {
      machines: composeFleet(s),
      error: [localError, accountError].filter(Boolean).join(' ') || null,
      loading: !s.graceOver && !(localSettled && accountSettled)
    }
  }

  const set = (patch: Partial<State>): void => {
    state = { ...state, ...patch }
    fleet = derive(state)
    for (const listener of listeners) listener()
  }

  // ── the feed ──
  const closeFeed = (): void => {
    generation += 1
    release?.()
    release = null
    if (retryTimer !== null) clearTimeout(retryTimer)
    retryTimer = null
    if (state.link === 'live') set({ link: 'connecting' })
  }

  const retry = (): void => {
    const delay = Math.min(retryMs * 2 ** retries, RETRY_MAX_MS)
    retries += 1
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (running && !sight?.hidden()) openFeed()
    }, delay)
  }

  const onEvent = (event: FleetEvent): void => {
    const folded = foldFleet(state.snapshot, event)
    if (folded.ok) {
      retries = 0
      set({ snapshot: folded.snapshot, link: 'live' })
      return
    }
    // A missed delta cannot be rebuilt from the ones after it: reopen, which starts on a snapshot.
    closeFeed()
    openFeed()
  }

  function openFeed(): void {
    if (release !== null || retryTimer !== null) return
    const subscribe = api().subscribeZoomFleet
    if (!subscribe) {
      if (state.link !== 'none') set({ link: 'none' })
      return
    }
    const mine = ++generation
    let refusedEarly = false
    let opened: () => void
    try {
      opened = subscribe(
        (event) => {
          if (mine === generation) onEvent(event)
        },
        () => {
          if (mine !== generation) return
          if (release === null) {
            refusedEarly = true
            return
          }
          closeFeed()
          retry()
        }
      )
    } catch {
      // Nobody to ask (the console, between machines): as a surface with no feed.
      if (state.link !== 'none') set({ link: 'none' })
      return
    }
    if (refusedEarly) {
      opened()
      retry()
      return
    }
    release = opened
  }

  // ── the account and the local list ──
  const askAccount = async (): Promise<void> => {
    const ask = api().zoomFleetMachines
    if (!ask || asking) return
    const mine = turns
    asking = true
    let answer: AccountMachines
    try {
      const raw: unknown = await ask()
      answer = isAnswer(raw) ? raw : { ok: false, reason: 'malformed' }
    } catch (error) {
      if (mine === turns) console.error('The account’s desktops could not be asked for:', error)
      answer = { ok: false, reason: 'failed' }
    } finally {
      if (mine === turns) asking = false
    }
    if (mine !== turns) return
    // Asked again on a clock: an unchanged answer is no change, so readers keep the same fleet.
    const key = JSON.stringify(answer)
    if (key === accountKey) return
    accountKey = key
    set({ account: answer })
    // The machines are known now: read the ones this desktop holds a key for, if they are drawn or the bar wants them.
    if (remoteWanted() || backgroundWanted()) void askRemote()
  }

  /** The account's other machines, each read through the key this desktop holds for it. */
  const askRemote = async (): Promise<void> => {
    const read = api().machineFleetOf
    const rows = state.account?.ok ? state.account.machines.filter((row) => !row.current && row.online && mayRead(row)) : []
    // None left to read (the last went offline, or below the floor): what they said last is let go of.
    if (rows.length === 0 && state.remote !== undefined && Object.keys(state.remote).length > 0) {
      remoteKey = JSON.stringify({})
      set({ remote: {} })
    }
    if (!read || readingRemote || rows.length === 0) return
    const mine = turns
    readingRemote = true
    try {
      const answers = await Promise.all(rows.map(async (row) => [row.id, snapshotOf(await read(row.id).catch(() => null))] as const))
      // Read through the last machine's keys, of the rows that were "the others" then.
      if (mine !== turns) return
      const remote = Object.fromEntries(answers.filter((pair): pair is readonly [string, FleetSnapshot] => pair[1] !== null))
      const key = JSON.stringify(remote)
      if (key !== remoteKey) {
        remoteKey = key
        set({ remote })
      }
      const answered = Object.keys(remote)
      for (const listener of roundListeners) listener(answered)
    } finally {
      if (mine === turns) readingRemote = false
    }
  }

  const askLocal = async (): Promise<void> => {
    const { listWorkspaces, machineName } = api()
    const mine = turns
    // An api that refuses to be asked at all (nobody in scope) is no answer, like one that fails.
    const asked = <T,>(ask: (() => Promise<T>) | undefined): Promise<T | null> => {
      try {
        return ask ? ask().then((value) => value, () => null) : Promise.resolve(null)
      } catch {
        return Promise.resolve(null)
      }
    }
    const [list, name] = await Promise.all([asked(listWorkspaces), asked(machineName)])
    if (mine !== turns) return
    set({ list: list ?? state.list, listFailed: list === null && state.list === null, name: name ?? state.name })
  }

  const refresh = (): void => {
    void askAccount()
    // Without a feed, the list is all there is of this desktop: keep it current too.
    if (state.link === 'none') void askLocal()
  }

  const remoteWanted = (): boolean => options.remoteWanted?.now() ?? true
  const backgroundWanted = (): boolean => options.remoteBackground?.now() ?? false
  /** The pace the other machines should be read at: while the page is in sight, drawn fast, wanted by the bar slowly. */
  const remotePace = (): number | null => {
    if (!running) return null
    if (sight?.hidden()) return options.remoteAway?.now() ? REMOTE_AWAY_MS : null
    if (remoteWanted()) return REMOTE_READ_MS
    return backgroundWanted() ? REMOTE_BACKGROUND_MS : null
  }
  const stopRemote = (): void => {
    if (remoteTimer !== null) clearInterval(remoteTimer)
    remoteTimer = null
    remoteEvery = null
  }
  /** The other machines' clock: at once when it starts or speeds up, never an extra read when it slows. */
  const followRemote = (): void => {
    const pace = remotePace()
    if (pace === remoteEvery) return
    const sooner = remoteEvery === null || (pace !== null && pace < remoteEvery)
    stopRemote()
    if (pace === null) return
    remoteEvery = pace
    if (sooner) void askRemote()
    remoteTimer = setInterval(() => {
      // Out of sight the account's own clock is stopped: a machine come online then is learnt of here.
      if (sight?.hidden()) void askAccount()
      void askRemote()
    }, pace)
  }
  let unwatchRemote: (() => void) | null = null
  let unwatchBackground: (() => void) | null = null
  let unwatchAway: (() => void) | null = null

  const wake = (): void => {
    openFeed()
    refresh()
    refreshTimer ??= setInterval(refresh, refreshMs)
    followRemote()
  }
  const sleep = (): void => {
    closeFeed()
    if (refreshTimer !== null) clearInterval(refreshTimer)
    refreshTimer = null
    // Stopped, unless they are wanted out of sight (remoteAway): then on, at that pace.
    followRemote()
  }

  const onSight = (): void => {
    if (!running) return
    if (sight?.hidden()) sleep()
    else wake()
  }

  /** How long a machine may take to say anything before the view stops saying it is loading. */
  const startGrace = (): void => {
    if (graceTimer !== null) clearTimeout(graceTimer)
    graceTimer = setTimeout(() => {
      graceTimer = null
      // Already loaded: the grace changes nothing a reader sees, so nobody is told.
      if (fleet.loading) set({ graceOver: true })
      else state = { ...state, graceOver: true }
    }, graceMs)
  }

  const start = (): void => {
    if (stopTimer !== null) clearTimeout(stopTimer)
    stopTimer = null
    if (running) return
    running = true
    if (sight) unwatch = sight.watch(onSight)
    if (options.remoteWanted) unwatchRemote = options.remoteWanted.watch(followRemote)
    if (options.remoteBackground) unwatchBackground = options.remoteBackground.watch(followRemote)
    if (options.remoteAway) unwatchAway = options.remoteAway.watch(followRemote)
    startGrace()
    void askLocal()
    if (!sight?.hidden()) wake()
    // Started out of sight: the others are still read, if wanted there (remoteAway).
    else followRemote()
  }

  const stop = (): void => {
    stopTimer = setTimeout(() => {
      stopTimer = null
      if (listeners.size > 0) return
      running = false
      sleep()
      if (graceTimer !== null) clearTimeout(graceTimer)
      graceTimer = null
      unwatch?.()
      unwatch = null
      unwatchRemote?.()
      unwatchRemote = null
      unwatchBackground?.()
      unwatchBackground = null
      unwatchAway?.()
      unwatchAway = null
    }, stopGraceMs)
  }

  return {
    subscribe: (listener) => {
      listeners.add(listener)
      start()
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) stop()
      }
    },
    get: () => fleet,
    remoteReads: () => {
      // Which may be read can change with no new answer (the floor is the scope's): it is part of the key.
      const rows = state.account?.ok ? state.account.machines : []
      const readable = rows.filter((row) => !row.current && row.online && mayRead(row)).map((row) => row.id).join(' ')
      if (reads && reads.account === state.account && reads.remote === state.remote && reads.readable === readable) return reads.value
      const value = readsOf(state, mayRead)
      // A new answer that names the same machines with the same snapshots is no change to the bar.
      const same = reads !== null && sameReads(reads.value, value)
      reads = { account: state.account, remote: state.remote, readable, value: same && reads ? reads.value : value }
      return reads.value
    },
    onRemoteRound: (listener) => {
      roundListeners.add(listener)
      return () => void roundListeners.delete(listener)
    },
    turn: () => {
      closeFeed()
      retries = 0
      // Questions still out were put to the last machine: their answers are dropped, and the next may ask at once.
      turns += 1
      asking = false
      readingRemote = false
      // The account is asked again, and its last answer let go of: it says
      // which row is "this one", and kept, the next machine's own feed would
      // be drawn under the last machine's id until the next answer.
      accountKey = ''
      remoteKey = ''
      // Loading again, for a grace of its own, which ends whether or not anything is read next
      // (with no machine in scope nothing is, and "loading" must still end).
      state = { ...state, graceOver: false }
      if (running) startGrace()
      else if (graceTimer !== null) {
        clearTimeout(graceTimer)
        graceTimer = null
      }
      set({ snapshot: null, link: 'connecting', list: null, name: null, listFailed: false, account: null, remote: undefined })
    },
    resume: () => {
      if (!running) return
      void askLocal()
      if (!sight?.hidden()) {
        openFeed()
        refresh()
      }
    }
  }
}

const sameReads = (a: RemoteFleetReads, b: RemoteFleetReads): boolean =>
  a.machines.length === b.machines.length &&
  a.machines.every((m, i) => m.id === b.machines[i].id && m.name === b.machines[i].name && m.snapshot === b.machines[i].snapshot)

// ── the hook ────────────────────────────────────────────────────────────────

/**
 * THE DEVICES SIDE OF THE ZOOM PATH (bytes 0.6.2): from just past the device
 * stop out to the devices stop, every machine is drawn in one row; at the device
 * stop and deeper the camera is inside one. Reading starts as the zoom leaves
 * the device stop, so the row is current by the time it is seen.
 */
export const devicesInSightAt = (v: number): boolean => v < -1

export const devicesInSight = {
  now: (): boolean => devicesInSightAt(zoomStore.get().v),
  watch: (changed: () => void): (() => void) => {
    let was = devicesInSight.now()
    return zoomStore.subscribe(() => {
      const now = devicesInSight.now()
      if (now === was) return
      was = now
      changed()
    })
  }
}

export const documentSight: Sight = {
  hidden: () => document.visibilityState === 'hidden',
  watch: (changed) => {
    document.addEventListener('visibilitychange', changed)
    return () => document.removeEventListener('visibilitychange', changed)
  }
}

let shared: ZoomFleetStore | null = null
// Let go of while the old machine is in scope; read again once the new one
// is. It closes a feed and tells its readers, so it goes with what stops.
registerScopeState('zoom fleet', () => shared?.turn(), 'stop')
// On the console with no machine in scope there is no "this machine" to read.
subscribeMachineScope((scope) => {
  if (!scopeNeedsMachine(scope) || scope.machineId !== null) shared?.resume()
})
/** The page's one fleet store, made when somebody first reads it. */
export const sharedZoomFleet = (): ZoomFleetStore => {
  // On the console, a machine below the floor is asked nothing (shared/machine-version.ts).
  shared ??= createZoomFleetStore(() => cookrew(), {
    sight: documentSight,
    readable: (row) => !scopeNeedsMachine() || !machineOutdated(row.appVersion),
    // Other machines are drawn only on the Devices side: read there at its pace.
    remoteWanted: devicesInSight,
    // And slowly while the HITL bar is mounted (phase 6: zoom/remote-hitl.ts), for what needs you there.
    remoteBackground: hitlWant,
    // And out of sight, slower still, while this desktop's notifications would say it (remote-notes.ts).
    remoteAway: {
      now: () => hitlWant.now() && notificationsOn.now(),
      watch: (changed) => {
        const offBar = hitlWant.watch(changed)
        const offSwitch = notificationsOn.watch(changed)
        return () => {
          offBar()
          offSwitch()
        }
      }
    }
  })
  return shared
}
const subscribe = (listener: () => void): (() => void) => sharedZoomFleet().subscribe(listener)
const getFleet = (): ZoomFleet => sharedZoomFleet().get()

/** Every device of the owner, this one first and seated live; the same object until something changes. */
export function useZoomFleet(): ZoomFleet {
  return useSyncExternalStore(subscribe, getFleet)
}

// ── what the zoom view draws of it ──────────────────────────────────────────

/**
 * The fleet as the zoom view draws it: each machine's name and state, each
 * workspace's name, icon, counts and its agents' harness and phase. The
 * fleet itself changes on every fleet delta, a working agent's reply and
 * status line included, and the zoom view re-rendered for each (about ten
 * times a second at the full stop, profiled 2026-11-01) to draw none of it.
 */
export interface ZoomFleetView {
  machines: {
    id: string
    name: string
    local: boolean
    online: boolean
    detail: ZoomMachineDetail
    /** The build it runs: what the console's floor is judged by on the devices stop (machine-why.ts). */
    appVersion: string | null
    /** False when the registry says nobody is signed in on it (machine-why.ts says what to do then). */
    signedIn?: boolean
    os: string | null
    display: MachineDisplay | null
    workspaces: { id: string; name: string; icon: string | null; agents: { id: string; name: string; harness: string; phase: string; task: string | null; reply: string | null; orch: boolean; attachments: { kind: 'browser' | 'note' }[] }[]; counts: ZoomCounts | null; deck: { id: string; kind: 'browser' | 'note'; title: string; host: string | null; owners: string[] }[]; slots?: Record<string, string> }[]
  }[]
}

export function fleetViewOf(fleet: ZoomFleet): ZoomFleetView {
  return {
    machines: fleet.machines.map((m) => ({
      id: m.id,
      name: m.name,
      local: m.local,
      online: m.online,
      detail: m.detail,
      appVersion: m.appVersion,
      ...(m.signedIn === undefined ? {} : { signedIn: m.signedIn }),
      os: m.profile?.os ?? null,
      ...(m.sandboxOn ? { sandboxOn: m.sandboxOn } : {}),
      ...(m.sandboxCloud ? { sandboxCloud: m.sandboxCloud } : {}),
      display: m.display ?? null,
      workspaces: m.workspaces.map((w) => {
        const owners = new Map<string, string[]>()
        for (const agent of w.agents) {
          for (const item of agent.attachments ?? []) {
            owners.set(item.id, [...(owners.get(item.id) ?? []), agent.id])
          }
        }
        return {
          id: w.id,
          name: w.name,
          icon: w.icon,
          agents: w.agents.map((a) => ({ id: a.id, name: a.name, harness: a.harness, phase: a.phase, task: a.task, reply: a.reply, orch: a.orch, attachments: a.attachments ?? [] })),
          counts: w.counts,
          deck: deckOf(w).map((d) => ({ id: d.id, kind: d.kind, title: d.title, host: d.host ?? null, owners: owners.get(d.id) ?? [] })),
          // The crew as the hand arranged it, on the machine (crew-slots.ts · fromFeed).
          ...(w.slots ? { slots: w.slots } : {})
        }
      })
    }))
  }
}

/** The same view object until something in it changes. */
export function createFleetViewReader(read: () => ZoomFleet): () => ZoomFleetView {
  let lastFleet: ZoomFleet | null = null
  let lastView: ZoomFleetView | null = null
  let lastKey = ''
  return () => {
    const fleet = read()
    if (fleet === lastFleet && lastView) return lastView
    lastFleet = fleet
    const view = fleetViewOf(fleet)
    const key = JSON.stringify(view)
    if (lastView && key === lastKey) return lastView
    lastView = view
    lastKey = key
    return view
  }
}

const getFleetView = createFleetViewReader(getFleet)

export function useZoomFleetView(): ZoomFleetView {
  return useSyncExternalStore(subscribe, getFleetView)
}

