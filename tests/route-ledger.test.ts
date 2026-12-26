// The requests the machine answers, counted by route (src/main/route-ledger.ts): a name that can
// carry no id, no file name and no token, kept by the minute, and counted off a real answer.
import http from 'node:http'
import type net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { OTHER_ROUTES, countAnswer, createRouteLedger, routeLabel } from '../src/main/route-ledger'
import { ROUTE_WORDS } from '../src/main/route-words'

describe('routeLabel', () => {
  it('says the door, the method and the path, with every id folded', () => {
    expect(routeLabel('own', 'get', '/api/terminal/7f3c1e52-9a0b-4c1d-8e2f-000000000001/turns')).toBe('own GET /api/terminal/:id/turns')
    expect(routeLabel('net', 'POST', '/api/browser/b_12/thumb')).toBe('net POST /api/browser/:id/thumb')
    expect(routeLabel('net', 'GET', '/api/workspace')).toBe('net GET /api/workspace')
    expect(routeLabel('net', 'GET', '/')).toBe('net GET /')
  })

  it('says the names of the query keys and never a value', () => {
    expect(routeLabel('net', 'GET', '/api/terminal/abc123/turns?limit=8')).toBe('net GET /api/terminal/:id/turns ?limit')
    expect(routeLabel('net', 'GET', '/?token=the-pairing-token-itself')).toBe('net GET / ?token')
    expect(routeLabel('net', 'GET', '/api/events?route=2&boot=n0nce&boot=again')).toBe('net GET /api/events ?boot&route')
  })

  it('folds a name that is a plain word too: a role, a slug and a file are the person\'s, not the API\'s', () => {
    expect(routeLabel('net', 'GET', '/api/roles/release-manager')).toBe('net GET /api/roles/:id')
    expect(routeLabel('net', 'POST', '/api/role/reviewer/take-back')).toBe('net POST /api/role/:id/take-back')
    expect(routeLabel('net', 'GET', '/api/loopback/3000/admin/customers')).toBe('net GET /api/loopback/:id/:id/:id')
    expect(routeLabel('net', 'GET', '/assets/wasm/cookrew.0a1b2c3d.wasm')).toBe('net GET /assets/wasm/:id')
    expect(routeLabel('net', 'GET', '/api/file/Quarterly%20Report.pdf')).toBe('net GET /api/file/:id')
  })

  it('folds a query key that is not a short lowercase name', () => {
    expect(routeLabel('net', 'GET', '/api/search?a%20secret%20phrase=1&q=words')).toBe('net GET /api/search ?:key&q')
    expect(routeLabel('net', 'GET', '/api/loopback/3000/x?userEmail=someone&session_id=1')).toBe('net GET /api/loopback/:id/:id ?:key')
  })

  it('cuts a path that is deeper than the API goes, and a long list of keys', () => {
    expect(routeLabel('net', 'GET', '/api/one/two/three/four/five/six/seven/eight')).toBe('net GET /api/:id/:id/:id/:id/:id/:id/…')
    expect(routeLabel('net', 'GET', '/api/health?a=1&b=2&c=3&d=4&e=5')).toBe('net GET /api/health ?a&b&c&d&…')
  })

  it("says the sealed line's own words: what a phone or another machine sends rides it", () => {
    expect(routeLabel('net', 'POST', '/~seal/hello')).toBe('net POST /~seal/hello')
    expect(routeLabel('net', 'POST', '/~seal/up?s=4f1c9a')).toBe('net POST /~seal/up ?s')
    expect(routeLabel('net', 'GET', '/~seal/down?s=4f1c9a&from=12')).toBe('net GET /~seal/down ?from&s')
    expect(routeLabel('net', 'POST', '/~seal/finish')).toBe('net POST /~seal/finish')
    expect(routeLabel('net', 'GET', '/~seal/version')).toBe('net GET /~seal/version')
  })

  it('says only words the list holds, and the list holds only plain words', () => {
    for (const word of ROUTE_WORDS) expect(word).toMatch(/^~?[a-z][a-z-]{0,23}$/)
    for (const word of ['api', 'terminal', 'turns', 'workspace', 'events', 'health', 'browser', 'thumb', 'assets']) {
      expect(ROUTE_WORDS.has(word)).toBe(true)
    }
  })
})

