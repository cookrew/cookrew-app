import { afterEach, describe, expect, it } from 'vitest'
import { ask, chat, makeWorld, type World } from './support/world'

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

describe('the door', () => {
  it('answers /healthz with ok, to anyone', async () => {
    const w = await open()
    const answer = await ask(w.origin, '/healthz')
    expect(answer).toMatchObject({ status: 200, text: 'ok' })
  })

  it('refuses every bad pass the same way, shaped for its surface', async () => {
    const w = await open()
    const passes = [undefined, 'nonsense', w.signer.mint({ scope: 'session' }), w.signer.mint({ aud: 'x' }), w.signer.mint({ exp: 1 }), w.signer.mint({ jti: 'revoked-jti' })]
    const bodies = new Set<string>()
    for (const pass of passes) {
      const answer = await ask(w.origin, '/v1/chat/completions', { headers: pass === undefined ? {} : bearer(pass), body: chat() })
      expect(answer.status).toBe(401)
      bodies.add(answer.text)
    }
    expect(bodies.size).toBe(1)
    expect(JSON.parse([...bodies][0])).toMatchObject({ error: { code: 'unauthenticated', type: 'authentication_error' } })
    const anthropic = await ask(w.origin, '/anthropic/v1/messages', { headers: { 'x-api-key': 'nonsense' }, body: chat() })
    expect(anthropic.json()).toMatchObject({ type: 'error', error: { type: 'authentication_error', code: 'unauthenticated' } })
    expect((await ask(w.origin, '/cookrew/usage')).json()).toMatchObject({ error: 'unauthenticated' })
    expect(w.seen()).toHaveLength(0)
  })
})

describe('the allowlist', () => {
  it('lists only the offered models, OpenAI- and Anthropic-shaped', async () => {
    const w = await open()
    const openai = await ask(w.origin, '/v1/models', { headers: bearer(w.signer.mint()) })
    expect(openai.json()).toMatchObject({ object: 'list', data: [{ id: 'DeepSeek-V4.1-Flash-HS', object: 'model' }] })
    expect((openai.json().data as unknown[]).length).toBe(1)
    const anthropic = await ask(w.origin, '/anthropic/v1/models', { headers: { 'x-api-key': w.signer.mint() } })
    expect(anthropic.json()).toMatchObject({ data: [{ type: 'model', id: 'DeepSeek-V4.1-Flash-HS' }], has_more: false })
    expect((await ask(w.origin, '/v1/models/cookrew/DeepSeek-V4.1-Flash-HS', { headers: bearer(w.signer.mint()) })).json()).toMatchObject({ id: 'DeepSeek-V4.1-Flash-HS' })
    expect((await ask(w.origin, '/v1/models/gpt-5', { headers: bearer(w.signer.mint()) })).status).toBe(403)
    expect(w.seen()).toHaveLength(0)
  })

  it('refuses a model it does not offer on both surfaces, before anything goes upstream', async () => {
    const w = await open()
    const openai = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat('gpt-5') })
    expect(openai.status).toBe(403)
    expect(openai.json()).toMatchObject({ error: { code: 'model_not_offered' } })
    const anthropic = await ask(w.origin, '/anthropic/v1/messages', { headers: { 'x-api-key': w.signer.mint() }, body: chat('claude-opus-5-5') })
    expect(anthropic.json()).toMatchObject({ type: 'error', error: { code: 'model_not_offered', type: 'permission_error' } })
    expect((await ask(w.origin, '/v1/responses', { headers: bearer(w.signer.mint()), body: { input: 'x' } })).status).toBe(403)
    expect(w.seen()).toHaveLength(0)
    expect(w.api.creates()).toBe(0)
  })

  it('forwards the bare upstream id with the user’s own sub-key, never the pass', async () => {
    const w = await open()
    const pass = w.signer.mint()
    const answer = await ask(w.origin, '/v1/chat/completions', { headers: bearer(pass), body: chat('cookrew/DeepSeek-V4.1-Flash-HS') })
    expect(answer.status).toBe(200)
    const [sent] = w.seen()
    const subKey = w.api.keys()[0]
    expect(subKey.description).toBe('cookrew:ada')
    expect(sent.url).toBe('/v1/chat/completions')
    expect(JSON.parse(sent.body)).toMatchObject({ model: 'DeepSeek-V4.1-Flash-HS', messages: [{ content: 'secret prompt words' }] })
    expect(sent.headers.authorization).toBe(`Bearer ${subKey.apiKey}`)
    expect(JSON.stringify(sent.headers)).not.toContain(pass)
  })

  it('forwards Anthropic messages with x-api-key, the version and beta headers, and the query', async () => {
    const w = await open()
    const answer = await ask(w.origin, '/anthropic/v1/messages?beta=true', {
      headers: { authorization: `Bearer ${w.signer.mint()}`, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'b1', cookie: 'c=d' },
      body: chat('cookrew/deepseek-v4.1-flash-hs')
    })
    expect(answer.status).toBe(200)
    const [sent] = w.seen()
    expect(sent.url).toBe('/anthropic/v1/messages?beta=true')
    expect(sent.headers['x-api-key']).toBe(w.api.keys()[0].apiKey)
    expect(sent.headers.authorization).toBeUndefined()
    expect(sent.headers.cookie).toBeUndefined()
    expect(sent.headers).toMatchObject({ 'anthropic-version': '2023-06-01', 'anthropic-beta': 'b1' })
    expect(JSON.parse(sent.body).model).toBe('DeepSeek-V4.1-Flash-HS')
  })

  it('passes the upstream’s status and relevant headers, and strips the rest', async () => {
    const w = await open()
    const answer = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })
    expect(answer.headers.get('x-request-id')).toBe('up-1')
    expect(answer.headers.get('set-cookie')).toBeNull()
    expect(answer.headers.get('x-upstream-key')).toBeNull()
    expect(answer.json()).toMatchObject({ id: 'r1' })
  })
})

