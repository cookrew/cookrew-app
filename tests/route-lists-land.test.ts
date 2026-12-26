// THE GATEWAY'S TWO LISTS LAND ONE BY ONE (main/route/service.ts · onProbe, glance;
// route/catalog.ts · getJson). The models answer in milliseconds. The allowances are asked of
// every provider, another computer's Magpie among them, and can take seconds. Held here: the
// window's read is not held for a list that is slow, a list that did not come leaves the last
// one in place, and a late answer of an older probe replaces nothing.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fetchCatalog, fetchQuotas, type CatalogFetch } from '../src/main/route/catalog'
import { GatewayMonitor } from '../src/main/route/gateway'
import { LISTS_WAIT_MS, RouteService } from '../src/main/route/service'
import { HarnessScan } from '../src/main/route/setup'
import type { RouteState } from '../src/shared/route'

type Answer = Awaited<ReturnType<CatalogFetch>>

const says = (body: unknown): Answer => ({ ok: true, status: 200, json: async () => body })
/** A refusal whose body would read as a list of either kind, were it read. */
const refuses = (status: number): Answer => ({ ok: false, status, json: async () => ({ data: [{ id: 'refused/model', owned_by: 'refused', provider: 'refused' }] }) })
const models = (...ids: string[]): Answer => says({ data: ids.map((id) => ({ id, owned_by: id.split('/')[0] })) })
const allowances = (...providers: string[]): Answer => says({ data: providers.map((provider) => ({ provider, kind: 'subscription', plan: 'max', windows: [] })) })

/** One list's asks, each answered when the test says. */
function asks() {
  const open: { answer: (a: Answer) => void; fail: (e: Error) => void; over: boolean }[] = []
  const at = (n: number) => {
    const ask = open[n]
    if (ask === undefined) throw new Error(`ask ${n} was never made (${open.length} were)`)
    ask.over = true
    return ask
  }
  return {
    ask: (): Promise<Answer> => new Promise((answer, fail) => open.push({ answer, fail, over: false })),
    made: () => open.length,
    answer: (n: number, a: Answer) => at(n).answer(a),
    fail: (n: number, e: Error = new TypeError('fetch failed')) => at(n).fail(e),
    /** Whatever is still asked comes to nothing: no ask outlives its test. */
    close: () => open.filter((ask) => !ask.over).forEach((ask) => ask.fail(new Error('the test is over')))
  }
}

/** The service's clock, moved by hand. */
function timers() {
  let now = 0
  const set: { at: number; ms: number; fn: () => void; live: boolean }[] = []
  return {
    schedule: (fn: () => void, ms: number): (() => void) => {
      const timer = { at: now + ms, ms, fn, live: true }
      set.push(timer)
      return () => {
        timer.live = false
      }
    },
    pass: (ms: number): void => {
      now += ms
      for (const timer of set.filter((t) => t.live && t.at <= now).sort((a, b) => a.at - b.at)) {
        timer.live = false
        timer.fn()
      }
    },
    /** Timers of that length still to run. */
    waiting: (ms: number): number => set.filter((t) => t.live && t.ms === ms).length
  }
}

/** Everything that can run without a timer has run. */
const settled = async (): Promise<void> => {
  for (let i = 0; i < 3; i += 1) await new Promise((r) => setImmediate(r))
}

interface World {
  home: string
  env: Record<string, string | undefined>
  hello: { ok: boolean }
  /** The private endpoints configured right now. */
  endpoints: { now: string[] }
  models: ReturnType<typeof asks>
  quotas: ReturnType<typeof asks>
  clock: ReturnType<typeof timers>
  svc: RouteService
  told: RouteState[]
}

