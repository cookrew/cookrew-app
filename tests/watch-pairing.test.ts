import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { expectMode } from './support/file-mode'
import { createDecipheriv, createHmac } from 'node:crypto'
import {
  WATCH_PREVIOUS_GRACE_MS,
  WATCH_CODE_GUESSES,
  WATCH_CODE_TTL_MS,
  WATCH_FAILS_BEFORE_PAUSE,
  WATCH_PAUSE_MS,
  WatchPairing,
  sealAddresses,
  watchProofAt,
  watchProof
} from '../src/main/watch-pairing'
import { handleWatchHello, setWatchHost, watchSealedRouteAllowed } from '../src/main/watch-routes'

/** The open hello, asked as a watch asks it. */
const helloOf = (path: string, arrivedAt?: string): { status: number; body: Record<string, unknown> } => {
  const said = { status: 0, body: {} as Record<string, unknown> }
  const response = { writeHead: (status: number) => ((said.status = status), response), end: (text: string) => void (said.body = JSON.parse(text)), setHeader: () => undefined } as never
  expect(handleWatchHello(response, new URL(path, 'http://mac'), 'GET', '/api/watch/hello', arrivedAt)).toBe(true)
  return said
}

const fresh = (start = 1000): { pairing: WatchPairing; file: string; clock: { now: number } } => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'watch-pair-')), 'watch-token')
  const clock = { now: start }
  return { pairing: new WatchPairing({ file, now: () => clock.now }), file, clock }
}
const wrong = (code: string): string => (code === '000000' ? '000001' : '000000')

describe('a watch pairs with six digits', () => {
  it('a code gives a token once, kept 0600, and the token opens only while it stands', () => {
    const { pairing, file } = fresh()
    expect(pairing.paired).toBe(false)
    const { code } = pairing.mintCode()
    expect(code).toMatch(/^\d{6}$/)
    const claim = pairing.claim(code)
    if (!claim.ok) throw new Error('claim failed')
    expect(pairing.accepts(claim.token)).toBe(true)
    expect(pairing.accepts(`${claim.token}x`)).toBe(false)
    expect(pairing.accepts(null)).toBe(false)
    expectMode(file, 0o600)
    expect(readFileSync(file, 'utf8').split('\n')).toEqual([claim.token, '', pairing.addressKey, ''])
    expect(pairing.claim(code)).toEqual({ ok: false, reason: 'no-code' })
    pairing.unpair()
    expect(pairing.accepts(claim.token)).toBe(false)
  })

  it('survives a restart of the app', () => {
    const { pairing, file } = fresh()
    const claim = pairing.claim(pairing.mintCode().code)
    if (!claim.ok) throw new Error('claim failed')
    expect(new WatchPairing({ file }).accepts(claim.token)).toBe(true)
  })

  it('a new claim replaces the old watch', () => {
    const { pairing } = fresh()
    const first = pairing.claim(pairing.mintCode().code)
    const second = pairing.claim(pairing.mintCode().code)
    if (!first.ok || !second.ok) throw new Error('claim failed')
    expect(pairing.accepts(first.token)).toBe(false)
    expect(pairing.accepts(second.token)).toBe(true)
  })

  it('a code ends after five minutes', () => {
    const { pairing, clock } = fresh()
    const { code } = pairing.mintCode()
    expect(pairing.pending()).not.toBeNull()
    clock.now += WATCH_CODE_TTL_MS
    expect(pairing.pending()).toBeNull()
    expect(pairing.claim(code)).toEqual({ ok: false, reason: 'expired' })
  })

  it('five wrong guesses burn the code, the right one included', () => {
    const { pairing } = fresh()
    const { code } = pairing.mintCode()
    for (let i = 1; i < WATCH_CODE_GUESSES; i += 1) expect(pairing.claim(wrong(code))).toEqual({ ok: false, reason: 'wrong' })
    expect(pairing.claim(wrong(code))).toEqual({ ok: false, reason: 'burned' })
    expect(pairing.claim(code)).toEqual({ ok: false, reason: 'no-code' })
  })

  it('anything but a string of digits is a wrong guess, not a crash', () => {
    const { pairing } = fresh()
    pairing.mintCode()
    for (const junk of [123456, null, {}, '']) expect(pairing.claim(junk)).toEqual({ ok: false, reason: 'wrong' })
  })

  it('failed claims from anyone pause claiming for everyone', () => {
    const { pairing, clock } = fresh()
    for (let i = 0; i < WATCH_FAILS_BEFORE_PAUSE; i += 1) pairing.claim('000000')
    const { code } = pairing.mintCode()
    expect(pairing.claim(code)).toEqual({ ok: false, reason: 'paused' })
    clock.now += WATCH_PAUSE_MS
    expect(pairing.claim(code).ok).toBe(true)
  })
})

