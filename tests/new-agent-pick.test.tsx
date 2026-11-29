// THE NEW AGENT'S ONE MODEL LIST FOR EVERY ROUTABLE HARNESS (owner 2026-11-29:
// "Magpie is on, why can't I pick its routes here?"). The menu lists the
// gateway's routes and the harness's own models as direct rows; main starts
// the card on the route, or direct with the flag; Alma's cache keeps the ids
// of its own Magpie provider.

import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { almaLaunchOffer } from '../src/main/alma-models'
import { newAgentPlan } from '../src/main/claude-model-route'
import { NewAgentTune } from '../src/renderer/src/prompt/NewAgentTune'
import { offeredPick } from '../src/renderer/src/prompt/launch-pref'
import { launchOffer, type LaunchOffer } from '../src/shared/launch-tune'
import { modelChipText, visibleModelRows } from '../src/shared/model-pick'
import {
  mergesGateway,
  nativeModels,
  newAgentEffortLevels,
  newAgentPick,
  newAgentRows,
  routeEffortLevels,
  type GatewayCatalog
} from '../src/shared/new-agent-pick'

const MAGPIE = 'mwr5nmdivme6wq301vj'
const IFUNK = 'mw0yja5kgf6p5ux1yhw'
const gateway: GatewayCatalog = {
  ids: ['direct', 'group/smart', 'claude/claude-opus-5-5', 'auto/gpt-6.1-sol'],
  models: [
    { id: 'group/smart', levels: ['low', 'medium', 'high'] },
    { id: 'auto/gpt-6.1-sol', levels: ['low', 'medium', 'high', 'xhigh'] }
  ],
  defaultModel: 'group/smart'
}
const agy: LaunchOffer = { harness: 'agy', model: ['gemini-4-hydrogen', 'gemini-3.8-flash'], effort: ['low', 'medium', 'high', 'xhigh'] }
const dsh: LaunchOffer = { harness: 'dsh', model: ['deepseek-v4-flash', 'deepseek-v4-pro'], effort: ['off', 'low', 'high', 'max'] }
const alma: LaunchOffer = {
  harness: 'alma',
  model: [`${IFUNK}:gpt-5.5`, `${MAGPIE}:group/smart`, `${MAGPIE}:claude/claude-opus-5-5`, `${MAGPIE}:openai/gpt-x`],
  effort: []
}
const pi: LaunchOffer = { harness: 'pi', model: ['ifunk/k3', 'local/qwen'], effort: ['off', 'low', 'high'] }
const devin: LaunchOffer = { harness: 'devin', model: ['swe-1'], effort: [] }
const codex: LaunchOffer = { harness: 'codex', model: ['gpt-6.1-sol'], effort: ['low', 'medium', 'high'] }
const claude = launchOffer('claude')!

describe('which harnesses merge the gateway', () => {
  it('every routable harness, while the gateway lists something', () => {
    for (const offer of [claude, agy, dsh, alma, pi, codex]) expect(mergesGateway(offer, gateway)).toBe(true)
    expect(mergesGateway(devin, gateway)).toBe(false)
    expect(mergesGateway(agy, null)).toBe(false)
    expect(mergesGateway(agy, { ...gateway, ids: [] })).toBe(false)
    expect(mergesGateway(null, gateway)).toBe(false)
  })
})

describe('the rows', () => {
  it('lists the routes, then the harness models as direct rows', () => {
    const rows = newAgentRows(agy, gateway)
    expect(rows.map((r) => r.section)).toEqual(['claude', 'group', 'other', 'direct', 'direct'])
    expect(rows.filter((r) => r.section === 'direct').map((r) => [r.value, r.label])).toEqual([
      ['direct:gemini-4-hydrogen', 'direct · gemini-4-hydrogen'],
      ['direct:gemini-3.8-flash', 'direct · gemini-3.8-flash']
    ])
  })

  it("leaves out Alma's own provider rows for a route the gateway lists", () => {
    expect(nativeModels(alma, gateway.ids)).toEqual([`${IFUNK}:gpt-5.5`, `${MAGPIE}:openai/gpt-x`])
  })

  it('folds a long direct section, keeping the row in use', () => {
    const many: LaunchOffer = { ...agy, model: Array.from({ length: 20 }, (_, i) => `m-${i}`) }
    const rows = newAgentRows(many, gateway)
    const folded = visibleModelRows(rows, { keep: ['direct:m-15'] })
    const direct = folded.rows.filter((r) => r.section === 'direct').map((r) => r.value)
    expect(direct).toEqual([...Array.from({ length: 8 }, (_, i) => `direct:m-${i}`), 'direct:m-15'])
    expect(visibleModelRows(rows, { query: 'm-19' }).rows.map((r) => r.value)).toEqual(['direct:m-19'])
  })

  it('names a direct model on the chip without its provider', () => {
    expect(modelChipText(`direct:${IFUNK}:gpt-5.5`)).toBe('direct · gpt-5.5')
    expect(modelChipText('direct:sonnet')).toBe('direct · sonnet')
    expect(modelChipText('group/smart')).toBe('smart')
  })
})

describe('effort', () => {
  it('a route that sets the level itself offers none', () => {
    expect(routeEffortLevels(agy, ['low', 'high'])).toEqual([])
    expect(routeEffortLevels(pi, ['low', 'high'])).toEqual([])
    expect(routeEffortLevels(alma, ['low'])).toEqual([])
  })

  it("a route the harness spells the level for: its row's levels the harness takes, else its own", () => {
    expect(routeEffortLevels(dsh, ['low', 'medium', 'high'])).toEqual(['low', 'high'])
    expect(routeEffortLevels(dsh, ['medium'])).toEqual(dsh.effort)
    expect(routeEffortLevels(codex, [])).toEqual(codex.effort)
  })

  it('the default is the default route; a direct model takes the harness levels', () => {
    expect(newAgentEffortLevels(dsh, null, gateway)).toEqual(['low', 'high'])
    expect(newAgentEffortLevels(agy, null, gateway)).toEqual([])
    expect(newAgentEffortLevels(agy, 'direct:gemini-3.8-flash', gateway)).toEqual(agy.effort)
    expect(newAgentEffortLevels(agy, null, { ...gateway, defaultModel: null })).toEqual(agy.effort)
  })
})

