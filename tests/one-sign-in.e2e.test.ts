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
 *   1. a fresh passkey sign-in: Devices opens the machines, the sealed-only one included, with
 *      no banner and no pairing step; Studio is entered;
 *   2. the pass runs out: the page goes to auth.cookrew.dev by itself, the passkey is touched
 *      there, and it comes back open;
 *   3. the sign-in ends: the page goes to auth.cookrew.dev to sign in, and comes back to the
 *      machine it was on.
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

  /** Nothing on the page asks for a proof of its own, or for a pairing step. */
  const noSecondStep = async (where: string): Promise<void> => {
    const said = await text()
    expect(said, where).not.toContain('Prove it’s you')
    expect(said, where).not.toContain('Pair this browser')
    expect(said, where).not.toContain('takes only sealed connections')
    expect(await tab.evaluate<boolean>(`!document.querySelector('.cd-gate .cd-primary')`), `${where}: no banner`).toBe(true)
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

  it('1. a fresh passkey sign-in: Devices opens every machine, the sealed-only one too, with no banner and no pairing step', async () => {
    await tab.goto(`${origin()}/`)
    await tab.until(`document.querySelector('.cd-signin .cd-primary')`, 'the sign-in view')
    await shot('1a-signed-out')
    await tab.click('.cd-primary', 'Sign in')
    await tab.until(`location.origin === ${JSON.stringify(stage.site.A)} && /passkey/i.test(document.body.innerText)`, 'the sign-in page on the auth host')
    await shot('1b-auth-host-sign-in')
    await tab.click('button', /sign in with a passkey/i)
    await tab.until(`location.origin === ${JSON.stringify(origin())} && location.pathname === '/'`, 'back on the console, signed in', 30_000)
    await tab.until(`document.querySelectorAll('.dc-machine[data-standing=live]').length === 2 && ${studioLive()}`, 'both up-to-date machines read, Studio (sealed only) among them', 45_000)
    await noSecondStep('Devices after a passkey sign-in')
    expect(stage.studio.sealed().sessions, 'Studio was reached on a sealed session').toBeGreaterThanOrEqual(1)
    await sleep(500)
    await shot('1c-devices-open')

    // Pressed where a finger would: an empty corner of Studio's screen (its workspaces' chips sit on the rest).
    const studioBox = await tab.evaluate<{ x: number; y: number; width: number; height: number } | null>(`(() => {
      const tile = [...document.querySelectorAll('.dc-machine[data-standing=live]')].find((one) => /Studio Mac/.test(one.innerText))
      const screen = tile && tile.querySelector('.zv-machine')
      if (!screen) return null
      screen.scrollIntoView({ block: 'center' })
      const r = screen.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    })()`)
    expect(studioBox).not.toBeNull()
    await tab.clickAt((studioBox?.x ?? 0) + (studioBox?.width ?? 0) * 0.88, (studioBox?.y ?? 0) + (studioBox?.height ?? 0) * 0.85)
    await tab.until(`location.pathname === '/d/${stage.studio.deviceId}'`, 'the address of Studio')
    await tab.until(`document.querySelector('.zv-door[aria-label^="Open Kitchen agents"]')`, 'Studio’s workspaces, read sealed', 45_000)
    await noSecondStep('inside Studio')
    await sleep(600)
    await shot('1d-inside-sealed-studio')
  }, 4 * MINUTE)

  it('2. the pass runs out: the page goes to auth.cookrew.dev by itself, the passkey is touched there, and it comes back open', async () => {
    await tab.goto(`${origin()}/`)
    await tab.until(studioLive(), 'Devices, open', 45_000)
    const later = GRANT_TTL_MS + 2 * MINUTE
    stage.clock.advance(later)
    await tab.skew(stage.clock.offset())
    await tab.reload()
    await tab.until(`location.origin === ${JSON.stringify(stage.site.A)} && /OPEN YOUR MACHINES/i.test(document.body.innerText)`, 'the auth host, gone to by the page itself for the pass', 30_000)
    expect(await text()).toMatch(/use your passkey/i)
    await shot('2a-auth-host-pass')
    await tab.click('button', /use your passkey/i)
    await tab.until(`location.origin === ${JSON.stringify(origin())} && location.pathname === '/'`, 'back on the console', 30_000)
    await tab.until(`${studioLive()} && !document.querySelector('.cd-gate')`, 'the machines open again', 45_000)
    await noSecondStep('Devices after the pass came back')
    await sleep(500)
    await shot('2b-back-open')
  }, 4 * MINUTE)

  it('3. the sign-in ends: the page goes to auth.cookrew.dev to sign in, and comes back to the machine it was on', async () => {
    const machinePath = `/d/${stage.studio.deviceId}`
    await tab.goto(`${origin()}${machinePath}`)
    await tab.until(`document.querySelector('.zv-door[aria-label^="Open Kitchen agents"]')`, 'inside Studio', 45_000)
    // The sign-in ended at the registry (as thirty days, a week unused, or a removal elsewhere end it).
    const kept = JSON.parse(await tab.evaluate<string>(`localStorage.getItem('cr_console_session')`)) as { token: string }
    const ended = await new Client(stage.site, 'elsewhere').call(stage.site.API, 'DELETE', '/v2/sessions/current', undefined, bearer(kept.token))
    expect(ended.status).toBeLessThan(300)
    await tab.reload()
    await tab.until(`location.origin === ${JSON.stringify(stage.site.A)} && /passkey/i.test(document.body.innerText)`, 'the auth host, to sign in again', 45_000)
    await shot('3a-auth-host-sign-in-again')
    await tab.click('button', /sign in with a passkey/i)
    await tab.until(`location.origin === ${JSON.stringify(origin())} && location.pathname === ${JSON.stringify(machinePath)}`, 'back on the machine it was on', 30_000)
    await tab.until(`document.querySelector('.zv-door[aria-label^="Open Kitchen agents"]')`, 'Studio’s workspaces again', 45_000)
    await noSecondStep('back inside Studio after signing in again')
    await sleep(600)
    await shot('3b-back-inside-studio')
  }, 4 * MINUTE)
})
