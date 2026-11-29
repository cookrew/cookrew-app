import { describe, expect, it } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import { parseConfig, type RelayConfig } from '../src/config'
import { coturnSettings, renderCoturnConfig } from '../src/turn/config'
import { createTurnIssuer, type TurnCredentials } from '../src/turn/credentials'
import { createCoturnModel, limitsFromConfig, realUsername, restTimestamp, type CoturnModel } from './support/coturn-model'

/**
 * WHAT coturn 4.6.0 WILL DO WITH WHAT THE RELAY HANDS OUT: the credentials
 * /v1/turn issues and the config the relay writes, put to a transcription of
 * coturn's own allocation rules (support/coturn-model.ts — userdb.c,
 * netengine.c and ns_turn_server.c at the 4.6.0 tag).
 *
 *   QUOTA IS PER ACCOUNT. coturn counts user-quota under the part of the
 *   username after the ':'. The expiry before it changes on every call; the
 *   account tag after it does not, and is the same for every device of the
 *   account — so neither asking again nor asking from another device of the
 *   same account buys a single allocation more.
 *
 *   THE SERVER STOPS AT ITS CAPACITY. Each allocation reserves max-bps from
 *   bps-capacity, so the box as a whole cannot be promised more than it has.
 *
 *   A SHORT LIFETIME DOES NOT CUT A CALL. coturn checks the expiry when a
 *   client first authenticates, and refreshes on the key it derived then: the
 *   credential must last until the allocation is made, not for the call.
 */

const SECRET = 'c0ffee'.repeat(8)
const HOST = 'hk-1.relay.cookrew.dev'
const START_S = 1_800_000_000

const configOf = (turn: Record<string, unknown> = {}): RelayConfig => {
  const result = parseConfig(
    {
      node: { name: 'Relay HK 1', id: 'hk-1' },
      publicOrigin: `https://${HOST}`,
      tls: { cert: '/etc/cookrew-relay/tls/fullchain.pem', key: '/etc/cookrew-relay/tls/privkey.pem' },
      registry: {
        keysUrl: 'https://api.cookrew.dev/v2/relay/keys',
        pinnedKeys: [{ ...(generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }) as object), kid: 'k1' }]
      },
      turn: { enabled: true, listenIp: '172.16.0.10', publicIp: '47.82.111.228', ...turn }
    },
    {}
  )
  if (!result.ok) throw new Error(result.errors.join('\n'))
  return result.config
}

/** coturn as the relay would start it, and an issuer over the same secret, both at the default settings. */
const world = (turn: Record<string, unknown> = {}) => {
  const config = configOf(turn)
  const text = renderCoturnConfig(coturnSettings(config, '/run/cookrew-relay'), SECRET)
  const clock = { s: START_S }
  const issuer = createTurnIssuer({
    secret: SECRET,
    host: HOST,
    port: config.turn.port,
    tlsPort: config.turn.tlsPort,
    ttlSeconds: config.turn.ttlSeconds,
    now: () => clock.s * 1000
  })
  return { config, coturn: createCoturnModel(limitsFromConfig(text)), issuer, clock }
}

let tuples = 0
/** An ALLOCATE from a fresh client 5-tuple. */
const allocate = (coturn: CoturnModel, issued: TurnCredentials, nowS: number) => {
  tuples += 1
  return coturn.allocate(`tuple-${tuples}`, issued.username, issued.credential, nowS)
}

describe('the model reads usernames as coturn 4.6.0 does', () => {
  it('takes the expiry from before the colon and counts quota under what follows it', () => {
    expect(restTimestamp('1800000900:b909e1d4fd3d55af')).toBe(1_800_000_900)
    expect(realUsername('1800000900:b909e1d4fd3d55af')).toBe('b909e1d4fd3d55af')
    // The other order coturn also reads.
    expect(restTimestamp('alice:1800000900')).toBe(1_800_000_900)
    expect(realUsername('alice:1800000900')).toBe('alice')
  })
})

