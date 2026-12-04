import { describe, expect, it, vi } from 'vitest'
import { createRelayMachines, type RelayMachineDeps } from '../src/renderer/src/relay-machine-call'

/**
 * EVERY MACHINE OF THE ACCOUNT, FROM THE CONSOLE (owner 2026-11-10: the Devices
 * level shows them all, live). The console reads and works each machine at its
 * own address on the relay with this browser's OWN key for it, entering a
 * machine's door with the account pass when it holds none. One machine's token
 * never goes to another, and the account session goes to the relay only.
 */

const SOLIS = '22222222-2222-4222-8222-222222222222'
const API = 'https://api.cookrew.dev'
const SOLIS_BASE = `${API}/api/m/${SOLIS}`

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function world(over: Partial<RelayMachineDeps> = {}) {
  const store = new Map<string, string>()
  const calls: { url: string; init: RequestInit }[] = []
  const answers: Response[] = []
  const deps: RelayMachineDeps = {
    machineBase: (id) => `${API}/api/m/${id}`,
    relayHeaders: () => ({ 'x-cookrew-session': 'account-session' }),
    fetch: vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return answers.shift() ?? json(200, { ok: true })
    }),
    tokens: { read: (key) => store.get(key) ?? null, write: (key, value) => void store.set(key, value), drop: (key) => void store.delete(key) },
    enter: vi.fn(async (_target: string, id: string) => ({ kind: 'entered' as const, token: `key-for-${id}`, desktopId: id, until: 0 })),
    ...over
  }
  return { deps, store, calls, answers, machines: createRelayMachines(deps) }
}

const auth = (init: RequestInit): string | undefined => (init.headers as Record<string, string>).authorization

