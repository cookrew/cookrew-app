// A Mac for the console's tests: the REAL sealed terminus of src/main
// (canvas-seal-terminus.ts, cookrew-seal/2 in code mode) in front of a small
// machine API — the door the console enters with its pass (/api/pair, the
// signature checked with WebCrypto as the desktop checks it) and the reads the
// devices level makes (/api/fleet, /api/fleet/gauges).
//
// node fake-mac.mjs '<config json>'  → prints {"port":N} once listening.
// config: { code: b64u 32 bytes, machineId, grant, fleet, gauges, sealedOnly? }
// GET /__log answers what the machine was asked: [{path, sealed, auth}].
import { build } from 'esbuild'
import http from 'node:http'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const entry = `
export { createSealTerminus, routeSeal } from './src/main/canvas-seal-terminus.ts'
export { loopbackDialer } from './src/main/canvas-bridge.ts'
export { pairTranscript } from './src/shared/account-pair.ts'
`
const { outputFiles: [out] } = await build({
  absWorkingDir: repo, stdin: { contents: entry, resolveDir: repo, loader: 'ts' }, bundle: true, format: 'esm',
  platform: 'node', write: false, logLevel: 'error', external: ['electron'],
})
const v = await import(`data:text/javascript;base64,${Buffer.from(out.contents).toString('base64')}`)

const config = JSON.parse(process.argv[2] ?? '{}')
const code = Buffer.from(config.code, 'base64url')
const log = []
const tokens = new Set()
const challenges = new Map()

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
  log.push({ path: url.pathname, sealed, auth: auth !== '', session: req.headers['x-cookrew-session'] !== undefined })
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
  return json(res, 404, { error: 'not found' })
}

const inner = http.createServer((req, res) => void machine(req, res, req.headers['x-cookrew-seal-v2'] !== undefined))
await new Promise((resolve) => inner.listen(0, '127.0.0.1', resolve))
// The code's id, as the console looks it up: HKDF(code, "", "cookrew-canvas-seal/1 id", 16).
const hkdfKey = await crypto.subtle.importKey('raw', code, 'HKDF', false, ['deriveBits'])
const codeId = Buffer.from(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('cookrew-canvas-seal/1 id') }, hkdfKey, 128)).toString('base64url')
const terminus = v.createSealTerminus({
  codeFor: (id) => (id === codeId ? code : null),
  dial: v.loopbackDialer(inner.address().port, '127.0.0.1'),
  log: (line) => process.stderr.write(`mac: ${line}\n`),
})

const outer = http.createServer((req, res) => {
  const path = new URL(req.url, 'http://mac.invalid').pathname
  if (path === '/__log') return json(res, 200, log)
  if (path.startsWith('/~seal/')) return void v.routeSeal(req, res, terminus)
  void machine(req, res, false)
})
await new Promise((resolve) => outer.listen(0, '127.0.0.1', resolve))
process.stdout.write(JSON.stringify({ port: outer.address().port }) + '\n')
process.stdin.on('end', () => process.exit(0))
process.stdin.resume()
