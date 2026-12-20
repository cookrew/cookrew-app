import { describe, expect, it } from 'vitest'
import { BOOT_WORDS, CONNECT_FOR_MS, OFFICIAL_FOR_MS, runSandboxBoot, type SandboxBootDeps } from '../src/main/sandbox-boot'
import type { LiveValues } from '../src/shared/launch-settings'
import type { SandboxBootFile, SandboxBootState } from '../src/shared/sandbox'
import { OFFICIAL_MODELS, SANDBOX_SETUP_FOR_MS } from '../src/shared/cloud'

/**
 * A COOKREW CLOUD SANDBOX BOOTS (main/sandbox-boot.ts with boot.json `cloud`):
 * no host Magpie at all (the host is another account), its OWN model pass from
 * its own session instead, the Cookrew Cloud provider in its Magpie, and the
 * default model `cookrew/<OFFICIAL_MODELS[0]>`. The step names stay: `magpie`
 * now means official models are ready.
 */

const BOOT: SandboxBootFile = {
  name: 'Ann’s box',
  host: { deviceId: 'provider-device', name: 'Solis-Core' },
  workspace: { name: 'main', dir: '/home/user/work/main' },
  agent: { preset: 'Claude Code', name: 'Claude', firstTask: 'Fix the tests' },
  cloud: { orderId: 'ord-1', account: 'cookrew-cloud' }
}

const DEFAULT = `cookrew/${OFFICIAL_MODELS[0]}`

function world(options: { official?: (n: number) => { ok: true; models: readonly string[] } | { ok: false; why: string }; catalog?: readonly string[]; noOfficial?: boolean } = {}) {
  const states: SandboxBootState[] = []
  const calls: string[] = []
  const clock = { at: 1_000 }
  let device: string | null = null
  let live: LiveValues = { magpie: false, magpieRemote: false }
  let asks = 0
  const deps: SandboxBootDeps = {
    files: {
      readBoot: () => BOOT,
      readCode: () => 'CODE',
      dropCode: () => void calls.push('drop code'),
      readState: () => states[states.length - 1] ?? null,
      writeState: (state) => void states.push(state),
      mkdirp: () => undefined
    },
    deviceId: () => device,
    join: async () => {
      calls.push('join')
      device = 'dev-ann'
      return { ok: true }
    },
    live: () => live,
    setLive: (values) => {
      calls.push(`live ${values.magpie} ${values.magpieRemote}`)
      live = values
      return true
    },
    connect: async (peer) => {
      calls.push(`connect ${peer}`)
      return { ok: true, providerId: 'solis-core' }
    },
    ...(options.noOfficial
      ? {}
      : {
          officialModels: async () => {
            asks += 1
            calls.push('official models')
            return options.official ? options.official(asks) : { ok: true, models: [...OFFICIAL_MODELS] }
          }
        }),
    hostedMark: async () => ({ ok: true, mark: { account: 'cookrew-cloud', orderId: 'ord-1' } }),
    models: async () => options.catalog ?? [DEFAULT, 'auto/DeepSeek-V4.1-Flash-HS'],
    setDefaultModel: (model) => void calls.push(`model ${model}`),
    workspaces: () => [],
    createWorkspace: () => ({ id: 'ws-1' }),
    focus: () => undefined,
    cards: () => [],
    createCard: (input) => {
      calls.push(`card ${input.preset} ${input.prompt ?? '-'}`)
      return { id: 'card-1' }
    },
    sleep: async (ms) => {
      clock.at += ms
    },
    now: () => clock.at
  }
  return { deps, states, calls, clock }
}

