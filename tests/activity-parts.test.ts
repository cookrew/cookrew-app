// An agent's activity as what changed since the last one on that stream. The frames in
// native/core/source/testdata/activity-parts.json are the contract: this file makes them from the
// activities beside them, and the Go client (activity_parts_test.go) puts the same activities back
// together from them.
//
// PARTS_WRITE=1 npx vitest run tests/activity-parts.test.ts writes the file anew.

import { EventEmitter } from 'node:events'
import type http from 'node:http'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { activityPart, createActivityParts, type ActivityPart } from '../src/main/activity-parts'
import { CableSignalBus } from '../src/main/cable-signal'
import { handleMobileApi, type MobileApiDeps } from '../src/main/mobile-api'
import type { TerminalActivity } from '../src/shared/turn'

const FILE = path.join(__dirname, '../native/core/source/testdata/activity-parts.json')

const activity = (over: Partial<TerminalActivity> = {}): TerminalActivity => ({
  terminalId: 't1', agent: true, phase: 'thinking', waitSeq: 0, asked: true, prompt: 'Fix <the> build & say "done" 🙂', pendingInput: null, lines: [], waitChoice: null, reply: null,
  glance: { status: 'Cooking… (1s)', tools: [], message: null }, title: null, turnCount: 3, turnStartedAt: 1000, turnStartLine: 40, scrollRow: null, scrollBase: 900, tailLines: null,
  dispatchId: null, updatedAt: 1, ...over
})

/** The fields that are absent when they are not so, each with a value of its own. */
const COMES_AND_GOES = { failure: { kind: 'usage', resetsAt: 9 }, unsent: true, paneRead: true, mirrorless: true, replyStartedAt: 7 } as unknown as Partial<TerminalActivity>

/** Two agents over a run in which every field moves and the absent ones come and go, the same each time. */
function run(steps: number): TerminalActivity[] {
  let seed = 11
  const upTo = (n: number): number => (seed = (seed * 48271) % 2147483647) % n
  const now = new Map<string, TerminalActivity>()
  return Array.from({ length: steps }, (_, step) => {
    const terminalId = `t${1 + upTo(2)}`
    const was = now.get(terminalId) ?? activity({ terminalId })
    const moves: ((one: TerminalActivity) => TerminalActivity)[] = [
      (one) => ({ ...one, glance: { status: `Cooking… (${step}s)`, tools: one.glance?.tools ?? [], message: upTo(2) ? `So far ${step}` : null } }),
      (one) => ({ ...one, glance: upTo(3) ? { status: null, tools: [`Bash(${step})`], message: null } : null }),
      (one) => ({ ...one, prompt: upTo(3) ? `Ask ${step}` : null, reply: upTo(2) ? `Said ${step}` : null }),
      (one) => ({ ...one, phase: (['idle', 'thinking', 'waiting', 'replied'] as const)[upTo(4)], turnCount: one.turnCount + 1, lines: upTo(2) ? [`line ${step}`] : [] }),
      (one) => {
        const names = Object.keys(COMES_AND_GOES) as (keyof TerminalActivity)[]
        const name = names[upTo(names.length)]
        const { [name]: held, ...rest } = one
        return (held === undefined ? { ...one, [name]: COMES_AND_GOES[name] } : rest) as TerminalActivity
      },
      (one) => one
    ]
    const next = { ...[0, 1].reduce((one) => moves[upTo(moves.length)](one), was), updatedAt: step }
    now.set(terminalId, next)
    return next
  })
}

const contract = (): { about: string; activities: unknown[]; frames: { event: string; data: unknown }[] } => {
  const activities = run(80)
  const frames: { event: string; data: unknown }[] = []
  activities.forEach(createActivityParts((event, data) => void frames.push({ event, data })))
  return JSON.parse(JSON.stringify({ about: 'Written by tests/activity-parts.test.ts (PARTS_WRITE=1), read by activity_parts_test.go.', activities, frames }))
}

