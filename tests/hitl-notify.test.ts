// DESKTOP NOTIFICATIONS FOR WHAT NEEDS YOU (owner, 2026-11-16; plan
// docs/hitl-cross-workspace-2026-11-15 · v6.2 phase 3). Two moments only, the
// two the chime rings for: an agent waits on you, an agent replied and you have
// not read it, read off the tracker's phases so a mirrorless agent counts too.
// Never while the window has focus, never for a served workspace, never for a
// reply one agent got from another (a dispatch), never the reply's words. One
// notification per agent, the newest, down once answered or read anywhere; a
// burst folds into one that counts until the window takes focus.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { artifactEndOf, artifactMomentOf, createMomentTracker, remoteMomentOf } from '../src/main/hitl-moments'
import { BURST_SIZE, BURST_WINDOW_MS, createNotifier, farId, type AgentMoment, type ArtifactMoment, type MomentNote, type NotifierDeps, type ShownNote } from '../src/main/notifier'
import { openNoted } from '../src/renderer/src/zoom/note-open'
import { remoteKey } from '../src/renderer/src/zoom/remote-hitl'
import { createRemoteNotices, MACHINE_GONE_MS, type RemoteInbox, type RemoteNotice } from '../src/renderer/src/zoom/remote-notes'
import { readNotifyPref, writeNotifyPref } from '../src/main/notify-pref'

const moment = (kind: AgentMoment['kind'], id: string, over: Partial<AgentMoment> = {}): MomentNote => ({
  kind, agentId: id, name: `Agent ${id}`, workspaceId: 'w1', workspaceName: 'GOAT Team', ...over
})
const artifact = (id: string, over: Partial<ArtifactMoment> = {}): MomentNote => ({
  kind: 'artifact', itemId: id, itemKind: 'note', made: true, title: `Plan ${id}`, workspaceId: 'w1', workspaceName: 'GOAT Team', ...over
})

function harness(over: Partial<NotifierDeps> = {}) {
  const shown: ShownNote[] = []
  /** What stands in the notification centre now, by key. */
  const open = new Set<string>()
  let clock = 0
  const deps: NotifierDeps = {
    show: (note) => {
      shown.push(note)
      open.add(note.key)
      return { close: () => void open.delete(note.key) }
    },
    focused: () => false,
    enabled: () => true,
    served: () => false,
    now: () => clock,
    ...over
  }
  const notifier = createNotifier(deps)
  return { notifier, shown, open, tick: (ms: number) => void (clock += ms) }
}

describe('what a moment shows', () => {
  it('a wait and an unread reply, by name and workspace', () => {
    const h = harness()
    h.notifier.notify(moment('waiting', 'a'))
    h.notifier.notify(moment('reply', 'b'))
    expect(h.shown.map((n) => [n.title, n.body])).toEqual([
      ['Agent a needs you', 'in GOAT Team'],
      ['Agent b replied', 'in GOAT Team']
    ])
  })
  it('a wait and a burst are urgent (a phone push goes high), a reply is not', () => {
    const h = harness()
    h.notifier.notify(moment('waiting', 'a'))
    h.notifier.notify(moment('reply', 'b'))
    for (const id of ['c', 'd']) h.notifier.notify(moment('reply', id))
    expect(h.shown.map((n) => [n.key, n.urgent])).toEqual([['agent:a', true], ['agent:b', false], ['agent:c', false], ['burst', true]])
  })
  it('where a click goes: the agent and its workspace', () => {
    const h = harness()
    h.notifier.notify(moment('waiting', 'a'))
    expect(h.shown[0]).toMatchObject({ agentId: 'a', workspaceId: 'w1' })
  })
})

