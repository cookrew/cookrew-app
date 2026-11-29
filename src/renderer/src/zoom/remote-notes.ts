import { useEffect } from 'react'
import { cookrew } from '../api'
import { registerScopeState } from '../machine-scope'
import { machineSeen } from './bar-seen'
import { useRemoteHitl, type RemoteAgentEntry, type RemoteItemEntry } from './remote-hitl'
import { openRemoteFace, readRemoteReply } from './remote-open'

/**
 * WHAT NEEDS YOU ON THE ACCOUNT'S OTHER MACHINES, SAID AS A NOTIFICATION
 * (owner, 2026-11-29: "账户下所有机器"). The bar already holds it
 * (remote-hitl.ts); this tells this desktop's notifier (main/notifier.ts) the
 * moment an entry comes into it, and when it leaves (answered, read, seen,
 * gone), so its notification stands exactly as long as its face does.
 *
 * The first sight of a machine says nothing: what it held before this window
 * knew it is not news (a launch, a machine back after MACHINE_GONE_MS). One
 * read of it failing takes nothing down and forgets nothing. An agent is told
 * again when why it needs you changes; an artifact when an agent changed it
 * again (main says that once while its notification stands).
 *
 * A click (note-open.ts) opens what the second tap on its face does: into that
 * machine, at the card, the reply read or the artifact seen as from the bar.
 */

export interface RemoteNotice {
  readonly key: string
  readonly kind: 'waiting' | 'reply' | 'artifact'
  readonly id: string
  /** The agent's name, or the artifact's title. */
  readonly name: string
  readonly itemKind: 'note' | 'browser' | null
  readonly machineId: string
  readonly machineName: string
  readonly workspaceId: string
  readonly workspaceName: string
}

export interface RemoteInbox {
  readonly agents: readonly RemoteAgentEntry[]
  readonly items: readonly RemoteItemEntry[]
  readonly machines: readonly string[]
  readonly logged: readonly string[]
}

export interface RemoteNoticeDeps {
  tell: (notice: RemoteNotice) => void
  settle: (key: string, kind: 'agent' | 'item') => void
  now?: () => number
}

type Face = { readonly kind: 'agent'; readonly entry: RemoteAgentEntry } | { readonly kind: 'item'; readonly entry: RemoteItemEntry }

interface Held {
  readonly sig: string
  readonly machineId: string
}

interface Side {
  /** key → why it was held and whose it is, as last seen. */
  readonly held: ReadonlyMap<string, Held>
  /** The machines seen once: an entry of any other is its first sight. */
  readonly known: ReadonlySet<string>
  /** machine → since when it has not been read. */
  readonly absent: ReadonlyMap<string, number>
}

const EMPTY: Side = { held: new Map(), known: new Set(), absent: new Map() }
/** How many told faces are kept for a click: past it, the oldest go. */
const FACES_KEPT = 200
/**
 * A machine not read for this long is gone: what it held is settled, and its
 * return is a first sight. Sooner than that it is only a read that failed (a
 * relay hiccup), and what it held is unknown, not gone: nothing is taken down.
 */
export const MACHINE_GONE_MS = 2 * 60_000

function step<E extends { readonly key: string; readonly machineId: string }>(
  side: Side,
  entries: readonly E[],
  read: readonly string[],
  sigOf: (entry: E) => string,
  now: number
): { side: Side; fresh: E[]; gone: string[] } {
  const reading = new Set(read)
  const absent = new Map([...side.known].filter((id) => !reading.has(id)).map((id) => [id, side.absent.get(id) ?? now]))
  const lost = new Set([...absent].filter(([, since]) => now - since >= MACHINE_GONE_MS).map(([id]) => id))
  const known = new Set([...side.known, ...read].filter((id) => !lost.has(id)))
  const seen = new Map(entries.map((entry) => [entry.key, { sig: sigOf(entry), machineId: entry.machineId }]))
  // A machine that only missed a read keeps what it held.
  const carried = [...side.held].filter(([key, was]) => !seen.has(key) && !reading.has(was.machineId) && !lost.has(was.machineId))
  const held = new Map([...carried, ...seen])
  const fresh = entries.filter((entry) => side.known.has(entry.machineId) && side.held.get(entry.key)?.sig !== seen.get(entry.key)?.sig)
  const gone = [...side.held.keys()].filter((key) => !held.has(key))
  return { side: { held, known, absent: new Map([...absent].filter(([id]) => !lost.has(id))) }, fresh, gone }
}

