// What a device is sent of an agent at work: /api/events as a phone holds it open, and the
// activity route beside it. Before this file every activity carried the screen's last lines and
// went out four times a second an agent.

import { EventEmitter } from 'node:events'
import http from 'node:http'
import type net from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useOneClock } from './support/one-clock'
import { activityOnWire, createActivityPace } from '../src/main/activity-wire'
import { STREAM_TICK_MS } from '../src/main/stream-pace'
import { handleMobileApi, type MobileApiDeps } from '../src/main/mobile-api'
import { CableSignalBus } from '../src/main/cable-signal'
import type { TerminalActivity } from '../src/shared/turn'

const LINES = Array.from({ length: 14 }, (_, i) => `⏺ line ${i} of the screen, as wide as a pane is on a phone or a desk`)

const activity = (over: Partial<TerminalActivity> = {}): TerminalActivity => ({
  terminalId: 't1', agent: true, phase: 'thinking', prompt: 'Fix the build', pendingInput: null, lines: LINES, reply: null,
  glance: { status: 'Cooking… (34s · ↓ 2.1k tokens)', tools: ['Bash(npm test)'], message: null }, title: null, turnCount: 3,
  turnStartedAt: 1000, turnStartLine: 40, scrollRow: null, scrollBase: 900, tailLines: null, dispatchId: null, updatedAt: 5000, ...over
})

describe('an activity on the wire', () => {
  it('carries no screen lines in a turn that has a prompt, and all else as it was', () => {
    for (const phase of ['thinking', 'waiting'] as const) {
      const whole = activity({ phase })
      const sent = activityOnWire(whole)
      expect(sent).toEqual({ ...whole, lines: [] })
      expect(Object.keys(sent)).toEqual(Object.keys(whole))
      expect(whole.lines).toBe(LINES) // the tracker's own record is not touched
    }
  })

  it('keeps them where they are read: at rest, in a turn nobody asked for, off a pane', () => {
    for (const over of [{ phase: 'replied' }, { phase: 'idle' }, { phase: 'idle', prompt: null }, { prompt: null }, { mirrorless: true, paneRead: true }] as const) {
      const whole = activity(over)
      expect(activityOnWire(whole), JSON.stringify(over)).toBe(whole)
    }
  })
})

/** The fields that move with every repaint, each with another value of its own. */
const ticking = (n: number): Partial<TerminalActivity> => ({
  glance: { status: `Cooking… (${n}s · ↓ ${n}k tokens)`, tools: ['Bash(npm test)'], message: `So far ${n}` },
  lines: [`line ${n}`], scrollRow: n, scrollBase: 900 + n, tailLines: n, updatedAt: 5000 + n
})

describe('one stream’s activities, paced', () => {
  afterEach(() => vi.useRealTimers())
  const paced = () => {
    useOneClock()
    const sent: TerminalActivity[] = []
    return { sent, pace: createActivityPace((one) => void sent.push(one)) }
  }

  it('go once a second while only something ticks, the last of them always', () => {
    const { sent, pace } = paced()
    for (let n = 0; n < 40; n++) {
      pace.push(activity(ticking(n)))
      vi.advanceTimersByTime(250)
    }
    expect(sent.length).toBeGreaterThanOrEqual(10)
    expect(sent.length).toBeLessThanOrEqual(11)
    vi.advanceTimersByTime(STREAM_TICK_MS)
    expect(sent.at(-1)).toEqual(activity(ticking(39)))
    const rested = sent.length
    vi.advanceTimersByTime(60_000)
    expect(sent).toHaveLength(rested)
  })

  it('go at once for whatever a card shows as a fact or acts on, a field nobody knows yet included', () => {
    const changes: Record<string, unknown>[] = [
      { phase: 'waiting' }, { phase: 'replied' }, { waitSeq: 2 }, { waitChoice: { question: 'Go on?', options: [] } }, { asked: true }, { agent: false },
      { mirrorless: true }, { paneRead: true }, { prompt: 'Other' }, { prompt: null }, { pendingInput: 'typed' }, { unsent: true }, { reply: 'Done.' },
      { title: 'The build' }, { turnCount: 4 }, { turnStartedAt: 2000 }, { turnStartLine: 41 }, { replyStartedAt: 7 }, { failure: { kind: 'usage' } },
      { dispatchId: 'd1' }, { glance: { status: null, tools: ['Read(a.ts)'], message: null } }, { glance: null }, { aFieldOfTomorrow: 1 }
    ]
    for (const change of changes) {
      const { sent, pace } = paced()
      pace.push(activity())
      pace.push(activity(ticking(1)))
      pace.push(activity(change as Partial<TerminalActivity>))
      expect(sent, JSON.stringify(change)).toEqual([activity(), activity(change as Partial<TerminalActivity>)])
      vi.advanceTimersByTime(5000)
      expect(sent, `${JSON.stringify(change)}: an older one came after it`).toHaveLength(2)
      vi.useRealTimers()
    }
  })

  it('send the words of a question as they come, and the words being written once a second', () => {
    for (const [phase, count] of [['waiting', 3], ['thinking', 1]] as const) {
      const { sent, pace } = paced()
      for (const message of ['Shall', 'Shall I', 'Shall I go on?']) pace.push(activity({ phase, glance: { status: null, tools: [], message } }))
      expect(sent, phase).toHaveLength(count)
      vi.useRealTimers()
    }
  })

  it('keep each agent’s own second, and nothing goes once the stream is closed', () => {
    const { sent, pace } = paced()
    for (const id of ['t1', 't2']) for (const n of [1, 2]) pace.push(activity({ terminalId: id, ...ticking(n) }))
    expect(sent.map((one) => one.terminalId)).toEqual(['t1', 't2'])
    pace.close()
    vi.advanceTimersByTime(5000)
    expect(sent).toHaveLength(2)
  })

  it('leave a card on what was last said, whatever was said and when', () => {
    useOneClock()
    let seed = 7
    const upTo = (n: number): number => (seed = (seed * 48271) % 2147483647) % n
    for (let run = 0; run < 60; run++) {
      const card = new Map<string, TerminalActivity>()
      const said = new Map<string, TerminalActivity>()
      const pace = createActivityPace((one) => void card.set(one.terminalId, one))
      for (let step = 0; step < 80; step++) {
        const terminalId = `t${upTo(3)}`
        const facts = { phase: (['thinking', 'waiting', 'replied'] as const)[upTo(3)], turnCount: upTo(2) }
        const one = activity({ terminalId, ...ticking(step), ...(upTo(4) === 0 ? facts : { phase: said.get(terminalId)?.phase ?? 'thinking', turnCount: said.get(terminalId)?.turnCount ?? 0 }) })
        said.set(terminalId, one)
        pace.push(one)
        // What is a fact is never behind, not for a moment.
        expect([card.get(terminalId)?.phase, card.get(terminalId)?.turnCount]).toEqual([one.phase, one.turnCount])
        vi.advanceTimersByTime(upTo(700))
      }
      vi.advanceTimersByTime(STREAM_TICK_MS)
      expect([...card]).toEqual(expect.arrayContaining([...said]))
    }
  })
})

