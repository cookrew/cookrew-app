import { describe, expect, it } from 'vitest'
import type { CanvasCredential } from '../src/main/canvas-link'
import { bootRelayPassLine, type PassLineAccounts } from '../src/main/relay-pass-line-boot'
import { LINE_PASS_PATH } from '../src/main/relay-pass-line-cache'
import { RELAY_NODES_PATH } from '../src/main/relay-pass-line-nodes'
import type { PassLineHandle } from '../src/main/relay-pass-line'
import { DEVICE, NODE, ORIGIN, USERNAME, answer, linePassClaims, passBody, settle } from './support/relay-pass-line-kit'

/**
 * WHAT index.ts CALLS: one function from the app's own accounts to a second
 * line, or to nothing.
 *
 * With no setting file the line is on in auto mode: the registry is asked
 * which relays there are and the line is held at the first by id. A file that
 * is there turns it off, or pins one node; any other file is off — no request,
 * no line, no timer. When it is on, the pass is asked through the
 * accounts class (whose session token never leaves it), the relay's address is
 * the exact https origin the registry names with each pass (never loopback,
 * which only a test can allow), and the line is held only while the account is
 * signed in and its workspaces are reachable: the same two conditions the
 * original line is held under.
 */

const SESSION = 'the-account-session-token'

interface Fake {
  accounts: PassLineAccounts
  calls: { path: string; init: RequestInit }[]
  set: (over: Partial<{ live: boolean; reachable: boolean; account: boolean }>) => void
}

const fakeAccounts = (): Fake => {
  const state = { live: true, reachable: true, account: true }
  const calls: { path: string; init: RequestInit }[] = []
  return {
    calls,
    set: (over) => Object.assign(state, over),
    accounts: {
      account: () => (state.account ? { username: USERNAME, deviceId: DEVICE, workspacesReachable: state.reachable } : null),
      sessionLive: () => state.live,
      authedResponse: async (path, init = {}) => {
        calls.push({ path, init })
        // The real class hands the token back beside the response; the line must never see it.
        return { ok: true, response: answer(201, passBody(linePassClaims())), token: SESSION }
      }
    }
  }
}

const setting = (value: unknown) => (): string => JSON.stringify(value)
const absent = (): string => {
  throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
}

/** A line that records where it was told to dial, as canvas-link does: the credential first, then the origin. */
const recordingBuild = (origins: string[], tokens: string[]) => (origin: () => string, give: () => CanvasCredential | null): PassLineHandle => {
  const dial = (): void => {
    const c = give()
    if (c === null) return
    tokens.push(c.token)
    origins.push(origin())
  }
  return {
    link: {
      start: dial,
      stop: () => undefined,
      refresh: dial,
      held: () => false,
      name: () => null,
      onChange: () => () => undefined,
      onDrop: () => () => undefined
    },
    bridge: { open: () => 0 }
  }
}