describe('the body', () => {
  it('is refused past the cap, and when it is not JSON, before anything goes upstream', async () => {
    const w = await open({ bodyMaxBytes: 1024 })
    const big = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat(undefined, { pad: 'x'.repeat(2000) }) })
    expect(big.status).toBe(413)
    expect(big.json()).toMatchObject({ error: { code: 'request_too_large' } })
    const notJson = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: '{ nope' })
    expect(notJson.status).toBe(400)
    expect(w.seen()).toHaveLength(0)
  })

  it('takes a body up to 10 MB by default', async () => {
    const w = await open()
    const answer = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat(undefined, { pad: 'x'.repeat(9 * 1024 * 1024) }) })
    expect(answer.status).toBe(200)
    const tooBig = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat(undefined, { pad: 'x'.repeat(10 * 1024 * 1024) }) })
    expect(tooBig.status).toBe(413)
  })
})

describe('the limits', () => {
  it('rate-limits each user per minute, with Retry-After', async () => {
    const w = await open({ perMinute: 3 })
    for (let i = 0; i < 3; i += 1) expect((await ask(w.origin, '/v1/models', { headers: bearer(w.signer.mint()) })).status).toBe(200)
    const limited = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })
    expect(limited.status).toBe(429)
    expect(limited.json()).toMatchObject({ error: { code: 'rate_limited' } })
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0)
    expect((await ask(w.origin, '/v1/models', { headers: bearer(w.signer.mint({ sub: 'bob' })) })).status).toBe(200)
  })

  it('refuses everyone past the global daily credit', async () => {
    const w = await open({ cap: 500 })
    w.api.seed({ description: 'cookrew:bob', usedCredit: 600 })
    await w.pollCap()
    const answer = await ask(w.origin, '/anthropic/v1/messages', { headers: { 'x-api-key': w.signer.mint() }, body: chat() })
    expect(answer.status).toBe(429)
    expect(answer.json()).toMatchObject({ type: 'error', error: { code: 'global_daily_limit' } })
    expect(w.seen()).toHaveLength(0)
    expect((await ask(w.origin, '/cookrew/usage', { headers: bearer(w.signer.mint()) })).json()).toEqual({ usedCredit: 0, dailyCredit: 14_000_000, paused: true })
  })

  it('maps the upstream’s quota refusal on the sub-key to 429 user_daily_limit with a sentence', async () => {
    const w = await open()
    w.upstream((_req, res) => {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'apikey is out of credit in period limit', type: 'api_error' } }))
    })
    const openai = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })
    expect(openai.status).toBe(429)
    expect(openai.json()).toMatchObject({ error: { code: 'user_daily_limit', type: 'insufficient_quota' } })
    expect((openai.json().error as { message: string }).message).toMatch(/today’s Cookrew Cloud model credit/)
    const anthropic = await ask(w.origin, '/anthropic/v1/messages', { headers: { 'x-api-key': w.signer.mint() }, body: chat() })
    expect(anthropic.json()).toMatchObject({ type: 'error', error: { code: 'user_daily_limit' } })
  })

  it('says the account is paused when the provider switched the sub-key off', async () => {
    const w = await open()
    w.upstream((_req, res) => {
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'apikey is not enabled', type: 'api_error' } }))
    })
    const answer = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })
    expect(answer.status).toBe(429)
    expect((answer.json().error as { message: string }).message).toMatch(/paused/)
  })
})

