// YOUR COMPUTERS, DRAWN (routing/DevicesGuide.tsx): four steps, an install line
// per computer for its own system, Use its Magpie held back until both switches
// are on and the computer is online, and no key anywhere on the page.
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DevicesGuideView } from '../src/renderer/src/routing/DevicesGuide'
import type { MagpieRemoteState } from '../src/renderer/src/routing/magpie-remote-store'
import { modelHereForRoute } from '../src/shared/devices-guide'
import { routeFixture } from '../src/shared/route-fixture'

const state = (over: Partial<MagpieRemoteState> = {}): MagpieRemoteState => ({
  list: {
    signedIn: true,
    forwarder: 3428,
    sealed: true,
    problem: null,
    desktopsKnown: true,
    desktops: [
      { id: 'aaaaaaaaaaaa', name: 'Solis-Core', online: true, providerId: null, os: 'linux', arch: 'x64' },
      { id: 'bbbbbbbbbbbb', name: 'Laptop', online: false, providerId: null, os: 'darwin', arch: 'arm64' }
    ]
  },
  readProblem: null,
  busy: [],
  problems: {},
  ...over
})

const render = (s: MagpieRemoteState, switches = { magpie: true, magpieRemote: true }): string =>
  renderToStaticMarkup(<DevicesGuideView state={s} switches={switches} modelHere={false} onUse={() => {}} onStop={() => {}} onAccount={() => {}} />)

describe('the devices guide', () => {
  it('shows model presence as unknown when a nonempty source catalogue is withheld', () => {
    const source = routeFixture('online')
    expect(source.models.length).toBeGreaterThan(0)
    const modelHere = modelHereForRoute({ ...source, models: [], withheld: { endpointInventory: true } })
    expect(modelHere).toBeNull()
    const html = renderToStaticMarkup(<DevicesGuideView state={state()} switches={{ magpie: true, magpieRemote: true }} modelHere={modelHere} onUse={() => {}} onStop={() => {}} onAccount={() => {}} />)
    expect(html).toContain('data-step="model" data-done="unknown"')
    expect(html).toContain('Model availability is hidden on this device.')
  })
  it('draws the four steps and each computer’s own install lines', () => {
    const html = render(state())
    for (const step of ['computers', 'agents', 'model', 'use']) expect(html).toContain(`data-step="${step}"`)
    expect(html).toContain('curl -fsSL https://claude.ai/install.sh | bash')
    expect(html).toContain('codex-x86_64-unknown-linux-musl')
    expect(html).toContain('codex-aarch64-apple-darwin')
    expect(html).toContain('Add a computer')
  })

  it('offers Use its Magpie for an online computer, and not for an offline one', () => {
    const html = render(state())
    expect(html).toMatch(/data-peer="aaaaaaaaaaaa"[\s\S]*?<button[^>]*class="cr-routing-btn primary"[^>]*>Use its Magpie/)
    expect(html).toMatch(/data-peer="bbbbbbbbbbbb"[\s\S]*?<button[^>]*disabled=""[^>]*>Use its Magpie/)
  })

  it('holds Use back and says why while Magpie remote is off', () => {
    const html = render(state(), { magpie: true, magpieRemote: false })
    expect(html).toContain('Turn on Magpie and Magpie remote')
    expect(html).toMatch(/data-peer="aaaaaaaaaaaa"[\s\S]*?disabled=""[^>]*>Use its Magpie/)
  })

  it('says a computer is in use, with its models’ name, and a way to stop', () => {
    const s = state()
    const html = render({ ...s, list: { ...(s.list as NonNullable<typeof s.list>), desktops: [{ ...(s.list as NonNullable<typeof s.list>).desktops[0], providerId: 'solis-core' }] } })
    expect(html).toContain('models as solis-core/…')
    expect(html).toContain('Stop using')
  })

  it('shows a failed try beside its computer, the forwarder’s port taken, and a sign-in first', () => {
    expect(render(state({ problems: { aaaaaaaaaaaa: 'Magpie remote is switched off on Solis-Core.' } }))).toContain('switched off on Solis-Core')
    const s = state()
    expect(render({ ...s, list: { ...(s.list as NonNullable<typeof s.list>), forwarder: null } })).toContain('port 3428')
    expect(render({ ...s, list: { ...(s.list as NonNullable<typeof s.list>), signedIn: false, desktops: [] } })).toContain('Sign in first')
  })

  it('never draws a key', () => {
    expect(render(state())).not.toMatch(/sk-magpie|cookrew-sealed/)
  })

  it('treats a route not read yet as no model here, not as hidden', () => {
    expect(modelHereForRoute(null)).toBe(false)
  })
})

describe('the devices guide in Launch settings (compact)', () => {
  const compact = (s: MagpieRemoteState): string =>
    renderToStaticMarkup(<DevicesGuideView compact state={s} switches={{ magpie: true, magpieRemote: true }} modelHere={false} onUse={() => {}} onStop={() => {}} onAccount={() => {}} />)
  const inUse = (): MagpieRemoteState => {
    const s = state()
    const list = s.list as NonNullable<typeof s.list>
    return { ...s, list: { ...list, desktops: [{ ...list.desktops[0], providerId: 'solis-core' }, list.desktops[1]] } }
  }

  it('is one row per computer with its one action, and an Add a computer row', () => {
    const html = compact(state())
    expect(html).toMatch(/data-peer="aaaaaaaaaaaa"[\s\S]*?>Use its Magpie</)
    expect(html).toMatch(/data-peer="bbbbbbbbbbbb"[\s\S]*?disabled=""[^>]*>Use its Magpie</)
    expect(html).toContain('Add a computer')
  })

  it('keeps the steps open until a computer’s Magpie is in use, then folds them', () => {
    expect(compact(state())).toMatch(/<details class="ls-fold" open="">/)
    const html = compact(inUse())
    expect(html).toMatch(/<details class="ls-fold">/)
    expect(html).toContain('models as solis-core/…')
    expect(html).toContain('Stop using')
    // Folded, not gone: all four steps are still there to open.
    for (const step of ['computers', 'agents', 'model', 'use']) expect(html).toContain(`data-step="${step}"`)
  })

  it('says why Use is held back while Magpie remote is off', () => {
    const html = renderToStaticMarkup(<DevicesGuideView compact state={state()} switches={{ magpie: true, magpieRemote: false }} modelHere={false} onUse={() => {}} onStop={() => {}} onAccount={() => {}} />)
    expect(html).toContain('Turn on Magpie and Magpie remote')
  })
})
