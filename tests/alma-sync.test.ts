// ALMA THREAD SYNC (cli/host/alma.mjs): what a person says to the thread in
// the Alma app reaches the card's hosted transcript as its own turns: live
// while the card is open, and as missed history when the card resumes. Run
// against tests/fixtures/hosted/alma-fake.ts; the real Alma is never touched.

import { afterEach, describe, expect, it } from 'vitest'
import { AlmaBackend } from '../cli/host/alma.mjs'
import { ago, startFakeAlma, transcriptOf, type FakeAlma } from './fixtures/hosted/alma-fake'

const FAST = { pollMs: 30, idleMs: 80, settleMs: 300, unansweredMs: 600 }

type Seen = { e: string } & Record<string, unknown>

let fake: FakeAlma | null = null
const open: AlmaBackend[] = []
afterEach(async () => {
  for (const b of open.splice(0)) b.close()
  await fake?.close()
  fake = null
})

function sink(): { seen: Seen[]; events: Record<string, (...args: never[]) => unknown> } {
  const seen: Seen[] = []
  const push = (e: string, fields: Record<string, unknown> = {}): void => void seen.push({ e, ...fields })
  return {
    seen,
    events: {
      session: ({ id, resumed }: { id: string; resumed: boolean }) => push('session', { id, resumed }),
      model: () => undefined,
      text: (message: string, text: string, at?: number) => push('text', { message, text, at }),
      thought: (_m: string, text: string) => push('thought', { text }),
      tool: (id: string, title: string) => push('tool', { id, title }),
      toolDone: (id: string, status: string) => push('toolDone', { id, status }),
      permissionRecord: () => push('permission'),
      permission: async () => 0,
      answered: () => undefined,
      notice: (message: string) => push('notice', { message }),
      bind: (id: string) => push('bind', { id }),
      turnStart: (turn: { id: string; text: string; at?: number; live: boolean }) => push('turnStart', turn),
      turnReopen: (turn: { id: string; live: boolean }) => push('turnReopen', turn),
      turnEnd: (end: { stop: string; error?: string; at?: number }) => push('turnEnd', end)
    }
  }
}

function backend(events: Record<string, unknown>, extra: Record<string, unknown> = {}): AlmaBackend {
  const b = new AlmaBackend({ baseUrl: (fake as FakeAlma).url, cwd: process.cwd(), events, ...FAST, ...extra } as never)
  open.push(b)
  return b
}

async function until(test: () => boolean, what: string, ms = 4000): Promise<void> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (test()) return
    await new Promise((r) => setTimeout(r, 15))
  }
  throw new Error(`timed out: ${what}`)
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const kinds = (seen: Seen[], e: string): Seen[] => seen.filter((s) => s.e === e)
const said = (seen: Seen[]): string => kinds(seen, 'text').map((s) => s.text).join('')