function world(): World {
  const home = mkdtempSync(path.join(tmpdir(), 'route-lists-'))
  mkdirSync(path.join(home, '.cookrew'), { recursive: true })
  const env: Record<string, string | undefined> = { MAGPIE_ADDR: ':3425' }
  const hello = { ok: true }
  const endpoints = { now: [] as string[] }
  const lists = { models: asks(), quotas: asks() }
  const clock = timers()
  let at = 1_000
  const monitor = new GatewayMonitor({
    discovery: { home, env },
    hasBinary: () => true,
    watchDir: null,
    schedule: () => () => {},
    // Each probe at its own moment, as on a real clock.
    now: () => (at += 1_000),
    fetch: async () => ({ ok: hello.ok, json: async () => ({ name: 'magpie', version: '1' }) })
  })
  const svc = new RouteService({
    switches: () => ({ magpie: true, magpieRemote: true }),
    monitor,
    fetch: (input) => {
      if (input.endsWith('/v1/models')) return lists.models.ask()
      if (input.endsWith('/v1/magpie/quotas')) return lists.quotas.ask()
      return Promise.resolve(says({ route: null, seq: 0 }))
    },
    home,
    pathEnv: '',
    pluginDir: path.join(home, 'no-plugin'),
    node: () => null,
    updateNode: () => {},
    isServed: () => false,
    harnessOf: () => null,
    phaseOf: () => undefined,
    canRestoreExact: () => true,
    respawn: async () => false,
    dockCommands: () => [],
    libraryServers: () => [],
    endpointInventory: () => endpoints.now,
    scan: new HarnessScan({ home, pathEnv: '', dockCommands: () => [], harnessOfCommand: () => null, keychain: async () => false }),
    schedule: clock.schedule,
    writeFile: () => {}
  })
  const told: RouteState[] = []
  svc.on('route', (state: RouteState) => told.push(state))
  return { home, env, hello, endpoints, models: lists.models, quotas: lists.quotas, clock, svc, told }
}

const ids = (state: RouteState): string[] => state.models.map((m) => m.id)
const providers = (state: RouteState): string[] => state.quotas.map((q) => `${q.provider}:${q.plan ?? '-'}`)

let w: World
beforeEach(() => {
  w = world()
})
afterEach(async () => {
  w.models.close()
  w.quotas.close()
  await settled()
  rmSync(w.home, { recursive: true, force: true })
})

/** One probe whose two lists both answer. */
async function read(modelIds: string[], quotaProviders: string[]): Promise<RouteState> {
  const reading = w.svc.refresh()
  await settled()
  w.models.answer(w.models.made() - 1, models(...modelIds))
  w.quotas.answer(w.quotas.made() - 1, allowances(...quotaProviders))
  return reading
}

