import { describe, expect, it } from 'vitest'
import { createProviderEligibility, PROVIDER_HOST_VAR, type EligibilityDeps } from '../src/main/cloud/provider-eligible'
import { ownSandboxMark } from '../src/main/cloud/own-mark'
import { DEFAULT_REGISTRY } from '../src/shared/launch-settings'

/**
 * PROVIDER HOST MODE IS OPTED INTO, AND ONLY ON THE OFFICIAL SERVER (security
 * review M5): COOKREW_PROVIDER_HOST=1, the official registry pinned, the
 * official account, a proved machine that makes sandboxes, and a device the
 * registry itself does not mark a sandbox.
 */

function deps(over: Partial<EligibilityDeps> = {}): EligibilityDeps & { asked: () => number } {
  let asked = 0
  return {
    optedIn: () => '1',
    appRegistry: () => DEFAULT_REGISTRY,
    accountRegistry: () => DEFAULT_REGISTRY,
    account: () => 'cookrew-cloud',
    trusted: () => true,
    sandboxCapable: () => true,
    ownMark: async () => {
      asked += 1
      return { ok: true, sandbox: null }
    },
    now: () => 0,
    ...over,
    asked: () => asked
  }
}

describe('provider eligibility', () => {
  it('is on only when everything holds', async () => {
    expect(PROVIDER_HOST_VAR).toBe('COOKREW_PROVIDER_HOST')
    expect(await createProviderEligibility(deps()).check()).toBe(true)
  })

  it('is off without the opt-in, off another registry, off another account, off unproved or without E2B', async () => {
    const offs: Partial<EligibilityDeps>[] = [
      { optedIn: () => undefined },
      { optedIn: () => 'yes' },
      { appRegistry: () => 'https://registry.example' },
      { accountRegistry: () => 'https://registry.example' },
      { account: () => 'someone' },
      { trusted: () => false },
      { sandboxCapable: () => false }
    ]
    for (const over of offs) expect(await createProviderEligibility(deps(over)).check(), JSON.stringify(Object.keys(over))).toBe(false)
  })

  it('is off on a device the registry marks a sandbox, or whose row cannot be read', async () => {
    expect(await createProviderEligibility(deps({ ownMark: async () => ({ ok: true, sandbox: { by: 'x', at: 1 } }) })).check()).toBe(false)
    expect(await createProviderEligibility(deps({ ownMark: async () => ({ ok: false }) })).check()).toBe(false)
  })

  it('asks the registry once in ten minutes, and not at all while anything else fails', async () => {
    const clock = { at: 0 }
    const d = deps({ now: () => clock.at })
    const e = createProviderEligibility(d)
    await e.check()
    await e.check()
    expect(d.asked()).toBe(1)
    clock.at = 10 * 60_000 + 1
    await e.check()
    expect(d.asked()).toBe(2)
    const off = deps({ optedIn: () => undefined })
    await createProviderEligibility(off).check()
    expect(off.asked()).toBe(0)
  })
})

describe('ownSandboxMark', () => {
  it('reads this device’s own row of GET /v2/me, its hostedBy included', async () => {
    const registry = async () => ({ ok: true as const, status: 200, body: { devices: [{ id: 'other', sandbox: { by: 'p', at: 1 } }, { id: 'dev-1', sandbox: { by: 'p', at: 2, hostedBy: { account: 'cookrew-cloud', orderId: 'ord-1' } } }] } })
    expect(await ownSandboxMark(registry, 'dev-1')).toEqual({ ok: true, sandbox: { by: 'p', at: 2, hostedBy: { account: 'cookrew-cloud', orderId: 'ord-1' } } })
    expect(await ownSandboxMark(async () => ({ ok: true as const, status: 200, body: { devices: [{ id: 'dev-1' }] } }), 'dev-1')).toEqual({ ok: true, sandbox: null })
  })

  it('is not read when the row is missing or the answer is not a list', async () => {
    expect((await ownSandboxMark(async () => ({ ok: true as const, status: 200, body: { devices: [] } }), 'dev-1')).ok).toBe(false)
    expect((await ownSandboxMark(async () => ({ ok: true as const, status: 200, body: {} }), 'dev-1')).ok).toBe(false)
    expect((await ownSandboxMark(async () => ({ ok: false as const, reason: 'offline' }), 'dev-1')).ok).toBe(false)
  })
})
