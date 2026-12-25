// AN AGENT'S HAND ON A MAC SCREEN BY ELEMENT (main/mac-ax.ts, screen-device.ts,
// pixel-instance.ts, use-commands.ts): the accessibility tree as refs, a ref
// pressed or filled without the pointer, combos with modifiers and the menu
// bar's word on them, and every door the pixel hand has stays shut the same way.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { BrowserInstance } from '../src/main/browser-instance'
import {
  AxError,
  EXIT_MENU_DISABLED,
  MAC_AX_SCRIPT,
  axActionName,
  formatAxTree,
  isElementRef,
  macAx,
  menuMask,
  parseKeyCombo,
  type AxActResult,
  type AxMenuHit,
  type AxOp,
  type AxRawTree,
  type MacAx
} from '../src/main/mac-ax'
import { MAC_INPUT_SCRIPT, macKeyCode, macKeyFlags, type MacOp, type MacScreens } from '../src/main/mac-bridge'
import { PixelInstance, type PixelDevice, type RemoteGate } from '../src/main/pixel-instance'
import { ScreenDevice, type ScreenDeps } from '../src/main/screen-device'
import { keyGesture, runUseCommand, sourcesText, type UseCommandContext } from '../src/main/use-commands'
import { commandRunsInMain } from '../src/main/browser-owner'
import { emptySourceList, readySourceList, type UseSource } from '../src/shared/use-sources'
import type { UseSignal } from '../src/shared/use-signal'
import { parseUseUrl } from '../src/shared/use-url'
import { browserVerbKind } from '../src/shared/cable-signal'

const TREE: AxRawTree = {
  title: 'Untitled',
  truncated: false,
  nodes: [
    { p: '', r: 'AXWindow', t: 'Untitled', b: [100, 50, 800, 600] },
    { p: '0', r: 'AXGroup', b: [100, 80, 800, 570] },
    { p: '0.0', r: 'AXButton', t: 'Save', b: [120, 90, 60, 24] },
    { p: '0.1', r: 'AXButton', d: 'Close', e: 0, b: [190, 90, 24, 24] },
    { p: '0.2', r: 'AXTextField', v: 'hello', f: 1, h: 'Name', b: [120, 130, 300, 22] },
    { p: '0.3', r: 'AXSecureTextField', t: 'Password', b: [120, 160, 300, 22] },
    { p: '0.4', r: 'AXStaticText', v: 'A label', b: [120, 200, 80, 16] },
    // Off the region the card shows: never listed.
    { p: '0.5', r: 'AXButton', t: 'Far away', b: [3000, 3000, 40, 20] },
    { p: '0.6', r: 'AXScrollArea', b: [100, 240, 800, 400] },
    { p: '0.6.0', r: 'AXSlider', v: 0.5, b: [130, 260, 200, 20] }
  ]
}

const REGION = { x: 100, y: 50, width: 800, height: 600 }

