// A browser's or a note's full view as the agent's (owner 2026-11-29): the head on the card,
// who uses it as faces, the round x that removes it, the minimize that only folds it away.
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ItemHead, ItemPager, itemLine } from '../src/renderer/src/stage/ItemDeck'
import { WorkspaceRoute } from '../src/renderer/src/stage/DeckParts'
import { repointTrail, type ZoomReturn, type ZoomSpot } from '../src/renderer/src/zoom/full-return'
import type { StageItemCard } from '../src/renderer/src/stage/stage-select'
import type { AgentRow } from '../src/renderer/src/agent-rows'

const row = (id: string, name: string): AgentRow => ({ id, name, preset: 'claude', role: null, orch: false, active: true, workspaceId: 'w', workspaceName: 'W', cwd: '/', spawnedAt: 0, phase: 'quiet', turn: null, turnCount: 0, lastActivityAt: 0 })
const faces = new Map([['a1', row('a1', 'Forge')], ['a2', row('a2', 'Sol')]])
const note = (over: Partial<StageItemCard> = {}): StageItemCard =>
  ({ id: 'n1', kind: 'note', title: 'latency spec', sub: 'P95 first line', owners: ['a1', 'a2', 'gone'], attachment: { kind: 'note', node: { id: 'n1', content: 'x' } }, ...over }) as StageItemCard

describe('the item head', () => {
  it('says what it is in one line: a browser its address, a note only that it is one', () => {
    expect(itemLine({ kind: 'browser', sub: 'check.soloxky.com/login' })).toBe('check.soloxky.com/login')
    expect(itemLine({ kind: 'note', sub: 'the first line of its words' })).toBe('note')
  })
  it('draws who uses it as faces, and the round x only on the card in front', () => {
    const live = renderToStaticMarkup(<ItemHead item={note()} faces={faces} onAgent={() => undefined} onDelete={() => undefined} />)
    expect(live).toContain('aria-label="Used by Forge, Sol"')
    expect(live.split('class="cr-item-user"').length - 1).toBe(2)
    expect(live).toContain('aria-label="Remove latency spec"')
    const preview = renderToStaticMarkup(<ItemHead item={note()} faces={faces} live={false} onDelete={() => undefined} />)
    expect(preview).not.toContain('cr-deck-del')
  })
})

describe('the artifacts pager', () => {
  it('a browser is a filled dot, a note a ring, the one in front a pill, a long shelf counted', () => {
    const items = Array.from({ length: 20 }, (_, i) => note({ id: `i${i}`, title: `t${i}`, kind: i % 2 ? 'browser' : 'note' }))
    const html = renderToStaticMarkup(<ItemPager items={items} at={10} onGo={() => undefined} onStep={() => undefined} phone={false} />)
    expect(html).toContain('class="cr-deck-pip item note on"')
    expect(html.split('cr-deck-pip item').length - 1).toBe(11)
    expect(html).toContain('11/20')
  })
})

describe('the bar and the way back', () => {
  it('names the workspace and what the full view pages through', () => {
    expect(renderToStaticMarkup(<WorkspaceRoute name="Cookrew Dev" count={59} what="artifact" />)).toContain('59 artifacts')
    expect(renderToStaticMarkup(<WorkspaceRoute name="Cookrew Dev" count={1} what="agent" />)).toContain('1 agent<')
  })
  it('paging artifacts re-points the step that opened the full view, as paging agents does', () => {
    const here: ZoomSpot = { dir: 'items', v: 1, agent: null, item: 'n1' }
    const trail: ZoomReturn[] = [{ from: { dir: 'items', v: 0, agent: null, item: null }, to: { kind: 'item', id: 'n1' } }]
    expect(repointTrail(trail, here, 'n2', 'item')).toEqual([{ ...trail[0], to: { kind: 'item', id: 'n2' } }])
    expect(repointTrail(trail, here, 'n2')).toBe(trail)
  })
})

describe('minimize, not delete', () => {
  it('the browser chrome and the note head fold the item away; the card corner removes it', () => {
    expect(readFileSync('src/renderer/src/BrowserLayer.tsx', 'utf8')).toMatch(/title="Minimize"[\s\S]{0,120}onClick=\{\(\) => attachView\.close\(\)\}/)
    expect(readFileSync('src/renderer/src/AttachPanel.tsx', 'utf8')).toMatch(/attach-note-min" title="Minimize"[^>]*onClick=\{\(\) => attachView\.close\(\)\}/)
  })
})
