// A phone hears each card's subagents on the event stream it already holds
// (mobile-api /api/events): every list as it stands as the opening frame,
// then each change, filtered to the canvas the stream reads. No request of its
// own: one round trip fewer at boot (tests/perf/remote-open.perf.ts).
import { EventEmitter } from 'node:events'
import type http from 'node:http'
import { describe, expect, it } from 'vitest'
import { handleMobileApi, type MobileApiDeps } from '../src/main/mobile-api'
import type { SubagentInfo } from '../src/shared/subagents'

const sub = (id: string): SubagentInfo => ({ id, type: 'tdd-guide', description: 'x', background: true, state: 'running', startedAt: 1, lastAt: 2, tokens: 3, latest: 'Read a.ts' })

function stream(): { request: http.IncomingMessage; response: http.ServerResponse; frames: () => { event: string; data: unknown }[]; close: () => void } {
  const request = new EventEmitter() as unknown as http.IncomingMessage
  request.method = 'GET'
  request.headers = {}
  request.url = '/api/events'
  const written: string[] = []
  const response = Object.assign(new EventEmitter(), {
    req: request,
    writableEnded: false,
    destroyed: false,
    writeHead: () => response,
    write: (chunk: string) => (written.push(String(chunk)), true),
    end: () => response
  }) as unknown as http.ServerResponse
  const frames = (): { event: string; data: unknown }[] =>
    written
      .join('')
      .split('\n\n')
      .flatMap((block) => {
        const event = /^event: (.+)$/m.exec(block)?.[1]
        const data = /^data: (.+)$/m.exec(block)?.[1]
        return event && data ? [{ event, data: JSON.parse(data) as unknown }] : []
      })
  return { request, response, frames, close: () => (request.emit('close'), response.emit('close')) }
}

function deps(list: Record<string, SubagentInfo[]>, bus: EventEmitter): MobileApiDeps {
  const store = Object.assign(new EventEmitter(), { focusedState: { name: 'ws', dir: '/tmp', nodes: [], connections: [] } })
  return {
    store,
    turns: Object.assign(new EventEmitter(), { list: () => [] }),
    ops: { listWorkspaces: () => ({ workspaces: [], activeId: 'ws' }) },
    subagents: { list: () => list, bus }
  } as unknown as MobileApiDeps
}

describe('subagents on the phone\'s event stream', () => {
  it('opens with every card\'s list, then follows each change, and lets go on close', async () => {
    const bus = new EventEmitter()
    const s = stream()
    await handleMobileApi(s.request, s.response, new URL('http://lan.local/api/events'), deps({ relay: [sub('a1')] }, bus))
    const opening = s.frames().filter((f) => f.event.startsWith('subagents'))
    expect(opening).toEqual([{ event: 'subagents-all', data: { lists: { relay: [sub('a1')] } } }])
    bus.emit('subagents', { terminalId: 'relay', subagents: [] })
    expect(s.frames().filter((f) => f.event === 'subagents').at(-1)).toEqual({ event: 'subagents', data: { terminalId: 'relay', subagents: [] } })
    s.close()
    expect(bus.listenerCount('subagents')).toBe(0)
  })
})

describe('a slugged phone reads a subagent under its parent card\'s scope', () => {
  it('names the parent for the scope check, and leaves every other id alone', async () => {
    const { nodeIdOfRoute } = await import('../src/main/mobile-slug-route')
    expect(nodeIdOfRoute(`/api/terminal/${encodeURIComponent('relay/sub/a467fb5')}/stream`)).toBe('relay')
    expect(nodeIdOfRoute('/api/terminal/relay/stream')).toBe('relay')
    expect(nodeIdOfRoute(`/api/terminal/${encodeURIComponent('relay/sub/../x')}/stream`)).toBe('relay%2Fsub%2F..%2Fx')
  })
})
