import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { ask, chat, makeWorld, PRICE, worstCase, type World } from './support/world'

/**
 * THE LEDGER IS THE AUTHORITY: a request reserves its worst case before it
 * goes upstream and is settled from its usage after; both caps are judged on
 * the ledger, and replacing a sub-key never resets anyone's spend.
 */

let world: World | null = null
const open = async (options: Parameters<typeof makeWorld>[0] = {}): Promise<World> => {
  world = await makeWorld(options)
  return world
}
afterEach(async () => {
  await world?.close()
  world = null
})

const bearer = (pass: string) => ({ authorization: `Bearer ${pass}` })
const usage = async (w: World) => (await ask(w.origin, '/cookrew/usage', { headers: bearer(w.signer.mint()) })).json()

describe('reserve and settle', () => {
  it('settles a call from its usage, and /cookrew/usage reads the ledger', async () => {
    const w = await open()
    expect((await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })).status).toBe(200)
    expect(await usage(w)).toEqual({ usedCredit: 10 * PRICE.input + 3 * PRICE.output, dailyCredit: 14_000_000, paused: false })
  })

  it('refuses a call whose worst case does not fit the user’s day, before anything goes upstream', async () => {
    const body = chat(undefined, { max_tokens: 1_000 })
    const w = await open({ userCap: worstCase(body, 1_000) - 1 })
    const answer = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body })
    expect(answer.status).toBe(429)
    expect(answer.json()).toMatchObject({ error: { code: 'user_daily_limit' } })
    expect(w.seen()).toHaveLength(0)
    expect(w.api.creates()).toBe(0)
  })

  it('writes a ceiling into a body that names no max output, and reserves for it', async () => {
    const body = { model: 'DeepSeek-V4.1-Flash-HS', messages: [{ role: 'user', content: 'x' }] }
    const w = await open({ userCap: 8192 * PRICE.output + 1_000 })
    w.upstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"id":"no-usage"}')
    })
    expect((await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body })).status).toBe(200)
    expect(JSON.parse(w.seen()[0].body).max_tokens).toBe(8192)
    expect((await usage(w)).usedCredit).toBe(worstCase({ ...body, max_tokens: 8192 }, 8192))
  })

  it('settles an Anthropic stream from the usage in its events', async () => {
    const w = await open()
    w.upstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":0,"output_tokens":0}}}\n\n')
      res.end('event: message_delta\ndata: {"type":"message_delta","usage":{"input_tokens":32,"output_tokens":13}}\n\n')
    })
    const answer = await ask(w.origin, '/anthropic/v1/messages', { headers: { 'x-api-key': w.signer.mint() }, body: chat(undefined, { stream: true }) })
    expect(answer.status).toBe(200)
    expect((await usage(w)).usedCredit).toBe(32 * PRICE.input + 13 * PRICE.output)
  })

  it('settles at the reservation when the answer says nothing of usage, and at nothing when the upstream refused', async () => {
    const w = await open()
    w.upstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end('data: {"choices":[{"delta":{"content":"a"}}]}\n\ndata: [DONE]\n\n')
    })
    const body = chat(undefined, { stream: true })
    await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body })
    expect((await usage(w)).usedCredit).toBe(worstCase(body, 16))
    w.upstream((_req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end('{"error":{"message":"bad"}}')
    })
    await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body })
    expect((await usage(w)).usedCredit).toBe(worstCase(body, 16))
  })

  it('judges the global cap on the ledger, across users', async () => {
    const body = chat()
    // Ada's call settles at 22 credits (10 in, 3 out); then Bob's worst case no longer fits.
    const w = await open({ globalCap: worstCase(body, 16) + 21 })
    expect((await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body })).status).toBe(200)
    const bob = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint({ sub: 'bob' })), body })
    expect(bob.status).toBe(429)
    expect(bob.json()).toMatchObject({ error: { code: 'global_daily_limit' } })
  })

  it('takes the upstream’s higher report as the floor (the cross-check), and pauses everyone past the global cap', async () => {
    const w = await open({ globalCap: 500 })
    w.api.seed({ description: 'cookrew:bob', usedCredit: 600 })
    await w.pollCap()
    const answer = await ask(w.origin, '/anthropic/v1/messages', { headers: { 'x-api-key': w.signer.mint() }, body: chat() })
    expect(answer.json()).toMatchObject({ type: 'error', error: { code: 'global_daily_limit' } })
    expect(w.seen()).toHaveLength(0)
    expect(await usage(w)).toMatchObject({ usedCredit: 0, paused: true })
  })

  it('admits nothing when the ledger cannot be written', async () => {
    const w = await open()
    mkdirSync(path.join(w.stateDir, 'ledger.json'))
    const answer = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })
    expect(answer.status).toBe(503)
    expect(w.seen()).toHaveLength(0)
  })
})

describe('a replaced sub-key', () => {
  it('does not reset the user’s spend', async () => {
    const body = chat()
    const w = await open({ userCap: 2 * worstCase(body, 16) })
    expect((await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body })).status).toBe(200)
    const spent = (await usage(w)).usedCredit as number
    const lost = w.api.keys()[0]
    await w.api.remove(lost.id)
    let refused = true
    w.upstream((req, res) => {
      if (refused && req.headers.authorization === `Bearer ${lost.apiKey}`) {
        refused = false
        res.writeHead(401, { 'content-type': 'application/json' })
        return res.end('{"error":{"message":"Incorrect API key provided."}}')
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"usage":{"prompt_tokens":10,"completion_tokens":3}}')
    })
    expect((await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body })).status).toBe(200)
    expect(w.api.creates()).toBe(2)
    expect((await usage(w)).usedCredit).toBe(spent + 22)
    const tooMuch = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat(undefined, { max_tokens: 9_000 }) })
    expect(tooMuch.json()).toMatchObject({ error: { code: 'user_daily_limit' } })
  })

  it('is not replaced on a 401 alone: 502, and the same key next time', async () => {
    const w = await open()
    w.upstream((_req, res) => {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end('{"error":{"message":"Incorrect API key provided."}}')
    })
    const answer = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })
    expect(answer.status).toBe(502)
    expect(answer.json()).toMatchObject({ error: { code: 'upstream_unavailable' } })
    await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })
    expect(w.api.creates()).toBe(1)
    expect(w.lines.some((line) => line.includes('"ev":"subkey_refused"'))).toBe(true)
  })
})
