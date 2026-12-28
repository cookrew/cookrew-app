// A WATCH SIGNS ITS REQUESTS INSTEAD OF SENDING ITS TOKEN (board L855, src/main/watch-signed.ts), through the
// Mac's own handler over real HTTP on this machine's loopback, which is an address of the Mac's here. The
// watch's half signs the same words: watch/Tests/CookrewCoreTests/SignedTests.swift holds the vectors below.
import { createDecipheriv, createHmac, createPublicKey, diffieHellman, generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { handle, type MobileServerDeps } from '../src/main/mobile-server'
import { createSealMarks } from '../src/main/seal-marks'
import { relayLineHeaders } from '../src/main/seal-proof'
import { claimSealer, WatchPairing, watchProofNow } from '../src/main/watch-pairing'
import { setWatchHost, type WatchHost } from '../src/main/watch-routes'
import { bodyDigest, SIGNED_WINDOW_MS, signedMac, WATCH_SIGNED_HEADER } from '../src/main/watch-signed'

const HOST = '127.0.0.1'
let dir: string
let server: Server
let origin: string
let pairing: WatchPairing
let token: string
const made: string[] = []
let n = 0

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'watch-signed-'))
  const marks = createSealMarks(path.join(dir, 'seal-marks.json'))
  const deps = {
    multiInstance: () => false,
    store: { focusedId: 'w1', focusedState: { nodes: [], edges: [] }, workspaceState: () => ({ nodes: [], edges: [] }), list: () => ({ workspaces: [] }), bySlug: () => undefined, on: () => () => undefined },
    ptys: { get: () => null, on: () => () => undefined },
    turns: { list: () => [], on: () => () => undefined },
    activity: { on: () => () => undefined },
    events: { on: () => () => undefined },
    board: { snapshot: async () => ({ rows: [] }) },
    ops: { listWorkspaces: () => [], onUiCommand: () => () => undefined },
    presets: [],
    traces: { latestCheckpoint: () => null },
    interactiveBrowserEnabled: () => false,
    pairingToken: 'canary-owner-pairing-token-1f2e3d',
    perDeviceOnly: () => false,
    pageDir: '/nonexistent',
    sealMarks: () => marks,
    identity: { account: () => null, registryOrigin: () => 'https://cookrew.dev', admitted: { accepts: () => false, deviceFor: () => null, has: () => false, record: () => undefined } }
  } as unknown as MobileServerDeps
  server = createServer((request, response) => void handle(request, response, deps))
  await new Promise<void>((resolve) => server.listen(0, HOST, resolve))
  origin = `http://${HOST}:${(server.address() as AddressInfo).port}`
})

beforeEach(() => {
  pairing = new WatchPairing({ file: path.join(dir, `token-${(n += 1)}`) })
  token = pairing.enter(null)
  made.length = 0
  setWatchHost({
    pairing,
    desktopName: () => 'Mac',
    bases: () => [],
    hosts: () => [HOST, '192.168.2.40'],
    makeAgent: async (words: string) => (made.push(words), 'new-1')
  } as unknown as WatchHost)
})
afterEach(() => vi.useRealTimers())
afterAll(async () => {
  setWatchHost(null)
  await new Promise((resolve) => server.close(resolve))
  rmSync(dir, { recursive: true, force: true })
})

interface Ask {
  key?: string
  method?: string
  target?: string
  /** What goes over the wire, when it is not what was signed. */
  sent?: string
  text?: string
  sentText?: string
  host?: string
  ts?: number
  nonce?: string
  headers?: Record<string, string>
}
const ask = async (o: Ask = {}): Promise<{ status: number; body: Record<string, unknown> }> => {
  const { key = token, method = 'POST', target = '/api/watch/new', host = HOST, ts = Date.now(), nonce = `nonce-0123456789-${(n += 1)}` } = o
  const body = method === 'GET' ? '' : JSON.stringify({ text: o.text ?? 'look at the login page' })
  const parts = { method, target, host, ts: String(ts), nonce, body: bodyDigest(Buffer.from(body)) }
  const response = await fetch(`${origin}${o.sent ?? target}`, {
    method,
    headers: { [WATCH_SIGNED_HEADER]: `1 ${parts.ts} ${nonce} ${parts.body} ${signedMac(key, parts)} ${host}`, ...o.headers },
    ...(method === 'GET' ? {} : { body: o.sentText === undefined ? body : JSON.stringify({ text: o.sentText }) })
  })
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, unknown> }
}