describe("the window's read", () => {
  it('is not held for the allowances while the models are there, and takes them from the announcement', async () => {
    let over = false
    const reading = w.svc.glance().then((state) => {
      over = true
      return state
    })
    await settled()
    w.models.answer(0, models('claude/opus', 'ollama/qwen'))
    await settled()
    // The models came; the allowances have not. The read waits for them, but not past its bound.
    expect(over).toBe(false)
    expect(w.clock.waiting(LISTS_WAIT_MS)).toBe(1)
    w.clock.pass(LISTS_WAIT_MS - 1)
    await settled()
    expect(over).toBe(false)
    w.clock.pass(1)
    const state = await reading
    expect(ids(state)).toEqual(['claude/opus', 'ollama/qwen'])
    // A row for each provider the gateway has said nothing of yet.
    expect(providers(state)).toEqual(['claude:-', 'ollama:-'])
    // The models are announced; the allowances, when they come, are announced after them.
    w.clock.pass(1_000)
    expect(w.told.map(providers)).toEqual([['claude:-', 'ollama:-']])

    w.quotas.answer(0, allowances('claude'))
    await settled()
    w.clock.pass(1_000)
    expect(w.told).toHaveLength(2)
    expect(ids(w.told[1])).toEqual(['claude/opus', 'ollama/qwen'])
    expect(providers(w.told[1])).toEqual(['claude:max', 'ollama:-'])
  })

  it('is not held for the models while the allowances are there', async () => {
    const reading = w.svc.glance()
    await settled()
    w.quotas.answer(0, allowances('claude'))
    await settled()
    w.clock.pass(LISTS_WAIT_MS)
    const state = await reading
    expect(ids(state)).toEqual([])
    expect(providers(state)).toEqual(['claude:max'])
    w.clock.pass(1_000)
    expect(w.told.map(ids)).toEqual([[]])

    w.models.answer(0, models('claude/opus', 'ollama/qwen'))
    await settled()
    w.clock.pass(1_000)
    expect(w.told).toHaveLength(2)
    expect(ids(w.told[1])).toEqual(['claude/opus', 'ollama/qwen'])
    // What was told stays as the models land beside it.
    expect(providers(w.told[1])).toEqual(['claude:max', 'ollama:-'])
  })

  it('is over as soon as both lists came, with no wait left behind', async () => {
    const reading = w.svc.glance()
    await settled()
    w.models.answer(0, models('claude/opus'))
    w.quotas.answer(0, allowances('claude'))
    const state = await reading
    expect(ids(state)).toEqual(['claude/opus'])
    expect(providers(state)).toEqual(['claude:max'])
    expect(w.clock.waiting(LISTS_WAIT_MS)).toBe(0)
  })

  it('waits as long as it is told to', async () => {
    let over = false
    const reading = w.svc.glance(50).then((state) => {
      over = true
      return state
    })
    await settled()
    w.clock.pass(49)
    await settled()
    expect(over).toBe(false)
    w.clock.pass(1)
    expect(ids(await reading)).toEqual([])
  })
})

describe('a list that did not come', () => {
  it('leaves the models read before in place, and the allowances that came are taken', async () => {
    await read(['claude/opus', 'ollama/qwen'], ['claude'])
    const reading = w.svc.refresh()
    await settled()
    w.models.fail(1)
    w.quotas.answer(1, allowances('claude', 'deepseek'))
    const state = await reading
    expect(ids(state)).toEqual(['claude/opus', 'ollama/qwen'])
    expect(providers(state)).toEqual(['claude:max', 'deepseek:max', 'ollama:-'])
  })

  it('leaves the allowances told before in place, and the models that came are taken', async () => {
    await read(['claude/opus'], ['claude', 'deepseek'])
    const reading = w.svc.refresh()
    await settled()
    w.models.answer(1, models('claude/opus', 'ollama/qwen'))
    w.quotas.fail(1)
    const state = await reading
    expect(ids(state)).toEqual(['claude/opus', 'ollama/qwen'])
    expect(providers(state)).toEqual(['claude:max', 'deepseek:max', 'ollama:-'])
  })

  it('at a start says nothing of its own, and the other list is read all the same', async () => {
    const reading = w.svc.refresh()
    await settled()
    w.quotas.fail(0)
    w.models.answer(0, models('claude/opus'))
    const state = await reading
    expect(ids(state)).toEqual(['claude/opus'])
    expect(providers(state)).toEqual(['claude:-'])
  })

  it('is asked again with the next probe', async () => {
    await read(['claude/opus'], ['claude'])
    const failed = w.svc.refresh()
    await settled()
    w.models.fail(1)
    w.quotas.fail(1)
    await failed
    const state = await read(['deepseek/chat'], ['deepseek'])
    expect(w.models.made()).toBe(3)
    expect(ids(state)).toEqual(['deepseek/chat'])
    expect(providers(state)).toEqual(['deepseek:max'])
  })
})

describe('a list the gateway refused', () => {
  it('lists nothing: a refusal is an answer', async () => {
    await read(['claude/opus'], ['claude'])
    const reading = w.svc.refresh()
    await settled()
    w.models.answer(1, refuses(500))
    w.quotas.answer(1, refuses(401))
    const state = await reading
    expect(ids(state)).toEqual([])
    expect(providers(state)).toEqual([])
  })
})

