import { mkdtempSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { BOARD_HOLDS_REFRESH_MS, BoardHolds, MEASURE_HOLDS, readMeasured, type BoardHoldsDeps } from '../src/main/board-holds'
import { isUseSignal, type UseSignal } from '../src/shared/use-signal'
import { createLocalNoteServer } from '../note-site/server.mjs'
// @ts-expect-error The CDP helpers are shared with the JS site screenshot scripts.
import { tab } from '../scripts/site-demo/cdp.mjs'

const row = (claim: string, y: number, label: string, child = false) => ({
  claim, label, child, line: label.split(' ')[0], box: { x: 10, y, width: 900, height: 40 }, point: { x: 400, y: y + 20 }
})

function harness(pages: Record<string, unknown>, names: Record<string, string> = { Atlas: 'term-atlas', Quinn: 'term-quinn' }) {
  const emitted: UseSignal[] = []
  let now = 1_000_000
  const deps: BoardHoldsDeps = {
    boards: () => Object.keys(pages).map((card) => ({ card, workspaceId: 'w1' })),
    measure: vi.fn((card: string) => (pages[card] === null ? null : Promise.resolve(pages[card]))),
    agentsOf: vi.fn(() => new Map(Object.entries(names))),
    emit: (signal) => emitted.push(signal),
    now: () => now
  }
  return { holds: new BoardHolds(deps), emitted, deps, later: (ms: number) => (now += ms) }
}

describe('the board’s holds, as hold signals', () => {
  it('says each holder once, on its Who cell and row, as a valid use signal', async () => {
    const page = { viewport: { width: 1000, height: 800 }, holds: [row('Atlas', 100, 'L1 · Fix the login'), row('Quinn', 200, 'L2 · Write docs')] }
    const h = harness({ board: page })
    await h.holds.tick()
    expect(h.emitted.map((s) => [s.agent, s.verb, s.label, s.box?.y, s.point?.y])).toEqual([
      ['term-atlas', 'hold', 'L1 · Fix the login', 100, 120],
      ['term-quinn', 'hold', 'L2 · Write docs', 200, 220]
    ])
    expect(h.emitted.every((s) => isUseSignal(s) && s.card === 'board' && s.own === true)).toBe(true)
    expect(h.emitted.map((s) => s.line)).toEqual(['L1', 'L2'])
    // Nothing moved: nothing said, until the refresh says it all again.
    await h.holds.tick()
    expect(h.emitted).toHaveLength(2)
    h.later(BOARD_HOLDS_REFRESH_MS)
    await h.holds.tick()
    expect(h.emitted).toHaveLength(4)
  })

  it('names the workspace\u2019s agents once for a card, however many hold a line, and not at all when nobody does', async () => {
    const names = Object.fromEntries(Array.from({ length: 30 }, (_, n) => [`Agent ${n}`, `term-${n}`]))
    const pages: Record<string, unknown> = {
      board: { viewport: { width: 1000, height: 800 }, holds: Object.keys(names).map((name, n) => row(name, 40 * n, `L${n} \u00b7 work`)) }
    }
    const h = harness(pages, names)
    await h.holds.tick()
    expect(h.emitted).toHaveLength(30)
    expect(h.deps.agentsOf).toHaveBeenCalledTimes(1)
    pages.board = { viewport: { width: 1000, height: 800 }, holds: [] }
    await h.holds.tick()
    expect(h.deps.agentsOf).toHaveBeenCalledTimes(1)
    expect(h.emitted).toHaveLength(60)
  })

  it('says a moved line, and a line let go as a hold with no point', async () => {
    const pages: Record<string, unknown> = { board: { viewport: { width: 1000, height: 800 }, holds: [row('Atlas', 100, 'L1 · a'), row('Quinn', 200, 'L2 · b')] } }
    const h = harness(pages)
    await h.holds.tick()
    pages.board = { viewport: { width: 1000, height: 800 }, holds: [row('Atlas', 160, 'L1 · a')] }
    await h.holds.tick()
    const [moved, gone] = h.emitted.slice(2)
    expect([moved.agent, moved.box?.y]).toEqual(['term-atlas', 160])
    expect(gone).toMatchObject({ agent: 'term-quinn', verb: 'hold', point: null, box: null })
    expect(isUseSignal(gone)).toBe(true)
  })

  it('lets every hold go when the board’s page stops, or the card goes', async () => {
    const pages: Record<string, unknown> = { board: { viewport: { width: 1000, height: 800 }, holds: [row('Atlas', 100, 'L1 · a')] } }
    const h = harness(pages)
    await h.holds.tick()
    pages.board = null
    await h.holds.tick()
    expect(h.emitted.at(-1)).toMatchObject({ agent: 'term-atlas', point: null })
    pages.board = { viewport: { width: 1000, height: 800 }, holds: [row('Atlas', 100, 'L1 · a')] }
    await h.holds.tick()
    delete pages.board
    await h.holds.tick()
    expect(h.emitted.at(-1)).toMatchObject({ agent: 'term-atlas', point: null })
  })

  it('keeps one line per holder, the child before the top line, and none for a name it cannot place', async () => {
    const page = { viewport: { width: 1000, height: 800 }, holds: [row('Atlas', 100, 'L1 · top'), row('Atlas', 140, 'L2 · child', true), row('Stranger', 300, 'L9 · x')] }
    const h = harness({ board: page })
    await h.holds.tick()
    expect(h.emitted.map((s) => [s.agent, s.label])).toEqual([['term-atlas', 'L2 · child']])
  })

  it('keeps what it said when a read fails, and refuses what is not a measurement', async () => {
    expect(readMeasured(null)).toBeNull()
    expect(readMeasured({ viewport: { width: 10, height: 10 }, holds: [{ ...row('A', 1, 'x'), line: 'L1"]' }] })?.holds[0].line).toBeNull()
    expect(isUseSignal({ agent: 'a', card: 'c', use: 'browser', verb: 'hold', at: 1, point: null, viewport: null, line: 'L1"] *' })).toBe(false)
    expect(readMeasured({ viewport: { width: 0, height: 1 }, holds: [] })).toBeNull()
    expect(readMeasured({ viewport: { width: 10, height: 10 }, holds: [{ claim: 'A', label: 'x', box: { x: 0 } }] })?.holds).toEqual([])
    expect(readMeasured({ viewport: { width: 10, height: 10 }, holds: [row('A', 1, 'x'.repeat(90))] })?.holds[0].label).toHaveLength(60)
    const pages: Record<string, unknown> = { board: { viewport: { width: 1000, height: 800 }, holds: [row('Atlas', 100, 'L1 · a')] } }
    const h = harness(pages)
    await h.holds.tick()
    pages.board = 'not a page answer'
    await h.holds.tick()
    expect(h.emitted).toHaveLength(1)
  })
})

// The script against the board page itself, in a real Chrome (a fresh profile;
// NOTE_QA_CHROME_PORT as tests/note-browser.test.ts takes it).
const port = Number(process.env.NOTE_QA_CHROME_PORT)
it.skipIf(!port)('measures the claimed rows of the real board page', async () => {
  const server = createLocalNoteServer({ data: mkdtempSync(path.join(tmpdir(), 'board-holds-')) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const op = (input: string, value: string) => fetch(`${origin}/api/d/team/op`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input, value }) })
  const browser = await tab(port)
  try {
    await op('new', 'Atlas: Fix the login')
    await op('new', 'Quinn: Write the docs')
    await op('L1', 'Atlas: sub Check the form')
    await op('L3', 'Atlas: claim')
    await op('new', 'Remy: Ship it')
    await op('L4', 'Remy: done shipped')
    await browser.size(1180, 760, { dsf: 1 })
    await browser.go(`${origin}/d/team`)
    await browser.until(`document.querySelector('#L4')`, 'board drawn')
    const measured = readMeasured(await browser.value(MEASURE_HOLDS))
    expect(measured?.viewport).toEqual({ width: 1180, height: 760 })
    expect(measured?.holds.map((h) => [h.claim, h.line, h.label, h.child])).toEqual([
      ['Atlas', 'L1', 'L1 · Fix the login', false],
      ['Atlas', 'L3', 'L3 · Check the form', true],
      ['Quinn', 'L2', 'L2 · Write the docs', false]
    ])
    for (const h of measured?.holds ?? []) {
      expect(h.point.y).toBeGreaterThan(h.box.y)
      expect(h.point.y).toBeLessThan(h.box.y + h.box.height)
    }
  } finally {
    await browser.close()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}, 60_000)
