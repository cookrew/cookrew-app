import type { RoomMessage } from '../../../../shared/room'
import type { ChatRoomNow } from '../../../../shared/room-chat'
import type { RoomAction, RoomTask } from '../../../../shared/room-work'

/**
 * THE ROOM'S WORK, READ FROM ITS MESSAGES (gulpill shared room): people record
 * thoughts, pick some, and hand them to an agent; the agent's task travels the
 * same chat stream as snapshots, each a message carrying `task`. Pure: every
 * surface (the member's view, the owner's sheet, tests) reads the room's work
 * from here and nowhere else.
 *
 *   a task        the newest snapshot of one task id (highest revision wins),
 *                 drawn ONCE, where its first snapshot was said
 *   an artifact   a task with at least one version: its Markdown, versioned
 *   waiting       a task that needs a person (waiting_input / waiting_review):
 *                 counted apart from artifacts and agents, never mixed in
 */

/** A room message as the work contract extends it; every field is absent on an older sandbox. */
export type WorkMessage = RoomMessage & {
  readonly replyTo?: number
  readonly thought?: true
  readonly task?: RoomTask
}

export type WorkAgent = { readonly id: string; readonly name: string; readonly status: string }
export type WorkRoom = ChatRoomNow & { readonly workAgents?: readonly WorkAgent[] }
export type TaskState = RoomTask['state']
export type Decision = Extract<RoomAction, { kind: 'decide' }>['decision']

/** One task as the room shows it: its newest snapshot and the message it first appeared at. */
export interface RoomTaskView {
  readonly task: RoomTask
  /** The message id of its first snapshot: where its card stands in the feed. */
  readonly anchorId: number
  /** When it first appeared. */
  readonly firstAt: number
}

/** A task a line was a source of, and where that task's card stands. */
export type TaskLink = { readonly id: string; readonly anchorId: number }

export type FeedItem =
  | { readonly kind: 'message'; readonly message: WorkMessage; readonly tasks: readonly TaskLink[] }
  | { readonly kind: 'task'; readonly view: RoomTaskView }

/** The work face is on only when the sandbox says which agents work (workAgents) AND the page can act. */
export function roomWorkOn(room: ChatRoomNow | null, api: { readonly chatAction?: unknown }): room is WorkRoom & { workAgents: readonly WorkAgent[] } {
  return room !== null && Array.isArray((room as WorkRoom).workAgents) && typeof api.chatAction === 'function'
}

const isTask = (value: unknown): value is RoomTask => {
  if (typeof value !== 'object' || value === null) return false
  const row = value as Record<string, unknown>
  return typeof row.id === 'string' && typeof row.revision === 'number' && typeof row.state === 'string' && Array.isArray(row.versions) && Array.isArray(row.sourceIds)
}

export const taskOf = (message: WorkMessage): RoomTask | null => (isTask(message.task) ? message.task : null)

/** Every task once, newest snapshot, ordered by its first event. */
export function tasksOf(messages: readonly WorkMessage[]): readonly RoomTaskView[] {
  const byId = new Map<string, RoomTaskView>()
  const ordered = [...messages].sort((a, b) => a.id - b.id)
  for (const message of ordered) {
    const task = taskOf(message)
    if (task === null) continue
    const held = byId.get(task.id)
    if (held === undefined) byId.set(task.id, { task, anchorId: message.id, firstAt: message.at })
    else if (task.revision >= held.task.revision) byId.set(task.id, { ...held, task })
  }
  return [...byId.values()].sort((a, b) => a.anchorId - b.anchorId)
}

/** The feed: people's and agents' lines in order, each task once at its first snapshot, later snapshots folded in. */
export function feedOf(messages: readonly WorkMessage[], tasks: readonly RoomTaskView[] = tasksOf(messages)): readonly FeedItem[] {
  const anchors = new Map(tasks.map((view) => [view.anchorId, view]))
  const sourcesOf = new Map<number, TaskLink[]>()
  for (const view of tasks) for (const id of view.task.sourceIds) sourcesOf.set(id, [...(sourcesOf.get(id) ?? []), { id: view.task.id, anchorId: view.anchorId }])
  const ordered = [...messages].sort((a, b) => a.id - b.id)
  return ordered.flatMap((message): FeedItem[] => {
    const anchored = anchors.get(message.id)
    if (anchored !== undefined) return [{ kind: 'task', view: anchored }]
    if (taskOf(message) !== null) return []
    return [{ kind: 'message', message, tasks: sourcesOf.get(message.id) ?? [] }]
  })
}

export const WAITING: ReadonlySet<TaskState> = new Set(['waiting_input', 'waiting_review'])
export const ACTIVE: ReadonlySet<TaskState> = new Set(['queued', 'running', 'waiting_input', 'waiting_review'])

export const artifactsOf = (tasks: readonly RoomTaskView[]): readonly RoomTaskView[] => tasks.filter((view) => view.task.versions.length > 0)
export const waitingOf = (tasks: readonly RoomTaskView[]): readonly RoomTaskView[] => tasks.filter((view) => WAITING.has(view.task.state))

