import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConsoleMachine } from '../src/renderer/src/console/console-devices'
import { matchRows, pickRow, searchRowsOf, stepActive, waitingOf, workingOf, type SearchRow } from '../src/renderer/src/console/console-search'
import { MoreMenu, SearchList } from '../src/renderer/src/console/ConsoleHeaderTools'
import { TopBar } from '../src/renderer/src/console/ConsoleDevicesView'
import type { AgentView, MachineView, MarkView } from '../src/renderer/src/zoom/zoom-model'
import type { InkStatus } from '../src/renderer/src/zoom/ink-status'

/**
 * THE CONSOLE'S BAR WORKS AS THE DESKTOP'S (owner 2026-12-05): a search over
 * every machine it can read, `/` to it, ↑↓ Enter Esc, and a drop that is the
 * DESKTOP'S BOARD PANEL, not a second list of its own: BOARD's title, the kind
 * chips and grouped heads, and a row per find drawn as the board draws one (its
 * status rail, the harness face its preset names, the workspace chip and the
 * machine it lives on). A pick goes to that exact agent or artifact — the
 * console does not float the agent's card over the canvas. ⋯ still holds the
 * desktop's rows a page can work.
 *
 * The drop's contract (ConsoleHeaderTools.tsx · SearchList):
 *   rows      every row the query matched (the panel groups and caps)
 *   searching whether a query is on: groups + kind chips only then
 *   kind      'all' (default) or one of agent/browser/note, already chosen
 *   active    the visible row the keys stand on (data-active="true")
 *   onKind    a kind chip's press; onPick hands a row back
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
    { id: 'b1', kind: 'browser', title: 'Docs', host: 'docs.example', tint: '', initial: 'D', line: '', owners: [] },
    { id: 'n1', kind: 'note', title: 'Kickoff', host: '', tint: '', initial: 'K', line: 'Steps to ship', owners: [] }
  ])
])
const SANDBOX = machine('m-sbx', 'Sandbox 1', [mark('ws-main', 'main', [agent('a9', 'Helper', 'done')])])
const LOCKED = machine('m-off', 'Old Mac', [mark('ws-x', 'Hidden', [agent('ax', 'Ghost', 'waiting')])], { standing: 'locked', say: 'Sign in at auth.cookrew.dev to see inside.' })

describe('what the search looks through', () => {
  const rows = searchRowsOf([MAC, SANDBOX, LOCKED])

  it('every lit machine’s agents, who waits on you first, then the browsers and notes its tiles show', () => {
    expect(rows.map((row) => row.name)).toEqual(['Reviewer', 'Scout', 'Helper', 'Builder', 'Docs', 'Kickoff'])
    expect(rows[0]).toMatchObject({ kind: 'agent', machine: 'm-mac', machineName: 'MacBook Pro', workspace: 'ws-dev', workspaceName: 'Cookrew Dev', agent: 'a2', preset: 'claude' })
    expect(rows[4]).toMatchObject({ kind: 'browser', item: 'b1', line: 'docs.example' })
    expect(rows[5]).toMatchObject({ kind: 'note', item: 'n1', line: 'Steps to ship' })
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

  it('an agent picked opens there: that exact agent, no card floated over the canvas', () => {
    const enter = vi.fn()
    pickRow(searchRowsOf([MAC])[0], { enter })
    expect(enter).toHaveBeenCalledTimes(1)
    expect(enter).toHaveBeenCalledWith('m-mac', 'ws-dev', 'agents', 'a2')
  })

  it('a browser picked opens its exact artifact, not just its workspace', () => {
    const enter = vi.fn()
    const browser = searchRowsOf([MAC]).find((row) => row.kind === 'browser') as SearchRow
    pickRow(browser, { enter })
    expect(enter).toHaveBeenCalledTimes(1)
    const [machine, workspace, side, agent, item] = enter.mock.calls[0] as [string, string, string, string | null | undefined, string]
    expect({ machine, workspace, side, item }).toEqual({ machine: 'm-mac', workspace: 'ws-dev', side: 'items', item: 'b1' })
    expect(agent ?? null).toBeNull()
  })

  it('a note picked opens that note', () => {
    const enter = vi.fn()
    const note = searchRowsOf([MAC]).find((row) => row.kind === 'note') as SearchRow
    pickRow(note, { enter })
    const [machine, workspace, side, agent, item] = enter.mock.calls[0] as [string, string, string, string | null | undefined, string]
    expect({ machine, workspace, side, item }).toEqual({ machine: 'm-mac', workspace: 'ws-dev', side: 'items', item: 'n1' })
    expect(agent ?? null).toBeNull()
  })

  it('the console’s box no longer asks the canvas to pop a card', () => {
    const tools = readFileSync('src/renderer/src/console/ConsoleHeaderTools.tsx', 'utf8')
    expect(tools).not.toMatch(/askCanvasPick|askPick/)
    expect(tools).toMatch(/pickRow\([^)]*,\s*\{\s*enter\b/)
  })
})

/** The drop: BOARD's panel, as RosterPanel draws it in the popover (agent-roster.css). */
const drop = (props: { rows: readonly SearchRow[]; searching?: boolean; kind?: 'all' | 'agent' | 'browser' | 'note'; active?: number }): string =>
  renderToStaticMarkup(
    createElement(SearchList, {
      rows: props.rows,
      searching: props.searching,
      kind: props.kind,
      active: props.active,
      onKind: () => undefined,
      onPick: () => undefined
    })
  )