describe('a join code doubles as the claim', () => {
  const later = (clock: { now: number }): number => clock.now + 10 * 60 * 1000

  it('claims with the code the account minted, however it is typed', () => {
    const { pairing, clock } = fresh()
    pairing.arm('K7QM-2XPD', later(clock))
    const claim = pairing.claim('k7qm 2xpd')
    if (!claim.ok) throw new Error('claim failed')
    expect(pairing.accepts(claim.token)).toBe(true)
    expect(pairing.claim('K7QM2XPD')).toEqual({ ok: false, reason: 'no-code' })
  })

  it('lasts as long as the registry said, not the six digits\' five minutes', () => {
    const { pairing, clock } = fresh()
    const expiresAt = later(clock)
    pairing.arm('K7QM-2XPD', expiresAt)
    clock.now += WATCH_CODE_TTL_MS
    expect(pairing.pending()).toEqual({ expiresAt })
    clock.now = expiresAt
    expect(pairing.claim('K7QM-2XPD')).toEqual({ ok: false, reason: 'expired' })
  })

  it('replaces six digits on offer, and six digits replace it', () => {
    const { pairing, clock } = fresh()
    const { code } = pairing.mintCode()
    pairing.arm('K7QM-2XPD', later(clock))
    expect(pairing.claim(code)).toEqual({ ok: false, reason: 'wrong' })
    const next = pairing.mintCode()
    expect(pairing.claim('K7QM-2XPD')).toEqual({ ok: false, reason: 'wrong' })
    expect(pairing.claim(next.code).ok).toBe(true)
  })

  it('five wrong guesses burn it too', () => {
    const { pairing, clock } = fresh()
    pairing.arm('K7QM-2XPD', later(clock))
    for (let i = 1; i < WATCH_CODE_GUESSES; i += 1) pairing.claim('AAAA-AAAA')
    expect(pairing.claim('AAAA-AAAA')).toEqual({ ok: false, reason: 'burned' })
    expect(pairing.claim('K7QM-2XPD')).toEqual({ ok: false, reason: 'no-code' })
  })
})

