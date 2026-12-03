import { describe, expect, it, vi } from 'vitest'
import { consoleWorkerKillSwitch, consoleWorkerSource } from '../scripts/console-sw.mjs'

/**
 * THE CONSOLE'S SERVICE WORKER holds the page's own files and nothing else.
 * The source is generated, so it is run here, against a browser made of
 * maps, and held to what it may and may not answer.
 */

const ORIGIN = 'https://console.cookrew.dev'

interface Handlers {
  install?: (event: { waitUntil: (work: Promise<unknown>) => void }) => void
  activate?: (event: { waitUntil: (work: Promise<unknown>) => void }) => void
  fetch?: (event: { request: Request & { mode?: string }; respondWith: (answer: Promise<Response>) => void }) => void
  message?: (event: { data: unknown }) => void
}

function browser(source: string, existing: string[] = [], seeded: Record<string, string[]> = {}) {
  const stores = new Map<string, Map<string, string>>(existing.map((name) => [name, new Map((seeded[name] ?? []).map((key) => [key, `cached ${key}`]))]))
  const handlers: Handlers = {}
  const fetched: string[] = []
  const reloads: string[] = []
  const state = { claimed: 0, unregistered: 0, skipped: 0 }
  const caches = {
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map())
      const store = stores.get(name)!
      return {
        addAll: async (requests: Request[]) =>
          void requests.forEach((request) => {
            reloads.push(request.cache)
            const key = new URL(request.url).pathname
            store.set(key, `cached ${key}`)
          }),
        // A real cache hands out a fresh answer each time it is asked.
        match: async (key: string) => (store.has(key) ? new Response(store.get(key)) : undefined)
      }
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    // Any cache of this origin, as the real one answers when asked without a name.
    match: async (key: string) => {
      const found = [...stores.values()].find((store) => store.has(key))
      return found ? new Response(found.get(key)) : undefined
    }
  }
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: keyof Handlers, handler: never) => void (handlers[type] = handler),
    clients: { claim: async () => void (state.claimed += 1) },
    registration: { unregister: async () => void (state.unregistered += 1) },
    skipWaiting: () => void (state.skipped += 1)
  }
  const network = { answer: (): Response => new Response('from the network') }
  const modes: (string | undefined)[] = []
  const fetch = vi.fn(async (request: Request, init?: { cache?: string }) => {
    fetched.push(request.url)
    modes.push(init?.cache)
    return network.answer()
  })
  new Function('self', 'caches', 'fetch', source)(self, caches, fetch)
  const run = async (type: 'install' | 'activate'): Promise<void> => {
    let work: Promise<unknown> = Promise.resolve()
    handlers[type]?.({ waitUntil: (given) => void (work = given) })
    await work
  }
  const ask = async (url: string, init: { method?: string; mode?: string } = {}): Promise<string | null> => {
    let answer: Promise<Response> | null = null
    const request = Object.assign(new Request(url, { method: init.method ?? 'GET' }), {})
    Object.defineProperty(request, 'mode', { value: init.mode ?? 'cors' })
    handlers.fetch?.({ request, respondWith: (given) => void (answer = given) })
    return answer === null ? null : (await (answer as Promise<Response>)).text()
  }
  const answered = async (url: string): Promise<{ status: number; body: string } | null> => {
    let answer: Promise<Response> | null = null
    const request = new Request(url)
    Object.defineProperty(request, 'mode', { value: 'cors' })
    handlers.fetch?.({ request, respondWith: (given) => void (answer = given) })
    if (answer === null) return null
    const got = await (answer as Promise<Response>)
    return { status: got.status, body: await got.text() }
  }
  const tell = (data: unknown): void => handlers.message?.({ data })
  return { stores, state, fetched, reloads, run, ask, tell, answered, network, modes }
}

const source = (): string => consoleWorkerSource({ version: '0.6.0-abc1234', assets: ['/assets/console-main-AAAA.js', '/assets/App-BBBB.js', '/assets/index-CCCC.css', '/favicon.svg', '/sw.js', '/assets/App-BBBB.js'] })

