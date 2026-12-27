// What a device is sent of an agent at work: /api/events as a phone holds it open, and the
// activity route beside it. Before this file every activity carried the screen's last lines and
// went out four times a second an agent.

import { EventEmitter } from 'node:events'
import http from 'node:http'
import type net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { activityOnWire } from '../src/main/activity-wire'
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
})
