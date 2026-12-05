// ANY TEAMMATE IN THE SAME WORKSPACE IS ASKABLE, AND ASKING WIRES THE TWO.
//
// Owner, 2026-10-31: a Cookrew teammate may ask any agent, read or write any
// note and drive any browser of its own workspace, and the inquiry itself
// creates the cable between them. Before this, ask/check/note answered "not
// found among your connections" for 112 of the 302 cards on Cookrew Dev, and
// the only way through was an orch running `cookrew connect` first.
//
// The rules these pin:
//  - a wired card is still found first, wherever it lives (mirrored edges);
//  - an unwired card on the CALLER'S canvas is found by name and wired;
//  - then (owner, 2026-12-05) a card on ANOTHER workspace's canvas is found by
//    name and wired too — but only when exactly one card there wears the name;
//    two of them is refused, never guessed. The own canvas wins a clash with
//    another workspace, as a wire wins a clash with the own canvas. The old
//    "never reached unwired" and "a served caller keeps to its wires" rules
//    are retired: there are no served agents;
//  - `note delete` still needs a wire: removing is not asking;
//  - any use of a browser or screen card wires it, before the verb runs (owner,
//    2026-11-06): an agent's artifacts list must show what it has been using.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { reachByName } from '../src/main/ask-reach'
import { cmdBrowser, cmdList, cmdNote, reachCard } from '../src/main/socket-server'
import type { SocketServerDeps } from '../src/main/socket-server'
import { WorkspaceStore } from '../src/main/store'
import type { BrowserNodeData, CliRequest, NoteNodeData, TerminalNodeData } from '../src/shared/model'

function terminal(id: string, name: string): TerminalNodeData {
  return {
    kind: 'terminal', id, name, preset: 'Claude Code', command: 'claude', cwd: '/tmp',
    orch: false, role: null, position: { x: 10, y: 20 }, size: { width: 640, height: 420 }
  }
}

function note(id: string, content: string): NoteNodeData {
  return {
    kind: 'note', id, name: 'Plan', customName: null, content, locked: false,
    position: { x: 0, y: 0 }, size: { width: 300, height: 200 }
  }
}

function browser(id: string, name: string): BrowserNodeData {
  return {
    kind: 'browser', id, name, url: 'https://example.com/',
    position: { x: 0, y: 0 }, size: { width: 800, height: 600 }
  } as BrowserNodeData
}

function request(cmd: string, args: string[], terminalId: string): CliRequest {
  return { id: 'r1', cmd, args, flags: {}, terminalId }
}

function setup(over: Partial<SocketServerDeps> = {}) {
  const store = new WorkspaceStore(
    path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-ask-reach-')), 'data')
  )
  const home = store.focusedId
  store.renameWorkspace(home, 'Cookrew Dev')
  const other = store.createWorkspace('Playground', '/tmp').id
  const deps = {
    store,
    listWorkspaces: () => store.list(),
    agents: { list: () => [], lookup: () => undefined },
    isServed: () => false,
    ...over
  } as unknown as SocketServerDeps
  return { store, deps, home, other }
}

describe('reachByName — who a name can reach', () => {
  const me = terminal('me', 'Conductor')
  const forge = terminal('forge', 'Forge')
  const farForge = terminal('far-forge', 'Forge')

  it('finds an unwired card on the caller’s own canvas and says to wire it', () => {
    const hit = reachByName({
      selfId: me.id, name: 'forge', kind: 'terminal', wired: [],
      canvas: { workspaceId: 'ws', nodes: [me, forge] }
    })
    expect(hit).toEqual({ node: forge, workspaceId: 'ws', wire: true })
  })

  it('prefers a card already wired, even one in another workspace', () => {
    const hit = reachByName({
      selfId: me.id, name: 'Forge', kind: 'terminal',
      wired: [{ node: farForge, workspaceId: 'far' }],
      canvas: { workspaceId: 'ws', nodes: [me, forge] }
    })
    expect(hit).toEqual({ node: farForge, workspaceId: 'far', wire: false })
  })

  it('never resolves to the caller itself', () => {
    const hit = reachByName({
      selfId: me.id, name: 'Conductor', kind: 'terminal', wired: [],
      canvas: { workspaceId: 'ws', nodes: [me] }
    })
    expect(hit).toBeNull()
  })

  it('matches the kind asked for', () => {
    const hit = reachByName({
      selfId: me.id, name: 'Forge', kind: 'note', wired: [],
      canvas: { workspaceId: 'ws', nodes: [me, forge] }
    })
    expect(hit).toBeNull()
  })

  it('without a canvas reaches only what is wired', () => {
    const hit = reachByName({ selfId: me.id, name: 'Forge', kind: 'terminal', wired: [], canvas: null })
    expect(hit).toBeNull()
  })

  it('reaches a card on another workspace’s canvas and says to wire it', () => {
    const hit = reachByName({
      selfId: me.id, name: 'forge', kind: 'terminal', wired: [],
      canvas: { workspaceId: 'ws', nodes: [me] },
      elsewhere: () => [{ workspaceId: 'far', nodes: [farForge] }]
    })
    expect(hit).toEqual({ node: farForge, workspaceId: 'far', wire: true })
  })

  it('prefers its own canvas over another workspace', () => {
    const hit = reachByName({
      selfId: me.id, name: 'Forge', kind: 'terminal', wired: [],
      canvas: { workspaceId: 'ws', nodes: [me, forge] },
      elsewhere: () => [{ workspaceId: 'far', nodes: [farForge] }]
    })
    expect(hit).toEqual({ node: forge, workspaceId: 'ws', wire: true })
  })

  it('refuses a name two cards wear in other workspaces, never guesses', () => {
    const otherForge = terminal('other-forge', 'FORGE')
    const hit = reachByName({
      selfId: me.id, name: 'Forge', kind: 'terminal', wired: [],
      canvas: { workspaceId: 'ws', nodes: [me] },
      elsewhere: () => [
        { workspaceId: 'far', nodes: [farForge] },
        { workspaceId: 'farther', nodes: [otherForge] }
      ]
    })
    expect(hit).toEqual({ ambiguous: ['far', 'farther'] })
  })

  it('does not read other workspaces when the own canvas answers', () => {
    let read = false
    reachByName({
      selfId: me.id, name: 'Forge', kind: 'terminal', wired: [],
      canvas: { workspaceId: 'ws', nodes: [me, forge] },
      elsewhere: () => { read = true; return [] }
    })
    expect(read).toBe(false)
  })
})