describe('the worker', () => {
  it('takes the page and every file of its build at install, under its own version', async () => {
    const page = browser(source())
    await page.run('install')
    expect([...page.stores.keys()]).toEqual(['cookrew-console-0.6.0-abc1234'])
    // The page is kept at "/": a static host answers "/index.html" with a redirect, and a redirected answer cannot serve a navigation.
    expect([...page.stores.get('cookrew-console-0.6.0-abc1234')!.keys()].sort()).toEqual(['/', '/assets/App-BBBB.js', '/assets/console-main-AAAA.js', '/assets/index-CCCC.css', '/favicon.svg'])
    // Each taken past the browser's own HTTP cache: a stale copy is not what a new version keeps.
    expect(page.reloads).toEqual(['reload', 'reload', 'reload', 'reload', 'reload'])
    // It does not push itself onto a page that is open: the old page keeps the worker it was opened with.
    expect(page.state.skipped).toBe(0)
  })

  it('keeps the build before it when it takes over, and lets go of everything older', async () => {
    // Another tab may still be running the build before this one, and the parts it has not
    // loaded yet are only in that build's cache. One build back is kept for it; no more.
    const page = browser(source(), ['cookrew-console-0.5.8-older', 'cookrew-console-0.5.9-old', 'something-else'])
    await page.run('install')
    await page.run('activate')
    expect([...page.stores.keys()]).toEqual(['cookrew-console-0.5.9-old', 'cookrew-console-0.6.0-abc1234'])
    expect(page.state.claimed).toBe(1)
  })

  it('answers a tab still on the build before it with that build’s own files', async () => {
    const page = browser(source(), ['cookrew-console-0.5.9-old'], { 'cookrew-console-0.5.9-old': ['/assets/Terminal-OLD.js'] })
    await page.run('install')
    await page.run('activate')
    expect(await page.answered(`${ORIGIN}/assets/Terminal-OLD.js`)).toEqual({ status: 200, body: 'cached /assets/Terminal-OLD.js' })
    expect(page.fetched).toEqual([])
  })

  it('a file of no build it knows is asked of the host past every cache, and a page given back in its place is refused', async () => {
    // A static host answers a missing address with the page itself, 200 and all. Run as a script
    // that is an error nobody can read; kept by the browser, it would outlive the next deploy.
    const page = browser(source())
    await page.run('install')
    page.network.answer = () => new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
    expect((await page.answered(`${ORIGIN}/assets/Gone-XXXX.js`))?.status).toBe(404)
    expect(page.modes.at(-1)).toBe('no-store')
    page.network.answer = () => new Response('export {}', { status: 200, headers: { 'content-type': 'text/javascript' } })
    expect(await page.answered(`${ORIGIN}/assets/Real-YYYY.js`)).toEqual({ status: 200, body: 'export {}' })
  })

  it('answers any address of the page with the page, from its cache', async () => {
    const page = browser(source())
    await page.run('install')
    expect(await page.ask(`${ORIGIN}/d/11111111-1111-4111-8111-111111111111/w/abc`, { mode: 'navigate' })).toBe('cached /')
    expect(await page.ask(`${ORIGIN}/`, { mode: 'navigate' })).toBe('cached /')
    expect(page.fetched).toEqual([])
  })

  it('answers its build’s files from its cache, whatever query they are asked with', async () => {
    const page = browser(source())
    await page.run('install')
    expect(await page.ask(`${ORIGIN}/assets/App-BBBB.js`)).toBe('cached /assets/App-BBBB.js')
    expect(await page.ask(`${ORIGIN}/favicon.svg?v=2`)).toBe('cached /favicon.svg')
  })

  it('NEVER answers for the registry or a machine: another origin is not even looked at', async () => {
    const page = browser(source())
    await page.run('install')
    for (const url of [
      'https://api.cookrew.dev/v2/me/desktops',
      'https://api.cookrew.dev/api/m/11111111-1111-4111-8111-111111111111/api/workspace',
      'https://192-168-1-7.11111111-1111-4111-8111-111111111111.d.cookrew.dev:8643/api/events',
      'https://auth.cookrew.dev/account'
    ]) {
      expect(await page.ask(url), url).toBeNull()
    }
  })

  it('answers nothing that is not a read, and nothing of its own origin it was not built with', async () => {
    const page = browser(source())
    await page.run('install')
    expect(await page.ask(`${ORIGIN}/assets/App-BBBB.js`, { method: 'POST' })).toBeNull()
    expect(await page.ask(`${ORIGIN}/version.json`)).toBeNull()
    expect(await page.ask(`${ORIGIN}/sw.js`)).toBeNull()
    expect(await page.ask(`${ORIGIN}/manifest-not-ours.json`)).toBeNull()
  })

  it('goes to the network for the page when its cache was taken away', async () => {
    const page = browser(source())
    expect(await page.ask(`${ORIGIN}/`, { mode: 'navigate' })).toBe('from the network')
  })
})

