import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSandboxHost, nextSandboxName, SANDBOX_CAP, SANDBOX_LIFETIME_MS, SANDBOX_WORDS, type SandboxRegistry } from '../src/main/sandbox-host/host'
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
    readFile: async (file) => box.files.get(file) ?? null,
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

function fakeRegistry(options: { refuse?: string; removeFails?: boolean } = {}) {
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
    deviceNames: async () => ['Solis-Core', 'Sandbox 1', 'MacBook']
  }
  return { registry, removed, minted: () => minted }
}

const CONNECTION: E2bConnection = { apiKey: 'e2b_test_key', apiUrl: 'http://localhost:3000' }

function hostWith(sdk: SandboxSdk, registry: SandboxRegistry, overrides: { connection?: E2bConnection | null; self?: { deviceId: string; name: string } | null; routeDefault?: string | null } = {}) {
  const given: E2bConnection[] = []
  const host = createSandboxHost({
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

  it('says why the account gave no code, and makes no microVM', async () => {
    const { sdk, calls } = fakeSdk()
    const { host } = hostWith(sdk, fakeRegistry({ refuse: 'Only a proved machine can make sandboxes.' }).registry)
    expect(await host.create({})).toEqual({ ok: false, why: SANDBOX_WORDS.noCode('Only a proved machine can make sandboxes.') })
    expect(calls).toEqual([])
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
    const reg = fakeRegistry()
    const { host } = hostWith(sdk, reg.registry)
    await host.create({})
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
    const { host } = hostWith(sdk, fakeRegistry({ removeFails: true }).registry)
    await host.create({})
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
