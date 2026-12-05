import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { GRANT_TTL_MS } from '../registry/src/v2-tokens'
import { Client, bearer } from './support/auth-site-harness'
import { launchBrowser, type Browser, type Tab, type Viewport } from './support/chrome-driver'
import { bootConsoleStage, type ConsoleStage } from './support/console-stage'

/**
 * ONE SIGN-IN, IN A REAL BROWSER (owner 2026-12-04): signing in at auth.cookrew.dev is the only
 * sign-in. Headless Chrome with a virtual platform authenticator (CDP WebAuthn), the built
 * console on its static host, the registry on its split hosts, and three machines on real lines,
 * one of which (Studio) takes ONLY sealed connections, as the owner's MacBook does.
 *
 *   1. a fresh passkey sign-in: Devices opens the machines with no proof banner; the sealed-only
 *      one says "Pair this browser to see inside." (owner 2026-12-05: a sealed-only Mac is opened
 *      by pairing, never by signing in), and the page offers the pair page;
 *   2. pairing by that link: the code Studio's New device → A phone shows, the six words, SAME
 *      WORDS on Studio, and Studio opens, sealed;
 *   3. signing out and in again: the pairing stays, and Studio opens with no pairing again;
 *   4. the pass runs out: the page goes to auth.cookrew.dev by itself, the passkey is touched
 *      there, and it comes back open;
 *   5. the sign-in ends: the page goes to auth.cookrew.dev to sign in, says why there, and comes
 *      back to the machine it was on, its pairings kept;
 *   6. this browser is removed from the account: it says so, and signs in again on a fresh key;
 *   7. a machine's pairing link opened signed out keeps its code through the sign-in.
 *
 * GATED (COOKREW_ONE_SIGN_IN_E2E=1): it builds the console and launches Chrome.
 *   COOKREW_ONE_SIGN_IN_E2E=1 npx vitest run tests/one-sign-in.e2e.test.ts
 *   COOKREW_ONE_SIGN_IN_SHOTS=<dir>   where the screenshots go (default docs/one-sign-in)
 */

const armed = process.env.COOKREW_ONE_SIGN_IN_E2E === '1'
const suite = armed ? describe : describe.skip
const shots = process.env.COOKREW_ONE_SIGN_IN_SHOTS ?? path.resolve(__dirname, '..', 'docs', 'one-sign-in')
const MINUTE = 60_000
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const PHONE_500: Viewport = { width: 500, height: 960, mobile: true }
const DESKTOP: Viewport = { width: 1440, height: 900, mobile: false }

/** One passkey of the account, held by the tab's virtual authenticator and known to the registry. */
function newPasskey(): { id: Buffer; pkcs8: string; jwk: Record<string, string> } {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  return {
    id: randomBytes(16),
    pkcs8: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    jwk: pair.publicKey.export({ format: 'jwk' }) as Record<string, string>
  }
}

