// THE PHONE'S HALF ON THE CONSOLE (console/console-pair.ts) against the Mac's real half
// (main/phone-pairing.ts): joining with the code, finding the computer that showed it, the words,
// and the address that used to be the QR, opened only from a box sealed to this page's key.
import { describe, expect, it, vi } from 'vitest'
import { canonicalCode, codeFromFragment, PAIR_PAGE_COPY, pairWithCode, type ConsolePairDeps, type PairStage } from '../src/renderer/src/console/console-pair'
import { PhonePairing } from '../src/main/phone-pairing'
import { PHONE_PAIR_PATHS } from '../src/shared/phone-pair'
import type { Http } from '../src/renderer/src/account-pair-client'
import type { ConsoleDevice } from '../src/renderer/src/console/device-key'
import type { AccountMachine } from '../src/shared/zoom-fleet'

const PHONE = '11111111-2222-4333-8444-555555555555'
const MAC = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const OTHER_MAC = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const CONSOLE = 'https://console.cookrew.dev'
const URL_WITH_CODE = `${CONSOLE}/d/${MAC}#code=connect-code`

const device: ConsoleDevice = {
  id: PHONE,
  name: 'iPhone',
  jwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' },
  sign: async () => new Uint8Array(64).buffer,
  payload: { id: PHONE, kind: 'browser', name: 'iPhone', jwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' } }
}

const machine = (id: string, online = true): AccountMachine => ({ id, name: id.slice(0, 4), online, lastSeenAt: 1, appVersion: null, profile: null, workspaces: [], current: false })

/** The Mac's real routes, as the relay would carry them: the device is the one the session names. */
function macHttp(pairing: PhonePairing, id: string, owner: { answer?: 'same' | 'not' } = {}): Http {
  return {
    get: async () => ({ status: 404, body: null }),
    post: async (path, body) => {
      if (path === PHONE_PAIR_PATHS.armed) return { status: 200, body: { armed: pairing.armed(), machine: id } }
      if (path === PHONE_PAIR_PATHS.claim) {
        const answer = await pairing.claimWith(PHONE, body, id)
        return { status: answer.ok ? 200 : 403, body: answer }
      }
      if (path === PHONE_PAIR_PATHS.reveal) {
        const ok = await pairing.reveal(PHONE, (body as { secret?: unknown }).secret)
        // The owner answers as soon as the words show on the computer.
        if (ok && owner.answer === 'same') await pairing.release(PHONE, { url: URL_WITH_CODE, machine: id })
        if (ok && owner.answer === 'not') pairing.refuse(PHONE)
        return { status: ok ? 200 : 403, body: { ok } }
      }
      const result = pairing.result(PHONE)
      return { status: result === null ? 404 : 200, body: result }
    }
  }
}

function deps(over: Partial<ConsolePairDeps> & { pairing?: PhonePairing; answer?: 'same' | 'not' } = {}): ConsolePairDeps & { joined: ReturnType<typeof vi.fn>; calls: unknown[] } {
  const pairing = over.pairing ?? new PhonePairing()
  const calls: unknown[] = []
  const joined = vi.fn()
  let clock = 0
  return {
    registry: async (method, path, body) => {
      calls.push({ method, path, body })
      return { status: 201, body: { token: 'session', exp: 9e12, username: 'ann', deviceId: PHONE } }
    },
    device: async () => device,
    machines: async () => ({ ok: true, machines: [machine(OTHER_MAC), machine(MAC)] }),
    machine: (id) => (id === MAC ? macHttp(pairing, MAC, { answer: over.answer }) : macHttp(new PhonePairing(), id)),
    consoleOrigin: CONSOLE,
    sleep: async () => undefined,
    now: () => (clock += 1000),
    ...over,
    joined,
    calls
  }
}

const run = async (d: ConsolePairDeps, code = 'abcd efgh'): Promise<{ last: PairStage; seen: PairStage[] }> => {
  const seen: PairStage[] = []
  const last = await pairWithCode(d, code, (stage) => seen.push(stage))
  return { last, seen }
}

describe('pairing a phone with the code', () => {
  it('joins as a phone, finds the computer with the code, shows the words, and opens the address the computer sealed', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCD-EFGH', Date.now() + 60_000)
    const d = deps({ pairing, answer: 'same' })
    const { last, seen } = await run(d)
    expect(last).toEqual({ kind: 'done', url: URL_WITH_CODE })
    expect(seen.map((stage) => stage.kind)).toEqual(['joining', 'finding', 'words', 'done'])
    const words = seen.find((stage) => stage.kind === 'words')
    expect(words?.kind === 'words' && words.words).toHaveLength(6)
    // The join names a phone and signs the code in the form the registry minted it.
    expect(d.calls[0]).toMatchObject({ method: 'POST', path: '/v2/join', body: { code: 'ABCD-EFGH', device: { id: PHONE, kind: 'phone' } } })
    expect(d.joined).toHaveBeenCalledWith({ token: 'session', exp: 9e12, username: 'ann', deviceId: PHONE })
  })

  it('says so when the owner said the words were not the same', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCDEFGH', Date.now() + 60_000)
    expect((await run(deps({ pairing, answer: 'not' }))).last).toEqual({ kind: 'problem', message: PAIR_PAGE_COPY.REFUSED })
  })

  it('gives up when nobody answers on the computer', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCDEFGH', Date.now() + 60_000)
    expect((await run(deps({ pairing }))).last).toEqual({ kind: 'problem', message: PAIR_PAGE_COPY.TIMED_OUT })
  })

  it('stops at a code the registry did not take, and at a browser on another account', async () => {
    const refused = (status: number) => deps({ registry: async () => ({ status, body: { error: 'x' } }) })
    expect((await run(refused(401))).last).toEqual({ kind: 'problem', message: PAIR_PAGE_COPY.BAD_CODE })
    expect((await run(refused(400))).last).toEqual({ kind: 'problem', message: PAIR_PAGE_COPY.OTHER_ACCOUNT })
    expect((await run(refused(429))).last).toEqual({ kind: 'problem', message: PAIR_PAGE_COPY.RATE })
    expect((await run(refused(0))).last).toEqual({ kind: 'problem', message: PAIR_PAGE_COPY.OFFLINE })
  })

  it('keeps no session the registry answered for another device', async () => {
    const d = deps({ registry: async () => ({ status: 201, body: { token: 't', exp: 1, username: 'ann', deviceId: 'someone-else' } }) })
    expect((await run(d)).last.kind).toBe('problem')
    expect(d.joined).not.toHaveBeenCalled()
  })

  it('finds no computer when none has the code on offer, and asks no offline one', async () => {
    const asked: string[] = []
    const d = deps({
      machines: async () => ({ ok: true, machines: [machine(MAC, false)] }),
      machine: (id) => {
        asked.push(id)
        return macHttp(new PhonePairing(), id)
      }
    })
    expect((await run(d)).last).toEqual({ kind: 'problem', message: PAIR_PAGE_COPY.NO_COMPUTER })
    expect(asked).toEqual([])
  })

  it('refuses a malformed code before asking anyone', async () => {
    const d = deps()
    expect((await run(d, 'abc')).last).toEqual({ kind: 'problem', message: PAIR_PAGE_COPY.BAD_CODE })
    expect(d.calls).toEqual([])
  })

  it('follows no address the box did not hold for this computer on this console', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCDEFGH', Date.now() + 60_000)
    const plain = deps({ pairing })
    const base = plain.machine(MAC)!
    const d = {
      ...plain,
      machine: (): Http => ({
        ...base,
        post: async (path: string, body: unknown) => {
          const answer = await base.post(path, body)
          if (path === PHONE_PAIR_PATHS.reveal) await pairing.release(PHONE, { url: `https://evil.example/d/${MAC}#code=x`, machine: MAC })
          return answer
        }
      })
    }
    expect((await run(d)).last).toEqual({ kind: 'problem', message: PAIR_PAGE_COPY.UNREADABLE })
  })
})

