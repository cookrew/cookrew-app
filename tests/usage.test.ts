import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createRegistry } from '../registry/src/server'
import { RegistryStore } from '../registry/src/store'
import { TransparencyLog } from '../registry/src/log'
import { createV2 } from '../registry/src/v2-routes'
import { UsageCounts, type UsageTotals } from '../registry/src/usage-counts'
import { createUsage, SENT_REPORTS } from '../src/main/usage'
import { countedPairDoor, countedRoomInvites } from '../src/main/usage-sites'
import type { AccountPairDoor } from '../src/main/account-pair'
import {
  USAGE_EVENTS,
  USAGE_PAYLOAD_KEYS,
  readUsagePayload,
  usageShellOf,
  type UsageEvent,
  type UsagePayload
} from '../src/shared/usage-events'

/**
 * THE USAGE COUNTS, both ends: the allowlist refuses anything it did not name,
 * the client sends a finished day once (never while off, never retried), and
 * the registry keeps sums only, shown to one account.
 */

const INSTALL_ID = '3f2b8c1e-9d4a-4e7b-8a6f-0c1d2e3f4a5b'
const NOW = Date.UTC(2026, 11, 2, 13, 37, 42)
const DAY_MS = 86_400_000
const PASSWORD = 'correct horse battery staple'

const payload = (over: Partial<UsagePayload> = {}): UsagePayload => ({
  appVersion: '0.7.1',
  osFamily: 'mac',
  shell: 'mygo',
  installId: INSTALL_ID,
  day: '2026-12-01',
  counts: { app_started: 2, terminal_opened: 5 },
  ...over
})

describe('the usage allowlist (shared/usage-events.ts)', () => {
  it('names exactly the ten core flows and six fields', () => {
    expect(USAGE_EVENTS).toHaveLength(10)
    expect([...USAGE_PAYLOAD_KEYS].sort()).toEqual(['appVersion', 'counts', 'day', 'installId', 'osFamily', 'shell'])
  })

  it('takes a good row', () => {
    expect(readUsagePayload(payload())).toEqual(payload())
  })

  it.each([
    ['a seventh field', { ...payload(), workspace: 'secret project' }],
    ['a missing field', (({ shell: _shell, ...rest }) => rest)(payload())],
    ['an event not on the list', payload({ counts: { app_started: 1, prompt_typed: 3 } as never })],
    ['a prompt smuggled as an event name', payload({ counts: { 'fix the login bug': 1 } as never })],
    ['a fractional count', payload({ counts: { app_started: 1.5 } })],
    ['a zero count', payload({ counts: { app_started: 0 } })],
    ['a huge count', payload({ counts: { app_started: 10_001 } })],
    ['no counts', payload({ counts: {} })],
    ['counts as an array', { ...payload(), counts: [1, 2] }],
    ['a shell not on the list', payload({ shell: 'vscode' as never })],
    ['a path as the version', payload({ appVersion: '/Users/drej/0.7.1' })],
    ['a non-v4 id', payload({ installId: 'drej@example.com' })],
    ['a day that is no day', payload({ day: '2026-02-30' })],
    ['a time finer than a day', payload({ day: '2026-12-01T10:00' })]
  ])('refuses %s', (_name, value) => {
    expect(readUsagePayload(value)).toBeNull()
  })

  it('says mygo for the native shell and electron otherwise', () => {
    expect(usageShellOf({ COOKREW_SHELL: 'native' })).toBe('mygo')
    expect(usageShellOf({})).toBe('electron')
  })
})