suite.each([
  ['desktop', DESKTOP],
  ['phone', PHONE_500]
] as const)('one sign-in, at a %s’s width', (name, viewport: Viewport) => {
  let stage: ConsoleStage
  let browser: Browser
  let tab: Tab
  const passkey = newPasskey()
  const origin = (): string => stage.host.origin
  const shot = (label: string): Promise<void> => tab.shot(path.join(shots, `${name}-${label}.png`))
  const text = (): Promise<string> => tab.text()
  const studioLive = (): string => `[...document.querySelectorAll('.dc-machine[data-standing=live]')].some((tile) => /Studio Mac/.test(tile.innerText))`

  /** Nothing on the page asks for a proof of its own. */
  const noProof = async (where: string): Promise<void> => {
    expect(await text(), where).not.toContain('Prove it’s you')
    expect(await tab.evaluate<boolean>(`!document.querySelector('.cd-gate .cd-primary')`), `${where}: no banner`).toBe(true)
  }
  /** And, Studio paired, nothing asks for a pairing either. */
  const noPairing = async (where: string): Promise<void> => {
    await noProof(where)
    expect(await text(), where).not.toContain('Pair this browser')
    expect(await text(), where).not.toContain('takes only sealed connections')
  }
  const insideStudio = `document.querySelector('.zv-door[aria-label^="Open Kitchen agents"]')`
  const signInWithPasskey = async (): Promise<void> => {
    await tab.until(`location.origin === ${JSON.stringify(stage.site.A)} && /passkey/i.test(document.body.innerText)`, 'the sign-in page on the auth host', 30_000)
    await tab.click('button', /sign in with a passkey/i)
    await tab.until(`location.origin === ${JSON.stringify(origin())}`, 'back on the console', 30_000)
  }

  beforeAll(async () => {
    mkdirSync(shots, { recursive: true })
    stage = await bootConsoleStage({ sealedStudio: true, oneBuild: true, domain: 'cookrew.localhost' })
    const added = stage.site.v2.factors.store.addPasskey(stage.username, { credentialId: passkey.id.toString('base64url'), jwk: passkey.jwk, name: 'Pixel', signCount: 0 })
    expect(added.ok).toBe(true)
    browser = await launchBrowser()
    tab = await browser.open(viewport)
    await tab.cdp.send('WebAuthn.enable')
    const { authenticatorId } = await tab.cdp.send<{ authenticatorId: string }>('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true }
    })
    await tab.cdp.send('WebAuthn.addCredential', {
      authenticatorId,
      credential: { credentialId: passkey.id.toString('base64'), isResidentCredential: true, rpId: 'cookrew.localhost', privateKey: passkey.pkcs8, userHandle: Buffer.from(stage.site.v2.factors.store.userHandle(stage.username), 'base64url').toString('base64'), signCount: 0 }
    })
  }, 6 * MINUTE)

  afterAll(async () => {
    await browser?.close()
    await stage?.close()
  })

  it('1. a fresh passkey sign-in: no proof banner; the sealed-only machine says to pair, and the page offers the pair page', async () => {
    await tab.goto(`${origin()}/`)
    await tab.until(`document.querySelector('.cd-signin .cd-primary')`, 'the sign-in view')
    await shot('1a-signed-out')
    await tab.click('.cd-primary', 'Sign in')
    await tab.until(`location.origin === ${JSON.stringify(stage.site.A)} && /passkey/i.test(document.body.innerText)`, 'the sign-in page on the auth host')
    await shot('1b-auth-host-sign-in')
    await tab.click('button', /sign in with a passkey/i)
    await tab.until(`location.origin === ${JSON.stringify(origin())} && location.pathname === '/'`, 'back on the console, signed in', 30_000)
    await tab.until(`document.querySelectorAll('.dc-machine[data-standing=live]').length === 1`, 'the machine that takes plain connections, read', 45_000)
    await tab.until(
      `[...document.querySelectorAll('.dc-machine')].some((tile) => /Studio Mac/.test(tile.innerText) && /Pair this browser to see inside\\./.test(tile.innerText)) && document.querySelector('a.cd-pair-action')`,
      'Studio, sealed only, saying to pair, and the link to the pair page',
      45_000
    )
    await noProof('Devices after a passkey sign-in')
    const said = await text()
    expect(said).toContain('New device → A phone')
    expect(said).not.toMatch(/avatar → Devices/)
    // Signing in never opens a sealed-only machine: nothing in the clear reached it but the refusals.
    expect(stage.studio.sealed().sessions).toBe(0)
    expect(stage.studio.sealed().refusedPlain).toBeGreaterThan(0)
    await sleep(500)
    await shot('1c-devices-pair-asked')
  }, 4 * MINUTE)

  it('2. pairing by that link: Studio’s code, its six words, SAME WORDS there, and Studio opens sealed', async () => {
    const code = await stage.studio.armPhonePair(stage.password)
    await tab.click('a.cd-pair-action', /pair this browser/i)
    await tab.until(`location.pathname === '/pair' && document.querySelector('input.cd-pair-code')`, 'the pair page', 30_000)
    await tab.click('input.cd-pair-code')
    await tab.type(code)
    await sleep(300)
    await shot('2a-pair-page-code')
    await tab.click('.cd-primary', 'Pair')
    await tab.until(`document.querySelector('.cd-pair-words')`, 'the six words, on this page', 30_000)
    await sleep(300)
    await shot('2b-pair-words')
    let words: readonly string[] | null = null
    for (let i = 0; i < 40 && words === null; i += 1) {
      words = await stage.studio.sameWords()
      if (words === null) await sleep(250)
    }
    expect(words).not.toBeNull()
    expect(await text()).toContain(words?.[0] ?? '?')
    await tab.until(`location.pathname === '/d/${stage.studio.deviceId}'`, 'Studio, at last', 30_000)
    await tab.until(insideStudio, 'Studio’s workspaces, read sealed', 45_000)
    await noPairing('inside Studio, paired')
    expect(stage.studio.sealed().sessions).toBeGreaterThanOrEqual(1)
    expect(await tab.evaluate<string | null>(`localStorage.getItem('cr_code:${stage.studio.deviceId}')`)).not.toBeNull()
    await sleep(600)
    await shot('2c-inside-studio-paired')
  }, 4 * MINUTE)

  it('3. signing out and in again keeps the pairing: Studio opens with no pairing step', async () => {
    await tab.goto(`${origin()}/`)
    await tab.until(`document.querySelector('.cd-acct-btn')`, 'the account button', 30_000)
    await tab.click('.cd-acct-btn')
    await tab.click('button', /sign out/i)
    await tab.until(`document.querySelector('.cd-signin .cd-primary')`, 'signed out', 30_000)
    expect(await tab.evaluate<string | null>(`localStorage.getItem('cr_code:${stage.studio.deviceId}')`), 'the pairing, kept through the sign-out').not.toBeNull()
    await tab.click('.cd-primary', 'Sign in')
    await signInWithPasskey()
    await tab.until(studioLive(), 'Studio, read again', 45_000)
    await noPairing('Devices after signing out and in')
    await sleep(500)
    await shot('3a-devices-paired-after-sign-in')
  }, 4 * MINUTE)

  it('4. the pass runs out: the page goes to auth.cookrew.dev by itself, the passkey is touched there, and it comes back open', async () => {
    await tab.goto(`${origin()}/`)
    await tab.until(studioLive(), 'Devices, open', 45_000)
    const later = GRANT_TTL_MS + 2 * MINUTE
    stage.clock.advance(later)
    await tab.skew(stage.clock.offset())
    await tab.reload()
    await tab.until(`location.origin === ${JSON.stringify(stage.site.A)} && /OPEN YOUR MACHINES/i.test(document.body.innerText)`, 'the auth host, gone to by the page itself for the pass', 30_000)
    expect(await text()).toMatch(/use your passkey/i)
    await shot('4a-auth-host-pass')
    await tab.click('button', /use your passkey/i)
    await tab.until(`location.origin === ${JSON.stringify(origin())} && location.pathname === '/'`, 'back on the console', 30_000)
    await tab.until(`${studioLive()} && !document.querySelector('.cd-gate')`, 'the machines open again', 45_000)
    await noPairing('Devices after the pass came back')
    await sleep(500)
    await shot('4b-back-open')
  }, 4 * MINUTE)

  it('5. the sign-in ends: the page goes to auth.cookrew.dev to sign in, and comes back to the machine it was on', async () => {
    const machinePath = `/d/${stage.studio.deviceId}`
    await tab.goto(`${origin()}${machinePath}`)
    await tab.until(`document.querySelector('.zv-door[aria-label^="Open Kitchen agents"]')`, 'inside Studio', 45_000)
    // Item 1: a pairing this browser holds with a machine (its connect code) outlives the sign-in.
    await tab.evaluate(`localStorage.setItem('cr_code:${stage.laptop.deviceId}', '${'k'.repeat(43)}')`)
    // The sign-in ended at the registry (as thirty days, a week unused, or a removal elsewhere end it).
    const kept = JSON.parse(await tab.evaluate<string>(`localStorage.getItem('cr_console_session')`)) as { token: string }
    const ended = await new Client(stage.site, 'elsewhere').call(stage.site.API, 'DELETE', '/v2/sessions/current', undefined, bearer(kept.token))
    expect(ended.status).toBeLessThan(300)
    await tab.reload()
    await tab.until(`location.origin === ${JSON.stringify(stage.site.A)} && /passkey/i.test(document.body.innerText)`, 'the auth host, to sign in again', 45_000)
    // Item 5: the auth host says why it is asked again.
    await tab.until(`/ended elsewhere/i.test(document.body.innerText)`, 'the reason the sign-in ended, on the auth host', 15_000)
    await shot('5a-auth-host-sign-in-again')
    await tab.click('button', /sign in with a passkey/i)
    await tab.until(`location.origin === ${JSON.stringify(origin())} && location.pathname === ${JSON.stringify(machinePath)}`, 'back on the machine it was on', 30_000)
    await tab.until(`document.querySelector('.zv-door[aria-label^="Open Kitchen agents"]')`, 'Studio’s workspaces again', 45_000)
    await noPairing('back inside Studio after signing in again')
    expect(await tab.evaluate<string | null>(`localStorage.getItem('cr_code:${stage.laptop.deviceId}')`), 'item 1: the pairing outlived the ended sign-in').toBe('k'.repeat(43))
    await sleep(600)
    await shot('5b-back-inside-studio')
  }, 4 * MINUTE)

  it('6. this browser is removed from the account: the page says so, takes a fresh key, and signs in again', async () => {
    await tab.goto(`${origin()}/`)
    await tab.until(studioLive(), 'Devices, open', 45_000)
    const kept = JSON.parse(await tab.evaluate<string>(`localStorage.getItem('cr_console_session')`)) as { deviceId: string }
    // The console is closed when the browser is removed elsewhere, and opened again later (an open page
    // would notice by itself, through its own failed reads).
    await tab.goto('about:blank')
    expect(stage.site.v2.accounts.revokeDevice(stage.username, kept.deviceId)).toEqual({ ok: true })
    stage.clock.advance(20 * MINUTE)
    // The tab's clock moves by the same twenty minutes (the driver's skew adds up).
    await tab.skew(20 * MINUTE)
    await tab.goto(`${origin()}/`)
    await tab.until(`location.origin === ${JSON.stringify(stage.site.A)} && /removed from your account/i.test(document.body.innerText)`, 'the auth host, saying this browser was removed', 45_000)
    expect(await text()).not.toContain('did not say what it is')
    await shot('6a-removed-auth-host')
    await tab.click('button', /sign in with a passkey/i)
    await tab.until(`location.origin === ${JSON.stringify(origin())} && location.pathname === '/'`, 'back on the console', 30_000)
    await tab.until(studioLive(), 'the machines open, on the fresh key', 45_000)
    const now = JSON.parse(await tab.evaluate<string>(`localStorage.getItem('cr_console_session')`)) as { deviceId: string }
    expect(now.deviceId).not.toBe(kept.deviceId)
    await noPairing('Devices after signing in again on a fresh key')
    await sleep(500)
    await shot('6b-removed-back-open')
  }, 4 * MINUTE)

  it('7. a machine’s pairing link opened signed out keeps its code through the sign-in, and files it after', async () => {
    const code = 'p'.repeat(43)
    await tab.goto(`${origin()}/`)
    await tab.until(`document.querySelector('.cd-acct-btn')`, 'the account button', 30_000)
    await tab.click('.cd-acct-btn')
    await tab.click('button', /sign out/i)
    await tab.until(`document.querySelector('.cd-signin .cd-primary')`, 'signed out', 30_000)
    await tab.evaluate(`localStorage.removeItem('cr_code:${stage.laptop.deviceId}')`)
    await tab.goto(`${origin()}/d/${stage.laptop.deviceId}#code=${code}`)
    await tab.until(`document.querySelector('.cd-signin .cd-primary')`, 'the sign-in view, at the link', 30_000)
    expect(await tab.evaluate<string>('location.hash')).toBe('')
    await shot('7a-link-signed-out')
    await tab.click('.cd-primary', 'Sign in')
    await tab.until(`location.origin === ${JSON.stringify(stage.site.A)} && /passkey/i.test(document.body.innerText)`, 'the auth host', 30_000)
    await tab.click('button', /sign in with a passkey/i)
    await tab.until(`location.origin === ${JSON.stringify(origin())} && location.pathname === '/d/${stage.laptop.deviceId}'`, 'back at the machine the link named', 30_000)
    await tab.until(`localStorage.getItem('cr_code:${stage.laptop.deviceId}') === '${code}'`, 'the handed code, filed for its machine', 30_000)
    await sleep(800)
    await shot('7b-link-code-filed')
  }, 4 * MINUTE)
})
