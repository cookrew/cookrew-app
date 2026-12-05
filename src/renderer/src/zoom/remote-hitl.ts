import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { FleetSnapshot } from '../../../shared/fleet'
import { HITL_EVENTS_ROUTE, type RemoteMachineAnswer } from '../../../shared/remote-machine-calls'
import { agentHeld, type BookRow, type HitlBook } from '../../../shared/hitl-book'
import { registerScopeState } from '../machine-scope'
import { bookAnswerOf, machineSeen, useHitlClock, type SeenBook } from './bar-seen'
import type { WorkspaceFace } from './bar-reach'
import {
  artifactInbox,
  asLogEvent,
  EMPTY_ARTIFACTS,
  foldArtifacts,
  isArtifactChange,
  type ArtifactEntry,
  type ArtifactState,
  type LogEvent
} from './hitl-artifacts'
import { hitlWant } from './remote-hitl-want'
import { callRemote } from './use-remote-machine'
import { sharedZoomFleet, type RemoteFleetRead } from './use-zoom-fleet'

/**
 * WHAT NEEDS YOU ON THE ACCOUNT'S OTHER MACHINES (owner, 2026-11-16; plan
 * docs/hitl-cross-workspace-2026-11-15 · v6.2 phase 6). The same rule as this
 * machine's, read off each of the others this desktop holds a key for:
 *
 *   AGENTS     its agents waiting on you or with a reply not read, off its
 *              fleet snapshot: the page's one fleet store reads it, slowly while
 *              a bar is mounted (use-zoom-fleet.ts · remoteBackground)
 *   ARTIFACTS  what an agent there made or changed since you looked, off its
 *              own activity log: one allow-listed read on the same slow clock,
 *              the same address each time, so an unchanged log is a 304
 *
 * Every entry is that machine's: keyed by machine and id (never merged by
 * name), seen in that machine's own book (bar-seen.ts · machineSeen: its log's
 * marks, so a look or a dismissal on any surface counts here), opened in that
 * machine's view (remote-open.ts). A served workspace, one its fleet does not
 * name, and a machine that does not answer hold nothing.
 */

export type RemoteMachineRead = RemoteFleetRead

/** One machine's entry, never another's: the face's key in the bar's stacks. */
export const remoteKey = (machineId: string, id: string): string => `remote:${machineId}:${id}`

interface RemotePlace {
  readonly key: string
  readonly machineId: string
  readonly machineName: string
  readonly machineOs: string | null
  readonly workspaceId: string
  readonly workspaceName: string
  readonly workspaceIcon: string | null
}

export interface RemoteAgentEntry extends RemotePlace {
  readonly agentId: string
  readonly name: string
  readonly harness: string
  readonly orch: boolean
  readonly why: 'waiting' | 'reply'
  /** When it came to this phase, on that machine's clock. */
  readonly at: number
  /** That phase's start as its fleet says it (FleetAgent.phaseSince): what a mark on it names; null when unknown. */
  readonly since: number | null
  /** Its reply's first line, else what it is on. */
  readonly line: string | null
}

export interface RemoteItemEntry extends RemotePlace, ArtifactEntry {}

const placeOf = (read: RemoteMachineRead, workspace: { id: string; name: string; icon: string | null }, id: string): RemotePlace => ({
  key: remoteKey(read.id, id),
  machineId: read.id,
  machineName: read.name,
  machineOs: read.snapshot.machine.profile?.os ?? null,
  workspaceId: workspace.id,
  workspaceName: workspace.name,
  workspaceIcon: workspace.icon
})

/** Each other machine's agents waiting on you or with a reply not read; none of a served workspace's. */
export function remoteAgentsOf(reads: readonly RemoteMachineRead[]): RemoteAgentEntry[] {
  return reads.flatMap((read) =>
    read.snapshot.workspaces.flatMap((workspace) => {
      if (workspace.served === true) return []
      return workspace.agents.flatMap((agent): RemoteAgentEntry[] => {
        if (agent.phase !== 'waiting' && agent.phase !== 'replied') return []
        return [{
          ...placeOf(read, workspace, agent.id),
          agentId: agent.id,
          name: agent.name,
          harness: agent.harness,
          orch: agent.orch,
          why: agent.phase === 'waiting' ? 'waiting' : 'reply',
          at: agent.phaseSince ?? read.snapshot.at,
          since: agent.phaseSince,
          line: agent.reply ?? agent.task
        }]
      })
    })
  )
}