describe('a newer worker waits, until the page itself asks it in', () => {
  it('does not take over at install, and does when the page says so and for nothing else it is told', async () => {
    const page = browser(source())
    await page.run('install')
    expect(page.state.skipped).toBe(0)
    for (const other of [undefined, null, 'hello', { type: 'take-over' }, 'TAKE-OVER']) page.tell(other)
    expect(page.state.skipped).toBe(0)
    page.tell('take-over')
    expect(page.state.skipped).toBe(1)
  })
})

describe('after the Wasm console, a React worker comes in at once: the Wasm page never asks it in', () => {
  // What a browser holds after the Wasm console (0.7.2–0.7.3, and the trial on 2026-12-03): the React
  // build its worker kept one back, and its own cache (scripts/console-wasm.mjs: `<version>-wasm-<build>`).
  // The rollback that day (React 0.7.1 again, under the same cache name) left the same two.
  const REACT_BEFORE = 'cookrew-console-0.7.1-ea1a82f1696a'
  const WASM = 'cookrew-console-0.7.3-wasm-d33ee9b8d6a3124a'
  const react = (version: string): string => consoleWorkerSource({ version, assets: ['/assets/console-main-EEEE.js', '/icon-192.png'] })

  it('skips the wait when it finds the Wasm console’s cache', async () => {
    for (const wasm of [WASM, 'cookrew-console-0.7.2-preview.1-wasm-0123456789abcdef']) {
      const page = browser(react('0.7.4-0123456789ab'), [REACT_BEFORE, wasm])
      await page.run('install')
      expect(page.state.skipped, wasm).toBe(1)
    }
  })

  it('waits as before when there is none: other caches are not the Wasm console’s', async () => {
    for (const held of [[], [REACT_BEFORE], ['cookrew-pending-open', 'cookrew-console-0.7.2-wasm-preview', 'wasm-0123abcd', 'cookrew-console-0.7.1-wasm']]) {
      const page = browser(react('0.7.4-0123456789ab'), held)
      await page.run('install')
      expect(page.state.skipped, held.join(' ')).toBe(0)
    }
  })

  it('lets the Wasm caches go and keeps the React build before it, for a tab still on that build', async () => {
    const page = browser(react('0.7.4-0123456789ab'), [REACT_BEFORE, WASM], { [REACT_BEFORE]: ['/assets/Terminal-OLD.js'], [WASM]: ['/assets/console-boot.0123.js'] })
    await page.run('install')
    await page.run('activate')
    expect([...page.stores.keys()]).toEqual([REACT_BEFORE, 'cookrew-console-0.7.4-0123456789ab'])
    expect(page.state.claimed).toBe(1)
    expect(await page.answered(`${ORIGIN}/assets/Terminal-OLD.js`)).toEqual({ status: 200, body: 'cached /assets/Terminal-OLD.js' })
    expect(page.fetched).toEqual([])
  })

  it('comes in early once: the React build after it waits for its page again', async () => {
    const first = browser(react('0.7.4-0123456789ab'), [REACT_BEFORE, WASM])
    await first.run('install')
    await first.run('activate')
    const next = browser(react('0.7.5-ba9876543210'), [...first.stores.keys()])
    await next.run('install')
    expect(next.state.skipped).toBe(0)
    next.tell('take-over')
    expect(next.state.skipped).toBe(1)
  })

  it('the Wasm worker itself is as it was: in at once, the React build before it kept', async () => {
    const page = browser(consoleWorkerSource({ version: '0.7.3-wasm-d33ee9b8d6a3124a', assets: ['/assets/console-boot.0123.js'], wasmShards: true }), [REACT_BEFORE])
    await page.run('install')
    expect(page.state.skipped).toBe(1)
    await page.run('activate')
    expect([...page.stores.keys()]).toEqual([REACT_BEFORE, WASM])
  })
})

describe('the way out', () => {
  it('deletes every cache and unregisters itself, at once', async () => {
    const page = browser(consoleWorkerKillSwitch(), ['cookrew-console-0.6.0-abc1234', 'cookrew-console-0.6.1-def'])
    await page.run('install')
    expect(page.state.skipped).toBe(1)
    await page.run('activate')
    expect([...page.stores.keys()]).toEqual([])
    expect(page.state.unregistered).toBe(1)
    expect(await page.ask(`${ORIGIN}/`, { mode: 'navigate' })).toBeNull()
  })
})