/** One row's markup, from its shared row class to the next one. */
const rowOf = (html: string, name: string): string => {
  const at = html.indexOf(`>${name}<`)
  expect(at, `a row named ${name}`).toBeGreaterThan(-1)
  const start = html.lastIndexOf('class="ags-row', at)
  expect(start, `${name} is a board row`).toBeGreaterThan(-1)
  const next = html.indexOf('class="ags-row', start + 1)
  return html.slice(start, next === -1 ? undefined : next)
}

describe('the drop, drawn as the board', () => {
  it('is the desktop’s panel: BOARD, what it found, and the kind chips', () => {
    const html = drop({ rows: searchRowsOf([MAC, SANDBOX]), searching: true })
    expect(html).toMatch(/class="[^"]*\broster-panel\b[^"]*"/)
    expect(html).toMatch(/class="[^"]*\bpopover\b[^"]*"/)
    expect(html).toContain('class="tf-title">BOARD<')
    expect(html).toContain('4 agents · 1 browser · 1 note')
    expect(html).toContain('role="tablist"')
    for (const label of ['All', 'agents', 'browsers', 'notes']) expect(html).toContain(`>${label}<`)
    expect(html).not.toContain('cd-find-dot')
  })

  it('groups a search by kind: agents, browsers, notes, each under its head and count', () => {
    const html = drop({ rows: searchRowsOf([MAC, SANDBOX]), searching: true })
    expect(html.match(/class="roster-kind-head"/g)).toHaveLength(3)
    const at = (word: string): number => html.indexOf(`>${word}<`)
    expect(at('agents')).toBeLessThan(at('browsers'))
    expect(at('browsers')).toBeLessThan(at('notes'))
    expect(html).toMatch(/class="roster-kind-head"[^>]*>[\s\S]{0,160}?<span>agents<\/span><span class="roster-kind-count">4<\/span>/)
    expect(html).toMatch(/class="roster-kind-head"[^>]*>[\s\S]{0,160}?<span>browsers<\/span><span class="roster-kind-count">1<\/span>/)
    expect(html).toMatch(/class="roster-kind-head"[^>]*>[\s\S]{0,160}?<span>notes<\/span><span class="roster-kind-count">1<\/span>/)
  })

  it('a kind chip shows that kind whole: no heads, no other kinds, that chip on', () => {
    const html = drop({ rows: searchRowsOf([MAC, SANDBOX]), searching: true, kind: 'browser' })
    expect(html).not.toContain('class="roster-kind-head"')
    expect(html).toContain('>Docs<')
    expect(html).not.toContain('>Reviewer<')
    expect(html).not.toContain('>Kickoff<')
    expect(html).toMatch(/class="roster-kind on"/)
    expect(html.match(/aria-selected="true"/g) ?? []).toHaveLength(1)
  })

  it('at rest it is the plain board: every row, no heads and no kind chips', () => {
    const html = drop({ rows: searchRowsOf([MAC]), searching: false })
    expect(html).not.toContain('class="roster-kind-head"')
    expect(html).not.toContain('role="tablist"')
    for (const name of ['Builder', 'Docs', 'Kickoff']) expect(html).toContain(`>${name}<`)
  })

  it('an agent row wears the board’s rail, harness face and preset, workspace chip and machine', () => {
    const html = drop({ rows: searchRowsOf([MAC]), searching: false })
    const reviewer = rowOf(html, 'Reviewer')
    expect(reviewer).toMatch(/class="[^"]*\bags-row\b[^"]*"/)
    expect(reviewer).toContain('data-phase="waiting"')
    expect(reviewer).toMatch(/class="(?:vi-avatar|ink-avatar) waiting/)
    // Its preset is what the face draws: Claude's maker mark, and its chip says so.
    expect(reviewer).toContain('ink-logo-art')
    expect(reviewer).toContain('class="cr-chip">claude</span>')
    expect(reviewer).toContain('class="cr-chip violet">Cookrew Dev</span>')
    expect(reviewer).toContain('MacBook Pro')
    expect(reviewer).toContain('Allow edit?')
  })

  it('a browser and a note are board rows too: the kind chip, the workspace chip, the machine', () => {
    const html = drop({ rows: searchRowsOf([MAC]), searching: false })
    const docs = rowOf(html, 'Docs')
    const note = rowOf(html, 'Kickoff')
    for (const [row, chip] of [[docs, 'BROWSER'], [note, 'NOTE']] as const) {
      expect(row).toMatch(/class="[^"]*\bags-row\b[^"]*\bags-element\b/)
      expect(row).toContain(`class="cr-chip">${chip}</span>`)
      expect(row).toContain('class="cr-chip violet">Cookrew Dev</span>')
      expect(row).toContain('MacBook Pro')
    }
    expect(docs).toContain('docs.example')
    expect(note).toContain('Steps to ship')
  })

  it('the row the keys stand on is the one marked active', () => {
    const html = drop({ rows: searchRowsOf([MAC]), active: 1 })
    expect(html.match(/data-active="true"/g) ?? []).toHaveLength(1)
    const at = html.indexOf('data-active="true"')
    const start = html.lastIndexOf('class="ags-row', at)
    const next = html.indexOf('class="ags-row', start + 1)
    const row = html.slice(start, next === -1 ? undefined : next)
    expect(row).toContain('>Scout<')
  })

  it('says what the board has when it has nothing', () => {
    expect(drop({ rows: [] })).toContain('No agents yet.')
    expect(drop({ rows: [], searching: true })).toMatch(/Nothing matches/)
  })
})

describe('the menu, drawn', () => {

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