describe('two reads of one probe', () => {
  it('wait for the same two answers', async () => {
    const done: string[] = []
    const first = w.svc.refresh().then((state) => {
      done.push('first')
      return state
    })
    const second = w.svc.refresh().then((state) => {
      done.push('second')
      return state
    })
    await settled()
    // One probe, asked once for each list; neither read is over before they came.
    expect(w.models.made()).toBe(1)
    expect(w.quotas.made()).toBe(1)
    expect(done).toEqual([])
    w.models.answer(0, models('claude/opus'))
    w.quotas.answer(0, allowances('claude'))
    expect(ids(await first)).toEqual(['claude/opus'])
    expect(ids(await second)).toEqual(['claude/opus'])
    expect(providers(await second)).toEqual(['claude:max'])
  })
})

describe('an older probe', () => {
  it("does not put its late allowances over a newer one's", async () => {
    const older = w.svc.refresh()
    await settled()
    w.models.answer(0, models('claude/opus'))
    const newer = w.svc.refresh()
    await settled()
    expect(w.quotas.made()).toBe(2)
    w.models.answer(1, models('claude/opus'))
    w.quotas.answer(1, allowances('deepseek'))
    await newer
    w.quotas.answer(0, allowances('claude'))
    const state = await older
    expect(providers(state)).toEqual(['deepseek:max', 'claude:-'])
  })

  it("does not put its late models over a newer one's", async () => {
    const older = w.svc.refresh()
    await settled()
    w.quotas.answer(0, allowances('claude'))
    const newer = w.svc.refresh()
    await settled()
    expect(w.models.made()).toBe(2)
    w.models.answer(1, models('deepseek/chat'))
    w.quotas.answer(1, allowances('deepseek'))
    await newer
    w.models.answer(0, models('claude/opus'))
    expect(ids(await older)).toEqual(['deepseek/chat'])
  })
})

describe('another gateway', () => {
  it('is not shown the lists read from the last one', async () => {
    await read(['claude/opus'], ['claude'])
    w.env.MAGPIE_ADDR = ':3999'
    const reading = w.svc.glance()
    await settled()
    w.clock.pass(LISTS_WAIT_MS)
    const state = await reading
    expect(state.gateway?.port).toBe(3999)
    expect(ids(state)).toEqual([])
    expect(providers(state)).toEqual([])
    // Its own models land: what the last one told of its allowances does not come back beside them.
    w.models.answer(1, models('ollama/qwen'))
    await settled()
    expect(ids(w.svc.state())).toEqual(['ollama/qwen'])
    expect(providers(w.svc.state())).toEqual(['ollama:-'])
  })

  it('keeps its own lists from one probe to the next', async () => {
    await read(['claude/opus'], ['claude'])
    const reading = w.svc.glance()
    await settled()
    w.clock.pass(LISTS_WAIT_MS)
    const state = await reading
    expect(ids(state)).toEqual(['claude/opus'])
    expect(providers(state)).toEqual(['claude:max'])
  })
})

describe('a gateway gone offline', () => {
  it('is not given back a list that lands after it went', async () => {
    const online = w.svc.refresh()
    await settled()
    w.hello.ok = false
    const offline = await w.svc.refresh()
    expect(offline.status).toBe('offline')
    w.models.answer(0, models('claude/opus'))
    w.quotas.answer(0, allowances('claude'))
    const state = await online
    expect(ids(state)).toEqual([])
    expect(providers(state)).toEqual([])
  })

  it('has nothing listed, and back online nothing of before stands until it answers', async () => {
    await read(['claude/opus'], ['claude'])
    w.hello.ok = false
    const offline = await w.svc.refresh()
    expect(offline.status).toBe('offline')
    expect(ids(offline)).toEqual([])
    expect(providers(offline)).toEqual([])

    w.hello.ok = true
    const reading = w.svc.glance()
    await settled()
    w.models.answer(1, models('ollama/qwen'))
    await settled()
    w.clock.pass(LISTS_WAIT_MS)
    const state = await reading
    expect(state.status).toBe('online')
    expect(ids(state)).toEqual(['ollama/qwen'])
    // The allowances told before it went are not said again as if it told them now.
    expect(providers(state)).toEqual(['ollama:-'])
  })
})

