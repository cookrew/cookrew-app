// What a stream says of a routed card: which way its requests go, at once; what they cost, once a second.

import { EventEmitter } from 'node:events'
import type http from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useOneClock } from './support/one-clock'
import { CableSignalBus } from '../src/main/cable-signal'
import { createCardRoutePace, type CardRouteRow } from '../src/main/card-route-wire'
import { handleMobileApi, type MobileApiDeps } from '../src/main/mobile-api'
import { STREAM_TICK_MS } from '../src/main/stream-pace'
import type { RouteDecision, RouteTurnFacts } from '../src/shared/route'

const live = (over: Partial<RouteDecision> = {}): RouteDecision => ({
  terminalId: 't1', session: 'cookrew:t1', seq: 1, asked: 'auto', group: 'auto', model: 'a/one', effort: null, tries: 1, done: true, status: '200', at: 10, ttftMs: 300, ms: 900,
  rule: { id: '2', pick: 'a/one', held: false, when: ['tokens ≥ 1000'] }, ...over
})
const turn = (over: Partial<RouteTurnFacts> = {}): RouteTurnFacts => ({ model: 'a/one', inputTokens: 100, outputTokens: 5, cost: 0.01, priced: true, at: 10, ...over })
const row = (over: Partial<CardRouteRow> = {}): CardRouteRow => ({
  terminalId: 't1', route: 'auto', effective: 'auto', appliesOn: 'now', live: live(), turn: turn(), offline: false, note: null, gateway: 'online', routable: true, ...over
} as CardRouteRow)

/** The n-th request of a turn that goes the same way as the first. */
const again = (n: number): CardRouteRow =>
  row({
    live: live({ seq: n, at: 10 + n, tries: 1 + (n % 2), ttftMs: 300 + n, ms: 900 + n, status: n % 2 ? '200' : '429', done: n % 3 === 0, rule: { id: '2', pick: 'a/one', held: true, when: [`tokens ≥ ${n}`] } }),
    turn: turn({ inputTokens: 100 * n, outputTokens: 5 * n, cost: 0.01 * n, priced: n % 2 === 0, at: 10 + n })
  })

describe('one stream’s card routes, paced', () => {
  afterEach(() => vi.useRealTimers())
  const paced = () => {
    useOneClock()
    const sent: CardRouteRow[] = []
    return { sent, pace: createCardRoutePace((one) => void sent.push(one)) }
  }

  it('say requests that go the same way once a second, the last of them always', () => {
    const { sent, pace } = paced()
    pace.push(row())
    for (let n = 2; n <= 9; n++) pace.push(again(n))
    expect(sent).toEqual([row()])
    vi.advanceTimersByTime(STREAM_TICK_MS)
    expect(sent).toEqual([row(), again(9)])
  })

  it('say another way at once: the route, the gateway, the decision’s model, group or rule, and what nobody knows yet', () => {
    const changes: Record<string, unknown>[] = [
      { route: 'direct' }, { effective: null }, { appliesOn: 'restart' }, { offline: true }, { note: 'needs a thinking model' }, { gateway: 'offline' }, { routable: false },
      { live: null }, { live: live({ model: 'b/two' }) }, { live: live({ group: null }) }, { live: live({ asked: 'b/two' }) }, { live: live({ rule: null }) },
      { live: live({ rule: { id: '3', pick: 'a/one' } }) }, { live: live({ rule: { id: '2', pick: 'b/two' } }) }, { live: { ...live(), aFieldOfTomorrow: 1 } },
      { turn: null }, { turn: turn({ model: 'b/two' }) }, { aFieldOfTomorrow: 1 }
    ]
    for (const change of changes) {
      const { sent, pace } = paced()
      pace.push(row())
      pace.push(again(2))
      pace.push(row(change as Partial<CardRouteRow>))
      expect(sent, JSON.stringify(change)).toEqual([row(), row(change as Partial<CardRouteRow>)])
      vi.advanceTimersByTime(5000)
      expect(sent, `${JSON.stringify(change)}: an older one came after it`).toHaveLength(2)
      vi.useRealTimers()
    }
  })

  it('go out so on /api/events, and stop with the stream', async () => {
    useOneClock()
    const written: string[] = []
    const request = Object.assign(new EventEmitter(), { method: 'GET', headers: {}, url: '/api/events' }) as unknown as http.IncomingMessage
    const response = Object.assign(new EventEmitter(), {
      req: request, writableEnded: false, destroyed: false, writeHead: () => response, end: () => response, write: (chunk: string) => (written.push(chunk), true)
    }) as unknown as http.ServerResponse
    const routeBus = new EventEmitter()
    const deps = {
      store: Object.assign(new EventEmitter(), { focusedState: { name: 'ws', dir: '/tmp', nodes: [], connections: [] } }),
      turns: Object.assign(new EventEmitter(), { list: () => [] }), ops: { listWorkspaces: () => ({ workspaces: [], activeId: 'ws' }) }, signalBus: new CableSignalBus(), routeBus
    }
    await handleMobileApi(request, response, new URL('http://machine/api/events'), deps as unknown as MobileApiDeps)
    const said = () => written.filter((chunk) => chunk.startsWith('event: card-route\n')).map((chunk) => (JSON.parse(chunk.slice(chunk.indexOf('data: ') + 6)) as CardRouteRow).live?.seq)
    routeBus.emit('card-route', row())
    for (let n = 2; n <= 5; n++) routeBus.emit('card-route', again(n))
    expect(said()).toEqual([1])
    vi.advanceTimersByTime(STREAM_TICK_MS)
    expect(said()).toEqual([1, 5])
    routeBus.emit('card-route', again(6))
    request.emit('close')
    vi.advanceTimersByTime(5000)
    expect(said()).toEqual([1, 5])
    expect(routeBus.listenerCount('card-route')).toBe(0)
  })
})
