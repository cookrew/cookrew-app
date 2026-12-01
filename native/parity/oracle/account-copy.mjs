// The account's copy tables and sentence builders, as the oracle for
// app/account_copy.go and app/account_words.go. stdin: {fn, args} per line;
// stdout: {out} per line. {fn: "tables"} answers every table, flattened.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const acct = './src/renderer/src/account'
const entry = `
export * from '${acct}/account-store.ts'
export { PROVIDER_COPY, handleView, providerRefusal, continueLabel, waitingLabel } from '${acct}/provider-store.ts'
export { BROWSER_COPY } from '${acct}/browser-auth-store.ts'
export { DOING } from '${acct}/problem.ts'
export { servingLine, heldLine, seatRefusal, UNPUBLISHED } from '${acct}/SeatsTab.tsx'
export { V3_COPY } from './src/shared/account-copy.ts'
export { REQUEST_COPY, queueView, badMatchNote, rowInitials } from './src/shared/account-requests.ts'
export { startedAgo } from './src/shared/account-approvals.ts'
export { seatSentence } from './src/shared/seats.ts'
export { DELETE_ACCOUNT_TAKES, DELETE_ACCOUNT_KEEPS, DELETE_ACCOUNT_WARNING } from './src/shared/account-delete.ts'
export { normaliseJoinCode } from './src/shared/join-code.ts'
export { registryMismatchSentence, signInAgainSentence } from './src/shared/account-v2.ts'
`
// What the components import for their DOM half; the sentences never touch it.
const stubs = {
  react: 'export const useState=()=>[];export const useEffect=()=>{};export const useCallback=(f)=>f;export const useRef=()=>({});export default {}',
  'react/jsx-runtime': 'export const jsx=()=>null;export const jsxs=()=>null;export const Fragment=null',
  '../api': 'export const cookrew=()=>({})',
  '../import-request': 'export const importRequestable=()=>false;export const requestImport=()=>{}',
  './ProviderButtons': 'export const TripWait=()=>null;export const useWatchedTrip=()=>({})',
}
const stub = {
  name: 'stub',
  setup(b) {
    b.onResolve({ filter: /^(react|react\/jsx-runtime|\.\.\/api|\.\.\/import-request|\.\/ProviderButtons)$/ }, (a) => ({ path: a.path, namespace: 'stub' }))
    b.onResolve({ filter: /\.css$/ }, (a) => ({ path: a.path, namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: stubs[a.path] ?? '', loader: 'js' }))
  },
}
const { outputFiles: [out] } = await build({
  absWorkingDir: repo, stdin: { contents: entry, resolveDir: repo, loader: 'ts' }, bundle: true, format: 'esm',
  platform: 'node', write: false, logLevel: 'error', jsx: 'automatic', plugins: [stub],
})
const v = await import(`data:text/javascript;base64,${Buffer.from(out.contents).toString('base64')}`)

const flat = (name, table) => Object.fromEntries(Object.entries(table).map(([k, s]) => [`${name}.${k}`, s]))
const tables = () => ({
  ...flat('ACCOUNT_COPY', v.ACCOUNT_COPY), ...flat('PROVIDER_COPY', v.PROVIDER_COPY), ...flat('BROWSER_COPY', v.BROWSER_COPY),
  ...flat('REQUEST_COPY', v.REQUEST_COPY), ...flat('V3', v.V3_COPY), ...flat('DOING', v.DOING),
  'DELETE.WARNING': v.DELETE_ACCOUNT_WARNING, 'SEATS.UNPUBLISHED': v.UNPUBLISHED,
  'DELETE.TAKES': v.DELETE_ACCOUNT_TAKES.join('\n'), 'DELETE.KEEPS': v.DELETE_ACCOUNT_KEEPS.join('\n'),
})
const field = (f) => [f.tone, f.tag, f.note]
const fns = {
  tables,
  refusalSentence: (r, m, u) => v.refusalSentence(r, m || undefined, u),
  providerRefusal: (r, m) => v.providerRefusal(r, m || undefined) ?? '',
  joinRefusalSentence: (r, m) => v.joinRefusalSentence(r, m || undefined),
  revokeSentence: (d) => v.revokeSentence(d),
  signOutSentence: (u) => v.signOutSentence(u),
  envIgnoredSentence: (e, u) => v.envIgnoredSentence(e, u),
  legacySentence: (h) => v.legacySentence(h),
  initialsOf: (u, d) => v.initialsOf(u, d),
  avatarTitle: (u, n) => v.avatarView(u ? { username: u, displayName: '', requests: n, avatar: null } : null).title,
  addDeviceSentence: (k) => v.addDeviceSentence(k),
  codeExpirySentence: (e, n) => v.codeExpirySentence(e, n),
  deviceName: (s) => v.deviceName(s),
  registryMismatchSentence: (a, b) => v.registryMismatchSentence({ signedInAt: a, pointedAt: b }),
  signInAgainSentence: (r) => v.signInAgainSentence(r),
  signInView: (u, p, c) => { const x = v.signInView({ username: u, password: p }, c || null); return [x.lede, field(x.username), field(x.password), x.primary, x.canGo] },
  registerView: (u, ch, p, cf, c) => { const x = v.registerView({ username: u, check: ch, password: p, confirm: cf }, c || null); return [x.lede, field(x.username), field(x.password), field(x.confirm), x.primary, x.canGo, x.crossesToSignIn] },
  migrateView: (p, cf, h) => { const x = v.migrateView({ password: p, confirm: cf }, h); return [x.lead, field(x.password), field(x.confirm), x.primary, x.canClaim] },
  crossingFor: (state, u, reason, message, check, tries) => {
    const l = v.crossingFor({ state, username: u, refusal: { reason, ...(message ? { message } : {}) }, check: check || null, wrongTries: tries || undefined })
    return [l.kind, l.to ?? '', l.sentence ?? l.lede ?? '']
  },
  handleView: (val, check) => { const x = v.handleView(val, check); return [x.canGo, x.note, x.tone] },
  continueLabel: (label) => v.continueLabel({ id: 'github', label, device: true }),
  waitingLabel: (id) => v.waitingLabel(id),
  seatSentence: (seat) => v.seatSentence(seat),
  servingLine: (row) => v.servingLine(row),
  heldLine: (seat) => v.heldLine({ seat }),
  seatRefusal: (r, m, s) => v.seatRefusal(r, m || undefined, s),
  startedAgo: (ms) => v.startedAgo(ms),
  rowInitials: (s) => v.rowInitials(s),
  queueView: (q, u, now) => v.queueView(q.pending ?? [], q.answered ?? [], { username: u, now }).map((r) => [r.id, r.initials, r.lead, r.detail, r.matchLabel ?? '', r.chip ?? '']),
  badMatchNote: (n, m) => v.badMatchNote(n, m || undefined),
  normaliseJoinCode: (s) => v.normaliseJoinCode(s) ?? '',
}
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const { fn, args } = JSON.parse(line)
  process.stdout.write(JSON.stringify({ out: fns[fn](...(args ?? [])) }) + '\n')
}
