// A Mac for the console's tests: the REAL sealed terminus of src/main
// (canvas-seal-terminus.ts, cookrew-seal/2 in code mode) in front of a small
// machine API — the door the console enters with its pass (/api/pair, the
// signature checked with WebCrypto as the desktop checks it) and the reads the
// devices level makes (/api/fleet, /api/fleet/gauges).
//
// node fake-mac.mjs '<config json>'  → prints {"port":N} once listening.
// config: { code: b64u 32 bytes, machineId, grant, fleet, gauges, sealedOnly?, device?, rtc?, tokens? }
// tokens: keys this machine already takes, as if a device had paired before (a pairing adds its own).
// device: true makes it a sandbox in device mode too (seal-device.ts · relayVouches): its own
// Ed25519 key (its id printed as "deviceId"), any device the relay names let in, its "http"
// streams going in with a token of their own (sandbox-owner-seal.ts).
// rtc: true gives it the REAL end of a direct link too (rtc-peer.ts on werift, answering on
// loopback): POST /api/rtc/offer inside the sealed session, the binding signed with a key of its
// own whose id is printed as "rtcDevice", and the link's requests dialled to this Mac's own door.
// GET /__log answers what the machine was asked: [{path, sealed, auth, direct}] (direct: the terminus
// said the request's session rides the direct link, seal-proof.ts · DIRECT_LINE_MARKER).
// GET /__links answers its record of direct lines (rtc-links-log.ts), its own steps and the devices'.
// GET /api/notes/stream is the REAL line of notifications (note-line.ts); the test tells it with
// POST /__note {agentId, name, words} and ends one with POST /__settle {tag}.
// cast: { chunkBytes, everyMs } gives it a browser card "page" streamed as main streams one: the REAL bridge
// (socket-bridge.ts), cast (browser-cast.ts) and H.264 pacing, over a stand-in page that changes every `everyMs`
// and a stand-in encoder whose chunks are what its aim allows, `chunkBytes` at most. GET /__cast answers the
// live view's log (cast-stats.jsonl): what the machine said of each stretch the viewer reported.
// POST /api/artifacts/file answers the size and sha256 of the body it was sent.
import { build } from 'esbuild'
import http from 'node:http'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const entry = `
export { createSealTerminus, routeSeal } from './src/main/canvas-seal-terminus.ts'
export { loopbackDialer } from './src/main/canvas-bridge.ts'
export { pairTranscript } from './src/shared/account-pair.ts'
export { deviceIdOf, isConsoleKey } from './src/shared/seal2/handshake.ts'
export { relayLineHeaders } from './src/main/seal-proof.ts'
export { sendBody, validatorOf } from './src/main/http-compress.ts'
export { createNoteLine } from './src/main/note-line.ts'
export { handleNoteLine, NOTES_PATH } from './src/main/note-line-routes.ts'
export { createSocketBridge, SOCKET_BRIDGE_PATH } from './src/main/socket-bridge.ts'
export { openStream } from './src/main/fleet/routes.ts'
export { asksPackedOpening } from './src/main/opening-snapshot.ts'
export { startSse } from './src/main/mobile-http.ts'
export { createBrowserCast } from './src/main/browser-cast.ts'
export { castStatsFile } from './src/main/cast-stats-log.ts'
export { sealedDirectOf, sealProofHeaders } from './src/main/seal-proof.ts'
`
const { outputFiles: [out] } = await build({
  absWorkingDir: repo, stdin: { contents: entry, resolveDir: repo, loader: 'ts' }, bundle: true, format: 'esm',
  platform: 'node', write: false, logLevel: 'error', external: ['electron'],
})
const v = await import(`data:text/javascript;base64,${Buffer.from(out.contents).toString('base64')}`)

const config = JSON.parse(process.argv[2] ?? '{}')

