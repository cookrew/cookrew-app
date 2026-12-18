// THE SHARED ROOM'S WORK (gulpill): people record thoughts, hand some to an
// agent, decide where it asks, and get versioned artifacts back. The model that
// reads the work from the room's messages, the gate that sends each submission
// once, and the view as a member and the owner meet it. House pattern:
// renderToStaticMarkup, no jsdom.
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { RoomMessage } from '../src/shared/room'
import type { ChatAnswer, ChatRoomNow } from '../src/shared/room-chat'
import type { RoomAction, RoomTask } from '../src/shared/room-work'
import {
  artifactsOf,
  artifactTitle,
  createSubmitGate,
  decisionsFor,
  diffLines,
  feedOf,
  mayDecide,
  mayStart,
  roomWorkOn,
  tasksOf,
  waitingOf,
  workCounts,
  type WorkMessage,
  type WorkRoom
} from '../src/renderer/src/room-chat/work/room-work-model'
import { submitAction } from '../src/renderer/src/room-chat/work/use-work-actions'
import { durationMs } from '../src/renderer/src/room-chat/work/handoff-motion'
import { RoomWorkView } from '../src/renderer/src/room-chat/work/RoomWorkView'
import { TaskCard } from '../src/renderer/src/room-chat/work/TaskCard'
import { HandoffPreview } from '../src/renderer/src/room-chat/work/HandoffPreview'
import { ArtifactView } from '../src/renderer/src/room-chat/work/ArtifactView'
import { WorkScopeContext, type WorkScope } from '../src/renderer/src/room-chat/work/work-context'
import { roomWorkCopy } from '../src/renderer/src/room-chat/work/room-work-copy'

const room = (over: Partial<WorkRoom> = {}): WorkRoom => ({
  role: 'member',
  roomId: 'r1',
  deviceId: 'sand1',
  owner: 'lin',
  workspace: 'reading-club',
  state: 'open',
  members: [
    { username: 'lin', role: 'owner' },
    { username: 'lan', role: 'member' }
  ],
  present: ['lan'],
  cardId: 'c1',
  agentName: 'Claude',
  collab: true,
  workAgents: [{ id: 'web', name: 'Web Agent', status: 'working' }],
  ...over
})

const said = (id: number, username: string, text: string, extra: Partial<WorkMessage> = {}): WorkMessage => ({
  id,
  at: 1_766_000_000_000 + id * 60_000,
  author: { username, role: username === 'agent' ? 'agent' : username === 'lin' ? 'owner' : 'guest' },
  text,
  ...extra
})

const task = (over: Partial<RoomTask> = {}): RoomTask =>
  ({
    id: 't1',
    revision: 1,
    state: 'queued',
    sourceIds: [1, 2],
    agentId: 'web',
    agentName: 'Web Agent',
    requestedBy: 'lin',
    instruction: 'Make a sign-up page for Friday',
    expected: 'A Markdown draft',
    versions: [],
    ...over
  }) as RoomTask

const snapshot = (id: number, t: RoomTask): WorkMessage => said(id, 'agent', '', { task: t })

// The scenario of the brief: two thoughts by two people, handed to the web agent, a question, v1, a revision, v2.
const scene: WorkMessage[] = [
  said(1, 'lin', 'A sign-up page for the Friday reading club', { thought: true }),
  said(2, 'lan', 'Cap at 20, then a waitlist', { thought: true, replyTo: 1 }),
  snapshot(3, task({ revision: 1, state: 'running' })),
  said(4, 'lan', 'nice'),
  snapshot(5, task({ revision: 2, state: 'waiting_input', question: { text: 'Does the waitlist need an email too?', options: ['Nickname only', 'Email too'] } })),
  snapshot(6, task({ revision: 3, state: 'waiting_review', versions: [{ number: 1, text: '# Sign-up page\n\nJoin us Friday.', at: 1 }] }))
]

