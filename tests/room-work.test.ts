import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { RoomCollab } from '../src/main/room/room-collab'
import { createRoomLog, type RoomLog } from '../src/main/room/room-log'
import { createRoomMembers } from '../src/main/room/room-members'
import { createRoomService, type RoomService } from '../src/main/room/room-service'
import { TASK_ERRORS, TASK_WAITING_MAX, type WorkAgent, type WorkAnswer } from '../src/main/room/room-work'
import { ROOM_QUESTION_MARKER, taskIdOf, withVersion } from '../src/main/room/room-work-text'
import { roomWorkAgents } from '../src/main/room/room-host'
import type { RoomAuthor, RoomMessage } from '../src/shared/room'
import type { RoomAction } from '../src/shared/room-work'
import type { CanvasNode } from '../src/shared/model'

/**
 * THE ROOM'S WORK (room-work.ts): thoughts recorded, chosen lines handed to an
 * agent, its reply a version or a question, decided once by the owner or the
 * requester at the revision they saw, all as events in the room's own chat.
 */

const OWNER: RoomAuthor = { username: 'lin', role: 'owner' }
const LAN: RoomAuthor = { username: 'lan', role: 'guest' }
const MO: RoomAuthor = { username: 'mo', role: 'guest' }
const AGENTS: WorkAgent[] = [
  { id: 'card-web', name: 'Web', status: 'idle' },
  { id: 'card-doc', name: 'Docs', status: 'idle' }
]
const REQ = (n: number): string => `request-000000000${n}`.slice(-20)

interface Asked {
  readonly cardId: string
  readonly prompt: string
  readonly asker: RoomAuthor
  readonly resolve: (reply: string) => void
  readonly reject: (error: Error) => void
}

function setup(options: { collab?: boolean; file?: string; guests?: string[]; log?: RoomLog } = {}) {
  let collabOn = options.collab ?? true
  const collab: RoomCollab = {
    state: async () => ({ consent: collabOn, hosted: 'verified', on: collabOn, since: null, by: null }),
    set: async () => ({ ok: false, status: 404, error: 'no' }) as never
  }
  const log = options.log ?? createRoomLog(options.file ? { file: options.file } : {})
  const members = createRoomMembers({ owner: () => OWNER.username, guests: async () => options.guests ?? [LAN.username, MO.username] })
  const asked: Asked[] = []
  const askCard = vi.fn(
    (cardId: string, prompt: string, asker: RoomAuthor) =>
      new Promise<string>((resolve, reject) => {
        asked.push({ cardId, prompt, asker, resolve, reject })
      })
  )
  const legacyAsk = vi.fn(async () => 'legacy reply')
  const service = createRoomService({
    log,
    members,
    owner: () => OWNER.username,
    ask: legacyAsk,
    askCard,
    workAgents: () => AGENTS,
    collab,
    state: async () => 'open',
    stateKnown: async () => ({ state: 'open' }),
    about: () => ({ name: 'Book club', agentName: 'Web', agentStatus: 'idle', cardId: 'card-web' }),
    diff: async () => ({ text: '', truncated: false })
  })
  return { service, log, asked, askCard, legacyAsk, setCollab: (on: boolean) => void (collabOn = on) }
}

const ok = (answer: WorkAnswer): RoomMessage => {
  if (!answer.ok) throw new Error(`expected ok, got ${answer.status} ${answer.error}`)
  return answer.message
}
const settle = async (): Promise<void> => {
  for (let n = 0; n < 20; n += 1) await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}
const taskOf = (log: RoomLog, id: string) => [...log.latest(2000)].reverse().find((one) => one.task?.id === id)?.task
const start = (service: RoomService, author: RoomAuthor, sourceIds: number[], extra: Partial<Extract<RoomAction, { kind: 'start' }>> = {}) =>
  service.act(author, { kind: 'start', requestId: REQ(1), sourceIds, agentId: 'card-web', instruction: 'Make a signup page', expected: 'A page', ...extra })
const decide = (service: RoomService, author: RoomAuthor, taskId: string, revision: number, decision: Extract<RoomAction, { kind: 'decide' }>['decision'], text?: string, requestId = `decide-${revision}-${decision}-${author.username}-xx`) =>
  service.act(author, { kind: 'decide', requestId, taskId, revision, decision, ...(text === undefined ? {} : { text }) })

/** Two thoughts, one per member, and a line nobody chose. */
async function thoughts(service: RoomService): Promise<{ readonly a: RoomMessage; readonly b: RoomMessage }> {
  const a = ok(await service.act(OWNER, { kind: 'record', text: 'Friday book club signup page' }))
  ok(await service.act(MO, { kind: 'record', text: 'An unrelated idea about Saturday lunch' }))
  const b = ok(await service.act(LAN, { kind: 'record', text: '20 seats, then a waitlist', replyTo: a.id }))
  return { a, b }
}