describe('the usage client (src/main/usage.ts)', () => {
  let base = ''
  let clock = NOW
  let sent: { url: string; body: unknown }[] = []
  let answer: () => Promise<Response> = async () => new Response(null, { status: 204 })

  beforeEach(() => {
    base = mkdtempSync(path.join(tmpdir(), 'usage-'))
    clock = NOW
    sent = []
    answer = async () => new Response(null, { status: 204 })
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  const make = (over: { on?: boolean; env?: Record<string, string>; version?: string } = {}) =>
    createUsage({
      appVersion: over.version ?? '0.7.1',
      base,
      env: over.env ?? { COOKREW_SHELL: 'native' },
      platform: 'darwin',
      now: () => clock,
      origin: () => 'https://registry.test',
      isOn: () => over.on ?? true,
      installId: () => ((over.on ?? true) ? INSTALL_ID : null),
      schedule: () => undefined,
      fetch: async (url, init) => {
        sent.push({ url, body: JSON.parse(String(init.body)) })
        return answer()
      }
    })

  const ledger = (): { days: Record<string, Record<string, number>>; local: Record<string, unknown> } =>
    JSON.parse(readFileSync(path.join(base, 'usage.json'), 'utf8'))

  it('counts a day and sends it once, the day after, as one allowlisted row', async () => {
    const usage = make()
    usage.count('terminal_opened')
    usage.count('terminal_opened')
    usage.count('agent_started')
    await usage.sendFinished()
    expect(sent).toHaveLength(0) // today is not finished
    clock += DAY_MS
    await usage.sendFinished()
    expect(sent).toHaveLength(1)
    expect(sent[0].url).toBe('https://registry.test/v1/usage')
    expect(sent[0].body).toEqual({
      appVersion: '0.7.1',
      osFamily: 'mac',
      shell: 'mygo',
      installId: INSTALL_ID,
      day: '2026-12-02',
      counts: { app_started: 1, terminal_opened: 2, agent_started: 1 }
    })
    expect(readUsagePayload(sent[0].body)).not.toBeNull()
    await usage.sendFinished()
    expect(sent).toHaveLength(1)
  })

  it('tries a day once: a failure is dropped, not retried', async () => {
    answer = async () => {
      throw new Error('offline')
    }
    const usage = make()
    clock += DAY_MS
    await usage.sendFinished()
    expect(sent).toHaveLength(1)
    answer = async () => new Response(null, { status: 204 })
    await usage.sendFinished()
    await make().sendFinished()
    expect(sent).toHaveLength(1)
    expect(ledger().days['2026-12-02']).toBeUndefined()
  })

  it('off: sends nothing, keeps the day local, and does not send it after being turned on', async () => {
    const first = make({ on: false })
    first.count('workspace_created')
    first.flush()
    clock += DAY_MS
    await make({ on: false }).sendFinished()
    expect(sent).toHaveLength(0)
    expect(ledger().local['2026-12-02']).toBeDefined()
    await make({ on: true }).sendFinished()
    // Only today's app_started from the on-run is pending; yesterday stays local.
    expect(sent).toHaveLength(0)
  })

  it('never sends counts recorded while off if the switch is turned on that day', async () => {
    const off = make({ on: false })
    off.count('workspace_created')
    off.flush()
    const on = make({ on: true })
    on.count('terminal_opened')
    clock += DAY_MS
    await on.sendFinished()
    expect(sent).toHaveLength(1)
    expect(sent[0].body).toMatchObject({ counts: { app_started: 1, terminal_opened: 1 } })
    expect((sent[0].body as UsagePayload).counts.workspace_created).toBeUndefined()
  })

  it('a served session or a sandbox counts nothing and writes nothing', async () => {
    const usage = make({ env: { COOKREW_SERVED: '1' } })
    usage.count('terminal_opened')
    usage.flush()
    clock += DAY_MS
    await usage.sendFinished()
    expect(sent).toHaveLength(0)
    expect(() => readFileSync(path.join(base, 'usage.json'))).toThrow()
  })

  it('counts an update once, when the version changed since the last run', () => {
    make({ version: '0.7.0' }).flush()
    make({ version: '0.7.1' }).flush()
    make({ version: '0.7.1' }).flush()
    expect(ledger().days['2026-12-02']).toEqual({ app_started: 3, update_installed: 1 })
  })

  it('counts each report the person sent once (core/crash moves them into sent/)', () => {
    const sentDir = path.join(base, SENT_REPORTS)
    mkdirSync(sentDir, { recursive: true })
    writeFileSync(path.join(sentDir, 'a.json'), '{}')
    writeFileSync(path.join(sentDir, 'b.json'), '{}')
    make().flush()
    writeFileSync(path.join(sentDir, 'c.json'), '{}')
    make().flush()
    expect(ledger().days['2026-12-02']?.crash_reported).toBe(3)
  })

  it('the electron shell says so', async () => {
    make({ env: {} }).flush()
    clock += DAY_MS
    await make({ env: {} }).sendFinished()
    expect((sent[0].body as UsagePayload).shell).toBe('electron')
  })
})

describe('the usage doors (usage-sites.ts)', () => {
  it('counts a pairing begun and done, and nothing for a refusal', async () => {
    const counted: UsageEvent[] = []
    let ok = true
    const door = countedPairDoor(
      {
        offer: () => ({}) as never,
        begin: async () => ({ status: ok ? 200 : 403, body: {} as never }),
        finish: async () => ({ status: ok ? 200 : 403, body: { ok } as never })
      } satisfies AccountPairDoor,
      (event) => counted.push(event)
    )
    await door.begin({ body: {}, bridged: null })
    await door.finish({ body: {}, bridged: null })
    ok = false
    await door.begin({ body: {}, bridged: null })
    await door.finish({ body: {}, bridged: null })
    expect(counted).toEqual(['pair_started', 'pair_done'])
  })

  it('counts a room shared when its invite link was made', async () => {
    const counted: UsageEvent[] = []
    const made = countedRoomInvites('room-invites:new', async () => ({ ok: true }), (e) => counted.push(e))
    const refused = countedRoomInvites('room-invites:new', async () => ({ ok: false }), (e) => counted.push(e))
    const other = countedRoomInvites('room-invite:accept', async () => ({ ok: true }), (e) => counted.push(e))
    await made('room')
    await refused('room')
    await other('token')
    expect(counted).toEqual(['room_shared'])
  })
})

describe('POST/GET /v1/usage (registry)', () => {
  let dir = ''
  let server: Server | null = null
  let origin = ''
  let counts: UsageCounts

  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'usage-reg-'))
    counts = new UsageCounts(dir, () => NOW)
    server = createRegistry({
      store: new RegistryStore(dir),
      log: new TransparencyLog(dir),
      v2: createV2(dir, { secondStep: 'legacy', limits: { accountsPerMinute: 1000, sessionsPerMinute: 1000 } }),
      usage: { counts, owner: 'drej', perMinute: 1000 }
    })
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterEach(async () => {
    await new Promise<void>((resolve) => {
      server?.closeAllConnections()
      server?.close(() => resolve())
    })
    rmSync(dir, { recursive: true, force: true })
  })

  const post = (body: unknown): Promise<Response> =>
    fetch(`${origin}/v1/usage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

  const signIn = async (username: string): Promise<string> => {
    const response = await fetch(`${origin}/v2/accounts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username,
        password: PASSWORD,
        device: { id: randomUUID(), kind: 'desktop', name: 'This Mac', jwk: { kty: 'OKP', crv: 'Ed25519', x: 'Zm9vYmFyZm9vYmFyZm9vYmFyZm9vYmFyZm9vYmFyYWE' } }
      })
    })
    expect(response.status).toBe(201)
    return ((await response.json()) as { session: { token: string } }).session.token
  }

  it('takes a good day, keeps sums without the install id, and shows them to the owner only', async () => {
    expect((await post(payload())).status).toBe(204)
    expect((await post(payload({ counts: { terminal_opened: 1 } }))).status).toBe(204)
    await counts.flush()
    expect(readFileSync(path.join(dir, 'usage.json'), 'utf8')).not.toContain(INSTALL_ID)
    expect((await fetch(`${origin}/v1/usage`)).status).toBe(401)
    const mallory = await signIn('mallory')
    expect((await fetch(`${origin}/v1/usage`, { headers: { authorization: `Bearer ${mallory}` } })).status).toBe(403)
    const owner = await signIn('drej')
    const totals = (await (await fetch(`${origin}/v1/usage`, { headers: { authorization: `Bearer ${owner}` } })).json()) as UsageTotals
    expect(totals.totals.terminal_opened).toBe(6)
    expect(totals.totals.app_started).toBe(2)
    expect(totals.reporters['2026-12-01']).toBe(2)
    expect(totals.days.every((row) => row.shell === 'mygo')).toBe(true)
  })

  it('refuses an extra field, an unknown event, and a day far from the server’s', async () => {
    expect((await post({ ...payload(), cardName: 'Alma' })).status).toBe(400)
    expect((await post(payload({ counts: { secret: 1 } as never }))).status).toBe(400)
    expect((await post(payload({ day: '2025-01-01' }))).status).toBe(400)
    expect(counts.totals().days).toHaveLength(0)
  })
})
