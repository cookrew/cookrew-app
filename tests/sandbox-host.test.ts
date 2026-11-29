import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSandboxHost, nextSandboxName, SANDBOX_CAP, SANDBOX_LIFETIME_MS, SANDBOX_WORDS, STATE_MAX_BYTES, type SandboxRegistry } from '../src/main/sandbox-host/host'
import { fileLedger, memoryLedger, type SandboxLedger } from '../src/main/sandbox-host/ledger'
import { readFileSync, statSync } from 'node:fs'
import { e2bEnvFile, parseEnvLines, readE2bConnection } from '../src/main/sandbox-host/e2b-env'
import type { SandboxHandle, SandboxListing, SandboxSdk } from '../src/main/sandbox-host/sdk'
import type { E2bConnection } from '../src/main/sandbox-host/e2b-env'

/**
 * THE HOST HALF OF A SANDBOX DEVICE (main/sandbox-host): a fake E2B and a fake
 * registry, so every call the host makes, and the order it makes them in, is seen.
 */

interface FakeBox {
  id: string
  metadata: Record<string, string>
  files: Map<string, string>
  /** What its state.json is, when it is not a plain file: refused, or never answering. */
  special?: 'symlink' | 'fifo' | 'slow'
  runs: { command: string; background: boolean }[]
  killed: boolean
}

function fakeSdk(options: { failCreate?: boolean; failRun?: string; failKill?: boolean } = {}) {
  const boxes: FakeBox[] = []
  const calls: string[] = []
  const handle = (box: FakeBox): SandboxHandle => ({
    sandboxId: box.id,
    writeFile: async (file, data) => {
      calls.push(`write ${file}`)
      box.files.set(file, data)
    },
    readSmall: async (file, maxBytes) => {
      calls.push(`read ${box.id}`)
      // The host's one read: a regular file only, no more than the cap (sdk.ts · readSmall).
      if (file !== '/home/user/.cookrew-boot/state.json' || maxBytes !== STATE_MAX_BYTES) return null
      if (box.special === 'slow') return new Promise<string | null>(() => undefined)
      if (box.special) return null
      const text = box.files.get('/home/user/.cookrew-boot/state.json')
      return text === undefined || Buffer.byteLength(text) > maxBytes ? null : text
    },
    run: async (command, opts = {}) => {
      calls.push(`run ${command}${opts.background ? ' &' : ''}`)
      if (options.failRun && command.includes(options.failRun)) throw new Error('exit 1')
      box.runs.push({ command, background: opts.background === true })
    },
    kill: async () => {
      calls.push(`kill ${box.id}`)
      if (options.failKill) throw new Error('nope')
      box.killed = true
    }
  })
  const sdk: SandboxSdk = {
    create: async (template, opts) => {
      calls.push(`create ${template} ${opts.timeoutMs}`)
      if (options.failCreate) throw new Error('no capacity for e2b_test_key')
      const box: FakeBox = { id: `isb-${boxes.length + 1}`, metadata: opts.metadata, files: new Map(), runs: [], killed: false }
      boxes.push(box)
      return handle(box)
    },
    connect: async (id) => {
      const box = boxes.find((one) => one.id === id && !one.killed)
      if (!box) throw new Error('not found')
      return handle(box)
    },
    list: async (metadata): Promise<SandboxListing[]> =>
      boxes
        .filter((box) => !box.killed && Object.entries(metadata).every(([k, v]) => box.metadata[k] === v))
        .map((box) => ({ sandboxId: box.id, metadata: box.metadata, startedAt: 1, endAt: 2 }))
  }
  return { sdk, boxes, calls }
}

type Row = { id: string; name: string; sandbox?: { by: string; at: number } }

function fakeRegistry(options: { refuse?: string; removeFails?: boolean; devices?: Row[] } = {}) {
  const removed: string[] = []
  let minted = 0
  const registry: SandboxRegistry = {
    mintSandboxJoinCode: async () => {
      minted += 1
      return options.refuse ? { ok: false, reason: 'unknown', message: options.refuse } : { ok: true, value: { code: `CODE-${minted}` } }
    },
    removeSandboxDevice: async (id) => {
      if (options.removeFails) return { ok: false, reason: 'offline' }
      removed.push(id)
      return { ok: true, value: undefined }
    },
    devices: async () => [{ id: 'host-device-1', name: 'Solis-Core' }, { id: 'x1', name: 'Sandbox 1' }, { id: 'x2', name: 'MacBook' }, ...(options.devices ?? [])]
  }
  return { registry, removed, minted: () => minted }
}

