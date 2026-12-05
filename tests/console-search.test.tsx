import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConsoleMachine } from '../src/renderer/src/console/console-devices'
import { matchRows, pickRow, searchRowsOf, stepActive, waitingOf, workingOf, type SearchRow } from '../src/renderer/src/console/console-search'
import { MoreMenu, SearchList } from '../src/renderer/src/console/ConsoleHeaderTools'
import { TopBar } from '../src/renderer/src/console/ConsoleDevicesView'
import { askCanvasPick, listenCanvasPick } from '../src/renderer/src/zoom/agent-keys'
import type { AgentView, MachineView, MarkView } from '../src/renderer/src/zoom/zoom-model'
import type { InkStatus } from '../src/renderer/src/zoom/ink-status'

/**
 * THE CONSOLE'S BAR WORKS AS THE DESKTOP'S (owner 2026-12-05): a search over
 * every machine it can read, `/` to it, ↑↓ Enter Esc, a pick that pops the
 * agent's card on the canvas; and ⋯ with the desktop's rows a page can work.
 */

const agent = (id: string, name: string, status: InkStatus, line = ''): AgentView =>
  ({ id, name, preset: 'claude', orch: false, phase: 'idle', status, word: status, line, browsers: 0, notes: 0, turn: null }) as unknown as AgentView

const mark = (id: string, name: string, agents: AgentView[], deck: MarkView['deck'] = []): MarkView => ({
  id,
  name,
  presets: [],
  waiting: false,
  waitingCount: 0,
  browsers: null,
  notes: null,
  deck,
  agents
})

const machine = (id: string, name: string, marks: MarkView[], over: Partial<ConsoleMachine> = {}): ConsoleMachine => {
  const view: MachineView = { id, name, local: false, online: true, detail: 'live', workspaces: [], marks, agents: null, waiting: null }
  return { id, name, os: 'mac', online: true, lastSeenAt: null, standing: 'live', say: null, workspaces: [], counts: null, view, ...over } as ConsoleMachine
}

const MAC = machine('m-mac', 'MacBook Pro', [
  mark('ws-dev', 'Cookrew Dev', [agent('a1', 'Builder', 'idle', 'wrote the tests'), agent('a2', 'Reviewer', 'waiting', 'Allow edit?'), agent('a3', 'Scout', 'working')], [
    { id: 'b1', kind: 'browser', title: 'Docs', host: 'docs.example', tint: '', initial: 'D', line: '', owners: [] }
  ])
])
const SANDBOX = machine('m-sbx', 'Sandbox 1', [mark('ws-main', 'main', [agent('a9', 'Helper', 'done')])])
const LOCKED = machine('m-off', 'Old Mac', [mark('ws-x', 'Hidden', [agent('ax', 'Ghost', 'waiting')])], { standing: 'locked', say: 'Sign in at auth.cookrew.dev to see inside.' })

describe('what the search looks through', () => {
  const rows = searchRowsOf([MAC, SANDBOX, LOCKED])

  it('every lit machine’s agents, who waits on you first, then the browsers and notes its tiles show', () => {
    expect(rows.map((row) => row.name)).toEqual(['Reviewer', 'Scout', 'Helper', 'Builder', 'Docs'])
    expect(rows[0]).toMatchObject({ kind: 'agent', machine: 'm-mac', machineName: 'MacBook Pro', workspace: 'ws-dev', workspaceName: 'Cookrew Dev', agent: 'a2' })
    expect(rows[4]).toMatchObject({ kind: 'browser', item: 'b1', line: 'docs.example' })
  })

  it('never a machine whose screen is blank: what the canvas does not draw is not found', () => {
    expect(rows.some((row) => row.machine === 'm-off')).toBe(false)
  })

  it('narrows by every word, in name, line, workspace, machine or state', () => {
    expect(matchRows(rows, 'review').map((row) => row.name)).toEqual(['Reviewer'])
    expect(matchRows(rows, 'sandbox').map((row) => row.name)).toEqual(['Helper'])
    expect(matchRows(rows, 'dev tests').map((row) => row.name)).toEqual(['Builder'])
    expect(matchRows(rows, 'docs.example').map((row) => row.name)).toEqual(['Docs'])
    expect(matchRows(rows, 'nothing-like-this')).toEqual([])
    expect(matchRows(rows, '  ')).toHaveLength(rows.length)
  })

  it('counts who waits and who works, for the box’s badge and the ⋯ menu’s line', () => {
    expect(waitingOf(rows)).toBe(1)
    expect(workingOf(rows)).toEqual({ working: 1, total: 4 })
  })
})

