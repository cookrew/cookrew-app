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
const run = (doc: Doc, ...ops: [string, string][]): Doc =>
  ops.reduce((d, [input, value]) => applyOp(d, { input, value }, T).doc, doc)
const line = (doc: Doc, id: string) => doc.lines.find((l) => l.id === id)

describe('an agent renamed on the sheet', () => {
  it('keeps what it holds, what it finished, and its kind', () => {
    const before = run(emptyDoc(), ['join', 'Fix the: orchestrator'], ['new', 'Fix the: A'], ['new', 'Fix the: B'], ['L2', 'Fix the: done b'], ['new', 'Pike: C'])
    const doc = renameAgent(before, 'Fix the', 'Board Sorter')
    expect(line(doc, 'L1')).toMatchObject({ claim: 'Board Sorter', status: 'doing' })
    expect(line(doc, 'L2')).toMatchObject({ claim: null, doneBy: 'Board Sorter', status: 'done' })
    expect(line(doc, 'L3')).toMatchObject({ claim: 'Pike' })
    expect(doc.roster).toEqual({ 'Board Sorter': { kind: 'orchestrator', lane: null } })
    expect(before.lines[0].claim).toBe('Fix the')
  })

  it('gets a finished line back under its new name when it is reopened', () => {
    const done = run(emptyDoc(), ['new', 'Fix the: A'], ['L1', 'Fix the: done a'], ['join', 'Quinn: coordinator test'])
    expect(line(run(renameAgent(done, 'Fix the', 'Remy'), ['L1', 'Quinn: reopen it fails']), 'L1')).toMatchObject({ claim: 'Remy', status: 'doing' })
  })

  it('compares names as the sheet holds them, and leaves a sheet it is not on alone', () => {
    const long = 'A name that is much longer than thirty-two characters'
    const doc = run(emptyDoc(), ['new', `${long.slice(0, 32)}: A`])
    expect(line(renameAgent(doc, long, 'Remy'), 'L1')?.claim).toBe('Remy')
    expect(renameAgent(doc, 'Nobody', 'Remy')).toBe(doc)
    expect(renameAgent(doc, long, long)).toBe(doc)
  })
})

describe('assign', () => {
  const split = run(emptyDoc(), ['join', 'Atlas: orchestrator'], ['new', 'Atlas: A'], ['L1', 'Atlas: sub one'])
  it('refuses a name no agent wears now, when the machine knows the names', () => {
    const { doc, result } = applyOp(split, { input: 'L2', value: 'Atlas: assign Old Name' }, T, () => ['Atlas', 'Remy'])
    expect(result).toMatchObject({ ok: false, code: 404 })
    expect(line(doc, 'L2')).toMatchObject({ claim: null, status: 'open' })
    expect(applyOp(split, { input: 'L2', value: 'Atlas: assign Remy' }, T, () => ['Atlas', 'Remy']).result.ok).toBe(true)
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
    const server = createLocalNoteServer({ data: mkdtempSync(path.join(tmpdir(), 'board-rename-')), agentIds: () => ({ Remy: 'id-1' }) })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    close = () => void server.close()
    const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/d/crew`
    const op = (input: string, value: string) => fetch(`${api}/op`, { method: 'POST', body: JSON.stringify({ input, value }) })
    await op('new', 'Fix the: A')
    server.renameAgent('crew', 'Fix the', 'Remy')
    const doc = (await (await fetch(api)).json()) as Doc
    expect(line(doc, 'L1')?.claim).toBe('Remy')
    expect((await fetch(`${api}/rename`, { method: 'POST', body: '{}' })).status).toBe(405)
  })
})
