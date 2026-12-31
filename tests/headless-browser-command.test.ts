import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserNodeData, TerminalNodeData } from '../src/shared/model'
import { WorkspaceStore } from '../src/main/store'
import { HeadlessBrowserCommandEngine, PAGE_HTML_MAX, PAGE_TEXT_MAX, machineCardWords } from '../src/main/headless-browser-command'
import type { HeadlessBrowserManager } from '../src/main/headless-browser-manager'
import type { HeadlessInstance } from '../src/main/headless-chrome'

function terminal(): TerminalNodeData {
  return {
    kind: 'terminal',
    id: 'agent-1',
    name: 'Agent',
    preset: 'Codex',
    command: 'codex',
    cwd: '/tmp',
    orch: true,
    role: null,
    position: { x: 10, y: 20 },
    size: { width: 640, height: 420 }
  }
}

function browser(): BrowserNodeData {
  return {
    kind: 'browser',
    id: 'browser-1',
    name: 'Shared',
    url: 'https://example.test',
    tabs: [{ id: 'tab-1', url: 'https://example.test', title: 'Example' }],
    activeTabId: 'tab-1',
    position: { x: 730, y: 20 },
    size: { width: 720, height: 560 }
  }
}

describe('HeadlessBrowserCommandEngine', () => {
  let store: WorkspaceStore
  let instance: HeadlessInstance
  let manager: HeadlessBrowserManager
  let engine: HeadlessBrowserCommandEngine

  beforeEach(() => {
    store = new WorkspaceStore(path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-browser-command-')), 'data'))
    store.addNode(terminal())
    store.addNode(browser())
    instance = {
      evaluate: vi.fn(() => Promise.resolve('shared-token')),
      navigate: vi.fn(() => Promise.resolve()),
      beginAgentViewportActivity: vi.fn(() => Promise.resolve(vi.fn())),
      pageInfo: vi.fn(() =>
        Promise.resolve({ url: 'https://example.test', title: 'Example', viewport: '720x560' })
      )
    } as unknown as HeadlessInstance
    manager = {
      syncNode: vi.fn(() => Promise.resolve(instance))
    } as unknown as HeadlessBrowserManager
    engine = new HeadlessBrowserCommandEngine({
      store,
      manager,
      addNode: (node) => store.addNode(node),
      updateNode: (id, patch) => store.updateNode(id, patch),
      connectNodes: (a, b) => void store.connectAcross(a, b)
    })
  })

  it('creates UNCONNECTED for a caller no workspace holds, instead of a dangling edge', async () => {
    // A registry-only terminal (post-reboot) has no node to anchor to. The old
    // code still wrote `connect(terminalId, browserId)`, leaving an edge whose
    // endpoint exists in no workspace. Create it, say it is unconnected, and
    // write no edge — rather than failing a flow that used to work.
    const output = await engine.run(['create', 'https://example.test', 'Ghost'], 'not-a-node')
    expect(output).toMatch(/not connected/i)
    expect(store.nodeByName('Ghost', 'browser')).toBeDefined()
    expect(store.focusedState.connections).toHaveLength(0)
  })

  it('makes a card of another computer’s screen for a person, and tells an agent that reaches for it what to do', async () => {
    const address = 'screen://main?machine=8ecc50fd-9068-8ef8-a3b8-a8c76fdea6f9'
    await expect(engine.run(['create', address, 'Far'], terminal().id)).resolves.toMatch(/Far/)
    const calls = vi.mocked(manager.syncNode).mock.calls.length
    for (const verb of ['screenshot', 'tap', 'status', 'key']) {
      await expect(engine.run([verb, 'Far', '1', '1'], terminal().id)).rejects.toThrow(machineCardWords('Far'))
    }
    // No device is asked for: nothing of that screen comes through this machine.
    expect(vi.mocked(manager.syncNode).mock.calls).toHaveLength(calls)
    // Pointed at a page instead, it is an ordinary card again.
    await expect(engine.run(['navigate', 'Far', 'https://example.test/'], terminal().id)).resolves.toBeDefined()
  })

  it('places a created browser beside its caller and connects the two', async () => {
    await expect(
      engine.run(['create', 'https://example.test/new', 'Fresh'], terminal().id)
    ).resolves.toMatch(/Fresh/)
    const created = store.nodeByName('Fresh', 'browser') as BrowserNodeData
    expect(created.position).toEqual({ x: 10 + 640 + 80, y: 20 })
    expect(store.focusedState.connections).toEqual([
      expect.objectContaining({ a: terminal().id, b: created.id })
    ])
  })

  it('runs trusted agent evaluation on the node-owned headless instance', async () => {
    await expect(
      engine.run(['evaluate', 'Shared', 'sessionStorage.token'], terminal().id)
    ).resolves.toBe('shared-token')
    expect(manager.syncNode).toHaveBeenCalledWith(expect.objectContaining({ id: browser().id }))
    expect(instance.evaluate).toHaveBeenCalledWith('sessionStorage.token')
    expect(instance.beginAgentViewportActivity).toHaveBeenCalledTimes(1)
  })

  describe('downloads', () => {
    const withRoot = (peek: unknown = null): { root: string; run: () => Promise<string> } => {
      const root = mkdtempSync(path.join(tmpdir(), 'cookrew-card-downloads-'))
      const asked = new HeadlessBrowserCommandEngine({
        store,
        manager: { ...manager, syncNode: manager.syncNode, peek: vi.fn(() => peek) } as unknown as HeadlessBrowserManager,
        addNode: (node) => store.addNode(node),
        updateNode: (id, patch) => store.updateNode(id, patch),
        connectNodes: (a, b) => void store.connectAcross(a, b),
        downloadsRoot: root
      })
      return { root, run: () => asked.run(['downloads', 'Shared'], terminal().id) }
    }

    it('names the files of a card whose Chrome is asleep, without waking it', async () => {
      const { root, run } = withRoot()
      mkdirSync(path.join(root, browser().id))
      writeFileSync(path.join(root, browser().id, 'a.json'), '{}')
      await expect(run()).resolves.toContain(path.join(root, browser().id, 'a.json'))
      expect(manager.syncNode).not.toHaveBeenCalled()
    })

    it('says what is still arriving on a live card', async () => {
      const { run } = withRoot({ activeDownloads: () => [{ name: 'big.bin', receivedBytes: 1, totalBytes: 2 }] })
      await expect(run()).resolves.toBe('downloading big.bin (1 of 2 bytes)')
    })

    it('answers a card that cannot download, a use card has no such thing', async () => {
      const { root, run } = withRoot({})
      await expect(run()).resolves.toBe(`No downloads yet. They land in ${path.join(root, browser().id)}`)
    })
  })

  it('routes navigation to headless Chrome', async () => {
    await expect(
      engine.run(['navigate', 'Shared', 'https://cookrew.test/next'], terminal().id)
    ).resolves.toBe('Navigated to https://cookrew.test/next')
    expect(instance.navigate).toHaveBeenCalledWith('https://cookrew.test/next')
  })

  it('reconciles tab mutations through the same manager', async () => {
    await engine.run(['tab-new', 'Shared', 'https://cookrew.test/tab'], terminal().id)
    const updated = store.node(browser().id) as BrowserNodeData
    expect(updated.tabs).toHaveLength(2)
    expect(updated.url).toBe('https://cookrew.test/tab')
    expect(manager.syncNode).toHaveBeenLastCalledWith(updated)
  })

  it('creates the browser node before starting its headless owner', async () => {
    const output = await engine.run(
      ['create', 'https://cookrew.test', 'Created'],
      terminal().id
    )
    const created = store.browsers().find((node) => node.name === 'Created')
    expect(output).toBe('Created browser "Created"')
    expect(created).toBeDefined()
    expect(manager.syncNode).toHaveBeenLastCalledWith(created)
  })

  it('navigating to another device re-addresses the card; a web address goes to the device as before', async () => {
    const shared = store.nodeByName('Shared', 'browser') as BrowserNodeData
    expect(await engine.run(['navigate', 'Shared', 'adb://default'], 'agent-1')).toBe('Re-addressed to adb://default')
    const phone = store.node(shared.id) as BrowserNodeData
    expect(phone.url).toBe('adb://default')
    expect(phone.tabs?.[0].url).toBe('adb://default')
    expect(instance.navigate).not.toHaveBeenCalled()
    expect(manager.syncNode).toHaveBeenLastCalledWith(expect.objectContaining({ url: 'adb://default' }))
    // On the phone card now: a web address opens on the phone, the card stays a phone.
    await engine.run(['navigate', 'Shared', 'https://example.org'], 'agent-1')
    expect(instance.navigate).toHaveBeenCalledWith('https://example.org')
    expect((store.node(shared.id) as BrowserNodeData).url).toBe('adb://default')
    // The same device again is not a re-address.
    await engine.run(['navigate', 'Shared', 'adb://default'], 'agent-1')
    expect(instance.navigate).toHaveBeenLastCalledWith('adb://default')
  })

  describe('a caller in a workspace that is not on screen (owner ruling 2026-11-04)', () => {
    // Every workspace works on its own: driving or making a browser card
    // follows the CALLER's workspace, never the canvas the window shows.
    function scopedEngine(): { engine: HeadlessBrowserCommandEngine; home: string; shown: string } {
      const home = store.focusedId
      const shown = store.createWorkspace('Shown', '/tmp').id
      store.switchWorkspace(shown)
      const scoped = new HeadlessBrowserCommandEngine({
        store,
        manager,
        addNode: (node, workspaceId) => store.addNode(node, workspaceId),
        updateNode: (id, patch) => store.updateNode(id, patch),
        connectNodes: (a, b) => void store.connectAcross(a, b),
        resolveBrowser: (name, terminalId) => {
          const ws = store.ownerOf(terminalId)
          if (ws === undefined) return undefined
          return store.workspaceState(ws).nodes.find(
            (n): n is BrowserNodeData => n.kind === 'browser' && n.name === name
          )
        },
        homeOf: (terminalId) => store.ownerOf(terminalId)
      })
      return { engine: scoped, home, shown }
    }

    it('drives a card of the caller\'s own workspace while another is shown', async () => {
      const { engine: scoped } = scopedEngine()
      await expect(scoped.run(['evaluate', 'Shared', 'document.title'], terminal().id)).resolves.toBe('shared-token')
      expect(manager.syncNode).toHaveBeenCalledWith(expect.objectContaining({ id: browser().id }))
    })

    it('creates the card in the caller\'s own workspace, beside it and wired', async () => {
      const { engine: scoped, home, shown } = scopedEngine()
      await expect(scoped.run(['create', 'https://example.test/x', 'Away'], terminal().id)).resolves.toMatch(/Away/)
      const made = store.workspaceState(home).nodes.find((n) => n.name === 'Away')
      expect(made).toBeDefined()
      expect(made?.position).toEqual({ x: 10 + 640 + 80, y: 20 })
      expect(store.workspaceState(shown).nodes.some((n) => n.name === 'Away')).toBe(false)
      expect(store.workspaceState(home).connections).toEqual(
        expect.arrayContaining([expect.objectContaining({ a: terminal().id, b: made?.id })])
      )
      expect(manager.syncNode).toHaveBeenCalledWith(expect.objectContaining({ name: 'Away' }))
    })
  })
})

describe('the room’s agent is never gated by a member’s browser grant (owner 2026-12-01)', () => {
  it('operates a card another account made, with no grant to anyone: it runs as the sandbox’s account', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-room-agent-browse-'))
    const store = new WorkspaceStore(path.join(dir, 'data'))
    store.addNode(terminal())
    store.addNode({ ...browser(), createdBy: 'mira' })
    // The sandbox's grants file says nobody may operate it.
    writeFileSync(path.join(dir, 'browser-grants.json'), JSON.stringify({ 'browser-1': [] }))
    const instance = {
      navigate: vi.fn(() => Promise.resolve()),
      beginAgentViewportActivity: vi.fn(() => Promise.resolve(vi.fn()))
    } as unknown as HeadlessInstance
    const engine = new HeadlessBrowserCommandEngine({
      store,
      manager: { syncNode: vi.fn(() => Promise.resolve(instance)) } as unknown as HeadlessBrowserManager,
      addNode: (node) => store.addNode(node),
      updateNode: (id, patch) => store.updateNode(id, patch),
      connectNodes: (a, b) => void store.connectAcross(a, b)
    })
    await expect(engine.run(['navigate', 'Shared', 'https://example.test/next'], 'agent-1')).resolves.toBe('Navigated to https://example.test/next')
    expect(instance.navigate).toHaveBeenCalledWith('https://example.test/next')
  })
})