describe('credentials from /v1/turn, at coturn', () => {
  it('are taken until they expire, and refused for a new allocation after', () => {
    const { coturn, issuer, config } = world()
    const issued = issuer.issue('owner')
    const expiry = START_S + config.turn.ttlSeconds
    expect(allocate(coturn, issued, START_S)).toMatchObject({ ok: true })
    expect(allocate(coturn, issued, expiry)).toMatchObject({ ok: true })
    expect(allocate(coturn, issued, expiry + 1)).toEqual({ ok: false, code: 401, reason: 'expired' })
  })

  it('are refused when made with another secret', () => {
    const { coturn } = world()
    const forged = createTurnIssuer({ secret: 'f'.repeat(64), host: HOST, port: 3478, tlsPort: 5349, ttlSeconds: 900, now: () => START_S * 1000 })
    expect(allocate(coturn, forged.issue('owner'), START_S)).toEqual({ ok: false, code: 401, reason: 'integrity' })
  })

  it('keep a running allocation refreshing past their expiry, so the lifetime bounds new allocations, not calls', () => {
    const { coturn, issuer, config } = world()
    const issued = issuer.issue('owner')
    const made = coturn.allocate('the-call', issued.username, issued.credential, START_S)
    expect(made.ok).toBe(true)
    // An hour past the credential's end, the same 5-tuple still refreshes.
    expect(START_S + 3600).toBeGreaterThan(START_S + config.turn.ttlSeconds)
    expect(coturn.refresh('the-call')).toBe(true)
  })
})

describe('quota, at coturn', () => {
  it('is one account’s, however many usernames it is handed', () => {
    const { coturn, issuer, clock, config } = world()
    const quota = config.turn.userQuota
    // A credential asked for every second: the username differs every time…
    const handed = Array.from({ length: quota + 4 }, (_, index) => {
      clock.s = START_S + index
      return issuer.issue('owner')
    })
    expect(new Set(handed.map((one) => one.username)).size).toBe(handed.length)
    // …and coturn counts every one of them under the same name.
    expect(new Set(handed.map((one) => realUsername(one.username))).size).toBe(1)
    const answers = handed.map((one) => allocate(coturn, one, clock.s))
    expect(answers.filter((answer) => answer.ok)).toHaveLength(quota)
    expect(answers.slice(quota)).toEqual(Array.from({ length: 4 }, () => ({ ok: false, code: 486, reason: 'Allocation Quota Reached' })))
  })

  it('leaves every other account its own', () => {
    const { coturn, issuer, config } = world()
    for (let index = 0; index < config.turn.userQuota; index += 1) allocate(coturn, issuer.issue('owner'), START_S)
    expect(allocate(coturn, issuer.issue('owner'), START_S).ok).toBe(false)
    expect(allocate(coturn, issuer.issue('neighbour'), START_S).ok).toBe(true)
  })

  it('is given back when an allocation ends', () => {
    const { coturn, issuer, config } = world({ userQuota: 1 })
    expect(config.turn.userQuota).toBe(1)
    const first = issuer.issue('owner')
    expect(coturn.allocate('only', first.username, first.credential, START_S).ok).toBe(true)
    expect(allocate(coturn, issuer.issue('owner'), START_S).ok).toBe(false)
    coturn.release('only')
    expect(allocate(coturn, issuer.issue('owner'), START_S).ok).toBe(true)
  })
})

describe('the whole server, at coturn', () => {
  it('stops at bps-capacity: each allocation reserves max-bps, the last what is left', () => {
    const { coturn, issuer, config } = world()
    const { bpsCapacity, maxBps } = config.turn
    const room = Math.ceil(bpsCapacity / maxBps)
    expect(room).toBeLessThan(config.turn.totalQuota)
    // Accounts enough that user-quota never decides it.
    const answers = Array.from({ length: room + 2 }, (_, index) => allocate(coturn, issuer.issue(`account-${index}`), START_S))
    expect(answers.slice(0, room).every((answer) => answer.ok)).toBe(true)
    expect(answers[room - 1]).toEqual({ ok: true, bps: bpsCapacity - (room - 1) * maxBps })
    expect(answers.slice(room)).toEqual([
      { ok: false, code: 486, reason: 'Allocation Bandwidth Quota Reached' },
      { ok: false, code: 486, reason: 'Allocation Bandwidth Quota Reached' }
    ])
  })

  it('stops at total-quota when that comes first', () => {
    const { coturn, issuer } = world({ totalQuota: 3 })
    const answers = Array.from({ length: 4 }, (_, index) => allocate(coturn, issuer.issue(`account-${index}`), START_S))
    expect(answers.map((answer) => answer.ok)).toEqual([true, true, true, false])
  })
})
