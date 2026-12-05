import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { BAR_AND_PROMPT_ROOM, BAR_ROOM, DevicesCanvas, canvasOf, type CanvasMachine, type CanvasPromptPlace } from '../src/renderer/src/zoom/DevicesCanvas'
import { canvasInbox, inboxPage } from '../src/renderer/src/zoom/DevicesCanvas'
import { newAgentCall, presetNamesOf } from '../src/renderer/src/new-agent-call'
import { createRelayMachines, pageMachineCall, type RelayMachineDeps } from '../src/renderer/src/relay-machine-call'
import { remoteMachineCall } from '../src/shared/remote-machine-calls'
import { askCanvasPick, listenCanvasPick } from '../src/renderer/src/zoom/agent-keys'
import { madeLine, nameTwice, promptSpots, spotOf } from '../src/renderer/src/console/ConsolePrompt'
import type { AgentView, MachineView } from '../src/renderer/src/zoom/zoom-model'
import type { InkStatus } from '../src/renderer/src/zoom/ink-status'

/**
 * THE CONSOLE'S DEVICES WORKS AS THE DESKTOP'S (owner 2026-12-05, two screenshots
 * side by side): the bar's AGENTS group holds what needs you on every machine,
 * a face there pops its card and again opens it in full; the prompt's face ends
 * the bar and its box stands under it, "New agent in <workspace>…", making the
 * agent on that machine through the page's relay line; the header's search
 * stands on an agent as a press would.
 */

const agent = (id: string, name: string, status: InkStatus): AgentView => ({
  id,
  name,
  preset: 'Claude Code',
  orch: false,
  phase: status === 'waiting' ? 'waiting' : status === 'done' ? 'done' : status === 'working' ? 'working' : 'quiet',
  status,
  word: status,
  line: `${name} line`,
  browsers: 0,
  notes: 0,
  turn: null
}) as AgentView

const view = (id: string, name: string, marks: { id: string; name: string; agents: AgentView[] }[]): MachineView => ({
  id,
  name,
  local: false,
  online: true,
  detail: 'live',
  os: 'darwin',
  workspaces: [],
  agents: marks.reduce((n, m) => n + m.agents.length, 0),
  waiting: 0,
  marks: marks.map((m) => ({ id: m.id, name: m.name, presets: [], waiting: false, waitingCount: 0, browsers: 0, notes: 0, deck: [], agents: m.agents }))
})

const lit = (v: MachineView): CanvasMachine => ({ view: v, say: null, caption: '', standing: 'live', openable: true })

const MAC = '11111111-1111-4111-8111-111111111111'
const BOX = '22222222-2222-4222-8222-222222222222'
const mac = view(MAC, 'MacBook Pro', [
  { id: 'dev', name: 'Cookrew Dev', agents: [agent('a1', 'Ada', 'done'), agent('a2', 'Bo', 'working'), agent('a3', 'Cy', 'waiting')] },
  { id: 'goat', name: 'GOAT Team', agents: [agent('a4', 'Di', 'idle')] }
])
const box = view(BOX, 'Sandbox 1', [{ id: 'main', name: 'main', agents: [agent('b1', 'Eve', 'waiting')] }])