describe('the room’s work, read from its messages', () => {
  it('keeps each task once, its newest snapshot, where it was first said', () => {
    const tasks = tasksOf(scene)
    expect(tasks).toHaveLength(1)
    expect(tasks[0].anchorId).toBe(3)
    expect(tasks[0].task.revision).toBe(3)
    expect(tasks[0].task.state).toBe('waiting_review')
  })

  it('a late snapshot of an older revision does not undo a newer one', () => {
    const stale = [...scene, snapshot(7, task({ revision: 2, state: 'waiting_input' }))]
    expect(tasksOf(stale)[0].task.state).toBe('waiting_review')
  })

  it('orders the feed by first event and folds later snapshots into the card', () => {
    const feed = feedOf(scene)
    expect(feed.map((one) => (one.kind === 'task' ? `task:${one.view.task.id}` : one.message.id))).toEqual([1, 2, 'task:t1', 4])
    const source = feed[0]
    expect(source.kind === 'message' && source.tasks).toEqual([{ id: 't1', anchorId: 3 }])
  })

  it('counts waiting apart from artifacts and agents', () => {
    const tasks = tasksOf(scene)
    expect(workCounts(room(), tasks)).toEqual({ artifacts: 1, agents: 1, waiting: 1 })
    expect(waitingOf(tasks)).toHaveLength(1)
    expect(artifactsOf(tasks)).toHaveLength(1)
    expect(artifactTitle(tasks[0].task)).toBe('Sign-up page')
  })

  it('offers only what a state allows', () => {
    expect(decisionsFor('waiting_input')).toEqual(['answer', 'stop'])
    expect(decisionsFor('waiting_review')).toEqual(['accept', 'revise', 'stop'])
    expect(decisionsFor('failed')).toEqual(['retry'])
    expect(decisionsFor('cancelled')).toEqual([])
  })

  it('compares two versions line by line', () => {
    expect(diffLines('a\nb\nc', 'a\nc\nd')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'drop', text: 'b' },
      { kind: 'same', text: 'c' },
      { kind: 'add', text: 'd' }
    ])
  })
})

describe('who may act', () => {
  const t = task({ requestedBy: 'lin' })
  it('the owner may; a member only with collaboration on, and only on what they asked for', () => {
    expect(mayStart(room({ role: 'owner', collab: false }))).toBe(true)
    expect(mayStart(room({ collab: false }))).toBe(false)
    expect(mayDecide(room(), t, 'lan')).toBe(false)
    expect(mayDecide(room(), t, 'lin')).toBe(true)
    expect(mayDecide(room({ role: 'owner' }), t, 'lin')).toBe(true)
    expect(mayDecide(room({ state: 'ended', role: 'owner' }), t, 'lin')).toBe(false)
  })
})

describe('the work face, and the legacy one', () => {
  const act = { chatAction: async () => ({ ok: false as const, error: 'failed' as const }) }
  it('is on only where the sandbox names its agents and the page can act', () => {
    expect(roomWorkOn(room(), act)).toBe(true)
    expect(roomWorkOn(room({ workAgents: undefined }), act)).toBe(false)
    expect(roomWorkOn(room(), {})).toBe(false)
    expect(roomWorkOn(null, act)).toBe(false)
  })
})