describe('createRelayMachines', () => {
  it('a machine this browser holds no key for is entered once, with the pass, and its key kept', async () => {
    const w = world()
    w.answers.push(json(200, { cards: [], workspaces: [] }))
    expect(await w.machines.call(SOLIS, 'GET', 'api/watch/cards')).toEqual({ status: 200, body: { cards: [], workspaces: [] } })
    expect(w.deps.enter).toHaveBeenCalledWith(SOLIS_BASE, SOLIS)
    expect(w.store.get(`cr_token:${SOLIS}`)).toBe(`key-for-${SOLIS}`)
    expect(w.calls[0]?.url).toBe(`${SOLIS_BASE}/api/watch/cards`)
    expect(auth(w.calls[0]!.init)).toBe(`Bearer key-for-${SOLIS}`)
    // To the relay: another origin, no cookie, and the account session in its own header.
    expect(w.calls[0]!.init).toMatchObject({ mode: 'cors', credentials: 'omit' })
    expect((w.calls[0]!.init.headers as Record<string, string>)['x-cookrew-session']).toBe('account-session')
    await w.machines.call(SOLIS, 'GET', 'api/watch/cards')
    expect(w.deps.enter).toHaveBeenCalledTimes(1)
  })

  it('asks a read again with the tag it holds IN THE ADDRESS, never as a header, and a 304 is the answer it held (bytes 0.6.2)', async () => {
    const w = world()
    const tagged = (body: unknown, tag: string): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json', etag: tag } })
    w.answers.push(tagged({ rev: 1 }, 'W/"r1"'), new Response(null, { status: 304, headers: { etag: 'W/"r1"' } }), tagged({ rev: 2 }, 'W/"r2"'))
    expect(await w.machines.fleetOf(SOLIS)).toEqual({ rev: 1 })
    expect(await w.machines.fleetOf(SOLIS)).toEqual({ rev: 1 })
    expect(await w.machines.fleetOf(SOLIS)).toEqual({ rev: 2 })
    expect(w.calls.map((c) => c.url)).toEqual([`${SOLIS_BASE}/api/fleet`, `${SOLIS_BASE}/api/fleet?etag=${encodeURIComponent('W/"r1"')}`, `${SOLIS_BASE}/api/fleet?etag=${encodeURIComponent('W/"r1"')}`])
    // A header the page sets itself would send Chrome past its preflight cache on every call.
    for (const call of w.calls) expect(Object.keys(call.init.headers as Record<string, string>).map((k) => k.toLowerCase())).not.toContain('if-none-match')
    // Joined to a route that already has a query, and the same for a card read.
    w.answers.push(tagged({ cards: [] }, 'W/"c1"'))
    await w.machines.call(SOLIS, 'GET', 'api/watch/cards?workspace=w-1&full=none')
    await w.machines.call(SOLIS, 'GET', 'api/watch/cards?workspace=w-1&full=none')
    expect(w.calls.at(-1)?.url).toBe(`${SOLIS_BASE}/api/watch/cards?workspace=w-1&full=none&etag=${encodeURIComponent('W/"c1"')}`)
  })

  it('a 304 hands back the answer whose tag was sent, even when a newer one landed meanwhile (review, bytes 0.6.2)', async () => {
    const w = world()
    let release: ((response: Response) => void) | null = null
    let round = 0
    ;(w.deps as { fetch: RelayMachineDeps['fetch'] }).fetch = vi.fn(async (url: string, init: RequestInit) => {
      w.calls.push({ url, init })
      round += 1
      if (round === 1) return new Response('{"rev":1}', { status: 200, headers: { etag: 'W/"r1"' } })
      // The second read is held until the third has stored a newer answer.
      if (round === 2) return new Promise<Response>((resolve) => void (release = resolve))
      return new Response('{"rev":2}', { status: 200, headers: { etag: 'W/"r2"' } })
    })
    const machines = createRelayMachines(w.deps)
    await machines.fleetOf(SOLIS)
    const slow = machines.fleetOf(SOLIS)
    await vi.waitFor(() => expect(release).not.toBeNull())
    expect(await machines.fleetOf(SOLIS)).toEqual({ rev: 2 })
    release!(new Response(null, { status: 304, headers: { etag: 'W/"r1"' } }))
    // The machine vouched for r1, the tag that read sent: r1 is what it says.
    expect(await slow).toEqual({ rev: 1 })
    // And the newer answer is still the one held.
    ;(w.deps as { fetch: RelayMachineDeps['fetch'] }).fetch = vi.fn(async (url: string, init: RequestInit) => (w.calls.push({ url, init }), new Response(null, { status: 304 })))
    expect(await createRelayMachines(w.deps).fleetOf(SOLIS)).toBeNull()
    expect(await machines.fleetOf(SOLIS)).toEqual({ rev: 2 })
  })

  it('a 304 to a read that named no tag is asked once more, whole', async () => {
    const w = world()
    w.answers.push(new Response(null, { status: 304 }), new Response('{"rev":5}', { status: 200, headers: { etag: 'W/"r5"' } }))
    expect(await w.machines.fleetOf(SOLIS)).toEqual({ rev: 5 })
    expect(w.calls.map((c) => c.url)).toEqual([`${SOLIS_BASE}/api/fleet`, `${SOLIS_BASE}/api/fleet`])
  })

  it('reuses nothing held under a key it no longer holds, and nothing for a write', async () => {
    const w = world()
    w.store.set(`cr_token:${SOLIS}`, 'first')
    w.answers.push(new Response('{"rev":1}', { status: 200, headers: { etag: 'W/"r1"' } }))
    await w.machines.fleetOf(SOLIS)
    w.store.set(`cr_token:${SOLIS}`, 'second')
    await w.machines.fleetOf(SOLIS)
    expect(w.calls[1]?.url).toBe(`${SOLIS_BASE}/api/fleet`)
    await w.machines.call(SOLIS, 'POST', 'api/terminal/t-1/input', { text: 'go' })
    expect(w.calls.at(-1)?.url).toBe(`${SOLIS_BASE}/api/terminal/t-1/input`)
  })

  it('a key that machine no longer takes is dropped and the door asked again, once', async () => {
    const w = world()
    w.store.set(`cr_token:${SOLIS}`, 'old')
    w.answers.push(json(401, { error: 'Unauthorized' }), json(200, { fine: true }))
    expect(await w.machines.call(SOLIS, 'GET', 'api/watch/cards')).toEqual({ status: 200, body: { fine: true } })
    expect(w.calls.map((c) => auth(c.init))).toEqual(['Bearer old', `Bearer key-for-${SOLIS}`])
  })

  it('sends a POST body as JSON; refuses, sending nothing, what is not on the list', async () => {
    const w = world()
    await w.machines.call(SOLIS, 'POST', 'api/terminal/t-1/input', { text: 'hi' })
    expect(w.calls[0]?.init).toMatchObject({ method: 'POST', body: '{"text":"hi"}' })
    for (const [id, method, route] of [[SOLIS, 'POST', 'api/terminal/t-1/raw'], ['nope', 'GET', 'api/watch/cards'], [SOLIS, 'GET', 'https://evil/x']] as const) {
      expect(await w.machines.call(id, method, route)).toEqual({ status: 0, body: null })
    }
    expect(w.calls).toHaveLength(1)
  })

  it('a picture comes back as base64, as the desktop gets it', async () => {
    const w = world()
    w.answers.push(new Response(new Uint8Array([0xff, 0xd8, 9]), { status: 200, headers: { 'content-type': 'image/jpeg' } }))
    expect(await w.machines.call(SOLIS, 'GET', 'api/watch/item/b1/frame?w=640')).toEqual({ status: 200, picture: { type: 'image/jpeg', data: btoa(String.fromCharCode(0xff, 0xd8, 9)) } })
  })

  it('reads its summary and its gauges; null for anything but an answer', async () => {
    const w = world()
    w.answers.push(json(200, { v: 1, workspaces: [] }), json(500, {}))
    expect(await w.machines.fleetOf(SOLIS)).toEqual({ v: 1, workspaces: [] })
    expect(await w.machines.fleetOf(SOLIS)).toBeNull()
    expect(w.calls[0]?.url).toBe(`${SOLIS_BASE}/api/fleet`)
  })

  it('says why a machine cannot be read: no pass, its own words, or nothing answered', async () => {
    const proof = world({ enter: vi.fn(async () => ({ kind: 'needs-proof' as const })) })
    expect(await proof.machines.fleetOf(SOLIS)).toBeNull()
    expect(proof.machines.why(SOLIS)).toEqual({ kind: 'needs-proof' })
    expect(proof.calls).toHaveLength(0)
    const refused = world({ enter: vi.fn(async () => ({ kind: 'refused' as const, message: 'This machine forgot this browser.' })) })
    await refused.machines.fleetOf(SOLIS)
    expect(refused.machines.why(SOLIS)).toEqual({ kind: 'refused', message: 'This machine forgot this browser.' })
    const down = world({ fetch: vi.fn(async () => Promise.reject(new Error('down'))) })
    expect(await down.machines.call(SOLIS, 'GET', 'api/watch/cards')).toEqual({ status: 0, body: null })
    expect(down.machines.why(SOLIS)).toEqual({ kind: 'offline' })
    // Read once: what stood in the way is gone.
    const fine = world()
    await fine.machines.fleetOf(SOLIS)
    expect(fine.machines.why(SOLIS)).toBeNull()
  })

  it("the page's own sentence (a door it could not get through sealed) is kept as the page's, whole", async () => {
    const long = `${'This page could not reach the machine sealed. '.repeat(6)}End.`
    const said = world({ enter: vi.fn(async () => ({ kind: 'failed' as const, message: long })) })
    await said.machines.fleetOf(SOLIS)
    expect(said.machines.why(SOLIS)).toEqual({ kind: 'page', message: long })
  })

  // Security review 2026-11-10 (L2): the relay answers 401 itself when the account session has ended; that is not the machine forgetting this browser.
  it('a 401 from the relay (signed out) keeps this browser’s keys; only the machine’s own 401 drops one', async () => {
    const w = world()
    w.store.set(`cr_token:${SOLIS}`, 'kept')
    w.answers.push(json(401, { error: 'unauthenticated' }))
    expect(await w.machines.call(SOLIS, 'GET', 'api/watch/cards')).toEqual({ status: 0, body: null })
    expect(w.store.get(`cr_token:${SOLIS}`)).toBe('kept')
    expect(w.deps.enter).not.toHaveBeenCalled()
  })

  // In a real browser, 2026-11-11: a machine that let go of its line read "online …" for a minute.
  it('the relay’s own word that a machine holds no line is that machine not answering, and is not taken for its answer', async () => {
    const w = world()
    w.store.set(`cr_token:${SOLIS}`, 'kept')
    w.answers.push(json(503, { error: 'no_link', message: 'That machine is not holding a relay session just now.' }))
    expect(await w.machines.fleetOf(SOLIS)).toBeNull()
    expect(w.machines.why(SOLIS)).toEqual({ kind: 'offline' })
    // Its key stands: nothing about the machine changed but its line.
    expect(w.store.get(`cr_token:${SOLIS}`)).toBe('kept')
    // A 503 the machine itself answers (it is there, and says it cannot) is an answer like any other.
    w.answers.push(json(503, { error: 'fleet not wired' }))
    await w.machines.fleetOf(SOLIS)
    expect(w.machines.why(SOLIS)).toBeNull()
  })

  it('a page with no relay (a machine’s own page) reads no other machine', async () => {
    const w = world({ machineBase: () => null })
    expect(await w.machines.call(SOLIS, 'GET', 'api/watch/cards')).toEqual({ status: 0, body: null })
    expect(w.calls).toHaveLength(0)
  })

  it('two reads at once enter the door once', async () => {
    const w = world()
    await Promise.all([w.machines.fleetOf(SOLIS), w.machines.fleetOf(SOLIS), w.machines.call(SOLIS, 'GET', 'api/watch/cards')])
    expect(w.deps.enter).toHaveBeenCalledTimes(1)
  })
})

