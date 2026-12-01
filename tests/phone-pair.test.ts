// A PHONE PAIRED WITH THE CODE (shared/phone-pair.ts, main/phone-pairing.ts): the claim, the
// committed secret, the six words both screens make on their own, and the box with the connect
// code that only the phone that claimed can open, and only after the owner said "same".
import { describe, expect, it } from 'vitest'
import {
  commitOf,
  handoffAddress,
  isPhonePairPath,
  newX25519,
  openHandoff,
  phonePairWords,
  PHONE_PAIR_PATHS,
  PHONE_PAIR_SECRET_BYTES,
  randomBytesOf,
  readClaimAnswer,
  toB64u,
  type PhoneHandoff
} from '../src/shared/phone-pair'
import { PHONE_CLAIM_MS, PHONE_CODE_GUESSES, PHONE_FAILS_BEFORE_PAUSE, PHONE_RESULT_MS, PhonePairing } from '../src/main/phone-pairing'

const PHONE = '11111111-2222-4333-8444-555555555555'
const OTHER = '99999999-2222-4333-8444-555555555555'
const MACHINE = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const CONSOLE = 'https://console.cookrew.dev'
const HANDOFF: PhoneHandoff = { url: `${CONSOLE}/d/${MACHINE}#code=abcDEF123`, machine: MACHINE }

/** The phone's half, as the console does it. */
async function phoneSide() {
  const key = await newX25519()
  const secret = randomBytesOf(PHONE_PAIR_SECRET_BYTES)
  const commit = await commitOf(key.pub, secret)
  return { key, secret, body: (code: string) => ({ code, pub: toB64u(key.pub), commit: toB64u(commit) }) }
}

function clock(start = 1_000_000) {
  let at = start
  return { now: () => at, move: (ms: number) => (at += ms) }
}

async function claimed(pairing: PhonePairing) {
  const phone = await phoneSide()
  const answer = await pairing.claimWith(PHONE, phone.body('abcd-efgh'), MACHINE)
  const read = readClaimAnswer(answer)
  if (read === null) throw new Error(`claim refused: ${JSON.stringify(answer)}`)
  return { phone, read }
}

describe('the ceremony, end to end', () => {
  it('makes the same words on both screens and a box only the phone opens, after "same"', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCD-EFGH', Date.now() + 60_000)
    expect(pairing.armed()).toBe(true)
    const { phone, read } = await claimed(pairing)
    expect(pairing.armed()).toBe(false)
    expect(read.machine).toBe(MACHINE)
    // Nothing to show before the secret: the Mac must not make words a middleman could aim at.
    expect(pairing.waiting()).toBeNull()
    expect(pairing.result(PHONE)).toEqual({ state: 'waiting' })
    expect(await pairing.reveal(PHONE, toB64u(phone.secret))).toBe(true)
    const words = { phone: phone.key.pub, mac: read.mac, nonce: read.nonce, secret: phone.secret }
    const onPhone = (await phonePairWords(words)).words
    expect(pairing.waiting()).toEqual({ deviceId: PHONE, name: null, words: onPhone })
    expect(pairing.result(PHONE)).toEqual({ state: 'waiting' })
    expect(await pairing.release(PHONE, HANDOFF)).toBe(true)
    const result = pairing.result(PHONE)
    expect(result?.state).toBe('ready')
    const box = result?.state === 'ready' ? result.box : null
    // The box holds no plain code.
    expect(JSON.stringify(box)).not.toContain('abcDEF123')
    const opened = await openHandoff(phone.key.privateKey, words, MACHINE, box)
    expect(opened).toEqual(HANDOFF)
    expect(handoffAddress(opened!, CONSOLE)).toBe(HANDOFF.url)
  })

  it('a key swapped in the middle gives other words on each screen, and the box opens for nobody but the key it was sealed to', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCDEFGH', Date.now() + 60_000)
    const phone = await phoneSide()
    // The middle claims the Mac with a key of its own, and answers the phone with another.
    const middle = await phoneSide()
    const atMac = readClaimAnswer(await pairing.claimWith(PHONE, middle.body('ABCDEFGH'), MACHINE))!
    await pairing.reveal(PHONE, toB64u(middle.secret))
    const fake = await newX25519()
    const toPhone = { mac: fake.pub, nonce: randomBytesOf(16) }
    const phoneWords = (await phonePairWords({ phone: phone.key.pub, mac: toPhone.mac, nonce: toPhone.nonce, secret: phone.secret })).words
    expect(pairing.waiting()?.words).not.toEqual(phoneWords)
    // Had the owner said "same" anyway, the box is for the middle's key, and the phone cannot open it with its own.
    await pairing.release(PHONE, HANDOFF)
    const result = pairing.result(PHONE)
    const box = result?.state === 'ready' ? result.box : null
    expect(await openHandoff(phone.key.privateKey, { phone: phone.key.pub, mac: atMac.mac, nonce: atMac.nonce, secret: phone.secret }, MACHINE, box)).toBeNull()
  })
})