describe('a Mac proves it holds the token without sending it', () => {
  it('signs a nonce with the token, as the wrist checks it', () => {
    const { pairing } = fresh()
    const claim = pairing.claim(pairing.mintCode().code)
    if (!claim.ok) throw new Error('claim failed')
    const expected = createHmac('sha256', claim.token).update('cookrew-watch-hello/1 nonce-0123456789abcdef').digest('base64url')
    expect(pairing.proof('nonce-0123456789abcdef')).toBe(expected)
  })

  it('matches the vector the Swift side is tested against', () => {
    expect(watchProof('mac-token', 'nonce-0123456789abcdef')).toBe('cBtQe4csbmPvxeVVg4OJ0NkU0FBGhTBQIZcCGH5GFX8')
  })

  it('names the address it was asked at, by the vector the Swift side is tested against', () => {
    expect(watchProofAt('mac-token', 'nonce-0123456789abcdef', '192.168.2.40')).toBe('S176X51LiXBJxKnJJgUtLMD78QSKViIQqLS2UtzADKE')
  })

  it('is given only at an address this Mac has now, whatever Host the question came with', async () => {
    const { pairing } = fresh()
    if (!pairing.claim(pairing.mintCode().code).ok) throw new Error('claim failed')
    let own = ['127.0.0.1', '192.168.2.40', '192-168-2-40.a1b2c3d4-0000-4000-8000-000000000001.d.cookrew.dev']
    setWatchHost({ pairing, bases: () => [], hosts: () => own } as never)
    try {
      const at = (host: string, arrivedAt = '192.168.2.40') => helloOf(`/api/watch/hello?n=nonce-0123456789abcdef&at=${encodeURIComponent(host)}`, arrivedAt)
      expect(at('192.168.2.40')).toEqual({ status: 200, body: { proofAt: pairing.proofAt('nonce-0123456789abcdef', '192.168.2.40') } })
      expect(at('192-168-2-40.a1b2c3d4-0000-4000-8000-000000000001.d.cookrew.dev').status).toBe(200)
      expect(at('elsewhere.example').status).toBe(404)
      expect(at('').status).toBe(404)
      // On two networks: each address is proved only to a question that came in on it, by its number or its name.
      own = [...own, '10.0.0.7', '10-0-0-7.a1b2c3d4-0000-4000-8000-000000000001.d.cookrew.dev', 'mac.example.ts.net']
      expect(at('192.168.2.40', '::ffff:192.168.2.40').status).toBe(200)
      for (const host of ['10.0.0.7', '10.0.0.7.', '10-0-0-7.a1b2c3d4-0000-4000-8000-000000000001.d.cookrew.dev']) {
        expect(at(host).status).toBe(404)
        expect(at(host, '10.0.0.7').status).toBe(200)
      }
      expect(at('192.168.2.40', '127.0.0.1').status).toBe(404) // down the relay's bridge
      expect(at('mac.example.ts.net', '100.64.1.2').status).toBe(200)
      // The router gave the Mac another address: whoever has the old one gets no proof for it.
      own = ['127.0.0.1', '192.168.2.77']
      const gone = at('192.168.2.40')
      expect(gone.status).toBe(404)
      expect(JSON.stringify(gone.body)).not.toContain('proof')
    } finally {
      setWatchHost(null)
    }
  })

  it('has nothing to prove with no watch paired', () => {
    expect(fresh().pairing.proof('nonce-0123456789abcdef')).toBeNull()
  })
})

