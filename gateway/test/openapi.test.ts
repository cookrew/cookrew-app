import { afterEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createOpenApi, fileAccessToken, OpenApiError } from '../src/openapi'

const TOKEN = 'ot_accesstoken0123456789abcdef0123456789'
const BASE = 'https://upstream.example'

interface Seen {
  readonly method: string
  readonly url: string
  readonly token: string | null
  readonly body: unknown
}

function fakeFetch(answer: (seen: Seen) => { status?: number; body: unknown }): { fetch: typeof fetch; seen: () => readonly Seen[] } {
  let seen: readonly Seen[] = []
  const fake = (async (input: string | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    const one: Seen = {
      method: init?.method ?? 'GET',
      url: String(input),
      token: headers.get('x-access-token'),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null
    }
    seen = [...seen, one]
    const reply = answer(one)
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 })
  }) as unknown as typeof fetch
  return { fetch: fake, seen: () => seen }
}

const dirs: string[] = []
const tokenFile = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gw-token-'))
  dirs.push(dir)
  const file = path.join(dir, 'token')
  writeFileSync(file, `${TOKEN}\n`)
  chmodSync(file, 0o600)
  return file
}
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

describe('RouterBrain’s key API', () => {
  it('creates a key with the access token from its file, and reads { code: 0, data }', async () => {
    const upstream = fakeFetch(() => ({ body: { code: 0, data: { id: 931, apiKey: 'sk-new0123456789', description: 'cookrew:ada' }, message: '成功' } }))
    const api = createOpenApi({ base: BASE, token: fileAccessToken(tokenFile()), fetch: upstream.fetch })
    const made = await api.create({ description: 'cookrew:ada', creditLimit: 14_000_000, creditResetInterval: 'daily', expiration: '90d', tags: ['cookrew-cloud'] })
    expect(made).toEqual({ id: '931', apiKey: 'sk-new0123456789' })
    expect(upstream.seen()[0]).toMatchObject({ method: 'POST', url: `${BASE}/openapi/api-keys`, token: TOKEN })
    expect(upstream.seen()[0].body).toEqual({ description: 'cookrew:ada', creditLimit: 14_000_000, creditResetInterval: 'daily', expiration: '90d', tags: ['cookrew-cloud'] })
  })

  it('lists every page of a tag, keeping only keys that carry the tag exactly', async () => {
    const item = (id: number, tags: string[]) => ({
      id,
      description: `cookrew:u${id}`,
      keyPreview: 'sk-ab…cd',
      enabled: true,
      creditLimit: 100,
      creditResetInterval: 'daily',
      expiresAt: '2027-02-27T11:39:21.054Z',
      usedQuotaCostCredit: id === 2 ? null : 10,
      totalUsedCostCredit: 0,
      tags
    })
    const upstream = fakeFetch(({ url }) => {
      const page = Number(new URL(url).searchParams.get('page'))
      const items = page === 1 ? Array.from({ length: 100 }, (_, i) => item(i + 1, ['cookrew-cloud'])) : [item(101, ['cookrew-cloud-probe'])]
      return { body: { code: 0, data: { items, total: 101, page, pageSize: 100 } } }
    })
    const api = createOpenApi({ base: BASE, token: fileAccessToken(tokenFile()), fetch: upstream.fetch })
    const listed = await api.list('cookrew-cloud')
    expect(listed).toHaveLength(100)
    expect(listed[1]).toMatchObject({ id: '2', usedCredit: 0, enabled: true, expiresAt: Date.parse('2027-02-27T11:39:21.054Z') })
    expect(upstream.seen().map((one) => new URL(one.url).searchParams.get('page_size'))).toEqual(['100', '100'])
    expect(new URL(upstream.seen()[0].url).searchParams.get('tag')).toBe('cookrew-cloud')
  })

  it('reads one key, its plaintext, and deletes', async () => {
    const upstream = fakeFetch(({ url, method }) => {
      if (method === 'DELETE') return { body: { code: 0, data: { id: 5 } } }
      if (url.endsWith('/plaintext')) return { body: { code: 0, data: { id: 5, apiKey: 'sk-plain0123456789' } } }
      return { body: { code: 0, data: { id: 5, description: 'cookrew:ada', enabled: false, creditLimit: 9, usedQuotaCostCredit: 4, tags: [] } } }
    })
    const api = createOpenApi({ base: BASE, token: fileAccessToken(tokenFile()), fetch: upstream.fetch })
    expect(await api.get('5')).toMatchObject({ id: '5', enabled: false, usedCredit: 4, creditLimit: 9, expiresAt: null })
    expect(await api.plaintext('5')).toBe('sk-plain0123456789')
    await api.remove('5')
    expect(upstream.seen().map((one) => `${one.method} ${new URL(one.url).pathname}`)).toEqual([
      'GET /openapi/api-keys/5',
      'GET /openapi/api-keys/5/plaintext',
      'DELETE /openapi/api-keys/5'
    ])
  })

  it('throws its own sentence for a refusal, never the token or what the answer said', async () => {
    const upstream = fakeFetch(() => ({ body: { code: 401, data: null, message: `bad token ${TOKEN}` } }))
    const api = createOpenApi({ base: BASE, token: fileAccessToken(tokenFile()), fetch: upstream.fetch })
    const error = await api.list('cookrew-cloud').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(OpenApiError)
    expect((error as OpenApiError).code).toBe(401)
    expect(String((error as Error).message)).not.toContain(TOKEN)
    expect(String((error as Error).message)).not.toContain('bad token')
  })

  it('answers null for a key that is not there', async () => {
    const upstream = fakeFetch(() => ({ status: 404, body: { code: 404, data: null, message: 'not found' } }))
    const api = createOpenApi({ base: BASE, token: fileAccessToken(tokenFile()), fetch: upstream.fetch })
    expect(await api.get('77')).toBeNull()
  })
})