describe('an activity as what changed', () => {
  it('is the frames the app reads', () => {
    if (process.env.PARTS_WRITE === '1') writeFileSync(FILE, `${JSON.stringify(contract())}\n`)
    expect(contract()).toEqual(JSON.parse(readFileSync(FILE, 'utf8')))
  })

  it('is whole once an agent, and in the run every field that can be absent came and went', () => {
    const { frames } = contract()
    expect(frames.filter((frame) => frame.event === 'activity')).toHaveLength(2)
    const parts = frames.filter((frame) => frame.event === 'activity-part').map((frame) => frame.data as ActivityPart)
    for (const name of Object.keys(COMES_AND_GOES)) {
      expect(parts.some((part) => part.set !== undefined && name in part.set), `${name} came`).toBe(true)
      expect(parts.some((part) => part.gone?.includes(name)), `${name} went`).toBe(true)
    }
  })

  it('leaves out what is as it was, says null for what became empty and names what is gone', () => {
    const before = activity({ ...({ failure: { kind: 'usage' } } as unknown as Partial<TerminalActivity>), reply: 'Done.' })
    const { failure: _failure, ...without } = before
    expect(activityPart(before, before, 1)).toEqual({ terminalId: 't1', n: 1 })
    expect(activityPart(before, { ...before, updatedAt: 2 }, 2)).toEqual({ terminalId: 't1', n: 2, set: { updatedAt: 2 } })
    expect(activityPart(before, { ...without, reply: null }, 3)).toEqual({ terminalId: 't1', n: 3, set: { reply: null }, gone: ['failure'] })
    // Undefined is not in the JSON: it is gone, and never said as a value.
    expect(activityPart(before, { ...before, failure: undefined }, 4)).toEqual({ terminalId: 't1', n: 4, gone: ['failure'] })
    expect(activityPart({ ...before, failure: undefined }, without, 5)).toEqual({ terminalId: 't1', n: 5 })
  })
})

describe('GET /api/events?keep=1', () => {
  const opened = async (query: string) => {
    const written: string[] = []
    const request = Object.assign(new EventEmitter(), { method: 'GET', headers: {}, url: `/api/events${query}` }) as unknown as http.IncomingMessage
    const response = Object.assign(new EventEmitter(), {
      req: request, writableEnded: false, destroyed: false, writeHead: () => response, end: () => response, write: (chunk: string) => (written.push(chunk), true)
    }) as unknown as http.ServerResponse
    const turns = Object.assign(new EventEmitter(), { list: () => [activity()] })
    const store = Object.assign(new EventEmitter(), { focusedState: { name: 'ws', dir: '/tmp', nodes: [], connections: [] } })
    await handleMobileApi(request, response, new URL(`http://machine/api/events${query}`), { store, turns, ops: { listWorkspaces: () => ({ workspaces: [], activeId: 'ws' }) }, signalBus: new CableSignalBus() } as unknown as MobileApiDeps)
    turns.emit('activity', activity({ phase: 'waiting', updatedAt: 2 }))
    turns.emit('activity', activity({ terminalId: 't2' }))
    request.emit('close')
    return written.filter((chunk) => chunk.startsWith('event: activity')).map((chunk) => [chunk.slice(7, chunk.indexOf('\n')), JSON.parse(chunk.slice(chunk.indexOf('data: ') + 6)) as unknown])
  }

  it('sends an agent whole at the opening and its changes after it; nobody else is sent a part', async () => {
    expect(await opened('?keep=1')).toEqual([
      ['activity', activity()],
      ['activity-part', { terminalId: 't1', n: 1, set: { phase: 'waiting', updatedAt: 2 } }],
      ['activity', activity({ terminalId: 't2' })]
    ])
    for (const query of ['', '?keep=0', '?keep=true']) expect((await opened(query)).map(([event]) => event), query).toEqual(['activity', 'activity', 'activity'])
  })
})