describe('the bar holds what needs you, on every machine', () => {
  it('waiting first, then a reply not read; working and resting agents are not in it', () => {
    const inbox = canvasInbox([mac, box].map((m) => ({ id: m.id, name: m.name, marks: m.marks })))
    expect(inbox.map((e) => [e.name, e.why])).toEqual([
      ['Cy', 'waiting'],
      ['Eve', 'waiting'],
      ['Ada', 'reply']
    ])
    expect(inbox[1]!.spot).toEqual({ machine: BOX, workspace: 'main', agent: 'b1' })
  })

  it('pages of five on a desktop, "+N" to the next and "–" back to the first', () => {
    expect(inboxPage(3, 5, 0)).toEqual({ start: 0, end: 3, more: null, next: 0 })
    expect(inboxPage(12, 5, 0)).toMatchObject({ start: 0, end: 5, more: '+7', next: 1 })
    expect(inboxPage(12, 5, 1)).toMatchObject({ start: 5, end: 10, more: '+2', next: 2 })
    expect(inboxPage(12, 5, 2)).toMatchObject({ start: 10, end: 12, more: '–', next: 0 })
  })

  it('draws the faces in the AGENTS group, each wearing its machine when there are two', () => {
    const html = renderToStaticMarkup(<DevicesCanvas machines={[lit(mac), lit(box)]} onEnter={() => undefined} />)
    const group = html.slice(html.indexOf('class="zv-group agents'))
    expect(group).toContain('aria-label="agents: 3 need you"')
    expect(group).toContain('aria-label="Cy, needs you, in Cookrew Dev on MacBook Pro"')
    expect(group).toContain('aria-label="Ada, replied, in Cookrew Dev on MacBook Pro"')
    expect(group.match(/class="zv-gf-mc"/g)).toHaveLength(3)
    expect(group.match(/class="zv-gf-dot"/g)).toHaveLength(2)
  })

  it('a shared sandbox and a machine that cannot be read hold nothing in it', () => {
    const shared: CanvasMachine = { ...lit(box), shared: true }
    const dark: CanvasMachine = { ...lit(view('33333333-3333-4333-8333-333333333333', 'Attic', [{ id: 'w', name: 'w', agents: [agent('z', 'Zed', 'waiting')] }])), say: 'Offline.' }
    const html = renderToStaticMarkup(<DevicesCanvas machines={[lit(mac), shared, dark]} onEnter={() => undefined} />)
    expect(html).not.toContain('Eve, needs you')
    expect(html).not.toContain('Zed, needs you')
    expect(html).toContain('aria-label="agents: 2 need you"')
  })
})

describe('the prompt under the bar', () => {
  it('the row keeps room for the bar and the box when the box is open', () => {
    const bar = canvasOf(2, false, 1440, 900)
    const both = canvasOf(2, false, 1440, 900, BAR_AND_PROMPT_ROOM)
    expect(BAR_AND_PROMPT_ROOM).toBeGreaterThan(BAR_ROOM)
    expect(both.s).toBeLessThanOrEqual(bar.s)
    expect(both.y + both.s * (both.at[0]!.y + both.frame.h / 2)).toBeLessThan(900 - BAR_AND_PROMPT_ROOM)
  })

  it('its face ends the bar, and the box is what the caller draws', () => {
    const asked: CanvasPromptPlace[] = []
    const html = renderToStaticMarkup(
      <DevicesCanvas
        machines={[lit(mac), lit(box)]}
        onEnter={() => undefined}
        prompt={(place) => {
          asked.push(place)
          return <div className="probe-box" />
        }}
      />
    )
    expect(html).toContain('class="zv-face-slot"')
    expect(html).toContain('class="dc-seed"')
    expect(html).toContain('data-prompt="true"')
    expect(html).toContain('probe-box')
    expect(asked[0]!.machines.map((m) => m.view.id)).toEqual([MAC, BOX])
    expect(asked[0]!.near).toBeNull()
  })

  it('no box and no face where nobody can make an agent', () => {
    const html = renderToStaticMarkup(<DevicesCanvas machines={[lit(mac)]} onEnter={() => undefined} />)
    expect(html).not.toContain('dc-seed')
    expect(html).not.toContain('data-prompt')
  })

  it('a new agent goes to the last agent stood on, else the first workspace drawn, else what was chosen', () => {
    const spots = promptSpots([lit(mac), lit(box)])
    expect(spots.map((s) => s.key)).toEqual([`${MAC}|dev`, `${MAC}|goat`, `${BOX}|main`])
    expect(spotOf(spots, null, null)?.workspaceName).toBe('Cookrew Dev')
    expect(spotOf(spots, null, { machine: BOX, workspace: 'main', agent: 'b1' })?.machineName).toBe('Sandbox 1')
    expect(spotOf(spots, `${MAC}|goat`, { machine: BOX, workspace: 'main', agent: 'b1' })?.workspaceName).toBe('GOAT Team')
    expect(spotOf([], null, null)).toBeNull()
  })

  it('says what the make did, in one line', () => {
    const spot = promptSpots([lit(mac)])[0]!
    expect(madeLine({ status: 200, body: { id: 'n1' } }, spot)).toEqual({ text: 'New agent started in Cookrew Dev on MacBook Pro.', bad: false })
    // Nothing answered: it may have started; never "try again", which could start a second one.
    expect(madeLine({ status: 0, body: null }, spot)).toEqual({ text: 'No answer from MacBook Pro: the agent may not have started. Look on its screen before sending again.', bad: true })
    expect(madeLine({ status: 400, body: { error: 'Unknown preset: Nope' } }, spot).text).toBe('MacBook Pro did not start it: Unknown preset: Nope')
  })
})

