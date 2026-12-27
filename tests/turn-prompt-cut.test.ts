import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import { handleMobileApi, type MobileApiDeps } from '../src/main/mobile-api'
import { cutPrompts } from '../src/main/turn-prompt-cut'
import type { TurnPage, TurnRecord } from '../src/shared/turn'

// The Go client reads the same file (native/core/source/turn_cut_test.go): one hash on both sides.
const vector = JSON.parse(readFileSync(join(__dirname, 'fixtures/turn-prompt-cut.json'), 'utf8')) as {
  whole: string
  cut: string
  promptCut: { length: number; hash: string }
}

const turn = (over: Partial<TurnRecord>): TurnRecord =>
  ({ index: 1, prompt: 'hi', reply: 'yes', startedAt: 1, endedAt: 2, uuid: 'u', final: true, ...over }) as TurnRecord
const page = (...turns: TurnRecord[]): TurnPage => ({ turns, total: turns.length, offset: 0 })

describe('a page whose long prompts are cut', () => {
  it('carries the start, the whole length and the hash, and the reply whole', () => {
    const reply = 'r'.repeat(9000)
    const [cut] = cutPrompts(page(turn({ prompt: vector.whole, reply })), 1500).turns
    expect(cut).toEqual(turn({ prompt: vector.cut, reply, ...{ promptCut: vector.promptCut } }))
    expect(cut.prompt.length).toBe(1499) // never half of the character at 1500
  })

  it('leaves whole what the view reads whole', () => {
    const long = 'x'.repeat(4000)
    const kept = page(
      turn({ prompt: 'short' }),
      turn({ prompt: long, final: undefined }), // still open
      turn({ prompt: long, endedAt: 0 }),
      turn({ prompt: `<task-notification>${long}<summary>done</summary></task-notification>` }),
      turn({ prompt: `ann: ${long}\nbob: and mine` }), // a room's lines
    )
    expect(cutPrompts(kept, 1500)).toEqual(kept)
    // A signature is no speaker's line.
    expect(cutPrompts(page(turn({ prompt: `[from: Ann] ${long}` })), 1500).turns[0].prompt).toHaveLength(1500)
  })

  it('is the whole page without a usable bound', () => {
    const whole = page(turn({ prompt: vector.whole }))
    for (const max of [undefined, 0, -1, 3, 1500.5]) expect(cutPrompts(whole, max)).toBe(whole)
  })
})

describe('GET /turns', () => {
  const ask = async (query: string): Promise<unknown> => {
    let body = ''
    const history = [turn({ index: 1, prompt: 'first' }), turn({ index: 2, prompt: vector.whole })]
    const url = new URL(`http://machine/api/terminal/t1/turns${query}`)
    const response = {
      setHeader: () => undefined,
      writeHead: () => undefined,
      end: (said: string) => void (body = String(said)),
    } as unknown as ServerResponse
    const deps = { turns: { history: () => history }, turnHistory: async () => history } as unknown as MobileApiDeps
    await handleMobileApi({ method: 'GET', url: url.pathname, headers: {} } as IncomingMessage, response, url, deps)
    return JSON.parse(body)
  }

  it('cuts only for a client that asks, and gives the turn whole by its index', async () => {
    const whole = turn({ index: 2, prompt: vector.whole })
    expect(await ask('?limit=1')).toEqual({ turns: [whole], total: 2, offset: 1 })
    expect(await ask('?limit=1&aroundIndex=2')).toEqual({ turns: [whole], total: 2, offset: 1 })
    expect(await ask('')).toEqual([turn({ index: 1, prompt: 'first' }), whole])
    expect(await ask('?limit=1&promptMax=1500')).toEqual({
      turns: [{ ...whole, prompt: vector.cut, promptCut: vector.promptCut }], total: 2, offset: 1
    })
  })
})
