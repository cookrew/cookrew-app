// MARK READ AND LATER, BESIDE THE CARD'S × (owner, 2026-12-05: a minimize button
// to deal with it later, a read button to clear its HITL state, next to the agent
// card's small round close button). Two round
// buttons the size of the × it stands beside, ✓ then – then ×: ✓ clears why the
// agent is here (its reply read, its wait dismissed), – puts its face off for a
// while (shared/hitl-book.ts · SNOOZE_MS). Each closes the card. A face is held
// back by the machine's book (agentHeld, itemSnoozed): the bar's own and every
// other machine's.
//
// Static markup and element trees, the house way (no DOM env).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { FleetAgent, FleetSnapshot, FleetWorkspace } from '../src/shared/fleet'
import { EMPTY_HITL_BOOK, foldHitlBook, rowOfMark, SNOOZE_MS, type HitlMark } from '../src/shared/hitl-book'
import { agentMarks, HitlMarkButtons } from '../src/renderer/src/zoom/BarMarks'
import { createPhaseReader, sinceFor } from '../src/renderer/src/zoom/bar-phases'
import { remoteAgentsOf, remoteAgentsShown, type RemoteMachineRead } from '../src/renderer/src/zoom/remote-hitl'
import { BarWaitCard } from '../src/renderer/src/zoom/BarWaitCard'
import { AwayCardBody } from '../src/renderer/src/zoom/BarCards'
import { AgentCardPlate } from '../src/renderer/src/zoom/AgentCard'
import type { ZoomFleet } from '../src/renderer/src/zoom/use-zoom-fleet'
import type { AgentView } from '../src/renderer/src/zoom/zoom-model'
import type { WaitAnswering, WaitView } from '../src/renderer/src/prompt/wait-answer'
import { parseWaitChoice } from '../src/shared/wait-choice'
import { cleanTurnLines, tailLines } from '../src/shared/turn'

const MINI = '0f8c7b1e-1234-4abc-9def-0123456789ab'

const elements = (node: ReactNode): ReactElement<Record<string, unknown>>[] => {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement(node)) return []
  const el = node as ReactElement<Record<string, unknown>>
  return [el, ...elements(el.props.children as ReactNode)]
}
const buttons = (node: ReactNode) => elements(node).filter((el) => el.type === 'button')

const fleetAgent = (id: string, phase: FleetAgent['phase'], since: number | null): FleetAgent => ({
  id, name: `agent ${id}`, harness: 'claude', model: null, orch: false, phase, phaseSource: 'live', phaseSince: since,
  task: 'a task', reply: 'a reply', turns: 1, attachments: []
})
const ws = (id: string, agents: FleetAgent[]): FleetWorkspace => ({
  id, name: `GOAT ${id}`, icon: null, state: 'background', agents, loose: [], counts: { agents: agents.length, notes: 0, browsers: 0 }
})
const snap = (workspaces: FleetWorkspace[]): FleetSnapshot => ({
  v: 1, rev: 1, at: 1000, machine: { name: 'Mac mini', appVersion: '0.7.8', profile: { kind: 'desktop', model: null, label: null, vendor: null, os: 'darwin', osVersion: null, arch: 'arm64', cpus: null, memoryGb: null, evidence: [] } },
  focusedWorkspaceId: null, workspaces
})
const bookOf = (...marks: HitlMark[]) => foldHitlBook(EMPTY_HITL_BOOK, marks.map((m) => ({ ...rowOfMark(m), entityId: m.id, actor: 'user', timestamp: 1 })))

describe('what ✓ and – do', () => {
  const deps = () => ({ readReply: vi.fn(), write: vi.fn(), close: vi.fn(), now: () => 5_000 })

  it('a waiting agent: ✓ dismisses that wait (its phaseSince), – puts its face off; each closes the card', () => {
    const d = deps()
    const acts = agentMarks('t1', { why: 'waiting', since: 40 }, d)!
    acts.onRead()
    expect(d.write).toHaveBeenLastCalledWith([{ kind: 'read', what: 'wait', id: 't1', at: 40 }])
    expect(d.readReply).not.toHaveBeenCalled()
    expect(d.close).toHaveBeenCalledTimes(1)
    acts.onLater()
    expect(d.write).toHaveBeenLastCalledWith([{ kind: 'snooze', what: 'agent', id: 't1', at: 40, until: 5_000 + SNOOZE_MS }])
    expect(d.close).toHaveBeenCalledTimes(2)
  })

  it('a reply: ✓ is the tracker’s read, never a row; – the same snooze', () => {
    const d = deps()
    const acts = agentMarks('t1', { why: 'reply', since: 70 }, d)!
    acts.onRead()
    expect(d.readReply).toHaveBeenCalledTimes(1)
    expect(d.write).not.toHaveBeenCalled()
    acts.onLater()
    expect(d.write).toHaveBeenCalledWith([{ kind: 'snooze', what: 'agent', id: 't1', at: 70, until: 5_000 + SNOOZE_MS }])
  })

  it('no buttons when its phase has no known start, or it is not here for a reason', () => {
    expect(agentMarks('t1', { why: 'waiting', since: null }, deps())).toBeNull()
    expect(agentMarks('t1', undefined, deps())).toBeNull()
  })
})

