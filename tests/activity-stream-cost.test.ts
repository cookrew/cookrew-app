// WHAT SIX AGENTS AT WORK COST A DEVICE THAT WATCHES THEM. The real tracker reads six scripted
// Claude screens for a made-up minute, and a device holds /api/events open the while. Beside what
// the stream carried stands what it would have carried with every activity sent as it came, which
// is how it was: on the installed daemon 14.8 KB/s of a 22 KB/s line (2026-12-27).
//
// COST_TABLE=1 npx vitest run tests/activity-stream-cost.test.ts prints the table; PROMPT_TIMES=4
// makes the prompt as long as they were over twenty minutes of real work.

import { EventEmitter } from 'node:events'
import type http from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useOneClock } from './support/one-clock'
import { CableSignalBus } from '../src/main/cable-signal'
import { handleMobileApi, type MobileApiDeps } from '../src/main/mobile-api'
import type { PtySession } from '../src/main/pty'
import { TurnTracker } from '../src/main/turn-tracker'
import type { TerminalActivity } from '../src/shared/turn'

const AGENTS = 6
const SECONDS = 60
const PROMPT =
  'Go through the failing tests of the package one after another, say for each what it checks and why it fails, and fix the ones that are wrong in the code and not in the test. Leave the snapshot files alone.'.repeat(Number(process.env.PROMPT_TIMES ?? 1))

/** An agent's screen as Claude Code draws it: words that grow, a command now and then, a clock under them. */
class Screen extends EventEmitter {
  full = '❯ \n'
  idle = 0
  private said: string[] = []

  constructor(readonly terminalId: string, private readonly offset: number) {
    super()
  }
  fullText(): string {
    return this.full
  }
  viewportText(): string {
    return this.full.split('\n').slice(-40).join('\n')
  }
  idleFor(): number {
    return this.idle
  }
  /** What the screen shows `half` half seconds into the turn. */
  draw(half: number): void {
    const at = half + this.offset
    if (at % 14 === 13) this.said = [...this.said, `⏺ Bash(npx vitest run tests/part-${at}.test.ts --reporter=dot)`, `  ⎿  Tests  ${at} passed (${at})`, '']
    else if (at % 3 === 0) {
      const words = `  The test at step ${at} checks the order of the rows, and the rows are sorted twice there.`
      this.said = this.said.at(-1) === '' || this.said.length === 0 ? [...this.said, words.replace('  ', '⏺ ')] : [...this.said, words]
      if (at % 9 === 0) this.said = [...this.said, '']
    }
    const clock = `✻ Cooking… (${Math.floor(half / 2)}s · ↓ ${(half / 11).toFixed(1)}k tokens · esc to interrupt)`
    this.full = `❯ ${PROMPT}\n\n${this.said.join('\n')}\n\n${clock}\n\n────\n❯ \n────\n`
    this.emit('data', clock)
  }
}

const frame = (activity: TerminalActivity): string => `event: activity\ndata: ${JSON.stringify(activity)}\n\n`