describe('Alma thread sync: the Alma app talks to the card’s thread', () => {
  it('a message sent in the Alma app to an idle card becomes its own turn, ended on Alma’s end reason', async () => {
    fake = await startFakeAlma()
    const { seen, events } = sink()
    await backend(events).open({})
    fake.busy = true
    fake.user('from the app')
    await sleep(120)
    fake.assistant('hello from alma', { reason: 'stop' })
    fake.finish('done')
    await until(() => kinds(seen, 'turnEnd').length === 1, 'the app turn ends')
    expect(kinds(seen, 'turnStart')).toEqual([expect.objectContaining({ id: 'u-1', text: 'from the app', live: true })])
    expect(said(seen)).toBe('hello from alma')
    expect(kinds(seen, 'turnEnd')[0]).toMatchObject({ stop: 'end_turn' })
    expect(kinds(seen, 'bind')).toEqual([])
    // Idempotent across later polls: drawn once, started once, ended once.
    await sleep(400)
    expect(kinds(seen, 'turnStart')).toHaveLength(1)
    expect(kinds(seen, 'turnEnd')).toHaveLength(1)
    expect(said(seen)).toBe('hello from alma')
  })

  it('an app turn Alma is still working on is never ended, however long the card watches', async () => {
    fake = await startFakeAlma()
    const { seen, events } = sink()
    await backend(events).open({})
    fake.busy = true
    fake.user('long one')
    fake.assistant([{ type: 'step-start' }, { type: 'text', text: 'working on it' }])
    await sleep(900) // past settle and unanswered windows: busy still wins
    expect(kinds(seen, 'turnStart')).toHaveLength(1)
    expect(kinds(seen, 'turnEnd')).toEqual([])
    expect(said(seen)).toBe('working on it')
  })

  it('a quiet turn with no proof it ended waits out the settle time before it is called done', async () => {
    fake = await startFakeAlma()
    const { seen, events } = sink()
    await backend(events).open({})
    fake.busy = true
    fake.user('crashy')
    fake.assistant('half a reply')
    await sleep(150)
    // Not busy, but Alma recorded no outcome and the row has no end reason.
    fake.busy = false
    await sleep(120)
    expect(kinds(seen, 'turnEnd')).toEqual([])
    await until(() => kinds(seen, 'turnEnd').length === 1, 'settled', 3000)
    expect(kinds(seen, 'turnEnd')[0]).toMatchObject({ stop: 'end_turn' })
  })

  it('a failed app turn ends as an error with Alma’s words; a stopped one as cancelled', async () => {
    fake = await startFakeAlma()
    const { seen, events } = sink()
    await backend(events).open({})
    fake.busy = true
    fake.user('break please')
    await sleep(100)
    fake.finish('error', 'the model is gone')
    await until(() => kinds(seen, 'turnEnd').length === 1, 'error end')
    expect(kinds(seen, 'turnEnd')[0]).toMatchObject({ stop: 'error', error: 'the model is gone' })
    fake.busy = true
    fake.user('stop me')
    fake.assistant('partial')
    await sleep(100)
    fake.finish('stopped')
    await until(() => kinds(seen, 'turnEnd').length === 2, 'stopped end')
    expect(kinds(seen, 'turnEnd')[1]).toMatchObject({ stop: 'cancelled' })
    expect(kinds(seen, 'turnStart').map((s) => s.text)).toEqual(['break please', 'stop me'])
  })

  it('the card’s own send binds to Alma’s row and is never drawn again as an app turn', async () => {
    fake = await startFakeAlma()
    const { seen, events } = sink()
    const b = backend(events)
    await b.open({})
    expect(await b.prompt('hello')).toMatchObject({ stop: 'end_turn' })
    expect(kinds(seen, 'bind')).toEqual([{ e: 'bind', id: 'u-1' }])
    expect(said(seen)).toBe('you said: hello')
    await sleep(300)
    expect(kinds(seen, 'turnStart')).toEqual([])
    // The card's own end is said too (the host writes it as it is said), marked own.
    expect(kinds(seen, 'turnEnd')).toEqual([expect.objectContaining({ stop: 'end_turn', own: true })])
    fake.busy = true
    fake.user('and one from the app')
    fake.assistant('sure', { reason: 'stop' })
    fake.finish('done')
    await until(() => kinds(seen, 'turnEnd').filter((s) => !s.own).length === 1, 'app turn after own')
    expect(kinds(seen, 'turnStart').map((s) => s.text)).toEqual(['and one from the app'])
    expect(said(seen)).toBe('you said: hellosure')
  })

  it('run-status is asked with background shells ignored: a dev server does not hold a turn open', async () => {
    fake = await startFakeAlma()
    const { events } = sink()
    const b = backend(events)
    await b.open({})
    await b.prompt('hello')
    const asks = (fake as FakeAlma).requests.filter((r) => r.includes('/run-status'))
    expect(asks.length).toBeGreaterThan(0)
    expect(asks.every((r) => r.includes('ignoreShells=1'))).toBe(true)
  })

  it('a send Alma steers into a running generation is taken, not reported as a failure', async () => {
    fake = await startFakeAlma({ steer: true })
    const { seen, events } = sink()
    const b = backend(events)
    await b.open({})
    fake.busy = true
    const turn = b.prompt('steer this')
    await sleep(150)
    fake.assistant('steered reply', { reason: 'stop' })
    fake.finish('done')
    expect(await turn).toMatchObject({ stop: 'end_turn' })
    expect(said(seen)).toContain('steered reply')
  })

  it('before a turn of its own, the card asks whether an app turn is live; it is told to wait', async () => {
    fake = await startFakeAlma()
    const { seen, events } = sink()
    const b = backend(events, { idleMs: 60_000 })
    await b.open({})
    fake.busy = true
    fake.user('app is talking')
    expect(await b.beforeTurn()).toBe(false)
    expect(kinds(seen, 'turnStart')).toHaveLength(1)
    fake.assistant('done talking', { reason: 'stop' })
    fake.finish('done')
    await until(() => kinds(seen, 'turnEnd').length === 1, 'app turn ends')
    expect(await b.beforeTurn()).toBe(true)
    expect(await b.prompt('my turn')).toMatchObject({ stop: 'end_turn' })
    expect(kinds(seen, 'bind')).toHaveLength(1)
  })

  it('a frame on Alma’s socket that names the thread wakes the sync between idle polls', async () => {
    fake = await startFakeAlma()
    const { seen, events } = sink()
    await backend(events, { idleMs: 60_000 }).open({})
    await sleep(100)
    fake.busy = true
    fake.user('nudge') // message_added on /ws/threads
    await until(() => kinds(seen, 'turnStart').length === 1, 'socket wake', 2000)
  })
})

