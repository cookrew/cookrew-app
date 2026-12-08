import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createRegistry } from '../registry/src/server'
import { RegistryStore } from '../registry/src/store'
import { TransparencyLog } from '../registry/src/log'
import { IdentityService } from '../registry/src/identity'
import { DoorStore } from '../registry/src/doors'
import { StarStore } from '../registry/src/stars'
import { createV2 } from '../registry/src/v2-routes'
import { base32Decode, totpAt, TOTP_STEP_MS } from '../registry/src/v2-totp'
import { qrRows } from '../registry/src/v2-qr'
import { b64u, ed25519, getAssertion, GET_FLAGS_VERIFIED, makeCredential, p256, type Pair } from './support/webauthn'

/**
 * PHASE 4 OVER HTTP — the sign-in ladder, every route, on the real router.
 *
 * The units are proved next door (RFC vectors for the codes, real keys for
 * the passkeys, a bounded decoder for the CBOR). This is the SERVER: what a
 * new device is told when a password is not enough, what each rung answers,
 * what the approving Mac sees, and what "not me" does to everything else.
 *
 * The whole file is one story told from both ends — a stranger's browser at
 * the sheet, and the owner's desktop holding a token.
 */

const PASSWORD = 'correct horse battery staple'

const device = (kind: 'desktop' | 'phone' | 'browser' = 'browser', name = 'Chrome on macOS') => ({
  id: randomUUID(),
  kind,
  name,
  jwk: { kty: 'OKP', crv: 'Ed25519', x: 'Zm9vYmFyZm9vYmFyZm9vYmFyZm9vYmFyZm9vYmFyYWE' }
})

interface Up {
  origin: string
  rpId: string
  close: () => Promise<void>
}

async function up(): Promise<Up> {
  const dir = mkdtempSync(path.join(tmpdir(), 'v2-ladder-'))
  const server: Server = createRegistry({
    store: new RegistryStore(dir),
    log: new TransparencyLog(dir),
    identity: new IdentityService(dir),
    doors: new DoorStore(dir, { allowPrivate: true }),
    stars: new StarStore(dir),
    // Loose limits: this file is about the ladder, and the per-IP sign-in
    // limiter has its own proof in registry-v2-http.
    v2: createV2(dir, { secondStep: 'legacy', freshWindowMs: 0, limits: { accountsPerMinute: 1000, sessionsPerMinute: 1000 } })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    origin: `http://127.0.0.1:${port}`,
    rpId: '127.0.0.1',
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(() => {
          rmSync(dir, { recursive: true, force: true })
          resolve()
        })
      })
  }
}

let site: Up
beforeAll(async () => {
  site = await up()
})
afterAll(async () => {
  await site.close()
})

const call = (method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(`${site.origin}${p}`, {
    method,
    headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual'
  })
const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` })
const bodyOf = async <T>(res: Response): Promise<T> => (await res.json()) as T

interface Owner {
  username: string
  deviceId: string
  token: string
}

let minted = 0
/** An account with one desktop on it, signed in. */
async function claim(): Promise<Owner> {
  const username = `owner${++minted}`
  const d = device('desktop', 'MacBook Pro')
  const res = await call('POST', '/v2/accounts', { username, password: PASSWORD, device: d })
  expect(res.status).toBe(201)
  const out = await bodyOf<{ deviceId: string; session: { token: string } }>(res)
  return { username, deviceId: out.deviceId, token: out.session.token }
}

/* ── factors, as the /me page adds them ───────────────────────────────────── */

async function addTotp(owner: Owner): Promise<string> {
  const res = await call('POST', '/v2/me/totp/enrol', { current: PASSWORD }, bearer(owner.token))
  expect(res.status).toBe(201)
  const { secret, otpauth } = await bodyOf<{ secret: string; otpauth: string }>(res)
  expect(otpauth).toContain(`otpauth://totp/cookrew.dev:${owner.username}`)
  // Confirmed with the step BEFORE this one. A code is single use now, and
  // confirming with the current one would spend the code every test below
  // then reaches for.
  const code = codeFor(secret, -1)
  expect((await call('POST', '/v2/me/totp/confirm', { code }, bearer(owner.token))).status).toBe(204)
  return secret
}

const codeFor = (secret: string, shift = 0): string =>
  totpAt(base32Decode(secret) as Buffer, Date.now() + shift * TOTP_STEP_MS)

async function addPasskey(owner: Owner, pair: Pair, credentialId = randomBytes(20)): Promise<Buffer> {
  const options = await call('POST', '/v2/me/passkeys/options', { current: PASSWORD }, bearer(owner.token))
  expect(options.status).toBe(200)
  const { challenge } = await bodyOf<{ challenge: string }>(options)
  const credential = makeCredential({
    pair,
    credentialId,
    challenge,
    origin: site.origin,
    rpId: site.rpId
  })
  const added = await call('POST', '/v2/me/passkeys', { name: 'This Mac', credential }, bearer(owner.token))
  expect(added.status).toBe(201)
  return credentialId
}

/** The password step, expecting the ladder. */
async function askForStep(
  owner: Owner,
  d: ReturnType<typeof device> = device()
): Promise<{ pending: string; next: string[]; expiresAt: number; message: string; match: string }> {
  const res = await call('POST', '/v2/sessions', { username: owner.username, password: PASSWORD, device: d })
  expect(res.status).toBe(401)
  expect(res.headers.get('cache-control')).toBe('private, no-store')
  expect(res.headers.get('set-cookie')).toBeNull()
  const out = await bodyOf<{
    error: string
    next: string[]
    pending: string
    expiresAt: number
    message: string
    match: string
  }>(res)
  expect(out.error).toBe('second_factor')
  return out
}

/* ── the fork ─────────────────────────────────────────────────────────────── */