/** The faces its book does not hold back now: a wait dismissed or a face put off, with nothing new since. */
export function remoteAgentsShown(entries: readonly RemoteAgentEntry[], bookOf: (machineId: string) => HitlBook, now: number): RemoteAgentEntry[] {
  return entries.filter((e) => !agentHeld(bookOf(e.machineId), { id: e.agentId, why: e.why, since: e.since }, now))
}

/** The most rows one read is folded from: the route asks for fewer. */
const ROWS_MAX = 1000
/**
 * The one read of another machine's log, and the only one its allow-list takes
 * (shared/remote-machine-calls.ts): the same address each time, so its tag
 * answers an unchanged log. Its types are ARTIFACT_TYPES then ENDING_TYPES
 * (tests/hitl-machines.test.ts holds the two lists together).
 */
export const REMOTE_EVENTS_ROUTE = HITL_EVENTS_ROUTE
/**
 * That machine's own starting point (main/hitl-marks.ts, allow-listed:
 * `{ cutoff }`), the one every surface of it counts from. An older machine
 * refuses it: this device's own starting point stands in, as before.
 */
export const REMOTE_CUTOFF_ROUTE = 'api/hitl/cutoff'
/**
 * That machine's book, folded and compacted there (shared/hitl-book.ts ·
 * compactBook; allow-listed: `{ cutoff, rows }`): its starting point and the
 * owner's marks, apart from the log read's 300 rows. Read in each round; where
 * it is not answered 200, REMOTE_CUTOFF_ROUTE is asked instead.
 */
export const REMOTE_BOOK_ROUTE = 'api/hitl/book'

/** The rows of a log read (main/mobile-api.ts · `{ events }`), well-formed ones only. */
export function logRowsOf(body: unknown): LogEvent[] {
  const events = typeof body === 'object' && body !== null ? (body as { events?: unknown }).events : undefined
  if (!Array.isArray(events)) return []
  return events.slice(-ROWS_MAX).flatMap((raw) => asLogEvent(raw) ?? [])
}

const READ: ArtifactState = { ...EMPTY_ARTIFACTS, ready: true }

/** A log read, folded as this machine folds its own (hitl-artifacts.ts · foldArtifacts). */
export const eventsOf = (body: unknown): ArtifactState => foldArtifacts(READ, logRowsOf(body))

const facesOf = (snapshot: FleetSnapshot): ReadonlyMap<string, WorkspaceFace> =>
  new Map(snapshot.workspaces.map((w) => [w.id, { name: w.name, icon: w.icon, ...(w.served === true ? { served: true } : {}) }]))

/** What an agent changed on that machine since you looked there, newest first (hitl-artifacts.ts · artifactInbox). */
export function remoteItemsOf(read: RemoteMachineRead, log: ArtifactState, book: SeenBook, now: number): RemoteItemEntry[] {
  const nowNamed = new Map(read.snapshot.workspaces.map((w) => [w.id, w]))
  return artifactInbox(log.entries.values(), book, { workspaces: facesOf(read.snapshot), here: null, onCanvas: () => false }, now).flatMap((entry) => {
    const workspace = nowNamed.get(entry.workspaceId)
    return workspace ? [{ ...entry, ...placeOf(read, workspace, entry.id), workspaceName: workspace.name }] : []
  })
}

/**
 * One order across this machine and the others: waiting first, then replies
 * and news, newest first within. Each entry's time is its own machine's clock,
 * so between machines the order is only as good as their clocks agree: a few
 * seconds' skew can swap two faces from different machines. Accepted: the
 * order is a hint of what came last, and urgency (waiting first) never depends
 * on a clock.
 */
export function oneOrder<T extends { readonly why: 'waiting' | 'reply' | 'news'; readonly at: number }>(entries: readonly T[]): T[] {
  const rank = (e: T): number => (e.why === 'waiting' ? 0 : 1)
  return [...entries].sort((a, b) => rank(a) - rank(b) || b.at - a.at)
}

/** A machine's mark on a face: its name's first letter. */
export function machineMark(name: string): string {
  const first = Array.from(name.trim())[0]
  return first ? first.toUpperCase() : '?'
}

export const remoteAgentLabel = (e: RemoteAgentEntry): string =>
  `${e.name}, ${e.why === 'waiting' ? 'needs you' : 'replied'}, in ${e.workspaceName}, on ${e.machineName}`

export const remoteItemLabel = (e: RemoteItemEntry): string =>
  `${e.kind === 'browser' ? 'Browser' : 'Note'}: ${e.title}, in ${e.workspaceName}, on ${e.machineName}, new`

