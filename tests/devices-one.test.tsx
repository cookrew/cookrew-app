import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { deviceCaption } from '../src/renderer/src/zoom/machine-view'
import { cardStopScale } from '../src/renderer/src/zoom/zoom-camera'
import { cardStopCamera, layoutOf } from '../src/renderer/src/zoom/zoom-frame'
import { AgentCardPlate } from '../src/renderer/src/zoom/AgentCard'
import { DevicesCanvas, type CanvasMachine } from '../src/renderer/src/zoom/DevicesCanvas'
import { RelayGaugeLine } from '../src/renderer/src/zoom/RelayGaugeLine'
import type { AgentView, MachineView } from '../src/renderer/src/zoom/zoom-model'

/**
 * EVERY DEVICE AS THE DESKTOP'S "THIS DEVICE" (owner, 2026-11-28): on the
 * desktop and on the console, this machine and the account's others are one
 * frame with the same words under it, the same card from a face, and the same
 * presses.
 */

const src = (file: string): string => readFileSync(new URL(`../src/renderer/src/${file}`, import.meta.url), 'utf8')

describe('the words under a machine’s name, on every surface', () => {
  it('read: what it holds, as this machine’s says; its agents left out while not every workspace has said', () => {
    expect(deviceCaption({ workspaces: 8, agents: 104, online: true }, true)).toBe('8 workspaces · 104 agents')
    expect(deviceCaption({ workspaces: 1, agents: 1, online: true, os: 'linux' }, true)).toBe('1 workspace · 1 agent')
    expect(deviceCaption({ workspaces: 2, agents: null, online: true }, true)).toBe('2 workspaces')
  })

  it('not read: its platform and line, never the one thing to do its screen already says', () => {
    expect(deviceCaption({ workspaces: 0, agents: null, online: false, os: 'darwin' }, false)).toBe('Mac · offline')
    expect(deviceCaption({ workspaces: 3, agents: 9, online: true, os: 'linux' }, false)).toBe('Linux · online')
    expect(deviceCaption({ workspaces: 0, agents: null, online: true, os: null }, false)).toBe('online')
  })

  it('the desktop and the console both say it so: no caption of their own, no path word on the console', () => {
    expect(src('zoom/ZoomView.tsx')).not.toMatch(/function machineCaption/)
    expect(src('zoom/ZoomView.tsx').match(/deviceCaption\(/g)).toHaveLength(2)
    expect(src('console/ConsoleDevicesView.tsx')).toContain('deviceCaption(')
    expect(src('console/ConsoleDevicesView.tsx')).not.toContain('cd-path')
  })
})

describe('one frame for every machine', () => {
  it('the desktop draws this machine with the frame it draws the others with', () => {
    const view = src('zoom/ZoomView.tsx')
    expect(view).not.toContain('LocalMachine')
    expect(view).toMatch(/<MachineFrame\s+local\s/)
    expect(src('zoom/ZoomParts.tsx')).not.toContain('export function LocalMachine')
  })

  it('a press between the faces is the frame’s: the screen has no way in of its own', () => {
    expect(src('zoom/DevicesAgents.tsx')).not.toMatch(/className="da-scroll"[^>]*onClick/)
    expect(src('zoom/MachineFrame.tsx')).toMatch(/onClick=\{openable \? onOpen : undefined\}/)
  })
})

describe('the same card from a face, wherever the machine is', () => {
  const agent: AgentView = { id: 'a1', name: 'Gauge', preset: 'claude', orch: false, phase: 'done', unread: true, status: 'done', word: 'done', line: 'The relay holds.', browsers: 1, notes: 0, turn: null }
  const reply = { draft: '', setDraft: () => undefined, sent: null, send: async () => null }

  it('another machine’s card is this machine’s plate: its face for the full view, its name, its state, its box, no remove mark', () => {
    const html = renderToStaticMarkup(<AgentCardPlate agent={agent} items={[]} title={{ view: <span className="cr-name-text">Gauge</span>, hostProps: {} }} reply={reply} attach={false} onOpen={() => undefined} onItem={() => undefined} />)
    expect(html).toContain('class="ag-plate"')
    expect(html).toContain('aria-label="Open Gauge in full"')
    expect(html).toContain('cr-pet-card-name')
    expect(html).toContain('zv-st done')
    expect(html).toContain('zv-reply cr-pet-card-ask')
    expect(html).toContain('aria-label="Quick reply to Gauge"')
    expect(html).not.toContain('zv-del')
  })

  it('the pick card is drawn with the plate and this machine’s card classes; its old look is gone', () => {
    const card = src('zoom/RemotePickCard.tsx')
    expect(card).toContain('<AgentCardPlate')
    expect(card).toContain('cr-pet-card ag-ink ag-card zv-shelf-card zv-pick-card')
    expect(card).not.toContain('RemoteCardView')
    expect(card).not.toContain('zv-pick-open')
  })

  it('a floating card is the card stop’s size, wherever it floats', () => {
    const L = layoutOf({ agents: [], items: [], links: [], workspaces: ['w'], active: 'w' } as never, false)
    for (const [w, h, narrow] of [[1440, 900, false], [412, 915, true], [900, 500, false]] as const) {
      expect(cardStopScale(w, h, narrow)).toBeCloseTo(cardStopCamera(L, null, w, h, narrow).S, 6)
    }
  })
})

describe('the console’s Devices level, worked as the desktop’s devices stop', () => {
  const seated = (id: string, name: string, status: AgentView['status']): AgentView => ({ id, name, preset: 'claude', orch: false, phase: status === 'waiting' ? 'waiting' : 'quiet', status, word: status, line: '', browsers: 0, notes: 0, turn: null })
  const view: MachineView = {
    id: 'm1', name: 'Solis-Core', local: false, online: true, detail: 'live', os: 'linux', workspaces: [], agents: 2, waiting: 1,
    marks: [{ id: 'w1', name: 'My Workspace', presets: ['claude', 'claude'], agents: [seated('a1', 'Gauge', 'done'), seated('a2', 'Ledger', 'waiting')], waiting: true, waitingCount: 1, browsers: 0, notes: 0, deck: [] }]
  }
  const machine: CanvasMachine = { view, say: null, caption: '1 workspace · 2 agents', standing: 'live', openable: true }

  it('its faces are faces the keys stand on and a press pops, who waits first, as on the desktop', () => {
    const html = renderToStaticMarkup(<DevicesCanvas machines={[machine]} onEnter={() => undefined} />)
    expect(html).toContain('data-pick="m1|a2"')
    expect(html.indexOf('data-pick="m1|a2"')).toBeLessThan(html.indexOf('data-pick="m1|a1"'))
    expect(html).not.toContain('da-face still')
  })

  it('pops the desktop’s card through its own chunk, at the card stop’s size, and walks the agents by the keys', () => {
    const canvas = src('zoom/DevicesCanvas.tsx')
    expect(canvas).toContain("lazy(() => import('./DevicesPickCard'))")
    expect(canvas).toContain('useAgentKeys(')
    expect(canvas).toMatch(/samePick\(pickedNow\.current\?\.spot \?\? null, spot\)\) return openPicked\(spot\)/)
    expect(src('zoom/DevicesPickCard.tsx')).toContain('cardStopScale(')
  })

  it('inside a machine, another machine’s agent pressed twice opens in full there too', () => {
    expect(src('console/ConsoleMachine.tsx')).toContain('entry.full ? { full: true } : {}')
  })

  it('its gauges under each machine’s name, asked through the relay, waiting until the first answer', () => {
    const html = renderToStaticMarkup(<RelayGaugeLine machineId="m1" read={async () => null} />)
    expect(html).toContain('zv-gauge-line')
    expect(html).toContain('data-waiting')
    expect(src('console/ConsoleDevicesView.tsx')).toContain('gaugeOf, onEnter: enter')
  })
})
