import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { base32Decode, totpAt } from '../registry/src/v2-totp'
import { bearer, bootAuthSite, browserDevice, Client, desktopDevice, openDesktop, openWeb, PASSWORD, pkce, signTranscript, type AuthSite } from './support/auth-site-harness'
import { ed25519 } from './support/webauthn'
import { DESKTOP, launchBrowser, type Browser, type Tab, type Viewport } from './support/chrome-driver'

/**
 * THE SIGN-IN, WALKED IN A REAL BROWSER, ONE CASE AT A TIME (signin-ux 12-08).
 *
 * The owner, after three rounds: every piece works alone, and together the
 * sign-in keeps people out. So this walks the page the way a person does —
 * headless Chrome, a registry with the second step REQUIRED (as main.ts runs
 * it), accounts made here, an authenticator's real codes, a virtual passkey,
 * the phone app's user agent — and keeps a screenshot of every screen in
 * $SIGNIN_UX_SHOTS (default: a temp dir) for the case matrix.
 *
 * GATED (COOKREW_SIGNIN_UX_E2E=1): it launches Chrome.
 */

const armed = process.env.COOKREW_SIGNIN_UX_E2E === '1'
const suite = armed ? describe : describe.skip
const SHOTS = process.env.SIGNIN_UX_SHOTS ?? path.join(tmpdir(), 'signin-ux-shots')

const APP_UA = 'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 CookrewPhone/1'
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
/** The owner's phone shape (12-08): 390×844 at three device pixels per point. */
const PHONE: Viewport = { width: 390, height: 844, mobile: true }
const MAC_VIEW_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)'
const REFUSE_WEBAUTHN = `(() => { const no = () => Promise.reject(new DOMException('The operation is not allowed.', 'NotAllowedError')); navigator.credentials.get = no; navigator.credentials.create = no })()`
const IOS_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'

let site: AuthSite
let browser: Browser
let minted = 0