describe('POST /v2/sessions — what a password buys', () => {
  it('offers only the ways this account has, recommended first and rescue last', async () => {
    const owner = await claim()
    // Nothing but a password and one device: a NEW device is still a step.
    const bare = await askForStep(owner)
    expect(bare.next).toEqual(['approve'])
    expect(bare.pending).toMatch(/^[0-9a-f-]{36}$/)
    expect(bare.expiresAt).toBeGreaterThan(Date.now())
    expect(bare.message).toContain('One more step')

    await addTotp(owner)
    expect((await askForStep(owner)).next).toEqual(['totp', 'approve'])

    await addPasskey(owner, p256())
    expect((await askForStep(owner)).next).toEqual(['passkey', 'totp', 'approve'])

    expect((await call('POST', '/v2/me/recovery-codes', { current: PASSWORD }, bearer(owner.token))).status).toBe(201)
    expect((await askForStep(owner)).next).toEqual(['passkey', 'totp', 'approve', 'recovery'])
  })

  it('says the same thing about a wrong password whether or not the account has factors', async () => {
    const owner = await claim()
    await addTotp(owner)
    const res = await call('POST', '/v2/sessions', { username: owner.username, password: 'not it at all', device: device() })
    expect(res.status).toBe(401)
    expect((await bodyOf<{ error: string }>(res)).error).toBe('bad_credentials')
  })

  it('refuses a device that will not describe itself before it opens a pending', async () => {
    const owner = await claim()
    const res = await call('POST', '/v2/sessions', {
      username: owner.username,
      password: PASSWORD,
      device: { ...device(), id: 'not-a-uuid' }
    })
    expect(res.status).toBe(400)
    expect((await bodyOf<{ error: string }>(res)).error).toBe('bad_device')
  })
})

/* ── the rungs ────────────────────────────────────────────────────────────── */

describe('POST /v2/sessions/:pending/totp', () => {
  it('takes the code showing now, attaches the device, and hands over a session', async () => {
    const owner = await claim()
    const secret = await addTotp(owner)
    const joining = device('phone', 'iPhone')
    const step = await askForStep(owner, joining)

    const wrong = await call('POST', `/v2/sessions/${step.pending}/totp`, { code: '000000' })
    expect(wrong.status).toBe(401)
    expect((await bodyOf<{ error: string; message: string }>(wrong)).error).toBe('bad_code')

    const right = await call('POST', `/v2/sessions/${step.pending}/totp`, { code: codeFor(secret) })
    expect(right.status).toBe(201)
    expect(right.headers.get('set-cookie')).toContain('HttpOnly')
    const session = await bodyOf<{ token: string; exp: number; deviceId: string }>(right)
    expect(session.deviceId).toBe(joining.id)
    expect(session.exp).toBeGreaterThan(Date.now())

    // The device is attached now — and only now.
    const me = await bodyOf<{ devices: { id: string }[] }>(await call('GET', '/v2/me', undefined, bearer(session.token)))
    expect(me.devices.map((d) => d.id)).toContain(joining.id)
    // And the pending is spent.
    expect((await call('POST', `/v2/sessions/${step.pending}/totp`, { code: codeFor(secret) })).status).toBe(410)
  })

  it('takes this step and the next, and never the same code twice', async () => {
    const owner = await claim()
    const secret = await addTotp(owner)
    const tryCode = async (shift: number): Promise<number> => {
      const step = await askForStep(owner)
      return (await call('POST', `/v2/sessions/${step.pending}/totp`, { code: codeFor(secret, shift) })).status
    }
    expect(await tryCode(0)).toBe(201)
    /**
     * RFC 6238 §5.2 — the same code, again, is refused. Ninety seconds of
     * validity is ninety seconds in which a code read over a shoulder, or
     * relayed by a page pretending to be us while the owner's own attempt
     * succeeds, would otherwise still open the account.
     */
    expect(await tryCode(0)).toBe(401)
    // A phone a little fast is still a phone: the next step is ahead of what
    // was accepted, so it is taken.
    expect(await tryCode(1)).toBe(201)
    // And five steps out was never in the window at all.
    expect(await tryCode(5)).toBe(401)
  })

  it('drops the pending after five tries, and answers 410 from then on', async () => {
    const owner = await claim()
    const secret = await addTotp(owner)
    const step = await askForStep(owner)
    for (let i = 0; i < 5; i++) {
      expect((await call('POST', `/v2/sessions/${step.pending}/totp`, { code: '000000' })).status).toBe(401)
    }
    const done = await call('POST', `/v2/sessions/${step.pending}/totp`, { code: codeFor(secret) })
    expect(done.status).toBe(410)
    // NOT "expired": a budget that has run out is a different thing to do
    // about it than a sign-in that went cold, and the sheet shows whichever
    // sentence this names.
    const said = await bodyOf<{ error: string; message: string }>(done)
    expect(said.error).toBe('too_many_attempts')
    expect(said.message).toBe('Too many tries on this sign-in. Start again.')
    // Even the right code, even from the same browser: the sign-in is over.
    expect((await call('GET', `/v2/sessions/${step.pending}`)).status).toBe(410)
  })

  it('refuses a rung the account did not offer, and a pending nobody opened', async () => {
    const owner = await claim()
    const step = await askForStep(owner)
    const notOffered = await call('POST', `/v2/sessions/${step.pending}/totp`, { code: '000000' })
    expect(notOffered.status).toBe(400)
    expect((await bodyOf<{ error: string }>(notOffered)).error).toBe('not_offered')
    expect((await call('POST', `/v2/sessions/${randomUUID()}/totp`, { code: '000000' })).status).toBe(410)
  })
})

describe('POST /v2/sessions/:pending/recovery', () => {
  it('spends the code once, and never again', async () => {
    const owner = await claim()
    const { codes } = await bodyOf<{ codes: string[] }>(
      await call('POST', '/v2/me/recovery-codes', { current: PASSWORD }, bearer(owner.token))
    )
    const first = await askForStep(owner)
    const used = await call('POST', `/v2/sessions/${first.pending}/recovery`, { code: codes[0] })
    expect(used.status).toBe(201)
    expect(used.headers.get('set-cookie')).toContain('HttpOnly')

    const second = await askForStep(owner)
    const again = await call('POST', `/v2/sessions/${second.pending}/recovery`, { code: codes[0] })
    expect(again.status).toBe(401)
    expect((await bodyOf<{ error: string }>(again)).error).toBe('bad_recovery')
    // A different code still works, so it was the code that was spent.
    expect((await call('POST', `/v2/sessions/${second.pending}/recovery`, { code: codes[1] })).status).toBe(201)
  })
})