// The direct link's end, bundled only when asked (werift is large). Its requests go to `port` with
// the bridge's marker, as main's go to 8639, so the sealed terminus takes the session's from it.
// `own` is the machine's device key when it has one (device: true): its answers are bound to that id.
async function rtcEnd(port, own) {
  const { createRequire } = await import('node:module')
  const { generateKeyPairSync, sign } = await import('node:crypto')
  const source = `
export { createRtcHost } from './src/main/rtc-peer.ts'
export { deviceIdOfKey } from './src/shared/rtc-bind.ts'
export { readRtcOfferBody } from './src/shared/rtc-offer-body.ts'
export { readRtcReport } from './src/main/rtc-links-log.ts'
`
  const { outputFiles: [built] } = await build({
    absWorkingDir: repo, stdin: { contents: source, resolveDir: repo, loader: 'ts' }, bundle: true, format: 'esm',
    platform: 'node', write: false, logLevel: 'error', external: ['electron'],
    banner: { js: 'const require = globalThis.__fakeMacRequire;' },
  })
  globalThis.__fakeMacRequire = createRequire(repo)
  const r = await import(`data:text/javascript;base64,${Buffer.from(built.contents).toString('base64')}`)
  const { privateKey, publicKey } = own ?? generateKeyPairSync('ed25519')
  const jwk = { kty: 'OKP', crv: 'Ed25519', x: publicKey.export({ format: 'jwk' }).x }
  const id = await r.deviceIdOfKey(jwk)
  const host = r.createRtcHost({
    hosts: () => ['127.0.0.1'],
    deviceId: () => id,
    signer: () => ({ jwk, sign: (message) => sign(null, Buffer.from(message, 'utf8'), privateKey).toString('base64url') }),
    dial: v.loopbackDialer(port, '127.0.0.1'),
    log: (line) => process.stderr.write(`mac rtc: ${line}\n`),
    record: (entry) => links.push({ at: new Date().toISOString(), ...entry }),
  })
  return { host, device: id, read: r.readRtcOfferBody, report: r.readRtcReport }
}

// The browser card "page" (config.cast), once the machine's own door is listening.
let bridge = null
async function castEnd(server) {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  // The view's log and tuning are this Mac's own, never the person's.
  process.env.COOKREW_HOME = mkdtempSync(`${tmpdir()}/fake-mac-`)
  // A JPEG as far as its size is read: 64 x 48, and a count after it so no two are the same picture.
  const jpeg = (n) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 48, 0, 64, 1, 1, 0x11, 0, 0xff, 0xd9]), Buffer.from(String(n))]).toString('base64')
  const viewportState = { width: 64, height: 48, mobile: false, revision: 1, ownerId: null, viewerCount: 1, agentHeld: false, transitioning: false }
  const page = {
    frameListeners: new Set(), viewport: { width: 64, height: 48 }, viewportState, dispatchInput: () => undefined,
    registerViewportViewer: () => undefined, unregisterViewportViewer: () => undefined, offerViewport: () => undefined,
    claimViewport: () => true, releaseViewport: () => undefined, onViewportState: () => () => undefined,
  }
  let n = 0
  setInterval(() => { for (const listener of page.frameListeners) listener(jpeg(++n), { deviceWidth: 64, deviceHeight: 48, revision: 1 }) }, config.cast.everyMs)
  const encoder = {
    supported: async () => true,
    open: (options) => {
      let aim = options
      return {
        encode: async (_jpeg, key) => ({ data: Buffer.alloc(Math.min(config.cast.chunkBytes, Math.floor(aim.bitrate / 8 / aim.framerate)), 1).toString('base64'), key }),
        rate: (bitrate, framerate) => { aim = { bitrate, framerate } },
        close: () => undefined,
      }
    },
  }
  const cast = v.createBrowserCast({ enabled: () => true, desktopToken: () => 'nobody', paired: (token) => tokens.has(token), getInstance: async () => page, encoder })
  server.on('upgrade', (req, socket) => cast.upgrade(req, socket))
  bridge = v.createSocketBridge({ port: server.address().port })
}
const code = Buffer.from(config.code, 'base64url')
const notes = v.createNoteLine({ served: () => false, now: Date.now })
const log = []
/** The record of direct lines (rtc-links-log.ts), which GET /__links answers. */
const links = []
const tokens = new Set(Array.isArray(config.tokens) ? config.tokens : [])
const challenges = new Map()
/** The direct link's host, once the door it dials is listening (config.rtc). */
let rtc = null

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}
const readJson = (req) => new Promise((resolve) => {
  const parts = []
  req.on('data', (c) => parts.push(c))
  req.on('end', () => {
    try { resolve(JSON.parse(Buffer.concat(parts).toString() || 'null')) } catch { resolve(null) }
  })
})