const agentNotice = (e: RemoteAgentEntry): RemoteNotice => ({
  key: e.key, kind: e.why, id: e.agentId, name: e.name, itemKind: null,
  machineId: e.machineId, machineName: e.machineName, workspaceId: e.workspaceId, workspaceName: e.workspaceName
})
const itemNotice = (e: RemoteItemEntry): RemoteNotice => ({
  key: e.key, kind: 'artifact', id: e.id, name: e.title, itemKind: e.kind,
  machineId: e.machineId, machineName: e.machineName, workspaceId: e.workspaceId, workspaceName: e.workspaceName
})

export interface RemoteNotices {
  observe: (inbox: RemoteInbox) => void
  /** The face a notification of that key told, while it is kept. */
  faceOf: (key: string) => Face | null
  reset: () => void
}

export function createRemoteNotices(deps: RemoteNoticeDeps): RemoteNotices {
  let agents = EMPTY
  let items = EMPTY
  let faces: ReadonlyMap<string, Face> = new Map()
  const keep = (key: string, face: Face): void => {
    faces = new Map([...[...faces].filter(([k]) => k !== key), [key, face] as const].slice(-FACES_KEPT))
  }
  return {
    observe(inbox) {
      // Why it needs you, not when: a machine that names no time for a phase must not be told on every read.
      const now = (deps.now ?? Date.now)()
      const a = step(agents, inbox.agents, inbox.machines, (e) => e.why, now)
      const i = step(items, inbox.items, inbox.logged, (e) => String(e.at), now)
      agents = a.side
      items = i.side
      for (const key of a.gone) deps.settle(key, 'agent')
      for (const key of i.gone) deps.settle(key, 'item')
      for (const entry of a.fresh) {
        keep(entry.key, { kind: 'agent', entry })
        deps.tell(agentNotice(entry))
      }
      for (const entry of i.fresh) {
        keep(entry.key, { kind: 'item', entry })
        deps.tell(itemNotice(entry))
      }
    },
    faceOf: (key) => faces.get(key) ?? null,
    reset() {
      // What stands is the last machine's view: taken down with it.
      for (const key of agents.held.keys()) deps.settle(key, 'agent')
      for (const key of items.held.keys()) deps.settle(key, 'item')
      agents = EMPTY
      items = EMPTY
      faces = new Map()
    }
  }
}

let shared: RemoteNotices | null = null
const sharedNotices = (): RemoteNotices =>
  (shared ??= createRemoteNotices({
    tell: (notice) => cookrew().notifyRemote?.(notice),
    settle: (key, kind) => cookrew().settleRemote?.(key, kind)
  }))

// What was told is ONE machine's view of the others: left, the next machine's starts from nothing.
registerScopeState('remote notices', () => shared?.reset())

/** The other machines' inbox, told to this desktop's notifier while a zoom view is mounted (ZoomView.tsx). */
export function useRemoteNotices(): void {
  const remote = useRemoteHitl()
  useEffect(() => sharedNotices().observe(remote), [remote])
}

/** A notification of another machine's card was clicked: into that machine at it. False when it is no longer known. */
export function openNoticed(key: string): boolean {
  const face = sharedNotices().faceOf(key)
  if (!face) return false
  const e = face.entry
  if (face.kind === 'agent') {
    openRemoteFace({ ...e, kind: 'agent', id: face.entry.agentId, name: face.entry.name })
    if (face.entry.why === 'reply') readRemoteReply(e.machineId, face.entry.agentId)
    return true
  }
  openRemoteFace({ ...e, kind: 'item', id: face.entry.id, name: face.entry.title, itemKind: face.entry.kind })
  machineSeen.mark(e.machineId, face.entry.id, face.entry.at)
  return true
}