describe('a Mac says where it is, for its watch alone', () => {
  const NONCE = 'nonce-0123456789abcdef'
  const BASES = [{ kind: 'lan' as const, url: 'http://192.168.2.40:8639' }]
  const open = (sealed: string, token: string, nonce: string): unknown => {
    const all = Buffer.from(sealed, 'base64url')
    const cipher = createDecipheriv('aes-256-gcm', createHmac('sha256', token).update(`cookrew-watch-addresses/1 ${nonce}`).digest(), all.subarray(0, 12))
    cipher.setAuthTag(all.subarray(-16))
    return JSON.parse(Buffer.concat([cipher.update(all.subarray(12, -16)), cipher.final()]).toString('utf8'))
  }

  it('matches the vector the Swift side opens', () => {
    expect(sealAddresses('mac-address-key-01', NONCE, BASES, Buffer.from('000102030405060708090a0b', 'hex'))).toBe('AAECAwQFBgcICQoLzembqZCNke-Img1IAi4ByWpAeIZm6UZzb3-MfRKU78ugQOH46oUdqEU5OI4hrnlk7-aI1Q6IVCORgKPq_C8yd2U')
  })

  it('adds the list to a hello that asks for it, under the address key and that nonce, and in no words anybody else reads', async () => {
    const { pairing } = fresh()
    const claim = pairing.claim(pairing.mintCode().code)
    if (!claim.ok) throw new Error('claim failed')
    setWatchHost({ pairing, bases: () => BASES } as never)
    try {
      const { status, body } = helloOf(`/api/watch/hello?n=${NONCE}&addresses=1`)
      expect(status).toBe(200)
      expect(body.proof).toBe(pairing.proof(NONCE))
      expect(JSON.stringify(body)).not.toContain('192.168')
      expect(open(String(body.addresses), String(pairing.addressKey), NONCE)).toEqual(BASES)
      expect(() => open(String(body.addresses), String(pairing.addressKey), 'another-nonce-012345')).toThrow()
      // Every request hands the token to the machine it goes to: it neither reads a list nor makes one.
      expect(() => open(String(body.addresses), claim.token, NONCE)).toThrow()
      // A watch from before reads 512 bytes at most: it is sent what it was always sent.
      expect((helloOf(`/api/watch/hello?n=${NONCE}`)).body).toEqual({ proof: pairing.proof(NONCE) })
    } finally {
      setWatchHost(null)
    }
  })

  it('has an address key of its own: brought by the claim, kept over a restart, new with a new token, gone with the watch', () => {
    const { pairing, file } = fresh()
    expect(pairing.addressKey).toBeNull()
    const claim = pairing.claim(pairing.mintCode().code)
    if (!claim.ok) throw new Error('claim failed')
    const first = pairing.addressKey
    expect(first).toMatch(/^[A-Za-z0-9_-]{32}$/)
    expect(first).not.toBe(claim.token)
    expect(new WatchPairing({ file }).addressKey).toBe(first)
    const next = pairing.rekey(claim.token)
    const second = pairing.addressKey
    expect(second).not.toBe(first)
    // Asked again with the old token (the answer was lost): the same pair.
    expect(pairing.rekey(claim.token)).toBe(next)
    expect(pairing.addressKey).toBe(second)
    const again = new WatchPairing({ file })
    expect([again.accepts(next), again.addressKey, again.accountDeviceId]).toEqual([true, second, null])
    pairing.unpair()
    expect(pairing.addressKey).toBeNull()
  })

  it('says no list to a watch paired before there was a key', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'watch-old-')), 'watch-token')
    writeFileSync(file, 'a-token-of-the-day-before\naaaa-watch\n')
    const pairing = new WatchPairing({ file })
    expect(pairing.accepts('a-token-of-the-day-before')).toBe(true)
    expect(pairing.accountDeviceId).toBe('aaaa-watch')
    expect(pairing.addressKey).toBeNull()
    expect(pairing.addresses(NONCE, BASES)).toBeNull()
  })

  it('may be asked inside the watch\'s sealed session', () => {
    expect(watchSealedRouteAllowed('GET', `/api/watch/hello?n=${NONCE}&addresses=1`)).toBe(true)
    expect(watchSealedRouteAllowed('POST', '/api/watch/hello')).toBe(false)
  })
})

describe('how the sheet knows a watch arrived', () => {
  it('counts claims, so a code that merely went away is not an arrival', () => {
    const { pairing } = fresh()
    expect(pairing.claims).toBe(0)
    const { code } = pairing.mintCode()
    for (let i = 0; i < WATCH_CODE_GUESSES; i += 1) pairing.claim('000')
    expect(pairing.claims).toBe(0)
    expect(pairing.claim(pairing.mintCode().code).ok).toBe(true)
    expect(pairing.claims).toBe(1)
    expect(code).toMatch(/^\d{6}$/)
  })
})

describe('a watch let in by its account pass', () => {
  it('gets a token of its own, with no code, and the token is what opens the routes', () => {
    const pairing = new WatchPairing({ file: path.join(mkdtempSync(path.join(tmpdir(), 'watch-enter-')), 'watch-token') })
    const token = pairing.enter('cccc-watch')
    expect(token).toMatch(/^[A-Za-z0-9_-]{24,}$/)
    expect(pairing.paired).toBe(true)
    expect(pairing.accepts(token)).toBe(true)
    expect(pairing.claims).toBe(1)
  })
})

