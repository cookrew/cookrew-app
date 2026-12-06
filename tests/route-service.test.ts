// THE ROUTE SERVICE (route program, core lane): what a card is spawned with
// and what the panel reads, against a fake gateway. The rules under test are
// the ledger's: a served pane never gets a route env; offline at spawn =
// direct with the flag; a new card stays direct when no default was ever
// named, even online; PUT route on an idle, exactly-restorable card respawns
// it in place; health carries the four facts.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { native } from './support/native-path'
import { GatewayMonitor } from '../src/main/route/gateway'
import { RouteService } from '../src/main/route/service'
import { createCatalogRefresh } from '../src/main/magpie-remote/catalog-refresh'
import type { TerminalNodeData } from '../src/shared/model'
import type { TurnPhase } from '../src/shared/turn'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function fakeGateway() {
  const fake = { url: '', port: 0, answer: true, remoteModel: false, close: async () => {} }
  const server = http.createServer((req, res) => {
    if (!fake.answer) {
      res.writeHead(503)
      return res.end()
    }
    if (req.url === '/api/hello') return res.end(JSON.stringify({ name: 'magpie', version: '0.1.1182' }))
    if (req.url === '/v1/models')
      return res.end(JSON.stringify({ data: [
        { id: 'group/smart', display_name: 'smart', owned_by: 'ollama', magpie_label: 'smart · routing group' },
        { id: 'claude/claude-sonnet-5-5', owned_by: 'claude', reasoning: true, supported_reasoning_levels: [{ effort: 'high' }] },
        { id: 'deepseek/deepseek-chat', owned_by: 'deepseek' },
        ...(fake.remoteModel ? [{ id: 'fixture-remote/claude/haiku', owned_by: 'fixture-remote' }] : [])
      ] }))
    if (req.url === '/v1/magpie/quotas') return res.end(JSON.stringify({ data: [{ provider: 'claude', kind: 'subscription', plan: 'max', user: 'o@x', windows: [] }] }))
    // No route yet for any session: the follow waits out its floor rather than stopping.
    if (req.url?.startsWith('/v1/magpie/route')) return res.end(JSON.stringify({ route: null, seq: 0 }))
    res.writeHead(404)
    res.end('{}')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  fake.port = (server.address() as { port: number }).port
  fake.url = `http://127.0.0.1:${fake.port}`
  fake.close = () => new Promise((r) => server.close(() => r()))
  return fake
}

function terminal(id: string, command: string, extra: Partial<TerminalNodeData> = {}): TerminalNodeData {
  return { kind: 'terminal', id, name: id, preset: 'x', command, cwd: '/w', orch: false, role: null, position: { x: 0, y: 0 }, size: { width: 1, height: 1 }, ...extra }
}

interface World {
  home: string
  nodes: Map<string, TerminalNodeData>
  served: Set<string>
  phases: Map<string, TurnPhase>
  exact: boolean
  respawned: string[]
  files: { path: string; content: string }[]
}

function world(): World {
  const home = mkdtempSync(path.join(tmpdir(), 'route-svc-'))
  mkdirSync(path.join(home, '.cookrew'), { recursive: true })
  return { home, nodes: new Map(), served: new Set(), phases: new Map(), exact: true, respawned: [], files: [] }
}

function service(w: World, env: Record<string, string | undefined>, fastAnnounce = true, hasTurns: (id: string) => boolean = () => false, sessionOnDisk: (node: TerminalNodeData) => boolean = () => false) {
  const monitor = new GatewayMonitor({ discovery: { home: w.home, env }, hasBinary: () => true, watchDir: null, helloTimeoutMs: 500, schedule: () => () => {} })
  const svc = new RouteService({
    switches: () => ({ magpie: true, magpieRemote: false }),
    monitor,
    fetch: (i, init) => fetch(i, init),
    home: w.home,
    pathEnv: '',
    pluginDir: '/app/resources/magpie',
    node: (id) => w.nodes.get(id) ?? null,
    updateNode: (id, patch) => {
      const n = w.nodes.get(id)
      if (n) w.nodes.set(id, { ...n, ...patch })
    },
    isServed: (id) => w.served.has(id),
    harnessOf: (c) => (/^claude/.test(c) ? 'claude' : /^codex/.test(c) ? 'codex' : /^pi\b/.test(c) ? 'pi' : null),
    phaseOf: (id) => w.phases.get(id),
    canRestoreExact: () => w.exact,
    respawn: async (id) => {
      w.respawned.push(id)
      const n = w.nodes.get(id)
      if (n) svc.recordEffective(id, svc.envFor(n))
      return true
    },
    dockCommands: () => ['claude --permission-mode bypassPermissions', 'codex'],
    hasTurns,
    sessionOnDisk,
    terminalsAcross: () => [...w.nodes.values()],
    schedule: fastAnnounce ? (fn) => { const t = setTimeout(fn, 5); return () => clearTimeout(t) } : undefined,
    writeFile: (p, content) => w.files.push({ path: p, content })
  })
  return svc
}

let w: World
beforeEach(() => { w = world() })
afterEach(() => rmSync(w.home, { recursive: true, force: true }))

describe('state', () => {
  it('does not let an older delayed catalog overwrite a newer refresh', async () => {
    const fake = await fakeGateway()
    const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
    const initial = await svc.refresh()
    expect(initial.models.some((model) => model.id === 'fixture-remote/claude/haiku')).toBe(false)
    const olderProbe = { status: 'online' as const, gateway: initial.gateway, key: null, defaultModel: null, why: null, checkedAt: 100 }
    const newerProbe = { ...olderProbe, checkedAt: 101 }
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    const originalFetch = (svc as unknown as { deps: { fetch: typeof fetch } }).deps.fetch
    let reads = 0
    ;(svc as unknown as { deps: { fetch: typeof fetch } }).deps.fetch = async (input, init) => {
      const response = await originalFetch(input, init)
      if (String(input).endsWith('/v1/models') && ++reads === 1) {
        const body = await response.text()
        await blocked
        return new Response(body)
      }
      return response
    }
    try {
      const internals = svc as unknown as { onProbe: (probe: typeof olderProbe) => Promise<void> }
      const older = internals.onProbe(olderProbe)
      await vi.waitFor(() => expect(reads).toBe(1))
      fake.remoteModel = true
      await internals.onProbe(newerProbe)
      expect(svc.state().models.map((model) => model.id)).toContain('fixture-remote/claude/haiku')
      release()
      await older
      expect(svc.state().models.map((model) => model.id)).toContain('fixture-remote/claude/haiku')
    } finally {
      release()
      svc.dispose()
      await fake.close()
    }
  })

  it('publishes a remote model that appears after a successful connect without opening Routing', async () => {
    const fake = await fakeGateway()
    const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
    const jobs: Array<() => void> = []
    const catalog = createCatalogRefresh(() => svc.refresh(), (job) => { jobs.push(job); return () => {} })
    try {
      await svc.refresh()
      const before = svc.state().models.map((model) => model.id)
      expect(before).not.toContain('fixture-remote/claude/haiku')
      const updates: string[][] = []
      svc.on('route', (state) => updates.push(state.models.map((model: { id: string }) => model.id)))
      await catalog.after(async () => ({ ok: true as const, providerId: 'fixture-remote' }))
      await sleep(30)
      expect(svc.state().models.map((model) => model.id)).not.toContain('fixture-remote/claude/haiku')
      fake.remoteModel = true
      jobs[0]()
      await vi.waitFor(() => expect(updates.some((ids) => ids.includes('fixture-remote/claude/haiku'))).toBe(true))
    } finally {
      catalog.dispose()
      svc.dispose()
      await fake.close()
    }
  })

  it('absent with nothing known; online with the catalog once probed; offline keeps the gateway but drops the catalog', async () => {
    const fake = await fakeGateway()
    try {
      const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
      expect(svc.state().status).toBe('absent')
      const online = await svc.refresh()
      expect(online.status).toBe('online')
      expect(online.gateway).toMatchObject({ url: fake.url, source: 'probe', version: '0.1.1182' })
      expect(online.gateway).not.toHaveProperty('key')
      expect(JSON.stringify(online)).not.toContain('magpie-cookrew')
      expect(online.why).toBeNull()
      expect(online.models.map((m) => m.id)).toEqual(['group/smart', 'claude/claude-sonnet-5-5', 'deepseek/deepseek-chat'])
      expect(online.providers).toBe(2)
      expect(online.quotas[0]).toMatchObject({ provider: 'claude', account: 'o@x', kind: 'subscription' })
      // A catalog provider with no quota row gets one synthesised (round 2: Ollama never appears).
      expect(online.quotas.map((q) => [q.provider, q.kind])).toEqual([['claude', 'subscription'], ['deepseek', 'key']])
      expect(online.defaultModel).toBeNull()
      expect(online.setup.addGroupLine).toBe('magpie group add smart models=claude/claude-sonnet-5-5,deepseek/deepseek-chat routing=smart')
      expect(online.setup.pluginLine).toBe("magpie plugin add '/app/resources/magpie'")
      expect(online.setup.addKeyLine).toBe('magpie provider add ')
      expect(online.harnesses.map((h) => [h.id, h.inDock])).toEqual([['claude', true], ['codex', true], ['opencode', false], ['pi', false], ['agy', false], ['devin', false], ['dsh', false], ['alma', false]])
      fake.answer = false
      const offline = await svc.refresh()
      expect(offline.status).toBe('offline')
      expect(offline.models).toEqual([])
      // No catalog, no group line: null, never a placeholder.
      expect(offline.setup.addGroupLine).toBeNull()
      expect(svc.health()).toEqual({ status: 'offline', source: 'probe', providers: 0, live: 0 })
      svc.dispose()
    } finally {
      await fake.close()
    }
  })

  it('announces at most once a second and only while held does the monitor listen', async () => {
    const fake = await fakeGateway()
    try {
      const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
      const seen: string[] = []
      svc.on('route', (s: { status: string }) => seen.push(s.status))
      const release = svc.hold()
      await sleep(120)
      expect(seen).toEqual(['online'])
      release()
      svc.setDefault('group/smart')
      svc.setDefault('group/smart')
      await sleep(30)
      expect(seen).toHaveLength(2)
      expect(svc.state().defaultModel).toBe('group/smart')
      svc.dispose()
    } finally {
      await fake.close()
    }
  })
})

describe('envFor', () => {
  it('a new card stays direct when no default was named, even online', async () => {
    const fake = await fakeGateway()
    try {
      const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
      await svc.refresh()
      const node = terminal('c1', 'claude')
      w.nodes.set('c1', node)
      const spawn = svc.envFor(node)
      expect(spawn).toEqual({ env: {}, args: [], effective: 'direct', offline: false })
      // Nothing is recorded by the computation alone — only by a real create.
      expect(w.nodes.get('c1')?.routeEffective).toBeUndefined()
      svc.recordEffective('c1', spawn)
      expect(w.nodes.get('c1')?.routeEffective).toBe('direct')
      expect(svc.cardState('c1')).toMatchObject({ route: 'direct', effective: 'direct', appliesOn: 'now', offline: false })
      svc.dispose()
    } finally {
      await fake.close()
    }
  })

  it('routes a new card to the default once one is named, and records it', async () => {
    const fake = await fakeGateway()
    try {
      const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
      await svc.refresh()
      svc.setDefault('group/smart')
      const node = terminal('c2', 'claude')
      w.nodes.set('c2', node)
      const spawn = svc.envFor(node)
      expect(spawn.effective).toBe('group/smart')
      expect(spawn.env.ANTHROPIC_BASE_URL).toBe(fake.url)
      expect(spawn.env.ANTHROPIC_CUSTOM_HEADERS).toBe('X-Magpie-Session: cookrew:c2')
      svc.recordEffective('c2', spawn)
      expect(w.nodes.get('c2')?.routeEffective).toBe('group/smart')
      expect(svc.cardState('c2').route).toBe('group/smart')
      svc.dispose()
    } finally {
      await fake.close()
    }
  })

  it('a served pane never gets a route env, whatever the default says', async () => {
    const fake = await fakeGateway()
    try {
      const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
      await svc.refresh()
      svc.setDefault('group/smart')
      const node = terminal('s1', 'claude', { route: 'group/smart' })
      w.nodes.set('s1', node)
      w.served.add('s1')
      const spawn = svc.envFor(node)
      expect(spawn).toEqual({ env: {}, args: [], effective: 'direct', offline: false })
      svc.recordEffective('s1', spawn)
      expect(w.nodes.get('s1')?.routeEffective).toBeUndefined()
      const byFacts = terminal('s2', 'claude', { route: 'group/smart', servedSession: { serviceId: 'x' } as never })
      expect(svc.envFor(byFacts).env).toEqual({})
      // And it is direct to every reader, never the fleet default; a PUT is refused.
      expect(svc.cardState('s1').route).toBe('direct')
      expect(await svc.setCardRoute('s1', 'group/smart')).toEqual({ error: 'a served session is never routed' })
      svc.dispose()
    } finally {
      await fake.close()
    }
  })

  it('offline at spawn goes direct and says so', async () => {
    const fake = await fakeGateway()
    try {
      const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
      await svc.refresh()
      fake.answer = false
      await svc.refresh()
      const node = terminal('c3', 'codex', { route: 'deepseek/deepseek-chat' })
      w.nodes.set('c3', node)
      const spawn = svc.envFor(node)
      expect(spawn).toEqual({ env: {}, args: [], effective: 'direct', offline: true })
      svc.recordEffective('c3', spawn)
      expect(svc.cardState('c3')).toMatchObject({ route: 'deepseek/deepseek-chat', effective: 'direct', appliesOn: 'restart', offline: true })
      svc.dispose()
    } finally {
      await fake.close()
    }
  })

  it('pi routes through a per-card agent dir; opencode is matched by the harness lookup', async () => {
    const fake = await fakeGateway()
    try {
      const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
      await svc.refresh()
      const pi = terminal('p1', 'pi', { route: 'group/smart' })
      w.nodes.set('p1', pi)
      const piSpawn = svc.envFor(pi)
      expect(piSpawn.effective).toBe('group/smart')
      expect(piSpawn.env.PI_CODING_AGENT_DIR).toMatch(/route[\\/]p1[\\/]pi$/)
      expect(w.files.some((f) => f.path.endsWith(native('/p1/pi/models.json')))).toBe(true)
      const oc = terminal('o1', 'opencode', { route: 'group/smart' })
      w.nodes.set('o1', oc)
      // opencode is matched by the service's harnessOf; this fake maps only claude/codex/pi,
      // so opencode reads as an unknown harness here and stays direct — the file path is
      // pinned in route-env.test.ts instead.
      expect(svc.envFor(oc).effective).toBe('direct')
      svc.dispose()
    } finally {
      await fake.close()
    }
  })
})

describe('routing a saved Codex thread', () => {
  function savedThread(provider: string): string {
    const sessions = path.join(w.home, '.codex', 'sessions')
    mkdirSync(sessions, { recursive: true })
    const file = path.join(sessions, 'rollout-2026-11-19T16-08-07-01a1f2d9-4367-7483-a12b-66016b3e2102.jsonl')
    writeFileSync(file, `${JSON.stringify({ type: 'session_meta', payload: { model_provider: provider } })}\n`)
    return file
  }

  it('resumes an OpenAI thread with its original provider when the fleet picks a Magpie model', async () => {
    const fake = await fakeGateway()
    const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
    try {
      await svc.refresh()
      svc.setDefault('group/smart')
      const node = terminal('codex-openai', 'codex -c model_provider=magpie', { codexSessionRef: savedThread('openai') })
      expect(svc.envFor(node)).toMatchObject({ effective: 'direct', env: {}, args: ['-c', 'model_provider="openai"'] })
      expect(svc.envFor(terminal('fresh', 'codex')).effective).toBe('group/smart')
    } finally {
      svc.dispose()
      await fake.close()
    }
  })

  it('defers an incompatible model pick even before the thread has ever been resumed by Cookrew', async () => {
    const fake = await fakeGateway()
    const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
    try {
      await svc.refresh()
      const id = 'codex-openai'
      w.nodes.set(id, terminal(id, 'codex', { codexSessionRef: savedThread('openai'), routeEffective: 'direct' }))
      const state = await svc.setCardRoute(id, 'group/smart')
      expect(state).toMatchObject({ route: 'group/smart', effective: 'direct', appliesOn: 'new-thread', note: expect.stringContaining('openai') })
      expect(w.respawned).toEqual([])
    } finally {
      svc.dispose()
      await fake.close()
    }
  })

  it('pins the rollout when the card or its explicit resume command only has the thread UUID', async () => {
    const fake = await fakeGateway()
    const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
    try {
      await svc.refresh()
      svc.setDefault('group/smart')
      savedThread('openai')
      const id = '01a1f2d9-4367-7483-a12b-66016b3e2102'
      const fromRef = terminal('ref', 'codex', { codexSessionRef: id })
      const fromCommand = terminal('command', `codex resume ${id}`)
      expect(svc.envFor(fromRef).args).toEqual(['-c', 'model_provider="openai"'])
      expect(svc.envFor(fromCommand).args).toEqual(['-c', 'model_provider="openai"'])
      const moved = terminal('moved', 'codex', {
        codexSessionRef: path.join(w.home, '.codex', 'sessions', 'removed', `rollout-2026-11-19T16-08-07-${id}.jsonl`)
      })
      expect(svc.envFor(moved).args).toEqual(['-c', 'model_provider="openai"'])
    } finally {
      svc.dispose()
      await fake.close()
    }
  })

  it('reads updated provider metadata before restarting the same bound rollout', async () => {
    const fake = await fakeGateway()
    const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
    try {
      await svc.refresh()
      const node = terminal('codex-resume', 'codex', {
        codexSessionRef: savedThread('magpie'),
        route: 'group/smart'
      })
      w.nodes.set(node.id, node)
      expect(svc.envFor(node).args).toContain('model_provider=magpie')

      savedThread('openai')
      expect(svc.envFor(node)).toMatchObject({
        effective: 'direct',
        args: ['-c', 'model_provider="openai"']
      })
      expect(svc.cardState(node.id)).toMatchObject({ appliesOn: 'new-thread', note: expect.stringContaining('openai') })
    } finally {
      svc.dispose()
      await fake.close()
    }
  })

  it('holds a saved resume with no readable metadata before applying a route', async () => {
    const node = terminal('codex-resume', 'codex', {
      codexSessionRef: path.join(w.home, '.codex', 'sessions', 'rollout-2026-11-19T16-08-07-01a1f2d9-4367-7483-a12b-66016b3e2102.jsonl'),
      route: 'group/smart'
    })
    w.nodes.set(node.id, node)
    const fake = await fakeGateway()
    const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
    try {
      await svc.refresh()
      expect(svc.envFor(node)).toMatchObject({ args: [], env: {}, blocked: expect.stringContaining('provider') })
      await svc.setCardRoute(node.id, 'deepseek/deepseek-chat')
      expect(w.respawned).toEqual([])
    } finally {
      svc.dispose()
      await fake.close()
    }
  })

  it('keeps the saved Magpie route when an outage temporarily blocks the resume', async () => {
    const fake = await fakeGateway()
    const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
    try {
      await svc.refresh()
      const node = terminal('offline', 'codex', { codexSessionRef: savedThread('magpie'), route: 'direct', routeEffective: 'group/smart' })
      fake.answer = false
      await svc.refresh()
      expect(svc.envFor(node)).toMatchObject({ blocked: expect.stringContaining('Magpie'), effective: 'group/smart', offline: true })
      fake.answer = true
      await svc.refresh()
      expect(svc.envFor(node)).toMatchObject({ effective: 'group/smart', offline: false })
    } finally {
      svc.dispose()
      await fake.close()
    }
  })

  it('keeps the previous Magpie model on a direct pick and restarts on a compatible new model', async () => {
    const fake = await fakeGateway()
    const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
    try {
      await svc.refresh()
      const id = 'codex-magpie'
      const codexSessionRef = savedThread('magpie')
      w.nodes.set(id, terminal(id, 'codex', { codexSessionRef, routeEffective: 'group/smart' }))
      expect(await svc.setCardRoute(id, 'direct')).toMatchObject({ effective: 'group/smart', appliesOn: 'new-thread' })
      expect(w.respawned).toEqual([])
      expect(svc.envFor(w.nodes.get(id)!).args).toContain('model=group/smart')
      expect(await svc.setCardRoute(id, 'deepseek/deepseek-chat')).toMatchObject({ effective: 'deepseek/deepseek-chat', appliesOn: 'now' })
      expect(w.respawned).toEqual([id])
      expect(svc.envFor(w.nodes.get(id)!).args).toContain('model=deepseek/deepseek-chat')
      expect(w.nodes.get(id)!.codexSessionRef).toBe(codexSessionRef)
    } finally {
      svc.dispose()
      await fake.close()
    }
  })
})

describe('setCardRoute', () => {
  it('on an idle, exactly-restorable card respawns in place: appliesOn now', async () => {
    const fake = await fakeGateway()
    try {
      const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
      await svc.refresh()
      const node = terminal('c4', 'claude')
      w.nodes.set('c4', node)
      svc.recordEffective('c4', svc.envFor(node))
      w.phases.set('c4', 'idle')
      const rows: unknown[] = []
      svc.on('card-route', (row) => rows.push(row))
      const result = await svc.setCardRoute('c4', 'group/smart')
      expect(w.respawned).toEqual(['c4'])
      expect(result).toMatchObject({ route: 'group/smart', effective: 'group/smart', appliesOn: 'now' })
      expect(rows.length).toBeGreaterThan(0)
      svc.dispose()
    } finally {
      await fake.close()
    }
  })

  it('a card with no session and no turn has nothing to lose: respawned at once even when the exact gate refuses', async () => {
    const fake = await fakeGateway()
    try {
      const turned = new Set<string>()
      const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` }, true, (id) => turned.has(id))
      await svc.refresh()
      w.exact = false
      w.phases.set('n1', 'idle')
      w.nodes.set('n1', terminal('n1', 'claude'))
      svc.recordEffective('n1', svc.envFor(w.nodes.get('n1')!))
      expect(await svc.setCardRoute('n1', 'group/smart')).toMatchObject({ appliesOn: 'now', effective: 'group/smart' })
      expect(w.respawned).toEqual(['n1'])
      // A session id, or a recorded turn, is something to lose: the gate decides.
      w.phases.set('n2', 'idle')
      w.nodes.set('n2', terminal('n2', 'claude', { claudeSessionId: 'abc' }))
      svc.recordEffective('n2', svc.envFor(w.nodes.get('n2')!))
      expect(await svc.setCardRoute('n2', 'group/smart')).toMatchObject({ appliesOn: 'restart' })
      w.phases.set('n3', 'idle')
      w.nodes.set('n3', terminal('n3', 'codex'))
      turned.add('n3')
      svc.recordEffective('n3', svc.envFor(w.nodes.get('n3')!))
      expect(await svc.setCardRoute('n3', 'group/smart')).toMatchObject({ appliesOn: 'restart' })
      expect(w.respawned).toEqual(['n1'])
      svc.dispose()
    } finally {
      await fake.close()
    }
  })

  it('a session file on disk makes a respawn safe before the tracker has verified it (round 6)', async () => {
    const fake = await fakeGateway()
    try {
      const onDisk = new Set<string>()
      const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` }, true, () => true, (node) => onDisk.has(node.id))
      await svc.refresh()
      w.exact = false // the lazy tracker has not verified anything yet
      w.phases.set('d1', 'idle')
      w.nodes.set('d1', terminal('d1', 'claude', { claudeSessionId: 'sess-1' }))
      svc.recordEffective('d1', svc.envFor(w.nodes.get('d1')!))
      onDisk.add('d1')
      expect(await svc.setCardRoute('d1', 'group/smart')).toMatchObject({ appliesOn: 'now', effective: 'group/smart' })
      expect(w.respawned).toEqual(['d1'])
      // No file for the id it names: refused, as before.
      w.phases.set('d2', 'idle')
      w.nodes.set('d2', terminal('d2', 'claude', { claudeSessionId: 'gone' }))
      svc.recordEffective('d2', svc.envFor(w.nodes.get('d2')!))
      expect(await svc.setCardRoute('d2', 'group/smart')).toMatchObject({ appliesOn: 'restart' })
      expect(w.respawned).toEqual(['d1'])
      svc.dispose()
    } finally {
      await fake.close()
    }
  })

  it('cards routed before a restart are seeded from their node data, so their activity is followed (round 6)', async () => {
    const fake = await fakeGateway()
    try {
      // Node data as the store reloads it: routed before the restart, direct, and served-but-routed (never).
      w.nodes.set('r1', terminal('r1', 'claude', { route: 'group/smart', routeEffective: 'group/smart' }))
      w.nodes.set('r2', terminal('r2', 'claude', { routeEffective: 'direct' }))
      w.nodes.set('r3', terminal('r3', 'claude', { routeEffective: 'group/smart', servedSession: { serviceId: 'x' } as never }))
      const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
      expect(svc.seedRouted()).toBe(1)
      await svc.refresh()
      svc.onActivity('r1', 'thinking')
      await sleep(30)
      expect(svc.health().live).toBe(1)
      svc.onActivity('r2', 'thinking')
      svc.onActivity('r3', 'thinking')
      expect(svc.health().live).toBe(1)
      svc.onActivity('r1', 'idle')
      expect(svc.health().live).toBe(0)
      svc.dispose()
    } finally {
      await fake.close()
    }
  })

  it('routeOfCard answers route and effective from one lookup, for Sous (HP round)', async () => {
    const fake = await fakeGateway()
    try {
      const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
      await svc.refresh()
      svc.setDefault('group/smart')
      w.nodes.set('s1', terminal('s1', 'claude'))
      expect(svc.routeOfCard('s1')).toEqual({ route: 'group/smart', effective: null })
      svc.recordEffective('s1', svc.envFor(w.nodes.get('s1')!))
      expect(svc.routeOfCard('s1')).toEqual({ route: 'group/smart', effective: 'group/smart' })
      w.nodes.set('s2', terminal('s2', 'claude', { route: 'direct', routeEffective: 'group/smart' }))
      expect(svc.routeOfCard('s2')).toEqual({ route: 'direct', effective: 'group/smart' })
      expect(svc.routeOfCard('nobody')).toBeNull()
      svc.dispose()
    } finally {
      await fake.close()
    }
  })

  it("a card's state carries the gateway's status now, not only whether it was offline at spawn", async () => {
    const fake = await fakeGateway()
    try {
      const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
      await svc.refresh()
      svc.setDefault('group/smart')
      w.nodes.set('g1', terminal('g1', 'claude'))
      svc.recordEffective('g1', svc.envFor(w.nodes.get('g1')!))
      expect(svc.cardState('g1')).toMatchObject({ effective: 'group/smart', offline: false, gateway: 'online' })
      fake.answer = false
      await svc.refresh()
      // Still routed, spawned while online — but its requests will fail now, and the card says so.
      expect(svc.cardState('g1')).toMatchObject({ effective: 'group/smart', offline: false, gateway: 'offline' })
      svc.dispose()
    } finally {
      await fake.close()
    }
  })

  it('on a busy card, or one that cannot be restored exactly, waits for the restart', async () => {
    const fake = await fakeGateway()
    try {
      const svc = service(w, { MAGPIE_ADDR: `:${fake.port}` })
      await svc.refresh()
      const node = terminal('c5', 'claude', { claudeSessionId: 'held' })
      w.nodes.set('c5', node)
      svc.recordEffective('c5', svc.envFor(node))
      w.phases.set('c5', 'thinking')
      expect(await svc.setCardRoute('c5', 'group/smart')).toMatchObject({ route: 'group/smart', effective: 'direct', appliesOn: 'restart' })
      w.phases.set('c5', 'idle')
      w.exact = false
      expect(await svc.setCardRoute('c5', 'deepseek/deepseek-chat')).toMatchObject({ appliesOn: 'restart' })
      expect(w.respawned).toEqual([])
      expect(await svc.setCardRoute('c5', 'nope/unknown')).toEqual({ error: 'not in the catalog: nope/unknown' })
      expect(await svc.setCardRoute('c5', 'bad id with spaces')).toEqual({ error: 'not a route id' })
      expect(await svc.setCardRoute('ghost', 'direct')).toEqual({ error: 'unknown terminal' })
      svc.dispose()
    } finally {
      await fake.close()
    }
  })
})