describe('the passkey rung', () => {
  it('offers the account’s credentials, takes one real assertion, and refuses its replay', async () => {
    const owner = await claim()
    const pair = p256()
    const credentialId = await addPasskey(owner, pair)
    const joining = device('browser', 'Chrome on macOS')
    const step = await askForStep(owner, joining)

    const options = await call('GET', `/v2/sessions/${step.pending}/passkey/options`)
    expect(options.status).toBe(200)
    const asked = await bodyOf<{
      challenge: string
      rpId: string
      userVerification: string
      allowCredentials: { type: string; id: string }[]
    }>(options)
    expect(asked.rpId).toBe(site.rpId)
    expect(asked.userVerification).toBe('preferred')
    expect(asked.allowCredentials.map((c) => c.id)).toEqual([b64u(credentialId)])

    const credential = getAssertion({
      pair,
      credentialId,
      challenge: asked.challenge,
      origin: site.origin,
      rpId: site.rpId,
      signCount: 7
    })
    const out = await call('POST', `/v2/sessions/${step.pending}/passkey`, { credential })
    expect(out.status).toBe(201)
    expect((await bodyOf<{ deviceId: string }>(out)).deviceId).toBe(joining.id)

    // The same assertion again: the challenge was spent the first time.
    const replay = await askForStep(owner)
    const refused = await call('POST', `/v2/sessions/${replay.pending}/passkey`, { credential })
    expect(refused.status).toBe(401)
    expect((await bodyOf<{ error: string }>(refused)).error).toBe('passkey_refused')
  })

  it('refuses another account’s passkey, and one signed for another origin', async () => {
    const mine = await claim()
    const yours = await claim()
    const pair = ed25519()
    const credentialId = await addPasskey(yours, pair)
    await addPasskey(mine, p256())

    const step = await askForStep(mine)
    const { challenge } = await bodyOf<{ challenge: string }>(
      await call('GET', `/v2/sessions/${step.pending}/passkey/options`)
    )
    const theirs = getAssertion({ pair, credentialId, challenge, origin: site.origin, rpId: site.rpId, signCount: 1 })
    const refused = await call('POST', `/v2/sessions/${step.pending}/passkey`, { credential: theirs })
    expect(refused.status).toBe(401)
    expect((await bodyOf<{ error: string }>(refused)).error).toBe('passkey_refused')
  })
})

/* ── approve on a device the account already trusts ───────────────────────── */

describe('approve on a trusted device', () => {
  it('shows the request to the owner in the D6 sentence and finishes the sign-in', async () => {
    const owner = await claim()
    const joining = device('browser', 'Chrome on macOS')
    const step = await askForStep(owner, joining)

    // Nothing to see until the browser asks.
    expect(await bodyOf<unknown[]>(await call('GET', '/v2/me/approvals', undefined, bearer(owner.token)))).toEqual([])

    const asked = await call('POST', `/v2/sessions/${step.pending}/approve`)
    expect(asked.status).toBe(202)
    const { approval } = await bodyOf<{ approval: string; sentence: string }>(asked)

    const waiting = await call('GET', `/v2/sessions/${step.pending}`)
    expect(waiting.status).toBe(202)
    expect((await bodyOf<{ status: string }>(waiting)).status).toBe('waiting')

    const list = await bodyOf<
      { id: string; deviceName: string; kind: string; address: string; at: number; expiresAt: number; sentence: string }[]
    >(await call('GET', '/v2/me/approvals', undefined, bearer(owner.token)))
    expect(list).toHaveLength(1)
    expect(list[0].id).toBe(approval)
    expect(list[0].deviceName).toBe('Chrome on macOS')
    expect(list[0].kind).toBe('browser')
    expect(list[0].address).toBe('127.0.0.1')
    // The device chose that name, so it is quoted and is not the sentence's
    // subject: a device calling itself "cookrew.dev security check" must not
    // read as our own words in the prompt where the owner decides.
    expect(list[0].sentence).toBe(
      `A device calling itself “Chrome on macOS”, at 127.0.0.1, wants to sign in as @${owner.username}.`
    )

    expect(
      (await call('POST', `/v2/me/approvals/${approval}`, { decision: 'approve', match: step.match }, bearer(owner.token)))
        .status
    ).toBe(204)

    // The waiting browser collects its own session; the Mac never held it.
    const done = await call('GET', `/v2/sessions/${step.pending}`)
    expect(done.status).toBe(201)
    expect(done.headers.get('set-cookie')).toContain('HttpOnly')
    expect((await bodyOf<{ deviceId: string }>(done)).deviceId).toBe(joining.id)
    // Answered, so it leaves the list.
    expect(await bodyOf<unknown[]>(await call('GET', '/v2/me/approvals', undefined, bearer(owner.token)))).toEqual([])
  })

  it('denies with a 410 and attaches nothing', async () => {
    const owner = await claim()
    const joining = device('phone', 'Android phone')
    const step = await askForStep(owner, joining)
    const { approval } = await bodyOf<{ approval: string }>(await call('POST', `/v2/sessions/${step.pending}/approve`))
    expect((await call('POST', `/v2/me/approvals/${approval}`, { decision: 'deny' }, bearer(owner.token))).status).toBe(204)

    const denied = await call('GET', `/v2/sessions/${step.pending}`)
    expect(denied.status).toBe(410)
    expect((await bodyOf<{ error: string; message: string }>(denied)).error).toBe('denied')
    const me = await bodyOf<{ devices: { id: string }[] }>(await call('GET', '/v2/me', undefined, bearer(owner.token)))
    expect(me.devices.map((d) => d.id)).not.toContain(joining.id)
  })

  it('asking twice lights one prompt, and answering twice is refused', async () => {
    const owner = await claim()
    const step = await askForStep(owner)
    const first = await bodyOf<{ approval: string }>(await call('POST', `/v2/sessions/${step.pending}/approve`))
    // With a body and without: the route reads neither, and a sheet that
    // posts an empty object must not be answered differently.
    const second = await bodyOf<{ approval: string }>(await call('POST', `/v2/sessions/${step.pending}/approve`, {}))
    expect(second.approval).toBe(first.approval)
    expect(
      (await call('POST', `/v2/me/approvals/${first.approval}`, { decision: 'deny' }, bearer(owner.token))).status
    ).toBe(204)
    const twice = await call('POST', `/v2/me/approvals/${first.approval}`, { decision: 'approve' }, bearer(owner.token))
    expect(twice.status).toBe(404)
    expect((await bodyOf<{ error: string }>(twice)).error).toBe('no_approval')
  })

  it('is answered only by the account it belongs to, and only by a signed-in device', async () => {
    const owner = await claim()
    const stranger = await claim()
    const step = await askForStep(owner)
    const { approval } = await bodyOf<{ approval: string }>(await call('POST', `/v2/sessions/${step.pending}/approve`))

    expect((await call('GET', '/v2/me/approvals')).status).toBe(401)
    expect(
      (await call('POST', `/v2/me/approvals/${approval}`, { decision: 'approve' }, bearer(stranger.token))).status
    ).toBe(404)
    expect(await bodyOf<unknown[]>(await call('GET', '/v2/me/approvals', undefined, bearer(stranger.token)))).toEqual([])
    const bad = await call('POST', `/v2/me/approvals/${approval}`, { decision: 'maybe' }, bearer(owner.token))
    expect(bad.status).toBe(400)
    expect((await bodyOf<{ error: string }>(bad)).error).toBe('bad_decision')
  })
})