describe('Alma thread sync: a card that resumes catches up', () => {
  function history(f: FakeAlma): void {
    f.user('one', { at: ago(60_000) })
    f.assistant('first', { reason: 'stop', at: ago(59_000) })
    f.user('two', { at: ago(50_000) })
    f.assistant('second', { reason: 'error', at: ago(49_000) })
    f.user('three', { at: ago(40_000) })
    f.assistant('third', { at: ago(39_000) })
  }

  it('turns the transcript lacks are written as history, in Alma’s order, quietly, with Alma’s times', async () => {
    fake = await startFakeAlma()
    history(fake)
    const { seen, events } = sink()
    await backend(events).open({ resume: 't-1', history: [] })
    const starts = kinds(seen, 'turnStart')
    expect(starts.map((s) => [s.id, s.text, s.live])).toEqual([['u-1', 'one', false], ['u-3', 'two', false], ['u-5', 'three', false]])
    expect(starts[0].at).toBe(Date.parse(fake.rows[0].createdAt))
    expect(said(seen)).toBe('firstsecondthird')
    expect(kinds(seen, 'turnEnd').map((s) => s.stop)).toEqual(['end_turn', 'error', 'end_turn'])
    expect(kinds(seen, 'notice').map((s) => s.message)).toContainEqual(expect.stringMatching(/3 turns/))
    // The order of records is the transcript's order: start, its text, its end.
    expect(seen.filter((s) => ['turnStart', 'text', 'turnEnd'].includes(s.e)).map((s) => s.e)).toEqual(['turnStart', 'text', 'turnEnd', 'turnStart', 'text', 'turnEnd', 'turnStart', 'text', 'turnEnd'])
  })

  it('a superseded history turn Alma never ended gets no end record of ours (the next prompt closes it)', async () => {
    fake = await startFakeAlma()
    fake.user('one', { at: ago(60_000) })
    fake.assistant('cut off', { at: ago(59_000) })
    fake.user('two', { at: ago(50_000) })
    fake.assistant('fine', { reason: 'stop', at: ago(49_000) })
    const { seen, events } = sink()
    await backend(events).open({ resume: 't-1', history: [] })
    expect(seen.filter((s) => ['turnStart', 'turnEnd'].includes(s.e)).map((s) => s.e)).toEqual(['turnStart', 'turnStart', 'turnEnd'])
  })

  it('resuming again imports nothing it already wrote, and aligns a transcript older than ids by its prompts', async () => {
    fake = await startFakeAlma()
    history(fake)
    const { seen, events } = sink()
    const records = transcriptOf([
      { t: 'session', v: 1, agent: 'alma', id: 't-1' },
      { t: 'user', text: 'one', alma: 'u-1' },
      { t: 'text', message: 'a-2', text: 'first' },
      { t: 'end', stop: 'end_turn' },
      // Written by a host before ids: the card's own send, known by its prompt.
      { t: 'user', text: 'two' },
      { t: 'text', message: 'a-4', text: 'second' },
      { t: 'end', stop: 'error' }
    ])
    await backend(events).open({ resume: 't-1', history: records })
    expect(kinds(seen, 'turnStart').map((s) => s.text)).toEqual(['three'])
    const again = sink()
    const withThree = [...records, ...transcriptOf([{ t: 'user', text: 'three', alma: 'u-5' }, { t: 'text', message: 'a-6', text: 'third' }, { t: 'end', stop: 'end_turn' }])]
    await backend(again.events).open({ resume: 't-1', history: withThree })
    await sleep(200)
    expect(kinds(again.seen, 'turnStart')).toEqual([])
    expect(kinds(again.seen, 'text')).toEqual([])
    expect(kinds(again.seen, 'turnEnd')).toEqual([])
  })

  it('a bind record names the card’s own turn on resume, whatever its prompt', async () => {
    fake = await startFakeAlma()
    history(fake)
    const { seen, events } = sink()
    const records = transcriptOf([
      { t: 'user', text: 'one' }, { t: 'bind', alma: 'u-1' }, { t: 'end', stop: 'end_turn' },
      { t: 'user', text: 'two', alma: 'u-3' }, { t: 'end', stop: 'error' },
      { t: 'user', text: 'three' }, { t: 'bind', alma: 'u-5' }, { t: 'text', message: 'a-6', text: 'third' }, { t: 'end', stop: 'end_turn' }
    ])
    await backend(events).open({ resume: 't-1', history: records })
    expect(kinds(seen, 'turnStart')).toEqual([])
  })

  it('a turn the last host left open is continued where it stopped, not drawn again', async () => {
    fake = await startFakeAlma()
    fake.user('one', { at: ago(60_000) })
    fake.assistant('hello world', { reason: 'stop', at: ago(59_000) })
    const { seen, events } = sink()
    const records = transcriptOf([{ t: 'user', text: 'one' }, { t: 'bind', alma: 'u-1' }, { t: 'text', message: 'a-2', text: 'hello' }])
    await backend(events).open({ resume: 't-1', history: records })
    expect(kinds(seen, 'turnStart')).toEqual([])
    expect(kinds(seen, 'turnReopen')).toEqual([expect.objectContaining({ id: 'u-1', live: false })])
    expect(said(seen)).toBe(' world')
    expect(kinds(seen, 'turnEnd')).toEqual([expect.objectContaining({ stop: 'end_turn' })])
  })

  it('a resumed thread Alma is still generating is followed live, and ended only when Alma ends it', async () => {
    fake = await startFakeAlma()
    fake.user('one', { at: ago(60_000) })
    fake.assistant('first', { reason: 'stop', at: ago(59_000) })
    fake.user('still going')
    fake.assistant('so far')
    fake.busy = true
    const { seen, events } = sink()
    await backend(events).open({ resume: 't-1', history: [] })
    expect(kinds(seen, 'turnStart').map((s) => [s.text, s.live])).toEqual([['one', false], ['still going', true]])
    expect(kinds(seen, 'turnEnd')).toHaveLength(1)
    await sleep(400)
    expect(kinds(seen, 'turnEnd')).toHaveLength(1)
    fake.assistant(' and done', { reason: 'stop' })
    fake.finish('done')
    await until(() => kinds(seen, 'turnEnd').length === 2, 'live tail ends')
  })

  it('subagent rows and other branches are not the thread’s turns', async () => {
    fake = await startFakeAlma()
    fake.user('one', { at: ago(60_000) })
    fake.assistant('a subagent says', { parentToolCallId: 'call-9', at: ago(59_500) })
    fake.assistant('an old branch', { offPath: true, reason: 'stop', at: ago(59_200) })
    fake.assistant('main reply', { reason: 'stop', at: ago(59_000) })
    const { seen, events } = sink()
    await backend(events).open({ resume: 't-1', history: [] })
    expect(said(seen)).toBe('main reply')
  })

  it('an Alma without message pages still syncs from its whole list, subagents left out', async () => {
    fake = await startFakeAlma({ unpaged: true })
    fake.user('one', { at: ago(60_000) })
    fake.assistant('a subagent says', { parentToolCallId: 'call-9', at: ago(59_500) })
    fake.assistant('main reply', { reason: 'stop', at: ago(59_000) })
    const { seen, events } = sink()
    await backend(events).open({ resume: 't-1', history: [] })
    expect(said(seen)).toBe('main reply')
  })

  it('a fresh card on a new thread imports nothing that was there before it', async () => {
    fake = await startFakeAlma()
    fake.user('older', { at: ago(60_000) })
    fake.assistant('before the card', { reason: 'stop', at: ago(59_000) })
    const { seen, events } = sink()
    await backend(events).open({})
    await sleep(200)
    expect(kinds(seen, 'turnStart')).toEqual([])
  })
})
