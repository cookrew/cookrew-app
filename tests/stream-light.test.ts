// A turn asked light keeps its words and the shape of its steps, and leaves out
// the words a fold hides. The pair in native/app/testdata/light-turn.json is the
// contract both sides are held to: this file makes the light one, the app reads it.

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { lightBlock } from '../src/shared/stream-light'
import type { TraceBlock } from '../src/shared/trace-blocks'
import type { StreamBlock } from '../src/main/stream'
import { lightOpening } from '../src/main/stream-opening-window'

const pair = JSON.parse(
  readFileSync(path.join(__dirname, '../native/app/testdata/light-turn.json'), 'utf8')
) as { whole: StreamBlock; light: unknown }

const turn = (over: Partial<TraceBlock>): TraceBlock => ({
  id: 'u1', index: 1, prompt: 'p', reply: '', activity: [], startedAt: 1, endedAt: 2, ...over
})

describe('a light block', () => {
  it('is the one the app reads, and leaves the block it came from as it was', () => {
    const before = JSON.stringify(pair.whole)
    expect(JSON.parse(JSON.stringify(lightBlock(pair.whole)))).toEqual(pair.light)
    expect(JSON.stringify(pair.whole)).toBe(before)
  })

  it('names no step once the turn has answered', () => {
    const light = lightBlock(turn({
      reply: 'Looking.\n\nDone.',
      activity: [{ tool: 'Bash', args: 'a', result: 'r', at: 8 }],
      thoughts: [{ at: 0, calls: 0, text: 'hm' }]
    }))
    expect(light).toMatchObject({ light: true, results: 1, activity: [{ tool: 'Bash', at: 8 }] })
    expect(JSON.stringify(light)).not.toMatch(/"args"|"text"|"result"/)
  })

  it('names the last step of a stretch that ends without words, before what you added', () => {
    const light = lightBlock(turn({
      reply: 'Done.',
      activity: [
        { tool: 'Read', args: 'one', result: '', at: 0 },
        { tool: 'Read', args: 'two', result: '', at: 0 },
        { tool: 'Read', args: 'three', result: '', at: 0 }
      ],
      added: [{ at: 0, calls: 2, thoughts: 0, text: 'and this' }]
    }))
    expect(light.activity.map((call) => call.args)).toEqual([undefined, 'two', undefined])
  })

  it('is the block itself when the turn took no step', () => {
    const plain = turn({ reply: 'Hello.' })
    expect(lightBlock(plain)).toBe(plain)
  })
})

describe('a light opening', () => {
  const tail = { block: pair.whole, final: true, ordinal: 1, total: 1 }

  it('sends the newest turn once', () => {
    const opening = lightOpening(tail, { blocks: [pair.whole], total: 1 })
    expect(opening.tail).toEqual({ block: null, final: true, ordinal: 1, total: 1, held: 'u1' })
    expect(opening.window?.blocks).toMatchObject([{ id: 'u1', light: true }])
  })

  it('sends it in the tail when the window has not got it', () => {
    const older = { ...pair.whole, id: 'u0' }
    const opening = lightOpening(tail, { blocks: [older], total: 1 })
    expect(opening.tail).toMatchObject({ block: { id: 'u1', light: true } })
    expect(opening.tail?.held).toBeUndefined()
    expect(lightOpening(tail, undefined).tail).toMatchObject({ block: { id: 'u1', light: true } })
    expect(lightOpening(null, undefined)).toEqual({ tail: null })
  })
})