const CONNECTION: E2bConnection = { apiKey: 'e2b_test_key', apiUrl: 'http://localhost:3000' }

function hostWith(sdk: SandboxSdk, registry: SandboxRegistry, overrides: { connection?: E2bConnection | null; self?: { deviceId: string; name: string } | null; routeDefault?: string | null; ledger?: SandboxLedger } = {}) {
  const given: E2bConnection[] = []
  const host = createSandboxHost({
    ledger: overrides.ledger ?? memoryLedger(),
    readTimeoutMs: 50,
    connection: () => (overrides.connection === undefined ? CONNECTION : overrides.connection),
    sdk: async (connection) => {
      given.push(connection)
      return sdk
    },
    registry,
    self: () => (overrides.self === undefined ? { deviceId: 'host-device-1', name: 'Solis-Core' } : overrides.self),
    routeDefault: () => (overrides.routeDefault === undefined ? 'claude/claude-haiku-5-5' : overrides.routeDefault)
  })
  return { host, given }
}

describe('nextSandboxName', () => {
  it('takes the first number no device of the account holds', () => {
    expect(nextSandboxName([])).toBe('Sandbox 1')
    expect(nextSandboxName(['Sandbox 1', 'sandbox 2', 'Mac'])).toBe('Sandbox 3')
  })
})

describe('createSandboxHost · create', () => {
  it('mints a sandbox code, makes the microVM, writes the boot directory with the code last, then starts the boot script', async () => {
    const { sdk, boxes, calls } = fakeSdk()
    const { registry } = fakeRegistry()
    const { host, given } = hostWith(sdk, registry)
    const made = await host.create({ firstTask: 'Say hello' })
    expect(made).toEqual({ ok: true, value: { sandboxId: 'isb-1', name: 'Sandbox 2' } })
    expect(given[0]).toBe(CONNECTION)
    expect(calls).toEqual([
      `create cookrew-device ${SANDBOX_LIFETIME_MS}`,
      'run mkdir -p /home/user/.cookrew-boot && chmod 700 /home/user/.cookrew-boot',
      'write /home/user/.cookrew-boot/boot.json',
      'write /home/user/.cookrew-boot/join-code',
      'run chmod 600 /home/user/.cookrew-boot/join-code',
      'run /opt/cookrew-boot/start.sh &'
    ])
    const box = boxes[0]
    expect(box.metadata).toEqual({ cookrew: 'device', name: 'Sandbox 2' })
    expect(box.files.get('/home/user/.cookrew-boot/join-code')).toBe('CODE-1\n')
    expect(JSON.parse(box.files.get('/home/user/.cookrew-boot/boot.json') ?? '')).toEqual({
      name: 'Sandbox 2',
      host: { deviceId: 'host-device-1', name: 'Solis-Core' },
      workspace: { name: 'Sandbox 2', dir: '/home/user/work/main' },
      model: 'claude/claude-haiku-5-5',
      agent: { preset: 'Claude Code', name: 'Claude', firstTask: 'Say hello' }
    })
  })

  it('keeps a typed name, and leaves the model and first task out when there are none', async () => {
    const { sdk, boxes } = fakeSdk()
    const { host } = hostWith(sdk, fakeRegistry().registry, { routeDefault: null })
    expect(await host.create({ name: '  Scratch  ' })).toMatchObject({ ok: true, value: { name: 'Scratch' } })
    expect(JSON.parse(boxes[0].files.get('/home/user/.cookrew-boot/boot.json') ?? '')).toEqual({
      name: 'Scratch',
      host: { deviceId: 'host-device-1', name: 'Solis-Core' },
      workspace: { name: 'Scratch', dir: '/home/user/work/main' },
      agent: { preset: 'Claude Code', name: 'Claude' }
    })
  })

  it('refuses past the cap, with a sentence, and mints nothing', async () => {
    const { sdk } = fakeSdk()
    const reg = fakeRegistry()
    const { host } = hostWith(sdk, reg.registry)
    for (let i = 0; i < SANDBOX_CAP; i += 1) expect((await host.create({})).ok).toBe(true)
    expect(await host.create({})).toEqual({ ok: false, why: SANDBOX_WORDS.cap(SANDBOX_CAP) })
    expect(reg.minted()).toBe(SANDBOX_CAP)
  })

  it('counts two creates asked at once against the cap one after the other', async () => {
    const { sdk } = fakeSdk()
    const { host } = hostWith(sdk, fakeRegistry().registry)
    const answers = await Promise.all(Array.from({ length: SANDBOX_CAP + 1 }, () => host.create({})))
    expect(answers.filter((a) => a.ok)).toHaveLength(SANDBOX_CAP)
    const names = answers.flatMap((a) => (a.ok ? [a.value.name] : []))
    expect(new Set(names).size).toBe(SANDBOX_CAP)
  })

  it('says why the account gave no code, and kills the microVM it made for it', async () => {
    const { sdk, boxes, calls } = fakeSdk()
    const { host } = hostWith(sdk, fakeRegistry({ refuse: 'Only a proved machine can make sandboxes.' }).registry)
    expect(await host.create({})).toEqual({ ok: false, why: SANDBOX_WORDS.noCode('Only a proved machine can make sandboxes.') })
    expect(calls).toEqual([`create cookrew-device ${SANDBOX_LIFETIME_MS}`, 'kill isb-1'])
    expect(boxes[0].killed).toBe(true)
  })

  // A code minted before the microVM exists is a live code with nowhere to go if the VM never starts.
  it('mints the code only once the microVM is up', async () => {
    const { sdk } = fakeSdk({ failCreate: true })
    const reg = fakeRegistry()
    const { host } = hostWith(sdk, reg.registry)
    expect(await host.create({})).toEqual({ ok: false, why: SANDBOX_WORDS.noVm })
    expect(reg.minted()).toBe(0)
  })

  it('a microVM that will not start is a sentence, never the SDK’s own words', async () => {
    const { sdk } = fakeSdk({ failCreate: true })
    const { host } = hostWith(sdk, fakeRegistry().registry)
    const answer = await host.create({})
    expect(answer).toEqual({ ok: false, why: SANDBOX_WORDS.noVm })
    expect(JSON.stringify(answer)).not.toContain('e2b_test_key')
  })

  it('a sandbox whose boot could not be written is killed again: it holds a live code', async () => {
    const { sdk, boxes } = fakeSdk({ failRun: 'start.sh' })
    const { host } = hostWith(sdk, fakeRegistry().registry)
    expect(await host.create({})).toEqual({ ok: false, why: SANDBOX_WORDS.noBoot })
    expect(boxes[0].killed).toBe(true)
  })

  it('makes none signed out, or on a computer without E2B', async () => {
    const { sdk } = fakeSdk()
    expect(await hostWith(sdk, fakeRegistry().registry, { self: null }).host.create({})).toEqual({ ok: false, why: SANDBOX_WORDS.signedOut })
    const none = hostWith(sdk, fakeRegistry().registry, { connection: null }).host
    expect(none.available()).toBe(false)
    expect(await none.create({})).toEqual({ ok: false, why: SANDBOX_WORDS.notHost })
    expect(await none.list()).toEqual({ ok: false, why: SANDBOX_WORDS.notHost })
  })
})