interface Machine {
  say: (one: TerminalActivity) => void
  events: () => TerminalActivity[]
  list: () => Promise<TerminalActivity[]>
}

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const run of cleanup.splice(0)) run()
})

/** A machine whose tracker says what the test tells it to, and a device with its stream open. */
async function machine(standing: TerminalActivity[]): Promise<Machine> {
  const turns = Object.assign(new EventEmitter(), { list: () => standing })
  const store = Object.assign(new EventEmitter(), { focusedState: { name: 'ws', dir: '/tmp', nodes: [], connections: [] } })
  const deps = { store, turns, ops: { listWorkspaces: () => ({ workspaces: [], activeId: 'ws' }) }, signalBus: new CableSignalBus() } as unknown as MobileApiDeps
  const server = http.createServer((request, response) => {
    void handleMobileApi(request, response, new URL(request.url ?? '/', 'http://machine'), deps).then((handled) => {
      if (!handled) response.writeHead(418).end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
  const stop = new AbortController()
  cleanup.push(() => stop.abort(), () => server.close())
  const stream = await fetch(`${origin}/api/events`, { headers: { 'accept-encoding': 'identity' }, signal: stop.signal })
  let text = ''
  void (async () => {
    const decoder = new TextDecoder()
    try {
      for await (const chunk of stream.body as unknown as AsyncIterable<Uint8Array>) text += decoder.decode(chunk, { stream: true })
    } catch {
      // The test is over.
    }
  })()
  return {
    say: (one) => void turns.emit('activity', one),
    events: () =>
      text
        .split('\n\n')
        .filter((frame) => frame.startsWith('event: activity\n'))
        .map((frame) => JSON.parse(frame.slice(frame.indexOf('data: ') + 6)) as TerminalActivity),
    list: async () => (await (await fetch(`${origin}/api/activity`)).json()) as TerminalActivity[]
  }
}

const soon = (check: () => boolean, ms = 3000): Promise<void> =>
  new Promise((resolve, reject) => {
    const end = Date.now() + ms
    const look = (): void => {
      if (check()) resolve()
      else if (Date.now() > end) reject(new Error('it never came'))
      else setTimeout(look, 5)
    }
    look()
  })

describe('GET /api/events and /api/activity', () => {
  it('send an agent in a turn without its screen, at the opening, as it goes on, and when asked', async () => {
    const m = await machine([activity(), activity({ terminalId: 't2', phase: 'idle' })])
    await soon(() => m.events().length === 2)
    m.say(activity({ phase: 'waiting', updatedAt: 6000 }))
    await soon(() => m.events().length === 3)
    expect(m.events().map((one) => [one.terminalId, one.phase, one.lines.length])).toEqual([['t1', 'thinking', 0], ['t2', 'idle', 14], ['t1', 'waiting', 0]])
    expect((await m.list()).map((one) => one.lines.length)).toEqual([0, 14])
  })

  it('send a clock that ticks four times a second once a second, and a question at once', async () => {
    const m = await machine([activity()])
    await soon(() => m.events().length === 1)
    for (let n = 1; n <= 4; n++) m.say(activity(ticking(n)))
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(m.events()).toHaveLength(1)
    await soon(() => m.events().length === 2)
    expect(m.events()[1].updatedAt).toBe(5004)
    m.say(activity({ ...ticking(5), phase: 'waiting' }))
    await soon(() => m.events().length === 3, 200)
  })
})
