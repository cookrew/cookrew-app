import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PASSWORD, bearer, bootAuthSite, desktopDevice, Client, type AuthSite } from './support/auth-site-harness'
import { launchBrowser, type Browser, type Tab, type Viewport } from './support/chrome-driver'
import { buildConsole } from './support/console-stage'
import { startPagesHost, type PagesHost } from './support/pages-host'
import { MEMBER_BROWSER, NOTE_CARD, OWNER_BROWSER, startRoomMachine, type RoomMachine } from './support/room-machine'

/**
 * A ROOM'S MEMBER ON THE CONSOLE, IN A REAL BROWSER (owner 2026-12-05: "需要修复让console上的成员和desktop上的
 * 使用体验一致"). Headless Chrome with a virtual passkey, the built console on its static host, the registry on
 * its split hosts, and a sandbox holding a real line with a real Room door (support/room-machine.ts). The
 * member was let in by the owner and has no machine of their own, as @irisyuan had none.
 *
 *   1. signed in: Devices draws the owner's sandbox as a frame with its agent, and never "No machines yet";
 *   2. the frame pressed: the Room opens, the desktop's member view, on its welcome with real presses;
 *   3. SAY HELLO: a line said in the Room, which the owner's own log holds;
 *   4. @agent with collaboration off: the desktop's refusal; on: the agent's reply in the same timeline;
 *   5. a note read and written, and a new note made;
 *   6. browsers: the owner's watched (view only), the member's own used (a press on its picture);
 *   7. taken off the Room: the member is cut off, and the Room says so.
 *
 * Run at 1440 and at 500 px wide (a phone: CHAT first, the cards under it).
 *
 * GATED (COOKREW_MEMBER_ROOM_E2E=1): it builds the console and launches Chrome.
 *   COOKREW_MEMBER_ROOM_E2E=1 npx vitest run tests/console-member-room.e2e.test.ts
 *   COOKREW_MEMBER_ROOM_SHOTS=<dir>   where the screenshots go (default docs/console-member-room)
 */

const armed = process.env.COOKREW_MEMBER_ROOM_E2E === '1'
const suite = armed ? describe : describe.skip
const shots = process.env.COOKREW_MEMBER_ROOM_SHOTS ?? path.resolve(__dirname, '..', 'docs', 'console-member-room')
const MINUTE = 60_000
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const OWNER = 'roomhost'
const MEMBER = 'roommate'
const DESKTOP: Viewport = { width: 1440, height: 900, mobile: false }
const PHONE_500: Viewport = { width: 500, height: 960, mobile: true }

interface Stage {
  readonly site: AuthSite
  readonly host: PagesHost
  readonly machine: RoomMachine
  readonly ownerToken: string
  readonly sandboxId: string
  close(): Promise<void>
}

async function bootStage(): Promise<Stage> {
  const scratch = mkdtempSync(path.join(tmpdir(), 'cookrew-member-room-'))
  const undo: (() => Promise<void> | void)[] = [() => rmSync(scratch, { recursive: true, force: true })]
  const close = async (): Promise<void> => {
    for (const step of undo.reverse()) await Promise.resolve(step()).catch(() => undefined)
  }
  try {
    const placeholder = path.join(scratch, 'empty')
    mkdirSync(placeholder)
    writeFileSync(path.join(placeholder, 'index.html'), '<!doctype html><title>not deployed yet</title>')
    const host = await startPagesHost(placeholder)
    undo.push(() => host.close())
    const site = await bootAuthSite({ split: true, secondStep: 'legacy', consoleOrigin: host.origin, domain: 'cookrew.localhost' })
    undo.push(() => site.close())
    host.deploy(buildConsole(path.join(scratch, 'console'), { api: site.API, auth: site.A }, 'vite.console.config.ts').dir)

    const api = new Client(site, 'stage')
    // The owner: an account, its desktop, and a sandbox device of it.
    const ownerDesk = desktopDevice('Owner Mac')
    const made = await api.call(site.API, 'POST', '/v2/accounts', { username: OWNER, password: PASSWORD, device: ownerDesk.payload })
    if (made.status !== 201) throw new Error(`no owner account: ${made.status} ${made.text}`)
    const ownerToken = String((made.body.session as { token: string }).token)
    const code = await api.call(site.API, 'POST', '/v2/me/join-codes', { purpose: 'sandbox' }, bearer(ownerToken))
    if (code.status !== 201) throw new Error(`no sandbox code: ${code.status} ${code.text}`)
    const sandbox = desktopDevice('Sandbox 1')
    const joined = await api.call(site.API, 'POST', '/v2/join', { code: code.body.code, device: sandbox.payload })
    if (joined.status !== 201) throw new Error(`the sandbox did not join: ${joined.status} ${joined.text}`)
    const sandboxToken = String(joined.body.token)

    // The member: an account with one passkey and no machine (as @irisyuan's).
    const memberDesk = desktopDevice('Member laptop, never online')
    const member = await api.call(site.API, 'POST', '/v2/accounts', { username: MEMBER, password: PASSWORD, device: memberDesk.payload })
    if (member.status !== 201) throw new Error(`no member account: ${member.status} ${member.text}`)
    const machine = await startRoomMachine({ registry: site.API, owner: OWNER, deviceId: sandbox.payload.id, token: sandboxToken, memberBrowserBy: MEMBER })
    undo.push(() => machine.close())
    await machine.online()
    return { site, host, machine, ownerToken, sandboxId: sandbox.payload.id, close }
  } catch (error) {
    await close()
    throw error
  }
}