describe('a browser handed to the person (cookrew browser handoff)', () => {
  it('says who asks and what, urgent as a wait, opens the card, and is not swallowed by a standing change', () => {
    const h = harness()
    h.notifier.notify(artifact('card1', { itemKind: 'browser', made: false, title: 'GitHub' }))
    h.notifier.notify(artifact('card1', { itemKind: 'browser', made: false, title: 'GitHub', asks: { agent: 'Atlas', reason: 'Sign in to GitHub' } }))
    const asked = h.shown.at(-1)!
    expect(asked).toMatchObject({ title: 'Atlas needs you: Sign in to GitHub', body: 'Open GitHub in GOAT Team, and close it when done', itemId: 'card1', urgent: true })
    h.notifier.settleItem('card1')
    expect(h.open.size).toBe(0)
  })
})

describe('when it stays quiet', () => {
  it('while the window has focus: the bar and the chime are there', () => {
    const h = harness({ focused: () => true })
    h.notifier.notify(moment('waiting', 'a'))
    expect(h.shown).toEqual([])
  })
  it('when the owner turned notifications off', () => {
    const h = harness({ enabled: () => false })
    h.notifier.notify(moment('waiting', 'a'))
    expect(h.shown).toEqual([])
  })
  it("for a served (customer's) workspace", () => {
    const h = harness({ served: (ws) => ws === 'door' })
    h.notifier.notify(moment('waiting', 'a', { workspaceId: 'door' }))
    expect(h.shown).toEqual([])
  })
})

describe('one per agent, settled when answered, a burst folds into one', () => {
  it("an agent's newer moment replaces its older notification", () => {
    const h = harness()
    h.notifier.notify(moment('reply', 'a'))
    h.notifier.notify(moment('waiting', 'a'))
    expect([...h.open]).toEqual(['agent:a'])
    expect(h.shown.at(-1)?.title).toBe('Agent a needs you')
  })

  it('answered or read anywhere (the phone too), its notification comes down', () => {
    const h = harness()
    h.notifier.notify(moment('waiting', 'a'))
    h.notifier.settle('a')
    expect([...h.open]).toEqual([])
  })

  it(`past ${BURST_SIZE} agents in a minute, one notification counts them, and only it stands`, () => {
    const h = harness()
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      h.notifier.notify(moment('waiting', id))
      h.tick(1000)
    }
    expect(h.shown.at(-1)?.title).toBe('5 agents need you')
    expect(h.shown.at(-1)?.agentId).toBeNull()
    expect([...h.open]).toEqual(['burst'])
  })

  it('the burst keeps counting until the window takes focus; it never shrinks or splits back into singles', () => {
    const h = harness()
    for (const id of ['a', 'b', 'c', 'd']) h.notifier.notify(moment('waiting', id))
    h.tick(BURST_WINDOW_MS + 1)
    h.notifier.notify(moment('waiting', 'z'))
    expect(h.shown.at(-1)?.title).toBe('5 agents need you')
    expect([...h.open]).toEqual(['burst'])
  })

  it('the same agent again in a burst does not raise the banner again', () => {
    const h = harness()
    for (const id of ['a', 'b', 'c', 'd']) h.notifier.notify(moment('waiting', id))
    const count = h.shown.length
    h.notifier.notify(moment('reply', 'a'))
    expect(h.shown).toHaveLength(count)
  })

  it('focus takes everything down, and the next moments are single again', () => {
    const h = harness()
    for (const id of ['a', 'b', 'c', 'd']) h.notifier.notify(moment('waiting', id))
    h.notifier.clear()
    expect([...h.open]).toEqual([])
    h.notifier.notify(moment('waiting', 'z'))
    expect(h.shown.at(-1)?.title).toBe('Agent z needs you')
  })

  it('a notification that cannot be shown does not stop the next', () => {
    let fail = true
    const show = vi.fn((note: ShownNote) => {
      if (fail) {
        fail = false
        throw new Error('no notification centre')
      }
      return { close: () => undefined, note }
    })
    const h = harness({ show })
    h.notifier.notify(moment('waiting', 'a'))
    h.notifier.notify(moment('waiting', 'b'))
    expect(show).toHaveBeenCalledTimes(2)
  })
})