describe('“not me”', () => {
  it('denies the request, ends every other sitting, and locks the password out until it changes', async () => {
    const owner = await claim()
    const secret = await addTotp(owner)

    // A phone that really is the owner's, signed in earlier.
    const phone = device('phone', 'iPhone')
    const step = await askForStep(owner, phone)
    const onPhone = await bodyOf<{ token: string }>(
      await call('POST', `/v2/sessions/${step.pending}/totp`, { code: codeFor(secret) })
    )
    expect((await call('GET', '/v2/me', undefined, bearer(onPhone.token))).status).toBe(200)

    // And a stranger with the password.
    const theirs = await askForStep(owner, device('browser', 'Chrome on Windows'))
    const { approval } = await bodyOf<{ approval: string }>(await call('POST', `/v2/sessions/${theirs.pending}/approve`))
    expect(
      (
        await call(
          'POST',
          `/v2/me/approvals/${approval}`,
          { decision: 'not-me', current: PASSWORD },
          bearer(owner.token)
        )
      ).status
    ).toBe(204)

    // The request is dead.
    expect((await call('GET', `/v2/sessions/${theirs.pending}`)).status).toBe(410)
    // Every other sitting is dead; the caller's own is not.
    expect((await call('GET', '/v2/me', undefined, bearer(onPhone.token))).status).toBe(401)
    expect((await call('GET', '/v2/me', undefined, bearer(owner.token))).status).toBe(200)
    // A door verifying offline sees it too.
    const keys = await bodyOf<{ revoked: string[] }>(await call('GET', '/v2/keys'))
    expect(keys.revoked.length).toBeGreaterThan(0)

    // The password opens nothing until it is changed — not even for a device
    // the account knows.
    const locked = await call('POST', '/v2/sessions', {
      username: owner.username,
      password: PASSWORD,
      device: device('desktop', 'MacBook Pro')
    })
    expect(locked.status).toBe(403)
    const said = await bodyOf<{ error: string; message: string }>(locked)
    expect(said.error).toBe('password_change_required')
    expect(said.message).toContain('change it')

    expect(
      (await call('POST', '/v2/me/password', { current: PASSWORD, next: 'a much longer new password' }, bearer(owner.token)))
        .status
    ).toBe(204)
    const back = await call('POST', '/v2/sessions', {
      username: owner.username,
      password: 'a much longer new password',
      device: device('browser', 'Chrome on macOS')
    })
    expect(back.status).toBe(401)
    expect((await bodyOf<{ error: string }>(back)).error).toBe('second_factor')
  })
})

describe('an answered request closes every door, not just its own', () => {
  it('deny stops the other rungs of the pending it denied', async () => {
    const owner = await claim()
    const secret = await addTotp(owner)
    const step = await askForStep(owner)
    expect(step.next).toEqual(['totp', 'approve'])
    const { approval } = await bodyOf<{ approval: string }>(await call('POST', `/v2/sessions/${step.pending}/approve`))
    expect((await call('POST', `/v2/me/approvals/${approval}`, { decision: 'deny' }, bearer(owner.token))).status).toBe(204)

    // The stranger has the password AND the code, and the owner said no.
    const climbed = await call('POST', `/v2/sessions/${step.pending}/totp`, { code: codeFor(secret) })
    expect(climbed.status).toBe(410)
    expect((await bodyOf<{ error: string }>(climbed)).error).toBe('denied')
    const me = await bodyOf<{ devices: unknown[] }>(await call('GET', '/v2/me', undefined, bearer(owner.token)))
    expect(me.devices).toHaveLength(1)
  })

  it('“not me” drops every sign-in this account has in flight', async () => {
    const owner = await claim()
    const secret = await addTotp(owner)
    // Before the alarm: minting codes is a gated act, and the alarm refuses it.
    const { codes } = await bodyOf<{ codes: string[] }>(
      await call('POST', '/v2/me/recovery-codes', { current: PASSWORD }, bearer(owner.token))
    )
    const other = await askForStep(owner, device('browser', 'A second try'))
    const theirs = await askForStep(owner, device('browser', 'Chrome on Windows'))
    const { approval } = await bodyOf<{ approval: string }>(await call('POST', `/v2/sessions/${theirs.pending}/approve`))
    expect(
      (
        await call(
          'POST',
          `/v2/me/approvals/${approval}`,
          { decision: 'not-me', current: PASSWORD },
          bearer(owner.token)
        )
      ).status
    ).toBe(204)

    // The disowned one is unclimbable by its other rungs …
    const disowned = await call('POST', `/v2/sessions/${theirs.pending}/totp`, { code: codeFor(secret) })
    expect(disowned.status).toBe(410)
    // … and so is the second one the same stranger had opened beside it.
    expect((await call('POST', `/v2/sessions/${other.pending}/totp`, { code: codeFor(secret, 1) })).status).toBe(410)

    // The recovery door beside the ladder is locked too: those codes come off
    // the same screen the password was taken from.
    const rescue = await call('POST', '/v2/recovery', {
      username: owner.username,
      code: codes[0],
      device: device('browser', 'Chrome on Windows')
    })
    expect(rescue.status).toBe(403)
    expect((await bodyOf<{ error: string }>(rescue)).error).toBe('password_change_required')
  })

  it('keeps only the last few sign-ins per account in flight', async () => {
    const owner = await claim()
    const first = await askForStep(owner)
    for (let i = 0; i < 5; i++) await askForStep(owner)
    // The oldest went to make room — and only this account's, so a stranger
    // churning their own cannot evict a victim's approval.
    expect((await call('GET', `/v2/sessions/${first.pending}`)).status).toBe(410)
  })
})