describe('the keys and a pick', () => {
  afterEach(() => vi.restoreAllMocks())

  it('↑ and ↓ go round from either end; from nowhere, the first or the last', () => {
    expect(stepActive(-1, 3, 1)).toBe(0)
    expect(stepActive(-1, 3, -1)).toBe(2)
    expect(stepActive(2, 3, 1)).toBe(0)
    expect(stepActive(0, 3, -1)).toBe(2)
    expect(stepActive(0, 0, 1)).toBe(-1)
  })

  it('an agent picked stands on the canvas, its card popped (agent-keys.ts · askCanvasPick)', () => {
    const heard: unknown[] = []
    const stop = listenCanvasPick((spot) => heard.push(spot) > 0)
    const enter = vi.fn()
    const row = searchRowsOf([MAC])[0]
    pickRow(row, { askPick: askCanvasPick, enter })
    stop()
    expect(heard).toEqual([{ machine: 'm-mac', workspace: 'ws-dev', agent: 'a2' }])
    expect(enter).not.toHaveBeenCalled()
  })

  it('with no canvas drawn, the agent opens in its machine', () => {
    const enter = vi.fn()
    pickRow(searchRowsOf([MAC])[0], { askPick: askCanvasPick, enter })
    expect(enter).toHaveBeenCalledWith('m-mac', 'ws-dev', 'agents', 'a2')
  })

  it('a browser or note goes to its workspace’s artifacts there', () => {
    const enter = vi.fn()
    const askPick = vi.fn(() => true)
    const browser = searchRowsOf([MAC]).find((row) => row.kind === 'browser') as SearchRow
    pickRow(browser, { askPick, enter })
    expect(askPick).not.toHaveBeenCalled()
    expect(enter).toHaveBeenCalledWith('m-mac', 'ws-dev', 'items')
  })
})

describe('the drop and the menu, drawn', () => {
  it('a row per find, the one the keys stand on selected, an option of a listbox', () => {
    const rows = searchRowsOf([MAC])
    const html = renderToStaticMarkup(createElement(SearchList, { rows, total: rows.length, empty: false, active: 1, onActive: () => undefined, onPick: () => undefined }))
    expect(html).toContain('role="listbox"')
    expect(html.match(/role="option"/g)).toHaveLength(rows.length)
    expect(html).toMatch(/id="cd-find-1"[^>]*aria-selected="true"/)
    expect(html).toContain('waiting · Cookrew Dev · MacBook Pro')
  })

  it('says why there is nothing', () => {
    const none = (empty: boolean): string => renderToStaticMarkup(createElement(SearchList, { rows: [], total: 0, empty, active: -1, onActive: () => undefined, onPick: () => undefined }))
    expect(none(false)).toContain('Nothing matches.')
    expect(none(true)).toContain('No machine can be read yet.')
  })

  it('⋯ holds the desktop’s rows a page can work, and none of a machine’s', () => {
    const html = renderToStaticMarkup(
      createElement(MoreMenu, {
        working: 2,
        total: 9,
        accountHref: 'https://auth.example/account',
        skinName: 'Ink',
        light: 'hover',
        fullscreen: null,
        onSkin: () => undefined,
        onLight: () => undefined,
        onFullscreen: () => undefined,
        onRefresh: () => undefined,
        onClose: () => undefined
      })
    )
    expect(html).toContain('2/9 working')
    expect(html).toContain('href="https://auth.example/account"')
    for (const row of ['Account &amp; security', 'Skin: Ink…', 'Agent light: Hover only', 'Refresh']) expect(html).toContain(row)
    expect(html).not.toContain('Full screen')
    for (const machineRow of ['Activity', 'Workspaces…', 'Routing', 'Launch settings', 'Connection']) expect(html).not.toContain(machineRow)
  })

  it('full screen is offered where the page can take it', () => {
    const html = renderToStaticMarkup(
      createElement(MoreMenu, { working: 0, total: 0, accountHref: '#', skinName: 'Ink', light: 'every', fullscreen: false, onSkin: () => undefined, onLight: () => undefined, onFullscreen: () => undefined, onRefresh: () => undefined, onClose: () => undefined })
    )
    expect(html).toContain('Full screen')
    expect(html).toContain('Agent light: Every agent')
  })
})

describe('the bar holds them in the desktop’s order', () => {
  it('search, the account, ⋯ (native/app/header.go)', () => {
    const html = renderToStaticMarkup(
      createElement(TopBar, { username: 'acceptance', accountHref: '#', onSignOut: () => undefined, tools: { machines: [MAC], onEnter: () => undefined, onRefresh: () => undefined } })
    )
    const search = html.indexOf('cr-board-search')
    const avatar = html.indexOf('cd-acct-btn')
    const more = html.indexOf('cr-more-btn')
    expect(search).toBeGreaterThan(-1)
    expect(avatar).toBeGreaterThan(search)
    expect(more).toBeGreaterThan(avatar)
  })

  it('the tools are a chunk of their own: the bar imports them lazily', () => {
    const view = readFileSync('src/renderer/src/console/ConsoleDevicesView.tsx', 'utf8')
    expect(view).not.toMatch(/^import[^\n]*ConsoleHeaderTools/m)
    expect(view).toContain("import('./ConsoleHeaderTools')")
  })
})
