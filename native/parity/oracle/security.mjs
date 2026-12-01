// The security card, lock, resume ladder and reauth helpers, as the oracle for
// app/account_security_words.go. stdin: {fn, args} per line; stdout: {out} per
// line. {fn: "tables"} answers APPROVAL_COPY and REAUTH_COPY, flattened.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const acct = './src/renderer/src/account'
const entry = `
export { factorRows, removeFactorPrompt, mustChangeBanner, passkeyElsewhere, lockLabel, lockRowLabel, rescueState,
  lockWaitingSentence, lockNote, ACCOUNT_COPY } from '${acct}/account-store.ts'
export { firstPasswordView, shouldAskAccountPassword } from '${acct}/provider-store.ts'
export { refusedSentence, DOING } from '${acct}/problem.ts'
export { APPROVAL_COPY } from './src/shared/account-approvals.ts'
export { ladderIsOver, LOCK_CHOICES, passwordStrength, MIN_PASSWORD } from './src/shared/account-v2.ts'
export { REAUTH_COPY, reauthMessage, machineSentence, tokenFromInput, connectCodeFromInput } from './src/renderer/src/auth-gate.ts'
export { refusalLine } from './src/renderer/src/ReauthAccountEntry.tsx'
`
const stubs = {
  react: 'export const useState=()=>[];export const useEffect=()=>{};export const useCallback=(f)=>f;export const useRef=()=>({});export const useMemo=(f)=>f();export default {}',
  'react/jsx-runtime': 'export const jsx=()=>null;export const jsxs=()=>null;export const Fragment=null',
  '../api': 'export const cookrew=()=>({})',
  '../import-request': 'export const importRequestable=()=>false;export const requestImport=()=>{}',
  './ProviderButtons': 'export const TripWait=()=>null;export const useWatchedTrip=()=>({})',
  './account-pair-client': 'export const enterWithGrant=()=>null;export const grantOptions=()=>null;export const proveForGrant=()=>null',
}
const stub = {
  name: 'stub',
  setup(b) {
    b.onResolve({ filter: /^(react|react\/jsx-runtime|\.\.\/api|\.\.\/import-request|\.\/ProviderButtons|\.\/account-pair-client)$/ }, (a) => ({ path: a.path, namespace: 'stub' }))
    b.onResolve({ filter: /\.css$/ }, (a) => ({ path: a.path, namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: stubs[a.path] ?? '', loader: 'js' }))
  },
}
// auth-gate.ts reads window/localStorage lazily; give it an empty browser.
globalThis.window ??= globalThis
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} }
globalThis.sessionStorage ??= globalThis.localStorage
globalThis.location ??= { search: '', hash: '', pathname: '/', origin: 'http://127.0.0.1:8639', href: 'http://127.0.0.1:8639/' }
const { outputFiles: [out] } = await build({
  absWorkingDir: repo, stdin: { contents: entry, resolveDir: repo, loader: 'ts' }, bundle: true, format: 'esm',
  platform: 'node', write: false, logLevel: 'error', jsx: 'automatic', plugins: [stub],
})
const v = await import(`data:text/javascript;base64,${Buffer.from(out.contents).toString('base64')}`)

// The Go side formats a date the way an en-US Electron does: "Dec 1".
const fmt = (at) => new Date(at).toLocaleDateString('en-US', { day: 'numeric', month: 'short' })
const strings = (name, table) => Object.fromEntries(Object.entries(table).filter(([, s]) => typeof s === 'string').map(([k, s]) => [`${name}.${k}`, s]))
const nul = (x) => (x === undefined ? null : x)
const fns = {
  tables: () => ({ ...strings('APPROVAL_COPY', v.APPROVAL_COPY), ...strings('REAUTH_COPY', v.REAUTH_COPY),
    LOCK_CHOICES: v.LOCK_CHOICES.map((c) => `${c.ms}=${c.label}`).join(','), MIN_PASSWORD: String(v.MIN_PASSWORD) }),
  factorRows: (f) => v.factorRows(f, fmt).map((r) => [r.id, r.label, r.state, r.action, r.factor]),
  removeFactorPrompt: (factor) => v.removeFactorPrompt({ factor }),
  mustChangeBanner: (f) => v.mustChangeBanner(f) ?? '',
  passkeyElsewhere: (r) => { const x = v.passkeyElsewhere(r); return [x.note, x.url] },
  lockLabel: (ms) => v.lockLabel(ms),
  lockRowLabel: (ms) => v.lockRowLabel(ms),
  rescueState: (saved, left) => { const x = v.rescueState(saved, left, fmt); return [x.saved, x.label] },
  lockWaitingSentence: (count, names) => v.lockWaitingSentence({ count, names }) ?? '',
  lockNote: (outcome, count, names, pending) => { const x = v.lockNote(outcome, { count, names }, pending); return [x.line, x.waiting ?? ''] },
  firstPasswordView: (n, c) => { const x = v.firstPasswordView(n, c); return [x.canGo, x.note] },
  shouldAskAccountPassword: (st, later) => v.shouldAskAccountPassword(st, later),
  refusedSentence: (doing, reason, message, username) => v.refusedSentence(v.DOING[doing], { reason, ...(message ? { message } : {}) }, username),
  ladderIsOver: (r) => v.ladderIsOver(r),
  passwordStrength: (p) => v.passwordStrength(p),
  newPasswordReady: (current, next) => [next.length >= v.MIN_PASSWORD, current.length > 0 && next.length >= v.MIN_PASSWORD, next.length === 0 ? '' : v.passwordStrength(next)],
  totpTyped: (s) => s.replace(/[^0-9]/g, '').slice(0, 6),
  totpReady: (s) => /^[0-9]{6}$/.test(s),
  reauthMessage: (scope, platform) => v.reauthMessage(scope, platform || null),
  machineSentence: (s, platform) => v.machineSentence(s, platform || null),
  tokenFromInput: (raw) => v.tokenFromInput(raw) ?? '',
  connectCodeFromInput: (raw) => v.connectCodeFromInput(raw) ?? '',
  refusalLine: (message, triesLeft, retryAfterMs) => v.refusalLine({ message, ...(triesLeft === null ? {} : { triesLeft }), ...(retryAfterMs === null ? {} : { retryAfterMs }) }),
  nul,
}
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const { fn, args } = JSON.parse(line)
  process.stdout.write(JSON.stringify({ out: fns[fn](...(args ?? [])) }) + '\n')
}