describe('a device that could never attach', () => {
  it('is refused at the password step, before a rescue code is burned', async () => {
    const owner = await claim()
    const { codes } = await bodyOf<{ codes: string[] }>(
      await call('POST', '/v2/me/recovery-codes', { current: PASSWORD }, bearer(owner.token))
    )
    const unusable = { ...device(), jwk: { kty: 'RSA', n: 'nope' } }
    const res = await call('POST', '/v2/sessions', { username: owner.username, password: PASSWORD, device: unusable })
    expect(res.status).toBe(400)
    expect((await bodyOf<{ error: string }>(res)).error).toBe('bad_device')

    // The code was never offered to it, so it still opens the account.
    const step = await askForStep(owner)
    expect((await call('POST', `/v2/sessions/${step.pending}/recovery`, { code: codes[0] })).status).toBe(201)
  })

  it('is refused when another account already holds its id', async () => {
    const mine = await claim()
    const theirs = await claim()
    const held = { ...device('phone', 'iPhone'), id: theirs.deviceId }
    const res = await call('POST', '/v2/sessions', { username: mine.username, password: PASSWORD, device: held })
    // Still refused. This file's devices all share one key, so this IS their device by its key, and
    // the refusal says so (signin-ux 12-08); an id carried with a different key stays bad_device.
    expect(res.status).toBe(409)
    expect((await bodyOf<{ error: string }>(res)).error).toBe('device_elsewhere')
    const spoofed = { ...held, jwk: { kty: 'OKP', crv: 'Ed25519', x: 'YmFyZm9vYmFyZm9vYmFyZm9vYmFyZm9vYmFyZm9vYWE' } }
    const copied = await call('POST', '/v2/sessions', { username: mine.username, password: PASSWORD, device: spoofed })
    expect(copied.status).toBe(400)
  })
})

/* ── the W1 sheet's first button ──────────────────────────────────────────── */

describe('passwordless passkey sign-in', () => {
  it('names no account, and the credential says which one it is', async () => {
    const owner = await claim()
    const pair = p256()
    const credentialId = await addPasskey(owner, pair)

    const options = await call('GET', '/v2/sessions/passkey/options')
    expect(options.status).toBe(200)
    const asked = await bodyOf<{
      challenge: string
      rpId: string
      userVerification: string
      allowCredentials: unknown[]
    }>(options)
    // Discoverable: the page does not know who is signing in, so it names no
    // credential and there is nothing here to enumerate accounts with.
    expect(asked.allowCredentials).toEqual([])
    expect(asked.rpId).toBe(site.rpId)

    // The passkey is the WHOLE answer here, so the registry asks for user
    // verification and the authenticator says it happened.
    expect(asked.userVerification).toBe('required')
    const joining = device('browser', 'Safari on iOS')
    const credential = getAssertion({
      pair,
      credentialId,
      challenge: asked.challenge,
      origin: site.origin,
      rpId: site.rpId,
      signCount: 3,
      flags: GET_FLAGS_VERIFIED
    })
    const out = await call('POST', '/v2/sessions/passkey', { credential, device: joining })
    expect(out.status).toBe(201)
    const session = await bodyOf<{ token: string; deviceId: string }>(out)
    expect(session.deviceId).toBe(joining.id)
    const me = await bodyOf<{ username: string }>(await call('GET', '/v2/me', undefined, bearer(session.token)))
    expect(me.username).toBe(owner.username)
  })

  it('refuses a passkey that only proves possession — a tap is not a person', async () => {
    const owner = await claim()
    const pair = p256()
    const credentialId = await addPasskey(owner, pair)
    const { challenge } = await bodyOf<{ challenge: string }>(await call('GET', '/v2/sessions/passkey/options'))
    // UP but not UV: a roaming key with no PIN, or one left in an unattended
    // laptop. Behind a password that is a second factor; on its own it is not
    // an answer at all.
    const tapped = getAssertion({ pair, credentialId, challenge, origin: site.origin, rpId: site.rpId, signCount: 4 })
    const res = await call('POST', '/v2/sessions/passkey', { credential: tapped, device: device() })
    expect(res.status).toBe(401)
    expect((await bodyOf<{ error: string }>(res)).error).toBe('passkey_refused')
  })

  it('refuses a user handle that is not the credential’s account, and an unknown credential', async () => {
    const owner = await claim()
    const pair = p256()
    const credentialId = await addPasskey(owner, pair)
    const { challenge } = await bodyOf<{ challenge: string }>(await call('GET', '/v2/sessions/passkey/options'))
    const credential = getAssertion({
      pair,
      credentialId,
      challenge,
      origin: site.origin,
      rpId: site.rpId,
      signCount: 2,
      flags: GET_FLAGS_VERIFIED,
      userHandle: b64u(Buffer.alloc(16, 1))
    })
    const refused = await call('POST', '/v2/sessions/passkey', { credential, device: device() })
    expect(refused.status).toBe(401)
    expect((await bodyOf<{ error: string }>(refused)).error).toBe('passkey_refused')

    const { challenge: second } = await bodyOf<{ challenge: string }>(await call('GET', '/v2/sessions/passkey/options'))
    const stranger = getAssertion({
      pair: p256(),
      credentialId: randomBytes(20),
      challenge: second,
      origin: site.origin,
      rpId: site.rpId,
      signCount: 1,
      flags: GET_FLAGS_VERIFIED
    })
    const unknown = await call('POST', '/v2/sessions/passkey', { credential: stranger, device: device() })
    expect(unknown.status).toBe(401)
  })
})

/* ── enrolling, from /me ──────────────────────────────────────────────────── */