// QA (Note Dev, 2026-12-06): a cursor chip names the row it acts on, when the
// page says so (note.cookrew.dev sets data-use-label on #act-L<n>).
describe('the element a cursor names', () => {
  it('prefers the page\'s data-use-label over the tag and id', () => {
    const src = readFileSync('src/main/headless-browser-command.ts', 'utf8')
    expect(src).toContain("closest('[data-use-target]')")
    expect(src).toContain("getAttribute('data-use-label')")
  })
})

// Owner 12-09: the artifact being operated is decided by the commands the agent runs on it,
// reads included (the desktop shows it as a picture while its commands come).
describe('every command on a card is the agent operating it', () => {
  it('a read, a scroll and an evaluate each go on the use bus, with the command as its verb', async () => {
    const bus: { verb: string; card: string; point: unknown; at: number }[] = []
    const frames = vi.fn()
    const snapshot = vi.fn(async (_width?: number) => 'headless-jpeg')
    const s = new WorkspaceStore(path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-browser-verbs-')), 'data'))
    s.addNode(terminal())
    s.addNode(browser())
    const inst = {
      evaluate: vi.fn(() => Promise.resolve('text')),
      snapshot,
      navigate: vi.fn(() => Promise.resolve()),
      beginAgentViewportActivity: vi.fn(() => Promise.resolve(vi.fn())),
      pageInfo: vi.fn(() => Promise.resolve({ url: 'https://example.test', title: '', viewport: '720x560' }))
    } as unknown as HeadlessInstance
    const e = new HeadlessBrowserCommandEngine({
      store: s,
      manager: { syncNode: vi.fn(() => Promise.resolve(inst)) } as unknown as HeadlessBrowserManager,
      addNode: (node) => s.addNode(node),
      updateNode: (id, patch) => s.updateNode(id, patch),
      connectNodes: (a, b) => void s.connectAcross(a, b),
      now: () => 42,
      onUse: (signal) => void bus.push(signal),
      preview: { visible: () => true, send: frames }
    })
    await e.run(['snapshot', 'Shared'], terminal().id)
    await e.run(['scroll', 'Shared', 'down', '200'], terminal().id)
    await e.run(['evaluate', 'Shared', 'document.title'], terminal().id)
    expect(bus.map((b) => b.verb)).toEqual(['snapshot', 'scroll', 'evaluate'])
    expect(bus.every((b) => b.card === 'browser-1' && b.point === null)).toBe(true)
    // The pictures follow the commands: the newest step is always pictured, older ones may be skipped.
    await vi.waitFor(() => expect(frames.mock.calls.at(-1)?.[0]).toEqual({ card: 'browser-1', at: 44, jpeg: 'headless-jpeg' }))
    expect(frames.mock.calls.every(([frame]) => [42, 43, 44].includes(frame.at))).toBe(true)
    expect(snapshot.mock.calls.every((call) => call[0] === 480)).toBe(true)
  })

  it('never holds a command for its picture, and takes none while the preview is not on screen', async () => {
    const s = new WorkspaceStore(path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-browser-preview-')), 'data'))
    s.addNode(terminal())
    s.addNode(browser())
    const snapshot = vi.fn(() => new Promise<string | null>(() => undefined))
    const inst = {
      evaluate: vi.fn(() => Promise.resolve('text')),
      snapshot,
      beginAgentViewportActivity: vi.fn(() => Promise.resolve(vi.fn())),
      pageInfo: vi.fn(() => Promise.resolve({ url: 'https://example.test', title: '', viewport: '720x560' }))
    } as unknown as HeadlessInstance
    let visible = false
    const send = vi.fn()
    const e = new HeadlessBrowserCommandEngine({
      store: s,
      manager: { syncNode: vi.fn(() => Promise.resolve(inst)) } as unknown as HeadlessBrowserManager,
      addNode: (node) => s.addNode(node),
      updateNode: (id, patch) => s.updateNode(id, patch),
      connectNodes: (a, b) => void s.connectAcross(a, b),
      onUse: vi.fn(),
      preview: { visible: () => visible, send }
    })
    await expect(e.run(['text', 'Shared'], terminal().id)).resolves.toBe('text')
    expect(snapshot).not.toHaveBeenCalled()
    // A picture that never comes does not hold the command either.
    visible = true
    await expect(e.run(['text', 'Shared'], terminal().id)).resolves.toBe('text')
    await vi.waitFor(() => expect(snapshot).toHaveBeenCalledTimes(1))
    expect(send).not.toHaveBeenCalled()
  })
})

// What a read cuts, it says. An agent handed the first 20,000 characters of a longer page took
// them for the page; the board read as JSON came back broken in its middle with nothing to tell why.
describe('a read of a page that is cut says what it cut', () => {
  const read = (command: 'text' | 'html', words: string): Promise<string> => {
    const s = new WorkspaceStore(path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-browser-cut-')), 'data'))
    s.addNode(terminal())
    s.addNode(browser())
    // The script is run as the page runs it, on a page that holds these words.
    const page = { querySelector: () => ({ innerText: words }), documentElement: { outerHTML: words } }
    const inst = {
      evaluate: vi.fn((script: string) => Promise.resolve(new Function('document', `return ${script}`)(page))),
      snapshot: vi.fn(() => Promise.resolve(null)),
      beginAgentViewportActivity: vi.fn(() => Promise.resolve(vi.fn())),
      pageInfo: vi.fn(() => Promise.resolve({ url: 'https://example.test', title: '', viewport: '720x560' }))
    } as unknown as HeadlessInstance
    const e = new HeadlessBrowserCommandEngine({
      store: s,
      manager: { syncNode: vi.fn(() => Promise.resolve(inst)) } as unknown as HeadlessBrowserManager,
      addNode: (node) => s.addNode(node),
      updateNode: (id, patch) => s.updateNode(id, patch),
      connectNodes: (a, b) => void s.connectAcross(a, b),
      onUse: vi.fn(),
      preview: { visible: () => false, send: vi.fn() }
    })
    return e.run([command, 'Shared'], terminal().id)
  }

  it.each([
    ['text', PAGE_TEXT_MAX],
    ['html', PAGE_HTML_MAX]
  ] as const)('%s: whole when it fits, and cut with how much there was', async (command, max) => {
    const fits = 'a'.repeat(max)
    await expect(read(command, fits)).resolves.toBe(fits)
    const long = 'a'.repeat(max) + 'Z'.repeat(345)
    const got = await read(command, long)
    expect(got.startsWith(fits + '\n[cut: the first ' + max + ' of ' + (max + 345) + ' characters. ')).toBe(true)
    expect(got.endsWith(']')).toBe(true)
    expect(got).not.toContain('Z')
  })
})