describe('the code', () => {
  it('is one claim, burned after a few wrong ones, and ends', async () => {
    const time = clock()
    const pairing = new PhonePairing({ now: time.now })
    pairing.arm('ABCD-EFGH', time.now() + 60_000)
    const phone = await phoneSide()
    for (let i = 1; i < PHONE_CODE_GUESSES; i += 1) expect(await pairing.claimWith(PHONE, phone.body('WRONGWRG'), MACHINE)).toEqual({ ok: false, reason: 'wrong' })
    expect(await pairing.claimWith(PHONE, phone.body('WRONGWRG'), MACHINE)).toEqual({ ok: false, reason: 'burned' })
    expect(await pairing.claimWith(PHONE, phone.body('ABCDEFGH'), MACHINE)).toEqual({ ok: false, reason: 'no-code' })
    pairing.arm('ZZZZ-ZZZZ', time.now() + 1000)
    time.move(2000)
    expect(await pairing.claimWith(PHONE, phone.body('ZZZZZZZZ'), MACHINE)).toEqual({ ok: false, reason: 'expired' })
  })

  it('takes the code typed any way a person types it, and only once', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCD-EFGH', Date.now() + 60_000)
    const phone = await phoneSide()
    expect((await pairing.claimWith(PHONE, phone.body(' abcd efgh '), MACHINE)).ok).toBe(true)
    expect(await pairing.claimWith(OTHER, phone.body('ABCDEFGH'), MACHINE)).toEqual({ ok: false, reason: 'no-code' })
  })

  it('is claimed only through the relay, which names the device', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCDEFGH', Date.now() + 60_000)
    const phone = await phoneSide()
    expect(await pairing.claimWith(null, phone.body('ABCDEFGH'), MACHINE)).toEqual({ ok: false, reason: 'no-device' })
    // The code still stands for the phone the relay names.
    expect(pairing.armed()).toBe(true)
  })

  it('refuses a body that is not a key and a commitment', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCDEFGH', Date.now() + 60_000)
    expect(await pairing.claimWith(PHONE, { code: 'ABCDEFGH', pub: 'short', commit: 'x' }, MACHINE)).toEqual({ ok: false, reason: 'malformed' })
  })
})

describe('after the claim', () => {
  it('answers only the device that claimed', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCDEFGH', Date.now() + 60_000)
    const { phone } = await claimed(pairing)
    expect(await pairing.reveal(OTHER, toB64u(phone.secret))).toBe(false)
    expect(pairing.result(OTHER)).toBeNull()
    expect(await pairing.reveal(PHONE, toB64u(phone.secret))).toBe(true)
    expect(await pairing.release(OTHER, HANDOFF)).toBe(false)
    expect(pairing.result(OTHER)).toBeNull()
  })

  it('drops the claim when the secret does not open the commitment', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCDEFGH', Date.now() + 60_000)
    await claimed(pairing)
    expect(await pairing.reveal(PHONE, toB64u(randomBytesOf(PHONE_PAIR_SECRET_BYTES)))).toBe(false)
    expect(pairing.waiting()).toBeNull()
    expect(pairing.result(PHONE)).toBeNull()
  })

  it('makes no box before the words are shown', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCDEFGH', Date.now() + 60_000)
    await claimed(pairing)
    expect(await pairing.release(PHONE, HANDOFF)).toBe(false)
    expect(pairing.result(PHONE)).toEqual({ state: 'waiting' })
  })

  it('"not the same" tells the phone and makes nothing; the answer is let go after a while', async () => {
    const time = clock()
    const pairing = new PhonePairing({ now: time.now })
    pairing.arm('ABCDEFGH', time.now() + 60_000)
    const { phone } = await claimed(pairing)
    await pairing.reveal(PHONE, toB64u(phone.secret))
    pairing.refuse(PHONE)
    expect(pairing.waiting()).toBeNull()
    expect(pairing.result(PHONE)).toEqual({ state: 'refused' })
    expect(await pairing.release(PHONE, HANDOFF)).toBe(false)
    time.move(PHONE_RESULT_MS + 1)
    expect(pairing.result(PHONE)).toBeNull()
  })

  it('a new code ends a claim nobody answered', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCDEFGH', Date.now() + 60_000)
    const { phone } = await claimed(pairing)
    await pairing.reveal(PHONE, toB64u(phone.secret))
    pairing.arm('HGFEDCBA', Date.now() + 60_000)
    expect(pairing.waiting()).toBeNull()
  })
})