describe('a thought', () => {
  it('is kept as a thought with its reply, and never asks the agent, even saying @agent', async () => {
    const { service, legacyAsk } = setup()
    const a = ok(await service.act(OWNER, { kind: 'record', text: '@agent jot this down' }))
    const b = ok(await service.act(LAN, { kind: 'record', text: 'and this', replyTo: a.id }))
    expect(a).toMatchObject({ thought: true, text: '@agent jot this down', author: OWNER })
    expect(b).toMatchObject({ thought: true, replyTo: a.id, author: LAN })
    await service.agent.idle()
    expect(legacyAsk).not.toHaveBeenCalled()
  })

  it('answers no message that is not there', async () => {
    const { service } = setup()
    expect(await service.act(OWNER, { kind: 'record', text: 'hi', replyTo: 99 })).toMatchObject({ ok: false, status: 400 })
  })

  it('leaves a plain `@agent` line as it always was', async () => {
    const { service, log, legacyAsk } = setup()
    service.post(OWNER, '@agent hello')
    await service.agent.idle()
    expect(legacyAsk).toHaveBeenCalledTimes(1)
    expect(log.latest(1)[0]).toMatchObject({ author: { role: 'agent' }, text: 'legacy reply' })
  })
})

describe('a task, start to accepted', () => {
  it('carries only the chosen lines, comes back as a version, and is accepted once', async () => {
    const { service, log, asked } = setup()
    const { a, b } = await thoughts(service)
    const heard: RoomMessage[] = []
    log.subscribe((one) => heard.push(one))
    const queued = await start(service, OWNER, [a.id, b.id])
    expect(queued).toMatchObject({ ok: true, status: 201 })
    const task = ok(queued).task!
    expect(task).toMatchObject({ id: taskIdOf('lin', REQ(1)), revision: 1, state: 'queued', sourceIds: [a.id, b.id], agentId: 'card-web', agentName: 'Web', requestedBy: 'lin', versions: [] })
    await settle()
    expect(asked).toHaveLength(1)
    expect(asked[0].cardId).toBe('card-web')
    expect(asked[0].prompt).toContain('lin: Friday book club signup page')
    expect(asked[0].prompt).toContain('lan: 20 seats, then a waitlist')
    expect(asked[0].prompt).toContain('Task: Make a signup page')
    // The line nobody chose never reaches the agent.
    expect(asked[0].prompt).not.toContain('Saturday lunch')
    expect(taskOf(log, task.id)).toMatchObject({ state: 'running', revision: 2 })
    asked[0].resolve('# Signup page v1\n\nTwenty seats.')
    await settle()
    const review = taskOf(log, task.id)!
    expect(review).toMatchObject({ state: 'waiting_review', revision: 3, versions: [{ number: 1, text: '# Signup page v1\n\nTwenty seats.' }] })
    // Every event reached the room's stream, in order, one snapshot each.
    expect(heard.map((one) => one.task?.state)).toEqual(['queued', 'running', 'waiting_review'])
    const accepted = await decide(service, LAN, task.id, 3, 'accept')
    expect(accepted).toMatchObject({ ok: false, status: 403, error: 'not_yours' })
    const done = ok(await decide(service, OWNER, task.id, 3, 'accept'))
    expect(done.task).toMatchObject({ state: 'done', revision: 4, resolution: { by: 'lin', decision: 'accept' } })
  })

  it('reads a marked question, takes the requester’s answer, and goes on in the same card', async () => {
    const { service, log, asked } = setup()
    const { a, b } = await thoughts(service)
    const task = ok(await start(service, LAN, [a.id, b.id])).task!
    await settle()
    asked[0].resolve(`I can do that.\n${ROOM_QUESTION_MARKER} {"text":"Should the waitlist keep emails too?","options":["Nickname only","Email too"]}`)
    await settle()
    const waiting = taskOf(log, task.id)!
    expect(waiting).toMatchObject({ state: 'waiting_input', question: { text: 'Should the waitlist keep emails too?', options: ['Nickname only', 'Email too'] } })
    expect(log.latest(1)[0].text).toBe('Should the waitlist keep emails too?')
    // Not someone else's to answer.
    expect(await decide(service, MO, task.id, waiting.revision, 'answer', 'Email too')).toMatchObject({ ok: false, status: 403 })
    const answered = ok(await decide(service, LAN, task.id, waiting.revision, 'answer', 'Nickname only'))
    expect(answered).toMatchObject({ text: 'Nickname only', author: LAN, task: { state: 'queued' } })
    expect(answered.task!.question).toBeUndefined()
    await settle()
    expect(asked).toHaveLength(2)
    expect(asked[1].cardId).toBe('card-web')
    expect(asked[1].asker).toEqual(LAN)
    expect(asked[1].prompt).toContain('@lan answered your question')
    expect(asked[1].prompt).toContain('Nickname only')
    asked[1].resolve('Page v1, nickname-only waitlist')
    await settle()
    expect(taskOf(log, task.id)).toMatchObject({ state: 'waiting_review', versions: [{ number: 1 }] })
  })

  it('a revision makes v2 beside v1, and both stay', async () => {
    const { service, log, asked } = setup()
    const { a } = await thoughts(service)
    const task = ok(await start(service, OWNER, [a.id])).task!
    await settle()
    asked[0].resolve('v1 page')
    await settle()
    const v1 = taskOf(log, task.id)!
    ok(await decide(service, OWNER, task.id, v1.revision, 'revise', 'Put the waitlist rule under the button'))
    await settle()
    expect(asked[1].prompt).toContain('asks for a revision')
    expect(asked[1].prompt).toContain('Put the waitlist rule under the button')
    asked[1].resolve('v2 page')
    await settle()
    expect(taskOf(log, task.id)!.versions.map((one) => [one.number, one.text])).toEqual([
      [1, 'v1 page'],
      [2, 'v2 page']
    ])
  })
})