describe('createSandboxHost · list', () => {
  it('lists its own sandboxes with how far each got; one that wrote nothing yet is starting', async () => {
    const { sdk, boxes } = fakeSdk()
    const { host } = hostWith(sdk, fakeRegistry().registry)
    await host.create({ name: 'A' })
    await host.create({ name: 'B' })
    boxes[0].files.set('/home/user/.cookrew-boot/state.json', JSON.stringify({ step: 'failed', deviceId: 'dev-a', error: 'Could not use Solis-Core’s Magpie: no.', at: 5 }))
    // Another program's sandbox on the same E2B: never listed.
    boxes.push({ id: 'other', metadata: { app: 'x' }, files: new Map(), runs: [], killed: false })
    expect(await host.list()).toEqual({
      ok: true,
      value: [
        { sandboxId: 'isb-1', name: 'A', startedAt: 1, endAt: 2, step: 'failed', deviceId: 'dev-a', error: 'Could not use Solis-Core’s Magpie: no.' },
        { sandboxId: 'isb-2', name: 'B', startedAt: 1, endAt: 2, step: null, deviceId: null, error: null }
      ]
    })
  })
})

describe('createSandboxHost · destroy', () => {
  it('kills the sandbox, then takes its device off the account', async () => {
    const { sdk, boxes } = fakeSdk()
    const reg = fakeRegistry({ devices: [{ id: 'dev-9', name: 'Mine', sandbox: { by: 'host-device-1', at: 1 } }] })
    const { host } = hostWith(sdk, reg.registry)
    await host.create({ name: 'Mine' })
    boxes[0].files.set('/home/user/.cookrew-boot/state.json', JSON.stringify({ step: 'ready', deviceId: 'dev-9', at: 5 }))
    expect(await host.destroy('isb-1')).toEqual({ ok: true, value: { removedDevice: true } })
    expect(boxes[0].killed).toBe(true)
    expect(reg.removed).toEqual(['dev-9'])
  })

  it('a sandbox that never joined goes with no device to remove', async () => {
    const { sdk } = fakeSdk()
    const reg = fakeRegistry()
    const { host } = hostWith(sdk, reg.registry)
    await host.create({})
    expect(await host.destroy('isb-1')).toEqual({ ok: true, value: { removedDevice: false } })
    expect(reg.removed).toEqual([])
  })

  it('says so when the sandbox went but its device stayed on the account', async () => {
    const { sdk, boxes } = fakeSdk()
    const { host } = hostWith(sdk, fakeRegistry({ removeFails: true, devices: [{ id: 'dev-9', name: 'Mine', sandbox: { by: 'host-device-1', at: 1 } }] }).registry)
    await host.create({ name: 'Mine' })
    boxes[0].files.set('/home/user/.cookrew-boot/state.json', JSON.stringify({ step: 'ready', deviceId: 'dev-9', at: 5 }))
    expect(await host.destroy('isb-1')).toEqual({ ok: false, why: SANDBOX_WORDS.keptDevice })
    expect(boxes[0].killed).toBe(true)
  })

  it('says so when it could not be stopped, and leaves the device alone', async () => {
    const { sdk, boxes } = fakeSdk({ failKill: true })
    const reg = fakeRegistry()
    const { host } = hostWith(sdk, reg.registry)
    await host.create({})
    boxes[0].files.set('/home/user/.cookrew-boot/state.json', JSON.stringify({ step: 'ready', deviceId: 'dev-9', at: 5 }))
    expect(await host.destroy('isb-1')).toEqual({ ok: false, why: SANDBOX_WORDS.noKill })
    expect(reg.removed).toEqual([])
  })

  it('touches no sandbox it did not make, and no id that is not one', async () => {
    const { sdk, boxes } = fakeSdk()
    const { host } = hostWith(sdk, fakeRegistry().registry)
    boxes.push({ id: 'other', metadata: { app: 'x' }, files: new Map(), runs: [], killed: false })
    expect(await host.destroy('other')).toEqual({ ok: false, why: SANDBOX_WORDS.notOurs })
    expect(await host.destroy('../x')).toEqual({ ok: false, why: SANDBOX_WORDS.notOurs })
    expect(await host.destroy(42)).toEqual({ ok: false, why: SANDBOX_WORDS.notOurs })
    expect(boxes[0].killed).toBe(false)
  })
})

