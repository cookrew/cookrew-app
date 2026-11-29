import { afterEach, describe, expect, it } from 'vitest'
import { Accounts, writeAccount, type AccountFile } from '../src/main/account-v2'
import { RELAY_SESSION_HEADER } from '../src/shared/machine-relay'
import { fakeAccount, tempBase } from './support/idv2'
import { answer } from './support/relay-pass-line-kit'
import { NODE, ORIGIN, TARGET, callerPassBody, callerPassClaims, desktopRow, tokenOf } from './support/relay-caller-kit'

/**
 * Accounts.relayed(): A SEALED CALL TO ANOTHER MACHINE TRIES THE RELAY NODE THAT
 * MACHINE HOLDS A LINE AT, AND FALLS BACK TO THE REGISTRY RELAY AS BEFORE.
 *
 * The whole path with one scripted socket: the registry (desktops, the caller
 * pass, its own relay) and the node. The account session goes to the registry
 * only; the node sees a caller pass and nothing else of this Mac's.
 */

const REGISTRY = 'https://registry.test'
/** Distinctive, so any copy of it anywhere in a request is found. */
const SESSION = 'session-SECRET-7f3a9c21-do-not-carry'

interface Seen {
  readonly url: string
  readonly init: RequestInit
  readonly headers: Headers
}

type Script = (url: string, init: RequestInit) => Response | 'throw'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean()
})

const mac = (options: { rows?: unknown[]; node?: Script; signedIn?: boolean } = {}) => {
  const { base, clean } = tempBase()
  cleanups.push(clean)
  const file: AccountFile = fakeAccount({ registry: REGISTRY, session: options.signedIn === false ? null : { token: SESSION, exp: Date.now() + 3_600_000 } })
  writeAccount(file, base)
  const seen: Seen[] = []
  const rows = options.rows ?? [desktopRow(file.deviceId), desktopRow(TARGET, [{ id: NODE, origin: ORIGIN }])]
  const minted: string[] = []
  const node = options.node ?? ((): Response => answer(200, { via: 'node' }))
  const script: Script = (url, init) => {
    if (url === `${REGISTRY}/v2/me/desktops`) return answer(200, rows)
    if (url === `${REGISTRY}/v2/me/relay-pass`) {
      const claims = callerPassClaims({ sub: file.username, dev: file.deviceId, mach: [file.deviceId, TARGET] })
      minted.push(tokenOf(claims))
      return answer(201, callerPassBody(claims))
    }
    if (url.startsWith(`${REGISTRY}/api/m/`)) return answer(200, { via: 'registry' })
    if (url.startsWith(`${ORIGIN}/`)) return node(url, init)
    return answer(404, { error: 'not_found' })
  }
  const accounts = new Accounts({
    base,
    origin: REGISTRY,
    fetch: async (url, init = {}) => {
      seen.push({ url, init, headers: new Headers(init.headers) })
      const out = script(url, init)
      if (out === 'throw') throw new TypeError('fetch failed')
      return out
    }
  })
  return { accounts, seen, minted, file }
}

const HELLO: RequestInit = { method: 'POST', body: JSON.stringify({ hello: 1 }) }
const atNode = (seen: readonly Seen[]): Seen[] => seen.filter((s) => s.url.startsWith(`${ORIGIN}/`))
const atRegistryRelay = (seen: readonly Seen[]): Seen[] => seen.filter((s) => s.url.startsWith(`${REGISTRY}/api/m/`))
const via = async (sent: Awaited<ReturnType<Accounts['relayed']>>): Promise<unknown> => (sent.ok ? ((await sent.response.json()) as { via: string }).via : sent.reason)

/** Everything a request carries, as text: its URL, every header and its body. */
const allOf = (one: Seen): string => [one.url, ...[...one.headers].map(([name, value]) => `${name}: ${value}`), typeof one.init.body === 'string' ? one.init.body : ''].join('\n')

