import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { accountTag, createTurnIssuer, turnPassword } from '../src/turn/credentials'
import { ensureSecret } from '../src/turn/secret'

/**
 * TURN CREDENTIALS, the way coturn's use-auth-secret checks them (the TURN
 * REST API): the username is `<expiry in unix seconds>:<tag>`, the password
 * base64(HMAC-SHA1(static-auth-secret, username)). The tag names the ACCOUNT
 * without saying its name: coturn counts user-quota under the part after the
 * ':' (turn-coturn.test.ts), so every device of an account shares one quota.
 * The secret itself stays in one 0600 file on the box.
 *
 * The known answers below were computed with openssl, not with node:
 *   printf '%s' '1700003600:0123456789abcdef' | openssl dgst -sha1 -hmac 'north-wind-secret' -binary | base64
 *   printf '%s' 'cookrew-turn-account:owner' | openssl dgst -sha256 -hmac 'north-wind-secret' | cut -c1-16
 *   printf '%s' '1700000900:b909e1d4fd3d55af' | openssl dgst -sha1 -hmac 'north-wind-secret' -binary | base64
 */

const SECRET = 'north-wind-secret'
const NOW = 1_700_000_000_000

describe('the password', () => {
  it('is base64(HMAC-SHA1(secret, username)) — a known answer', () => {
    expect(turnPassword(SECRET, '1700003600:0123456789abcdef')).toBe('AbhGg/oTPZvEm7Suz1CY9M56pts=')
    expect(turnPassword(SECRET, '1700000900:b909e1d4fd3d55af')).toBe('A7co/rg3t7uGr3yHuzrfrMypEtA=')
  })

  it('tags an account with 16 hex of HMAC-SHA256 — a known answer', () => {
    expect(accountTag(SECRET, 'owner')).toBe('b909e1d4fd3d55af')
    expect(accountTag(SECRET, 'someone-else')).not.toBe(accountTag(SECRET, 'owner'))
    expect(accountTag('another-secret', 'owner')).not.toBe(accountTag(SECRET, 'owner'))
  })
})

describe('an issuer', () => {
  const issuer = createTurnIssuer({ secret: SECRET, host: 'hk-1.relay.cookrew.dev', port: 3478, tlsPort: 5349, ttlSeconds: 3600, now: () => NOW })

  it('answers what RTCPeerConnection takes, plus the username, password and lifetime', () => {
    const issued = issuer.issue('owner')
    const username = '1700003600:b909e1d4fd3d55af'
    expect(issued).toEqual({
      iceServers: [
        {
          urls: [
            'stun:hk-1.relay.cookrew.dev:3478',
            'turn:hk-1.relay.cookrew.dev:3478?transport=udp',
            'turns:hk-1.relay.cookrew.dev:5349?transport=tcp'
          ],
          username,
          credential: turnPassword(SECRET, username)
        }
      ],
      username,
      credential: turnPassword(SECRET, username),
      ttlSeconds: 3600
    })
  })

  it('expires ttlSeconds from now, in whole unix seconds', () => {
    const later = createTurnIssuer({ secret: SECRET, host: 'h', port: 3478, tlsPort: 5349, ttlSeconds: 600, now: () => NOW + 999 })
    const issued = later.issue('owner')
    expect(Number(issued.username.split(':')[0])).toBe(Math.floor((NOW + 999) / 1000) + 600)
    expect(issued.ttlSeconds).toBe(600)
  })

  it('never puts the secret or the account’s name in what it answers', () => {
    const text = JSON.stringify(issuer.issue('owner'))
    expect(text).not.toContain(SECRET)
    expect(text).not.toMatch(/owner/)
  })

  it('brackets an IPv6 host', () => {
    const v6 = createTurnIssuer({ secret: SECRET, host: '[2001:db8::1]', port: 3478, tlsPort: 5349, ttlSeconds: 600 })
    expect(v6.issue('owner').iceServers[0].urls[0]).toBe('stun:[2001:db8::1]:3478')
  })
})

describe('the secret file', () => {
  let dir: string
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'relay-secret-'))
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('is made on first start, 0600, in a directory it makes', () => {
    const file = path.join(dir, 'state', 'turn-secret')
    const made = ensureSecret(file)
    expect(made.created).toBe(true)
    expect(made.secret).toMatch(/^[0-9a-f]{64}$/)
    expect(readFileSync(file, 'utf8').trim()).toBe(made.secret)
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    const again = ensureSecret(file)
    expect(again).toEqual({ secret: made.secret, created: false })
  })

  it('is read as written, without its trailing newline', () => {
    const file = path.join(dir, 'written')
    writeFileSync(file, `${'b'.repeat(48)}\n`, { mode: 0o600 })
    expect(ensureSecret(file).secret).toBe('b'.repeat(48))
  })

  it('is refused when it is too short, or holds more than one word', () => {
    const short = path.join(dir, 'short')
    writeFileSync(short, 'abc', { mode: 0o600 })
    expect(() => ensureSecret(short)).toThrow(/at least 32/)
    const two = path.join(dir, 'two')
    writeFileSync(two, `${'c'.repeat(40)} ${'d'.repeat(40)}`, { mode: 0o600 })
    expect(() => ensureSecret(two)).toThrow(/letters, digits/)
  })

  it.skipIf(process.platform === 'win32')('is refused when anyone but its owner may read it', () => {
    const open = path.join(dir, 'open')
    writeFileSync(open, 'e'.repeat(64))
    chmodSync(open, 0o644)
    expect(() => ensureSecret(open)).toThrow(/chmod 600/)
  })
})
