// A computer's daemon for the Go tests of its direct lines: the REAL sessions to another computer
// (seal-peers.ts) and the REAL daemon's end of the lines (peer-lines.ts), signed in with a device key of
// its own, its relay a plain road to the fake Mac named (fake-mac.mjs with device: true, rtc: true).
//
// node fake-daemon.mjs '{"mac": base url, "machine": id, "restMs"?}'
// Lines both ways as the owner link has them (owner-link.ts · encodeFrame). In:
//   {t:'port', data}                    a message from the app, on the port of the lines
//   {t:'fetch', n, method, path, body}  one request in the session
//   {t:'use'} / {t:'unuse'}             the session in use, and no longer
//   {t:'relayed', n}
// Out: {t:'port', data}, {t:'answer', n, status, size, hash}, {t:'relayed', n, calls}.
import { build } from 'esbuild'
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [out] } = await build({
  absWorkingDir: repo, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error', external: ['electron'],
  stdin: { resolveDir: repo, loader: 'ts', contents: `
export { createSealPeers } from './src/main/seal-peers.ts'
export { createPeerLines } from './src/main/peer-lines.ts'
export { encodeFrame, decodeLine } from './src/main/daemon/owner-link.ts'
export { deviceIdOf } from './src/shared/seal2/handshake.ts'
export { RELAY_DEVICE_HEADER } from './src/main/relay-device.ts'
export { RELAY_MARKER } from './src/main/canvas-bridge.ts'
` },
})
const v = await import(`data:text/javascript;base64,${Buffer.from(out.contents).toString('base64')}`)
const config = JSON.parse(process.argv[2])
const say = (message) => process.stdout.write(`${v.encodeFrame(message)}\n`)

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const jwk = { kty: 'OKP', crv: 'Ed25519', x: publicKey.export({ format: 'jwk' }).x }
const deviceId = await v.deviceIdOf(jwk)
let relayed = 0
const peers = v.createSealPeers({
  self: () => ({ deviceId, jwk, sign: async (m) => sign(null, Buffer.from(m), privateKey).toString('base64url') }),
  verify: async (key, message, sig) => verify(null, Buffer.from(message), createPublicKey({ key, format: 'jwk' }), Buffer.from(sig, 'base64url')),
  relayed: (_id, route, init) => {
    relayed += 1
    return fetch(`${config.mac}${route}`, { ...init, headers: { ...init.headers, [v.RELAY_MARKER]: '1', [v.RELAY_DEVICE_HEADER]: deviceId, 'x-test-line': '1' } })
  },
  onOpen: (peer, ended) => lines.opened(peer, ended),
  // Longer than a test waits: a session that moves does not sleep out a retry.
  retryMs: 5_000,
})
const lines = v.createPeerLines({
  ask: async (machine, route, body) => {
    const answer = await peers.fetch(machine, { method: 'POST', path: `/${route}`, headers: { 'content-type': 'application/json' }, body })
    return { status: answer.status, body: await new Response(answer.body).text() }
  },
  road: (machine, road) => peers.road(machine, road),
  may: () => true,
  isPublic: () => false,
  restMs: config.restMs ?? 200,
  log: (line) => process.stderr.write(`daemon: ${line}\n`),
})
let hear = () => undefined
lines.serve({ postMessage: (data) => say({ t: 'port', data }), on: (event, listener) => { if (event === 'message') hear = listener }, start: () => undefined, close: () => undefined })

let done = null
const read = async (asked) => {
  const answer = await peers.fetch(config.machine, { method: asked.method, path: asked.path, ...(asked.body ? { body: asked.body } : {}) })
  const body = Buffer.from(await new Response(answer.body).arrayBuffer())
  return { status: answer.status, size: body.length, text: body.length < 2000 ? body.toString() : '', hash: createHash('sha256').update(body).digest('hex') }
}
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = v.decodeLine(line)
  if (m.t === 'port') hear({ data: m.data })
  else if (m.t === 'use') done ??= lines.use(config.machine)
  else if (m.t === 'unuse') { done?.(); done = null }
  else if (m.t === 'relayed') say({ t: 'relayed', n: m.n, calls: relayed })
  else if (m.t === 'fetch') read(m).then((said) => say({ t: 'answer', n: m.n, ...said }), (error) => say({ t: 'answer', n: m.n, status: 0, text: String(error) }))
}).on('close', () => process.exit(0))
say({ t: 'ready' })