describe('the two buttons', () => {
  it('✓ then –, labelled, round as the × beside them; none without actions', () => {
    const onRead = vi.fn()
    const onLater = vi.fn()
    const tree = HitlMarkButtons({ name: 'Forge', actions: { onRead, onLater }, look: 'plate' })
    const [read, later] = buttons(tree)
    expect(read.props['aria-label']).toBe('Mark read')
    expect(later.props['aria-label']).toBe('Later')
    expect(read.props.children).toBe('✓')
    expect(later.props.children).toBe('–')
    ;(read.props.onClick as () => void)()
    ;(later.props.onClick as () => void)()
    expect(onRead).toHaveBeenCalledTimes(1)
    expect(onLater).toHaveBeenCalledTimes(1)
    expect(HitlMarkButtons({ name: 'Forge', actions: null, look: 'plate' })).toBeNull()
  })

  it('on the card plate, left of the remove ×', () => {
    const agent: AgentView = { id: 'a1', name: 'Gauge', preset: 'claude', orch: false, phase: 'waiting', status: 'waiting', word: 'needs you', line: '', browsers: 0, notes: 0, turn: null }
    const reply = { draft: '', setDraft: () => undefined, sent: null, send: async () => null }
    const html = renderToStaticMarkup(
      <AgentCardPlate agent={agent} items={[]} title={{ view: <span>Gauge</span>, hostProps: {} }} reply={reply} attach={false}
        onOpen={() => undefined} onItem={() => undefined} onDelete={() => undefined} marks={{ onRead: () => undefined, onLater: () => undefined }} />
    )
    const read = html.indexOf('aria-label="Mark read"')
    const later = html.indexOf('aria-label="Later"')
    const del = html.indexOf('class="zv-del"')
    expect(read).toBeGreaterThan(-1)
    expect(read).toBeLessThan(later)
    expect(later).toBeLessThan(del)
    // The crew card and another machine's pick card pass none: no buttons.
    const plain = renderToStaticMarkup(<AgentCardPlate agent={agent} items={[]} title={{ view: <span>Gauge</span>, hostProps: {} }} reply={reply} onOpen={() => undefined} onItem={() => undefined} />)
    expect(plain).not.toContain('Mark read')
  })

  it('on a waiting card with its menu, left of its ×', () => {
    const lines = tailLines(cleanTurnLines(readFileSync(join(__dirname, 'fixtures', 'wait-choice', 'claude-bash.txt'), 'utf8')), 14)
    const choice = parseWaitChoice(lines)!
    const view: WaitView = { choice, sent: null }
    const wait: WaitAnswering = { view, menu: true, answer: () => undefined, key: () => false, step: () => undefined, wordsRow: false, sendWords: () => undefined, trayKey: null, failed: null }
    const agent = { id: 't1', name: 'Site Legal', preset: 'claude', orch: false } as AgentView
    const html = renderToStaticMarkup(<BarWaitCard agent={agent} view={view} wait={wait} onOpen={() => undefined} onReply={() => undefined} onClose={() => undefined} marks={{ onRead: () => undefined, onLater: () => undefined }} />)
    const read = html.indexOf('aria-label="Mark read"')
    expect(read).toBeGreaterThan(-1)
    expect(read).toBeLessThan(html.indexOf('aria-label="Later"'))
    expect(html.indexOf('aria-label="Later"')).toBeLessThan(html.indexOf('wc-card-x'))
  })

  it('on another workspace’s or another machine’s agent card; never on an artifact’s', () => {
    const html = renderToStaticMarkup(<AwayCardBody face={null} title="Forge" where="GOAT" machine="Mac mini" line="needs you" onOpen={() => undefined} marks={{ onRead: () => undefined, onLater: () => undefined }} />)
    expect(html.indexOf('aria-label="Mark read"')).toBeGreaterThan(-1)
    expect(html.indexOf('aria-label="Mark read"')).toBeLessThan(html.indexOf('aria-label="Later"'))
    const item = renderToStaticMarkup(<AwayCardBody face={null} title="Plan" where="GOAT" line="Note an agent changed" onOpen={() => undefined} />)
    expect(item).not.toContain('Mark read')
  })
})