describe('the private endpoints', () => {
  it('are sampled as each list lands: one configured while a list came stays known after it is gone', async () => {
    w.endpoints.now = ['http://10.0.0.1:11434']
    const reading = w.svc.refresh()
    await settled()
    w.endpoints.now = ['http://10.0.0.2:11434']
    w.models.answer(0, models('claude/opus'))
    await settled()
    w.endpoints.now = ['http://10.0.0.3:11434']
    w.quotas.answer(0, allowances('claude'))
    await reading
    w.endpoints.now = []
    expect(w.svc.endpointInventory()).toEqual(['http://10.0.0.1:11434', 'http://10.0.0.2:11434', 'http://10.0.0.3:11434'])
  })
})

describe('one list read', () => {
  /** A fetch that ends, as the real one does, when its bound runs out. */
  const never: CatalogFetch = (_input, init) =>
    new Promise((_answer, fail) => {
      init?.signal?.addEventListener('abort', () => fail(new DOMException('This operation was aborted', 'AbortError')))
    })

  it('comes to nothing when no connection was made', async () => {
    const down: CatalogFetch = async () => {
      throw new TypeError('fetch failed')
    }
    await expect(fetchCatalog(down, 'http://127.0.0.1:1/v1', 'k')).rejects.toThrow('fetch failed')
    await expect(fetchQuotas(down, 'http://127.0.0.1:1', 'k')).rejects.toThrow('fetch failed')
  })

  it('comes to nothing when no answer came within its bound', async () => {
    await expect(fetchCatalog(never, 'http://127.0.0.1:1/v1', 'k', 20)).rejects.toThrow('aborted')
    await expect(fetchQuotas(never, 'http://127.0.0.1:1', 'k', 20)).rejects.toThrow('aborted')
  })

  it('comes to nothing when the body stopped on the way', async () => {
    const cut: CatalogFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new TypeError('terminated')
      }
    })
    await expect(fetchCatalog(cut, 'http://127.0.0.1:1/v1', 'k')).rejects.toThrow('terminated')
    await expect(fetchQuotas(cut, 'http://127.0.0.1:1', 'k')).rejects.toThrow('terminated')
  })

  it('lists nothing for a refusal, and for a body that is not JSON', async () => {
    const garbled: CatalogFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token < in JSON')
      }
    })
    expect(await fetchCatalog(async () => refuses(503), 'http://127.0.0.1:1/v1', 'k')).toEqual([])
    expect(await fetchQuotas(async () => refuses(503), 'http://127.0.0.1:1', 'k')).toEqual([])
    expect(await fetchCatalog(garbled, 'http://127.0.0.1:1/v1', 'k')).toEqual([])
    expect(await fetchQuotas(garbled, 'http://127.0.0.1:1', 'k')).toEqual([])
  })

  it('asks with the key, and reads what the gateway lists', async () => {
    const asked: { url: string; auth: string | undefined }[] = []
    const gateway: CatalogFetch = async (input, init) => {
      asked.push({ url: input, auth: init?.headers?.authorization })
      return input.endsWith('/models') ? models('claude/opus') : allowances('claude')
    }
    expect((await fetchCatalog(gateway, 'http://127.0.0.1:1/v1', 'the-key')).map((m) => m.id)).toEqual(['claude/opus'])
    expect((await fetchQuotas(gateway, 'http://127.0.0.1:1', 'the-key')).map((q) => q.provider)).toEqual(['claude'])
    expect(asked).toEqual([
      { url: 'http://127.0.0.1:1/v1/models', auth: 'Bearer the-key' },
      { url: 'http://127.0.0.1:1/v1/magpie/quotas', auth: 'Bearer the-key' }
    ])
  })
})
