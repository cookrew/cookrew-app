import { AGENT_USERNAME, ROOM_TEXT_MAX, type RoomAuthor, type RoomMessage } from '../../shared/room'
import type { RoomAction, RoomDecision, RoomTask, RoomTaskState } from '../../shared/room-work'
import { notRunText, type RoomAskOptions, type RunVerdict } from './room-agent'
import { ROOM_EMPTY_REPLY } from './room-ask'
import { ROOM_KEPT_MAX, type RoomLog, type RoomMessageExtras } from './room-log'
import {
  followUpPrompt,
  oneLine,
  readReply,
  startPrompt,
  taskIdOf,
  TASK_ERROR_MAX,
  TASK_EXPECTED_MAX,
  TASK_INSTRUCTION_MAX,
  TASK_SOURCES_MAX,
  withVersion
} from './room-work-text'

/**
 * THE ROOM'S WORK (gulpill: people jot thoughts, an agent picks them up): a
 * member records a thought, chooses some of the room's lines and hands them to
 * one of the room's agents, and decides what comes back. Every change is a
 * message appended to the room's chat (room-log.ts) carrying the task's whole
 * snapshot, so the room's own reads and stream (routes.ts) carry the work, and
 * the newest snapshot of a task id is its state — after a refresh, a dropped
 * stream or a restart alike.
 *
 *   record  a thought (`thought: true`): kept, never an ask (room-agent.ts).
 *   start   { requestId, sourceIds, agentId, instruction, expected }: one task,
 *           once per requester and requestId; the same id again with the same
 *           payload answers the task (200), with another payload 409.
 *   decide  { requestId, taskId, revision, decision, text? } by the owner or the
 *           task's requester, at the revision they saw: a stale revision is 409
 *           with the task as it stands (two people deciding at once: one wins);
 *           the same requestId again answers what it did (200), or 409 when its
 *           payload differs. After a restart, which forgets requestIds, the same
 *           person's same decision at the same revision is still read as a repeat.
 *
 * CONSENT IS THE ROOM'S, AS FOR `@agent`: a member starts or steers work only
 * while the owner's collaboration is on (room-collab.ts); with it off, only the
 * owner does, and only on the owner's own lines. Each run is checked again at
 * its turn (mayRun: consent, standing, the room's state, now). Only the lines
 * the requester chose go to the agent, nothing else of the room.
 *
 * ONE TASK AT A TIME PER AGENT CARD, the rest waiting in order (at most
 * TASK_WAITING_MAX). A task waiting for a person frees its card. A running turn
 * cannot be interrupted or paused from here: `stop` on a running task cancels
 * it and says so, and its reply is set aside when it comes.
 */

export interface WorkAgent {
  readonly id: string
  readonly name: string
  readonly status: string
}

export interface RoomWorkDeps {
  readonly log: RoomLog
  /** The agent cards a task may go to: the room's workspace's, now. */
  readonly agents: () => readonly WorkAgent[]
  /** The only card the existing collaboration grant lets guests operate. */
  readonly sharedAgent: () => string | null
  /** Ask one of those cards (room-ask.ts); its reply, or a throw. */
  readonly ask: (cardId: string, prompt: string, asker: RoomAuthor, options?: RoomAskOptions) => Promise<string>
  /** May this person's run go now, and is the room shared with the agent (room-service.ts · mayRun)? */
  readonly mayRun: (trigger: RoomMessage) => Promise<RunVerdict>
  /** Collaboration on now (consent and hosted); any doubt reads off. */
  readonly collabOn: () => Promise<boolean>
  readonly owner: () => string | null
  readonly roomName: () => string
  readonly now?: () => number
}

export type WorkAnswer =
  | { readonly ok: true; readonly status: 200 | 201; readonly message: RoomMessage }
  | { readonly ok: false; readonly status: number; readonly error: string; readonly message?: RoomMessage }