// The machine's own API, which the terminus dials for a sealed stream and the relay reaches plain.
const machine = async (req, res, sealed) => {
  const url = new URL(req.url, 'http://mac.invalid')
  const auth = req.headers.authorization ?? ''
  log.push({ path: url.pathname, sealed, auth: auth !== '', session: req.headers['x-cookrew-session'] !== undefined, direct: req.headers['x-cookrew-direct-line'] === '1' })
  if (url.pathname === '/api/pair' && req.method === 'GET') return json(res, 200, { offered: true, desktopId: config.machineId, platform: 'darwin' })
  if (url.pathname === '/api/pair/begin' && req.method === 'POST') {
    const body = await readJson(req)
    if (body?.grant !== config.grant) return json(res, 403, { outcome: 'regrant' })
    const challengeId = `c${challenges.size + 1}`
    const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url')
    challenges.set(challengeId, { nonce, device: body.device })
    return json(res, 200, { challengeId, nonce, desktopId: config.machineId })
  }
  if (url.pathname === '/api/pair' && req.method === 'POST') {
    const body = await readJson(req)
    const held = challenges.get(body?.challengeId)
    challenges.delete(body?.challengeId)
    if (!held || body.grant !== config.grant) return json(res, 403, { error: 'This machine did not take that pass.' })
    const transcript = v.pairTranscript({ desktopId: config.machineId, challengeId: body.challengeId, nonce: held.nonce, deviceId: held.device.deviceId })
    let ok = false
    try {
      const key = await crypto.subtle.importKey('jwk', { ...held.device.jwk, ext: true }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
      ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(body.sig, 'base64url'), new TextEncoder().encode(transcript))
    } catch { ok = false }
    if (!ok) return json(res, 401, { error: 'That signature is not this device’s.' })
    const token = `tok-${tokens.size + 1}`
    tokens.add(token)
    return json(res, 200, { ok: true, token, desktopId: config.machineId, until: Date.now() + 3600_000 })
  }
  if (url.pathname === '/api/fleet' || url.pathname === '/api/fleet/gauges') {
    if (config.sealedOnly && !sealed) return json(res, 403, { error: 'sealed-only' })
    if (!tokens.has(auth.replace(/^Bearer /, ''))) return json(res, 401, { error: 'unauthorized' })
    return json(res, 200, url.pathname === '/api/fleet' ? config.fleet : config.gauges)
  }
  if (url.pathname === v.NOTES_PATH) return v.handleNoteLine(req, res, { line: notes, owner: tokens.has(auth.replace(/^Bearer /, '')) })
  // The account's face (mobile-api.ts · /api/account): set by the test when it draws the avatar.
  if (url.pathname === '/api/account' && req.method === 'GET' && config.account) {
    if (!tokens.has(auth.replace(/^Bearer /, ''))) return json(res, 401, { error: 'unauthorized' })
    return json(res, 200, config.account)
  }
  // The Devices level's prompt box (new-agent-call.ts): the harnesses offered, and a new agent made.
  if (url.pathname === '/api/presets' && req.method === 'GET' && config.presets) {
    if (!tokens.has(auth.replace(/^Bearer /, ''))) return json(res, 401, { error: 'unauthorized' })
    return json(res, 200, config.presets)
  }
  if (url.pathname === '/api/terminals' && req.method === 'POST' && config.presets) {
    if (!tokens.has(auth.replace(/^Bearer /, ''))) return json(res, 401, { error: 'unauthorized' })
    const body = await readJson(req)
    log.push({ path: url.pathname, seat: url.searchParams.get('seat'), body })
    if (config.refuseTerminals) return json(res, 400, { error: config.refuseTerminals })
    return json(res, 200, { id: `t-${log.length}` })
  }
  // The live view's socket over plain HTTP (mobile-api.ts · SOCKET_BRIDGE_PATH).
  if (bridge && url.pathname.startsWith(v.SOCKET_BRIDGE_PATH)) {
    const token = auth.replace(/^Bearer /, '')
    if (req.method === 'GET') {
      const resume = url.searchParams.get('resume')
      const held = resume !== null
        ? bridge.resume(resume, Number(url.searchParams.get('after')), res, token)
        : bridge.open(url.searchParams.get('path') ?? '', res, token, { v: Number(url.searchParams.get('v')), direct: v.sealedDirectOf(req) })
      return held ? undefined : json(res, 404, { error: 'no such bridged socket' })
    }
    const held = bridge.post(url.pathname.split('/').pop(), await readJson(req), token)
    return void res.writeHead(held ? 204 : 404).end()
  }
  // The knock for a direct link (mobile-api.ts · /api/rtc/offer): with the owner's key, as every
  // write is (401 with none, before the route is reached), and only from inside a sealed session
  // (403). The answer holds this machine's addresses: a knock that says nothing of who asks gets none.
  if (url.pathname === '/api/rtc/offer' && req.method === 'POST' && rtc) {
    if (!tokens.has(auth.replace(/^Bearer /, ''))) return json(res, 401, { error: 'unauthorized' })
    if (!sealed) return json(res, 403, { error: 'sealed session required' })
    const offer = rtc.read(await readJson(req))
    if (offer === null) return json(res, 400, { error: 'sdp is required' })
    try {
      const sdp = await rtc.host.answer(offer.sdp, { turn: offer.turn, stun: offer.stun === true })
      if (sdp === null) return json(res, 503, { error: 'no direct link offered' })
      const bind = rtc.host.bind(offer.sdp, sdp)
      return json(res, 200, bind === null ? { sdp } : { sdp, bind })
    } catch {
      return json(res, 400, { error: 'offer not accepted' })
    }
  }
  // What the device saw of its own knocks (mobile-api.ts · /api/rtc/report), at the offer's gate.
  if (url.pathname === '/api/rtc/report' && req.method === 'POST' && rtc) {
    if (!tokens.has(auth.replace(/^Bearer /, ''))) return json(res, 401, { error: 'unauthorized' })
    if (!sealed) return json(res, 403, { error: 'sealed session required' })
    const steps = rtc.report(await readJson(req))
    if (steps === null) return json(res, 400, { error: 'that was not a report' })
    rtc.host.reported(steps)
    return void res.writeHead(204).end()
  }
  // Bodies of the test's own, sent as the machine sends its answers (http-compress.ts · sendBody):
  // config.bodies is {path: {type, body, raw?}}; raw is base64 sent as it is, already gzip.
  // {event} is one event of a stream that stays open (mobile-http.ts · startSse), of pictures or not, with a `picture` before it; {fleet} is the
  // first of the fleet's (fleet/routes.ts · openStream). legacy: from a machine of 0.8.398, which answers a "1", on
  // any stream and sealed or not, with one window, and knows no other word.
  const kept = config.bodies?.[url.pathname]
  if (kept?.legacy) {
    if (req.headers['x-cookrew-stream-gzip'] === '1') req.headers['accept-encoding'] = 'gzip'
    for (const name of ['x-cookrew-stream-gzip', ...Object.keys(v.sealProofHeaders())]) delete req.headers[name]
  }
  if (kept?.fleet) return void v.openStream(req, res, { subscribe: (send) => (send(kept.fleet), () => undefined) }, undefined, undefined, url.searchParams)
  if (kept?.workspaceOpening) {
    const send = v.startSse(res)
    send.openingWorkspace(kept.workspaceOpening, v.asksPackedOpening(req, url.searchParams))
    return
  }
  if (kept?.event) {
    const send = v.startSse(res, { pictures: kept.pictures === true })
    if (kept.picture) send.picture('v', kept.picture)
    send('ready', kept.event)
    return
  }
  if (kept) {
    if (kept.raw === undefined) return v.sendBody(res, 200, { 'content-type': kept.type }, Buffer.from(kept.body), req.headers['accept-encoding'], { ifNoneMatch: v.validatorOf(req) })
    res.writeHead(200, { 'content-type': kept.type, 'content-encoding': 'gzip' })
    return res.end(Buffer.from(kept.raw, 'base64'))
  }
  // A file going up (mobile-api.ts · /api/artifacts/file): what arrived, by size and hash.
  if (url.pathname === '/api/artifacts/file' && req.method === 'POST') {
    const { createHash } = await import('node:crypto')
    const hash = createHash('sha256')
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      hash.update(chunk)
    }
    return json(res, 200, { size, hash: hash.digest('hex') })
  }
  return json(res, 404, { error: 'not found' })
}