describe('the E2B credentials file', () => {
  let dir: string | null = null
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = null
  })

  it('reads `export KEY=value` lines, quoted or not', () => {
    expect(parseEnvLines('# e2b\nexport E2B_API_KEY="abc"\nE2B_API_URL=http://localhost:3000\n  export E2B_SANDBOX_URL=\'http://localhost:3002\'\nnot a line')).toEqual({
      E2B_API_KEY: 'abc',
      E2B_API_URL: 'http://localhost:3000',
      E2B_SANDBOX_URL: 'http://localhost:3002'
    })
  })

  it('a host with the file is sandbox-capable; without it, or without a key, it is not', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'e2b-env-'))
    const file = path.join(dir, 'env.sh')
    expect(readE2bConnection(file)).toBeNull()
    writeFileSync(file, 'export E2B_API_URL=http://localhost:3000\n')
    expect(readE2bConnection(file)).toBeNull()
    writeFileSync(file, 'export E2B_API_KEY=k1\nexport E2B_API_URL=http://localhost:3000\nexport E2B_SANDBOX_URL=http://localhost:3002\nexport E2B_DASHBOARD_URL=http://localhost:3001\n', { mode: 0o600 })
    expect(readE2bConnection(file)).toEqual({ apiKey: 'k1', apiUrl: 'http://localhost:3000', sandboxUrl: 'http://localhost:3002' })
  })

  it('COOKREW_E2B_ENV_FILE names another file', () => {
    expect(e2bEnvFile({ COOKREW_E2B_ENV_FILE: '/tmp/x.sh' }, '/home/u')).toBe('/tmp/x.sh')
    expect(e2bEnvFile({}, '/home/u')).toBe(path.join('/home/u', '.e2b-embed', 'env.sh'))
  })
})

