/**
 * DESKTOP NOTIFICATIONS FOR WHAT NEEDS YOU (owner, 2026-11-16: "三端通知",
 * notify on "等你 + 回复"; plan docs/hitl-cross-workspace-2026-11-15 · v6.2
 * phase 3). THEY ARE THE BAR'S INBOX, SAID WHILE YOU ARE AWAY (owner,
 * 2026-11-28): what the bar's two groups hold (zoom/BarGroups.tsx) is what is
 * told, and a click opens what a tap on its face in the bar would.
 *
 *   waiting   an agent waits on you          "Atlas needs you"
 *   reply     it replied, and it is unread    "Atlas replied"
 *   artifact  an agent made or changed it     "New note: Plan"
 *
 * index.ts decides the moments (waiting-latch.ts, hitl-moments.ts); this
 * decides what is shown. Quiet while the window has focus (the HITL bar and the
 * chime are there) and for a served (customer's) workspace. Names only, never
 * a reply, a prompt or a note's words. One notification per agent, the newest;
 * it comes down once the wait is answered or the reply read (settle), wherever
 * that was. One per artifact: changed again while its notification stands, it
 * is the same news (the bar holds one face for it too), so an agent driving a
 * page does not raise a banner per step. Past BURST_SIZE of them in a minute,
 * one notification says how many, and it keeps counting until the window takes
 * focus; an artifact joining it is counted without raising the banner again
 * (an agent opening ten pages is one banner, not ten). Silent: the chime is
 * the sound.
 *
 * THE ACCOUNT'S OTHER MACHINES (owner, 2026-11-28): what the bar holds of them
 * (renderer: zoom/remote-notes.ts) is told the same way, "in GOAT Team on Mac
 * mini", keyed by machine so two machines' cards never share a notification;
 * its click enters that machine at the card. Each machine tells the phones of
 * its own, so these are this desktop's only (index.ts).
 *
 * A CLICK (`target`): the agent or the artifact, in its workspace, asked for
 * when the click lands. The burst's is the bar's first face: a waiting agent
 * before a reply before an artifact, the newest of each, of those still
 * unanswered then; with all of them answered, it only brings the window up.
 *
 * Pure: the shell (index.ts) supplies Electron's Notification and the facts.
 */

export const BURST_SIZE = 3
export const BURST_WINDOW_MS = 60_000

/** Another machine of the account, when the moment is one of its cards'. */
export interface MomentMachine {
  readonly id: string
  readonly name: string
}

export interface AgentMoment {
  readonly kind: 'waiting' | 'reply'
  readonly machine?: MomentMachine
  readonly agentId: string
  readonly name: string
  readonly workspaceId: string
  readonly workspaceName: string
}

export interface ArtifactMoment {
  readonly kind: 'artifact'
  readonly machine?: MomentMachine
  readonly itemId: string
  readonly itemKind: 'note' | 'browser'
  /** Made just now, not changed. */
  readonly made: boolean
  /** The card's name when the agent changed it. */
  readonly title: string
  readonly workspaceId: string
  readonly workspaceName: string
  /**
   * An agent asks the person to act in this card (a browser handoff): the
   * notification says so, urgent as a wait, and opens the card.
   */
  readonly asks?: { readonly agent: string; readonly reason: string }
}

export type MomentNote = AgentMoment | ArtifactMoment

/** What a click opens: the card, in its workspace (renderer: zoom/note-open.ts). */
export interface NoteTarget {
  readonly id: string
  readonly workspaceId: string
  /** Another machine's card: the click enters that machine. */
  readonly machineId?: string
}

export interface ShownNote {
  /** One per agent (`agent:<id>`) or artifact (`item:<id>`), or the burst's own. */
  readonly key: string
  readonly title: string
  readonly body: string
  /** A phone's address for it (phone-push.ts): the agent and its workspace; null for the burst. */
  readonly agentId: string | null
  /** An artifact's: a phone opens its workspace's artifacts. */
  readonly itemId: string | null
  readonly workspaceId: string | null
  /** A wait, or a burst that holds one: a phone push is sent high urgency (phone-push.ts). */
  readonly urgent: boolean
}

export interface NoteHandle {
  close: () => void
}

export interface NotifierDeps {
  show: (note: ShownNote) => NoteHandle
  focused: () => boolean
  enabled: () => boolean
  served: (workspaceId: string) => boolean
  now: () => number
}

/** What was told and still needs you: where its click goes, and its place in the bar's order. */
interface Told {
  readonly target: NoteTarget
  /** Waiting 0, a reply 1, an artifact 2: the bar's order of urgency. */
  readonly rank: number
  readonly at: number
}

const BURST_KEY = 'burst'
const AGENT = 'agent:'
const ITEM = 'item:'
const RANK: Readonly<Record<MomentNote['kind'], number>> = { waiting: 0, reply: 1, artifact: 2 }
/** Another machine's card, never another's: the renderer's key for it too (zoom/remote-hitl.ts · remoteKey). */
export const farId = (machineId: string, id: string): string => `remote:${machineId}:${id}`
const idOf = (m: MomentNote): string => (m.kind === 'artifact' ? m.itemId : m.agentId)
/** A moment's own key: one notification per agent, per artifact (the phone app's line uses the same, note-line.ts). */
export const noteKeyOf = (m: MomentNote): string => `${m.kind === 'artifact' ? ITEM : AGENT}${m.machine ? farId(m.machine.id, idOf(m)) : idOf(m)}`
const targetOf = (m: MomentNote): NoteTarget => ({ id: idOf(m), workspaceId: m.workspaceId, ...(m.machine ? { machineId: m.machine.id } : {}) })
const without = <V>(map: ReadonlyMap<string, V>, key: string): ReadonlyMap<string, V> => (map.has(key) ? new Map([...map].filter(([k]) => k !== key)) : map)
const counted = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