/**
 * THE PAGE'S OWN WIRING OF THOSE DOORS (relayMachines). A fleet read is keyed by
 * the machine's id and does not follow the machine in scope, so its door must
 * not be ended by a change of scope either: the console's own door (console-wiring.ts)
 * is bound to the scope; the fleet's is bound to the relay it went through.
 */
describe('relayMachines, as the page wires it', () => {
  const MAC = '11111111-1111-4111-8111-111111111111'
  type DoorOptions = { readonly explicit?: boolean; readonly held?: () => () => boolean } | undefined

  it('enters a machine’s door with a guard that holds whichever machine is in scope', async () => {
    vi.resetModules()
    const options: DoorOptions[] = []
    const retrying: DoorOptions[] = []
    vi.doMock('../src/renderer/src/account-pair-client', () => ({
      browserPairDeps: (_base: string, _device: unknown, _scope: unknown, given?: DoorOptions) => {
        options.push(given)
        return { grants: { read: () => null, write: () => undefined, clear: () => undefined } }
      },
      enterWithGrant: async () => ({ kind: 'needs-proof' as const }),
      // The fleet's reads go again sealed when a machine refuses them in the clear (one sign-in).
      sealedRetrying: (send: unknown, given?: DoorOptions) => {
        retrying.push(given)
        return send
      }
    }))
    try {
      const { inConsole } = await import('./support/console-scope')
      const scope = await inConsole(MAC)
      const { relayMachines } = await import('../src/renderer/src/relay-machine-call')
      const machines = await relayMachines()
      await machines.fleetOf(SOLIS)
      expect(options).toHaveLength(1)
      // Not a person's ask: a fleet read waits its turn.
      expect(options[0]?.explicit).not.toBe(true)
      const held = options[0]?.held
      expect(held).toBeTypeOf('function')
      const guard = (held as () => () => boolean)()
      scope.enterMachine(SOLIS)
      expect(guard()).toBe(true)
      scope.enterMachine(null)
      expect(guard()).toBe(true)
      // The reads' own sealed retry holds the relay, not the machine in scope.
      expect(retrying).toHaveLength(1)
      expect(retrying[0]?.held).toBeTypeOf('function')
    } finally {
      vi.doUnmock('../src/renderer/src/account-pair-client')
      vi.resetModules()
    }
  })
})