describe('what the phone follows', () => {
  it('only an address on the console, at that machine, with a code in its fragment or none', () => {
    const at = (url: string): string | null => handoffAddress({ url, machine: MACHINE }, CONSOLE)
    expect(at(`${CONSOLE}/d/${MACHINE}#code=x`)).not.toBeNull()
    expect(at(`https://evil.example/d/${MACHINE}#code=x`)).toBeNull()
    expect(at(`${CONSOLE}/d/${OTHER}#code=x`)).toBeNull()
    expect(at(`${CONSOLE}/d/${MACHINE}?next=x#code=x`)).toBeNull()
    expect(at(`${CONSOLE}/d/${MACHINE}`)).not.toBeNull()
    expect(at(`${CONSOLE}/d/${MACHINE}#next=x`)).toBeNull()
    expect(at('javascript:alert(1)')).toBeNull()
  })

  it('opens no box made for another machine', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCDEFGH', Date.now() + 60_000)
    const { phone, read } = await claimed(pairing)
    await pairing.reveal(PHONE, toB64u(phone.secret))
    await pairing.release(PHONE, HANDOFF)
    const result = pairing.result(PHONE)
    const words = { phone: phone.key.pub, mac: read.mac, nonce: read.nonce, secret: phone.secret }
    expect(await openHandoff(phone.key.privateKey, words, OTHER, result?.state === 'ready' ? result.box : null)).toBeNull()
  })

  it('four POST routes and nothing else are the phone’s', () => {
    for (const path of Object.values(PHONE_PAIR_PATHS)) expect(isPhonePairPath('POST', path)).toBe(true)
    expect(isPhonePairPath('GET', PHONE_PAIR_PATHS.claim)).toBe(false)
    expect(isPhonePairPath('POST', '/api/pair/phone/claimx')).toBe(false)
  })
})

describe('after the security review (2026-11-30)', () => {
  it('holds the box back until the registry kept the phone, and serves nothing if the keep was refused', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCDEFGH', Date.now() + 60_000)
    const { phone } = await claimed(pairing)
    await pairing.reveal(PHONE, toB64u(phone.secret))
    expect(await pairing.seal(PHONE, HANDOFF)).toBe(true)
    expect(pairing.result(PHONE)).toEqual({ state: 'waiting' })
    pairing.refuse(PHONE)
    expect(pairing.result(PHONE)).toEqual({ state: 'refused' })
    expect(pairing.publish(PHONE)).toBe(false)
  })

  it('serves the box once kept, and a closed dialog does not take a served box from the phone', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCDEFGH', Date.now() + 60_000)
    const { phone } = await claimed(pairing)
    await pairing.reveal(PHONE, toB64u(phone.secret))
    await pairing.seal(PHONE, HANDOFF)
    expect(pairing.publish(PHONE)).toBe(true)
    pairing.clear()
    expect(pairing.result(PHONE)?.state).toBe('ready')
    expect(pairing.armed()).toBe(false)
  })

  it('a closed dialog drops a claim nobody answered', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCDEFGH', Date.now() + 60_000)
    const { phone } = await claimed(pairing)
    await pairing.reveal(PHONE, toB64u(phone.secret))
    pairing.clear()
    expect(pairing.waiting()).toBeNull()
  })

  it('shows the owner the name the relay gave the device that claimed', async () => {
    const pairing = new PhonePairing()
    pairing.arm('ABCDEFGH', Date.now() + 60_000)
    const phone = await phoneSide()
    await pairing.claimWith(PHONE, phone.body('ABCDEFGH'), MACHINE, 'iPhone 17')
    await pairing.reveal(PHONE, toB64u(phone.secret))
    expect(pairing.waiting()?.name).toBe('iPhone 17')
  })

  it('counts neither a malformed claim nor one with no code on offer, and pauses only the device that guessed', async () => {
    const time = clock()
    const pairing = new PhonePairing({ now: time.now })
    const phone = await phoneSide()
    for (let i = 0; i < PHONE_FAILS_BEFORE_PAUSE + 5; i += 1) {
      expect((await pairing.claimWith(OTHER, phone.body('NOTHINGX'), MACHINE)).ok).toBe(false)
      expect((await pairing.claimWith(OTHER, { code: 'x' }, MACHINE)).ok).toBe(false)
    }
    pairing.arm('ABCDEFGH', time.now() + 60_000)
    expect((await pairing.claimWith(PHONE, phone.body('ABCDEFGH'), MACHINE)).ok).toBe(true)
    // Wrong codes from one device pause that device, never the phone that has the right one.
    for (let round = 0; round < PHONE_FAILS_BEFORE_PAUSE; round += 1) {
      pairing.arm('ZZZZZZZZ', time.now() + 60_000)
      await pairing.claimWith(OTHER, phone.body('WRONGWRG'), MACHINE)
    }
    expect(await pairing.claimWith(OTHER, phone.body('ZZZZZZZZ'), MACHINE)).toEqual({ ok: false, reason: 'paused' })
    pairing.arm('YYYYYYYY', time.now() + 60_000)
    expect((await pairing.claimWith(PHONE, phone.body('YYYYYYYY'), MACHINE)).ok).toBe(true)
  })

  it('lets a claim go when the registry would have removed the phone anyway', async () => {
    const time = clock()
    const pairing = new PhonePairing({ now: time.now })
    pairing.arm('ABCDEFGH', time.now() + 60_000)
    const { phone } = await claimed(pairing)
    await pairing.reveal(PHONE, toB64u(phone.secret))
    time.move(PHONE_CLAIM_MS + 1)
    expect(pairing.waiting()).toBeNull()
    expect(PHONE_CLAIM_MS).toBeLessThanOrEqual(5 * 60 * 1000)
  })
})