describe('the code as typed', () => {
  it('is read in any case and spacing, in the form the registry minted', () => {
    expect(canonicalCode(' abcd-efgh ')).toBe('ABCD-EFGH')
    expect(canonicalCode('abcdefgh')).toBe('ABCD-EFGH')
    expect(canonicalCode('abcd')).toBeNull()
    expect(codeFromFragment('#ABCD-EFGH')).toBe('ABCD-EFGH')
    expect(codeFromFragment('')).toBeNull()
  })
})

describe('a relay that answers the reveal with a refusal', () => {
  it('still shows the words and waits for the computer: a refusal there earns no fresh try', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCDEFGH', Date.now() + 60_000)
    const plain = deps({ pairing, answer: 'same' })
    const base = plain.machine(MAC)!
    const d = {
      ...plain,
      machine: (): Http => ({
        ...base,
        post: async (path: string, body: unknown) => {
          const answer = await base.post(path, body)
          return path === PHONE_PAIR_PATHS.reveal ? { status: 403, body: { ok: false } } : answer
        }
      })
    }
    const { last, seen } = await run(d)
    expect(seen.some((stage) => stage.kind === 'words')).toBe(true)
    expect(last).toEqual({ kind: 'done', url: URL_WITH_CODE })
  })

  it('a phone the computer removed (its session gone) is told so, not that nobody answered', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCDEFGH', Date.now() + 60_000)
    const plain = deps({ pairing })
    const base = plain.machine(MAC)!
    const d = { ...plain, machine: (): Http => ({ ...base, post: async (path: string, body: unknown) => (path === PHONE_PAIR_PATHS.result ? { status: 401, body: null } : base.post(path, body)) }) }
    expect((await run(d)).last).toEqual({ kind: 'problem', message: PAIR_PAGE_COPY.REFUSED })
  })
})