describe('POST /v2/me/totp', () => {
  it('is inactive until a code proves the app has it, and is removed in one call', async () => {
    const owner = await claim()
    const started = await call('POST', '/v2/me/totp/enrol', { current: PASSWORD }, bearer(owner.token))
    expect(started.status).toBe(201)
    const { secret } = await bodyOf<{ secret: string; otpauth: string }>(started)

    // Not active yet, so the ladder does not offer it.
    expect((await askForStep(owner)).next).toEqual(['approve'])

    const wrong = await call('POST', '/v2/me/totp/confirm', { code: '000000' }, bearer(owner.token))
    expect(wrong.status).toBe(401)
    expect((await bodyOf<{ error: string }>(wrong)).error).toBe('bad_code')
    expect((await call('POST', '/v2/me/totp/confirm', { code: codeFor(secret) }, bearer(owner.token))).status).toBe(204)
    expect((await askForStep(owner)).next).toEqual(['totp', 'approve'])

    // A second authenticator is a decision, not an accident.
    const twice = await call('POST', '/v2/me/totp/enrol', { current: PASSWORD }, bearer(owner.token))
    expect(twice.status).toBe(409)
    expect((await bodyOf<{ error: string }>(twice)).error).toBe('totp_active')

    // Taking a factor OFF costs the password — the asymmetry the other way
    // round would let one stolen session lower the account's floor for good.
    const bare = await call('DELETE', '/v2/me/totp', {}, bearer(owner.token))
    expect(bare.status).toBe(403)
    expect((await bodyOf<{ error: string }>(bare)).error).toBe('password_required')
    expect((await call('DELETE', '/v2/me/totp', { current: 'not it at all' }, bearer(owner.token))).status).toBe(401)
    expect((await call('DELETE', '/v2/me/totp', { current: PASSWORD }, bearer(owner.token))).status).toBe(204)
    expect((await askForStep(owner)).next).toEqual(['approve'])
  })

  it('hands down a QR of the same URL, and never a picture of anything else', async () => {
    const owner = await claim()
    const res = await call('POST', '/v2/me/totp/enrol', { current: PASSWORD }, bearer(owner.token))
    expect(res.status).toBe(201)
    const started = await bodyOf<{ secret: string; otpauth: string; qr: string[] }>(res)
    // The page cannot encode it — the CSP forbids an inline script and there
    // is no encoder in the browser bundle — so the matrix comes down with the
    // secret, on the one private answer that already carries it.
    expect(started.qr).toEqual(qrRows(started.otpauth))
    expect(started.qr.length).toBeGreaterThan(20)
    expect(started.qr.every((row) => row.length === started.qr.length)).toBe(true)
    expect(started.qr.join('')).toMatch(/^[01]+$/)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
  })

  it('replaces an enrolment nobody finished, so an abandoned secret opens nothing', async () => {
    const owner = await claim()
    const first = await bodyOf<{ secret: string }>(await call('POST', '/v2/me/totp/enrol', { current: PASSWORD }, bearer(owner.token)))
    // CANCEL is just walking away: the next ADD writes over it.
    const second = await bodyOf<{ secret: string }>(await call('POST', '/v2/me/totp/enrol', { current: PASSWORD }, bearer(owner.token)))
    expect(second.secret).not.toBe(first.secret)

    const stale = await call('POST', '/v2/me/totp/confirm', { code: codeFor(first.secret) }, bearer(owner.token))
    expect(stale.status).toBe(401)
    expect((await bodyOf<{ error: string }>(stale)).error).toBe('bad_code')
    // And neither one counted as a factor while it was unconfirmed.
    expect((await askForStep(owner)).next).toEqual(['approve'])

    expect((await call('POST', '/v2/me/totp/confirm', { code: codeFor(second.secret) }, bearer(owner.token))).status).toBe(204)
    expect((await askForStep(owner)).next).toEqual(['totp', 'approve'])
  })

  it('refuses a confirmation nobody started, and every route without a session', async () => {
    const owner = await claim()
    const early = await call('POST', '/v2/me/totp/confirm', { code: '000000' }, bearer(owner.token))
    expect(early.status).toBe(400)
    expect((await bodyOf<{ error: string }>(early)).error).toBe('totp_not_started')
    for (const [method, p] of [
      ['POST', '/v2/me/totp/enrol'],
      ['POST', '/v2/me/totp/confirm'],
      ['DELETE', '/v2/me/totp'],
      ['POST', '/v2/me/passkeys/options'],
      ['POST', '/v2/me/passkeys'],
      ['GET', '/v2/me/approvals']
    ] as const) {
      const res = await call(method, p, method === 'GET' || method === 'DELETE' ? undefined : {})
      expect(res.status, p).toBe(401)
    }
  })
})

describe('POST /v2/me/passkeys', () => {
  it('offers creation options this registry can verify, and enrols one key once', async () => {
    const owner = await claim()
    const options = await call('POST', '/v2/me/passkeys/options', { current: PASSWORD }, bearer(owner.token))
    expect(options.status).toBe(200)
    const asked = await bodyOf<{
      challenge: string
      rp: { id: string; name: string }
      user: { id: string; name: string; displayName: string }
      pubKeyCredParams: { type: string; alg: number }[]
      authenticatorSelection: { residentKey: string; userVerification: string }
    }>(options)
    expect(asked.rp.id).toBe(site.rpId)
    expect(asked.user.name).toBe(owner.username)
    expect(asked.user.id).not.toBe('')
    expect(asked.pubKeyCredParams.map((p) => p.alg)).toEqual([-7, -8])
    expect(asked.authenticatorSelection).toEqual({ residentKey: 'preferred', userVerification: 'preferred' })

    const pair = ed25519()
    const credentialId = randomBytes(20)
    const credential = makeCredential({ pair, credentialId, challenge: asked.challenge, origin: site.origin, rpId: site.rpId })
    const added = await call('POST', '/v2/me/passkeys', { name: 'Touch ID', credential }, bearer(owner.token))
    expect(added.status).toBe(201)
    const { id } = await bodyOf<{ id: string; name: string }>(added)

    // The same attestation again: the challenge is spent.
    const replay = await call('POST', '/v2/me/passkeys', { name: 'Touch ID', credential }, bearer(owner.token))
    expect(replay.status).toBe(401)

    // A passkey is a factor, not a device: the last one may go — for the
    // password, which is what stops one stolen session stripping the account.
    expect((await call('DELETE', `/v2/me/passkeys/${id}`, {}, bearer(owner.token))).status).toBe(403)
    expect((await call('DELETE', `/v2/me/passkeys/${id}`, { current: PASSWORD }, bearer(owner.token))).status).toBe(204)
    expect((await call('DELETE', `/v2/me/passkeys/${id}`, { current: PASSWORD }, bearer(owner.token))).status).toBe(404)
    expect((await askForStep(owner)).next).toEqual(['approve'])
  })

  it('refuses a name it cannot show, and a credential enrolled elsewhere', async () => {
    const owner = await claim()
    const pair = p256()
    const credentialId = await addPasskey(owner, pair)

    const options = await call('POST', '/v2/me/passkeys/options', { current: PASSWORD }, bearer(owner.token))
    const { challenge } = await bodyOf<{ challenge: string }>(options)
    const again = makeCredential({ pair, credentialId, challenge, origin: site.origin, rpId: site.rpId })
    const known = await call('POST', '/v2/me/passkeys', { name: 'Twin', credential: again }, bearer(owner.token))
    expect(known.status).toBe(409)
    expect((await bodyOf<{ error: string }>(known)).error).toBe('passkey_known')

    const fresh = await bodyOf<{ challenge: string }>(
      await call('POST', '/v2/me/passkeys/options', { current: PASSWORD }, bearer(owner.token))
    )
    const nameless = makeCredential({
      pair: p256(),
      credentialId: randomBytes(20),
      challenge: fresh.challenge,
      origin: site.origin,
      rpId: site.rpId
    })
    const refused = await call('POST', '/v2/me/passkeys', { name: '   ', credential: nameless }, bearer(owner.token))
    expect(refused.status).toBe(400)
    expect((await bodyOf<{ error: string }>(refused)).error).toBe('bad_name')
  })
})

