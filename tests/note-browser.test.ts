import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { expect, it } from 'vitest'
// @ts-expect-error The CDP helpers are shared with the JS site screenshot scripts.
import { tab } from '../scripts/site-demo/cdp.mjs'
import { consoleNoteConnect } from '../scripts/console-note-connect.mjs'
import { bootAuthSite, Client, desktopDevice, PASSWORD } from './support/auth-site-harness'

const port = Number(process.env.NOTE_QA_CHROME_PORT)
it.skipIf(!port)('keeps edits on-device and saves only the reviewed copy after Console handoff', async () => {
  let api = ''
  const connectScript = readFileSync('resources/console-public/note-connect.js', 'utf8')
  const consoleServer = createServer((request, response) => {
    const script = request.url === '/note-connect.js'
    response.writeHead(200, { 'content-type': script ? 'text/javascript' : 'text/html' })
    response.end(script ? connectScript : consoleNoteConnect(api))
  })
  await new Promise<void>((resolve) => consoleServer.listen(0, '127.0.0.1', resolve))
  const consoleOrigin = `http://console.localhost:${(consoleServer.address() as AddressInfo).port}`
  const site = await bootAuthSite({ split: true, notes: true, consoleOrigin })
  api = site.API
  const note = site.P.replace('localhost', 'note.localhost')
  const board = `${note}/d/preview`
  const browser = await tab(port)
  const requests: { url: string; method: string; postData?: string }[] = []
  const draftRequests: typeof requests = []
  const command = async (id: string, value: string) => {
    await browser.click(id)
    await browser.send('Input.insertText', { text: value })
    await browser.click('h1')
  }
  try {
    await browser.size(1440, 900, { dsf: 1 })
    await browser.go(consoleOrigin)
    const device = desktopDevice()
    const made = await new Client(site).api('POST', '/v2/accounts', { username: 'preview-owner', password: PASSWORD, device: device.payload })
    expect(made.status).toBe(201)
    const session = made.body.session as { token: string; exp: number }
    const claims = JSON.parse(Buffer.from(session.token.split('.')[0], 'base64url').toString('utf8')) as { jti: string; exp: number }
    const token = site.v2.tokens.mintSession('preview-owner', device.payload.id, claims.jti, claims.exp, 'console').token
    await browser.value(`localStorage.setItem('cr_console_session', ${JSON.stringify(JSON.stringify({ token, exp: session.exp }))})`)

    browser.on('Network.requestWillBeSent', ({ request, documentURL }: { request: typeof requests[number]; documentURL: string }) => {
      requests.push(request)
      if (documentURL === board) draftRequests.push(request)
    })
    await browser.go(board)
    await browser.until(`document.querySelector('#ax-state').textContent`, 'local draft ready')
    await command('#new', 'Atlas: Verify /home/test/private for test@example.org')
    await browser.until(`document.querySelector('#act-L1')`, 'row one')
    expect(await browser.value(`document.querySelector('#act-L1').dataset.useLabel`)).toBe('L1 · Verify /home/test/private for test@example.org')
    await command('#act-L1', 'Atlas: sub Check the archive')
    await browser.until(`document.querySelector('#act-L2')`, 'child row')
    await command('#act-L2', 'Atlas: claim')
    await browser.until(`document.querySelector('#L2').dataset.claim === 'Atlas'`, 'child claimed')
    await command('#act-L2', 'Atlas: done Archive ready')
    await browser.until(`document.querySelector('#L2').dataset.status === 'done'`, 'child done')
    await browser.go(board)
    await browser.until(`document.querySelector('#L2')?.dataset.status === 'done'`, 'draft persisted')
    await browser.click('#save-cloud')
    expect(await browser.value(`document.querySelector('#cloud-content').textContent`)).toBe('[In progress] Verify <path> for <email>\n[Done] Check the archive\n  Archive ready')
    if (process.env.NOTE_QA_OUTPUT) await browser.shot(`${process.env.NOTE_QA_OUTPUT}/note-save-desktop.png`)
    await browser.click('#cloud-cancel')
    expect(draftRequests.length).toBeGreaterThan(0)
    expect(draftRequests.filter(({ method, url }) => method !== 'GET' || new URL(url).origin !== note)).toEqual([])
    await browser.click('#save-cloud')
    await browser.click('#cloud-confirm')
    await browser.until(`document.querySelector('#cloud-status button')`, 'signed-out save says to connect')
    expect(draftRequests.filter(({ method }) => method !== 'GET')).toEqual([])
    await browser.click('#cloud-status button')
    await browser.until(`location.href === ${JSON.stringify(board)} && document.querySelector('#L2')`, 'returns to the same draft')
    expect(requests.some(({ url }) => url.includes('/v2/me/note-handoff'))).toBe(true)
    expect(requests.some(({ url }) => url.includes(token))).toBe(false)
    await browser.click('#save-cloud')
    await browser.click('#cloud-confirm')
    await browser.until(`!document.querySelector('#saved-note').hidden`, 'confirmed cloud copy')
    const uploads = requests.filter(({ method, url }) => method === 'POST' && url === `${note}/api/note-snapshots`)
    expect(uploads.map(({ postData }) => JSON.parse(postData ?? 'null'))).toEqual([{ items: [
      { text: 'Verify <path> for <email>', status: 'doing', result: null },
      { text: 'Check the archive', status: 'done', result: 'Archive ready' }
    ] }])
    const saved = await browser.value(`document.querySelector('#saved-note').href`)
    await command('#new', 'Quinn: This edit stays local')
    await browser.until(`document.querySelector('#L3 .c-who')?.textContent === 'Quinn'`, 'new local holder')
    if (process.env.NOTE_QA_OUTPUT) {
      await browser.size(390, 844, { mobile: true, dsf: 1 })
      await browser.shot(`${process.env.NOTE_QA_OUTPUT}/note-board-phone.png`)
    }
    await browser.go(saved)
    await browser.until(`document.querySelector('#local-note').textContent.includes('Saved cloud copy')`, 'saved copy opens')
    expect(await browser.value(`document.body.innerText`)).not.toContain('This edit stays local')
    assert.deepEqual(browser.errors, [])
  } finally {
    await browser.close()
    await site.close()
    consoleServer.closeAllConnections()
    await new Promise<void>((resolve) => consoleServer.close(() => resolve()))
  }
}, 60_000)