// ── the feed of the other machines' logs ───────────────────────────────────

/** The most often one machine's log is read: the fleet's own clock may be faster (the Devices side's 5 s). */
export const HITL_REMOTE_MS = 15_000
/** A round landing a little early is still due: the fleet's clock and this one drift by a read's time. */
const DUE_SLACK_MS = 1_000

export interface RemoteArtifactFeedDeps {
  /** One allow-listed call on another machine (use-remote-machine.ts · callRemote). */
  call: (machineId: string, route: string) => Promise<RemoteMachineAnswer>
  /** The machines that may hold entries: the ones the fleet store reads now (online, readable, answering). */
  machines: () => readonly string[]
  /**
   * The fleet store's reads of the other machines (use-zoom-fleet.ts ·
   * onRemoteRound): each is this feed's tick, so a machine is asked on one
   * rhythm, and only while the fleet is read at all (a bar mounted or the
   * Devices side in sight, the page seen).
   */
  rounds: (listener: (answered: readonly string[]) => void) => () => void
  /** That machine's starting point, null before its first read set one. */
  cutoffOf: (machineId: string) => number | null
  onCutoff: (machineId: string, at: number) => void
  /** Every row of each read, for that machine's book (bar-seen.ts · machineSeen.fold). */
  onRows?: (machineId: string, rows: readonly LogEvent[]) => void
  /**
   * That machine's own starting point, from its book or, where it has none,
   * asked once (REMOTE_CUTOFF_ROUTE); absent = never asked. It wins over this device's.
   */
  onMachineCutoff?: (machineId: string, at: number) => void
  /** That machine's book's rows, each round, before its log (REMOTE_BOOK_ROUTE); absent = the book is never read. */
  onBook?: (machineId: string, rows: readonly BookRow[]) => void
  everyMs?: number
  now?: () => number
}

export interface RemoteArtifactFeed {
  /** Each machine's log as last read, by machine id: the same map until a read changes something. */
  get: () => ReadonlyMap<string, ArtifactState>
  subscribe: (listener: () => void) => () => void
  /** The fleet's machines changed: the ones gone are dropped at once. */
  machinesChanged: () => void
  /** Let go (another machine in scope): nothing more is asked, and what was read is dropped. */
  stop: () => void
}

const sameEntry = (a: ArtifactEntry, b: ArtifactEntry | undefined): boolean =>
  b !== undefined && a.kind === b.kind && a.title === b.title && a.at === b.at && a.workspaceId === b.workspaceId && a.workspaceName === b.workspaceName

const sameLog = (a: ArtifactState | undefined, b: ArtifactState): boolean =>
  a !== undefined && a.entries.size === b.entries.size && [...a.entries.values()].every((entry) => sameEntry(entry, b.entries.get(entry.id)))

/** A log read is the machine's when it answered 200 with a log; anything else is no answer. */
const logOf = (answer: RemoteMachineAnswer): object | null =>
  answer.status === 200 && 'body' in answer && typeof answer.body === 'object' && answer.body !== null ? answer.body : null

/** A machine's own starting point off its answer, else null. */
const cutoffIn = (answer: RemoteMachineAnswer): number | null => {
  const body = logOf(answer) as { cutoff?: unknown } | null
  return body !== null && typeof body.cutoff === 'number' && Number.isFinite(body.cutoff) ? body.cutoff : null
}
/** It answered and said no (an older build, a route it does not have): not asked again. No answer, or a 5xx, is asked again. */
const refusedOutright = (status: number): boolean => status === 200 || (status >= 400 && status < 500)