export const latestVersion = (task: RoomTask): RoomTask['versions'][number] | null =>
  task.versions.reduce<RoomTask['versions'][number] | null>((best, one) => (best === null || one.number > best.number ? one : best), null)

/** An artifact's name: its newest version's first heading, else the task's own words, one line. */
export function artifactTitle(task: RoomTask): string {
  const text = latestVersion(task)?.text ?? ''
  const heading = /^#{1,6}\s+(.+)$/m.exec(text)?.[1]?.trim()
  const words = heading || task.instruction.split('\n')[0]?.trim() || task.expected
  return words.length > 60 ? `${words.slice(0, 59)}…` : words
}

/** Was the newest version adopted? Adopting is not publishing: it only marks the version the room settled on. */
export const adopted = (task: RoomTask): boolean => task.resolution?.decision === 'accept'

export interface WorkCounts {
  readonly artifacts: number
  readonly agents: number
  readonly waiting: number
}

export function workCounts(room: WorkRoom, tasks: readonly RoomTaskView[]): WorkCounts {
  return { artifacts: artifactsOf(tasks).length, agents: room.workAgents?.length ?? 0, waiting: waitingOf(tasks).length }
}

/**
 * WHO MAY ACT. The sandbox is the authority (it refuses anyone else); this only
 * decides what to offer. The owner may; a member may while collaboration is on.
 * A decision is the requester's or the owner's; `me` null (a member's page that
 * does not know its own name) offers it and lets the sandbox say no.
 */
export const mayStart = (room: ChatRoomNow): boolean => room.state === 'open' && (room.role === 'owner' || room.collab)

export function mayDecide(room: ChatRoomNow, task: RoomTask, me: string | null): boolean {
  if (!mayStart(room)) return false
  if (room.role === 'owner') return true
  return me === null || me === task.requestedBy
}

/** Who is asked to decide, as a sentence names them. */
export const deciderOf = (room: ChatRoomNow, task: RoomTask): string => task.requestedBy || room.owner

/** The decisions a state offers; nothing else is sent. */
export function decisionsFor(state: TaskState): readonly Decision[] {
  switch (state) {
    case 'waiting_input':
      return ['answer', 'stop']
    case 'waiting_review':
      return ['accept', 'revise', 'stop']
    case 'queued':
    case 'running':
      return ['stop']
    case 'failed':
      return ['retry']
    case 'done':
      return ['revise']
    default:
      return []
  }
}

/* ── one line diff for comparing versions ──────────────────────────────────── */

export type DiffLine = { readonly kind: 'same' | 'add' | 'drop'; readonly text: string }

/** The longest-common-subsequence diff of two texts by line; long texts fall back to drop-all/add-all. */
export function diffLines(before: string, after: string, max = 2000): readonly DiffLine[] {
  const a = before.split('\n')
  const b = after.split('\n')
  if (a.length * b.length > max * max) return [...a.map((text) => ({ kind: 'drop' as const, text })), ...b.map((text) => ({ kind: 'add' as const, text }))]
  const table: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
  const out: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] })
      i++
      j++
    } else if (table[i + 1][j] >= table[i][j + 1]) out.push({ kind: 'drop', text: a[i++] })
    else out.push({ kind: 'add', text: b[j++] })
  }
  while (i < a.length) out.push({ kind: 'drop', text: a[i++] })
  while (j < b.length) out.push({ kind: 'add', text: b[j++] })
  return out
}

/* ── submissions: once each ────────────────────────────────────────────────── */

/** A fresh request id: one per submission, kept through its retries so the sandbox takes it once. */
export function newRequestId(): string {
  const maker = globalThis.crypto as { randomUUID?: () => string } | undefined
  if (maker?.randomUUID) return maker.randomUUID()
  return `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * THE SUBMISSION GATE: a key (a handoff's preview, or a task's revision and
 * decision) has one request id until the sandbox takes it, and one request in
 * flight. A second press while one flies is dropped; a retry after a failure
 * sends the SAME id, so a request the sandbox took but whose answer was lost is
 * not taken twice.
 */
export interface SubmitGate {
  /** The id to send for this key, or null while one is in flight. */
  begin(key: string): string | null
  /** The answer came: ok forgets the id (the next submission is a new one), a failure keeps it for the retry. */
  end(key: string, ok: boolean): void
  flying(key: string): boolean
}

export function createSubmitGate(make: () => string = newRequestId): SubmitGate {
  const ids = new Map<string, string>()
  const flying = new Set<string>()
  return {
    begin: (key) => {
      if (flying.has(key)) return null
      const id = ids.get(key) ?? make()
      ids.set(key, id)
      flying.add(key)
      return id
    },
    end: (key, ok) => {
      flying.delete(key)
      if (ok) ids.delete(key)
    },
    flying: (key) => flying.has(key)
  }
}

/** A decision's key: one task, one revision, one decision. A stale revision is a different key the sandbox refuses. */
export const decisionKey = (task: Pick<RoomTask, 'id' | 'revision'>, decision: Decision): string => `decide:${task.id}:${task.revision}:${decision}`