describe('formatAxTree', () => {
  it('lists what can be acted on or read, with refs in order, in the card’s own points', () => {
    const view = formatAxTree(TREE, { id: 42 }, REGION)
    expect(view.lines).toEqual([
      'e1    Button "Save"',
      'e2    Button "Close" [disabled]',
      'e3    TextField "Name" = "hello" [focused]',
      'e4    SecureTextField "Password"',
      'e5    StaticText "A label"',
      'e6    Slider = 0.5'
    ])
    expect(view.refs.get('e1')).toEqual({ windowId: 42, path: '0.0', role: 'AXButton', box: { x: 20, y: 40, width: 60, height: 24 }, label: 'Button "Save"' })
    expect(view.refs.get('e6')?.path).toBe('0.6.0')
    expect([...view.refs.values()].some((ref) => ref.label.includes('Far away'))).toBe(false)
  })

  it('a secure field shows no value even if one were sent, and the list stops at the cap with a count', () => {
    const leaky: AxRawTree = { ...TREE, nodes: [...TREE.nodes, { p: '0.7', r: 'AXSecureTextField', b: [120, 300, 10, 10] }] }
    expect(formatAxTree(leaky, { id: 1 }, REGION).lines.join('\n')).not.toMatch(/SecureTextField.*=/)
    const capped = formatAxTree(TREE, { id: 1 }, REGION, 2)
    expect(capped.lines).toHaveLength(2)
    expect(capped.more).toBe(4)
  })

  it('a roi narrows it: only what is inside, boxes clipped to it', () => {
    const view = formatAxTree(TREE, { id: 1 }, { x: 110, y: 120, width: 200, height: 60 })
    expect(view.lines.map((l) => l.trim().split(/\s+/)[1])).toEqual(['TextField', 'SecureTextField'])
    expect(view.refs.get('e1')?.box).toEqual({ x: 10, y: 10, width: 190, height: 22 })
  })

  it('a child indents under its nearest listed ancestor', () => {
    const tree: AxRawTree = {
      title: '', truncated: false,
      nodes: [
        { p: '0', r: 'AXGroup', t: 'Toolbar', b: [100, 50, 400, 40] },
        { p: '0.0', r: 'AXGroup', b: [100, 50, 400, 40] },
        { p: '0.0.0', r: 'AXButton', t: 'Back', b: [110, 55, 30, 30] }
      ]
    }
    expect(formatAxTree(tree, { id: 1 }, REGION).lines).toEqual(['e1    Group "Toolbar"', '  e2    Button "Back"'])
  })
})

describe('parseKeyCombo', () => {
  it('reads xdotool-style combos, glyphs, and the old key names', () => {
    expect(parseKeyCombo('cmd+s')).toEqual({ name: 's', mods: ['cmd'] })
    expect(parseKeyCombo('ctrl+shift+t')).toEqual({ name: 't', mods: ['ctrl', 'shift'] })
    expect(parseKeyCombo('Command+Option+Escape')).toEqual({ name: 'escape', mods: ['alt', 'cmd'] })
    expect(parseKeyCombo('⌘⇧Z')).toEqual({ name: 'z', mods: ['shift', 'cmd'] })
    expect(parseKeyCombo('Return')).toEqual({ name: 'return', mods: [] })
    expect(parseKeyCombo('Enter')).toEqual({ name: 'return', mods: [] })
    expect(parseKeyCombo('ArrowUp')).toEqual({ name: 'up', mods: [] })
    expect(parseKeyCombo('Backspace')).toEqual({ name: 'delete', mods: [] })
    expect(parseKeyCombo('F5')).toEqual({ name: 'f5', mods: [] })
    expect(parseKeyCombo('alt+Left')).toEqual({ name: 'left', mods: ['alt'] })
    expect(parseKeyCombo('cmd+-')).toEqual({ name: '-', mods: ['cmd'] })
  })
  it('refuses a key or a modifier it does not know, in words that list what it takes', () => {
    expect(() => parseKeyCombo('hyper+s')).toThrow(/'hyper' is not a modifier.*cmd\+s/)
    expect(() => parseKeyCombo('F13')).toThrow(/'F13' is not a key/)
    expect(() => parseKeyCombo('cmd+')).toThrow(/key takes/)
  })
  it('the menu bar’s modifier mask: ⌘ alone is 0, and 8 means no ⌘', () => {
    expect(menuMask(['cmd'])).toBe(0)
    expect(menuMask(['shift', 'cmd'])).toBe(1)
    expect(menuMask(['ctrl', 'alt', 'shift', 'cmd'])).toBe(7)
    expect(menuMask(['ctrl'])).toBe(12)
  })
  it('action words, refs', () => {
    expect(axActionName('Increment')).toBe('AXIncrement')
    expect(axActionName('AXShowMenu')).toBe('AXShowMenu')
    expect(isElementRef('e12')).toBe(true)
    expect(isElementRef('@e3')).toBe(true)
    expect(isElementRef('120')).toBe(false)
  })
})