// THE NOTIFICATIONS ARE THE BAR'S INBOX, SAID OUT LOUD (owner, 2026-11-28): what
// an agent made or changed is told as the ARTIFACTS group holds it, and a click
// on any notification opens what a tap on its face in the bar would.
describe("an artifact an agent made or changed, as the bar's ARTIFACTS group holds it", () => {
  it('a new one and a changed one, by kind, name and workspace', () => {
    const h = harness()
    h.notifier.notify(artifact('n1'))
    h.notifier.notify(artifact('b1', { itemKind: 'browser', made: false, title: 'Docs' }))
    expect(h.shown.map((n) => [n.key, n.title, n.body, n.urgent])).toEqual([
      ['item:n1', 'New note: Plan n1', 'in GOAT Team', false],
      ['item:b1', 'Browser changed: Docs', 'in GOAT Team', false]
    ])
  })
  it('one with no name is still said', () => {
    const h = harness()
    h.notifier.notify(artifact('n1', { title: '  ' }))
    expect(h.shown[0]?.title).toBe('New note')
  })
  it('changed again while its notification stands, the banner is not raised again', () => {
    const h = harness()
    h.notifier.notify(artifact('b1', { itemKind: 'browser' }))
    for (let i = 0; i < 20; i += 1) h.notifier.notify(artifact('b1', { itemKind: 'browser', made: false }))
    expect(h.shown).toHaveLength(1)
    // And twenty changes of one page are not a burst.
    h.notifier.notify(moment('waiting', 'a'))
    expect(h.shown.at(-1)?.title).toBe('Agent a needs you')
  })
  it('looked at (the window took focus), its next change is news again', () => {
    const h = harness()
    h.notifier.notify(artifact('n1'))
    h.notifier.clear()
    h.notifier.notify(artifact('n1', { made: false }))
    expect(h.shown.map((n) => n.title)).toEqual(['New note: Plan n1', 'Note changed: Plan n1'])
  })
  it('deleted, its notification comes down', () => {
    const h = harness()
    h.notifier.notify(artifact('n1'))
    h.notifier.settleItem('n1')
    expect([...h.open]).toEqual([])
    expect(h.notifier.target('item:n1')).toBeNull()
  })
  it('never for a served workspace, nor while the window has focus', () => {
    const served = harness({ served: () => true })
    served.notifier.notify(artifact('n1'))
    const front = harness({ focused: () => true })
    front.notifier.notify(artifact('n1'))
    expect([...served.shown, ...front.shown]).toEqual([])
  })
  it('its workspace deleted, every notification of that workspace comes down, and only those', () => {
    const h = harness()
    h.notifier.notify(artifact('n1', { workspaceId: 'gone' }))
    h.notifier.notify(moment('waiting', 'a', { workspaceId: 'gone' }))
    h.notifier.notify(moment('waiting', 'b'))
    h.notifier.settleWorkspace('gone')
    expect([...h.open]).toEqual(['agent:b'])
    expect(h.notifier.target('item:n1')).toBeNull()
  })
  it('joining a burst that stands, it is counted without another banner, and said with the next agent', () => {
    const h = harness()
    for (const id of ['a', 'b', 'c', 'd']) h.notifier.notify(moment('waiting', id))
    const raised = h.shown.length
    for (const id of ['1', '2', '3', '4', '5']) h.notifier.notify(artifact(id))
    expect(h.shown).toHaveLength(raised)
    h.notifier.notify(moment('waiting', 'e'))
    expect(h.shown.at(-1)?.title).toBe('5 agents and 5 artifacts need you')
  })
  it('a burst with no wait in it is not urgent', () => {
    const h = harness()
    for (const id of ['1', '2', '3', '4']) h.notifier.notify(artifact(id))
    expect(h.shown.at(-1)).toMatchObject({ key: 'burst', urgent: false })
  })
  it('a burst says what it counts: agents, artifacts, or both', () => {
    const items = harness()
    for (const id of ['1', '2', '3', '4', '5']) items.notifier.notify(artifact(id))
    // The banner is raised once, by the one that made it a burst; the rest are counted for the next.
    expect(items.shown.at(-1)?.title).toBe('4 artifacts are new')
    expect(items.shown).toHaveLength(4)
    const both = harness()
    for (const id of ['1', '2', '3']) both.notifier.notify(artifact(id))
    both.notifier.notify(moment('waiting', 'a'))
    expect(both.shown.at(-1)?.title).toBe('1 agent and 3 artifacts need you')
  })
})