describe('bootRelayPassLine', () => {
  it('with no setting file, asks the registry which relays there are and holds a line at the first by id', async () => {
    const calls: { path: string; init: RequestInit }[] = []
    const accounts: PassLineAccounts = {
      account: () => ({ username: USERNAME, deviceId: DEVICE, workspacesReachable: true }),
      sessionLive: () => true,
      authedResponse: async (path, init = {}) => {
        calls.push({ path, init })
        if (path === RELAY_NODES_PATH) {
          // An origin in the list is not where the line dials: each pass names its own.
          const nodes = [{ id: 'zz-9', origin: 'https://zz.example' }, { id: NODE, origin: 'https://listed-only.example' }]
          return { ok: true, response: answer(200, { nodes }), token: SESSION }
        }
        return { ok: true, response: answer(201, passBody(linePassClaims())), token: SESSION }
      }
    }
    const origins: string[] = []
    const tokens: string[] = []
    const line = bootRelayPassLine({ accounts, dial: () => ({}) as never, readFile: absent, build: recordingBuild(origins, tokens) })
    expect(line).not.toBeNull()
    await settle()
    expect(calls).toHaveLength(0)
    line?.start()
    await settle()
    await settle()
    expect(calls[0]).toEqual({ path: RELAY_NODES_PATH, init: { method: 'GET', redirect: 'error' } })
    expect(calls[1].path).toBe(LINE_PASS_PATH)
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ node: NODE, role: 'line' })
    expect(origins.length).toBeGreaterThan(0)
    expect(origins.every((o) => o === ORIGIN)).toBe(true)
    expect(tokens.every((t) => t !== SESSION)).toBe(true)
    expect(line?.status().node).toBe(NODE)
    line?.stop()
  })

  it('with no setting file and a registry that lists no relays, asks for no pass and builds no line', async () => {
    const calls: string[] = []
    let built = 0
    const accounts: PassLineAccounts = {
      account: () => ({ username: USERNAME, deviceId: DEVICE, workspacesReachable: true }),
      sessionLive: () => true,
      authedResponse: async (path) => {
        calls.push(path)
        return { ok: true, response: answer(404, { error: 'not_found' }) }
      }
    }
    const line = bootRelayPassLine({
      accounts,
      dial: () => ({}) as never,
      readFile: absent,
      build: () => {
        built += 1
        throw new Error('never built')
      }
    })
    line?.start()
    await settle()
    expect(calls).toEqual([RELAY_NODES_PATH])
    expect(built).toBe(0)
    expect(line?.held()).toBe(false)
    line?.stop()
  })

  it.each([
    ['disabled', { enabled: false, node: 'hk-1' }],
    ['a bad node', { enabled: true, node: 'evil.example' }],
    ['an address of its own', { enabled: true, node: 'hk-1', origin: 'https://evil.example' }]
  ])('is nothing at all for a setting that is %s, and says why once', (_why, value) => {
    const logs: string[] = []
    const line = bootRelayPassLine({ accounts: fakeAccounts().accounts, dial: () => ({}) as never, readFile: setting(value), log: (m) => logs.push(m) })
    expect(line).toBeNull()
    expect(logs).toHaveLength(1)
  })

  it('when on, asks through the accounts class, dials the origin the registry named, and offers only the pass', async () => {
    const fake = fakeAccounts()
    const origins: string[] = []
    const tokens: string[] = []
    let credential: () => CanvasCredential | null = () => null
    const line = bootRelayPassLine({
      accounts: fake.accounts,
      dial: () => ({}) as never,
      readFile: setting({ enabled: true, node: 'hk-1' }),
      build: (origin, give): PassLineHandle => {
        credential = give
        return {
          link: {
            start: () => undefined,
            stop: () => undefined,
            // As canvas-link dials: the credential first, then the origin.
            refresh: () => {
              const c = credential()
              if (c === null) return
              tokens.push(c.token)
              origins.push(origin())
            },
            held: () => false,
            name: () => null,
            onChange: () => () => undefined,
            onDrop: () => () => undefined
          },
          bridge: { open: () => 0 }
        }
      }
    })
    expect(line).not.toBeNull()
    line?.start()
    await settle()
    expect(origins.length).toBeGreaterThan(0)
    expect(origins.every((o) => o === ORIGIN)).toBe(true)
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0].path).toBe(LINE_PASS_PATH)
    expect(JSON.parse(String(fake.calls[0].init.body))).toEqual({ node: 'hk-1', role: 'line' })
    expect(tokens.length).toBeGreaterThan(0)
    expect(tokens.every((t) => t !== SESSION && t.split('.').length === 2)).toBe(true)
    line?.stop()
  })

  it.each([
    ['plain-http loopback (the app never allows it)', 'http://127.0.0.1:9000'],
    ['no origin at all (a registry from before origins)', undefined]
  ])('offers no pass and dials nothing when the registry names %s', async (_why, origin) => {
    const calls: string[] = []
    let offered = 0
    const accounts: PassLineAccounts = {
      account: () => ({ username: USERNAME, deviceId: DEVICE, workspacesReachable: true }),
      sessionLive: () => true,
      authedResponse: async (path) => {
        calls.push(path)
        return { ok: true, response: answer(201, passBody(linePassClaims(), { origin })) }
      }
    }
    const line = bootRelayPassLine({
      accounts,
      dial: () => ({}) as never,
      readFile: setting({ enabled: true, node: 'hk-1' }),
      build: (_origin, give) => ({
        link: {
          start: () => void (give() !== null && (offered += 1)),
          stop: () => undefined,
          refresh: () => void (give() !== null && (offered += 1)),
          held: () => false,
          name: () => null,
          onChange: () => () => undefined,
          onDrop: () => () => undefined
        },
        bridge: { open: () => 0 }
      })
    })
    line?.start()
    await settle()
    line?.refresh()
    expect(calls).toEqual([LINE_PASS_PATH])
    expect(offered).toBe(0)
    expect(line?.status().pass.lastRefusal).toBe('unreadable:origin')
    line?.stop()
  })

  it.each([
    ['the session is not live', { live: false }],
    ['workspaces are not reachable', { reachable: false }],
    ['there is no account', { account: false }]
  ])('holds no line and asks for nothing while %s', async (_why, over) => {
    const fake = fakeAccounts()
    fake.set(over)
    let offered = 0
    const line = bootRelayPassLine({
      accounts: fake.accounts,
      dial: () => ({}) as never,
      readFile: setting({ enabled: true, node: 'hk-1' }),
      build: (_origin, give) => ({
        link: {
          start: () => void (give() !== null && (offered += 1)),
          stop: () => undefined,
          refresh: () => void (give() !== null && (offered += 1)),
          held: () => false,
          name: () => null,
          onChange: () => () => undefined,
          onDrop: () => () => undefined
        },
        bridge: { open: () => 0 }
      })
    })
    line?.start()
    await settle()
    line?.refresh()
    expect(offered).toBe(0)
    expect(fake.calls).toHaveLength(0)
    line?.stop()
  })
})