describe('a host trusts nothing its sandboxes write', () => {
  const state = (box: FakeBox, body: unknown): void => void box.files.set('/home/user/.cookrew-boot/state.json', typeof body === 'string' ? body : JSON.stringify(body))

  it('keeps the first device id a sandbox reports, and ignores a later claim of another', async () => {
    const { sdk, boxes } = fakeSdk()
    const reg = fakeRegistry({ devices: [{ id: 'dev-9', name: 'Mine', sandbox: { by: 'host-device-1', at: 1 } }, { id: 'owner-mac', name: 'MacBook Pro' }] })
    const ledger = memoryLedger()
    const { host } = hostWith(sdk, reg.registry, { ledger })
    await host.create({ name: 'Mine' })
    state(boxes[0], { step: 'joined', deviceId: 'dev-9', at: 5 })
    expect((await host.list()).ok).toBe(true)
    state(boxes[0], { step: 'ready', deviceId: 'owner-mac', at: 6 })
    const listed = await host.list()
    expect(listed.ok && listed.value[0].deviceId).toBe('dev-9')
    expect(await host.destroy('isb-1')).toEqual({ ok: true, value: { removedDevice: true } })
    expect(reg.removed).toEqual(['dev-9'])
    expect(ledger.deviceOf('isb-1')).toBeNull()
  })

  it('removes no device the registry does not show as this host’s sandbox of that name', async () => {
    for (const devices of [
      [{ id: 'owner-mac', name: 'Sandbox 2' }],
      [{ id: 'owner-mac', name: 'Sandbox 2', sandbox: { by: 'another-host', at: 1 } }],
      [{ id: 'owner-mac', name: 'MacBook Pro', sandbox: { by: 'host-device-1', at: 1 } }],
      []
    ]) {
      const { sdk, boxes } = fakeSdk()
      const reg = fakeRegistry({ devices })
      const { host } = hostWith(sdk, reg.registry)
      await host.create({ name: 'Sandbox 2' })
      state(boxes[0], { step: 'ready', deviceId: 'owner-mac', at: 5 })
      expect(await host.destroy('isb-1'), JSON.stringify(devices)).toEqual({ ok: false, why: SANDBOX_WORDS.keptDevice })
      expect(boxes[0].killed).toBe(true)
      expect(reg.removed).toEqual([])
    }
  })

  it('reads no state file past its cap, and no symlink or FIFO', async () => {
    const { sdk, boxes } = fakeSdk()
    const { host } = hostWith(sdk, fakeRegistry().registry)
    for (let i = 0; i < 3; i += 1) await host.create({})
    state(boxes[0], JSON.stringify({ step: 'failed', at: 1, error: 'x'.repeat(STATE_MAX_BYTES) }))
    boxes[1].special = 'symlink'
    boxes[2].special = 'fifo'
    const listed = await host.list()
    expect(listed.ok && listed.value.map((row) => [row.step, row.error])).toEqual([[null, null], [null, null], [null, null]])
  })

  it('a sandbox that never answers does not hold up the list of the others', async () => {
    const { sdk, boxes } = fakeSdk()
    const { host } = hostWith(sdk, fakeRegistry().registry)
    await host.create({ name: 'Slow' })
    await host.create({ name: 'Fine' })
    boxes[0].special = 'slow'
    state(boxes[1], { step: 'ready', at: 2 })
    const listed = await host.list()
    expect(listed.ok && listed.value.map((row) => [row.name, row.step, row.noAnswer ?? false])).toEqual([['Slow', null, true], ['Fine', 'ready', false]])
  })

  it('cuts a sandbox’s words to a line, with no control characters', async () => {
    const { sdk, boxes } = fakeSdk()
    const { host } = hostWith(sdk, fakeRegistry().registry)
    await host.create({})
    state(boxes[0], { step: 'failed', at: 1, error: `\u001b[31mred\u0007 ${'y'.repeat(400)}` })
    const listed = await host.list()
    const error = listed.ok ? listed.value[0].error ?? '' : ''
    expect(error.length).toBeLessThanOrEqual(200)
    expect(error).not.toMatch(/[\u0000-\u001f\u007f]/)
    expect(error.startsWith('[31mred')).toBe(true)
  })
})

describe('fileLedger', () => {
  let dir: string | null = null
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = null
  })

  it('keeps the first id per sandbox on disk, private, across a restart', () => {
    dir = mkdtempSync(path.join(tmpdir(), 'sandbox-ledger-'))
    const file = path.join(dir, 'sandbox-devices.json')
    const ledger = fileLedger(file)
    expect(ledger.record('isb-1', 'dev-9')).toBe('dev-9')
    expect(ledger.record('isb-1', 'owner-mac')).toBe('dev-9')
    // POSIX modes: Windows has none to read (its files say 0o666).
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(fileLedger(file).deviceOf('isb-1')).toBe('dev-9')
    fileLedger(file).forget('isb-1')
    expect(fileLedger(file).deviceOf('isb-1')).toBeNull()
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({})
  })
})