describe('a submission is taken once', () => {
  it('a second press while one flies is dropped; a retry after a failure sends the same request id', async () => {
    let n = 0
    const gate = createSubmitGate(() => `req-${++n}`)
    expect(gate.begin('k')).toBe('req-1')
    expect(gate.begin('k')).toBeNull()
    gate.end('k', false)
    expect(gate.begin('k')).toBe('req-1')
    gate.end('k', true)
    expect(gate.begin('k')).toBe('req-2')
  })

  it('sends once on a double press, keeps the id through a lost answer, and hears the receipt', async () => {
    const sent: RoomAction[] = []
    let answer: ChatAnswer<RoomMessage> = { ok: false, error: 'offline' }
    let release: () => void = () => undefined
    const api = {
      chatAction: vi.fn(async (_device: string | null, action: RoomAction) => {
        sent.push(action)
        await new Promise<void>((done) => (release = done))
        return answer
      })
    }
    const heard = vi.fn()
    const gate = createSubmitGate(() => 'req-a')
    const build = (requestId: string): RoomAction => ({ kind: 'start', requestId, sourceIds: [1, 2], agentId: 'web', instruction: 'go', expected: 'md' })
    const first = submitAction(api, 'sand1', gate, 'start', build, heard)
    const second = await submitAction(api, 'sand1', gate, 'start', build, heard)
    expect(second).toBeNull()
    release()
    expect((await first)?.ok).toBe(false)
    answer = { ok: true, value: snapshot(9, task()) }
    const retry = submitAction(api, 'sand1', gate, 'start', build, heard)
    release()
    expect((await retry)?.ok).toBe(true)
    expect(sent.map((one) => (one.kind === 'start' ? one.requestId : ''))).toEqual(['req-a', 'req-a'])
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('a page with no chatAction says it failed, and sends nothing', async () => {
    const answer = await submitAction({}, null, createSubmitGate(), 'record', () => ({ kind: 'record', text: 'x' }), vi.fn())
    expect(answer).toEqual({ ok: false, error: 'failed' })
  })
})

describe('the room as people see it', () => {
  const view = (over: Partial<Parameters<typeof RoomWorkView>[0]> = {}): string =>
    renderToStaticMarkup(
      <RoomWorkView
        room={room({ role: 'owner' })}
        messages={scene}
        api={{ chatAction: async () => ({ ok: false, error: 'failed' }) }}
        deviceId={null}
        roomKey={`test:${Math.random()}`}
        me="lin"
        heard={() => undefined}
        stopped={null}
        closed={false}
        {...over}
      />
    )

  it('puts the capsule at the top: Artifacts then Agents, and what waits apart', () => {
    const html = view()
    const artifacts = html.indexOf('gp-cap-artifacts')
    const agents = html.indexOf('gp-cap-agents')
    expect(artifacts).toBeGreaterThan(-1)
    expect(agents).toBeGreaterThan(artifacts)
    expect(html).toContain('aria-label="Artifacts, 1"')
    expect(html).toContain('aria-label="Agents, 1"')
    expect(html).toContain('aria-label="Needs you, 1"')
  })

  it('shows the box, who said what and when, replies, thoughts and the handoff press', () => {
    const html = view()
    expect(html).toContain('placeholder="Got an idea? Jot it down"')
    expect(html).toContain('Draft: only you see it')
    expect(html).toContain('Shared in reading-club')
    expect(html).toContain('@lan')
    expect(html).toContain('<time')
    expect(html).toContain('Replying to @lin')
    expect(html).toContain('Thought')
    expect(html).toContain('Hand to Agent')
  })

  it('draws the task once, in place, with its latest state', () => {
    const html = view()
    expect(html.match(/data-task-id="t1"/g)).toHaveLength(1)
    expect(html).toContain('Ready for review')
    expect(html).toContain('Accept')
    expect(html).toContain('Request changes')
    expect(html).toContain('Not now')
  })

  it('a member without collaboration reads, and is told why there is no handoff', () => {
    const html = view({ room: room({ collab: false }), me: null })
    expect(html).not.toContain('Hand to Agent</button>')
    expect(html).toContain('You cannot hand work to the Agent in this room.')
    expect(html).toContain('Only @lin or the owner can decide this.')
  })

  it('the handoff preview quotes the words as said, by whom, and who will see it', () => {
    const html = renderToStaticMarkup(
      <WorkScopeContext.Provider
        value={{ room: room({ role: 'owner' }), me: 'lin', copy: roomWorkCopy('zh'), actions: { status: new Map(), submit: async () => null, forget: () => undefined }, byId: new Map(), jumpTo: () => undefined, openArtifact: () => undefined }}>
        <HandoffPreview
          quotes={[scene[0], scene[1]]}
          draft={{ instruction: '', agentId: 'web', expected: '' }}
          onDraft={() => undefined}
          onRemove={() => undefined}
          onCancel={() => undefined}
          onStart={() => undefined}
          sending={false}
          error="offline"
        />
      </WorkScopeContext.Provider>
    )
    expect(html).toContain('A sign-up page for the Friday reading club')
    expect(html).toContain('@lan')
    expect(html).toContain('Visible to the 2 people in reading-club')
    expect(html).toContain('Web Agent')
    expect(html).toContain('Say what result to expect.')
    expect(html).toContain('Offline. Reconnecting — your words are kept.')
    expect(html).toMatch(/<button type="submit"[^>]*disabled=""[^>]*>Retry/)
  })

  it('an ended room keeps its words but takes none', () => {
    const html = view({ closed: true, stopped: 'room_ended' })
    expect(html).toMatch(/<textarea[^>]*disabled=""/)
  })
})

describe('a question and an artifact, as their decider meets them', () => {
  const scope = (over: Partial<WorkScope> = {}): WorkScope => ({
    room: room({ role: 'owner' }),
    me: 'lin',
    copy: roomWorkCopy('zh'),
    actions: { status: new Map(), submit: async () => null, forget: () => undefined },
    byId: new Map(scene.map((one) => [one.id, one])),
    jumpTo: () => undefined,
    openArtifact: () => undefined,
    ...over
  })
  const asking = { task: tasksOf(scene.slice(0, 5))[0].task, anchorId: 3, firstAt: 0 }

  it('says who asks, who decides and what happens next, with the options and a box', () => {
    const html = renderToStaticMarkup(
      <WorkScopeContext.Provider value={scope()}>
        <TaskCard view={asking} />
      </WorkScopeContext.Provider>
    )
    expect(html).toContain('Web Agent asks')
    expect(html).toContain('Does the waitlist need an email too?')
    expect(html).toContain('@lin decides')
    expect(html).toContain('Your answer goes back to the Agent')
    expect(html).toContain('Nickname only')
    expect(html).toContain('Or type an answer')
  })

  it('a decision someone else made first says so, and a refused one says why', () => {
    const changed = new Map([[`decide:t1:2:answer`, { kind: 'failed' as const, error: 'changed' as const }]])
    const forbidden = new Map([[`decide:t1:2:answer`, { kind: 'failed' as const, error: 'not_granted' as const }]])
    const draw = (status: WorkScope['actions']['status']): string =>
      renderToStaticMarkup(
        <WorkScopeContext.Provider value={scope({ actions: { status, submit: async () => null, forget: () => undefined } })}>
          <TaskCard view={asking} />
        </WorkScopeContext.Provider>
      )
    expect(draw(changed)).toContain('Someone already handled this; showing the latest.')
    expect(draw(forbidden)).toContain('You cannot hand work to the Agent in this room.')
  })

  it('while a decision flies, every decision of that revision waits', () => {
    const status = new Map([[`decide:t1:2:answer`, { kind: 'sending' as const }]])
    const html = renderToStaticMarkup(
      <WorkScopeContext.Provider value={scope({ actions: { status, submit: async () => null, forget: () => undefined } })}>
        <TaskCard view={asking} />
      </WorkScopeContext.Provider>
    )
    expect(html).toContain('aria-busy="true"')
    expect(html.match(/<button[^>]*disabled=""[^>]*>Nickname only/)).not.toBeNull()
  })

  it('opens the real Markdown, every version, who settled it, and that adopting is not publishing', () => {
    const two = task({
      state: 'done',
      revision: 5,
      versions: [
        { number: 1, text: '# Sign-up page\n\nJoin us.', at: 1 },
        { number: 2, text: '# Sign-up page\n\nJoin us.\n\nWaitlist rules under the button.', at: 2 }
      ],
      resolution: { by: 'lin', decision: 'accept', at: 3 }
    })
    const html = renderToStaticMarkup(
      <WorkScopeContext.Provider value={scope()}>
        <ArtifactView view={{ task: two, anchorId: 3, firstAt: 0 }} />
      </WorkScopeContext.Provider>
    )
    expect(html).toContain('<h1>Sign-up page</h1>')
    expect(html).toContain('Waitlist rules under the button.')
    expect(html).toContain('>v1<')
    expect(html).toContain('>v2<')
    expect(html).toContain('Adopted by @lin')
    expect(html).toContain('Adopting is not publishing.')
    expect(html).toContain('Keep revising')
  })
})

describe('the handoff’s motion', () => {
  it('reads the token’s time, and none is none', () => {
    expect(durationMs('250ms')).toBe(250)
    expect(durationMs('0.25s')).toBe(250)
    expect(durationMs('0ms')).toBe(0)
    expect(durationMs('')).toBe(0)
  })
})

// A room before this lane: no workAgents. The member keeps the old lines and box (MemberRoomView's fallback).
describe('an older sandbox', () => {
  it('has no work face', () => {
    const old: ChatRoomNow = { ...room() }
    delete (old as { workAgents?: unknown }).workAgents
    expect(roomWorkOn(old, { chatAction: async () => ({ ok: true, value: said(1, 'lin', 'x') }) })).toBe(false)
  })
})