export interface RoomWork {
  /** One action by the caller the door let in; the routes checked rate, membership and the room's state. */
  act(author: RoomAuthor, action: RoomAction, admit?: () => WorkAnswer | null): Promise<WorkAnswer>
  /** The agents a task may go to, each `working` while one of its tasks runs. */
  agents(): readonly WorkAgent[]
  /** Tasks left running by a restart fail (retry them); those waiting are queued again. Once, after wiring. */
  recover(): void
  /** Settles once no task runs (tests, shutdown). */
  idle(): Promise<void>
}

/** Tasks one card holds waiting at most, besides the one it runs. */
export const TASK_WAITING_MAX = 8
/** Tasks remembered at most: the oldest finished ones go first. */
export const TASKS_KEPT_MAX = 500

export const TASK_ERRORS = {
  restarted: 'The sandbox restarted while the agent worked on this. Retry it.',
  failed: 'The agent could not finish this just now. Retry it.',
  empty: 'The agent ran but said nothing the room can show.',
  agentGone: 'That agent is no longer in this room.',
  sourceGone: 'A chosen note is no longer in the room’s memory.',
  sourcesNeedCollab: 'Not run: this task carries members’ notes, and collaboration is off in this room.',
  stoppedRunning: 'Stopped from the room. The agent’s turn already under way could not be interrupted; its reply is set aside.'
} as const

const AGENT: RoomAuthor = { username: AGENT_USERNAME, role: 'agent' }
const ACTIVE: readonly RoomTaskState[] = ['queued', 'running', 'waiting_input', 'waiting_review']

/** What a run asks: the task's first prompt, or a person's answer or revision in the same card's session. */
type Plan = { readonly kind: 'start' } | { readonly kind: 'answer' | 'revise'; readonly by: string; readonly text: string }
interface Decided {
  /** Absent for a decision read back after a restart. */
  readonly requestId?: string
  readonly taskId: string
  readonly from: number
  readonly by: string
  readonly decision: RoomDecision
  readonly text: string
  readonly message: RoomMessage
}
interface Held {
  readonly message: RoomMessage
  readonly task: RoomTask
  readonly plan: Plan
  readonly decided: readonly Decided[]
}
interface CardQueue {
  readonly running: string | null
  readonly waiting: readonly string[]
}

const fail = (status: number, error: string, message?: RoomMessage): WorkAnswer => ({ ok: false, status, error, ...(message ? { message } : {}) })
const sameIds = (a: readonly number[], b: readonly number[]): boolean => a.length === b.length && a.every((one, at) => one === b[at])
const textOf = (raw: string | undefined): string => (raw ?? '').trim()
const without = <K, V>(map: ReadonlyMap<K, V>, key: K): Map<K, V> => new Map([...map].filter(([one]) => one !== key))