const inner = http.createServer((req, res) => void machine(req, res, req.headers['x-cookrew-seal-v2'] !== undefined))
await new Promise((resolve) => inner.listen(0, '127.0.0.1', resolve))
if (config.cast) await castEnd(inner)
// The code's id, as the console looks it up: HKDF(code, "", "cookrew-canvas-seal/1 id", 16).
const hkdfKey = await crypto.subtle.importKey('raw', code, 'HKDF', false, ['deriveBits'])
const codeId = Buffer.from(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('cookrew-canvas-seal/1 id') }, hkdfKey, 128)).toString('base64url')
// A sandbox's side of device mode, as main wires it (seal-device.ts, sandbox-owner-seal.ts).
let device
if (config.device) {
  const { generateKeyPairSync, sign, verify, createPublicKey } = await import('node:crypto')
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const { x } = publicKey.export({ format: 'jwk' })
  const jwk = { kty: 'OKP', crv: 'Ed25519', x }
  const deviceId = await v.deviceIdOf(jwk)
  const self = { deviceId, jwk, sign: async (m) => sign(null, Buffer.from(m), privateKey).toString('base64url') }
  const vouched = new Set()
  device = {
    deviceId,
    keys: { privateKey, publicKey },
    deps: {
      self: () => self,
      verify: async (key, message, sig) => {
        try {
          const k = createPublicKey({ key, format: 'jwk' })
          return v.isConsoleKey(key)
            ? verify('sha256', Buffer.from(message), { key: k, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'))
            : verify(null, Buffer.from(message), k, Buffer.from(sig, 'base64url'))
        } catch { return false }
      },
      trusted: async (id, outer) => {
        const named = outer?.line === true && outer.device?.toLowerCase() === id.toLowerCase()
        if (named) vouched.add(id.toLowerCase())
        return named
      },
      admits: (id) => vouched.has(id.toLowerCase()),
    },
  }
}
const deviceTokens = new Map()
const terminus = v.createSealTerminus({
  codeFor: (id) => (id === codeId ? code : null),
  ...(device ? {
    device: device.deps,
    deviceHttp: (id) => device.deps.admits(id),
    deviceCredential: (id) => {
      if (!deviceTokens.has(id)) {
        const token = `dev-${deviceTokens.size + 1}`
        tokens.add(token)
        deviceTokens.set(id, token)
      }
      return deviceTokens.get(id)
    },
  } : {}),
  // With the seal's proof, as main dials what the terminus opens (index.ts).
  dial: v.loopbackDialer(inner.address().port, '127.0.0.1', v.sealProofHeaders()),
  log: (line) => process.stderr.write(`mac: ${line}\n`),
})

const outer = http.createServer(async (req, res) => {
  const path = new URL(req.url, 'http://mac.invalid').pathname
  if (path === '/__log') return json(res, 200, log)
  if (path === '/__links') return json(res, 200, links)
  if (path === '/__cast') {
    const { readFileSync, existsSync } = await import('node:fs')
    const file = v.castStatsFile()
    return json(res, 200, existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [])
  }
  if (path === '/__note' || path === '/__settle') {
    const said = await readJson(req)
    if (path === '/__settle') notes.settle(said.tag)
    else notes.tell({ kind: said.kind ?? 'reply', agentId: said.agentId, name: said.name, workspaceId: 'w1', workspaceName: 'Cookrew' }, said.words)
    return json(res, 200, notes.standing())
  }
  if (path.startsWith('/~seal/')) {
    // The relay line's own word (seal-proof.ts): the test's relay says "x-test-line: 1" in its place.
    if (req.headers['x-test-line'] === '1') Object.assign(req.headers, v.relayLineHeaders())
    return void v.routeSeal(req, res, terminus)
  }
  void machine(req, res, false)
})
await new Promise((resolve) => outer.listen(0, '127.0.0.1', resolve))
if (config.rtc) rtc = await rtcEnd(outer.address().port, device?.keys)
process.stdout.write(JSON.stringify({
  port: outer.address().port,
  ...(device ? { deviceId: device.deviceId } : {}),
  ...(rtc ? { rtcDevice: rtc.device } : {}),
}) + '\n')
process.stdin.on('end', () => process.exit(0))
process.stdin.resume()