describe('one request, one task', () => {
  it('the same requestId and payload answers the task; another payload is 409', async () => {
    const { service, asked } = setup()
    const { a } = await thoughts(service)
    const first = ok(await start(service, OWNER, [a.id]))
    const again = await start(service, OWNER, [a.id])
    expect(again).toMatchObject({ ok: true, status: 200 })
    expect(ok(again).task!.id).toBe(first.task!.id)
    expect(await start(service, OWNER, [a.id], { instruction: 'Something else' })).toMatchObject({ ok: false, status: 409, error: 'request_conflict' })
    // Another person's same requestId is their own task.
    const theirs = ok(await start(service, LAN, [a.id]))
    expect(theirs.task!.id).not.toBe(first.task!.id)
    await settle()
    expect(asked).toHaveLength(1)
  })

  it('a decision lands once: the same requestId repeats what it did, a second person at the same revision is 409', async () => {
    const { service, log, asked } = setup()
    const { a } = await thoughts(service)
    const task = ok(await start(service, LAN, [a.id])).task!
    await settle()
    asked[0].resolve('v1')
    await settle()
    const rev = taskOf(log, task.id)!.revision
    const [mine, owners] = await Promise.all([decide(service, LAN, task.id, rev, 'accept', undefined, 'click-one-aaaaaaaaaa'), decide(service, OWNER, task.id, rev, 'stop', undefined, 'click-two-aaaaaaaaaa')])
    expect([mine.status, owners.status].sort()).toEqual([201, 409])
    const loser = mine.ok ? owners : mine
    expect(loser).toMatchObject({ error: 'revision_conflict', message: { task: { revision: rev + 1 } } })
    const repeat = await decide(service, LAN, task.id, rev, 'accept', undefined, 'click-one-aaaaaaaaaa')
    expect(repeat.status).toBe(mine.ok ? 200 : 409)
    expect(await decide(service, LAN, task.id, rev, 'revise', 'other', 'click-one-aaaaaaaaaa')).toMatchObject({ status: 409, error: 'request_conflict' })
  })

  it('refuses a decision the task’s state does not allow', async () => {
    const { service, log } = setup()
    const { a } = await thoughts(service)
    const task = ok(await start(service, OWNER, [a.id])).task!
    await settle()
    expect(await decide(service, OWNER, task.id, taskOf(log, task.id)!.revision, 'accept')).toMatchObject({ ok: false, status: 409, error: 'wrong_state' })
    expect(await decide(service, OWNER, 'task-000000000000000000000000', 1, 'accept')).toMatchObject({ ok: false, status: 404 })
  })
})