describe("this machine's agents' phaseSince, from its own fleet", () => {
  const fleet = (agents: FleetAgent[], local = true): ZoomFleet => ({
    machines: [{ id: 'this-desktop', name: 'Mac', local, online: true, lastSeenAt: 1, appVersion: null, profile: null, detail: 'live', focusedWorkspaceId: null, workspaces: [{ id: 'w1', name: 'w1', icon: null, traits: [], focused: true, live: true, agents, loose: [], counts: null, newest: null }], counts: null }],
    error: null,
    loading: false
  })

  it('the same map while no waiting or replied agent’s start moved: the bar does not redraw on every fleet delta', () => {
    let now = fleet([fleetAgent('a', 'waiting', 40), fleetAgent('b', 'thinking', 50)])
    const read = createPhaseReader(() => now)
    const first = read()
    expect(sinceFor(first, 'a', 'waiting')).toBe(40)
    // Another agent working on: the same map.
    now = fleet([fleetAgent('a', 'waiting', 40), fleetAgent('b', 'thinking', 50), fleetAgent('c', 'idle', 1)])
    expect(read()).toBe(first)
    now = fleet([fleetAgent('a', 'waiting', 90)])
    expect(sinceFor(read(), 'a', 'waiting')).toBe(90)
  })

  it('a phase that is not the face’s reason, an unknown agent or another machine’s fleet says nothing', () => {
    const read = createPhaseReader(() => fleet([fleetAgent('a', 'replied', 40), fleetAgent('n', 'waiting', null)]))
    expect(sinceFor(read(), 'a', 'waiting')).toBeNull()
    expect(sinceFor(read(), 'a', 'reply')).toBe(40)
    expect(sinceFor(read(), 'n', 'waiting')).toBeNull()
    expect(sinceFor(read(), 'x', 'waiting')).toBeNull()
    expect(sinceFor(createPhaseReader(() => fleet([fleetAgent('a', 'waiting', 40)], false))(), 'a', 'waiting')).toBeNull()
  })
})

describe('faces held back by the book', () => {
  const read: RemoteMachineRead = { id: MINI, name: 'Mac mini', snapshot: snap([ws('w1', [fleetAgent('a', 'waiting', 50), fleetAgent('b', 'replied', 70), fleetAgent('n', 'waiting', null)])]) }

  it("another machine's agents carry their own phaseSince, null when that machine does not know it", () => {
    expect(remoteAgentsOf([read]).map((e) => [e.agentId, e.since])).toEqual([['a', 50], ['b', 70], ['n', null]])
  })

  it('a dismissed wait or a snooze hides the face until it changes or runs out; an unknown start is never held', () => {
    const entries = remoteAgentsOf([read])
    const book = bookOf(
      { kind: 'read', what: 'wait', id: 'a', at: 50 },
      { kind: 'snooze', what: 'agent', id: 'b', at: 70, until: 1_000 },
      { kind: 'read', what: 'wait', id: 'n', at: 0 }
    )
    expect(remoteAgentsShown(entries, () => book, 500).map((e) => e.agentId)).toEqual(['n'])
    expect(remoteAgentsShown(entries, () => book, 1_000).map((e) => e.agentId)).toEqual(['b', 'n'])
    // A new wait: back.
    const again = remoteAgentsOf([{ ...read, snapshot: snap([ws('w1', [fleetAgent('a', 'waiting', 99)])]) }])
    expect(remoteAgentsShown(again, () => book, 500).map((e) => e.agentId)).toEqual(['a'])
  })

  it('the bar folds both: this machine’s agents by agentHeld, its artifacts by the snooze', () => {
    const groups = readFileSync(join(__dirname, '../src/renderer/src/zoom/BarGroups.tsx'), 'utf8')
    expect(groups).toMatch(/agentHeld\(/)
    expect(groups).toMatch(/artifactInbox\([\s\S]{0,200}?, clock\)/)
    expect(groups).not.toMatch(/barSeen\.prune|machineSeen\.prune/)
  })
})
