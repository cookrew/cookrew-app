/**
 * A SYSTEM NOTIFICATION FOR EVERYTHING THAT ENTERS THE CAPSULE (owner,
 * 2026-12-24: each time an agent finishes a reply into it, and each artifact
 * that comes into it). The capsule's two lists are what is told, one
 * notification an entry, and a click opens what a press on its row does.
 *
 *   waiting   an agent waits on you          "Atlas needs you"
 *   reply     it replied, and it is unread    "Atlas replied"
 *   artifact  an agent made or changed it     "New note: Plan"
 *
 * index.ts decides the moments (waiting-latch.ts, hitl-moments.ts); this
 * decides what is shown. EVERY one is shown, the window in front or not, and
 * never folded into a count: the system groups an app's own. Not for a served
 * (customer's) workspace. Names only, never a reply, a prompt or a note's
 * words. One notification per agent, its newest; it comes down once the wait is
 * answered or the reply read (settle), wherever that was.
 *
 * AN ARTIFACT ENTERS ONCE: changed again while it is still in the capsule it is
 * the same row there, so it is the same news here (an agent driving a page is
 * one notification, not one a step). Looked at, put off or gone, it has left
 * (settleItem), and its next change enters again. An agent asking the person to
 * act in it (a handoff) is told each time.
 *
 * THE ACCOUNT'S OTHER MACHINES (owner, 2026-11-28): what the capsule holds of
 * them (native/app/remote_notices.go) is told the same way, "in GOAT Team on Mac
 * mini", keyed by machine so two machines' cards never share a notification.
 * Each machine tells the phones of its own, so these are this desktop's only.
 *
 * Pure: the shell (index.ts) supplies Electron's Notification and the facts.
 */

/** The most entries remembered: past it the oldest are forgotten, and would only be told again. */
export const TOLD_MAX = 500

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

/** What a click opens: the card, in its workspace (native/app/note_open.go). */
export interface NoteTarget {
  readonly kind: 'agent' | 'item'
  readonly id: string
  readonly workspaceId: string
  /** Another machine's card: the click enters that machine. */
  readonly machineId?: string
}

export interface ShownNote {
  /** One per agent (`agent:<id>`) or artifact (`item:<id>`). */
  readonly key: string
  readonly title: string
  readonly body: string
  /** A phone's address for it (phone-push.ts): the agent and its workspace; null for an artifact. */
  readonly agentId: string | null
  /** An artifact's: a phone opens its workspace's artifacts. */
  readonly itemId: string | null
  readonly workspaceId: string | null
  /** A wait, or a card handed over: a phone push is sent high urgency (phone-push.ts). */
  readonly urgent: boolean
}

export interface NoteHandle {
  close: () => void
}

export interface NotifierDeps {
  show: (note: ShownNote) => NoteHandle
  enabled: () => boolean
  served: (workspaceId: string) => boolean
}

const AGENT = 'agent:'
const ITEM = 'item:'
/** Another machine's card, never another's: the native app's key for it too (m17RemoteFaceKey). */
export const farId = (machineId: string, id: string): string => `remote:${machineId}:${id}`
const idOf = (m: MomentNote): string => (m.kind === 'artifact' ? m.itemId : m.agentId)
/** A moment's own key: one notification per agent, per artifact (the phone app's line uses the same, note-line.ts). */
export const noteKeyOf = (m: MomentNote): string => `${m.kind === 'artifact' ? ITEM : AGENT}${m.machine ? farId(m.machine.id, idOf(m)) : idOf(m)}`
const targetOf = (m: MomentNote): NoteTarget => ({
  kind: m.kind === 'artifact' ? 'item' : 'agent', id: idOf(m), workspaceId: m.workspaceId, ...(m.machine ? { machineId: m.machine.id } : {})
})
const without = <V>(map: ReadonlyMap<string, V>, key: string): ReadonlyMap<string, V> => (map.has(key) ? new Map([...map].filter(([k]) => k !== key)) : map)

export function noteTitleOf(m: MomentNote): string {
  if (m.kind !== 'artifact') return m.kind === 'waiting' ? `${m.name} needs you` : `${m.name} replied`
  if (m.asks) return `${m.asks.agent} needs you: ${m.asks.reason}`
  const name = m.title.trim()
  const words = m.made ? `New ${m.itemKind}` : `${m.itemKind === 'note' ? 'Note' : 'Browser'} changed`
  return name ? `${words}: ${name}` : words
}

function bodyOf(m: MomentNote): string {
  if (m.kind === 'artifact' && m.asks) return `Open ${m.title} in ${m.workspaceName}, and close it when done`
  return m.machine ? `in ${m.workspaceName} on ${m.machine.name}` : `in ${m.workspaceName}`
}

export interface Notifier {
  notify: (moment: MomentNote) => void
  /** That agent's wait was answered, or its reply read: its notification comes down. Another machine's by its `farId`. */
  settle: (agentId: string) => void
  /** That artifact left the capsule (looked at, put off, gone): so does its notification. */
  settleItem: (itemId: string) => void
  /** That workspace is gone, and every card in it: so are their notifications. */
  settleWorkspace: (workspaceId: string) => void
  /** What a click on that notification opens now; null when what it told is over. */
  target: (key: string) => NoteTarget | null
  /** Take every notification down (the window took focus: the capsule holds them). What is in the capsule is still in it. */
  clear: () => void
}

export function createNotifier(deps: NotifierDeps): Notifier {
  let open: ReadonlyMap<string, NoteHandle> = new Map()
  /** What was told and is not settled: what is in the capsule. */
  let told: ReadonlyMap<string, NoteTarget> = new Map()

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
  const settled = (key: string): void => {
    close(key)
    told = without(told, key)
  }

  return {
    notify(m) {
      // Another machine's inbox already leaves its served workspaces out; this one's ids say nothing of them.
      if (!deps.enabled() || (!m.machine && deps.served(m.workspaceId))) return
      const key = noteKeyOf(m)
      const asking = m.kind === 'artifact' && m.asks !== undefined
      if (m.kind === 'artifact' && !asking && told.has(key)) return
      told = new Map([...without(told, key), [key, targetOf(m)] as const].slice(-TOLD_MAX))
      close(key)
      try {
        const shown = deps.show({
          key,
          title: noteTitleOf(m),
          body: bodyOf(m),
          agentId: m.kind === 'artifact' ? null : m.agentId,
          itemId: m.kind === 'artifact' ? m.itemId : null,
          workspaceId: m.workspaceId,
          urgent: m.kind === 'waiting' || asking
        })
        open = new Map([...open, [key, shown]])
      } catch (error) {
        console.error('A notification could not be shown:', error)
      }
    },
    settle: (agentId) => settled(`${AGENT}${agentId}`),
    settleItem: (itemId) => settled(`${ITEM}${itemId}`),
    settleWorkspace(workspaceId) {
      for (const [key, target] of [...told]) if (target.workspaceId === workspaceId) settled(key)
    },
    target: (key) => told.get(key) ?? null,
    clear() {
      for (const key of [...open.keys()]) close(key)
    }
  }
}