export function createRemoteArtifactFeed(deps: RemoteArtifactFeedDeps): RemoteArtifactFeed {
  const everyMs = deps.everyMs ?? HITL_REMOTE_MS
  const now = deps.now ?? Date.now
  const listeners = new Set<() => void>()
  const inFlight = new Set<string>()
  /** The machines whose own starting point was had, or refused: not asked again. */
  const cutoffSettled = new Set<string>()
  /** When each machine was last asked: a round before it is due again asks nothing. */
  const askedAt = new Map<string, number>()
  let logs: ReadonlyMap<string, ArtifactState> = new Map()
  let alive = true
  let offRounds: (() => void) | null = null

  const publish = (next: ReadonlyMap<string, ArtifactState>): void => {
    logs = next
    for (const listener of listeners) listener()
  }
  const dropGone = (): void => {
    const held = deps.machines()
    for (const id of askedAt.keys()) if (!held.includes(id)) askedAt.delete(id)
    const kept = [...logs].filter(([id]) => held.includes(id))
    if (kept.length !== logs.size) publish(new Map(kept))
  }
  const land = (machineId: string, body: object | null): void => {
    if (!alive) return
    if (!deps.machines().includes(machineId)) return dropGone()
    // No answer this time (a relay hiccup, a refusal): the last log stands until the machine itself goes.
    if (body === null) return
    const rows = logRowsOf(body)
    // First sight of this machine: its own newest change is the starting point, so what was there is not news.
    if (deps.cutoffOf(machineId) === null) deps.onCutoff(machineId, rows.filter((e) => isArtifactChange(e.type)).reduce((at, e) => Math.max(at, e.timestamp), 0))
    // Its marks first: a read that only says something was looked at changes no artifact.
    deps.onRows?.(machineId, rows)
    const next = foldArtifacts(READ, rows)
    if (sameLog(logs.get(machineId), next)) return
    publish(new Map([...logs, [machineId, next]]))
  }
  /** That machine's own starting point, in the same round as its log, before it: no clock of its own. */
  const askCutoff = async (machineId: string): Promise<void> => {
    if (!deps.onMachineCutoff || cutoffSettled.has(machineId)) return
    const answer = await deps.call(machineId, REMOTE_CUTOFF_ROUTE).catch((): RemoteMachineAnswer => ({ status: 0, body: null }) as RemoteMachineAnswer)
    if (!alive) return
    const at = cutoffIn(answer)
    if (at !== null) {
      cutoffSettled.add(machineId)
      deps.onMachineCutoff(machineId, at)
    } else if (refusedOutright(answer.status)) cutoffSettled.add(machineId)
  }
  /** Its book, in the same round: its starting point and its marks. False where it did not answer 200 with one. */
  const readBook = async (machineId: string): Promise<boolean> => {
    if (!deps.onBook) return false
    const answer = await deps.call(machineId, REMOTE_BOOK_ROUTE).catch((): RemoteMachineAnswer => ({ status: 0, body: null }) as RemoteMachineAnswer)
    if (!alive) return true
    const book = bookAnswerOf(logOf(answer))
    if (!book) return false
    deps.onMachineCutoff?.(machineId, book.cutoff)
    deps.onBook(machineId, book.rows)
    return true
  }
  const readOne = async (machineId: string): Promise<void> => {
    if (inFlight.has(machineId)) return
    inFlight.add(machineId)
    askedAt.set(machineId, now())
    try {
      if (!(await readBook(machineId))) await askCutoff(machineId)
      land(machineId, logOf(await deps.call(machineId, REMOTE_EVENTS_ROUTE).catch(() => ({ status: 0, body: null }))))
    } finally {
      inFlight.delete(machineId)
    }
  }
  const onRound = (answered: readonly string[]): void => {
    if (!alive) return
    dropGone()
    const at = now()
    for (const id of answered) {
      const last = askedAt.get(id)
      if (last === undefined || at - last >= everyMs - DUE_SLACK_MS) void readOne(id)
    }
  }

  return {
    get: () => logs,
    subscribe(listener) {
      listeners.add(listener)
      if (alive && offRounds === null) offRounds = deps.rounds(onRound)
      return () => {
        listeners.delete(listener)
        if (listeners.size > 0) return
        offRounds?.()
        offRounds = null
      }
    },
    machinesChanged: dropGone,
    stop() {
      alive = false
      offRounds?.()
      offRounds = null
      askedAt.clear()
      publish(new Map())
    }
  }
}

const readMachines = (): readonly string[] => sharedZoomFleet().remoteReads().machines.map((m) => m.id)

let shared: RemoteArtifactFeed | null = null
const sharedFeed = (): RemoteArtifactFeed =>
  (shared ??= createRemoteArtifactFeed({
    call: (machineId, route) => callRemote(machineId, 'GET', route),
    machines: readMachines,
    rounds: (listener) => sharedZoomFleet().onRemoteRound(listener),
    cutoffOf: (machineId) => machineSeen.get(machineId).cutoff,
    onCutoff: (machineId, at) => machineSeen.cutoff(machineId, at),
    onMachineCutoff: (machineId, at) => machineSeen.machineCutoff(machineId, at),
    onBook: (machineId, rows) => machineSeen.fold(machineId, rows),
    onRows: (machineId, rows) => {
      machineSeen.fold(machineId, rows)
      // What this device's old book held of it goes to it, once (bar-seen.ts).
      void machineSeen.handOver(machineId)
    }
  }))

