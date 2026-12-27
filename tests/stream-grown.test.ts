// What a live viewer is sent after the first frame: what its turn gained. The
// frames in native/core/source/testdata/tail-grown.json are the contract: this
// file makes them from the turns beside them, and the Go client
// (tail_grown_test.go) puts the same turns back together from them.
//
// GROWN_WRITE=1 npx vitest run tests/stream-grown.test.ts writes the file anew.

import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { grownSince, sentTurn, type SentTurn } from '../src/shared/stream-grown'
import { lightBlock } from '../src/shared/stream-light'
import type { StreamBlock } from '../src/main/stream'

const FILE = path.join(__dirname, '../native/core/source/testdata/tail-grown.json')

const turn = (over: Partial<StreamBlock>): StreamBlock => ({
  id: 'u1', index: 7, ordinal: 7, prompt: 'Fix the build', reply: '', activity: [],
  startedAt: 1, endedAt: 1, compacted: false, file: 's.jsonl', sessionId: 's1', ...over
})
const call = (tool: string, args: string, result: string, at: number) => ({ tool, args, result, at })

/** One turn as an agent works on it, then a rewrite of its reply, then the next turn. */
const said = 'Looking 🙂.'
const TURNS: { block: StreamBlock; final: boolean; total: number }[] = [
  { block: turn({}), final: false, total: 7 },
  { block: turn({ thoughts: [{ at: 0, calls: 0, text: 'Red.\nWhy?' }], activity: [call('Bash', 'run the build', '', 0)], endedAt: 2 }), final: false, total: 7 },
  { block: turn({ thoughts: [{ at: 0, calls: 0, text: 'Red.\nWhy?' }], activity: [call('Bash', 'run the build', 'missing file', 0)], endedAt: 3, queued: ['and the tests'] }), final: false, total: 7 },
  { block: turn({ reply: said, thoughts: [{ at: 0, calls: 0, text: 'Red.\nWhy?' }], activity: [call('Bash', 'run the build', 'missing file', 0), call('Edit', 'src/a.ts', '', said.length)], endedAt: 4 }), final: false, total: 7 },
  { block: turn({ reply: `${said}\n\nFixed <it> & done.`, thoughts: [{ at: 0, calls: 0, text: 'Red.\nWhy?' }], activity: [call('Bash', 'run the build', 'missing file', 0), call('Edit', 'src/a.ts', 'ok', said.length)], endedAt: 5 }), final: true, total: 7 },
  { block: turn({ reply: 'Rewritten.', endedAt: 6 }), final: true, total: 7 },
  { block: turn({ id: 'u2', ordinal: 8, prompt: 'Next', reply: 'Yes.' }), final: true, total: 8 }
]

function framesOf(light: boolean): { event: string; data: unknown }[] {
  let sent: SentTurn | null = null
  return TURNS.map(({ block: whole, final, total }) => {
    const block = light ? lightBlock(whole) : whole
    const grown = sent === null ? null : grownSince(sent, block, { final, total })
    sent = grown?.sent ?? sentTurn(block)
    return grown === null
      ? { event: 'tail', data: { block, final, ordinal: whole.ordinal, total } }
      : { event: 'grown', data: grown.frame }
  })
}

const contract = () => JSON.parse(JSON.stringify({
  about: 'Written by tests/stream-grown.test.ts (GROWN_WRITE=1), read by tail_grown_test.go.',
  turns: TURNS, whole: framesOf(false), light: framesOf(true)
})) as { turns: unknown; whole: { event: string }[]; light: { event: string; data: Record<string, unknown> }[] }

describe('the live tail as what it gained', () => {
  it('is the frames the app reads', () => {
    if (process.env.GROWN_WRITE === '1') writeFileSync(FILE, `${JSON.stringify(contract(), null, 1)}\n`)
    expect(contract()).toEqual(JSON.parse(readFileSync(FILE, 'utf8')))
  })

  it('sends the turn whole once, and again for a rewrite and for the next turn', () => {
    for (const frames of [contract().whole, contract().light]) {
      expect(frames.map((frame) => frame.event)).toEqual(['tail', 'grown', 'grown', 'grown', 'grown', 'tail', 'tail'])
    }
  })

  it('sends the text the reply gained and nothing of what was sent', () => {
    const last = contract().light[4].data
    expect(last).toMatchObject({ reply: '\n\nFixed <it> & done.', final: true, set: { results: 2, endedAt: 5 } })
    expect(last.activity).toBeUndefined()
    expect(last.steps).toBeUndefined()
    expect(JSON.stringify(last)).not.toContain('Looking')
  })

  it('sends a turn whole when steps went away, a prompt changed or a thought was rewritten', () => {
    const { block } = TURNS[3]
    const tail = { final: false, total: 7 }
    const since = (next: StreamBlock) => grownSince(sentTurn(block), next, tail)
    expect(since(block)?.frame).toEqual({ id: 'u1', final: false, total: 7, holds: { reply: said.length, activity: 2, thoughts: 1 } })
    expect(since({ ...block, activity: block.activity.slice(1) })).toBeNull()
    expect(since({ ...block, prompt: 'Other' })).toBeNull()
    expect(since({ ...block, thoughts: [{ at: 0, calls: 0, text: 'Else.' }] })).toBeNull()
    // Half a character is not a text to append.
    expect(grownSince(sentTurn({ ...block, reply: '\ud83d' }), { ...block, reply: '🙂' }, tail)).toBeNull()
  })

  it('holds what was sent, though the block it came from is extended in place', () => {
    const block = turn({ activity: [call('Bash', 'a', '', 0)] })
    const sent = sentTurn(block)
    block.activity.push(call('Read', 'b', '', 0))
    block.activity[0].result = 'landed'
    expect(grownSince(sent, block, { final: false, total: 7 })?.frame).toMatchObject({
      activity: [{ tool: 'Read' }], steps: { 0: { result: 'landed' } }
    })
  })
})
