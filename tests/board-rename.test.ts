// See postmortem/2026-12-25-work-held-by-a-name-nobody-wears.md.
import { mkdtempSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { applyOp, emptyDoc, renameAgent, type Doc } from '../note-site/board.mjs'
import { createLocalNoteServer } from '../note-site/server.mjs'
import { asBoardSpeaker, speakerNote } from '../src/main/board-speaker'

const T = 1_800_000_000_000
/** The crew by the names worn when the test runs its commands. */
const CREW = { 'Fix the': 'card-1', Pike: 'card-2', Quinn: 'card-3', Remy: 'card-4' }
const run = (doc: Doc, crew: Record<string, string>, ...ops: [string, string][]): Doc =>
  ops.reduce((d, [input, value]) => applyOp(d, { input, value }, T, crew).doc, doc)
const line = (doc: Doc, id: string) => doc.lines.find((l) => l.id === id)

describe('an agent renamed on the sheet', () => {
  it('keeps what it holds, what it finished, and its kind', () => {
    const before = run(emptyDoc(), CREW, ['join', 'Fix the: orchestrator'], ['new', 'Fix the: A'], ['new', 'Fix the: B'], ['L2', 'Fix the: done b'], ['new', 'Pike: C'])
    const doc = renameAgent(before, 'card-1', 'Fix the', 'Board Sorter')
    expect(line(doc, 'L1')).toMatchObject({ claim: 'Board Sorter', status: 'doing' })
    expect(line(doc, 'L2')).toMatchObject({ claim: null, doneBy: 'Board Sorter', status: 'done' })
    expect(line(doc, 'L3')).toMatchObject({ claim: 'Pike' })
    expect(doc.roster).toEqual({ 'Board Sorter': { kind: 'orchestrator', lane: null, id: 'card-1' } })
    expect(before.lines[0].claim).toBe('Fix the')
  })

  it('gets a finished line back under its new name when it is reopened, and again after that', () => {
    const done = run(emptyDoc(), CREW, ['new', 'Fix the: A'], ['L1', 'Fix the: done a'], ['join', 'Quinn: coordinator test'])
    const back = run(renameAgent(done, 'card-1', 'Fix the', 'Sorter'), CREW, ['L1', 'Quinn: reopen it fails'])
    expect(line(back, 'L1')).toMatchObject({ claim: 'Sorter', claimId: 'card-1', status: 'doing' })
    expect(line(renameAgent(back, 'card-1', 'Sorter', 'Board Sorter'), 'L1')).toMatchObject({ claim: 'Board Sorter', doneBy: 'Board Sorter' })
  })

  // "Agent (5)" was worn by ten agents: one rename would have taken 6 lines for review and 27 finished ones.
  it('takes nothing of an earlier agent that wore the same name, with an id or from before the sheet kept one', () => {
    const old = run(emptyDoc(), {}, ['join', 'Agent (5): orchestrator'], ['new', 'Agent (5): old, no id'], ['L1', 'Agent (5): review r'], ['new', 'Agent (5): old, done'], ['L2', 'Agent (5): done d'])
    const earlier = run(old, { 'Agent (5)': 'card-a' }, ['new', 'Agent (5): earlier'], ['L3', 'Agent (5): review r'], ['new', 'Agent (5): earlier, done'], ['L4', 'Agent (5): done d'])
    const now = run(earlier, { 'Agent (5)': 'card-b' }, ['new', 'Agent (5): mine'])
    const doc = renameAgent(now, 'card-b', 'Agent (5)', 'Board Sorter')
    expect(line(doc, 'L5')).toMatchObject({ claim: 'Board Sorter' })
    expect(doc.lines.slice(0, 4)).toEqual(now.lines.slice(0, 4))
    expect(doc.roster).toEqual(now.roster)
    // Its own turn's line, not the earlier agent's, is the one it takes over in its own words.
    const auto = applyOp(earlier, { input: 'new', value: 'Agent (5): the app’s words', via: 'cookrew' }, T, { 'Agent (5)': 'card-a' }).doc
    expect(run(auto, { 'Agent (5)': 'card-b' }, ['new', 'Agent (5): mine']).lines).toHaveLength(auto.lines.length + 1)
  })

  it('keeps the id with whoever holds or finished the line: assign, release, accept, claim', () => {
    const doc = run(emptyDoc(), CREW, ['join', 'Quinn: orchestrator'], ['new', 'Quinn: A'], ['L1', 'Quinn: sub one'], ['L2', 'Quinn: assign Remy'], ['L2', 'Remy: review r'], ['L2', 'Pike: accept'])
    expect(line(doc, 'L2')).toMatchObject({ claim: null, claimId: null, doneBy: 'Remy', doneById: 'card-4' })
    expect(line(run(doc, CREW, ['L1', 'Quinn: release'], ['L1', 'Pike: claim']), 'L1')).toMatchObject({ claim: 'Pike', claimId: 'card-2' })
    // A line held since before ids were kept gets one when its holder claims it again.
    expect(line(run(run(emptyDoc(), {}, ['new', 'Pike: A']), CREW, ['L1', 'Pike: claim']), 'L1')).toMatchObject({ claimId: 'card-2', status: 'doing' })
  })

  it('compares names as the sheet holds them, and leaves a sheet it is not on alone', () => {
    const long = 'A name that is much longer than thirty-two characters'
    const cut = long.slice(0, 32).trimEnd()
    const doc = run(emptyDoc(), { [cut]: 'card-9' }, ['new', `${cut}: A`])
    expect(line(renameAgent(doc, 'card-9', long, 'Remy'), 'L1')?.claim).toBe('Remy')
    expect(renameAgent(doc, 'card-9', 'Nobody', 'Remy')).toBe(doc)
    expect(renameAgent(doc, 'card-9', long, long)).toBe(doc)
  })
})

describe('assign', () => {
  const split = run(emptyDoc(), {}, ['join', 'Atlas: orchestrator'], ['new', 'Atlas: A'], ['L1', 'Atlas: sub one'])
  it('refuses a name no agent wears now, when the machine knows the names', () => {
    const { doc, result } = applyOp(split, { input: 'L2', value: 'Atlas: assign Old Name' }, T, { Atlas: 'a', Remy: 'r' })
    expect(result).toMatchObject({ ok: false, code: 404 })
    expect(line(doc, 'L2')).toMatchObject({ claim: null, status: 'open' })
    expect(applyOp(split, { input: 'L2', value: 'Atlas: assign Remy' }, T, { Atlas: 'a', Remy: 'r' }).result.ok).toBe(true)
    expect(applyOp(split, { input: 'L2', value: 'Atlas: assign Anyone' }, T).result.ok).toBe(true)
  })
})

describe('an agent that writes under the name it was started with', () => {
  it('is written under the name it wears now, on the board’s own inputs only', () => {
    expect(asBoardSpeaker(['fill', 'TODO', '#act-L3', 'Fix the: done a: b'], 'Board Sorter')).toEqual(['fill', 'TODO', '#act-L3', 'Board Sorter: done a: b'])
    expect(asBoardSpeaker(['fill', 'TODO', '#new', '修一下：写测试'], 'Remy')[3]).toBe('Remy: 写测试')
    for (const args of [['fill', 'TODO', '#save', 'x: y'], ['type', 'TODO', '#new', 'x: y'], ['fill', 'TODO', '#new', 'no name'], ['fill', 'TODO', '#new', 'Remy: y']]) {
      expect(asBoardSpeaker(args, 'Remy')).toEqual(args)
    }
    expect(speakerNote('Remy')).toContain('"Remy"')
  })
})

describe('the machine’s board server', () => {
  let close = (): void => undefined
  afterEach(() => close())

  it('moves an agent’s lines when the daemon says it was renamed, with no route for it', async () => {
    const server = createLocalNoteServer({ data: mkdtempSync(path.join(tmpdir(), 'board-rename-')), agentIds: () => ({ 'Fix the': 'id-1' }) })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    close = () => void server.close()
    const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/d/crew`
    const op = (input: string, value: string) => fetch(`${api}/op`, { method: 'POST', body: JSON.stringify({ input, value }) })
    await op('new', 'Fix the: A')
    server.renameAgent('crew', 'id-1', 'Fix the', 'Remy')
    const doc = (await (await fetch(api)).json()) as Doc
    expect(line(doc, 'L1')?.claim).toBe('Remy')
    expect((await fetch(`${api}/rename`, { method: 'POST', body: '{}' })).status).toBe(405)
  })
})