describe("a click opens what a tap on its face in the bar would", () => {
  it("an agent's: the agent, in its workspace", () => {
    const h = harness()
    h.notifier.notify(moment('reply', 'a', { workspaceId: 'w2' }))
    expect(h.notifier.target('agent:a')).toEqual({ id: 'a', workspaceId: 'w2' })
  })
  it("an artifact's: the artifact, in its workspace", () => {
    const h = harness()
    h.notifier.notify(artifact('n1', { workspaceId: 'w3' }))
    expect(h.notifier.target('item:n1')).toEqual({ id: 'n1', workspaceId: 'w3' })
    expect(h.shown[0]).toMatchObject({ agentId: null, workspaceId: 'w3' })
  })
  it("a burst's: the first face of the bar, a waiting agent before a reply before an artifact, the newest of each", () => {
    const h = harness()
    h.notifier.notify(artifact('n1'))
    h.tick(1000)
    h.notifier.notify(moment('reply', 'r'))
    h.tick(1000)
    h.notifier.notify(moment('waiting', 'old'))
    h.tick(1000)
    h.notifier.notify(moment('waiting', 'new', { workspaceId: 'w2' }))
    expect([...h.open]).toEqual(['burst'])
    expect(h.notifier.target('burst')).toEqual({ id: 'new', workspaceId: 'w2' })
  })
  it("a burst's click skips what was answered since: the next that still needs you", () => {
    const h = harness()
    for (const id of ['a', 'b', 'c']) {
      h.notifier.notify(moment('waiting', id))
      h.tick(1000)
    }
    h.notifier.notify(artifact('n1'))
    h.notifier.settle('c')
    expect(h.notifier.target('burst')).toEqual({ id: 'b', workspaceId: 'w1' })
    for (const id of ['a', 'b']) h.notifier.settle(id)
    expect(h.notifier.target('burst')).toEqual({ id: 'n1', workspaceId: 'w1' })
    h.notifier.settleItem('n1')
    expect(h.notifier.target('burst')).toBeNull()
  })
  it('nothing is left to open once the window took focus', () => {
    const h = harness()
    h.notifier.notify(moment('waiting', 'a'))
    h.notifier.clear()
    expect(h.notifier.target('agent:a')).toBeNull()
  })
})

describe('what the log says an agent made or changed', () => {
  const row = (type: string, over: Record<string, unknown> = {}) => ({
    type, entityId: 'n1', entityName: 'Plan', workspaceId: 'w1', workspaceName: 'GOAT Team', actor: 'agent', timestamp: 1, ...over
  })
  it("an agent's or the orchestrator's note and browser changes", () => {
    expect(artifactMomentOf(row('note.created'))).toEqual({
      kind: 'artifact', itemId: 'n1', itemKind: 'note', made: true, title: 'Plan', workspaceId: 'w1', workspaceName: 'GOAT Team'
    })
    expect(artifactMomentOf(row('note.updated', { actor: 'orch' }))).toMatchObject({ itemKind: 'note', made: false })
    expect(artifactMomentOf(row('browser.created'))).toMatchObject({ itemKind: 'browser', made: true })
    expect(artifactMomentOf(row('browser.navigated'))).toMatchObject({ itemKind: 'browser', made: false })
  })
  it("never the owner's own, nor any other row", () => {
    expect(artifactMomentOf(row('note.updated', { actor: 'user' }))).toBeNull()
    expect(artifactMomentOf(row('agent.waiting'))).toBeNull()
    expect(artifactMomentOf(row('note.deleted'))).toBeNull()
  })
  it('a card deleted or closed is its end, whoever did it', () => {
    expect(artifactEndOf(row('note.deleted', { actor: 'user' }))).toEqual({ item: 'n1' })
    expect(artifactEndOf(row('browser.closed'))).toEqual({ item: 'n1' })
    expect(artifactEndOf(row('workspace.deleted', { entityId: 'w1' }))).toEqual({ workspace: 'w1' })
    expect(artifactEndOf(row('note.updated'))).toBeNull()
  })
})