describe('Accounts.relayed through a relay node', () => {
  it('carries a sealed call to the node the machine lists, on a caller pass', async () => {
    const m = mac()
    const sent = await m.accounts.relayed(TARGET, '~seal/hello', HELLO)
    expect(await via(sent)).toBe('node')
    const [one] = atNode(m.seen)
    expect(one.url).toBe(`${ORIGIN}/api/m/${TARGET}/~seal/hello`)
    expect(one.headers.get(RELAY_SESSION_HEADER)).toBe(m.minted[0])
    expect(one.init.redirect).toBe('error')
    expect(one.init.body).toBe(HELLO.body)
    expect(atRegistryRelay(m.seen)).toHaveLength(0)
  })

  it('NEVER carries the account session to a node, in any header, the URL or the body', async () => {
    const m = mac({ node: (url) => (url.includes('/~seal/finish') ? answer(401, { error: 'unauthenticated' }) : answer(200, { via: 'node' })) })
    await m.accounts.relayed(TARGET, '~seal/hello', { ...HELLO, headers: { authorization: 'Bearer machine-key' } })
    await m.accounts.relayed(TARGET, '~seal/finish', HELLO)
    await m.accounts.relayed(TARGET, '/~seal/down?from=0', { method: 'GET' })
    const nodeSide = atNode(m.seen)
    expect(nodeSide.length).toBeGreaterThanOrEqual(3)
    for (const one of nodeSide) {
      expect(allOf(one)).not.toContain(SESSION)
      expect(one.headers.get('authorization') ?? '').not.toContain(SESSION)
    }
  })

  it('asks the registry for the pass with the session, as a caller, refusing redirects', async () => {
    const m = mac()
    await m.accounts.relayed(TARGET, '~seal/hello', HELLO)
    const asks = m.seen.filter((s) => s.url === `${REGISTRY}/v2/me/relay-pass`)
    expect(asks).toHaveLength(1)
    expect(asks[0].headers.get('authorization')).toBe(`Bearer ${SESSION}`)
    expect(asks[0].init.redirect).toBe('error')
    expect(JSON.parse(String(asks[0].init.body))).toEqual({ node: NODE, role: 'caller' })
  })

  it('reuses what it learned: a second sealed call is the node request alone', async () => {
    const m = mac()
    await m.accounts.relayed(TARGET, '~seal/hello', HELLO)
    const before = m.seen.length
    await m.accounts.relayed(TARGET, '~seal/finish', HELLO)
    expect(m.seen.slice(before).map((s) => s.url)).toEqual([`${ORIGIN}/api/m/${TARGET}/~seal/finish`])
  })
})

describe('Accounts.relayed falls back to the registry relay exactly as before', () => {
  const registryCallIsToday = (one: Seen, route: string): void => {
    expect(one.url).toBe(`${REGISTRY}/api/m/${TARGET}/${route}`)
    expect(one.headers.get(RELAY_SESSION_HEADER)).toBe(SESSION)
    expect(one.init.method).toBe('POST')
    expect(one.init.body).toBe(HELLO.body)
  }

  it('leaves a route that is not sealed to the registry, asking nothing more', async () => {
    const m = mac()
    expect(await via(await m.accounts.relayed(TARGET, 'api/fleet', { method: 'GET' }))).toBe('registry')
    expect(m.seen.map((s) => s.url)).toEqual([`${REGISTRY}/api/m/${TARGET}/api/fleet`])
    expect(m.seen[0].headers.get(RELAY_SESSION_HEADER)).toBe(SESSION)
  })

  it('goes to the registry for a machine on a registry that lists no nodes', async () => {
    const m = mac({ rows: [desktopRow(TARGET)] })
    expect(await via(await m.accounts.relayed(TARGET, '~seal/hello', HELLO))).toBe('registry')
    expect(atNode(m.seen)).toHaveLength(0)
    expect(m.seen.some((s) => s.url === `${REGISTRY}/v2/me/relay-pass`)).toBe(false)
    registryCallIsToday(atRegistryRelay(m.seen)[0], '~seal/hello')
  })

  it.each([
    ['no line there (503)', (): Response | 'throw' => answer(503, { error: 'no_link' })],
    ['a 403', (): Response | 'throw' => answer(403, { error: 'sealed-only' })],
    ['a 502', (): Response | 'throw' => answer(502, { error: 'no_link' })],
    ['no network', (): Response | 'throw' => 'throw'],
    ['a refused pass, twice', (): Response | 'throw' => answer(401, { error: 'unauthenticated' })]
  ])('retries once through the registry after %s, then skips the node for a minute', async (_name, reply) => {
    const m = mac({ node: reply })
    expect(await via(await m.accounts.relayed(TARGET, '~seal/hello', HELLO))).toBe('registry')
    expect(atRegistryRelay(m.seen)).toHaveLength(1)
    registryCallIsToday(atRegistryRelay(m.seen)[0], '~seal/hello')
    const nodeCalls = atNode(m.seen).length
    expect(await via(await m.accounts.relayed(TARGET, '~seal/hello', HELLO))).toBe('registry')
    expect(atNode(m.seen)).toHaveLength(nodeCalls)
  })

  it('asks for one fresh pass on a 401 and stays at the node when it is taken', async () => {
    let refused = false
    const m = mac({
      node: (_url, init) => {
        if (!refused) {
          refused = true
          return answer(401, { error: 'unauthenticated' })
        }
        return new Headers(init.headers).get(RELAY_SESSION_HEADER) === m.minted[1] ? answer(200, { via: 'node' }) : answer(401, {})
      }
    })
    expect(await via(await m.accounts.relayed(TARGET, '~seal/hello', HELLO))).toBe('node')
    expect(m.minted).toHaveLength(2)
    expect(atRegistryRelay(m.seen)).toHaveLength(0)
  })

  it('asks nothing of anyone signed out', async () => {
    const m = mac({ signedIn: false })
    const sent = await m.accounts.relayed(TARGET, '~seal/hello', HELLO)
    expect(sent).toEqual({ ok: false, reason: 'session-expired' })
    expect(m.seen).toHaveLength(0)
  })
})