describe('GET /v2/me carries the posture', () => {
  /**
   * The desktop's Security card reads /v2/me and nothing else. A body without
   * `factors` can only be read as "an older registry, so nothing is enrolled"
   * — which is what real-UI QA saw: an account with a live authenticator and
   * a passkey, showing neither, for ever.
   */
  it('says what is enrolled, and follows every enrol and removal', async () => {
    const owner = await claim()
    const posture = async (): Promise<{ passkeys: { name: string }[]; totp: boolean; mustChangePassword: boolean }> =>
      (await bodyOf<{ factors: { passkeys: { name: string }[]; totp: boolean; mustChangePassword: boolean } }>(
        await call('GET', '/v2/me', undefined, bearer(owner.token))
      )).factors

    expect(await posture()).toEqual({ passkeys: [], totp: false, mustChangePassword: false })

    await addTotp(owner)
    expect((await posture()).totp).toBe(true)

    await addPasskey(owner, p256())
    const after = await posture()
    expect(after.passkeys.map((p) => p.name)).toEqual(['This Mac'])
    expect(JSON.stringify(after)).not.toContain('credentialId')
    expect(JSON.stringify(after)).not.toContain('secret')

    expect((await call('DELETE', '/v2/me/totp', { current: PASSWORD }, bearer(owner.token))).status).toBe(204)
    expect((await posture()).totp).toBe(false)
    expect((await posture()).passkeys).toHaveLength(1)
  })

  it('is on the body a profile edit answers with too, so nothing has to re-ask', async () => {
    const owner = await claim()
    await addTotp(owner)
    const patched = await bodyOf<{ factors: { totp: boolean } }>(
      await call('PATCH', '/v2/me', { displayName: 'Mira' }, bearer(owner.token))
    )
    expect(patched.factors.totp).toBe(true)
  })
})

describe('GET /v2/me/factors', () => {
  it('says what the account has and never what the secret is', async () => {
    const owner = await claim()
    const before = await bodyOf<{ passkeys: unknown[]; totp: boolean; mustChangePassword: boolean }>(
      await call('GET', '/v2/me/factors', undefined, bearer(owner.token))
    )
    expect(before).toEqual({ passkeys: [], totp: false, mustChangePassword: false })

    await addTotp(owner)
    await addPasskey(owner, p256())
    const res = await call('GET', '/v2/me/factors', undefined, bearer(owner.token))
    const after = await bodyOf<{ passkeys: { id: string; name: string; addedAt: number }[]; totp: boolean }>(res)
    expect(after.totp).toBe(true)
    expect(after.passkeys).toHaveLength(1)
    expect(after.passkeys[0].name).toBe('This Mac')
    expect(JSON.stringify(after)).not.toContain('credentialId')
    expect(JSON.stringify(after)).not.toContain('secret')
    expect((await call('GET', '/v2/me/factors')).status).toBe(401)
  })
})

describe('every phase 4 answer', () => {
  it('is private, never stored, and carries a sentence when it refuses', async () => {
    const owner = await claim()
    const step = await askForStep(owner)
    const answers = [
      await call('GET', `/v2/sessions/${step.pending}`),
      await call('POST', `/v2/sessions/${step.pending}/totp`, { code: '000000' }),
      await call('GET', '/v2/sessions/passkey/options'),
      await call('GET', '/v2/me/approvals', undefined, bearer(owner.token)),
      await call('POST', '/v2/me/totp/enrol', { current: PASSWORD }, bearer(owner.token))
    ]
    for (const res of answers) {
      expect(res.headers.get('cache-control')).toBe('private, no-store')
      const body = (await res.json()) as { error?: string; message?: string }
      if (!Array.isArray(body) && body.error !== undefined) {
        expect(body.message?.length ?? 0).toBeGreaterThan(12)
        expect(body.message).toMatch(/[.!]$/)
      }
    }
  })
})

/* ── number matching on the approve rung (R3) ──────────────────────────────── */

/**
 * WHOEVER HAS THE PASSWORD CAN NAG. That is the whole attack: press "ask my
 * other device" until the owner is tired enough, or clumsy enough, to tap
 * APPROVE — the 2022 Uber shape, and why Microsoft made number matching
 * mandatory in 2023. NOT ME is expensive (every other device signed out, the
 * password locked), so a tired person reaches for DENY or for nothing at all
 * rather than the alarm.
 *
 * The number turns "can see the screen of the machine signing in" into a hard
 * condition. A stranger nagging from another continent cannot satisfy it,
 * however many prompts they raise.
 */