describe('six agents at work, watched by a device for a minute', () => {
  afterEach(() => vi.useRealTimers())

  it('cost less than half of what they did, and the cards end on the same state', async () => {
    useOneClock()
    const tracker = new TurnTracker(async () => null, null)
    const screens = Array.from({ length: AGENTS }, (_, i) => new Screen(`t${i}`, i * 2))
    for (const screen of screens) tracker.track(screen as unknown as PtySession, true)

    const store = Object.assign(new EventEmitter(), { focusedState: { name: 'ws', dir: '/tmp', nodes: [], connections: [] } })
    const deps = { store, turns: tracker, ops: { listWorkspaces: () => ({ workspaces: [], activeId: 'ws' }) }, signalBus: new CableSignalBus() }
    /** A device that holds the stream open: what is written to it of the agents. */
    const watch = async (query: string): Promise<{ said: string[]; leave: () => void }> => {
      const said: string[] = []
      const request = Object.assign(new EventEmitter(), { method: 'GET', headers: {}, url: `/api/events${query}` }) as unknown as http.IncomingMessage
      const response = Object.assign(new EventEmitter(), {
        req: request, writableEnded: false, destroyed: false, writeHead: () => response, end: () => response, write: (chunk: string) => (chunk.startsWith('event: activity') && said.push(chunk), true)
      }) as unknown as http.ServerResponse
      await handleMobileApi(request, response, new URL(`http://machine/api/events${query}`), deps as unknown as MobileApiDeps)
      return { said, leave: () => void request.emit('close') }
    }
    const whole = await watch('')
    const kept = await watch('?keep=1')

    // From here on: a turn under way in each.
    const came: TerminalActivity[] = []
    tracker.on('activity', (activity: TerminalActivity) => void came.push(activity))
    for (const screen of screens) screen.emit('input', `${PROMPT}\r`)
    await vi.advanceTimersByTimeAsync(1000)
    came.length = 0
    whole.said.length = 0
    kept.said.length = 0
    for (let half = 1; half <= SECONDS * 2; half++) {
      for (const screen of screens) screen.draw(half)
      await vi.advanceTimersByTimeAsync(500)
    }
    const sent = whole.said.map((chunk) => JSON.parse(chunk.slice(chunk.indexOf('data: ') + 6)) as TerminalActivity)
    const parts = kept.said.reduce((n, chunk) => n + Buffer.byteLength(chunk), 0)
    expect(kept.said.every((chunk) => chunk.startsWith('event: activity-part\n'))).toBe(true)
    expect(kept.said).toHaveLength(sent.length)
    await vi.advanceTimersByTimeAsync(1000)
    whole.leave()
    kept.leave()
    tracker.disposeAll()

    const bytes = (list: TerminalActivity[]): number => list.reduce((n, one) => n + Buffer.byteLength(frame(one)), 0)
    const table = [
      ['as it was', came],
      ['no screen lines (A1)', came.map((one) => ({ ...one, lines: [] }))],
      ['and paced (A2)', sent]
    ] as const
    if (process.env.COST_TABLE === '1') {
      for (const [name, list] of table) {
        const sizes = list.map((one) => Buffer.byteLength(frame(one))).sort((a, b) => a - b)
        const field = (of: keyof TerminalActivity): number => Math.round((100 * list.reduce((n, one) => n + JSON.stringify(one[of] ?? null).length, 0)) / bytes([...list]))
        console.log(`${name.padEnd(22)} ${(list.length / SECONDS).toFixed(1)} a second, p50 ${sizes[sizes.length >> 1]} B, ${(bytes([...list]) / SECONDS / 1024).toFixed(1)} KB/s; lines ${field('lines')}%, glance ${field('glance')}%, prompt ${field('prompt')}%`)
      }
      console.log(`${'and what changed (A3)'.padEnd(22)} ${(sent.length / SECONDS).toFixed(1)} a second, ${Math.round(parts / sent.length)} B an event, ${(parts / SECONDS / 1024).toFixed(1)} KB/s; held back by A2: ${came.length - sent.length} of ${came.length}`)
    }
    expect(came.every((one) => one.phase === 'thinking' && one.prompt === PROMPT && one.lines.length > 0)).toBe(true)
    expect(sent.every((one) => one.lines.length === 0)).toBe(true)
    expect(bytes(sent)).toBeLessThan(bytes(came) / 2)
    expect(parts).toBeLessThan((bytes(sent) * 2) / 3)
    expect(sent.length).toBeLessThan(came.length)
    // Every command an agent ran was told, in its order. Each agent's own: whose is written first when two
    // change in the same instant is not said.
    const tools = (list: readonly TerminalActivity[]): Record<string, string[]> => {
      const by: Record<string, string[]> = {}
      for (const one of list) {
        const last = one.glance?.tools.at(-1) ?? ''
        const mine = (by[one.terminalId] ??= [])
        if (mine.at(-1) !== last) mine.push(last)
      }
      return by
    }
    expect(tools(sent)).toEqual(tools(came))
  })
})