describe('the Mac key codes and flags', () => {
  it('names every key a combo can say, and four modifier bits and nothing else', () => {
    for (const name of ['home', 'end', 'pageup', 'pagedown', 'forwarddelete', 'f1', 'f12', '-', '/', 'a', '0']) expect(macKeyCode(name)).not.toBeNull()
    expect(macKeyFlags(['cmd', 'shift'])).toBe(0x100000 | 0x20000)
    expect(macKeyFlags(['ctrl', 'alt'])).toBe(0x40000 | 0x80000)
    expect(macKeyFlags(['capslock'])).toBe(0)
    // The helper masks whatever it is sent to the same four bits.
    expect(MAC_INPUT_SCRIPT).toMatch(/op\.flags & MODIFIERS/)
  })
})

describe('MAC_AX_SCRIPT', () => {
  it('passes elements as void * (an id is merged by JXA’s wrapper cache) and asks about the lock before any op', () => {
    expect(MAC_AX_SCRIPT).toMatch(/AXUIElementCreateApplication', \['void \*'/)
    expect(MAC_AX_SCRIPT).toMatch(/CFArrayGetValueAtIndex', \['void \*'/)
    expect(MAC_AX_SCRIPT).not.toMatch(/AXUIElementCreateApplication', \['id'/)
    const run = MAC_AX_SCRIPT.slice(MAC_AX_SCRIPT.indexOf('function run('))
    expect(run.indexOf('locked()')).toBeLessThan(run.indexOf("case 'tree'"))
  })
  it('never reads a secure field’s value nor sets one', () => {
    expect(MAC_AX_SCRIPT).toMatch(/role !== 'AXSecureTextField' &&/)
    expect(MAC_AX_SCRIPT).toMatch(/if \(op\.role === 'AXSecureTextField'\) fail\('secure'/)
  })
  it('is valid JavaScript', () => {
    expect(() => new Function(MAC_AX_SCRIPT)).not.toThrow()
  })
})

describe('macAx', () => {
  it('sends one closed operation and reads the script’s refusal as an AxError with its code', async () => {
    const sent: AxOp[] = []
    const ax = macAx(async (op) => {
      sent.push(op)
      return op.op === 'menu' ? JSON.stringify({ found: true, enabled: false, title: 'Save' }) : JSON.stringify({ error: 'the screen is locked', code: 'locked' })
    })
    const win = { pid: 7, windowId: 42, bounds: { x: 0, y: 0, width: 10, height: 10 } }
    await expect(ax.tree(win)).rejects.toMatchObject({ name: 'AxError', code: 'locked' })
    expect(await ax.menu(7, 's', 0)).toEqual({ found: true, enabled: false, title: 'Save' })
    await expect(ax.act(win, { path: '0.1', role: 'AXButton' }, 'press')).rejects.toBeInstanceOf(AxError)
    expect(sent[2]).toEqual({ op: 'act', ...win, path: '0.1', role: 'AXButton', action: 'press' })
  })
})

// MARK: the device

const screens: MacScreens = {
  displays: [{ index: 1, id: 1, x: 0, y: 0, width: 1728, height: 1117 }],
  windows: [
    { id: 42, pid: 900, app: 'TextEdit', title: 'Untitled', x: 100, y: 50, width: 800, height: 600 },
    { id: 43, pid: 901, app: 'Safari', title: 'Docs', x: 950, y: 80, width: 700, height: 900 }
  ]
}

function gate(over: Partial<RemoteGate> = {}): RemoteGate {
  return {
    blocked: async () => null,
    inputRefusal: () => null,
    agentRefusal: () => null,
    mayDrive: () => true,
    cardControl: () => ({ switchOn: true, until: null, heldBy: null, awake: false, machine: 'darwin' }),
    admit: () => null,
    enter: () => () => undefined,
    ...over
  }
}

function fakeAx(over: Partial<MacAx> = {}) {
  const calls: unknown[][] = []
  const ax: MacAx = {
    tree: async (...args) => {
      calls.push(['tree', ...args])
      return TREE
    },
    act: async (...args): Promise<AxActResult> => {
      calls.push(['act', ...args])
      return { done: true, frame: [120, 90, 60, 24] }
    },
    menu: async (...args): Promise<AxMenuHit> => {
      calls.push(['menu', ...args])
      return { found: false }
    },
    ...over
  }
  return { ax, calls }
}

function bed(url: string, over: Partial<ScreenDeps> = {}) {
  const ops: MacOp[] = []
  const deps: ScreenDeps = {
    list: async () => screens,
    windowAlive: async () => null,
    capture: async () => undefined,
    read: async () => Buffer.from('raw'),
    remove: async () => undefined,
    encode: () => Buffer.from('jpeg'),
    remote: gate(),
    hand: () => ({ send: async (op: MacOp) => void ops.push(op) }) as never,
    tmp: '/tmp',
    ...over
  }
  return { device: new ScreenDevice(parseUseUrl(url)!, deps), ops }
}

describe('ScreenDevice · elements', () => {
  it('a window card lists its own window’s tree, in the window’s points', async () => {
    const { ax, calls } = fakeAx()
    const { device } = bed('window://TextEdit', { ax })
    const tree = await device.elements()
    expect(calls[0]).toEqual(['tree', { pid: 900, windowId: 42, bounds: { x: 100, y: 50, width: 800, height: 600 } }])
    expect(tree.header).toBe('TextEdit — Untitled')
    expect(tree.subject).toBe(42)
    expect(tree.refs.get('e1')?.box).toEqual({ x: 20, y: 40, width: 60, height: 24 })
  })

  it('a display card lists the front window on it, and says so', async () => {
    const { ax, calls } = fakeAx()
    const { device } = bed('screen://main', { ax })
    const tree = await device.elements()
    expect((calls[0][1] as { windowId: number }).windowId).toBe(42)
    expect(tree.header).toMatch(/the front window on this screen/)
    // A display's points start at the display's corner, not the window's.
    expect(tree.refs.get('e1')?.box).toEqual({ x: 120, y: 90, width: 60, height: 24 })
  })

  it('is behind the hand’s doors: the switch, Accessibility, and a blocked screen', async () => {
    const { ax, calls } = fakeAx()
    await expect(bed('window://TextEdit', { ax, remote: gate({ inputRefusal: () => 'Remote control of this Mac is off.' }) }).device.elements()).rejects.toThrow(
      'Remote control of this Mac is off.'
    )
    const locked = { id: 'locked', platform: 'darwin', then: null, detail: null, lastSeenAt: null, until: null, waiting: false, build: { settingsName: 'Cookrew', sourceBuild: false, restart: 'self', agents: 'keep' } } as const
    await expect(bed('window://TextEdit', { ax, remote: gate({ blocked: async () => locked }) }).device.elements()).rejects.toThrow()
    expect(calls).toHaveLength(0)
  })

  it('the reader’s codes become sentences an agent can act on', async () => {
    const { ax } = fakeAx({ tree: async () => Promise.reject(new AxError('nowindow', 'gone')) })
    await expect(bed('window://TextEdit', { ax }).device.elements()).rejects.toThrow(/'TextEdit' does not show this window to accessibility/)
  })
})

describe('ScreenDevice · acting on an element', () => {
  const ref = { windowId: 42, path: '0.0', role: 'AXButton', box: { x: 20, y: 40, width: 60, height: 24 }, label: 'Button "Save"' }

  it('presses through accessibility: no pointer op is sent', async () => {
    const { ax, calls } = fakeAx()
    const { device, ops } = bed('window://TextEdit', { ax })
    expect(await device.actOnElement(ref, { kind: 'click' })).toEqual({ how: 'accessibility' })
    expect(calls[0]).toEqual(['act', { pid: 900, windowId: 42, bounds: { x: 100, y: 50, width: 800, height: 600 } }, ref, 'press', {}])
    expect(ops).toEqual([])
  })

  it('a control with no press of its own is clicked at its middle, in global points, and says the pointer moved', async () => {
    const { ax } = fakeAx({ act: async () => ({ done: false, frame: [120, 90, 60, 24], actions: [] }) })
    const { device, ops } = bed('window://TextEdit', { ax })
    expect(await device.actOnElement(ref, { kind: 'click' })).toEqual({ how: 'pointer' })
    expect(ops).toEqual([{ op: 'click', x: 150, y: 102 }])
  })

  it('fill sets the value, and never into a password field', async () => {
    const { ax, calls } = fakeAx({ act: async (...args) => (calls.push(['act', ...args]), { done: true, frame: null, value: 'hi' }) })
    const { device } = bed('window://TextEdit', { ax })
    expect(await device.actOnElement({ ...ref, role: 'AXTextField' }, { kind: 'fill' }, 'hi')).toEqual({ how: 'accessibility', value: 'hi' })
    expect(calls[0][3]).toBe('set')
    expect(calls[0][4]).toEqual({ value: 'hi' })
    await expect(device.actOnElement({ ...ref, role: 'AXSecureTextField' }, { kind: 'fill' }, 'hunter2')).rejects.toThrow(/password.*handoff/)
    expect(calls).toHaveLength(1)
  })

  it('refused with the switch off, and when the window is not the one the refs came from', async () => {
    const { ax, calls } = fakeAx()
    await expect(bed('window://TextEdit', { ax, remote: gate({ inputRefusal: () => 'off' }) }).device.actOnElement(ref, { kind: 'click' })).rejects.toThrow('off')
    await expect(bed('window://Safari', { ax }).device.actOnElement(ref, { kind: 'click' })).rejects.toThrow(/has changed since the snapshot/)
    await expect(bed('screen://main', { ax }).device.actOnElement({ ...ref, windowId: 99 }, { kind: 'click' })).rejects.toThrow(/gone, minimised/)
    expect(calls).toHaveLength(0)
  })
})

describe('ScreenDevice · keys', () => {
  it('a combo carries its modifiers; ⌘ alone stays the op viewers have always sent', async () => {
    const { device, ops } = bed('screen://main')
    await device.perform({ method: 'input.key', params: { name: 'c', mods: 'cmd' } })
    await device.perform({ method: 'input.key', params: { name: 't', mods: 'ctrl+shift' } })
    await device.perform({ method: 'input.key', params: { name: 'f5' } })
    expect(ops).toEqual([
      { op: 'key', code: 8, cmd: true },
      { op: 'key', code: 17, flags: 0x40000 | 0x20000 },
      { op: 'key', code: 96 }
    ])
  })

  it('an agent’s ⌘ combo whose menu item is greyed out is not sent, with exit 3', async () => {
    const { ax, calls } = fakeAx({ menu: async (...args) => (calls.push(['menu', ...args]), { found: true, enabled: false, title: 'Save' }) })
    const { device, ops } = bed('screen://main', { ax })
    await device.open()
    const error = await device.perform({ method: 'input.key', params: { name: 's', mods: 'cmd', ask: 'menu' } }).catch((e: unknown) => e)
    expect(error).toMatchObject({ exitCode: EXIT_MENU_DISABLED, message: expect.stringMatching(/'Save' is disabled in TextEdit's menu/) })
    expect(calls[0]).toEqual(['menu', 900, 's', 0])
    expect(ops).toEqual([])
    // A viewer's chord never asks.
    await device.perform({ method: 'input.key', params: { name: 's', mods: 'cmd' } })
    expect(calls).toHaveLength(1)
    expect(ops).toHaveLength(1)
  })

  it('an enabled item, or a menu that cannot be read, lets the key go', async () => {
    const { ax } = fakeAx({ menu: async () => Promise.reject(new AxError('failed', 'x')) })
    const { device, ops } = bed('screen://main', { ax })
    await device.open()
    await device.perform({ method: 'input.key', params: { name: 's', mods: 'cmd', ask: 'menu' } })
    expect(ops).toEqual([{ op: 'key', code: 1, cmd: true }])
  })
})

// MARK: the instance

function rig(over: Partial<PixelDevice> = {}, gateOver: Partial<RemoteGate> = {}) {
  const acted: string[] = []
  const remote = gate(gateOver)
  const device: PixelDevice = {
    target: parseUseUrl('window://TextEdit')!,
    remote,
    open: async () => ({ width: 800, height: 600 }),
    capture: async () => ({ jpeg: 'frame', subject: 42 }),
    perform: async () => undefined,
    inputRefusal: () => remote.inputRefusal(),
    elements: async () => ({ header: 'TextEdit — Untitled', ...formatAxTree(TREE, { id: 42 }, REGION), truncated: false, subject: 42 }),
    actOnElement: async (ref, action) => {
      acted.push(`${action.kind} ${ref.path}`)
      return { how: 'accessibility' }
    },
    ...over
  }
  const instance = new PixelInstance({ url: 'window://TextEdit', device, schedule: () => () => undefined })
  return { instance, acted }
}

describe('PixelInstance · elements', () => {
  it('a snapshot needs a look first, and refs need a snapshot', async () => {
    const { instance, acted } = rig()
    await expect(instance.elements()).rejects.toThrow(/Take a screenshot first/)
    await instance.look()
    await expect(instance.actOnElement('e1', { kind: 'click' })).rejects.toThrow(/Take a snapshot first/)
    const tree = await instance.elements()
    expect(tree.lines[0]).toMatch(/e1 +Button "Save"/)
    const done = await instance.actOnElement('e1', { kind: 'click' })
    expect(done.ref.path).toBe('0.0')
    expect(acted).toEqual(['click 0.0'])
    await expect(instance.actOnElement('e99', { kind: 'click' })).rejects.toThrow(/No e99 in the latest snapshot: it has e1–e6/)
  })

  it('Stop and the switch refuse a ref as they refuse a tap', async () => {
    let refusal: string | null = null
    const { instance, acted } = rig({}, { agentRefusal: () => refusal })
    await instance.look()
    await instance.elements()
    refusal = 'Stopped at the Mac: someone there ended this session.'
    await expect(instance.actOnElement('e1', { kind: 'click' })).rejects.toThrow(/Stopped at the Mac/)
    await expect(instance.elements()).rejects.toThrow(/Stopped at the Mac/)
    expect(acted).toEqual([])
  })
})

// MARK: the commands

function card(instance: BrowserInstance, url = 'window://TextEdit') {
  const signals: UseSignal[] = []
  const ctx: UseCommandContext = {
    agent: 'agent-1',
    card: 'card-1',
    cardName: 'Editor',
    target: parseUseUrl(url),
    shotsDir: mkdtempSync(path.join(tmpdir(), 'use-shots-')),
    now: () => 42,
    emit: (s) => void signals.push(s)
  }
  return { ctx, signals }
}

describe('cookrew browser … by element', () => {
  it('snapshot on a Mac card prints the controls with refs, then the screenshot', async () => {
    const { instance } = rig()
    const { ctx } = card(instance as unknown as BrowserInstance)
    const out = await runUseCommand('snapshot', [], instance as unknown as BrowserInstance, ctx)
    expect(out.split('\n').slice(0, 3)).toEqual(['TextEdit — Untitled', 'e1    Button "Save"', 'e2    Button "Close" [disabled]'])
    expect(out).toMatch(/Refs hold until the next snapshot/)
    expect(out).toMatch(/\.jpg\nscreen: 800x600 points/)
  })

  it('a snapshot the controls cannot be read for is still a screenshot, with the reason', async () => {
    const { instance } = rig({}, { inputRefusal: () => 'Remote control of this Mac is off.' })
    const { ctx } = card(instance as unknown as BrowserInstance)
    const out = await runUseCommand('snapshot', [], instance as unknown as BrowserInstance, ctx)
    expect(out).toMatch(/^elements: not listed — Remote control of this Mac is off\./)
    expect(out).toMatch(/screen: 800x600 points/)
  })

  it('click eN presses it and the owner’s cursor lands on it, outlined and named', async () => {
    const { instance, acted } = rig()
    const { ctx, signals } = card(instance as unknown as BrowserInstance)
    await runUseCommand('snapshot', [], instance as unknown as BrowserInstance, ctx)
    expect(await runUseCommand('click', ['e1'], instance as unknown as BrowserInstance, ctx)).toBe(
      'Pressed e1 (Button "Save"), through accessibility — the pointer did not move'
    )
    expect(acted).toEqual(['click 0.0'])
    expect(signals.at(-1)).toMatchObject({ verb: 'click', point: { x: 50, y: 52 }, box: { x: 20, y: 40, width: 60, height: 24 }, label: 'Button "Save"' })
    // A point is still a point.
    await expect(runUseCommand('click', ['10', '10'], instance as unknown as BrowserInstance, ctx)).resolves.toMatch(/Tapped/)
  })

  it('fill, menu and action name their ref and what happened', async () => {
    const { instance, acted } = rig()
    const { ctx } = card(instance as unknown as BrowserInstance)
    await runUseCommand('snapshot', [], instance as unknown as BrowserInstance, ctx)
    expect(await runUseCommand('fill', ['e3', 'new name'], instance as unknown as BrowserInstance, ctx)).toBe('Set e3 (TextField "Name") to "new name", through accessibility')
    expect(await runUseCommand('menu', ['e1'], instance as unknown as BrowserInstance, ctx)).toMatch(/Opened the menu of e1/)
    expect(await runUseCommand('action', ['e6', 'Increment'], instance as unknown as BrowserInstance, ctx)).toBe('Did AXIncrement on e6 (Slider)')
    expect(acted).toEqual(['fill 0.2', 'menu 0.0', 'action 0.6.0'])
    await expect(runUseCommand('fill', ['e3'], instance as unknown as BrowserInstance, ctx)).rejects.toThrow(/Usage: cookrew browser fill "Editor" e3 TEXT/)
  })

  it('scroll over a ref wheels at that control’s middle; a ref not in the snapshot is refused', async () => {
    const acts: unknown[] = []
    const { instance } = rig({ perform: async (g) => void acts.push(g) })
    const { ctx, signals } = card(instance as unknown as BrowserInstance)
    await runUseCommand('snapshot', [], instance as unknown as BrowserInstance, ctx)
    expect(await runUseCommand('scroll', ['down', 'e6', '120'], instance as unknown as BrowserInstance, ctx)).toBe('Scrolled down 120 over e6 (Slider)')
    expect(acts.at(-1)).toEqual({ method: 'input.scroll', params: { x: 130, y: 220, dx: 0, dy: 120 } })
    expect(signals.at(-1)).toMatchObject({ verb: 'scroll', point: { x: 130, y: 220 }, label: 'Slider' })
    await expect(runUseCommand('scroll', ['down', 'e40'], instance as unknown as BrowserInstance, ctx)).rejects.toThrow(/No e40 in the latest snapshot/)
    // No ref: the middle, as always.
    await runUseCommand('scroll', ['up'], instance as unknown as BrowserInstance, ctx)
    expect(acts.at(-1)).toEqual({ method: 'input.scroll', params: { x: 400, y: 300, dx: 0, dy: -300 } })
  })

  it('a screen with no element list says to use tap instead', async () => {
    const instance = {
      viewport: { width: 400, height: 800 },
      act: async () => undefined,
      snapshot: async () => 'AAAA'
    } as unknown as BrowserInstance
    const { ctx } = card(instance, 'adb://default')
    await expect(runUseCommand('fill', ['e1', 'x'], instance, ctx)).rejects.toThrow(/use screenshot and tap X Y/)
    // Its snapshot is the screenshot it always was.
    expect(await runUseCommand('snapshot', [], instance, ctx)).toMatch(/^(\/|[A-Z]:\\).*\.jpg\nscreen:/)
  })

  it('menu and action are writes on the card, like click', () => {
    expect(browserVerbKind('menu')).toBe('write')
    expect(browserVerbKind('action')).toBe('write')
  })
})

describe('cookrew browser sources', () => {
  const row = (over: Partial<UseSource>): UseSource => ({ id: 'window:42', kind: 'window', title: 'Untitled', app: 'TextEdit', address: 'window://TextEdit?id=42', thumb: 'data:x', icon: null, width: 800, height: 600, ...over })

  it('lists displays and windows as the addresses create takes, and no pictures', () => {
    const text = sourcesText(
      readySourceList({
        screens: [row({ id: 'screen:main', kind: 'screen', title: 'Main display', app: null, address: 'screen://main', width: 1728, height: 1117 })],
        windows: [row({}), row({ id: 'window:43', title: 'Safari — Docs', app: 'Safari', address: 'window://Safari?id=43' })]
      })
    )
    expect(text).toMatch(/Screens:\n {2}screen:\/\/main +Main display — 1728x1117/)
    expect(text).toMatch(/window:\/\/TextEdit\?id=42 +Untitled \(TextEdit\) — 800x600/)
    // A title that already names its app is not followed by it again.
    expect(text).toMatch(/window:\/\/Safari\?id=43 +Safari — Docs — 800x600/)
    expect(text).not.toMatch(/data:/)
    expect(text).toMatch(/cookrew browser create <address>/)
  })

  it('a machine that cannot share says why', () => {
    expect(sourcesText(emptySourceList('unavailable', 'Screen Recording is off'))).toBe('No sources: Screen Recording is off')
    // The account's other computers are listed whatever this one's own screen says: a card of one is a way in there.
    expect(sourcesText(emptySourceList('unavailable', 'locked'), [{ id: 'ABCDEF12-0000', name: 'Linux box' }])).toContain('  screen://main?machine=abcdef12-0000 Linux box')
  })

  it('always runs in main, whatever engine the pages have', () => {
    expect(commandRunsInMain(['sources'], false, () => undefined)).toBe(true)
  })
})

describe('keyGesture', () => {
  const mac = { keyCombos: true }
  const other = { keyCombos: false }
  const computer = { target: parseUseUrl('screen://main') }
  const phone = { target: parseUseUrl('adb://default') }

  it('a Mac takes any combo, and asks the menu bar about one with modifiers', () => {
    expect(keyGesture('cmd+shift+t', mac, computer)).toEqual({ method: 'input.key', params: { name: 't', mods: 'shift+cmd', ask: 'menu' } })
    expect(keyGesture('PageDown', mac, computer)).toEqual({ method: 'input.key', params: { name: 'pagedown' } })
  })

  it('a Linux or Windows screen takes ctrl/cmd with a letter as the chord its hand knows, and refuses the rest instead of dropping a modifier', () => {
    expect(keyGesture('ctrl+c', other, computer)).toEqual({ method: 'input.key', params: { name: 'c', mods: 'cmd' } })
    expect(keyGesture('cmd+v', other, computer)).toEqual({ method: 'input.key', params: { name: 'v', mods: 'cmd' } })
    expect(keyGesture('Enter', other, computer)).toEqual({ method: 'input.key', params: { name: 'return' } })
    expect(() => keyGesture('ctrl+shift+t', other, computer)).toThrow(/not 'ctrl\+shift\+t'/)
    expect(() => keyGesture('Home', other, computer)).toThrow(/not 'Home'/)
  })

  it('a phone takes the named keys only, as before', () => {
    expect(keyGesture('Backspace', other, phone)).toEqual({ method: 'input.key', params: { name: 'delete' } })
    expect(() => keyGesture('ctrl+c', other, phone)).toThrow(/key takes Enter, Backspace/)
    expect(() => keyGesture('F13', other, phone)).toThrow(/key takes Enter, Backspace/)
  })
})