/** A passkey of the member's, new for each browser (a virtual authenticator starts its count at 0). */
function memberPasskey(stage: Stage, label: string): { id: Buffer; pkcs8: string } {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const passkey = { id: randomBytes(16), pkcs8: pair.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64') }
  const added = stage.site.v2.factors.store.addPasskey(MEMBER, { credentialId: passkey.id.toString('base64url'), jwk: pair.publicKey.export({ format: 'jwk' }) as Record<string, string>, name: label, signCount: 0 })
  if (!added.ok) throw new Error('the member’s passkey was not kept')
  return passkey
}

/** The owner's member list for the sandbox (the owner's desktop, as Share does it). */
async function members(stage: Stage, usernames: readonly string[]): Promise<void> {
  const put = await new Client(stage.site, 'owner-share').call(stage.site.API, 'PUT', `/v2/me/sandboxes/${stage.sandboxId}/guests`, { usernames }, bearer(stage.ownerToken))
  if (put.status !== 200) throw new Error(`the owner could not set the members: ${put.status} ${put.text}`)
}

suite('a Room’s member on the console', () => {
  let stage: Stage

  beforeAll(async () => {
    mkdirSync(shots, { recursive: true })
    stage = await bootStage()
  }, 6 * MINUTE)

  afterAll(async () => {
    await stage?.close()
  })

  it.each([
    ['desktop', DESKTOP],
    ['phone', PHONE_500]
  ] as const)('at a %s’s width: signs in, opens the Room, chats, asks the agent, writes a note, uses a browser, and is cut off when removed', async (name, viewport) => {
    await members(stage, [MEMBER])
    await stage.machine.collab(false)
    let browser: Browser | null = null
    try {
      browser = await launchBrowser()
      const tab: Tab = await browser.open(viewport)
      const shot = (label: string): Promise<void> => tab.shot(path.join(shots, `${name}-${label}.png`))
      const passkey = memberPasskey(stage, name)
      await tab.cdp.send('WebAuthn.enable')
      const { authenticatorId } = await tab.cdp.send<{ authenticatorId: string }>('WebAuthn.addVirtualAuthenticator', {
        options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true }
      })
      await tab.cdp.send('WebAuthn.addCredential', {
        authenticatorId,
        credential: { credentialId: passkey.id.toString('base64'), isResidentCredential: true, rpId: 'cookrew.localhost', privateKey: passkey.pkcs8, userHandle: Buffer.from(stage.site.v2.factors.store.userHandle(MEMBER), 'base64url').toString('base64'), signCount: 0 }
      })

      // 1. Signed in: the owner's sandbox is a frame on Devices, with its agent.
      await tab.goto(`${stage.host.origin}/`)
      await tab.until(`document.querySelector('.cd-signin .cd-primary')`, 'the sign-in view')
      await tab.click('.cd-primary', 'Sign in')
      await tab.until(`location.origin === ${JSON.stringify(stage.site.A)} && /passkey/i.test(document.body.innerText)`, 'the auth host', 30_000)
      await tab.click('button', /sign in with a passkey/i)
      await tab.until(`location.origin === ${JSON.stringify(stage.host.origin)} && location.pathname === '/'`, 'back on the console', 30_000)
      await tab.until(`document.querySelector('.dc-machine[data-shared="true"]')`, 'the shared sandbox’s frame', 45_000)
      await tab.until(`document.querySelector('.dc-machine[data-shared="true"]').innerText.includes('Shared with you · 1 agent')`, 'its agent, read through the member’s pass', 45_000)
      expect(await tab.text()).not.toContain('No machines yet')
      expect(await tab.text()).not.toMatch(/Cookrew app/)
      await sleep(400)
      await shot('1-devices-shared-frame')

      // 2. The frame pressed: the Room, the desktop's member view, on its welcome.
      // Its name under it, as a person presses it (the frame's own Open is for a keyboard).
      await tab.click('.dc-machine[data-shared="true"] .zv-machine-label b', `@${OWNER}’s sandbox`)
      await tab.until(`document.querySelector('.cd-room .cr-room-view [data-welcome-step="chat"] button')`, 'the Room, open on its welcome', 30_000)
      // Its steps follow the Room's cards once they are read: a note to open, a browser to look at.
      await tab.until(`document.querySelector('.cr-room-welcome [data-welcome-step="browser"]')`, 'the welcome, with the Room’s cards read', 30_000)
      const welcome = await tab.text()
      expect(welcome).toContain(`@${OWNER} shared`)
      expect(welcome).toContain('SAY HELLO')
      expect(welcome).toMatch(/OPEN NOTES/)
      expect(welcome).toMatch(/OPEN BROWSER/)
      expect(welcome).not.toContain('GET THE APP')
      expect(await tab.evaluate<string>('location.search')).toBe(`?sandbox=${stage.sandboxId}`)
      await tab.until(`document.querySelector('[data-card-kind="note"] textarea') && !document.querySelector('[data-card-kind="note"] textarea').disabled`, 'the note, read', 30_000)
      await sleep(400)
      await shot('2-room-welcome')

      // 3. SAY HELLO: the box, a line, and the owner's log holds it.
      const hello = `hello from the console at ${name} width`
      await tab.click('[data-welcome-step="chat"] button', 'SAY HELLO')
      await tab.until(`document.activeElement?.getAttribute('aria-label') === 'Message the room'`, 'the box, given the focus')
      await tab.type(hello)
      await tab.key('Enter')
      await tab.until(`[...document.querySelectorAll('.cr-room-line')].some((line) => line.innerText.includes(${JSON.stringify(hello)}))`, 'the line, in the CHAT', 30_000)
      expect(stage.machine.log().some((one) => one.author.username === MEMBER && one.author.role === 'guest' && one.text === hello)).toBe(true)
      await tab.click('.cr-room-welcome button', 'GOT IT')
      await sleep(300)
      await shot('3-said-hello')

      // 4. @agent: refused while collaboration is off, as the desktop says it; answered once it is on.
      await tab.click('input[aria-label="Message the room"]')
      await tab.type('@agent what is the plan?')
      await tab.key('Enter')
      await tab.until(`document.querySelector('.cr-room-view-say')?.innerText.includes('Only @${OWNER} can ask the agent in this room.')`, 'the refusal, the desktop’s sentence', 30_000)
      await sleep(300)
      await shot('4a-agent-refused')
      await stage.machine.collab(true)
      const asked = stage.machine.asked.length
      // The box still holds the ask: sent again now that the owner let members ask.
      // The Room's log is the Room's: a reply from an earlier visit is already in it, so this one is counted.
      const repliesBefore = await tab.evaluate<number>(`document.querySelectorAll('.cr-room-agent').length`)
      await tab.click('.cr-room-view-box button[type="submit"]', 'SEND')
      await tab.until(
        `document.querySelectorAll('.cr-room-agent').length > ${repliesBefore} && [...document.querySelectorAll('.cr-room-agent')].at(-1).innerText.includes('I read the plan note')`,
        'the agent’s reply, in the same timeline',
        60_000
      )
      expect(stage.machine.asked.length).toBe(asked + 1)
      expect(stage.machine.asked.at(-1)?.by).toBe(MEMBER)
      const log = stage.machine.log()
      const ask = log.findLast((one) => one.author.username === MEMBER && one.text.startsWith('@agent'))
      const reply = log.findLast((one) => one.author.role === 'agent')
      expect(ask).toBeDefined()
      expect(reply?.text).toContain(`Hello @${MEMBER}`)
      expect(reply!.id).toBeGreaterThan(ask!.id)
      await sleep(400)
      await shot('4b-agent-replied')

      // 5. A note read and written, and a new one made.
      const words = `# Plan\n\nShip the console Room. (${name}: written by @${MEMBER})`
      await tab.evaluate(`(() => {
        const box = document.querySelector('[data-card-id="${NOTE_CARD}"] textarea')
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
        set.call(box, ${JSON.stringify(words)})
        box.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      })()`)
      await tab.click(`[data-card-id="${NOTE_CARD}"] button[type="submit"]`, 'SAVE')
      // Saved: the sandbox holds these words, and the card says who wrote them (the button rests: nothing unsaved).
      for (let i = 0; i < 100 && stage.machine.noteText(NOTE_CARD) !== words; i += 1) await sleep(100)
      expect(stage.machine.noteText(NOTE_CARD)).toBe(words)
      await tab.until(
        `document.querySelector('[data-card-id="${NOTE_CARD}"]').innerText.includes('by @${MEMBER}') && document.querySelector('[data-card-id="${NOTE_CARD}"] button[type="submit"]').disabled`,
        'the note, saved with its author',
        30_000
      )
      const notesBefore = stage.machine.notes().length
      await tab.click('.cr-member-cards button', 'NEW NOTE')
      await tab.until(`document.querySelectorAll('[data-card-kind="note"]').length === ${notesBefore + 1}`, 'the new note, listed', 30_000)
      expect(stage.machine.notes().length).toBe(notesBefore + 1)
      await sleep(300)
      await shot('5-notes')

      // 6. Browsers: the owner's watched, the member's own used.
      await tab.until(`document.querySelector('[data-card-id="${OWNER_BROWSER}"] img') && document.querySelector('[data-card-id="${MEMBER_BROWSER}"] img')`, 'both pictures', 30_000)
      const watched = await tab.evaluate<string>(`document.querySelector('[data-card-id="${OWNER_BROWSER}"]').innerText`)
      expect(watched).toContain(`View only: @${OWNER} can let you use it.`)
      expect(await tab.evaluate<boolean>(`!document.querySelector('[data-card-id="${OWNER_BROWSER}"] input')`)).toBe(true)
      expect(await tab.evaluate<string>(`document.querySelector('[data-card-id="${MEMBER_BROWSER}"]').innerText`)).toContain('You can use this browser.')
      await tab.click(`[data-card-id="${MEMBER_BROWSER}"] img`)
      for (let i = 0; i < 40 && !stage.machine.browsed.some((one) => one.cardId === MEMBER_BROWSER && one.action.kind === 'click'); i += 1) await sleep(150)
      expect(stage.machine.browsed.some((one) => one.cardId === MEMBER_BROWSER && one.action.kind === 'click')).toBe(true)
      expect(stage.machine.browsed.some((one) => one.cardId === OWNER_BROWSER)).toBe(false)
      await tab.evaluate(`document.querySelector('[data-card-id="${OWNER_BROWSER}"]').scrollIntoView({ block: 'center' })`)
      await sleep(300)
      await shot('6-browsers')

      // 7. Taken off the Room: cut off, and told.
      await members(stage, [])
      await tab.until(`document.querySelector('.cr-room-view-box input')?.disabled === true`, 'the box, closed', 60_000)
      // Said as a removal, the desktop's sentence (the relay's own "not found" is not "this sandbox has no room").
      await tab.until(`document.querySelector('.cr-room-view-say')?.innerText.includes('@${OWNER} removed you from this room.')`, 'the removal, said', 30_000)
      // And the registry says so to this very page: no new pass into that sandbox for this console's session.
      const refused = await tab.evaluate<number>(`(async () => {
        const kept = JSON.parse(localStorage.getItem('cr_console_session'))
        const answer = await fetch(${JSON.stringify(stage.site.API)} + '/v2/guest-pass', { method: 'POST', mode: 'cors', credentials: 'omit', headers: { authorization: 'Bearer ' + kept.token, 'content-type': 'application/json' }, body: JSON.stringify({ owner: ${JSON.stringify(OWNER)}, deviceId: ${JSON.stringify(stage.sandboxId)} }) })
        return answer.status
      })()`)
      expect(refused).toBe(403)
      await sleep(400)
      await shot('7-removed')

      const problems = tab.problems.filter((one) => one.kind === 'exception' || one.kind === 'csp')
      expect(problems, JSON.stringify(problems)).toEqual([])
    } finally {
      await browser?.close()
    }
  }, 8 * MINUTE)
})