describe('route ledger', () => {
  /** A clock the test moves by hand. */
  const clock = (): { now: () => number; pass: (ms: number) => void } => {
    const at = { ms: 1_800_000_000_000 }
    return { now: () => at.ms, pass: (ms) => void (at.ms += ms) }
  }

  it('counts each route: how many, how long in all, and the longest', () => {
    const ledger = createRouteLedger(clock())
    ledger.note('net GET /api/terminal/:id/turns ?limit', 2.5)
    ledger.note('net GET /api/terminal/:id/turns ?limit', 7.25)
    ledger.note('net GET /api/workspace', 40)

    expect(ledger.read()).toEqual({
      'net GET /api/workspace': { count: 1, ms: 40, maxMs: 40 },
      'net GET /api/terminal/:id/turns ?limit': { count: 2, ms: 9.75, maxMs: 7.25 }
    })
  })

  it('answers the costliest route first', () => {
    const ledger = createRouteLedger(clock())
    for (let n = 0; n < 50; n += 1) ledger.note('cheap and often', 0.1)
    ledger.note('dear and once', 900)

    expect(Object.keys(ledger.read())).toEqual(['dear and once', 'cheap and often'])
  })

  it('keeps the last minutes and lets go of what is older', () => {
    const time = clock()
    const ledger = createRouteLedger({ now: time.now, bucketMs: 60_000, keep: 3 })
    ledger.note('a', 1)
    time.pass(60_000)
    ledger.note('a', 2)
    ledger.note('b', 5)
    time.pass(60_000)
    expect(ledger.read()).toEqual({ b: { count: 1, ms: 5, maxMs: 5 }, a: { count: 2, ms: 3, maxMs: 2 } })

    time.pass(60_000)
    expect(ledger.read()).toEqual({ b: { count: 1, ms: 5, maxMs: 5 }, a: { count: 1, ms: 2, maxMs: 2 } })

    time.pass(10 * 60_000)
    expect(ledger.read()).toEqual({})
  })

  it('counts under one name what comes after a minute is full of routes', () => {
    const ledger = createRouteLedger({ ...clock(), maxRoutes: 2 })
    ledger.note('a', 1)
    ledger.note('b', 1)
    ledger.note('c', 4)
    ledger.note('d', 6)
    ledger.note('a', 1)

    expect(ledger.read()).toEqual({
      [OTHER_ROUTES]: { count: 2, ms: 10, maxMs: 6 },
      a: { count: 2, ms: 2, maxMs: 1 },
      b: { count: 1, ms: 1, maxMs: 1 }
    })
  })
})

describe('countAnswer', () => {
  const cleanup: Array<() => void> = []
  afterEach(() => {
    for (const run of cleanup.splice(0)) run()
  })

  /** A server that counts as the machine's does, answering each path as the test says. */
  const serve = async (answer: (request: http.IncomingMessage, response: http.ServerResponse) => void) => {
    const counted: Array<{ label: string; ms: number }> = []
    const server = http.createServer((request, response) => {
      countAnswer((label, ms) => counted.push({ label, ms }), 'net', request, response)
      answer(request, response)
    })
    cleanup.push(() => server.close())
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return { port: (server.address() as net.AddressInfo).port, counted }
  }

  it('counts a request once its answer is whole, under its route', async () => {
    const { port, counted } = await serve((_request, response) => {
      setTimeout(() => response.writeHead(200, { 'content-type': 'application/json' }).end('{}'), 20)
    })

    await (await fetch(`http://127.0.0.1:${port}/api/terminal/7f3c1e52/turns?limit=1`)).text()

    expect(counted.map((entry) => entry.label)).toEqual(['net GET /api/terminal/:id/turns ?limit'])
    expect(counted[0].ms).toBeGreaterThanOrEqual(15)
  })

  it('does not count an event stream: how long somebody watched is not how long the machine took', async () => {
    const { port, counted } = await serve((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.write('event: hello\n\n')
      setTimeout(() => response.end(), 20)
    })

    await (await fetch(`http://127.0.0.1:${port}/api/events`)).text()

    expect(counted).toEqual([])
  })

  it('knows an event stream by a header that was set as well as by one written with the head', async () => {
    const { port, counted } = await serve((_request, response) => {
      response.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
      response.write('event: hello\n\n')
      setTimeout(() => response.end(), 20)
    })

    await (await fetch(`http://127.0.0.1:${port}/api/events`)).text()

    expect(counted).toEqual([])
  })

  it('counts an answer that failed too: a refusal is an answer', async () => {
    const { port, counted } = await serve((_request, response) => {
      response.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"unauthorized"}')
    })

    await (await fetch(`http://127.0.0.1:${port}/api/workspace`, { method: 'POST' })).text()

    expect(counted.map((entry) => entry.label)).toEqual(['net POST /api/workspace'])
  })
})