describe('the click, in the window', () => {
  const deps = () => {
    const calls: string[] = []
    return {
      calls,
      deps: {
        leaveMachine: () => void calls.push('leave machine'),
        closeCard: () => void calls.push('close card'),
        jump: (ws: string, id: string) => void calls.push(`jump ${ws} ${id}`),
        openFar: (machineId: string, id: string) => void calls.push(`far ${machineId} ${id}`)
      }
    }
  }
  it("out of another machine's view and the bar's card, then to the card in its workspace", () => {
    const h = deps()
    openNoted({ id: 'n1', workspaceId: 'w2' }, h.deps)
    expect(h.calls).toEqual(['leave machine', 'close card', 'jump w2 n1'])
  })
  it("another machine's: into that machine at the card, over wherever the view stands", () => {
    const h = deps()
    openNoted({ id: 'a', workspaceId: 'w2', machineId: 'mini' }, h.deps)
    expect(h.calls).toEqual(['close card', 'far mini a'])
  })
  it('a target that is not one goes nowhere', () => {
    const h = deps()
    openNoted({ id: '', workspaceId: 'w2' }, h.deps)
    openNoted(null, h.deps)
    expect(h.calls).toEqual([])
  })
})

describe('when a reply is news, read off the phases (every agent, mirrored or not)', () => {
  it('working, then replied: a reply', () => {
    const m = createMomentTracker()
    expect(m.observe('a', 'thinking', false)).toBeNull()
    expect(m.observe('a', 'replied', false)).toBe('reply')
  })
  it('the first sight of an agent says nothing (a boot, a reconnect)', () => {
    const m = createMomentTracker()
    expect(m.observe('a', 'replied', false)).toBeNull()
    expect(m.observe('b', 'waiting', false)).toBeNull()
  })
  it('a reply pushed again is not news again', () => {
    const m = createMomentTracker()
    m.observe('a', 'thinking', false)
    m.observe('a', 'replied', false)
    expect(m.observe('a', 'replied', false)).toBeNull()
  })
  it('a turn another agent asked for is its answer, not the owner\'s news, even if the dispatch closed before the reply', () => {
    const m = createMomentTracker()
    m.observe('a', 'thinking', true)
    m.observe('a', 'thinking', false)
    expect(m.observe('a', 'replied', false)).toBeNull()
    m.observe('a', 'thinking', false)
    expect(m.observe('a', 'replied', false)).toBe('reply')
  })
  it('a wait answered, or a reply read, settles', () => {
    const m = createMomentTracker()
    m.observe('a', 'thinking', false)
    m.observe('a', 'waiting', false)
    expect(m.observe('a', 'thinking', false)).toBe('settled')
    m.observe('a', 'replied', false)
    expect(m.observe('a', 'idle', false)).toBe('settled')
  })
  it('agents are told apart', () => {
    const m = createMomentTracker()
    m.observe('a', 'thinking', false)
    m.observe('b', 'idle', false)
    expect(m.observe('b', 'replied', false)).toBeNull()
    expect(m.observe('a', 'replied', false)).toBe('reply')
  })
})

describe('the on/off switch lives with main, across restarts', () => {
  const dir = () => mkdtempSync(path.join(tmpdir(), 'cookrew-notify-'))
  it('on until turned off', () => {
    expect(readNotifyPref(dir())).toBe(true)
  })
  it('remembers off, and on again', () => {
    const d = dir()
    writeNotifyPref(d, false)
    expect(readNotifyPref(d)).toBe(false)
    writeNotifyPref(d, true)
    expect(readNotifyPref(d)).toBe(true)
  })
  it('a broken file is the default, on', () => {
    const d = dir()
    writeNotifyPref(d, false)
    writeFileSync(path.join(d, 'notifications.json'), '{nope')
    expect(readNotifyPref(d)).toBe(true)
    expect(readFileSync(path.join(d, 'notifications.json'), 'utf8')).toBe('{nope')
  })
})