describe('a cloud sandbox’s boot', () => {
  it('takes official models on its own session, sets cookrew/<model>, and never asks the host’s Magpie', async () => {
    const w = world()
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(w.calls).toEqual(['join', 'drop code', 'live true false', 'official models', `model ${DEFAULT}`, 'card Claude Code Fix the tests'])
    expect(w.calls.some((c) => c.startsWith('connect'))).toBe(false)
    expect(w.states.map((s) => s.step)).toEqual(['joined', 'magpie', 'workspace', 'agent', 'ready'])
    // Every step's time is in state.json, the ready one holding them all.
    expect(Object.keys(w.states[w.states.length - 1].took ?? {})).toEqual(['join', 'models', 'workspace', 'agent'])
  })

  it('writes each step’s time as it goes, from the app’s own start', async () => {
    const w = world({ official: (n) => (n < 2 ? { ok: false, why: 'cookrew.dev did not answer.' } : { ok: true, models: [...OFFICIAL_MODELS] }) })
    await runSandboxBoot({ ...w.deps, startedAt: 400 })
    const took = w.states[w.states.length - 1].took
    expect(took?.start).toBe(600)
    // Two asks two seconds apart: the models step holds the wait.
    expect(took?.models).toBeGreaterThanOrEqual(2_000)
    expect(w.states[0].took).toEqual({ start: 600, join: 0 })
  })

  it('gives up on official models within OFFICIAL_FOR_MS, inside the order’s deadline', async () => {
    const never = world({ official: () => ({ ok: false, why: 'cookrew.dev did not answer.' }) })
    expect((await runSandboxBoot(never.deps)).step).toBe('failed')
    expect(never.clock.at - 1_000).toBeLessThanOrEqual(OFFICIAL_FOR_MS)
    expect(OFFICIAL_FOR_MS).toBeLessThan(SANDBOX_SETUP_FOR_MS)
  })

  it('asks again while the registry does not answer, then says why in state.json', async () => {
    const w = world({ official: (n) => (n < 3 ? { ok: false, why: 'cookrew.dev did not answer.' } : { ok: true, models: [...OFFICIAL_MODELS] }) })
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(w.calls.filter((c) => c === 'official models')).toHaveLength(3)

    const never = world({ official: () => ({ ok: false, why: 'Cookrew Cloud is not offering models right now. Try again later.' }) })
    const outcome = await runSandboxBoot(never.deps)
    expect(outcome).toEqual({ step: 'failed', error: 'Could not use Cookrew Cloud models: Cookrew Cloud is not offering models right now. Try again later.' })
    expect(never.clock.at - 1_000).toBeLessThanOrEqual(CONNECT_FOR_MS + 20_000)
  })

  it('a model the gateway offers in place of the first is the one set', async () => {
    const w = world({ official: () => ({ ok: true, models: ['DeepSeek-V5'] }), catalog: ['cookrew/DeepSeek-V5'] })
    await runSandboxBoot(w.deps)
    expect(w.calls).toContain('model cookrew/DeepSeek-V5')
  })

  it('an app that cannot take official models fails the boot with a sentence', async () => {
    const w = world({ noOfficial: true })
    const outcome = await runSandboxBoot(w.deps)
    expect(outcome.step).toBe('failed')
    expect(outcome.error).toMatch(/Cookrew Cloud/)
    expect(w.calls.some((c) => c.startsWith('connect'))).toBe(false)
  })
})

describe('a cloud sandbox confirms it is the one its account shows (security review M7)', () => {
  it('mints nothing when its own row’s hostedBy is not boot.cloud, and never asks the host’s Magpie', async () => {
    for (const mark of [null, { account: 'cookrew-cloud', orderId: 'ord-OTHER' }, { account: 'someone-else', orderId: 'ord-1' }]) {
      const w = world()
      w.deps.hostedMark = async () => ({ ok: true, mark })
      const outcome = await runSandboxBoot(w.deps)
      expect(outcome.step, JSON.stringify(mark)).toBe('failed')
      expect(outcome.error).toBe(BOOT_WORDS.notHosted)
      expect(w.calls.filter((c) => c === 'official models' || c.startsWith('connect'))).toEqual([])
    }
  })

  it('asks again while its account cannot be read, then goes on once it matches', async () => {
    const w = world()
    let asks = 0
    w.deps.hostedMark = async () => (++asks < 3 ? { ok: false, why: 'cookrew.dev did not answer.' } : { ok: true, mark: { account: 'cookrew-cloud', orderId: 'ord-1' } })
    expect(await runSandboxBoot(w.deps)).toEqual({ step: 'ready' })
    expect(asks).toBe(3)
  })

  it('an app that cannot read its own row fails the cloud boot', async () => {
    const w = world()
    delete (w.deps as { hostedMark?: unknown }).hostedMark
    expect((await runSandboxBoot(w.deps)).error).toBe(BOOT_WORDS.notHosted)
  })
})
