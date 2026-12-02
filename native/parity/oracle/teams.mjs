// The team, import, gate, artifact and new-device logic, as the oracle for
// app/gate_walk.go, app/card_wait.go, app/import_shelves.go, app/team_*.go,
// app/new_sheet.go, app/artifact_decode.go.
//
//   node teams.mjs --write   regenerates app/mkt-copy.json (the copy tables the sheets read)
//   node teams.mjs           stdin: {fn, args} per line; stdout: {out} per line
//
// Helpers a component keeps to itself (TeamTurnChooser · conclusion, ImportGate
// · remaining, shortAddress) are cut out of their file as written and compiled
// on their own, so the oracle is the file's own text and not a copy of it.
import { build, transform } from 'esbuild'
import { readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const r = './src/renderer/src'
const entry = `
export * from './src/shared/gate-walk.ts'
export * from './src/shared/marketplace-copy.ts'
export { V3_COPY } from './src/shared/account-copy.ts'
export * from '${r}/gate-sheet-copy.ts'
export * from '${r}/card-wait.ts'
export * from '${r}/import-gate-remedy.ts'
export * from '${r}/import-shelves.ts'
export { x402KeySays } from './src/shared/x402-terms.ts'
export { ORDER_STATE_WORDS, SANDBOX_ORDER_WORDS } from './src/shared/cloud-words.ts'
export { shownSentence } from './src/shared/cloud.ts'
export { pendingSandboxes, removingOf } from '${r}/new-thing/sandbox-panel.ts'
export { deviceSources, CLOUD_CONSEQUENCE } from '${r}/new-thing/device-sources.tsx'
export { readSandboxHosts, createOn, destroyOn, SANDBOX_HOST_COPY } from '${r}/routing/sandbox-hosts.ts'
export { dashedCode, PAIR_COPY } from '${r}/new-thing/pair-code.ts'
export { PAIR_PAGE_COPY, canonicalCode } from '${r}/console/console-pair.ts'
export {
  plainPairCode, phonePairWords, openHandoff, handoffAddress, readClaimAnswer, commitOf, sealHandoff, newX25519
} from './src/shared/phone-pair.ts'
export { decodeFilesRoots, decodeFilesListing } from '${r}/artifact/files-data.ts'
export { decodeArtifactResponse, decodeFileResponse, showOf } from '${r}/artifact/artifact-decode.ts'
export { filesSheet } from '${r}/artifact/open-files.ts'
export { offeredProviders } from '${r}/routing/cloud-sandboxes-view.ts'
`
// The DOM half the logic never touches. JSX comes back as text: a fragment its
// children joined, a component (CrIcon) as icon:<name>.
const Fragment = Symbol('fragment')
globalThis.__teamsJsx = (type, props) => {
  if (type === Fragment) return [].concat(props.children ?? []).flat().join('')
  return typeof type === 'function' ? `icon:${props.name}` : ''
}
const stubs = {
  react: 'export const useSyncExternalStore=()=>null;export const useState=()=>[];export const useEffect=()=>{};export default {}',
  'react/jsx-runtime': 'export const Fragment=Symbol.for("teams-fragment");export const jsx=(t,p)=>globalThis.__teamsJsx(t===Fragment?globalThis.__teamsFragment:t,p);export const jsxs=jsx',
  '../machine-scope': 'export const registerScopeState=()=>{}',
  '../icons': 'export const CrIcon=()=>null',
}
globalThis.__teamsFragment = Fragment
const stub = {
  name: 'stub',
  setup(b) {
    b.onResolve({ filter: /^(react|react\/jsx-runtime|\.\.\/machine-scope|\.\.\/icons)$/ }, (a) => ({ path: a.path, namespace: 'stub' }))
    b.onResolve({ filter: /\.css$/ }, (a) => ({ path: a.path, namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: stubs[a.path] ?? '', loader: 'js' }))
  },
}
const { outputFiles: [out] } = await build({
  absWorkingDir: repo, stdin: { contents: entry, resolveDir: repo, loader: 'ts' }, bundle: true, format: 'esm',
  platform: 'node', write: false, logLevel: 'error', jsx: 'automatic', plugins: [stub],
})
// The renderer's SandboxApi as a case says: each call present or absent, the
// answers the case gives.
const sandboxApiOf = (c) => ({
  ...(c.hasMachines ? { zoomFleetMachines: async () => ({ ok: true, machines: c.machines }) } : {}),
  ...(c.hasList ? { sandboxList: async () => c.local } : {}),
  ...(c.hasCreate ? { sandboxCreate: async () => c.createAnswer } : {}),
  ...(c.hasDestroy ? { sandboxDestroy: async () => c.destroyAnswer } : {}),
  ...(c.hasCall ? { callMachine: async (id, method, route) => c.answers?.[id] ?? { status: 404, body: { error: 'not a sandbox host' } } } : {})
})
const v = await import(`data:text/javascript;base64,${Buffer.from(out.contents).toString('base64')}`)

/** A top-level `function name` or `const name` cut from its file and compiled alone. */
async function cut(file, name) {
  const lines = readFileSync(repo + file, 'utf8').split('\n')
  const at = lines.findIndex((l) => l.startsWith(`function ${name}(`) || l.startsWith(`const ${name} `))
  if (at < 0) throw new Error(`${name} not in ${file}`)
  const end = lines[at].startsWith('function') ? lines.indexOf('}', at) : lines.findIndex((l, i) => i > at && l.trim() === '')
  const { code } = await transform(lines.slice(at, end + 1).join('\n') + `\nexport { ${name} }`, { loader: 'ts', format: 'esm' })
  return (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`))[name]
}
const conclusion = await cut(`${r}/TeamTurnChooser.tsx`, 'conclusion')
const remaining = await cut(`${r}/ImportGate.tsx`, 'remaining')
const shortAddress = await cut(`${r}/ImportGate.tsx`, 'shortAddress')

const strings = (table) => Object.fromEntries(Object.entries(table).filter(([, s]) => typeof s === 'string'))
const tables = () => ({
  MKT_AUTH: v.MKT_AUTH, MKT_PAY: v.MKT_PAY, MKT_GATE: v.MKT_GATE, MKT_DENIED: v.MKT_DENIED,
  MKT_DENIED_REASONS: v.MKT_DENIED_REASONS, ORDER_STATE_WORDS: v.ORDER_STATE_WORDS,
  SANDBOX_ORDER_WORDS: strings(v.SANDBOX_ORDER_WORDS), CLOUD_CONSEQUENCE: { CLOUD_CONSEQUENCE: v.CLOUD_CONSEQUENCE },
})
if (process.argv.includes('--write')) {
  const target = fileURLToPath(new URL('../../app/mkt-copy.json', import.meta.url))
  writeFileSync(target, JSON.stringify(tables(), null, 1) + '\n')
  console.log('wrote', target)
  process.exit(0)
}

const response = (q) => new Response(q.base64 === undefined ? q.body : Buffer.from(q.base64, 'base64'), { status: 200, headers: q.headers ?? {} })
const payloadView = async (p) => {
  if (p.kind !== 'file') return p
  return { kind: 'file', name: p.name, mime: p.mime, hash: p.hash }
}
// Each case is one call; a throw is answered as {throws: message}.
const fns = {
  tables,
  gateWalk: (scene) => v.gateWalk(scene),
  identifyBand: (door, done) => v.identifyBand(door, done),
  seatBand: (done, vars) => v.seatBand(done, vars),
  payBand: (pricing) => v.payBand(pricing),
  openBand: (door) => v.openBand(door),
  deniedBand: (reason, remedy, vars) => v.deniedBand(reason, remedy ?? undefined, vars),
  cardPollStep: (answer, wait, now, vars) => v.cardPollStep(answer, wait, now, vars),
  cardCheckStep: (answer, wait, now, vars) => v.cardCheckStep(answer, wait, now, vars),
  cardHeldFault: (phase, vars) => v.cardHeldFault(phase, vars),
  remedyFor: (reason, door) => v.remedyFor(reason, door),
  settleRefusalFault: (refusal) => v.settleRefusalFault(refusal),
  displayedTermsKey: (rail) => v.displayedTermsKey(rail) ?? null,
  walkPricing: (face, selected, owner) => v.walkPricing(face, selected, owner ?? undefined),
  deniedVarsFor: (face, facts) => v.deniedVarsFor(face, facts),
  shelvesOf: (teams, seats) => v.shelvesOf(teams, seats),
  yoursLine: (team) => v.yoursLine(team),
  heldState: (row, now) => v.heldState(row, now),
  heldLine: (row, now) => v.heldLine(row, now),
  conclusion: (record) => conclusion(record),
  remaining: (expiry, now) => remaining(expiry, now),
  shortAddress: (address) => shortAddress(address),
  shownSentence: (s) => v.shownSentence(s) ?? null,
  free: (a, b) => v.SANDBOX_ORDER_WORDS.free(a, b),
  ended: (name) => v.SANDBOX_ORDER_WORDS.ended(name),
  alreadyEnded: (name) => v.SANDBOX_ORDER_WORDS.alreadyEnded(name),
  pendingSandboxes: (state, ids) => v.pendingSandboxes(state, ids).map((o) => o.id),
  offeredProviders: (rows) => v.offeredProviders(rows).map((o) => o.deviceId),
  deviceSources: (options, offer, problem, loading) =>
    v.deviceSources(options, offer ?? undefined, problem, loading).map(({ id, name, meta, icon, consequence, primary, refusal }) =>
      ({ id, name, meta: meta ?? '', icon: icon ?? '', consequence: consequence ?? '', primary: primary ?? '', refusal: refusal ?? '' })),
  // The sentences applied as written: a name for the ones that take a name, a count for the rate's.
  pairPage: (username) => Object.fromEntries(Object.entries(v.PAIR_PAGE_COPY).map(([k, x]) => [k, typeof x === 'function' ? x(k === 'RATE' ? 60 : username) : x])),
  canonicalCode: (typed) => v.canonicalCode(typed),
  plainPairCode: (typed) => v.plainPairCode(typed),
  // The Mac's side of the ceremony, sealed to a phone key the caller made: the answer is the box.
  // The Mac's side: a fresh Mac key made here, the box sealed to the phone's key (the answer carries
  // the Mac's public key, which the caller needs to compute the same transcript).
  sealFor: async (phonePubB64, nonceB64, secretB64, machine, url) => {
    try {
      const mine = await crypto.subtle.generateKey({ name: 'X25519' }, false, ['deriveBits'])
      const mac = new Uint8Array(await crypto.subtle.exportKey('raw', mine.publicKey))
      const box = await v.sealHandoff(mine.privateKey, { phone: Buffer.from(phonePubB64, 'base64url'), mac, nonce: Buffer.from(nonceB64, 'base64url'), secret: Buffer.from(secretB64, 'base64url') }, { url, machine })
      return { mac: Buffer.from(mac).toString('base64url'), box }
    } catch (e) { return { threw: String(e && e.message || e) } }
  },
  pairWords: async (phoneB64, macB64, nonceB64, secretB64) => (await v.phonePairWords({ phone: Buffer.from(phoneB64, 'base64url'), mac: Buffer.from(macB64, 'base64url'), nonce: Buffer.from(nonceB64, 'base64url'), secret: Buffer.from(secretB64, 'base64url') })).words,
  handoffAddressOf: (url, machine, origin) => v.handoffAddress({ url, machine }, origin),
  readClaim: (body) => { const r = v.readClaimAnswer(body); return r === null ? null : { mac: Buffer.from(r.mac).toString('base64url'), nonce: Buffer.from(r.nonce).toString('base64url'), machine: r.machine } },
  commit: async (pubB64, secretB64) => Buffer.from(await v.commitOf(Buffer.from(pubB64, 'base64url'), Buffer.from(secretB64, 'base64url'))).toString('base64url'),
  // The sandbox hosts' flow, over a fake api built from the case (both sides read the same case).
  sandboxHosts: async (c) => {
    const api = sandboxApiOf(c)
    const hosts = await v.readSandboxHosts(api, c.thisName, c.only === null ? undefined : new Set(c.only))
    return hosts.map((h) => ({ machineId: h.machineId, name: h.name, local: h.local, rows: h.rows.map((r) => r.sandboxId), problem: h.problem ?? null }))
  },
  sandboxCreate: async (c) => v.createOn(sandboxApiOf(c), { machineId: c.host.machineId, name: '', local: c.host.local, rows: [], problem: null }, { firstTask: c.task }),
  sandboxDestroy: async (c) => v.destroyOn(sandboxApiOf(c), { machineId: c.host.machineId, name: '', local: c.host.local, rows: [], problem: null }, c.id),
  dashedCode: (code) => v.dashedCode(code),
  // PAIR_COPY with its sentences applied to one name (pair-code.ts).
  pairCopy: (name) => Object.fromEntries(Object.entries(v.PAIR_COPY).map(([k, x]) => [k, typeof x === 'function' ? x(name) : x])),
  filesRoots: async (body) => (await v.decodeFilesRoots(new Response(body))).roots,
  filesListing: async (body) => await v.decodeFilesListing(new Response(body)),
  artifact: async (q) => payloadView(await v.decodeArtifactResponse(response(q), q.fallback ?? undefined)),
  fileResponse: async (q) => payloadView(await v.decodeFileResponse(response(q), q.nameHeader, q.fallback)),
  showAs: async (q) => {
    const p = await v.decodeArtifactResponse(response(q), q.fallback ?? undefined)
    const s = v.showOf(p)
    return s.as === 'frame' ? { as: 'frame' } : s
  },
  // The Files sheet's way back, from one place: a step's own state each time.
  filesBack: (location) => {
    v.filesSheet.close()
    v.filesSheet.open()
    v.filesSheet.go(location)
    v.filesSheet.back()
    return v.filesSheet.get()
  },
}
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const { fn, args } = JSON.parse(line)
  let answer
  try {
    answer = { out: (await fns[fn](...args)) ?? null }
  } catch (error) {
    answer = { throws: String(error?.message ?? error) }
  }
  process.stdout.write(JSON.stringify(answer) + '\n')
}