describe('a request a watch signed', () => {
  it('does what one with the token does, its body read whole', async () => {
    expect((await ask({ method: 'GET', target: '/api/watch/me?x=a%20b' })).body).toMatchObject({ desktop: 'Mac' })
    expect(await ask({ text: 'Größe 登录 🙂' })).toEqual({ status: 200, body: { ok: true, id: 'new-1' } })
    expect(made).toEqual(['Größe 登录 🙂'])
  })

  it('is good once: heard and sent again, it is nobody’s', async () => {
    const same = { nonce: 'nonce-heard-by-somebody', ts: Date.now() }
    expect((await ask(same)).status).toBe(200)
    expect((await ask(same)).status).toBe(401)
    expect(made).toHaveLength(1)
  })

  it('is good for what it says and nothing else', async () => {
    for (const [why, one] of Object.entries<Ask>({
      'another key': { key: 'not-the-token-0123456789' },
      'other words': { sentText: 'delete everything' },
      'another route': { target: '/api/watch/unpair', sent: '/api/watch/new' },
      'another query': { method: 'GET', target: '/api/watch/me', sent: '/api/watch/me?workspace=w2' },
      'an address that is not the Mac’s': { host: '192.168.2.99' },
      'an address of the Mac’s it did not come in on': { host: '192.168.2.40' },
      'too old': { ts: Date.now() - SIGNED_WINDOW_MS - 1000 },
      'from the future': { ts: Date.now() + SIGNED_WINDOW_MS + 1000 }
    })) {
      expect((await ask(one)).status, why).toBe(401)
    }
    expect(made).toEqual([])
  })

  it('opens a watch’s own routes only, and never on the relay’s line', async () => {
    expect((await ask({ target: '/api/terminal/t1/raw' })).status).toBe(401)
    expect((await ask({ headers: relayLineHeaders() })).status).toBe(401)
    expect(made).toEqual([])
  })

  it('goes on across a trade of the token, by the one it replaced until the new one is used', async () => {
    const next = pairing.rekey(token)!
    expect((await ask()).status).toBe(200)
    expect((await ask({ key: next })).status).toBe(200)
    pairing.unpair()
    expect((await ask({ key: next })).status).toBe(401)
  })
})

describe('what the watch learns before it signs', () => {
  it('a proof that says signed requests are taken here, with the time', async () => {
    const nonce = 'nonce-0123456789abcdef'
    const said = (await (await fetch(`${origin}/api/watch/hello?n=${nonce}&at=${HOST}&signs=1`)).json()) as { proofNow: string; now: number }
    expect(Math.abs(said.now - Date.now())).toBeLessThan(5_000)
    expect(said).toEqual({ proofNow: watchProofNow(token, nonce, HOST, said.now), now: said.now })
    // The older forms stand for an older watch, and are no answer to a new one.
    expect(await (await fetch(`${origin}/api/watch/hello?n=${nonce}&at=${HOST}`)).json()).toEqual({ proofAt: pairing.proofAt(nonce, HOST) })
    expect((await fetch(`${origin}/api/watch/hello?n=${nonce}&at=192.168.2.40&signs=1`)).status).toBe(404)
  })

  it('its secrets, sealed to the key it made for this claim', async () => {
    const claim = async (more: object): Promise<{ status: number; body: Record<string, string> }> => {
      const response = await fetch(`${origin}/api/watch/claim`, { method: 'POST', body: JSON.stringify({ code: pairing.mintCode().code, ...more }) })
      return { status: response.status, body: (await response.json()) as Record<string, string> }
    }
    const mine = generateKeyPairSync('x25519')
    const ek = String(mine.publicKey.export({ format: 'jwk' }).x)
    const { body } = await claim({ ek })
    expect(body).not.toHaveProperty('token')
    expect(body).not.toHaveProperty('addressKey')
    const shared = diffieHellman({ privateKey: mine.privateKey, publicKey: createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: body.ek }, format: 'jwk' }) })
    const raw = Buffer.from(body.secrets, 'base64url')
    const open = createDecipheriv('aes-256-gcm', createHmac('sha256', shared).update(`cookrew-watch-claim/1 ${ek} ${body.ek}`).digest(), raw.subarray(0, 12))
    open.setAuthTag(raw.subarray(-16))
    const secrets = JSON.parse(Buffer.concat([open.update(raw.subarray(12, -16)), open.final()]).toString()) as { token: string; addressKey: string }
    expect(secrets.addressKey).toBe(pairing.addressKey)
    expect((await ask({ key: secrets.token })).status).toBe(200)
    // A key that is none costs no code, and nothing is sent open in its place.
    const code = pairing.mintCode().code
    const bad = await fetch(`${origin}/api/watch/claim`, { method: 'POST', body: JSON.stringify({ code, ek: 'x' }) })
    expect([bad.status, await bad.json()]).toEqual([400, { ok: false, reason: 'bad-key' }])
    expect(pairing.pending()).not.toBeNull()
    // An older watch sends none, and is answered as before.
    expect((await claim({})).body.token).toBe(pairing.tokenThat(() => true))
  })
})

describe('the words both sides sign', () => {
  it('are these', () => {
    const parts = { method: 'POST', target: '/api/terminal/t%201/input?a=b%20c', host: '192.168.2.40', ts: '1800000000000', nonce: 'nonce-0123456789abcdef', body: bodyDigest(Buffer.from('{"text":"go on"}')) }
    expect(parts.body).toBe('d6QZ4XZayfO-CcP77eXy00lrqtGrV-5IsRYK2AEsvZ4')
    expect(signedMac('mac-token', parts)).toBe('Ph8V1eoibiXPWqxWu-ioJiq1_iSkwReGNEqdqjNXRSU')
    expect(claimSealer('E75P6uryBMf9M1j8nAByGIHRdCeBKCJ-xnTzf3_pe20')).not.toBeNull()
  })
})