suite('the sign-in page, case by case', () => {
  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true })
    browser = await launchBrowser()
  }, 60_000)
  afterAll(async () => {
    await browser?.close()
  })
  // A registry per case: one address may hold ten open sign-ins, and a case opens several.
  beforeEach(async () => {
    site = await bootAuthSite({ secondStep: 'required', domain: 'cookrew.localhost' })
  })
  afterEach(async () => {
    await site?.close()
  })

  /** An account made straight in the store: a Mac signed in, an authenticator, recovery codes. */
  async function account(opts: { totp?: boolean; signedIn?: boolean; codes?: boolean } = {}): Promise<{ username: string; token: string; secret: string; codes: string[] }> {
    const username = `walk${++minted}`
    const mac = desktopDevice('Studio Mac')
    expect((await site.v2.accounts.create({ username, password: PASSWORD, device: mac.payload })).ok).toBe(true)
    let secret = ''
    if (opts.totp === true) {
      secret = site.v2.factors.store.beginTotp(username).secret
      expect(site.v2.factors.store.confirmTotp(username, totpAt(base32Decode(secret) as Buffer, Date.now() - 30_000))).toBe(true)
    }
    const codes = opts.codes === true ? site.v2.accounts.mintRecoveryCodes(username) : []
    let token = ''
    if (opts.signedIn !== false) {
      const session = site.v2.accounts.startSession(username, mac.payload.id, { verifiedBy: 'password' })
      token = site.v2.tokens.mintSession(username, mac.payload.id, String(session?.jti)).token
    }
    return { username, token, secret, codes }
  }
  const code = (secret: string): string => totpAt(base32Decode(secret) as Buffer, Date.now())

  /** A tab as one kind of device: the phone app's web view, a phone browser, a desktop Chrome. */
  async function device(kind: 'desktop' | 'android' | 'app' | 'ios' | 'macview', opts: { passkeys?: 'none' | 'virtual' | 'removed' } = {}): Promise<Tab> {
    const viewport: Viewport = kind === 'desktop' || kind === 'macview' ? DESKTOP : PHONE
    const tab = await browser.open(viewport)
    // Each tab behaves as the window in front, as each device's own browser is (WebAuthn asks only there).
    await tab.cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true })
    if (kind === 'macview') {
      // The Mac app's card web view (WKWebView): WebAuthn is there and refuses every ceremony.
      await tab.cdp.send('Emulation.setUserAgentOverride', { userAgent: MAC_VIEW_UA })
      await tab.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: REFUSE_WEBAUTHN })
    } else if (kind !== 'desktop') {
      await tab.cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true })
      await tab.cdp.send('Emulation.setUserAgentOverride', { userAgent: kind === 'app' ? APP_UA : kind === 'ios' ? IOS_UA : ANDROID_UA })
    }
    // A browser with no WebAuthn at all (Comet, an old web view).
    if (opts.passkeys === 'none') await tab.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: 'delete window.PublicKeyCredential' })
    if (opts.passkeys === 'virtual' || opts.passkeys === 'removed') {
      await tab.cdp.send('WebAuthn.enable', { enableUI: false })
      const { authenticatorId } = await tab.cdp.send<{ authenticatorId: string }>('WebAuthn.addVirtualAuthenticator', {
        options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true }
      })
      // The phone's web view: WebAuthn is there, and no authenticator answers it.
      if (opts.passkeys === 'removed') await tab.cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId })
    }
    return tab
  }

  /** The app opens a sign-in; the tab lands on the page with it. */
  async function open(tab: Tab, intent?: string): Promise<{ request: string }> {
    const opened = await openDesktop(site, new Client(site, 'app'), desktopDevice('New phone'), intent ? { intent } : {})
    await tab.goto(`${site.A}/?request=${opened.request}`)
    await tab.until(`document.querySelector('#screen h2')`, 'the first screen')
    return { request: opened.request }
  }

  async function password(tab: Tab, username: string): Promise<void> {
    await tab.until(`document.querySelector('input[name=password]')`, 'the password field')
    await tab.evaluate(`document.querySelector('input[name=username]').value = ''`)
    await tab.click('input[name=username]')
    await tab.type(username)
    await tab.click('input[name=password]')
    await tab.type(PASSWORD)
    await tab.key('Enter')
  }

  const heading = (tab: Tab): Promise<string> => tab.evaluate<string>(`(document.querySelector('#screen h2') || {}).textContent || ''`)
  const seen = async (tab: Tab, text: string | RegExp, why: string): Promise<void> => {
    const test = typeof text === 'string' ? `document.body.innerText.toLowerCase().includes(${JSON.stringify(text.toLowerCase())})` : `${text.toString()}.test(document.body.innerText)`
    await tab.until(test, why)
  }
  const shot = (tab: Tab, name: string): Promise<void> => tab.shot(path.join(SHOTS, `${name}.png`))

  async function approveOnMac(token: string, match: string, decision: 'approve' | 'deny' = 'approve'): Promise<void> {
    const mac = new Client(site, 'mac')
    for (let i = 0; i < 50; i += 1) {
      const listed = await mac.call(site.P, 'GET', '/v2/me/approvals', undefined, bearer(token))
      const approval = (listed.body as unknown as { id: string }[])[0]
      if (approval) {
        const answered = await mac.call(site.P, 'POST', `/v2/me/approvals/${approval.id}`, { decision, match }, bearer(token))
        expect(answered.status).toBe(204)
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw new Error('no approval reached the Mac')
  }

  /** A passkey account made for real on the page, in a tab holding a virtual authenticator. */
  async function passkeyAccount(maker: Tab, prefix: string): Promise<string> {
    await open(maker, 'create')
    const username = `${prefix}${++minted}`
    await maker.click('input[name=username]')
    await maker.type(username)
    await maker.evaluate(`(() => { for (const f of document.querySelectorAll('input[type=password]')) f.value = ${JSON.stringify(PASSWORD)} })()`)
    await maker.click('button[type=submit]', /Create account/i)
    await maker.click('button.rung', 'Use a passkey')
    await seen(maker, 'Save your recovery codes', 'the codes')
    await maker.click('input[type=checkbox]')
    await maker.click('button', /Continue/i)
    await seen(maker, 'Opening Cookrew', 'made')
    return username
  }

  it('C14 the phone web view with WebAuthn and no authenticator: the passkey never strands the person', async () => {
    const maker = await device('desktop', { passkeys: 'virtual' })
    const username = await passkeyAccount(maker, 'walkpr')
    const phone = await device('android', { passkeys: 'removed' })
    await open(phone)
    await password(phone, username)
    await phone.until(`document.querySelector('button.rung') || /Use your passkey/.test(document.body.innerText)`, 'the ladder or the passkey')
    if (await phone.evaluate<boolean>(`!!document.querySelector('button.rung')`)) await phone.click('button.rung', 'Use your passkey')
    await seen(phone, 'Use your passkey.', 'the passkey screen')
    // Whatever the browser does with no authenticator, the ways out are on screen at once.
    await phone.until(`[...document.querySelectorAll('button.link')].some((b) => /Try another way/.test(b.textContent))`, 'Try another way, while it waits')
    await shot(phone, 'c14-no-authenticator-waiting')
    await phone.click('button.link', 'Try another way')
    await seen(phone, 'Confirm it’s you.', 'every way listed')
    await seen(phone, 'Use a recovery code', 'the rescue reachable')
    await shot(phone, 'c14-ways')
    await phone.close()
    await maker.close()
  }, 90_000)

  it('C15 the account page after a passkey set-up: one passkey list, a visible Remove, no false "no way back in"', async () => {
    // The account page lives on the auth host of a registry that splits its hosts (as production does).
    await site.close()
    site = await bootAuthSite({ secondStep: 'required', domain: 'cookrew.localhost', split: true })
    // The account the QA pass saw: a password, a passkey on this Mac, eight recovery codes, one device.
    const username = `walkme${++minted}`
    const mac = desktopDevice('Studio Mac')
    expect((await site.v2.accounts.create({ username, password: PASSWORD, device: mac.payload })).ok).toBe(true)
    const pair = ed25519()
    expect(site.v2.factors.store.addPasskey(username, { credentialId: 'qa-passkey-credential', jwk: pair.publicJwk, name: 'Touch ID on this Mac', signCount: 0 }).ok).toBe(true)
    site.v2.accounts.mintRecoveryCodes(username)
    const account = site.v2.accounts.get(username)
    const dev = String(account?.devices[0]?.id)
    const session = site.v2.accounts.startSession(username, dev, { verifiedBy: 'passkey' })
    const token = site.v2.tokens.mintSession(username, dev, String(session?.jti)).token
    for (const scheme of ['light', 'dark'] as const) {
      const tab = await device('desktop')
      await tab.cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] })
      for (const name of ['__Host-cr_session', 'cr_session']) await tab.cdp.send('Network.setCookie', { name, value: token, url: `${site.A}/`, path: '/', secure: name.startsWith('__Host-') })
      await tab.goto(`${site.A}/account`)
      await tab.until(`document.querySelector('#me-security')`, 'the Security list')
      const look = await tab.evaluate<{ text: string; bg: string; fg: string; border: string }>(`(() => {
        const b = document.querySelector('[data-drop-passkey]'); const c = getComputedStyle(b)
        return { text: b.textContent, bg: c.backgroundColor, fg: c.color, border: c.borderColor }
      })()`)
      expect(look.text).toBe('Remove')
      expect(look.fg).not.toBe(look.bg)
      const security = await tab.evaluate<string>(`document.querySelector('#me-security').innerText`)
      expect(security).toContain('Add another passkey')
      expect(security).not.toContain('Passkey (Touch ID / Face ID)')
      expect(await tab.text()).not.toContain('no way back in')
      await tab.evaluate(`document.querySelector('#security').scrollIntoView()`)
      await shot(tab, `c15-account-${scheme}`)
      await tab.close()
    }
  }, 90_000)

  it('C16 rate limited: the sentence says to wait, the form stays filled', async () => {
    const owner = await account({ totp: true })
    const tab = await device('desktop')
    await open(tab)
    // The registry's own 429, as a busy address meets it.
    await tab.cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/v2/sessions', requestStage: 'Request' }] })
    tab.cdp.on('Fetch.requestPaused', ((event: { requestId: string }) => {
      void tab.cdp.send('Fetch.fulfillRequest', {
        requestId: event.requestId,
        responseCode: 429,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'retry-after', value: '60' }],
        body: Buffer.from(JSON.stringify({ error: 'rate_limited', message: 'Too many tries from here. Wait a minute, then try again.' })).toString('base64')
      })
    }) as never)
    await password(tab, owner.username)
    await seen(tab, 'Wait a minute', 'the wait, said')
    expect(await tab.evaluate<string>(`document.querySelector('input[name=username]').value`)).toBe(owner.username)
    await shot(tab, 'c16-rate-limited')
    await tab.close()
  }, 60_000)

  it('C17 the number typed wrong three times on the Mac: back to the password, saying why', async () => {
    const owner = await account({ totp: true })
    const tab = await device('desktop')
    await open(tab)
    await password(tab, owner.username)
    await tab.click('button.rung', 'Approve on another device')
    const match = await tab.until<string>(`(document.querySelector('.match') || {}).textContent`, 'the number')
    const wrong = match === '42' ? '43' : '42'
    const mac = new Client(site, 'mac')
    const listed = await mac.call(site.P, 'GET', '/v2/me/approvals', undefined, bearer(owner.token))
    const approval = (listed.body as unknown as { id: string }[])[0]
    for (let i = 0; i < 3; i += 1) {
      const answered = await mac.call(site.P, 'POST', `/v2/me/approvals/${approval.id}`, { decision: 'approve', match: wrong }, bearer(owner.token))
      expect(answered.status).toBe(400)
    }
    await seen(tab, 'typed wrong three times on your other device', 'why it ended, not "timed out"')
    expect(await heading(tab)).toBe('Welcome back.')
    await shot(tab, 'c17-wrong-number')
    await tab.close()
  }, 60_000)

  it('C18 the Mac app\'s web view refuses passkeys: set-up and sign-in both have a way on', async () => {
    const view = await device('macview')
    await open(view, 'create')
    const username = `walkmv${++minted}`
    await view.click('input[name=username]')
    await view.type(username)
    await view.evaluate(`(() => { for (const f of document.querySelectorAll('input[type=password]')) f.value = ${JSON.stringify(PASSWORD)} })()`)
    await view.click('button[type=submit]', /Create account/i)
    // Known for what it is: no passkey offered that would always fail, the authenticator instead.
    await seen(view, 'This app can’t make passkeys', 'said plainly')
    expect(await view.evaluate<boolean>(`[...document.querySelectorAll('button.rung')].some((b) => /Use a passkey/.test(b.textContent))`)).toBe(false)
    await shot(view, 'c18-macview-setup')
    await view.click('button.rung', 'authenticator')
    await view.until(`document.querySelector('input.code')`, 'the authenticator set-up')
    await shot(view, 'c18-macview-totp')
    await view.close()
  }, 60_000)

  it('C19 provider-only, nothing set up yet: GitHub, a name, then the second step to set up', async () => {
    const tab = await device('android')
    await open(tab)
    await tab.click('button', /GitHub/i)
    await seen(tab, 'What should we call you?', 'back from GitHub, choosing a name')
    await shot(tab, 'c19-provider-name')
    await tab.evaluate(`document.querySelector('input[autocomplete=username]').value = ''`)
    await tab.click('input[autocomplete=username]')
    await tab.type(`walkgh${++minted}`)
    await tab.click('button[type=submit]', /Create account/i)
    await seen(tab, 'Add a second step', 'the set-up for a provider account')
    await shot(tab, 'c19-provider-setup')
    await tab.close()
  }, 60_000)

  it('C20 step-up from cookrew.dev/me: the act named, the authenticator climbed, back confirmed', async () => {
    const username = `walkst${++minted}`
    const web = browserDevice('Chrome on macOS')
    expect((await site.v2.accounts.create({ username, password: PASSWORD, device: web.payload })).ok).toBe(true)
    const secret = site.v2.factors.store.beginTotp(username).secret
    expect(site.v2.factors.store.confirmTotp(username, totpAt(base32Decode(secret) as Buffer, Date.now() - 30_000))).toBe(true)
    // An old sitting: its five fresh minutes are long gone, so the act asks.
    const session = site.v2.accounts.startSession(username, web.payload.id, { verifiedBy: 'password', signedInAt: Date.now() - 60 * 60 * 1000 })
    const token = site.v2.tokens.mintSession(username, web.payload.id, String(session?.jti)).token
    const me = new Client(site, 'me')
    me.jar.set(`${new URL(site.P).host}|__Host-cr_session`, token)
    const opened = await openWeb(site, me, web, { intent: 'step-up', act: 'change-password' })
    const tab = await device('desktop')
    await tab.goto(`${site.A}/?request=${opened.request}`)
    await seen(tab, 'Confirm it’s you', 'the step-up screen')
    await shot(tab, 'c20-stepup')
    await tab.click('button.rung', 'authenticator')
    await tab.until(`document.querySelector('input.code')`, 'the code field')
    await tab.type(code(secret))
    // Confirmed, and handed back to cookrew.dev with a one-use code (the session that spends it is /me's, not this tab's).
    await tab.until(`location.pathname === '/auth/complete' && new URLSearchParams(location.search).has('code')`, 'confirmed, handed back to /me')
    await tab.close()
  }, 60_000)

  it('C21 the authenticator set-up: on a computer the QR leads; on a phone, the app button', async () => {
    for (const kind of ['desktop', 'android'] as const) {
      const tab = await device(kind, { passkeys: 'none' })
      await open(tab, 'create')
      await tab.click('input[name=username]')
      await tab.type(`walktp${++minted}`)
      await tab.evaluate(`(() => { for (const f of document.querySelectorAll('input[type=password]')) f.value = ${JSON.stringify(PASSWORD)} })()`)
      await tab.click('button[type=submit]', /Create account/i)
      await tab.click('button.rung', 'authenticator')
      await tab.until(`document.querySelector('input.code')`, 'the set-up screen')
      const primary = await tab.evaluate<string>(`(document.querySelector('#screen .btn.primary:not([type=submit])') || {}).textContent || ''`)
      const qrFirst = await tab.evaluate<boolean>(`(() => { const q = document.querySelector('#screen svg.qr'); const f = document.querySelector('#screen input.code'); return !!q && !!(q.compareDocumentPosition(f) & Node.DOCUMENT_POSITION_FOLLOWING) })()`)
      if (kind === 'desktop') {
        expect(primary).toBe('')
        expect(qrFirst).toBe(true)
        await seen(tab, 'Scan this QR code', 'the QR leads')
        await seen(tab, 'Can’t scan? Enter this key', 'the key under it')
      } else {
        expect(primary).toContain('Open the authenticator app')
      }
      await shot(tab, `c21-totp-setup-${kind}`)
      await tab.close()
    }
  }, 60_000)

  it('C22 set-up edges: the new passkey refused at "prove it", and Continue before the codes are saved', async () => {
    const tab = await device('desktop', { passkeys: 'virtual' })
    await open(tab, 'create')
    await tab.click('input[name=username]')
    await tab.type(`walkpv${++minted}`)
    await tab.evaluate(`(() => { for (const f of document.querySelectorAll('input[type=password]')) f.value = ${JSON.stringify(PASSWORD)} })()`)
    // The passkey just made does not answer (saved somewhere this browser can't reach): the registry refuses the proof.
    await tab.cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/setup/prove', requestStage: 'Request' }] })
    const off = tab.cdp.on('Fetch.requestPaused', ((event: { requestId: string }) => {
      void tab.cdp.send('Fetch.fulfillRequest', {
        requestId: event.requestId,
        responseCode: 401,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }],
        body: Buffer.from(JSON.stringify({ error: 'passkey_refused', message: 'That passkey did not answer for this account. Try another way in.' })).toString('base64')
      })
    }) as never)
    await tab.click('button[type=submit]', /Create account/i)
    await tab.click('button.rung', 'Use a passkey')
    await seen(tab, 'did not answer', 'the proof refused')
    await seen(tab, 'Use an authenticator app instead', 'a way on')
    await shot(tab, 'c22-prove-refused')
    off()
    await tab.cdp.send('Fetch.disable')
    await tab.click('button.link', 'Use an authenticator app instead')
    await tab.until(`document.querySelector('input.code')`, 'the authenticator set-up')
    const secret = await tab.evaluate<string>(`document.querySelector('#screen code.mono').textContent.replace(/\\s+/g, '')`)
    await tab.click('input.code')
    await tab.type(code(secret))
    await seen(tab, 'Save your recovery codes', 'the codes')
    await tab.click('button', /^continue\b/i)
    await seen(tab, 'Tick “I saved them somewhere safe” first', 'why it waits')
    await shot(tab, 'c22-codes-hint')
    await tab.click('input[type=checkbox]')
    await tab.click('button', /^continue\b/i)
    await seen(tab, 'Opening Cookrew', 'signed in')
    await tab.close()
  }, 60_000)

  it('C23 a reload in the middle of set-up: back to the choice, then a new set of codes, never the create form', async () => {
    const tab = await device('desktop', { passkeys: 'none' })
    await open(tab, 'create')
    const username = `walkrl${++minted}`
    await tab.click('input[name=username]')
    await tab.type(username)
    await tab.evaluate(`(() => { for (const f of document.querySelectorAll('input[type=password]')) f.value = ${JSON.stringify(PASSWORD)} })()`)
    await tab.click('button[type=submit]', /Create account/i)
    await seen(tab, 'Add a second step', 'the set-up')
    await tab.reload()
    await seen(tab, 'Add a second step', 'the same choice after a reload')
    await tab.click('button.rung', 'authenticator')
    await tab.until(`document.querySelector('input.code')`, 'the authenticator set-up')
    const secret = await tab.evaluate<string>(`document.querySelector('#screen code.mono').textContent.replace(/\\s+/g, '')`)
    await tab.click('input.code')
    await tab.type(code(secret))
    await seen(tab, 'Save your recovery codes', 'the codes')
    const first = await tab.evaluate<string>(`document.querySelector('ul.codes').innerText`)
    await tab.reload()
    await seen(tab, 'Save your recovery codes', 'the codes again after a reload')
    await seen(tab, 'this is a new set', 'why they differ')
    expect(await tab.evaluate<string>(`document.querySelector('ul.codes').innerText`)).not.toBe(first)
    expect(await tab.text()).not.toContain('A place for your work.')
    await shot(tab, 'c23-reload-codes')
    await tab.click('input[type=checkbox]')
    await tab.click('button', /^continue\b/i)
    await seen(tab, 'Opening Cookrew', 'signed in')
    await tab.close()
  }, 60_000)

  it('C24 approving on /account: a number half typed survives the refresh; the field is empty; the row says Sign-in', async () => {
    await site.close()
    site = await bootAuthSite({ secondStep: 'required', domain: 'cookrew.localhost', split: true })
    const owner = await account({ totp: true })
    // The approver: this account's page in a browser signed in on the Mac.
    const macId = String(site.v2.accounts.get(owner.username)?.devices[0]?.id)
    const page = await device('desktop')
    for (const name of ['__Host-cr_session', 'cr_session']) await page.cdp.send('Network.setCookie', { name, value: owner.token, url: `${site.A}/`, path: '/', secure: name.startsWith('__Host-') })
    expect(macId).not.toBe('')
    // The asker: a new phone, its sign-in opened on the API host as the app opens it.
    const app = new Client(site, 'app')
    const phone = desktopDevice('New phone')
    const { challenge, state } = pkce()
    const opened = await app.call(site.API, 'POST', '/v2/auth/requests', { client: 'desktop', device: phone.payload, challenge, state, back: { scheme: true, port: 53111 } })
    expect(opened.status, opened.text).toBe(201)
    expect((await app.call(site.API, 'POST', `/v2/auth/requests/${opened.body.request}/proof`, { signature: signTranscript(phone, String(opened.body.transcript)) })).status).toBe(204)
    const asker = await device('android')
    await asker.goto(`${site.A}/?request=${opened.body.request}`)
    await password(asker, owner.username)
    await asker.click('button.rung', 'Approve on another device')
    const match = await asker.until<string>(`(document.querySelector('.match') || {}).textContent`, 'the number')
    await page.goto(`${site.A}/account`)
    await page.until(`document.querySelector('.req-join .acct-match-field')`, 'the request row', 20_000)
    const look = await page.evaluate<{ chip: string; placeholder: string; fg: string; bg: string }>(`(() => {
      const row = document.querySelector('.req-join'); const never = [...row.querySelectorAll('button')].find((b) => /not me/i.test(b.textContent)); const c = getComputedStyle(never)
      return { chip: row.querySelector('.chip').textContent, placeholder: row.querySelector('.acct-match-field').placeholder, fg: c.color, bg: c.backgroundColor }
    })()`)
    expect(look.chip).toBe('Sign-in')
    expect(look.placeholder).toBe('––')
    expect(look.fg).not.toBe(look.bg)
    await page.click('.req-join .acct-match-field')
    await page.type(match[0])
    await page.evaluate(`void (window.__field = document.querySelector('.req-join .acct-match-field'))`)
    await new Promise((resolve) => setTimeout(resolve, 6_500))
    const kept = await page.evaluate<{ same: boolean; value: string; focused: boolean }>(`(() => { const f = document.querySelector('.req-join .acct-match-field'); return { same: f === window.__field, value: f.value, focused: document.activeElement === f } })()`)
    expect(kept).toEqual({ same: true, value: match[0], focused: true })
    await page.type(match.slice(1))
    await shot(page, 'c24-approver-typing')
    await page.click('.req-join button', /approve/i)
    await seen(asker, 'Opening Cookrew', 'the phone signed in')
    await page.until(`!document.querySelector('.req-join')`, 'the answered row gone')
    await page.close()
    await asker.close()
  }, 90_000)

  it('C25 three wrong numbers typed on /account: the approver is told it was stopped, the asker is told why', async () => {
    await site.close()
    site = await bootAuthSite({ secondStep: 'required', domain: 'cookrew.localhost', split: true })
    const owner = await account({ totp: true })
    const page = await device('desktop')
    for (const name of ['__Host-cr_session', 'cr_session']) await page.cdp.send('Network.setCookie', { name, value: owner.token, url: `${site.A}/`, path: '/', secure: name.startsWith('__Host-') })
    const app = new Client(site, 'app')
    const phone = desktopDevice('New phone')
    const { challenge, state } = pkce()
    const opened = await app.call(site.API, 'POST', '/v2/auth/requests', { client: 'desktop', device: phone.payload, challenge, state, back: { scheme: true, port: 53111 } })
    expect((await app.call(site.API, 'POST', `/v2/auth/requests/${opened.body.request}/proof`, { signature: signTranscript(phone, String(opened.body.transcript)) })).status).toBe(204)
    const asker = await device('android')
    await asker.goto(`${site.A}/?request=${opened.body.request}`)
    await password(asker, owner.username)
    await asker.click('button.rung', 'Approve on another device')
    const match = await asker.until<string>(`(document.querySelector('.match') || {}).textContent`, 'the number')
    const wrong = match === '42' ? '43' : '42'
    await page.goto(`${site.A}/account`)
    for (let i = 0; i < 3; i += 1) {
      await page.until(`document.querySelector('.req-join .acct-match-field')`, 'the request row', 20_000)
      await page.evaluate(`void (document.querySelector('.req-join .acct-match-field').value = '')`)
      await page.click('.req-join .acct-match-field')
      await page.type(wrong)
      await page.click('.req-join button', /approve/i)
      await new Promise((resolve) => setTimeout(resolve, 400))
    }
    await seen(page, 'Three wrong numbers', 'the approver told, in a toast that shows')
    expect(await page.evaluate<string>(`getComputedStyle(document.getElementById('toast')).display`)).toBe('block')
    await page.until(`!document.querySelector('.req-join')`, 'the row gone')
    await shot(page, 'c25-approver-stopped')
    await seen(asker, 'typed wrong three times on your other device', 'the asker told why')
    await shot(asker, 'c25-asker-stopped')
    await page.close()
    await asker.close()
  }, 90_000)

  it('C26 too many sign-ins from one network: /account says so under the button, not in a passing toast', async () => {
    await site.close()
    site = await bootAuthSite({ secondStep: 'required', domain: 'cookrew.localhost', split: true })
    const tab = await device('desktop')
    await tab.goto(`${site.A}/account`)
    await tab.cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/v2/auth/requests', requestStage: 'Request' }] })
    tab.cdp.on('Fetch.requestPaused', ((event: { requestId: string }) => {
      void tab.cdp.send('Fetch.fulfillRequest', {
        requestId: event.requestId,
        responseCode: 429,
        responseHeaders: [{ name: 'content-type', value: 'application/json' }, { name: 'retry-after', value: '60' }],
        body: Buffer.from(JSON.stringify({ error: 'rate_limited', message: 'Too many tries from here. Wait a minute, then try again.' })).toString('base64')
      })
    }) as never)
    await tab.click('button, a', /sign in/i)
    await tab.until(`(document.getElementById('signin-refused') || {}).textContent`, 'the sentence under the button')
    await seen(tab, 'Too many sign-ins from your network', 'said as that')
    await new Promise((resolve) => setTimeout(resolve, 7_000))
    expect(await tab.evaluate<string>(`document.getElementById('signin-refused').textContent`)).toContain('Too many sign-ins')
    await shot(tab, 'c26-too-many-signins')
    await tab.close()
  }, 60_000)

  it('C27 the phone app hands the passkey to Chrome and is led back: "Your browser opens", "Return to the Cookrew app"', async () => {
    const maker = await device('desktop', { passkeys: 'virtual' })
    const username = await passkeyAccount(maker, 'walkha')
    const app = await device('app')
    // The app takes the hand-over link and opens it in the phone's browser (the retired shell's hand-over): its web view stays.
    let handed = ''
    await app.cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/continue?t=*', requestStage: 'Request' }] })
    app.cdp.on('Fetch.requestPaused', ((event: { requestId: string; request: { url: string } }) => {
      handed = event.request.url
      void app.cdp.send('Fetch.fulfillRequest', { requestId: event.requestId, responseCode: 204, responseHeaders: [], body: '' })
    }) as never)
    await open(app)
    await password(app, username)
    await app.click('button.rung', 'Use your passkey in your browser')
    await seen(app, 'Your browser opens.', 'capitalised at the start of the sentence')
    await shot(app, 'c27-app-waiting')
    await app.until(`true`, 'the page')
    for (let i = 0; i < 50 && handed === ''; i += 1) await new Promise((resolve) => setTimeout(resolve, 100))
    expect(handed).toContain('/continue?t=')
    // The phone's browser: the passkey answers there.
    await maker.goto(handed)
    await maker.until(`[...document.querySelectorAll('#screen button')].some((b) => /This is me/i.test(b.textContent))`, 'the confirm button')
    await maker.evaluate(`[...document.querySelectorAll('#screen button')].find((b) => /This is me/i.test(b.textContent)).click()`)
    await seen(maker, 'You’re signed in on Cookrew.', 'the way back named as the app')
    expect(await maker.evaluate<string>(`[...document.querySelectorAll('#screen a.btn')].map((a) => a.textContent + ' ' + a.getAttribute('href')).join()`)).toBe('Return to the Cookrew app cookrew-phone://oauth')
    await shot(maker, 'c27-browser-done')
    // And the app's own page finishes by itself.
    await seen(app, 'Opening Cookrew', 'the app signed in')
    await app.close()
    await maker.close()
  }, 90_000)

  it('C28 one browser, several accounts: sign out then sign in as another; a key left with an abandoned account gets a fresh one', async () => {
    await site.close()
    site = await bootAuthSite({ secondStep: 'required', domain: 'cookrew.localhost', split: true })
    const a = await account({ totp: true, signedIn: false })
    const b = await account({ totp: true, signedIn: false })
    // A third account for the last sign-in: a code is good once per thirty seconds.
    const c = await account({ totp: true, signedIn: false })
    const tab = await device('desktop')
    const signInAs = async (who: { username: string; secret: string }, label: string): Promise<void> => {
      // Generous: two full page trips per sign-in, and QA saw this case time out once inside a loaded full walk.
      await tab.until(`location.pathname === '/' && document.querySelector('input[name=password]')`, `the sign-in page (${label})`, 45_000)
      await password(tab, who.username)
      await tab.until(`document.querySelector('input.code')`, `the code (${label})`)
      await tab.type(code(who.secret))
      await tab.until(`location.pathname === '/account' && document.body.innerText.includes('@${who.username}')`, `back on /account as @${who.username}`, 45_000)
    }
    // 1. @a, then Sign out, then @b: the same browser, straight through.
    await tab.goto(`${site.A}/account`)
    await tab.click('.btn.primary', /sign in/i)
    await signInAs(a, 'first account')
    await tab.click('[data-signout]')
    await tab.until(`!document.body.innerText.includes('@${a.username}')`, 'signed out')
    await tab.goto(`${site.A}/account`)
    await tab.click('.btn.primary', /sign in/i)
    await signInAs(b, 'second account after sign-out')
    await shot(tab, 'c28-second-account')
    // 2. An account begun and abandoned keeps this browser's key: the page offers a fresh one.
    await tab.click('[data-signout]')
    await tab.until(`!document.body.innerText.includes('@${b.username}')`, 'signed out again')
    await tab.goto(`${site.A}/account`)
    await tab.click('button, a', /create account/i)
    await tab.until(`document.querySelectorAll('input[type=password]').length === 2`, 'the create form')
    await tab.click('input[name=username]')
    await tab.type(`walkab${++minted}`)
    await tab.evaluate(`(() => { for (const f of document.querySelectorAll('input[type=password]')) f.value = ${JSON.stringify(PASSWORD)} })()`)
    await tab.click('button[type=submit]', /Create account/i)
    await seen(tab, 'Add a second step', 'the abandoned set-up')
    await tab.goto(`${site.A}/account`)
    await tab.click('.btn.primary', /sign in/i)
    await tab.until(`document.querySelector('input[name=password]')`, 'the sign-in page')
    await password(tab, c.username)
    await seen(tab, 'This browser is linked to another account.', 'said as that, not "did not say what it is"')
    await shot(tab, 'c28-linked-elsewhere')
    await tab.click('button', /fresh key/i)
    await signInAs(c, 'after a fresh key')
    await tab.close()
  }, 240_000)

  it('C29 /account → add an authenticator: asked again in the page (masked), then a phone gets the app button, a computer the QR', async () => {
    await site.close()
    // Every sitting is "older than five minutes" here, so adding a factor always asks again.
    site = await bootAuthSite({ secondStep: 'required', domain: 'cookrew.localhost', split: true, freshWindowMs: 1 })
    for (const kind of ['android', 'desktop'] as const) {
      const username = `walkad${++minted}`
      const mac = desktopDevice('Studio Mac')
      expect((await site.v2.accounts.create({ username, password: PASSWORD, device: mac.payload })).ok).toBe(true)
      site.v2.factors.store.addPasskey(username, { credentialId: `c29-${kind}`, jwk: ed25519().publicJwk, name: 'Touch ID on this Mac', signCount: 0 })
      const session = site.v2.accounts.startSession(username, mac.payload.id, { verifiedBy: 'password' })
      const token = site.v2.tokens.mintSession(username, mac.payload.id, String(session?.jti)).token
      const tab = await device(kind)
      for (const name of ['__Host-cr_session', 'cr_session']) await tab.cdp.send('Network.setCookie', { name, value: token, url: `${site.A}/`, path: '/', secure: name.startsWith('__Host-') })
      await tab.goto(`${site.A}/account`)
      // The page wires its buttons once it has read the account: wait for that, as a hand would.
      await tab.until(`performance.getEntriesByType('resource').some((e) => e.name.includes('/v2/me/requests'))`, 'the page ready')
      await tab.click('[data-add-totp]')
      await tab.until(`document.querySelector('dialog[open] input[type=password]')`, 'the password, asked in the page')
      expect(await tab.evaluate<boolean>(`[...document.querySelectorAll('dialog[open] button')].some((b) => /passkey or code instead/.test(b.textContent))`)).toBe(true)
      await shot(tab, `c29-reauth-${kind}`)
      await tab.click('dialog[open] input[type=password]')
      await tab.type(PASSWORD)
      await tab.key('Enter')
      await tab.until(`document.querySelector('#me-totp .totp-secret')`, 'the authenticator panel')
      const look = await tab.evaluate<{ button: string; key: string; qrFirst: boolean; raw: boolean; placeholder: string }>(`(() => {
        const p = document.getElementById('me-totp'); const q = p.querySelector('svg'); const k = p.querySelector('.totp-secret')
        return { button: (p.querySelector('a.btn.primary') || {}).textContent || '', key: k.textContent, qrFirst: !!q && !!(q.compareDocumentPosition(k) & Node.DOCUMENT_POSITION_FOLLOWING), raw: /otpauth:/.test(p.innerText), placeholder: p.querySelector('input.acct-code').placeholder }
      })()`)
      expect(look.raw).toBe(false)
      expect(look.key).toMatch(/^([A-Z2-7]{4} )+[A-Z2-7]{1,4}$/)
      expect(look.placeholder).not.toBe('123456')
      if (kind === 'android') {
        expect(look.button).toBe('Open the authenticator app')
        expect(look.qrFirst).toBe(false)
      } else {
        expect(look.button).toBe('')
        expect(look.qrFirst).toBe(true)
      }
      await shot(tab, `c29-account-totp-${kind}`)
      await tab.close()
    }
  }, 120_000)

  it('C30 "Not me" on /account: one step in the page (no native dialog), then the locked password stays said', async () => {
    await site.close()
    site = await bootAuthSite({ secondStep: 'required', domain: 'cookrew.localhost', split: true, freshWindowMs: 1 })
    const owner = await account({ totp: true })
    const page = await device('android')
    const natives: string[] = []
    page.cdp.on('Page.javascriptDialogOpening', ((event: { type: string }) => {
      natives.push(event.type)
      void page.cdp.send('Page.handleJavaScriptDialog', { accept: false })
    }) as never)
    for (const name of ['__Host-cr_session', 'cr_session']) await page.cdp.send('Network.setCookie', { name, value: owner.token, url: `${site.A}/`, path: '/', secure: name.startsWith('__Host-') })
    const app = new Client(site, 'app')
    const phone = desktopDevice('New phone')
    const { challenge, state } = pkce()
    const opened = await app.call(site.API, 'POST', '/v2/auth/requests', { client: 'desktop', device: phone.payload, challenge, state, back: { scheme: true, port: 53111 } })
    expect((await app.call(site.API, 'POST', `/v2/auth/requests/${opened.body.request}/proof`, { signature: signTranscript(phone, String(opened.body.transcript)) })).status).toBe(204)
    const asker = await device('desktop')
    await asker.goto(`${site.A}/?request=${opened.body.request}`)
    await password(asker, owner.username)
    await asker.click('button.rung', 'Approve on another device')
    await asker.until(`document.querySelector('.match')`, 'the number')
    await page.goto(`${site.A}/account`)
    await page.until(`document.querySelector('.req-join')`, 'the request row', 20_000)
    await page.click('.req-join button', /not me/i)
    await page.until(`document.querySelector('dialog[open].pw-ask input[type=password]')`, 'one dialog, in the page')
    await seen(page, 'This signs every other device out', 'what it does, in the same step')
    await shot(page, 'c30-not-me-dialog')
    await page.click('dialog[open].pw-ask input[type=password]')
    await page.type(PASSWORD)
    await page.key('Enter')
    await page.until(`document.body.innerText.includes('Your password is locked')`, 'the lock, said after the reload', 20_000)
    await seen(page, 'Change your password now', 'the password row')
    expect(natives).toEqual([])
    await shot(page, 'c30-locked-banner')
    await seen(asker, 'Denied on your other device', 'the asker told')
    await page.close()
    await asker.close()
  }, 90_000)

  it('C31 set-up sub-screens: Back and Remind me (never a cancel called "not now"); /account then nudges to add a step', async () => {
    const tab = await device('app')
    await open(tab, 'create')
    await tab.click('input[name=username]')
    await tab.type(`walkrm${++minted}`)
    await tab.evaluate(`(() => { for (const f of document.querySelectorAll('input[type=password]')) f.value = ${JSON.stringify(PASSWORD)} })()`)
    await tab.click('button[type=submit]', /Create account/i)
    await seen(tab, 'This app can’t make passkeys', 'the app said as the app')
    await tab.click('button.rung', 'authenticator')
    await tab.until(`document.querySelector('input.code')`, 'the authenticator set-up')
    const escapes = await tab.evaluate<string[]>(`[...document.querySelectorAll('#screen .links button.link')].map((b) => b.textContent)`)
    expect(escapes).toEqual(['Back', 'Remind me next time'])
    await shot(tab, 'c31-subscreen-escapes')
    await tab.click('button.link', 'Remind me next time')
    await seen(tab, 'Opening Cookrew', 'in, reminded next time')
    await tab.close()
    // The account page of an account with no second step says so, with the way to add one.
    await site.close()
    site = await bootAuthSite({ secondStep: 'required', domain: 'cookrew.localhost', split: true })
    const owner = await account()
    const me = await device('desktop')
    for (const name of ['__Host-cr_session', 'cr_session']) await me.cdp.send('Network.setCookie', { name, value: owner.token, url: `${site.A}/`, path: '/', secure: name.startsWith('__Host-') })
    await me.goto(`${site.A}/account`)
    await seen(me, 'Your account has no second step yet', 'the nudge')
    await shot(me, 'c31-account-nudge')
    await me.close()
  }, 90_000)

  it('C32 a sign-in the native phone app started, finished in the phone browser (Android, iOS): the app collects it', async () => {
    await site.close()
    site = await bootAuthSite({ secondStep: 'required', domain: 'cookrew.localhost', split: true })
    for (const kind of ['android', 'ios'] as const) {
      const owner = await account({ totp: true, signedIn: false })
      // The native app: a phone key, a console request that asks to collect, proved; then it hands the page to the browser.
      const app = new Client(site, 'native-app')
      const key = browserDevice(kind === 'ios' ? 'Console on iPhone' : 'Console on Android phone')
      const phone = { ...key, payload: { ...key.payload, kind: 'phone' as const } }
      const { verifier, challenge, state } = pkce()
      const opened = await app.call(site.API, 'POST', '/v2/auth/requests', { client: 'console', device: phone.payload, challenge, state, collect: true })
      expect(opened.status, opened.text).toBe(201)
      expect((await app.call(site.API, 'POST', `/v2/auth/requests/${opened.body.request}/proof`, { signature: signTranscript(phone, String(opened.body.transcript)) })).status).toBe(204)
      const tab = await device(kind)
      await tab.goto(`${site.A}/?request=${opened.body.request}`)
      await seen(tab, 'Cookrew app', 'named as the app')
      await seen(tab, 'Continue only if you started this in the Cookrew app on this phone.', 'the warning')
      await shot(tab, `c32-${kind}-asked-by-app`)
      await password(tab, owner.username)
      await tab.until(`document.querySelector('input.code')`, 'the code')
      await tab.type(code(owner.secret))
      await seen(tab, 'Go back to the Cookrew app', 'sent back to the app, not to a page that refuses it')
      expect(await tab.evaluate<string>(`[...document.querySelectorAll('#screen a.btn')].map((x) => x.textContent + ' ' + x.getAttribute('href')).join()`)).toBe('Return to the Cookrew app cookrew://')
      await shot(tab, `c32-${kind}-go-back`)
      // The app, on its way back to the front: collects with its verifier.
      const collected = await app.call(site.API, 'POST', '/v2/auth/token', { request: opened.body.request, verifier })
      expect(collected.status, collected.text).toBe(201)
      expect(collected.body.username).toBe(owner.username)
      await tab.close()
    }
  }, 90_000)

  it('C1 authenticator on a new desktop: every way is named, a wrong code is cleared, the right one signs in', async () => {
    const owner = await account({ totp: true, codes: true })
    const tab = await device('desktop')
    await open(tab)
    await shot(tab, 'c01-sign-in')
    await password(tab, owner.username)
    await seen(tab, 'Approve on another device', 'the ladder with approve')
    await seen(tab, '“Studio Mac”', 'the device named')
    await seen(tab, 'Enter a code from your authenticator app', 'the authenticator rung')
    await seen(tab, 'Use a recovery code', 'the recovery link')
    await shot(tab, 'c01-ladder')
    await tab.click('button.rung', 'authenticator')
    await tab.until(`document.querySelector('input.code')`, 'the code field')
    await tab.type('000000')
    await seen(tab, 'didn’t match', 'the wrong-code sentence')
    expect(await tab.evaluate<string>(`document.querySelector('input.code').value`)).toBe('')
    await shot(tab, 'c01-wrong-code')
    await tab.type(code(owner.secret))
    await seen(tab, 'Opening Cookrew', 'signed in, handed back to the app')
    await shot(tab, 'c01-signed-in')
    await tab.close()
  }, 60_000)

  it('C2 approve on the Mac: the number is shown, the approval signs the browser in (it used to say "timed out")', async () => {
    const owner = await account({ totp: true })
    const tab = await device('desktop')
    await open(tab)
    await password(tab, owner.username)
    await tab.click('button.rung', 'Approve on another device')
    const match = await tab.until<string>(`(document.querySelector('.match') || {}).textContent`, 'the number')
    await seen(tab, 'Check “Studio Mac”', 'where to look')
    await shot(tab, 'c02-approve-number')
    await approveOnMac(owner.token, match)
    await seen(tab, 'Opening Cookrew', 'signed in after the approval')
    await shot(tab, 'c02-approved')
    await tab.close()
  }, 60_000)

  it('C3 denied on the Mac: said as a denial, and "Try again" keeps the name', async () => {
    const owner = await account({ totp: true })
    const tab = await device('desktop')
    await open(tab)
    await password(tab, owner.username)
    await tab.click('button.rung', 'Approve on another device')
    const match = await tab.until<string>(`(document.querySelector('.match') || {}).textContent`, 'the number')
    await approveOnMac(owner.token, match, 'deny')
    await seen(tab, 'Denied on your other device', 'the denial')
    await shot(tab, 'c03-denied')
    await tab.click('button', /Try again/i)
    await tab.until(`document.querySelector('input[name=username]') && document.querySelector('input[name=username]').value === ${JSON.stringify(owner.username)}`, 'the name kept')
    await shot(tab, 'c03-again-name-kept')
    await tab.close()
  }, 60_000)

  it('C4 one way only (authenticator): taken at once, and "Try another way" reaches the recovery code', async () => {
    const owner = await account({ totp: true, signedIn: false, codes: true })
    const tab = await device('desktop')
    await open(tab)
    await password(tab, owner.username)
    await tab.until(`document.querySelector('input.code')`, 'straight to the code')
    await tab.click('button.link', 'Try another way')
    await seen(tab, 'Use a recovery code', 'the recovery link on the list')
    await shot(tab, 'c04-another-way')
    await tab.click('button.link', 'Use a recovery code')
    await tab.until(`document.querySelector('input.mono')`, 'the recovery field')
    await tab.type('ZZZZ-ZZZZ')
    await tab.key('Enter')
    await seen(tab, 'not one of your recovery codes', 'a wrong rescue code')
    await shot(tab, 'c04-wrong-recovery')
    await tab.type(owner.codes[0])
    await tab.key('Enter')
    await seen(tab, 'That code is used up now.', 'the recovery code said spent, and what to do')
    await shot(tab, 'c04-recovery-notice')
    await tab.click('button', /^continue\b/i)
    await seen(tab, 'Opening Cookrew', 'in with a recovery code')
    await tab.close()
    // The same code again, on another device: spent.
    const again = await device('desktop')
    await open(again)
    await password(again, owner.username)
    // The first phone is signed in now, so it is offered as a place to approve: the list shows.
    await seen(again, 'Approve on another device', 'the first phone offered to approve')
    await again.click('button.link', 'Use a recovery code')
    await again.until(`document.querySelector('input.mono')`, 'the recovery field')
    await again.type(owner.codes[0])
    await again.key('Enter')
    await seen(again, 'not one of your recovery codes', 'a spent code refused')
    await shot(again, 'c04-reused-recovery')
    await again.close()
  }, 90_000)

  it('C5 five wrong codes: back to the password with the name, not "timed out"', async () => {
    const owner = await account({ totp: true, signedIn: false })
    const tab = await device('desktop')
    await open(tab)
    await password(tab, owner.username)
    await tab.until(`document.querySelector('input.code')`, 'the code field')
    for (let i = 0; i < 8; i += 1) {
      await tab.until(`(document.querySelector('input.code') && document.querySelector('input.code').value === '' && !document.querySelector('[aria-busy=true]')) || document.querySelector('input[name=password]')`, 'an empty code field, or the password')
      if (await tab.evaluate<boolean>(`!!document.querySelector('input[name=password]')`)) break
      await tab.click('input.code')
      await tab.type('111111')
      await tab.until(`document.querySelector('input[name=password]') || (document.querySelector('input.code') && document.querySelector('input.code').value === '')`, 'the answer')
    }
    await seen(tab, 'Too many incorrect codes', 'too many tries, said as that')
    expect(await heading(tab)).toBe('Welcome back.')
    expect(await tab.evaluate<string>(`document.querySelector('input[name=username]').value`)).toBe(owner.username)
    await shot(tab, 'c05-too-many')
    await tab.close()
  }, 60_000)

  it('C6 the phone app (no passkeys in its web view): no passkey button, the passkey rung is handed to the browser', async () => {
    // A passkey account, made for real in a desktop browser with a virtual authenticator.
    const desk = await device('desktop', { passkeys: 'virtual' })
    await open(desk, 'create')
    const username = `walkpk${++minted}`
    await desk.click('input[name=username]')
    await desk.type(username)
    const fields = await desk.evaluate<number>(`document.querySelectorAll('input[type=password]').length`)
    expect(fields).toBe(2)
    await desk.evaluate(`(() => { const [a, b] = document.querySelectorAll('input[type=password]'); for (const f of [a, b]) { f.value = ${JSON.stringify(PASSWORD)} } })()`)
    await desk.click('button[type=submit]', /Create account/i)
    await seen(desk, 'Add a second step', 'the set-up')
    await shot(desk, 'c06-setup-choose')
    await desk.click('button.rung', 'Use a passkey')
    await seen(desk, 'Save your recovery codes', 'the codes')
    await shot(desk, 'c06-codes')
    await desk.click('input[type=checkbox]')
    await desk.click('button', /Continue/i)
    await seen(desk, 'Opening Cookrew', 'the new account signed in')
    // The phone app: the same account, from its web view.
    const app = await device('app')
    await open(app)
    expect(await app.evaluate<boolean>(`[...document.querySelectorAll('button')].some((b) => /Sign in with a passkey/.test(b.textContent))`)).toBe(false)
    await shot(app, 'c06-app-sign-in')
    await password(app, username)
    await seen(app, 'Use your passkey in your browser', 'the hand-over rung')
    await shot(app, 'c06-app-ladder')
    await app.close()
    await desk.close()
  }, 90_000)

  it('C7 a passkey that fails here: try again, use one from another browser, and the other browser finishes it', async () => {
    const maker = await device('desktop', { passkeys: 'virtual' })
    await open(maker, 'create')
    const username = `walkpx${++minted}`
    await maker.click('input[name=username]')
    await maker.type(username)
    await maker.evaluate(`(() => { for (const f of document.querySelectorAll('input[type=password]')) f.value = ${JSON.stringify(PASSWORD)} })()`)
    await maker.click('button[type=submit]', /Create account/i)
    await maker.click('button.rung', 'Use a passkey')
    await seen(maker, 'Save your recovery codes', 'the codes')
    await maker.click('input[type=checkbox]')
    await maker.click('button', /Continue/i)
    await seen(maker, 'Opening Cookrew', 'made')
    // Another computer, whose authenticator does not hold this passkey.
    const other = await device('desktop', { passkeys: 'virtual' })
    await open(other)
    await password(other, username)
    await other.until(`document.querySelector('button.rung') || /No passkey was used/.test(document.body.innerText)`, 'the ladder or the passkey')
    if (await other.evaluate<boolean>(`!!document.querySelector('button.rung')`)) await other.click('button.rung', 'Use your passkey')
    await seen(other, 'No passkey was used', 'the passkey refused here')
    await seen(other, 'Use a passkey from another browser', 'the hand-over offered')
    await shot(other, 'c07-passkey-failed')
    await other.front()
    await other.click('button', /Use a passkey from another browser/i)
    await seen(other, 'Use your passkey in another browser', 'the hand-over screen')
    // The link, taken the way a person takes it: the Copy button.
    await other.evaluate(`void (navigator.clipboard.writeText = (t) => ((window.__copied = t), Promise.resolve()))`)
    await other.click('button', /Copy link/i)
    const url = await other.until<string>('window.__copied', 'the copied link')
    await shot(other, 'c07-handover')
    // Opened in the browser that holds the passkey: it asks whose sign-in first, then the passkey.
    await maker.goto(url)
    await seen(maker, `Sign @${username} in on`, 'whose sign-in, before the passkey')
    await shot(maker, 'c07-continue-confirm')
    // The person is in that browser now: a passkey is only asked for in the page in front.
    await maker.front()
    // Pressed in the page (not by a CDP mouse event): with two headless tabs the synthesized mouse
    // event never reached this button's handler, though nothing covered it (elementFromPoint).
    await maker.until(`[...document.querySelectorAll('#screen button')].some((b) => /This is me/i.test(b.textContent))`, 'the confirm button')
    await maker.evaluate(`[...document.querySelectorAll('#screen button')].find((b) => /This is me/i.test(b.textContent)).click()`)
    await seen(maker, 'Done. Go back.', 'the passkey answered there')
    // And the browser that began it finishes by itself.
    await seen(other, 'Opening Cookrew', 'signed in where it began')
    await shot(other, 'c07-finished-where-it-began')
    await other.close()
    await maker.close()
  }, 90_000)

  it('C8 no second step and a new phone: asked on the Mac, then sets up its own step or is reminded later', async () => {
    const owner = await account()
    const tab = await device('android', { passkeys: 'none' })
    await open(tab)
    await password(tab, owner.username)
    const match = await tab.until<string>(`(document.querySelector('.match') || {}).textContent`, 'straight to approve (the one way)')
    await shot(tab, 'c08-approve-first')
    await approveOnMac(owner.token, match)
    await seen(tab, 'Add a second step', 'the set-up after the approval')
    await shot(tab, 'c08-setup-after-approve')
    await tab.click('button.link', 'Remind me next time')
    await seen(tab, 'Opening Cookrew', 'signed in, reminded later')
    await tab.close()
  }, 60_000)

  it('C9 no second step and nobody to ask: a screen that says where to add one, not a sentence under the form', async () => {
    const owner = await account({ signedIn: false })
    // The account's only device is not this one, and it holds no session.
    const tab = await device('desktop')
    await open(tab)
    await password(tab, owner.username)
    await seen(tab, 'Add a second step first', 'the explained wall')
    await shot(tab, 'c09-no-second-step')
    await tab.close()
  }, 60_000)

  it('C10 password locked after "Not me": said, with what still works', async () => {
    const owner = await account({ totp: true })
    site.v2.factors.store.setMustChangePassword(owner.username, true)
    const tab = await device('desktop')
    await open(tab)
    await password(tab, owner.username)
    await seen(tab, 'This password is locked', 'the lock')
    await shot(tab, 'c10-locked')
    site.v2.factors.store.setMustChangePassword(owner.username, false)
    await tab.close()
  }, 60_000)

  it('C11 the sign-in times out: the whole request ends, saying whose', async () => {
    const owner = await account({ totp: true, signedIn: false })
    const tab = await device('desktop')
    await open(tab)
    await password(tab, owner.username)
    await tab.until(`document.querySelector('input.code')`, 'the code')
    await tab.skew(25 * 60 * 1000)
    await seen(tab, 'timed out', 'the time-out')
    await seen(tab, `@${owner.username}`, 'the name in it')
    await shot(tab, 'c11-expired')
    await tab.close()
  }, 60_000)

  it('C12 offline: the page says so and keeps the screen', async () => {
    const owner = await account({ totp: true, signedIn: false })
    const tab = await device('desktop')
    await open(tab)
    await tab.cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    await password(tab, owner.username)
    await seen(tab, 'could not be reached', 'offline, said')
    await shot(tab, 'c12-offline')
    await tab.cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
    await tab.key('Enter')
    await tab.until(`document.querySelector('input.code')`, 'back online, on to the code')
    await tab.close()
  }, 60_000)

  it('C13 the same link in a second browser: "open in another browser", said plainly', async () => {
    const tab = await device('desktop')
    const { request } = await open(tab)
    // Another browser altogether (its own cookies), as a forwarded link would be opened.
    const elsewhere = await launchBrowser()
    const second = await elsewhere.open(DESKTOP)
    await second.goto(`${site.A}/?request=${request}`)
    await seen(second, 'This sign-in is open in another browser', 'the one-browser rule')
    await shot(second, 'c13-claimed')
    await elsewhere.close()
    await tab.close()
  }, 60_000)
})