describe('the approving device must type the number the asking device shows', () => {
  const approve = (owner: Owner, approval: string, match: unknown): Promise<Response> =>
    call('POST', `/v2/me/approvals/${approval}`, { decision: 'approve', match }, bearer(owner.token))

  const askApproval = async (pending: string): Promise<string> =>
    (await bodyOf<{ approval: string }>(await call('POST', `/v2/sessions/${pending}/approve`))).approval

  it('shows two digits to the ASKING device, and never in the owner’s list', async () => {
    const owner = await claim()
    const step = await askForStep(owner)
    // Two digits, 10–99: a leading zero would be a third shape to render and
    // to compare, and nobody reads "07" off a screen as different from "7".
    expect(step.match).toMatch(/^[1-9][0-9]$/)

    const approval = await askApproval(step.pending)
    const list = await bodyOf<Record<string, unknown>[]>(
      await call('GET', '/v2/me/approvals', undefined, bearer(owner.token))
    )
    expect(list).toHaveLength(1)
    // THE LIST IS WHERE THE ATTACKER WOULD LOOK. A prompt that carried the
    // number would hand it to anyone holding the owner's session, which is
    // the one thing the rung is protecting against.
    expect(Object.keys(list[0])).not.toContain('match')
    /**
     * FIELD BY FIELD, not `JSON.stringify(...).not.toContain(match)`.
     *
     * That spelling flaked about one run in four, and not for any reason to
     * do with the number: an approval carries two 13-digit epochs, so a given
     * two-digit string lands inside `at` or `expiresAt` by coincidence
     * roughly a quarter of the time. The rule being protected is that no
     * field the owner's client can read IS the number — which is what this
     * asserts, without a timestamp being able to fail it.
     */
    for (const [key, value] of Object.entries(list[0])) {
      expect(String(value), `approvals[0].${key}`).not.toBe(step.match)
    }
    // NO SUBSTRING CHECK ON `sentence`, for the same reason there is none on
    // the whole payload: the sentence carries the caller's address, so two
    // digits land inside "127.0.0.1" often enough to fail a run for a reason
    // that has nothing to do with the number. The rule is that no field IS the
    // number, and the loop above is that rule.
    expect(list[0].id).toBe(approval)
  })

  it('is minted per sign-in, not derived from anything the asker controls', async () => {
    const owner = await claim()
    const seen = new Set<string>()
    for (let i = 0; i < 12; i += 1) {
      const step = await askForStep(owner)
      expect(step.match).toMatch(/^[1-9][0-9]$/)
      seen.add(step.match)
    }
    // Twelve draws from ninety landing on one value is a 1-in-90^11 event; a
    // constant, or anything derived from the account or the device, is not.
    expect(seen.size).toBeGreaterThan(1)
  })

  it('the right number attaches the device', async () => {
    const owner = await claim()
    const joining = device('browser', 'Chrome on macOS')
    const step = await askForStep(owner, joining)
    const approval = await askApproval(step.pending)

    expect((await approve(owner, approval, step.match)).status).toBe(204)

    const done = await call('GET', `/v2/sessions/${step.pending}`)
    expect(done.status).toBe(201)
    expect((await bodyOf<{ deviceId: string }>(done)).deviceId).toBe(joining.id)
  })

  it('a wrong number is refused with a sentence and a count, and the sign-in survives', async () => {
    const owner = await claim()
    const step = await askForStep(owner)
    const approval = await askApproval(step.pending)
    const wrong = step.match === '42' ? '43' : '42'

    const refused = await approve(owner, approval, wrong)
    expect(refused.status).toBe(400)
    const out = await bodyOf<{ error: string; message: string; triesLeft: number }>(refused)
    expect(out.error).toBe('bad_match')
    expect(out.message.length).toBeGreaterThan(0)
    // The owner mistyped; the person signing in is still standing there. Two
    // tries left is a fact they can act on, which is why it is on the wire.
    expect(out.triesLeft).toBe(2)
    expect(JSON.stringify(out)).not.toContain(step.match)

    // Still waiting, and still answerable with the right number.
    expect((await call('GET', `/v2/sessions/${step.pending}`)).status).toBe(202)
    expect((await approve(owner, approval, step.match)).status).toBe(204)
  })

  it('THE THIRD WRONG NUMBER VOIDS THE SIGN-IN — nagging cannot be outlasted', async () => {
    const owner = await claim()
    const step = await askForStep(owner)
    const approval = await askApproval(step.pending)
    const wrong = step.match === '42' ? '43' : '42'

    expect((await bodyOf<{ triesLeft: number }>(await approve(owner, approval, wrong))).triesLeft).toBe(2)
    expect((await bodyOf<{ triesLeft: number }>(await approve(owner, approval, wrong))).triesLeft).toBe(1)
    const third = await approve(owner, approval, wrong)
    expect(third.status).toBe(400)
    expect((await bodyOf<{ error: string; triesLeft: number }>(third)).triesLeft).toBe(0)

    // Gone, not merely refused: the waiting browser is told to start again, and WHY
    // (signin-ux 12-08: it used to read as a time-out). Said once, then gone.
    const after = await call('GET', `/v2/sessions/${step.pending}`)
    expect(after.status).toBe(410)
    expect((await bodyOf<{ error: string }>(after)).error).toBe('match_failed')
    const again = await call('GET', `/v2/sessions/${step.pending}`)
    expect((await bodyOf<{ error: string }>(again)).error).toBe('expired')
    // And the right number cannot revive it.
    expect((await approve(owner, approval, step.match)).status).toBe(404)
  })

  it('refuses a missing or malformed number the same way — it must fail closed', async () => {
    // A client that cannot send the number is not a client that may approve
    // without one. Answering "no number" with a pass would be the toggle the
    // ruling says does not exist.
    //
    // A FRESH SIGN-IN PER SHAPE, because a wrong shape spends a try exactly
    // as a wrong number does; reusing one pending would void it on the third
    // and test the counter instead of the shape.
    const owner = await claim()
    for (const bad of [undefined, '', '7', '100', 7, null, '4x']) {
      const step = await askForStep(owner)
      const approval = await askApproval(step.pending)
      const res = await approve(owner, approval, bad)
      expect(res.status).toBe(400)
      const out = await bodyOf<{ error: string; triesLeft: number }>(res)
      expect(out.error).toBe('bad_match')
      // It cost a try, like any other wrong answer.
      expect(out.triesLeft).toBe(2)
    }
  })

  it('DENY and NOT ME need no number — an alarm must never be harder than a mistake', async () => {
    const denied = await claim()
    const one = await askForStep(denied)
    const first = await askApproval(one.pending)
    expect(
      (await call('POST', `/v2/me/approvals/${first}`, { decision: 'deny' }, bearer(denied.token))).status
    ).toBe(204)
    expect((await call('GET', `/v2/sessions/${one.pending}`)).status).toBe(410)

    const alarmed = await claim()
    const two = await askForStep(alarmed)
    const second = await askApproval(two.pending)
    // NO NUMBER, which is what this test is about — and the password, which is
    // what "not me" being on the step-up list asks for (V3-FIX-C1 · H4). The
    // two are different costs: the number needs the OTHER screen, and needing
    // it to raise an alarm is what would make the alarm harder than a mistake.
    expect(
      (
        await call(
          'POST',
          `/v2/me/approvals/${second}`,
          { decision: 'not-me', current: PASSWORD },
          bearer(alarmed.token)
        )
      ).status
    ).toBe(204)
  })
})
