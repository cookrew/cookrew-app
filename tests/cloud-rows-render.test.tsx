import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { cloudModelsLines } from '../src/renderer/src/routing/cloud-models-view'
import { CloudModelsRowView } from '../src/renderer/src/routing/CloudModelsRow'
import { CloudSandboxesView } from '../src/renderer/src/routing/CloudSandboxesSection'
import { liveOrders, offeredProviders } from '../src/renderer/src/routing/cloud-sandboxes-view'
import { MODELS_WORDS, ORDER_STATE_WORDS, SANDBOX_ORDER_WORDS } from '../src/shared/cloud-words'
import type { ProviderOffer, SandboxOrder } from '../src/shared/cloud'

/**
 * COOKREW CLOUD ON SCREEN (routing/CloudModelsRow.tsx, CloudSandboxesSection.tsx):
 * an offer, never on by itself; today's use in money; the pause and the limit
 * as plain sentences; and every word of another party (a provider's name, an
 * order's error) drawn as text, never as markup.
 */

const noop = (): void => undefined

describe('cloudModelsLines', () => {
  it('says what is offered and today’s use in money', () => {
    expect(cloudModelsLines({ on: true, models: ['DeepSeek-V4.1-Flash-HS'], renewsAt: 1 }, { ok: true, value: { usedCredit: 1_200_000, dailyCredit: 14_000_000, paused: false } })).toEqual({
      models: 'Models: DeepSeek-V4.1-Flash-HS',
      today: 'Today: ¥1.20 of ¥14.00',
      refusal: null
    })
  })

  it('the pause and the limit are sentences; a refusal is its own', () => {
    expect(cloudModelsLines({ on: true, models: ['m'], renewsAt: 1 }, { ok: true, value: { usedCredit: 1, dailyCredit: 14_000_000, paused: true } }).refusal).toBe(MODELS_WORDS.paused)
    expect(cloudModelsLines({ on: true, models: ['m'], renewsAt: 1 }, { ok: true, value: { usedCredit: 14_000_000, dailyCredit: 14_000_000, paused: false } }).refusal).toBe(MODELS_WORDS.limit)
    expect(cloudModelsLines({ on: true, models: ['m'], renewsAt: 1 }, { ok: false, why: MODELS_WORDS.passRefused })).toEqual({ models: 'Models: m', today: null, refusal: MODELS_WORDS.passRefused })
    expect(cloudModelsLines({ on: true, models: ['m'], renewsAt: 1 }, null).today).toBe(MODELS_WORDS.todayUnknown)
  })
})

describe('CloudModelsRowView', () => {
  it('off: one button that offers it', () => {
    const html = renderToStaticMarkup(<CloudModelsRowView status={{ on: false, models: [], renewsAt: null }} usage={null} busy={null} problem={null} onEnable={noop} onDisable={noop} />)
    expect(html).toContain(MODELS_WORDS.offer)
    expect(html).not.toContain(MODELS_WORDS.turnOff)
  })

  it('on: the models, today’s use, a Turn off', () => {
    const html = renderToStaticMarkup(<CloudModelsRowView status={{ on: true, models: ['DeepSeek-V4.1-Flash-HS'], renewsAt: 1 }} usage={{ ok: true, value: { usedCredit: 500_000, dailyCredit: 14_000_000, paused: false } }} busy={null} problem={null} onEnable={noop} onDisable={noop} />)
    expect(html).toContain('Models: DeepSeek-V4.1-Flash-HS')
    expect(html).toContain('Today: ¥0.50 of ¥14.00')
    expect(html).toContain(MODELS_WORDS.turnOff)
  })

  it('a problem from another party is text', () => {
    const html = renderToStaticMarkup(<CloudModelsRowView status={{ on: false, models: [], renewsAt: null }} usage={null} busy={null} problem={'<img src=x onerror=alert(1)>'} onEnable={noop} onDisable={noop} />)
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).not.toContain('<img')
  })

  it('compact: the same, in one line', () => {
    const html = renderToStaticMarkup(<CloudModelsRowView compact status={{ on: false, models: [], renewsAt: null }} usage={null} busy={null} problem={null} onEnable={noop} onDisable={noop} />)
    expect(html).toContain(MODELS_WORDS.offer)
    expect(html).not.toContain('<section')
    expect(html).not.toContain('cr-routing-seg')
  })
})

const OFFER: ProviderOffer = { account: 'cookrew-cloud', deviceId: 'prov-1', name: 'Solis <b>Core</b>', official: true, online: true, sandboxes: { capacity: 4, free: 3, lifetimeMs: 1 }, models: null }
const order = (over: Partial<SandboxOrder>): SandboxOrder => ({ id: 'ord-1', user: 'ann', provider: { account: 'cookrew-cloud', deviceId: 'prov-1' }, name: 'Box', firstTask: null, state: 'queued', deviceId: null, error: null, createdAt: 1, endsAt: 2, ...over })

describe('cloud sandboxes', () => {
  it('offers official providers with sandboxes only, and shows orders that are not over', () => {
    expect(offeredProviders([OFFER, { ...OFFER, deviceId: 'x', official: false }, { ...OFFER, deviceId: 'y', sandboxes: null }]).map((p) => p.deviceId)).toEqual(['prov-1'])
    expect(liveOrders([order({ id: 'a', state: 'ended' }), order({ id: 'b', state: 'failed', error: 'x' }), order({ id: 'c', state: 'ready' })]).map((o) => o.id)).toEqual(['b', 'c'])
  })

  it('draws each order’s state in words, a failed one with its own sentence as text, and Remove on live ones', () => {
    const html = renderToStaticMarkup(
      <CloudSandboxesView
        providers={[OFFER]}
        orders={[order({ id: 'a', state: 'queued' }), order({ id: 'b', state: 'joined' }), order({ id: 'c', state: 'failed', error: '<script>x()</script>' }), order({ id: 'd', state: 'ending' })]}
        problem={null}
        busy={null}
        onOrder={noop}
        onEnd={noop}
      />
    )
    for (const state of ['queued', 'joined', 'failed', 'ending'] as const) expect(html).toContain(ORDER_STATE_WORDS[state])
    expect(html).toContain('Waiting for a slot')
    expect(html).toContain('Joining your account')
    expect(html).toContain('&lt;script&gt;x()&lt;/script&gt;')
    expect(html).not.toContain('<script>')
    expect(html).toContain('Solis &lt;b&gt;Core&lt;/b&gt;')
    expect(html).toContain(SANDBOX_ORDER_WORDS.reads('Solis <b>Core</b>').replace('<b>', '&lt;b&gt;').replace('</b>', '&lt;/b&gt;'))
    expect(html).toContain(SANDBOX_ORDER_WORDS.free(3, 4))
    expect(html.match(new RegExp(SANDBOX_ORDER_WORDS.remove, 'g'))?.length).toBe(3)
  })

  it('no provider: says so, and offers no New sandbox', () => {
    const html = renderToStaticMarkup(<CloudSandboxesView providers={[]} orders={[]} problem={null} busy={null} onOrder={noop} onEnd={noop} />)
    expect(html).toContain(SANDBOX_ORDER_WORDS.noProviders)
    expect(html).not.toContain(SANDBOX_ORDER_WORDS.create)
  })
})