describe('the remembered pick', () => {
  it('keeps a route the gateway lists, and a direct model the harness offers', () => {
    expect(newAgentPick({ model: 'group/smart', effort: 'high' }, dsh, gateway)).toEqual({ model: 'group/smart', effort: 'high' })
    expect(newAgentPick({ model: 'group/smart', effort: 'high' }, agy, gateway)).toEqual({ model: 'group/smart' })
    expect(newAgentPick({ model: 'direct:gemini-3.8-flash', effort: 'xhigh' }, agy, gateway)).toEqual({ model: 'direct:gemini-3.8-flash', effort: 'xhigh' })
    expect(newAgentPick({ model: 'gone/model', effort: 'low' }, dsh, gateway)).toEqual({ effort: 'low' })
    expect(newAgentPick({ model: 'direct:gone' }, dsh, gateway)).toEqual({})
  })

  it("reads another harness's bare model from before the one list as direct", () => {
    expect(newAgentPick({ model: `${IFUNK}:gpt-5.5` }, alma, gateway)).toEqual({ model: `direct:${IFUNK}:gpt-5.5` })
    expect(newAgentPick({ model: 'ifunk/k3', effort: 'high' }, pi, gateway)).toEqual({ model: 'direct:ifunk/k3', effort: 'high' })
  })

  it("drops an effort the default route decides", () => {
    expect(newAgentPick({ effort: 'high' }, agy, gateway)).toEqual({})
    expect(newAgentPick({ effort: 'high' }, dsh, gateway)).toEqual({ effort: 'high' })
  })

  it('without the gateway, or for devin, narrows as before', () => {
    expect(newAgentPick({ model: 'gemini-3.8-flash', effort: 'low' }, agy, null)).toEqual({ model: 'gemini-3.8-flash', effort: 'low' })
    expect(newAgentPick({ model: 'swe-1' }, devin, gateway)).toEqual({ model: 'swe-1' })
    expect(offeredPick({ model: 'group/smart' }, agy, gateway)).toEqual({ model: 'group/smart' })
  })
})

describe('main starts the new agent where the pick says', () => {
  const catalog = gateway.models.map((m) => m.id)
  const levelsOf = (id: string): readonly string[] => gateway.models.find((m) => m.id === id)?.levels ?? []

  it('a route: the card is routed there, with no model flag', () => {
    expect(newAgentPlan({ command: 'agy', tune: { model: 'group/smart', effort: 'high' }, offer: agy, catalog, levelsOf })).toEqual({ command: 'agy', route: 'group/smart' })
    expect(newAgentPlan({ command: 'dsh', tune: { model: 'group/smart', effort: 'high' }, offer: dsh, catalog, levelsOf })).toEqual({ command: 'dsh --effort high', route: 'group/smart' })
  })

  it('a direct model: the card goes direct with the flag', () => {
    expect(newAgentPlan({ command: 'dsh', tune: { model: 'direct:deepseek-v4-pro', effort: 'max' }, offer: dsh, catalog, levelsOf })).toEqual({
      command: 'dsh --model deepseek-v4-pro --effort max',
      route: 'direct'
    })
    expect(newAgentPlan({ command: 'cookrew-acp alma', tune: { model: `direct:${IFUNK}:gpt-5.5` }, offer: alma, catalog, levelsOf })).toEqual({
      command: `cookrew-acp alma --model ${IFUNK}:gpt-5.5`,
      route: 'direct'
    })
  })

  it('a value no list offers launches as before', () => {
    expect(newAgentPlan({ command: 'dsh', tune: { model: 'direct:; rm -rf /' }, offer: dsh, catalog, levelsOf })).toEqual({ command: 'dsh' })
    expect(newAgentPlan({ command: 'dsh', tune: { model: 'nope/x', effort: 'low' }, offer: dsh, catalog, levelsOf })).toEqual({ command: 'dsh --effort low' })
  })
})

describe("the chip, drawn for a harness the gateway carries", () => {
  it('names what the default route runs; devin, never routed, keeps default', () => {
    const html = renderToStaticMarkup(<NewAgentTune offer={agy} tune={{}} onPick={() => {}} gateway={gateway} />)
    expect(html).toContain('smart ▾')
    expect(renderToStaticMarkup(<NewAgentTune offer={devin} tune={{}} onPick={() => {}} gateway={gateway} />)).toContain('default ▾')
  })
})

describe("Alma's model cache", () => {
  it("keeps the ids of Alma's gateway provider, and still refuses what is not one word", () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'alma-models-'))
    const cacheFile = path.join(dir, 'alma-models.json')
    writeFileSync(cacheFile, JSON.stringify({ at: 1000, slugs: [`${IFUNK}:gpt-5.5`, `${MAGPIE}:group/smart`, `${MAGPIE}:claude/Claude-Opus`, '; rm -rf /', 'a b'] }))
    const offer = almaLaunchOffer({ cacheFile, refresh: vi.fn(), now: () => 2000 })
    expect(offer?.model).toEqual([`${IFUNK}:gpt-5.5`, `${MAGPIE}:group/smart`, `${MAGPIE}:claude/Claude-Opus`])
  })
})