describe('the one call that makes the agent', () => {
  it('names the workspace as the seat, and carries a name, a harness and the first task only', () => {
    expect(newAgentCall('dev', { name: 'Fix the bar', preset: 'Claude Code', prompt: '  fix the bar  ' })).toEqual({
      route: 'api/terminals?seat=dev',
      body: { name: 'Fix the bar', preset: 'Claude Code', prompt: 'fix the bar', autoName: true, orch: false, position: { x: 0, y: 0 } }
    })
  })

  it('is no call at all for a workspace id that is not one, or nothing to do', () => {
    expect(newAgentCall('../api/secrets', { name: 'x', preset: 'Claude Code', prompt: 'hi' })).toBeNull()
    expect(newAgentCall('dev&x=1', { name: 'x', preset: 'Claude Code', prompt: 'hi' })).toBeNull()
    expect(newAgentCall('dev', { name: 'x', preset: 'Claude Code', prompt: '   ' })).toBeNull()
    expect(newAgentCall('dev', { name: 'x', preset: '', prompt: 'hi' })).toBeNull()
    expect(newAgentCall('dev', { name: 'x', preset: 'Claude Code', prompt: 'a'.repeat(16_001) })).toBeNull()
  })

  it('reads the harness names off the preset list, once each', () => {
    expect(presetNamesOf([{ name: 'Claude Code', command: 'claude' }, { name: 'Codex', command: 'codex' }, { name: 'Claude Code' }, { nope: 1 }, 'x'])).toEqual(['Claude Code', 'Codex'])
    expect(presetNamesOf({ error: 'no' })).toEqual([])
  })

  const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const relay = () => {
    const calls: { url: string; init: RequestInit }[] = []
    const deps: RelayMachineDeps = {
      machineBase: (id) => `https://api.cookrew.dev/api/m/${id}`,
      relayHeaders: () => ({ 'x-cookrew-session': 's' }),
      fetch: vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, init })
        return url.endsWith('api/presets') ? json(200, [{ name: 'Claude Code', command: 'claude' }, { name: 'Shell', command: 'zsh' }]) : json(200, { id: 'n1' })
      }),
      tokens: { read: () => 'key', write: () => undefined, drop: () => undefined },
      enter: vi.fn()
    }
    return { calls, machines: createRelayMachines(deps) }
  }

  it('goes to that machine on the relay with its own key, and to no other address', async () => {
    const r = relay()
    const answer = await r.machines.newAgent(MAC, 'dev', { name: 'Fix', preset: 'Claude Code', prompt: 'fix it' })
    expect(answer.status).toBe(200)
    expect(r.calls).toHaveLength(1)
    expect(r.calls[0]!.url).toBe(`https://api.cookrew.dev/api/m/${MAC}/api/terminals?seat=dev`)
    expect(r.calls[0]!.init.method).toBe('POST')
    expect(JSON.parse(String(r.calls[0]!.init.body))).toMatchObject({ preset: 'Claude Code', prompt: 'fix it', autoName: true })
    expect(await r.machines.newAgent(MAC, 'dev/../x', { name: 'Fix', preset: 'Claude Code', prompt: 'fix it' })).toEqual({ status: 0, body: null })
    expect(r.calls).toHaveLength(1)
  })

  it('reads its presets', async () => {
    const r = relay()
    expect(await r.machines.presetsOf(MAC)).toEqual(['Claude Code', 'Shell'])
    expect(r.calls[0]!.url).toBe(`https://api.cookrew.dev/api/m/${MAC}/api/presets`)
  })

  it('the machine-to-machine list is not widened by it', async () => {
    const r = relay()
    expect(await r.machines.call(MAC, 'POST', 'api/terminals?seat=dev', { name: 'x' })).toEqual({ status: 0, body: null })
    expect(await r.machines.call(MAC, 'GET', 'api/presets')).toEqual({ status: 0, body: null })
    expect(r.calls).toHaveLength(0)
  })
})

