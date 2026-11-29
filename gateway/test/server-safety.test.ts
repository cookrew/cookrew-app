import { afterEach, describe, expect, it } from 'vitest'
import type { ServerResponse } from 'node:http'
import { ask, chat, makeWorld, okAnswer, type World } from './support/world'

/**
 * WHAT MAY CROSS, AND HOW MUCH AT ONCE: admission bounds, per-route request
 * validation, and what of the upstream's answer reaches the client.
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
const until = async (check: () => boolean): Promise<void> => {
  const deadline = Date.now() + 5_000
  while (!check() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
}

describe('admission bounds', () => {
  it('holds each user to their concurrent calls (429) and everyone to the total (503)', async () => {
    const w = await open({ maxConcurrent: 2, maxConcurrentPerUser: 1 })
    let held: readonly ServerResponse[] = []
    w.upstream((_req, res) => void (held = [...held, res]))
    const ada = ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })
    await until(() => held.length === 1)
    const adaAgain = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })
    expect(adaAgain.status).toBe(429)
    expect(adaAgain.json()).toMatchObject({ error: { code: 'rate_limited' } })
    const bob = ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint({ sub: 'bob' })), body: chat() })
    await until(() => held.length === 2)
    const cy = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint({ sub: 'cy' })), body: chat() })
    expect(cy.status).toBe(503)
    w.upstream(okAnswer)
    for (const res of held) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{}')
    }
    expect((await ada).status).toBe(200)
    expect((await bob).status).toBe(200)
    expect((await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint({ sub: 'cy' })), body: chat() })).status).toBe(200)
  })

  it('caps the request bytes buffered at once', async () => {
    const w = await open({ bufferedBytesMax: 2048 })
    const answer = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat(undefined, { messages: [{ role: 'user', content: 'x'.repeat(4096) }] }) })
    expect(answer.status).toBe(503)
    expect(w.seen()).toHaveLength(0)
    expect((await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })).status).toBe(200)
  })

  it('makes at most so many new sub-keys a minute', async () => {
    const w = await open({ issuancePerMinute: 1 })
    expect((await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })).status).toBe(200)
    expect((await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint({ sub: 'bob' })), body: chat() })).status).toBe(503)
    expect((await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })).status).toBe(200)
  })
})

describe('requests are validated per route', () => {
  it('takes JSON only', async () => {
    const w = await open()
    const answer = await ask(w.origin, '/v1/chat/completions', { headers: { ...bearer(w.signer.mint()), 'content-type': 'text/plain' }, body: JSON.stringify(chat()) })
    expect(answer.status).toBe(400)
    expect(w.seen()).toHaveLength(0)
  })

  it('refuses upstream state and bad values, naming them', async () => {
    const w = await open()
    for (const [route, body] of [
      ['/anthropic/v1/messages', chat(undefined, { mcp_servers: [] })],
      ['/anthropic/v1/messages', chat(undefined, { container: 'c1' })],
      ['/v1/chat/completions', chat(undefined, { n: 3 })],
      ['/v1/chat/completions', chat(undefined, { max_tokens: -1 })]
    ] as const) {
      const answer = await ask(w.origin, route, { headers: bearer(w.signer.mint()), body })
      expect(answer.status).toBe(400)
    }
    expect(w.seen()).toHaveLength(0)
  })

  // Found end to end 2026-11-29: Claude Code sends output_config, and a refused unknown field failed its every turn.
  // An unknown top-level field is DROPPED, never forwarded: the upstream sees only fields the route knows.
  it('drops a top-level field the route does not know, and the call still goes through', async () => {
    const w = await open()
    const answer = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat(undefined, { web_search_options: {}, some_new_field: 1 }) })
    expect(answer.status).toBe(200)
    const sent = JSON.parse(w.seen()[0].body)
    expect(sent).not.toHaveProperty('web_search_options')
    expect(sent).not.toHaveProperty('some_new_field')
    expect(sent).toHaveProperty('messages')
  })

  it('passes Claude Code’s output_config on to the messages upstream', async () => {
    const w = await open()
    const answer = await ask(w.origin, '/anthropic/v1/messages', { headers: bearer(w.signer.mint()), body: chat(undefined, { output_config: { effort: 'medium' } }) })
    expect(answer.status).toBe(200)
    expect(JSON.parse(w.seen()[0].body)).toMatchObject({ output_config: { effort: 'medium' } })
  })

  it('refuses Responses state references, and forwards store: false', async () => {
    const w = await open()
    const base = { model: 'DeepSeek-V4.1-Flash-HS', input: 'hi', max_output_tokens: 16 }
    for (const extra of [{ previous_response_id: 'resp_1' }, { conversation: 'conv_1' }, { store: true }, { background: true }]) {
      expect((await ask(w.origin, '/v1/responses', { headers: bearer(w.signer.mint()), body: { ...base, ...extra } })).status).toBe(400)
    }
    expect(w.seen()).toHaveLength(0)
    expect((await ask(w.origin, '/v1/responses', { headers: bearer(w.signer.mint()), body: base })).status).toBe(200)
    expect(JSON.parse(w.seen()[0].body)).toMatchObject({ store: false, max_output_tokens: 16 })
  })

  it('drops every query parameter but Claude Code’s beta=true, and every request header but the allowlist', async () => {
    const w = await open()
    await ask(w.origin, '/anthropic/v1/messages?beta=true&x=1', {
      headers: { 'x-api-key': w.signer.mint(), 'anthropic-version': '2023-06-01', 'anthropic-beta': 'claude-code-20250219,mcp-client-2025-04-04', 'openai-beta': 'assistants=v2', 'x-forwarded-for': '1.2.3.4' },
      body: chat()
    })
    await ask(w.origin, '/v1/chat/completions?beta=true&api-version=1', { headers: bearer(w.signer.mint()), body: chat() })
    const [anthropic, openai] = w.seen()
    expect(anthropic.url).toBe('/anthropic/v1/messages?beta=true')
    expect(anthropic.headers['anthropic-beta']).toBe('claude-code-20250219')
    expect(anthropic.headers['openai-beta']).toBeUndefined()
    expect(anthropic.headers['x-forwarded-for']).toBeUndefined()
    expect(openai.url).toBe('/v1/chat/completions')
  })
})

describe('what of the answer reaches the client', () => {
  it('drops a header the Connection header names, even an allowed one', async () => {
    const w = await open()
    w.upstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', connection: 'x-request-id', 'x-request-id': 'up-9', 'keep-alive': 'timeout=5' })
      res.end('{}')
    })
    const answer = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })
    expect(answer.status).toBe(200)
    expect(answer.headers.get('x-request-id')).toBeNull()
  })

  it('scrubs a key the upstream echoes, from headers and from an error body', async () => {
    const w = await open()
    w.upstream((req, res) => {
      const key = String(req.headers.authorization).replace('Bearer ', '')
      res.writeHead(400, { 'content-type': 'application/json', 'x-request-id': `req for ${key}`, 'request-id': 'sk-anotherkey0123456789' })
      res.end(JSON.stringify({ error: { message: `bad key ${key} and sk-someoneelse01234567` } }))
    })
    const answer = await ask(w.origin, '/v1/chat/completions', { headers: bearer(w.signer.mint()), body: chat() })
    const key = w.api.keys()[0].apiKey
    const everything = `${answer.text}\n${[...answer.headers].map(([name, value]) => `${name}: ${value}`).join('\n')}`
    expect(everything).not.toContain(key)
    expect(everything).not.toMatch(/sk-[A-Za-z0-9]{6,}/)
    expect(answer.headers.get('x-request-id')).toContain('[redacted]')
  })
})