export function noteTitleOf(m: MomentNote): string {
  if (m.kind !== 'artifact') return m.kind === 'waiting' ? `${m.name} needs you` : `${m.name} replied`
  if (m.asks) return `${m.asks.agent} needs you: ${m.asks.reason}`
  const name = m.title.trim()
  const words = m.made ? `New ${m.itemKind}` : `${m.itemKind === 'note' ? 'Note' : 'Browser'} changed`
  return name ? `${words}: ${name}` : words
}

/** The burst's words: what it counts, agents, artifacts or both. */
function burstTitle(keys: ReadonlySet<string>): string {
  const agents = [...keys].filter((key) => key.startsWith(AGENT)).length
  const items = keys.size - agents
  if (items === 0) return `${agents} agents need you`
  if (agents === 0) return `${counted(items, 'artifact')} ${items === 1 ? 'is' : 'are'} new`
  return `${counted(agents, 'agent')} and ${counted(items, 'artifact')} need you`
}

export function createNotifier(deps: NotifierDeps): {
  notify: (moment: MomentNote) => void
  /** That agent's wait was answered, or its reply read: its notification comes down. Another machine's by its `farId`. */
  settle: (agentId: string) => void
  /** That artifact is gone (deleted, closed): so is its notification. */
  settleItem: (itemId: string) => void
  /** That workspace is gone, and every card in it: so are their notifications. */
  settleWorkspace: (workspaceId: string) => void
  /** What a click on that notification opens now; null when nothing it told still needs you. */
  target: (key: string) => NoteTarget | null
  /** Take every notification down (the window took focus: the bar holds them). */
  clear: () => void
} {
  let open: ReadonlyMap<string, NoteHandle> = new Map()
  /** key → when it was last notified, for the burst count. */
  let recent: ReadonlyMap<string, number> = new Map()
  /** The keys the burst's notification counts, until the window takes focus. */
  let folded: ReadonlySet<string> = new Set()
  /** What was told and is not settled, until the window takes focus. */
  let told: ReadonlyMap<string, Told> = new Map()

  const close = (key: string): void => {
    const handle = open.get(key)
    if (!handle) return
    open = without(open, key)
    try {
      handle.close()
    } catch {
      // Already gone from the notification centre.
    }
  }
  const show = (note: ShownNote): void => {
    close(note.key)
    try {
      open = new Map([...open, [note.key, deps.show(note)]])
    } catch (error) {
      console.error('A notification could not be shown:', error)
    }
  }
  /** The bar's first face of what still needs you: the most urgent, the newest of it. */
  const first = (): NoteTarget | null => [...told.values()].sort((a, b) => a.rank - b.rank || b.at - a.at)[0]?.target ?? null
  const settled = (key: string): void => {
    close(key)
    told = without(told, key)
  }

  return {
    notify(m) {
      // Another machine's inbox already leaves its served workspaces out; this one's ids say nothing of them.
      if (!deps.enabled() || deps.focused() || (!m.machine && deps.served(m.workspaceId))) return
      const now = deps.now()
      const key = noteKeyOf(m)
      // An artifact changed again under its standing notification: the same news, said once.
      const asking = m.kind === 'artifact' && m.asks !== undefined
      const standing = m.kind === 'artifact' && !asking && open.has(key)
      told = new Map([...told, [key, { target: targetOf(m), rank: asking ? RANK.waiting : RANK[m.kind], at: now }]])
      if (standing) return
      recent = new Map([...[...recent].filter(([, at]) => now - at < BURST_WINDOW_MS), [key, now]])
      if (folded.size === 0 && recent.size <= BURST_SIZE) {
        return show({
          key,
          title: noteTitleOf(m),
          body: asking ? `Open ${m.kind === 'artifact' ? m.title : ''} in ${m.workspaceName}, and close it when done` : m.machine ? `in ${m.workspaceName} on ${m.machine.name}` : `in ${m.workspaceName}`,
          agentId: m.kind === 'artifact' ? null : m.agentId,
          itemId: m.kind === 'artifact' ? m.itemId : null,
          workspaceId: m.workspaceId,
          urgent: m.kind === 'waiting' || asking
        })
      }
      // A burst: the single ones come down, and one counts them until the window takes focus.
      const count = new Set([...folded, ...recent.keys()])
      for (const standingKey of [...open.keys()]) if (standingKey !== BURST_KEY) close(standingKey)
      if (count.size === folded.size && open.has(BURST_KEY)) return
      folded = count
      // An artifact joining a burst that stands is counted, and said with the next agent's.
      if (m.kind === 'artifact' && !asking && open.has(BURST_KEY)) return
      // Urgent as its most urgent: a burst of replies and artifacts alone is no wait.
      const urgent = [...count].some((counted) => told.get(counted)?.rank === RANK.waiting)
      show({ key: BURST_KEY, title: burstTitle(count), body: 'Open Cookrew to see them in the bar', agentId: null, itemId: null, workspaceId: null, urgent })
    },
    settle(agentId) {
      settled(`${AGENT}${agentId}`)
    },
    settleItem(itemId) {
      settled(`${ITEM}${itemId}`)
    },
    settleWorkspace(workspaceId) {
      for (const [key, was] of [...told]) if (was.target.workspaceId === workspaceId) settled(key)
    },
    target(key) {
      return key === BURST_KEY ? first() : (told.get(key)?.target ?? null)
    },
    clear() {
      for (const key of [...open.keys()]) close(key)
      recent = new Map()
      folded = new Set()
      told = new Map()
    }
  }
}
