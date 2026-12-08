import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PASSWORD, Client, bootAuthSite, browserDevice, codeOf, desktopDevice, pkce, signTranscript, type AuthSite, type Device } from './support/auth-site-harness'
import { signInOnAuthHost } from './support/console-client'

/**
 * THE NATIVE PHONE APP SIGNS IN AS THE CONSOLE, AND THE CODE COMES BACK TO THE APP
 * (owner 12-08, 原生全平台). The app's page is not in a browser: the phone's browser
 * answers the request, and its way back is cookrew://console-auth, which the app
 * opens and spends with the verifier only it holds. Seen on the S24 before this:
 * the code went to console.cookrew.dev in Chrome, which said "That sign-in was not
 * started in this browser", and the app waited forever.
 */

let site: AuthSite
const username = 'phoneowner'
let approver = ''

beforeAll(async () => {
  site = await bootAuthSite({ split: true })
  const mac = desktopDevice('Studio Mac')
  const made = await new Client(site).api('POST', '/v2/accounts', { username, password: PASSWORD, device: mac.payload })
  expect(made.status, made.text).toBe(201)
  approver = String((made.body.session as { token: string }).token)
})

afterAll(async () => {
  await site.close()
})

const phone = (): Device => {
  const d = browserDevice('Console on Android phone')
  return { ...d, payload: { ...d.payload, kind: 'phone' as unknown as 'browser' } }
}

async function open(device: Device, back: unknown): Promise<{ status: number; body: Record<string, unknown>; verifier: string; state: string }> {
  const { verifier, challenge, state } = pkce()
  const app = new Client(site, 'phone-app')
  const opened = await app.api('POST', '/v2/auth/requests', { client: 'console', device: device.payload, challenge, state, back })
  if (opened.status === 201) {
    const proved = await app.api('POST', `/v2/auth/requests/${opened.body.request}/proof`, { signature: signTranscript(device, String(opened.body.transcript)) })
    expect(proved.status, proved.text).toBe(204)
  }
  return { status: opened.status, body: opened.body, verifier, state }
}

describe("the phone app's console sign-in", () => {
  it('comes back to the app by its scheme, and only the app can spend the code', async () => {
    const opened = await open(phone(), { scheme: true })
    expect(opened.status).toBe(201)
    const back = await signInOnAuthHost(site, String(opened.body.authorizeUrl), { username, approver })
    expect(back.startsWith('cookrew://console-auth#')).toBe(true)
    const { code, state } = codeOf({ url: back })
    expect(state).toBe(opened.state)
    // The app spends it with the verifier only it holds, and holds a console's session.
    const spent = await new Client(site, 'phone-app').api('POST', '/v2/auth/token', { code, verifier: opened.verifier })
    expect(spent.status, spent.text).toBe(201)
  })

  it('without a way back of its own, still returns to the console page (the browser console)', async () => {
    const opened = await open(browserDevice('Chrome on macOS'), undefined)
    expect(opened.status).toBe(201)
    const back = await signInOnAuthHost(site, String(opened.body.authorizeUrl), { username, approver })
    expect(back.includes('/auth/complete?')).toBe(true)
  })

  it('is refused for a browser key, and for a loopback port', async () => {
    expect((await open(browserDevice('Chrome on macOS'), { scheme: true })).status).toBe(400)
    expect((await open(phone(), { scheme: true, port: 53111 })).status).toBe(400)
    expect((await open(phone(), { scheme: false })).status).toBe(400)
  })
})
