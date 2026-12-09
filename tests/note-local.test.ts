import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { applyOp, emptyDoc } from '../note-site/board.mjs'
import { hueOf, readSnapshot, snapshotOf } from '../note-site/local.mjs'
import { createLocalNoteServer } from '../note-site/server.mjs'
import { bootAuthSite, Client, desktopDevice, PASSWORD } from './support/auth-site-harness'

const snapshot = { items: [{ text: 'Check the release cards', status: 'done' as const, result: 'Checks passed' }] }
const recordPath = '/v2/me/note-snapshots'

describe('local note boundaries', () => {
  it('uses the native UTF-16 cursor hue palette', () => {
    expect(hueOf('atlas')).toBe(28)
    expect(hueOf('🍳')).toBe(300)
    expect(hueOf('agent-1')).toBe(200)
  })

  it('excludes automatic turns and derived text, and blocks secrets before sending a copy', () => {
    let doc = applyOp(emptyDoc(), { input: 'new', value: 'Atlas: original single-line prompt', via: 'cookrew' }, 1).doc
    doc = applyOp(doc, { input: 'new', value: 'Atlas: replacement summary' }, 2).doc
    doc = applyOp(doc, { input: 'L1', value: 'Atlas: sub Private child task' }, 3).doc
    doc = applyOp(doc, { input: 'new', value: 'Sage: secret=do-not-upload' }, 4).doc
    doc = applyOp(doc, { input: 'new', value: 'Sage: Review /Users/example/private for person@example.org on internal.example.org' }, 5).doc
    doc = applyOp(doc, { input: 'L4', value: 'Sage: done Checked 192.0.2.1' }, 6).doc
    const reviewed = snapshotOf(doc)
    expect(reviewed).toEqual({ items: [{ text: 'Review <path> for <email> on <host>', status: 'done', result: 'Checked <host>' }] })
    expect(readSnapshot(reviewed)).toEqual(reviewed)
    expect(readSnapshot({ ...reviewed, transcript: 'private' })).toBeNull()
  })

  // 0.8.21 shipped without theme-skins.css: reading it threw, the daemon started no board at
  // all, and every TODO, Swarm and Five card stayed blank. A missing page file costs that page.
  it('serves its boards when a build left out one of its page files', async () => {
    const data = mkdtempSync(path.join(tmpdir(), 'note-local-'))
    const assets = mkdtempSync(path.join(tmpdir(), 'note-assets-'))
    const site = path.join(__dirname, '../note-site')
    for (const name of readdirSync(site)) {
      if (name !== 'theme-skins.css' && name !== 'swarm.html' && /\.(mjs|html|css)$/.test(name)) copyFileSync(path.join(site, name), path.join(assets, name))
    }
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const server = createLocalNoteServer({ data, assets })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    try {
      const sheet = await fetch(`${origin}/d/demo`)
      expect(sheet.status).toBe(200)
      expect(await sheet.text()).toContain('data-skin=')
      expect((await fetch(`${origin}/api/d/demo`)).status).toBe(200)
      expect((await fetch(`${origin}/g/demo`)).status).toBe(200)
      expect(await (await fetch(`${origin}/s/demo`)).text()).toContain('missing swarm.html')
      expect(errors).toHaveBeenCalled()
    } finally {
      errors.mockRestore()
      server.closeAllConnections()
      server.close()
      rmSync(data, { recursive: true, force: true })
      rmSync(assets, { recursive: true, force: true })
    }
  })

  it('keeps agent writes local and forwards only the confirmed, current snapshot', async () => {
    const data = mkdtempSync(path.join(tmpdir(), 'note-local-'))
    const saveCloud = vi.fn(async () => ({ status: 201, body: { id: 'saved' } }))
    const server = createLocalNoteServer({ data, saveCloud, agentIds: () => ({ Atlas: 'agent-1' }) })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const board = `${origin}/api/d/demo`
    const write = (route: string, value: unknown, from = origin) => fetch(`${board}/${route}`, {
      method: 'POST', headers: { origin: from, 'content-type': 'application/json' }, body: JSON.stringify(value)
    })
    try {
      await Promise.all(['Atlas: First task', 'Sage: Second task'].map((value) => write('op', { input: 'new', value })))
      const state = await (await fetch(board)).json()
      expect(state.lines.map(({ claim }: { claim: string }) => claim).sort()).toEqual(['Atlas', 'Sage'])
      expect(state.agentIds).toEqual({ Atlas: 'agent-1' })
      expect(JSON.stringify(snapshotOf(state))).not.toContain('agent-1')
      expect(saveCloud).not.toHaveBeenCalled()
      const reviewed = snapshotOf(state)
      expect((await write('save', reviewed, 'https://other.invalid')).status).toBe(403)
      expect((await write('save', snapshot)).status).toBe(409)
      expect(saveCloud).not.toHaveBeenCalled()
      expect((await write('save', reviewed)).status).toBe(201)
      await write('op', { input: 'new', value: 'Sage: New local edit' })
      expect(saveCloud.mock.calls).toEqual([[reviewed]])
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      rmSync(data, { recursive: true, force: true })
    }
  })

  it('stores nothing before sign-in or save, and isolates copies between accounts', async () => {
    const site = await bootAuthSite({ split: true, notes: true })
    const note = site.P.replace('localhost', 'note.localhost')
    const browser = new Client(site)
    const noteCall = (method: string, route: string, body?: unknown) => browser.call(note, method, route, body, { origin: note })
    const desktop = new Client(site)
    try {
      const makeAccount = async (username: string) => {
        const device = desktopDevice()
        const made = await desktop.api('POST', '/v2/accounts', { username, password: PASSWORD, device: device.payload })
        expect(made.status, made.text).toBe(201)
        return { token: (made.body.session as { token: string }).token, device }
      }
      const owner = await makeAccount('note-owner')
      const other = await makeAccount('note-other')
      const ownerAuth = { authorization: `Bearer ${owner.token}` }
      const otherAuth = { authorization: `Bearer ${other.token}` }
      expect((await noteCall('GET', '/')).headers['x-robots-tag']).toContain('noindex')
      expect((await noteCall('POST', '/api/d/demo/op', { input: 'new', value: 'Local only' })).status).toBe(404)
      expect((await noteCall('GET', '/api/note-session')).status).toBe(401)
      expect((await noteCall('POST', '/api/note-snapshots', snapshot)).status).toBe(401)
      const created = await desktop.api('POST', recordPath, snapshot, ownerAuth)
      expect(created.status).toBe(201)
      expect(created.body.id).toMatch(/^[A-Za-z0-9_-]{43}$/)
      const idPath = `${recordPath}/${created.body.id}`
      expect((await desktop.api('GET', idPath, undefined, otherAuth)).status).toBe(404)

      const claims = JSON.parse(Buffer.from(owner.token.split('.')[0], 'base64url').toString('utf8')) as { jti: string; exp: number }
      const consoleToken = site.v2.tokens.mintSession('note-owner', owner.device.payload.id, claims.jti, claims.exp, 'console').token
      const verifier = randomBytes(32).toString('base64url')
      const challenge = createHash('sha256').update(verifier).digest('base64url')
      const handoff = await browser.console('POST', '/v2/me/note-handoff', { challenge }, { authorization: `Bearer ${consoleToken}` })
      expect(handoff.status).toBe(201)
      expect(handoff.text).not.toContain(consoleToken)
      const code = new URL(String(handoff.body.url)).hash.slice('#note='.length)
      expect((await noteCall('POST', '/api/note-session', { code, verifier: 'wrong' })).status).toBe(401)
      expect((await noteCall('POST', '/api/note-session', { code, verifier })).status).toBe(200)
      expect((await noteCall('POST', '/api/note-session', { code, verifier })).status).toBe(401)
      expect((await noteCall('GET', '/api/note-session')).body.username).toBe('note-owner')
      expect((await noteCall('GET', `/api/note-snapshots/${created.body.id}`)).body.items).toEqual(snapshot.items)
      expect((await noteCall('POST', '/api/note-snapshots', snapshot)).status).toBe(201)
      expect((await desktop.api('DELETE', idPath, undefined, ownerAuth)).status).toBe(200)
      expect((await desktop.api('GET', idPath, undefined, ownerAuth)).status).toBe(404)
      expect(site.logged.join('\n')).not.toContain(snapshot.items[0].text)
    } finally {
      await site.close()
    }
  })
})