// EVERY MACHINE OF THE ACCOUNT (owner, 2026-11-29): what the bar holds of the
// other machines is told on this desktop too, and its click enters that machine.
describe("another machine's cards", () => {
  const mini = { id: 'mini', name: 'Mac mini' }
  it('said with its machine, keyed by machine, and its click names the machine', () => {
    const h = harness({ served: () => true })
    h.notifier.notify(moment('waiting', 'a', { machine: mini }))
    h.notifier.notify(artifact('n1', { machine: mini, made: false }))
    expect(h.shown.map((n) => [n.key, n.title, n.body])).toEqual([
      ['agent:remote:mini:a', 'Agent a needs you', 'in GOAT Team on Mac mini'],
      ['item:remote:mini:n1', 'Note changed: Plan n1', 'in GOAT Team on Mac mini']
    ])
    expect(h.notifier.target('agent:remote:mini:a')).toEqual({ id: 'a', workspaceId: 'w1', machineId: 'mini' })
  })
  it("the same id on this machine is another notification, and each settles by its own key", () => {
    const h = harness()
    h.notifier.notify(moment('waiting', 'a'))
    h.notifier.notify(moment('waiting', 'a', { machine: mini }))
    h.notifier.settle(farId('mini', 'a'))
    expect([...h.open]).toEqual(['agent:a'])
    expect(farId('mini', 'a')).toBe(remoteKey('mini', 'a'))
  })
  it('what the window says is checked word by word', () => {
    const said = { kind: 'reply', id: 'a', name: 'Atlas', itemKind: null, machineId: 'mini', machineName: 'Mac mini', workspaceId: 'w1', workspaceName: 'GOAT Team' }
    expect(remoteMomentOf(said)).toEqual({ kind: 'reply', agentId: 'a', name: 'Atlas', machine: mini, workspaceId: 'w1', workspaceName: 'GOAT Team' })
    expect(remoteMomentOf({ ...said, kind: 'artifact', itemKind: 'browser', name: '' })).toMatchObject({ kind: 'artifact', itemId: 'a', itemKind: 'browser', made: false, title: '' })
    for (const bad of [null, 'x', { ...said, kind: 'other' }, { ...said, machineId: '' }, { ...said, id: 7 }, { ...said, name: '' }, { ...said, kind: 'artifact' }, { ...said, workspaceName: 'x'.repeat(500) }]) {
      expect(remoteMomentOf(bad), JSON.stringify(bad)).toBeNull()
    }
  })
})

