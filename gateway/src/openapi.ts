import { readFileSync } from 'node:fs'

/**
 * RouterBrain (连连智枢, 51kik.com) KEY API: the official account's access
 * token (`ot_…`, header X-Access-Token) manages the sub-keys every user's
 * requests go upstream with. Answers are `{ code: 0, data, message }`; any
 * other code (401 for a bad token) is a refusal. A refusal is thrown as the
 * gateway's own sentence: never the token, never what the answer said (a
 * create's answer carries a key in plaintext).
 */

export interface UpstreamKey {
  readonly id: string
  readonly description: string
  readonly enabled: boolean
  readonly creditLimit: number | null
  /** ms, or null when the key never expires. */
  readonly expiresAt: number | null
  /** What the key has spent in its current period (usedQuotaCostCredit; null upstream reads as 0). */
  readonly usedCredit: number
  readonly tags: readonly string[]
  readonly createdAt: number | null
}

export interface NewKey {
  readonly description: string
  readonly creditLimit: number
  readonly creditResetInterval: 'daily'
  readonly expiration: string
  readonly tags: readonly string[]
}

export interface OpenApi {
  create(input: NewKey): Promise<{ readonly id: string; readonly apiKey: string }>
  /** Every key carrying exactly this tag, across all pages. */
  list(tag: string): Promise<readonly UpstreamKey[]>
  get(id: string): Promise<UpstreamKey | null>
  plaintext(id: string): Promise<string>
  remove(id: string): Promise<void>
}

export interface AccessToken {
  get(): string
  /** The upstream refused it: read the file again next time. */
  invalidate(): void
}

export class OpenApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: number | null,
    message: string
  ) {
    super(message)
    this.name = 'OpenApiError'
  }
}

export const OPENAPI_TIMEOUT_MS = 15_000
const PAGE_SIZE = 100
const PAGES_MAX = 200

/** The ot_ token, read from its file when first needed and again after the upstream refused it. */
export function fileAccessToken(file: string): AccessToken {
  let held: string | null = null
  return {
    get: () => {
      if (held !== null) return held
      const read = readFileSync(file, 'utf8').trim()
      if (read === '') throw new Error(`the access token file ${file} is empty`)
      held = read
      return read
    },
    invalidate: () => void (held = null)
  }
}

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const time = (value: unknown): number | null => {
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isFinite(parsed) ? parsed : null
}

export function parseUpstreamKey(raw: unknown): UpstreamKey | null {
  if (typeof raw !== 'object' || raw === null) return null
  const key = raw as Record<string, unknown>
  if (typeof key.id !== 'number' && typeof key.id !== 'string') return null
  return {
    id: String(key.id),
    description: typeof key.description === 'string' ? key.description : '',
    enabled: key.enabled !== false,
    creditLimit: num(key.creditLimit),
    expiresAt: time(key.expiresAt),
    usedCredit: num(key.usedQuotaCostCredit) ?? 0,
    tags: Array.isArray(key.tags) ? key.tags.filter((tag): tag is string => typeof tag === 'string') : [],
    createdAt: time(key.createTime)
  }
}

export interface OpenApiOptions {
  readonly base: string
  readonly token: AccessToken
  readonly fetch?: typeof fetch
  readonly timeoutMs?: number
}

export function createOpenApi(options: OpenApiOptions): OpenApi {
  const fetcher = options.fetch ?? fetch
  const timeoutMs = options.timeoutMs ?? OPENAPI_TIMEOUT_MS

  const call = async (method: string, route: string, pathname: string, input: { query?: Record<string, string>; body?: unknown } = {}): Promise<unknown> => {
    const url = new URL(pathname, options.base)
    for (const [name, value] of Object.entries(input.query ?? {})) url.searchParams.set(name, value)
    const headers: Record<string, string> = { 'x-access-token': options.token.get(), accept: 'application/json' }
    if (input.body !== undefined) headers['content-type'] = 'application/json'
    const answer = await fetcher(url, {
      method,
      headers,
      ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs)
    })
    const parsed = (await answer.json().catch(() => null)) as Record<string, unknown> | null
    const code = num(parsed?.code)
    if (code === 401 || answer.status === 401) options.token.invalidate()
    if (!answer.ok || code !== 0) throw new OpenApiError(answer.status, code, `${method} ${route} was refused (HTTP ${answer.status}, code ${code ?? 'none'})`)
    return parsed?.data
  }

  const listPage = async (tag: string, page: number): Promise<{ items: readonly UpstreamKey[]; total: number; raw: number }> => {
    const data = (await call('GET', '/openapi/api-keys', '/openapi/api-keys', { query: { page: String(page), page_size: String(PAGE_SIZE), tag } })) as Record<string, unknown> | null
    const raw = Array.isArray(data?.items) ? data.items : []
    const items = raw.map(parseUpstreamKey).filter((key): key is UpstreamKey => key !== null && key.tags.includes(tag))
    return { items, total: num(data?.total) ?? 0, raw: raw.length }
  }

  return {
    create: async (input) => {
      const data = (await call('POST', '/openapi/api-keys', '/openapi/api-keys', { body: input })) as Record<string, unknown> | null
      if ((typeof data?.id !== 'number' && typeof data?.id !== 'string') || typeof data.apiKey !== 'string' || data.apiKey === '') {
        throw new OpenApiError(200, 0, 'POST /openapi/api-keys answered no key')
      }
      return { id: String(data.id), apiKey: data.apiKey }
    },
    list: async (tag) => {
      const pages = async (page: number, seen: number, found: readonly UpstreamKey[]): Promise<readonly UpstreamKey[]> => {
        const one = await listPage(tag, page)
        const all = [...found, ...one.items]
        const done = one.raw === 0 || seen + one.raw >= one.total || page >= PAGES_MAX
        return done ? all : pages(page + 1, seen + one.raw, all)
      }
      return pages(1, 0, [])
    },
    get: async (id) => {
      try {
        return parseUpstreamKey(await call('GET', '/openapi/api-keys/:id', `/openapi/api-keys/${encodeURIComponent(id)}`))
      } catch (error) {
        if (error instanceof OpenApiError && (error.status === 404 || error.code === 404)) return null
        throw error
      }
    },
    plaintext: async (id) => {
      const data = (await call('GET', '/openapi/api-keys/:id/plaintext', `/openapi/api-keys/${encodeURIComponent(id)}/plaintext`)) as Record<string, unknown> | null
      if (typeof data?.apiKey !== 'string' || data.apiKey === '') throw new OpenApiError(200, 0, 'GET /openapi/api-keys/:id/plaintext answered no key')
      return data.apiKey
    },
    remove: async (id) => {
      await call('DELETE', '/openapi/api-keys/:id', `/openapi/api-keys/${encodeURIComponent(id)}`)
    }
  }
}