describe('the upstream', () => {
  it('down is 502 upstream_unavailable', async () => {
    const w = await open({ upstreamBase: 'http://127.0.0.1:9' })
    const answer = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })
    expect(answer.status).toBe(502)
    expect(answer.json()).toMatchObject({ error: { code: 'upstream_unavailable' } })
  })

  it('refusing the sub-key as unknown has it made again, once, and the request answered', async () => {
    const w = await open()
    let first = true
    w.upstream((req, res) => {
      if (first) {
        first = false
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Incorrect API key provided.', code: 'invalid_api_key' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: req.headers.authorization }))
    })
    const answer = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })
    expect(answer.status).toBe(200)
    expect(w.api.creates()).toBe(2)
  })

  it('passes another error through with its status, the sub-key never echoed', async () => {
    const w = await open()
    w.upstream((req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: `bad request for ${String(req.headers.authorization)}` } }))
    })
    const answer = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })
    expect(answer.status).toBe(400)
    expect(answer.text).not.toContain(w.api.keys()[0].apiKey)
    expect(answer.text).toContain('[redacted]')
  })
})

describe('usage', () => {
  it('answers ModelUsage from the user’s own sub-key', async () => {
    const w = await open()
    await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })
    w.api.setUsed(w.api.keys()[0].id, 4_200)
    const answer = await ask(w.origin, '/cookrew/usage', { headers: bearer(w.signer.mint()) })
    expect(answer.json()).toEqual({ usedCredit: 4_200, dailyCredit: 14_000_000, paused: false })
  })
})

describe('the log', () => {
  it('holds who, which model, status and time, and never a pass, a key or a word of content', async () => {
    const w = await open()
    const pass = w.signer.mint()
    await ask(w.origin, '/v1/chat/completions', { headers: bearer(pass), body: chat() })
    await ask(w.origin, '/anthropic/v1/messages', { headers: { 'x-api-key': pass }, body: chat('gpt-5') })
    await ask(w.origin, '/v1/chat/completions', { headers: bearer(`${pass}x`), body: chat() })
    await ask(w.origin, '/cookrew/usage', { headers: bearer(pass) })
    const all = w.lines.join('\n')
    const request = w.lines.map((line) => JSON.parse(line) as Record<string, unknown>).find((line) => line.ev === 'request' && line.status === 200)
    expect(request).toMatchObject({ user: 'ada', model: 'DeepSeek-V4.1-Flash-HS', status: 200 })
    expect(typeof request?.ms).toBe('number')
    for (const secret of [pass, pass.split('.')[1], w.api.keys()[0].apiKey, 'secret prompt words', 'the answer words']) expect(all).not.toContain(secret)
  })
})