describe('consent', () => {
  it('collaboration off: a member starts nothing, and the owner hands over only the owner’s own lines', async () => {
    const { service, asked, setCollab } = setup({ collab: false })
    const mine = ok(await service.act(OWNER, { kind: 'record', text: 'mine' }))
    const theirs = ok(await service.act(LAN, { kind: 'record', text: 'theirs' }))
    expect(await start(service, LAN, [theirs.id])).toMatchObject({ ok: false, status: 403, error: 'agent_owner_only' })
    expect(await start(service, OWNER, [mine.id, theirs.id])).toMatchObject({ ok: false, status: 403, error: 'sources_need_collaboration' })
    ok(await start(service, OWNER, [mine.id]))
    await settle()
    expect(asked).toHaveLength(1)
    setCollab(true)
  })

  it('a run is checked at its turn: collaboration turned off meanwhile fails a member’s task and says why', async () => {
    const { service, log, asked, setCollab } = setup()
    const { a } = await thoughts(service)
    ok(await start(service, OWNER, [a.id], { requestId: REQ(2) }))
    const busy = ok(await start(service, OWNER, [a.id], { requestId: REQ(3) }))
    const theirs = ok(await start(service, LAN, [a.id]))
    await settle()
    setCollab(false)
    asked[0].resolve('first')
    await settle()
    asked[1].resolve('second')
    await settle()
    expect(taskOf(log, busy.task!.id)!.state).toBe('waiting_review')
    expect(taskOf(log, theirs.task!.id)).toMatchObject({ state: 'failed', error: expect.stringContaining('collaboration is off') })
    expect(asked).toHaveLength(2)
  })

  it('a task goes only to an agent of the room, and only from people’s lines', async () => {
    const { service, log } = setup()
    const { a } = await thoughts(service)
    expect(await start(service, OWNER, [a.id], { agentId: 'card-elsewhere' })).toMatchObject({ status: 404, error: 'agent_unknown' })
    expect(await start(service, OWNER, [a.id, 999])).toMatchObject({ status: 400, error: 'source_unknown' })
    const task = ok(await start(service, OWNER, [a.id], { requestId: REQ(4) }))
    expect(await start(service, OWNER, [task.id], { requestId: REQ(5) })).toMatchObject({ status: 400, error: 'source_unknown' })
    expect(log.latest(1)[0].task).toBeDefined()
  })
})

describe('one task at a time per agent', () => {
  it('a second task on a busy card waits, then runs; another card runs at once', async () => {
    const { service, log, asked } = setup()
    const { a } = await thoughts(service)
    const one = ok(await start(service, OWNER, [a.id], { requestId: REQ(1) }))
    const two = ok(await start(service, OWNER, [a.id], { requestId: REQ(2) }))
    ok(await start(service, OWNER, [a.id], { requestId: REQ(3), agentId: 'card-doc' }))
    await settle()
    expect(asked.map((one) => one.cardId)).toEqual(['card-web', 'card-doc'])
    expect(taskOf(log, two.task!.id)!.state).toBe('queued')
    expect((await service.info()).workAgents).toEqual([
      { id: 'card-web', name: 'Web', status: 'working' },
      { id: 'card-doc', name: 'Docs', status: 'working' }
    ])
    asked[0].resolve('done one')
    await settle()
    expect(taskOf(log, one.task!.id)!.state).toBe('waiting_review')
    expect(asked[2].cardId).toBe('card-web')
    expect(taskOf(log, two.task!.id)!.state).toBe('running')
  })

  it('a full queue is said, not dropped', async () => {
    const { service } = setup()
    const { a } = await thoughts(service)
    for (let n = 0; n <= TASK_WAITING_MAX; n += 1) ok(await start(service, OWNER, [a.id], { requestId: `fill-request-${String(n).padStart(8, '0')}` }))
    await settle()
    expect(await start(service, OWNER, [a.id], { requestId: 'one-too-many-000000' })).toMatchObject({ ok: false, status: 429, error: 'agent_queue_full' })
  })
})

describe('stop, failure and retry', () => {
  it('stop on a running task says the turn was not interrupted, and its reply is set aside', async () => {
    const { service, log, asked } = setup()
    const { a } = await thoughts(service)
    const task = ok(await start(service, OWNER, [a.id])).task!
    await settle()
    const stopped = ok(await decide(service, OWNER, task.id, 2, 'stop'))
    expect(stopped.task).toMatchObject({ state: 'cancelled', error: TASK_ERRORS.stoppedRunning, resolution: { decision: 'stop' } })
    asked[0].resolve('late reply')
    await settle()
    expect(taskOf(log, task.id)).toMatchObject({ state: 'cancelled', versions: [] })
  })

  it('a failed run is said; retry runs it again in place', async () => {
    const { service, log, asked } = setup()
    const { a } = await thoughts(service)
    const task = ok(await start(service, LAN, [a.id])).task!
    await settle()
    asked[0].reject(new Error('pane gone: /secret/path'))
    await settle()
    const failed = taskOf(log, task.id)!
    expect(failed).toMatchObject({ state: 'failed', error: TASK_ERRORS.failed })
    expect(JSON.stringify(log.latest(5))).not.toContain('/secret/path')
    ok(await decide(service, LAN, task.id, failed.revision, 'retry'))
    await settle()
    expect(asked).toHaveLength(2)
    expect(asked[1].prompt).toContain('Task: Make a signup page')
    asked[1].resolve('v1 at last')
    await settle()
    expect(taskOf(log, task.id)).toMatchObject({ state: 'waiting_review', versions: [{ number: 1, text: 'v1 at last' }] })
  })
})