export function createRoomWork(deps: RoomWorkDeps): RoomWork {
  const now = deps.now ?? Date.now
  let held: ReadonlyMap<string, Held> = new Map()
  let queues: ReadonlyMap<string, CardQueue> = new Map()
  /** The run each running task is on: a reply from an older run (one stopped, then retried) is set aside. */
  let runs: ReadonlyMap<string, number> = new Map()
  let runCount = 0
  /** Each decision by `username\nrequestId`: a repeat answers what it did. */
  let decisionsBy: ReadonlyMap<string, Decided> = new Map()
  let inFlight: ReadonlySet<Promise<void>> = new Set()

  const roleOf = (username: string): RoomAuthor['role'] => (username === deps.owner() ? 'owner' : 'guest')
  const queueOf = (cardId: string): CardQueue => queues.get(cardId) ?? { running: null, waiting: [] }
  const setQueue = (cardId: string, queue: CardQueue): void => {
    queues = new Map([...queues, [cardId, queue]])
  }
  const messageById = (id: number): RoomMessage | null => {
    const found = deps.log.after(id - 1, 1)[0]
    return found !== undefined && found.id === id ? found : null
  }

  const keep = (task: RoomTask, message: RoomMessage, change: { readonly plan?: Plan; readonly decided?: Decided } = {}): void => {
    const sent = change.decided
    if (sent?.requestId !== undefined) {
      // Bounded like the tasks: the oldest requestIds are forgotten first.
      decisionsBy = new Map([...[...decisionsBy].slice(-(TASKS_KEPT_MAX * 4 - 1)), [`${sent.by}\n${sent.requestId}`, sent]])
    }
    const before = held.get(task.id)
    const next: Held = { message, task, plan: change.plan ?? before?.plan ?? { kind: 'start' }, decided: change.decided ? [...(before?.decided ?? []), change.decided].slice(-8) : (before?.decided ?? []) }
    const all = [...without(held, task.id), [task.id, next] as const]
    // Bounded: the oldest finished tasks are forgotten first; an active one never is.
    const overflow = all.length - TASKS_KEPT_MAX
    const dropped = new Set(overflow > 0 ? all.filter(([, one]) => !ACTIVE.includes(one.task.state)).slice(0, overflow).map(([id]) => id) : [])
    held = new Map(all.filter(([id]) => !dropped.has(id)))
  }

  /** One event: the task's next snapshot, said in the room by `author`. */
  const emit = (author: RoomAuthor, text: string, task: RoomTask, change: { readonly plan?: Plan; readonly decide?: Omit<Decided, 'message'>; readonly extras?: RoomMessageExtras } = {}): RoomMessage => {
    // A person's words keep their lines; the room's own summaries are one line.
    const said = author.role === 'agent' ? oneLine(text, ROOM_TEXT_MAX) : text.trim().slice(0, ROOM_TEXT_MAX)
    const message = deps.log.append(author, said || task.id, { ...change.extras, task })
    keep(task, message, { ...(change.plan ? { plan: change.plan } : {}), ...(change.decide ? { decided: { ...change.decide, message } } : {}) })
    return message
  }
  const next = (task: RoomTask, patch: Partial<RoomTask>, drop: readonly ('question' | 'error')[] = []): RoomTask => {
    const kept = Object.fromEntries(Object.entries(task).filter(([key]) => !drop.includes(key as 'question' | 'error'))) as unknown as RoomTask
    return { ...kept, ...patch, revision: task.revision + 1 }
  }
  const failTask = (task: RoomTask, error: string): void => {
    emit(AGENT, `Failed: ${error}`, next(task, { state: 'failed', error: error.slice(0, TASK_ERROR_MAX) }, ['question']))
  }

  /* ── running ─────────────────────────────────────────────────────────────── */

  const enqueue = (task: RoomTask): void => {
    const queue = queueOf(task.agentId)
    // A task stopped while its turn ran and then retried waits behind that turn, on the same card.
    if (!queue.waiting.includes(task.id)) setQueue(task.agentId, { ...queue, waiting: [...queue.waiting, task.id] })
    queueMicrotask(() => pump(task.agentId))
  }
  const pump = (cardId: string): void => {
    const queue = queueOf(cardId)
    if (queue.running !== null || queue.waiting.length === 0) return
    const [first, ...rest] = queue.waiting
    setQueue(cardId, { running: first, waiting: rest })
    const done: Promise<void> = run(first)
      .catch((error: unknown) => console.error('[cookrew] room work: a task could not run:', error instanceof Error ? error.message : 'unknown'))
      .finally(() => {
        inFlight = new Set([...inFlight].filter((one) => one !== done))
        setQueue(cardId, { ...queueOf(cardId), running: null })
        pump(cardId)
      })
    inFlight = new Set([...inFlight, done])
  }

  /** Is this run gated through, and may its chosen lines go to the agent? A failure is the task's, said in the room. */
  const gate = async (task: RoomTask, actor: RoomAuthor): Promise<RunVerdict | null> => {
    const trigger: RoomMessage = { id: held.get(task.id)?.message.id ?? 1, at: now(), author: actor, text: task.instruction }
    const verdict = await deps.mayRun(trigger).catch((): RunVerdict => ({ ok: false, why: 'unchecked' }))
    const current = held.get(task.id)?.task
    if (current === undefined || current.state !== 'queued' || current.revision !== task.revision) return null
    if (!verdict.ok) {
      failTask(current, notRunText(verdict.why, actor.username))
      return null
    }
    if (actor.role === 'guest' && current.agentId !== deps.sharedAgent()) {
      failTask(current, TASK_ERRORS.agentGone)
      return null
    }
    if (!deps.agents().some((one) => one.id === current.agentId)) {
      failTask(current, TASK_ERRORS.agentGone)
      return null
    }
    const sources = current.sourceIds.map(messageById)
    if (!verdict.shared && sources.some((one) => one !== null && one.author.role !== 'owner')) {
      failTask(current, TASK_ERRORS.sourcesNeedCollab)
      return null
    }
    return verdict
  }

  const promptFor = (task: RoomTask, plan: Plan): string | null => {
    if (plan.kind !== 'start') return followUpPrompt(task, plan.kind, plan.by, plan.text)
    const sources = task.sourceIds.map(messageById)
    return sources.every((one): one is RoomMessage => one !== null) ? startPrompt(task, sources, deps.roomName()) : null
  }

  const run = async (taskId: string): Promise<void> => {
    const start = held.get(taskId)
    if (start === undefined || start.task.state !== 'queued') return
    const plan = start.plan
    const username = start.task.resolution?.by ?? start.task.requestedBy
    const actor: RoomAuthor = { username, role: roleOf(username) }
    const verdict = await gate(start.task, actor)
    const queued = held.get(taskId)?.task
    if (verdict === null || verdict.ok !== true || queued === undefined) return
    const prompt = promptFor(queued, plan)
    if (prompt === null) return failTask(queued, TASK_ERRORS.sourceGone)
    runCount += 1
    const token = runCount
    runs = new Map([...runs, [taskId, token]])
    const running = next(queued, { state: 'running' }, ['error'])
    emit(AGENT, `${queued.agentName} is working on it`, running)
    let reply: string | null = null
    try {
      reply = await deps.ask(queued.agentId, prompt, actor, { shared: verdict.shared })
    } catch (error) {
      console.error('[cookrew] room work: the agent did not answer:', error instanceof Error ? error.message : 'unknown')
    }
    const after = held.get(taskId)?.task
    // Stopped (or stopped and started again) while it ran: this reply is not the task's any more.
    if (after === undefined || after.state !== 'running' || runs.get(taskId) !== token) return
    runs = without(runs, taskId)
    if (reply === null) return failTask(after, TASK_ERRORS.failed)
    settle(after, reply)
  }

  /** The reply, read: a version to review, a question for the people, or nothing to show. */
  const settle = (task: RoomTask, reply: string): void => {
    const read = readReply(reply, ROOM_EMPTY_REPLY)
    if (read.kind === 'empty') return failTask(task, TASK_ERRORS.empty)
    if (read.kind === 'question') {
      emit(AGENT, read.text, next(task, { state: 'waiting_input', question: { text: read.text, options: [...read.options] } }, ['error']))
      return
    }
    const number = (task.versions.at(-1)?.number ?? 0) + 1
    const versions = withVersion(task.versions, { number, text: read.text, at: now() })
    emit(AGENT, `v${number} ready for review: ${read.text.split('\n')[0]}`.slice(0, 300), next(task, { state: 'waiting_review', versions }, ['question', 'error']))
  }

  /* ── actions ─────────────────────────────────────────────────────────────── */

  const record = (author: RoomAuthor, action: Extract<RoomAction, { kind: 'record' }>): WorkAnswer => {
    const text = textOf(action.text)
    if (text === '') return fail(400, 'A message needs words.')
    if (text.length > ROOM_TEXT_MAX) return fail(413, `A message holds at most ${ROOM_TEXT_MAX} characters.`)
    if (action.replyTo !== undefined && messageById(action.replyTo) === null) return fail(400, 'reply_to_unknown')
    return { ok: true, status: 201, message: deps.log.append(author, text, { thought: true, ...(action.replyTo !== undefined ? { replyTo: action.replyTo } : {}) }) }
  }

  const start = (author: RoomAuthor, action: Extract<RoomAction, { kind: 'start' }>, collab: boolean): WorkAnswer => {
    if (author.role === 'agent') return fail(403, 'forbidden')
    if (author.role === 'guest' && !collab) return fail(403, 'agent_owner_only')
    if (author.role === 'guest' && action.agentId !== deps.sharedAgent()) return fail(403, 'task_forbidden')
    const sourceIds = [...new Set(action.sourceIds)]
    const instruction = textOf(action.instruction)
    const expected = textOf(action.expected)
    const id = taskIdOf(author.username, action.requestId)
    const before = held.get(id)
    if (before !== undefined) {
      const same = sameIds(before.task.sourceIds, sourceIds) && before.task.agentId === action.agentId && before.task.instruction === instruction && before.task.expected === expected
      return same ? { ok: true, status: 200, message: before.message } : fail(409, 'request_conflict', before.message)
    }
    if (instruction === '' && sourceIds.length === 0) return fail(400, 'A task needs words or notes.')
    if (instruction.length > TASK_INSTRUCTION_MAX || expected.length > TASK_EXPECTED_MAX || sourceIds.length > TASK_SOURCES_MAX) return fail(413, 'task_too_large')
    const sources = sourceIds.map(messageById)
    if (sources.some((one) => one === null || one.author.role === 'agent' || one.task !== undefined)) return fail(400, 'source_unknown')
    // Collaboration off: only the owner's own lines ever reach the agent (room-agent.ts), chosen or not.
    if (!collab && sources.some((one) => one?.author.role !== 'owner')) return fail(403, 'sources_need_collaboration')
    const agent = deps.agents().find((one) => one.id === action.agentId)
    if (agent === undefined) return fail(404, 'agent_unknown')
    if (queueOf(agent.id).waiting.length >= TASK_WAITING_MAX) return fail(429, 'agent_queue_full')
    const task: RoomTask = { id, revision: 1, state: 'queued', sourceIds, agentId: agent.id, agentName: agent.name, requestedBy: author.username, instruction, expected, versions: [] }
    const message = emit(author, `Handed to ${agent.name}: ${instruction || 'the chosen notes'}`, task, { plan: { kind: 'start' } })
    enqueue(task)
    return { ok: true, status: 201, message }
  }

  const ALLOWED: Record<string, readonly RoomTaskState[]> = {
    answer: ['waiting_input'],
    accept: ['waiting_review'],
    revise: ['waiting_review', 'done'],
    stop: ['queued', 'running', 'waiting_input', 'waiting_review'],
    retry: ['failed', 'cancelled']
  }

  const decide = (author: RoomAuthor, action: Extract<RoomAction, { kind: 'decide' }>, collab: boolean): WorkAnswer => {
    const at = held.get(action.taskId)
    if (at === undefined) return fail(404, 'task_unknown')
    const task = at.task
    if (author.role === 'agent' || (author.role === 'guest' && author.username !== task.requestedBy)) return fail(403, 'not_yours', at.message)
    if (author.role === 'guest' && task.agentId !== deps.sharedAgent() && action.decision !== 'stop') return fail(403, 'task_forbidden', at.message)
    // A member steers work only while collaboration is on; stopping their own task never needs it.
    if (author.role === 'guest' && !collab && action.decision !== 'stop') return fail(403, 'agent_owner_only', at.message)
    const text = textOf(action.text)
    const same = (one: Decided): boolean => one.taskId === action.taskId && one.from === action.revision && one.decision === action.decision && one.text === text
    const sent = decisionsBy.get(`${author.username}\n${action.requestId}`)
    if (sent !== undefined) return same(sent) ? { ok: true, status: 200, message: sent.message } : fail(409, 'request_conflict', at.message)
    if (action.revision !== task.revision) {
      // Sent twice across a restart (requestIds forgotten): the same person's same decision at the same revision.
      const repeat = at.decided.find((one) => one.requestId === undefined && one.by === author.username && same(one))
      return repeat !== undefined ? { ok: true, status: 200, message: repeat.message } : fail(409, 'revision_conflict', at.message)
    }
    if (!(ALLOWED[action.decision] ?? []).includes(task.state)) return fail(409, 'wrong_state', at.message)
    if ((action.decision === 'answer' || action.decision === 'revise') && text === '') return fail(400, 'text_required')
    if (text.length > TASK_INSTRUCTION_MAX) return fail(413, 'task_too_large')
    const requeue = action.decision === 'answer' || action.decision === 'revise' || action.decision === 'retry'
    if (requeue && queueOf(task.agentId).waiting.length >= TASK_WAITING_MAX) return fail(429, 'agent_queue_full', at.message)
    const resolution: NonNullable<RoomTask['resolution']> = { by: author.username, decision: action.decision, at: now() }
    const decide = { requestId: action.requestId, taskId: task.id, from: task.revision, by: author.username, decision: action.decision, text }
    if (action.decision === 'accept') return made(emit(author, `Accepted v${task.versions.at(-1)?.number ?? 0}`, next(task, { state: 'done', resolution }, ['question']), { decide }))
    if (action.decision === 'stop') {
      const wasRunning = task.state === 'running'
      const stopped = next(task, { state: 'cancelled', resolution, ...(wasRunning ? { error: TASK_ERRORS.stoppedRunning } : {}) }, wasRunning ? ['question'] : ['question', 'error'])
      const message = emit(author, text || 'Stopped', stopped, { decide })
      const queue = queueOf(task.agentId)
      setQueue(task.agentId, { ...queue, waiting: queue.waiting.filter((one) => one !== task.id) })
      runs = without(runs, task.id)
      return made(message)
    }
    const plan: Plan = action.decision === 'retry' ? at.plan : { kind: action.decision as 'answer' | 'revise', by: author.username, text }
    const queued = next(task, { state: 'queued', resolution }, ['question', 'error'])
    const message = emit(author, text || 'Retry', queued, { decide, plan, extras: { replyTo: at.message.id } })
    enqueue(queued)
    return made(message)
  }
  const made = (message: RoomMessage): WorkAnswer => ({ ok: true, status: 201, message })

  /* ── after a restart ─────────────────────────────────────────────────────── */

  const recover = (): void => {
    for (const message of deps.log.latest(ROOM_KEPT_MAX)) {
      if (message.task === undefined) continue
      const task = message.task
      const decision = message.author.role !== 'agent' && task.resolution !== undefined && task.resolution.by === message.author.username ? task.resolution.decision : null
      const by = message.author.username
      const plan: Plan | undefined = decision === 'answer' || decision === 'revise' ? { kind: decision, by, text: message.text } : undefined
      keep(task, message, {
        ...(plan === undefined ? {} : { plan }),
        ...(decision === null ? {} : { decided: { taskId: task.id, from: task.revision - 1, by, decision, text: plan?.text ?? '', message } })
      })
    }
    for (const { task } of held.values()) {
      if (task.state === 'running') failTask(task, TASK_ERRORS.restarted)
      else if (task.state === 'queued') enqueue(task)
    }
  }

  return {
    act: async (author, action, admit) => {
      // Nothing yields after the final standing check, so permission and append are one step.
      const collab = action.kind === 'record' ? false : await deps.collabOn().catch(() => false)
      const refused = admit?.()
      if (refused) return refused
      if (action.kind === 'record') return record(author, action)
      return action.kind === 'start' ? start(author, action, collab) : decide(author, action, collab)
    },
    agents: () => deps.agents().map((one) => (queueOf(one.id).running !== null ? { ...one, status: 'working' } : one)),
    recover,
    idle: async () => {
      while (inFlight.size > 0 || [...queues.values()].some((one) => one.waiting.length > 0 && one.running === null)) {
        await Promise.all([...inFlight])
        await Promise.resolve()
      }
    }
  }
}