describe("the other machines' inbox, told as it changes", () => {
  const place = (machineId: string, id: string) => ({
    key: remoteKey(machineId, id), machineId, machineName: 'Mac mini', machineOs: null, workspaceId: 'w1', workspaceName: 'GOAT Team', workspaceIcon: null
  })
  const agentOf = (id: string, why: 'waiting' | 'reply', machineId = 'mini') => ({ ...place(machineId, id), agentId: id, name: `Agent ${id}`, harness: 'claude', orch: false, why, at: 1, since: 1, line: null })
  const itemOf = (id: string, at: number, machineId = 'mini') => ({ ...place(machineId, id), id, kind: 'note' as const, title: `Plan ${id}`, at })
  const inbox = (over: Partial<RemoteInbox> = {}): RemoteInbox => ({ agents: [], items: [], machines: ['mini'], logged: ['mini'], ...over })
  const setup = () => {
    const told: RemoteNotice[] = []
    const settled: string[] = []
    let clock = 0
    const notices = createRemoteNotices({ tell: (n) => void told.push(n), settle: (key, kind) => void settled.push(`${kind} ${key}`), now: () => clock })
    return { notices, told, settled, tick: (ms: number) => void (clock += ms) }
  }
  it('the first sight of a machine says nothing; what comes after is told once', () => {
    const h = setup()
    h.notices.observe(inbox({ agents: [agentOf('old', 'waiting')], items: [itemOf('n0', 5)] }))
    expect(h.told).toEqual([])
    const next = inbox({ agents: [agentOf('old', 'waiting'), agentOf('a', 'reply')], items: [itemOf('n0', 5), itemOf('n1', 9)] })
    h.notices.observe(next)
    h.notices.observe(next)
    expect(h.told.map((n) => [n.kind, n.key, n.name, n.itemKind])).toEqual([
      ['reply', 'remote:mini:a', 'Agent a', null],
      ['artifact', 'remote:mini:n1', 'Plan n1', 'note']
    ])
  })
  it('an agent is told again when why it needs you changes, an artifact when it is changed again', () => {
    const h = setup()
    h.notices.observe(inbox())
    h.notices.observe(inbox({ agents: [agentOf('a', 'reply')], items: [itemOf('n1', 9)] }))
    h.notices.observe(inbox({ agents: [agentOf('a', 'waiting')], items: [itemOf('n1', 12)] }))
    expect(h.told.map((n) => n.kind)).toEqual(['reply', 'artifact', 'waiting', 'artifact'])
  })
  it('answered, read or seen there, its notification is settled', () => {
    const h = setup()
    h.notices.observe(inbox())
    h.notices.observe(inbox({ agents: [agentOf('a', 'waiting')], items: [itemOf('n1', 9)] }))
    h.notices.observe(inbox())
    expect(h.settled).toEqual(['agent remote:mini:a', 'item remote:mini:n1'])
  })
  it('a log not read yet holds no news, and a machine back after a long absence says nothing of what it held', () => {
    const h = setup()
    h.notices.observe(inbox({ logged: [] }))
    h.notices.observe(inbox({ items: [itemOf('n1', 9)] }))
    h.notices.observe(inbox({ machines: [], logged: [] }))
    h.tick(MACHINE_GONE_MS)
    h.notices.observe(inbox({ machines: [], logged: [], agents: [agentOf('x', 'waiting', 'attic')] }))
    expect(h.settled).toEqual(['item remote:mini:n1'])
    h.notices.observe(inbox({ agents: [agentOf('a', 'waiting')], items: [itemOf('n1', 9)] }))
    expect(h.told).toEqual([])
  })
  it('one read of a machine failing takes nothing down, and what began meanwhile is still told', () => {
    const h = setup()
    h.notices.observe(inbox())
    h.notices.observe(inbox({ agents: [agentOf('a', 'waiting')] }))
    h.notices.observe(inbox({ machines: [], logged: [] }))
    expect(h.settled).toEqual([])
    h.tick(30_000)
    h.notices.observe(inbox({ agents: [agentOf('a', 'waiting'), agentOf('b', 'reply')] }))
    expect(h.told.map((n) => n.key)).toEqual(['remote:mini:a', 'remote:mini:b'])
    expect(h.settled).toEqual([])
  })
  it('the machine in scope left, what stands of the others comes down', () => {
    const h = setup()
    h.notices.observe(inbox())
    h.notices.observe(inbox({ agents: [agentOf('a', 'waiting')] }))
    h.notices.reset()
    expect(h.settled).toEqual(['agent remote:mini:a'])
  })
  it('keeps the face it told, for the click', () => {
    const h = setup()
    h.notices.observe(inbox())
    h.notices.observe(inbox({ agents: [agentOf('a', 'reply')] }))
    h.notices.observe(inbox())
    expect(h.notices.faceOf('remote:mini:a')).toMatchObject({ kind: 'agent', entry: { agentId: 'a', machineId: 'mini' } })
    h.notices.reset()
    expect(h.notices.faceOf('remote:mini:a')).toBeNull()
  })
})