// Read through the keys of the machine in scope: left, it stops, and the next read makes the next one's.
registerScopeState(
  'hitl machines',
  () => {
    shared?.stop()
    shared = null
  },
  'stop'
)

/** Test seam: the feed now, made if none. */
export const remoteArtifactFeedNow = (): RemoteArtifactFeed => sharedFeed()

// ── the hook ────────────────────────────────────────────────────────────────

export interface RemoteHitl {
  readonly agents: readonly RemoteAgentEntry[]
  readonly items: readonly RemoteItemEntry[]
  /** Every agent and artifact the other machines still hold, in or out of the inbox: a card on one stays open. */
  readonly known: ReadonlySet<string>
  /** The machines whose agents are read now, and the ones whose log is: what is not there yet is unknown, not gone (remote-notes.ts). */
  readonly machines: readonly string[]
  readonly logged: readonly string[]
}

const agentSig = (e: RemoteAgentEntry): string => [e.key, e.why, e.at, e.since, e.name, e.line, e.workspaceName, e.workspaceIcon, e.machineName].join('\u0000')
const itemSig = (e: RemoteItemEntry): string => [e.key, e.at, e.title, e.kind, e.workspaceName, e.workspaceIcon, e.machineName].join('\u0000')

/** The last list while nothing a face draws changed: the bar does not redraw on every poll. */
function useSteady<T>(list: readonly T[], sig: (e: T) => string): readonly T[] {
  const last = useRef<{ list: readonly T[]; key: string } | null>(null)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const key = useMemo(() => list.map(sig).join('\u0001'), [list])
  if (last.current === null || last.current.key !== key) last.current = { list, key }
  return last.current.list
}

const asIs = (key: string): string => key

const knownOf = (reads: readonly RemoteMachineRead[], logs: ReadonlyMap<string, ArtifactState>): ReadonlySet<string> =>
  new Set([
    ...reads.flatMap((read) => read.snapshot.workspaces.flatMap((w) => w.agents.map((a) => remoteKey(read.id, a.id)))),
    ...[...logs].flatMap(([machineId, log]) => [...log.entries.keys()].map((id) => remoteKey(machineId, id)))
  ])

/**
 * The other machines' share of the bar (BarGroups.tsx): held while mounted, so
 * they are read at all only while a bar is, and the page is seen.
 */
export function useRemoteHitl(): RemoteHitl {
  useEffect(() => hitlWant.claim(), [])
  const fleet = sharedZoomFleet()
  const reads = useSyncExternalStore(fleet.subscribe, fleet.remoteReads, fleet.remoteReads)
  const feed = sharedFeed()
  const logs = useSyncExternalStore(feed.subscribe, feed.get, feed.get)
  const seenAt = useSyncExternalStore(machineSeen.subscribe, machineSeen.version, machineSeen.version)
  // The time faces are judged at: moved when a snooze runs out (bar-seen.ts).
  const clock = useHitlClock()
  const ids = reads.machines.map((m) => m.id).join(' ')
  useEffect(() => feed.machinesChanged(), [feed, ids])
  const agents = useSteady(
    useMemo(
      () => remoteAgentsShown(remoteAgentsOf(reads.machines), (machineId) => machineSeen.get(machineId).book, clock),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [reads, seenAt, clock]
    ),
    agentSig
  )
  const items = useSteady(
    useMemo(
      () => reads.machines.flatMap((read) => {
        const log = logs.get(read.id)
        return log ? remoteItemsOf(read, log, machineSeen.get(read.id), clock) : []
      }),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [reads, logs, seenAt, clock]
    ),
    itemSig
  )
  // The same set while the same agents and artifacts are held: a busy machine's status line is no change here.
  const knownNow = useMemo(() => [...knownOf(reads.machines, logs)].sort(), [reads, logs])
  const known = useSteady(knownNow, asIs)
  const knownSet = useMemo(() => new Set(known), [known])
  const machines = useSteady(useMemo(() => reads.machines.map((m) => m.id), [reads]), asIs)
  const logged = useSteady(useMemo(() => reads.machines.map((m) => m.id).filter((id) => logs.has(id)), [reads, logs]), asIs)
  return useMemo(() => ({ agents, items, known: knownSet, machines, logged }), [agents, items, knownSet, machines, logged])
}