describe('asking wires the asker to what it asked', () => {
  it('reads an unwired note on its own canvas and leaves a cable behind', () => {
    const { store, deps } = setup()
    const me = store.addNode(terminal('t1', 'Velvet')) as TerminalNodeData
    const plan = store.addNode(note('n1', '# Plan\nship it')) as NoteNodeData
    expect(store.isConnected(me.id, plan.id)).toBe(false)
    const out = cmdNote(request('note', ['read', plan.name], me.id), deps)
    expect(out).toContain('ship it')
    expect(store.isConnected(me.id, plan.id)).toBe(true)
  })

  it('wires once: a second read adds no second cable', () => {
    const { store, deps } = setup()
    const me = store.addNode(terminal('t1', 'Velvet')) as TerminalNodeData
    const plan = store.addNode(note('n1', '# Plan')) as NoteNodeData
    cmdNote(request('note', ['read', plan.name], me.id), deps)
    cmdNote(request('note', ['read', plan.name], me.id), deps)
    const cables = store.workspaceState(store.focusedId).connections
    expect(cables).toHaveLength(1)
  })

  it('writes an unwired note and wires it', () => {
    const { store, deps } = setup()
    const me = store.addNode(terminal('t1', 'Velvet')) as TerminalNodeData
    const plan = store.addNode(note('n1', '# Plan')) as NoteNodeData
    cmdNote(request('note', ['write', plan.name, '# Plan\nv2'], me.id), deps)
    expect((store.node(plan.id) as NoteNodeData).content).toContain('v2')
    expect(store.isConnected(me.id, plan.id)).toBe(true)
  })

  it('wires inside the caller’s workspace while the owner looks at another one', () => {
    const { store, deps, home, other } = setup()
    const me = store.addNode(terminal('t1', 'Velvet')) as TerminalNodeData
    const forge = store.addNode(terminal('t2', 'Forge')) as TerminalNodeData
    store.switchWorkspace(other)
    const target = reachCard(request('ask', ['Forge', 'hi'], me.id), deps, 'Forge', 'terminal', 'ask')
    expect(target.id).toBe(forge.id)
    const cables = store.workspaceState(home).connections
    expect(cables.some((c) => [c.a, c.b].sort().join() === [me.id, forge.id].sort().join())).toBe(true)
    expect(store.workspaceState(other).connections).toHaveLength(0)
  })

  it('reaches a card on another workspace’s canvas and wires it', () => {
    const { store, deps, other } = setup()
    const me = store.addNode(terminal('t1', 'Velvet')) as TerminalNodeData
    store.addNodeToWorkspace(other, terminal('t9', 'Stranger'))
    const target = reachCard(request('ask', ['Stranger', 'hi'], me.id), deps, 'Stranger', 'terminal', 'ask')
    expect(target.id).toBe('t9')
    expect(store.isConnected(me.id, 't9')).toBe(true)
  })

  it('refuses a name two other workspaces both have, naming them', () => {
    const { store, deps, other } = setup()
    const third = store.createWorkspace('Sandbox', '/tmp').id
    const me = store.addNode(terminal('t1', 'Velvet')) as TerminalNodeData
    store.addNodeToWorkspace(other, terminal('t8', 'Stranger'))
    store.addNodeToWorkspace(third, terminal('t9', 'stranger'))
    expect(() => reachCard(request('ask', ['Stranger', 'hi'], me.id), deps, 'Stranger', 'terminal', 'ask'))
      .toThrow(/more than one agent is named 'Stranger' in other workspaces \(Playground, Sandbox\)/i)
    expect(store.isConnected(me.id, 't8')).toBe(false)
    expect(store.isConnected(me.id, 't9')).toBe(false)
  })

  it('still says not found when no workspace has the name', () => {
    const { store, deps } = setup()
    const me = store.addNode(terminal('t1', 'Velvet')) as TerminalNodeData
    expect(() => reachCard(request('ask', ['Nobody', 'hi'], me.id), deps, 'Nobody', 'terminal', 'ask'))
      .toThrow(/not found in any workspace/)
  })

  it('refuses to ask yourself', () => {
    const { store, deps } = setup()
    const me = store.addNode(terminal('t1', 'Velvet')) as TerminalNodeData
    expect(() => reachCard(request('ask', ['Velvet', 'hi'], me.id), deps, 'Velvet', 'terminal', 'ask'))
      .toThrow(/that is you/i)
  })

  it('still needs a wire to delete a note', () => {
    const { store, deps } = setup()
    const me = store.addNode(terminal('t1', 'Velvet')) as TerminalNodeData
    const plan = store.addNode(note('n1', '# Plan')) as NoteNodeData
    expect(() => cmdNote(request('note', ['delete', plan.name], me.id), deps)).toThrow(/not wired to you/)
    expect(store.node(plan.id)).toBeDefined()
  })

  it('drives an unwired browser on its canvas and wires it before the pulse', async () => {
    const pulses: Array<{ from: string; to: string; wired: boolean }> = []
    const { store, deps } = setup({
      browserCommand: async () => 'ok',
      signal: (m) => pulses.push({ from: m.from, to: m.to, wired: store.isConnected(m.from, m.to) })
    })
    const me = store.addNode(terminal('t1', 'Velvet')) as TerminalNodeData
    const page = store.addNode(browser('b1', 'Docs')) as BrowserNodeData
    await cmdBrowser(request('browser', ['snapshot', 'Docs'], me.id), deps)
    expect(store.isConnected(me.id, page.id)).toBe(true)
    expect(pulses).toEqual([{ from: page.id, to: me.id, wired: true }])
  })

  it.each(['screenshot', 'tap', 'swipe', 'status', 'tabs', 'downloads', 'text'])('using a card with `%s` wires it: any use is the relation', async (verb) => {
    const { store, deps } = setup({ browserCommand: async () => 'ok' })
    const me = store.addNode(terminal('t1', 'Velvet')) as TerminalNodeData
    const page = store.addNode(browser('b1', 'Docs')) as BrowserNodeData
    await cmdBrowser(request('browser', [verb, 'Docs'], me.id), deps)
    expect(store.isConnected(me.id, page.id)).toBe(true)
  })

  it('a use that fails still wires it, as a refused ask does: the agent went to that card', async () => {
    const { store, deps } = setup({ browserCommand: async () => Promise.reject(new Error('Take a screenshot first')) })
    const me = store.addNode(terminal('t1', 'Velvet')) as TerminalNodeData
    const page = store.addNode(browser('b1', 'Docs')) as BrowserNodeData
    await expect(cmdBrowser(request('browser', ['tap', 'Docs', '1', '1'], me.id), deps)).rejects.toThrow('screenshot')
    expect(store.isConnected(me.id, page.id)).toBe(true)
  })

  it('a verb that means nothing wires nothing', async () => {
    const { store, deps } = setup({ browserCommand: async () => 'no' })
    const me = store.addNode(terminal('t1', 'Velvet')) as TerminalNodeData
    const page = store.addNode(browser('b1', 'Docs')) as BrowserNodeData
    await cmdBrowser(request('browser', ['nonsense', 'Docs'], me.id), deps)
    expect(store.isConnected(me.id, page.id)).toBe(false)
  })

  it('does not wire a browser when the verb is not traffic on it', async () => {
    const { store, deps } = setup({ browserCommand: async () => 'closed' })
    const me = store.addNode(terminal('t1', 'Velvet')) as TerminalNodeData
    const page = store.addNode(browser('b1', 'Docs')) as BrowserNodeData
    await cmdBrowser(request('browser', ['close', 'Docs'], me.id), deps)
    expect(store.isConnected(me.id, page.id)).toBe(false)
  })

  it('`cookrew list` says the unwired cards are askable by name', () => {
    const { store, deps } = setup()
    const me = store.addNode(terminal('t1', 'Velvet')) as TerminalNodeData
    store.addNode(terminal('t2', 'Forge'))
    const out = cmdList(request('list', [], me.id), deps)
    expect(out).toMatch(/ask, read or drive any of them by name/)
  })
})