describe('the box asks a machine for its presets once a minute at most', () => {
  it('kept for a minute, asked again after; an empty answer is not kept', async () => {
    const { presetsOf } = await import('../src/renderer/src/console/ConsolePrompt')
    const asked: string[] = []
    const ask = async (id: string): Promise<string[]> => {
      asked.push(id)
      return id === 'silent' ? [] : ['Claude Code']
    }
    expect(await presetsOf('m1', ask, 1_000)).toEqual(['Claude Code'])
    expect(await presetsOf('m1', ask, 30_000)).toEqual(['Claude Code'])
    expect(asked).toEqual(['m1'])
    await presetsOf('m1', ask, 62_000)
    expect(asked).toEqual(['m1', 'm1'])
    await presetsOf('silent', ask, 1_000)
    await presetsOf('silent', ask, 2_000)
    expect(asked.filter((id) => id === 'silent')).toHaveLength(2)
  })
})

describe('review round (2026-12-05)', () => {
  it("the owner's Share sheet reads its sandbox's room cards and sets their grants on the page's line only", () => {
    expect(pageMachineCall('GET', 'api/room/cards')).toMatchObject({ method: 'GET', route: 'api/room/cards' })
    expect(pageMachineCall('POST', 'api/room/cards/card_1/grants')).toMatchObject({ method: 'POST' })
    expect(pageMachineCall('POST', 'api/room/cards/../x/grants')).toBeNull()
    expect(pageMachineCall('GET', 'api/room/cards?all=1')).toBeNull()
    expect(pageMachineCall('DELETE', 'api/room/cards')).toBeNull()
    // The machines' own list is not widened.
    expect(remoteMachineCall('GET', 'api/room/cards')).toBeNull()
    expect(remoteMachineCall('POST', 'api/room/cards/card_1/grants')).toBeNull()
    // And still takes what it took.
    expect(pageMachineCall('GET', 'api/room')).toMatchObject({ route: 'api/room' })
  })

  it('a pick the canvas does not stand on says so, so the search goes in instead', () => {
    const stop = listenCanvasPick((spot) => spot.agent === 'drawn')
    expect(askCanvasPick({ machine: MAC, workspace: 'dev', agent: 'drawn' })).toBe(true)
    expect(askCanvasPick({ machine: MAC, workspace: 'dev', agent: 'elsewhere' })).toBe(false)
    stop()
    expect(askCanvasPick({ machine: MAC, workspace: 'dev', agent: 'drawn' })).toBe(false)
  })

  it('a workspace name on two machines is named with its machine', () => {
    const twin = view(BOX, 'Sandbox 1', [{ id: 'dev2', name: 'Cookrew Dev', agents: [] }])
    const spots = promptSpots([lit(mac), lit(twin)])
    expect(nameTwice(spots, spots[0]!)).toBe(true)
    expect(nameTwice(spots, spots[1]!)).toBe(false)
  })
})