describe('a watch the account revoked', () => {
  it('loses this machine with it: its token stops, and a watch paired by digits is left alone', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'watch-revoked-'))
    const pairing = new WatchPairing({ file: path.join(dir, 'watch-token') })
    const token = pairing.enter('aaaa-watch')
    expect(pairing.revoked(['someone-else'])).toBe(false)
    expect(pairing.accepts(token)).toBe(true)
    expect(pairing.revoked(['aaaa-watch'])).toBe(true)
    expect(pairing.accepts(token)).toBe(false)
    // It is remembered across a restart, so a revocation later still finds it.
    const again = new WatchPairing({ file: path.join(dir, 'watch-token') })
    const second = again.enter('bbbb-watch')
    expect(new WatchPairing({ file: path.join(dir, 'watch-token') }).revoked(['bbbb-watch'])).toBe(true)
    expect(second.length).toBeGreaterThan(16)
  })
})

describe('a watch that claimed its first machine down the relay', () => {
  it('is known there by its account device, so revoking it ends that token too', () => {
    const pairing = new WatchPairing({ file: path.join(mkdtempSync(path.join(tmpdir(), 'watch-claim-')), 'watch-token') })
    const { code } = pairing.mintCode()
    const claim = pairing.claim(code, 'dddd-watch')
    if (!claim.ok) throw new Error('claim failed')
    expect(pairing.revoked(['dddd-watch'])).toBe(true)
    expect(pairing.accepts(claim.token)).toBe(false)
  })
})

describe('trading the watch token', () => {
  it('the old token serves until the new is used and a minute after; a trade asked again gives the same new token', () => {
    const { pairing, clock } = fresh()
    const { code } = pairing.mintCode()
    const claim = pairing.claim(code)
    if (!claim.ok) throw new Error('no claim')
    const old = claim.token
    expect(pairing.rekey('not-it')).toBeNull()
    const next = pairing.rekey(old)
    expect(next).not.toBeNull()
    expect(pairing.rekey(old)).toBe(next)
    expect(pairing.accepts(old)).toBe(true)
    expect(pairing.accepts(next)).toBe(true)
    clock.now += WATCH_PREVIOUS_GRACE_MS - 1
    expect(pairing.accepts(old)).toBe(true)
    clock.now += 2
    expect(pairing.accepts(old)).toBe(false)
    expect(pairing.rekey(old)).toBeNull()
    expect(pairing.accepts(next)).toBe(true)
  })
})


describe('a forgotten watch', () => {
  it('takes what else was held for it along, by whichever road it was forgotten', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'watch-pair-')), 'watch-token')
    let forgotten = 0
    const pairing = new WatchPairing({ file, forgotten: () => (forgotten += 1) })
    const claim = pairing.claim(pairing.mintCode().code)
    if (!claim.ok) throw new Error('claim failed')
    expect(forgotten).toBe(0)
    // The window's channel, a phone's or the console's route, a rotation: all of them are unpair.
    pairing.unpair()
    expect(forgotten).toBe(1)
    expect(pairing.accepts(claim.token)).toBe(false)
  })

  it('a hook that fails does not leave the token standing', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'watch-pair-')), 'watch-token')
    const pairing = new WatchPairing({
      file,
      forgotten: () => {
        throw new Error('the seal keys could not be written')
      }
    })
    const claim = pairing.claim(pairing.mintCode().code)
    if (!claim.ok) throw new Error('claim failed')
    expect(() => pairing.unpair()).not.toThrow()
    expect(pairing.accepts(claim.token)).toBe(false)
    expect(pairing.paired).toBe(false)
  })
})
