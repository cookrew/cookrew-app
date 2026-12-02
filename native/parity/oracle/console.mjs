// The console's pure rules, as the oracle for core/console. stdin: {fn, args} per
// line; stdout: {out} per line. Lone surrogates a JS slice leaves are made
// well-formed (U+FFFD) before they are answered, as Go strings hold no surrogate.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const c = './src/renderer/src/console'
const entry = `
export { parseConsoleRoute, consoleRoutePath, routeOut } from '${c}/console-route.ts'
export { safeReturn } from '${c}/console-session.ts'
export { deviceNameOf, deviceKindOf, deviceIdFrom } from '${c}/device-key.ts'
export { readConsoleConfig } from '${c}/console-config.ts'
export { decideView } from '${c}/console-navigator.ts'
export { standingOf } from '${c}/console-devices.ts'
export { parseAccountMachines } from './src/shared/zoom-fleet.ts'
export { isRelayedRoute, relayPathFromHeaders, machineRelayPath } from './src/shared/machine-relay.ts'
export { machineOutdated } from './src/shared/machine-version.ts'
export { signedOutWords } from './src/shared/machine-words.ts'
export { isAuthTranscript } from './src/shared/auth-site.ts'
export { renewMessage } from './src/shared/session-renew.ts'
export { pairTranscript } from './src/shared/account-pair.ts'
export { consoleCloudSandboxes } from '${c}/console-cloud-sandboxes.ts'
export { routeOfZoom, zoomOfRoute } from '${c}/console-router.ts'
export { inviteTokenOf, takeInviteToken } from '${c}/console-invite-token.ts'
export { isRoomInviteToken, roomInviteTokenOf } from './src/shared/room-invites.ts'
`
const stub = {
  name: 'stub',
  setup(b) {
    b.onResolve({ filter: /\.css$/ }, (a) => ({ path: a.path, namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: '', loader: 'js' }))
  },
}
const { outputFiles: [out] } = await build({
  absWorkingDir: repo, stdin: { contents: entry, resolveDir: repo, loader: 'ts' }, bundle: true, format: 'esm',
  platform: 'node', write: false, logLevel: 'error', jsx: 'automatic', plugins: [stub],
  loader: { '.png': 'dataurl', '.svg': 'dataurl', '.webp': 'dataurl', '.woff2': 'dataurl' },
})
const v = await import(`data:text/javascript;base64,${Buffer.from(out.contents).toString('base64')}`)

const wellFormed = (x) => (typeof x === 'string' ? x.toWellFormed() : Array.isArray(x) ? x.map(wellFormed) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, wellFormed(y)])) : x)
const route = (r) => r.kind === 'auth-complete' ? { kind: r.kind, code: r.code, state: r.state, error: r.error } : r
const fns = {
  routeOfZoom: (z, m, w) => v.routeOfZoom(z, m, w),
  zoomOfRoute: (r) => v.zoomOfRoute(r),
  // console-cloud-sandboxes.ts over one scripted registry answer: what it asks, and what it says.
  cloud: async (kind, arg, token, status, body) => {
    const calls = []
    let refused = 0
    const registry = async (method, path, b, headers) => { calls.push({ method, path, body: b ?? null, auth: headers?.authorization ?? null }); return { status, body } }
    const sb = v.consoleCloudSandboxes(registry, { fresh: async () => token || null, refused: () => { refused++ } })
    const answer = kind === 'providers' ? await sb.providers() : kind === 'orders' ? await sb.orders() : kind === 'order' ? await sb.order({ provider: arg.provider, ...(arg.firstTask ? { firstTask: arg.firstTask } : {}) }) : await sb.end(arg)
    return { answer, calls, refused }
  },
  // An invite link's token (console-invite-token.ts): what it is, and what the tab holds after.
  isInvite: (x) => v.isRoomInviteToken(x),
  inviteOf: (path, hash) => v.inviteTokenOf(path, hash),
  takeInvite: (path, hash, search, held) => {
    const m = new Map(held === null ? [] : [['cr_console_invite', held]])
    const pending = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, x) => m.set(k, String(x)), removeItem: (k) => m.delete(k) }
    const token = v.takeInviteToken({ pathname: path, hash, search, pending })
    return { token, held: m.has('cr_console_invite') ? m.get('cr_console_invite') : null }
  },
  parseRoute: (path, search) => route(v.parseConsoleRoute(path, search)),
  routePath: (r) => v.consoleRoutePath(r),
  routeOut: (r) => v.routeOut(r),
  safeReturn: (p) => v.safeReturn(p),
  deviceName: (ua) => v.deviceNameOf(ua),
  deviceKind: (ua) => v.deviceKindOf(ua),
  deviceId: (jwk) => v.deviceIdFrom(jwk),
  config: (metas) => {
    const doc = { querySelector: (sel) => { const name = /name="([^"]+)"/.exec(sel)[1]; return name in metas ? { getAttribute: () => metas[name] } : null } }
    const c = v.readConsoleConfig(doc)
    return c === null ? null : { api: c.apiOrigin, auth: c.authOrigin, relays: c.relayOrigins }
  },
  decide: (input) => v.decideView(input),
  standing: (row, at) => v.standingOf(row, at),
  machines: (raw, current) => v.parseAccountMachines(raw, current),
  relayed: (route) => v.isRelayedRoute(route),
  fromHeaders: (m, r) => v.relayPathFromHeaders(m, r),
  outdated: (ver) => v.machineOutdated(ver),
  signedOut: (name, os) => v.signedOutWords(name, os),
  transcript: (t, req, aud, dev) => v.isAuthTranscript(t, req, { ...(aud ? { audience: aud } : {}), ...(dev ? { deviceId: dev } : {}) }),
  renew: (u, d, n) => v.renewMessage(u, d, n),
  pair: (a, b, c2, d) => v.pairTranscript({ desktopId: a, challengeId: b, nonce: c2, deviceId: d }),
}
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const q = JSON.parse(line)
  let out
  try {
    out = await fns[q.fn](...q.args)
  } catch (e) {
    out = { threw: String(e) }
  }
  process.stdout.write(JSON.stringify({ out: wellFormed(out === undefined ? null : out) }) + '\n')
}