describe('after a restart', () => {
  it('recovers the revision instructions for a failed continuation and attributes retry to the person asking', async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'room-work-')), 'chat.jsonl')
    const before = setup({ file })
    const { a } = await thoughts(before.service)
    const task = ok(await start(before.service, LAN, [a.id])).task!
    await settle()
    before.asked[0].resolve('First draft')
    await settle()
    const ready = taskOf(before.log, task.id)!
    ok(await decide(before.service, OWNER, task.id, ready.revision, 'revise', 'Put the waitlist below the button'))
    await settle()
    expect(taskOf(before.log, task.id)?.state).toBe('running')
    const after = setup({ file })
    const failed = taskOf(after.log, task.id)!
    expect(failed.state).toBe('failed')
    ok(await decide(after.service, LAN, task.id, failed.revision, 'retry'))
    await settle()
    expect(after.asked[0].asker).toEqual(LAN)
    expect(after.asked[0].prompt).toContain('Put the waitlist below the button')
  })

  it('a running task fails and says so, a queued one runs, and its requestId still dedupes', async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'room-work-')), 'chat.jsonl')
    const before = setup({ file })
    const { a } = await thoughts(before.service)
    const running = ok(await start(before.service, OWNER, [a.id], { requestId: REQ(1) })).task!
    const waiting = ok(await start(before.service, OWNER, [a.id], { requestId: REQ(2) })).task!
    await settle()
    expect(before.asked).toHaveLength(1)

    const after = setup({ file })
    await settle()
    const read = createRoomLog({ file })
    expect(taskOf(read, running.id)).toMatchObject({ state: 'failed', error: TASK_ERRORS.restarted })
    expect(after.asked).toHaveLength(1)
    expect(taskOf(after.log, waiting.id)!.state).toBe('running')
    expect(await start(after.service, OWNER, [a.id], { requestId: REQ(1) })).toMatchObject({ ok: true, status: 200 })
    // Thoughts and replies came back from disk as they were.
    expect(after.log.after(0).find((one) => one.id === a.id)).toMatchObject({ thought: true })
  })
})

describe('the agents a task may go to', () => {
  it('only the room’s own card is asked shared; any other agent of the workspace never is', async () => {
    const { service, askCard } = setup()
    const { a, b } = await thoughts(service)
    ok(await start(service, LAN, [a.id, b.id], { requestId: REQ(1) }))
    expect(await start(service, LAN, [a.id, b.id], { requestId: REQ(2), agentId: 'card-doc' })).toMatchObject({ status: 403, error: 'task_forbidden' })
    expect((await service.info('guest')).workAgents?.map((agent) => agent.id)).toEqual(['card-web'])
    ok(await start(service, OWNER, [a.id, b.id], { requestId: REQ(2), agentId: 'card-doc' }))
    await settle()
    const shared = Object.fromEntries(askCard.mock.calls.map((call) => [call[0], (call as unknown as [string, string, RoomAuthor, { shared?: boolean }])[3]?.shared]))
    expect(shared).toEqual({ 'card-web': true, 'card-doc': false })
  })

  const node = (id: string, preset: string, command = ''): CanvasNode => ({ kind: 'terminal', id, name: id, preset, command } as unknown as CanvasNode)
  it('the room’s card first, then agent cards of its workspace; never a plain shell', () => {
    const agents = roomWorkAgents('room', [node('room', 'claude', 'claude'), node('shell', 'shell', 'zsh'), node('codex', 'codex', 'codex'), { kind: 'note', id: 'n' } as unknown as CanvasNode], () => 'idle', 'agent')
    expect(agents.map((one) => one.id)).toEqual(['room', 'codex'])
    expect(roomWorkAgents(null, [node('codex', 'codex', 'codex')], () => 'idle', 'agent')).toEqual([])
  })
})

describe('versions', () => {
  it('keep the newest within their bounds', () => {
    const big = 'x'.repeat(30_000)
    const versions = withVersion([{ number: 1, text: big, at: 1 }], { number: 2, text: big, at: 2 })
    expect(versions.map((one) => one.number)).toEqual([2])
  })
})
