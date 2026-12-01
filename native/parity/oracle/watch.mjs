// The watch's pairing, the six words, sealed only and the sandbox share, as
// the oracle for app/watch_logic.go and the M13 sheets' words.
//
//   node watch.mjs   stdin: {fn, args} per line; stdout: {out} | {throws} per line
//
// The components are rendered with a JSX runtime that keeps the tree, and a
// sheet's words are read off it as the leaves a person reads (an element whose
// children are only text), in document order. Helpers a file keeps to itself
// (SandboxChangesPanel · count, applyWords) are cut out as written.
import { build, transform } from 'esbuild'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const r = './src/renderer/src'
const entry = `
export * from '${r}/watch-code.ts'
export * from '${r}/sandbox-share/share-client.ts'
export { SealPeerWordsView, SealPeerFailedView, SealPeerSheet, BLOCKED_PARTLY, answerFailed } from '${r}/SealPeerWords.tsx'
export { WatchSealWordsView } from '${r}/WatchSealWords.tsx'
export { SealedOnlyRowView, SEALED_ONLY_NOTE } from '${r}/SealedOnlyRow.tsx'
export { ChangesBody } from '${r}/sandbox-share/SandboxChangesPanel.tsx'
export { machineCopy } from './src/shared/machine-words.ts'
`
const Fragment = Symbol('fragment')
globalThis.__watchFragment = Fragment
globalThis.__watchJsx = (type, props) => ({ type, props: props ?? {} })
const stubs = {
  react: 'export const useState=()=>[];export const useEffect=()=>{};export const useCallback=(f)=>f;export const useMemo=(f)=>f();export default {}',
  'react-dom': 'export const createPortal=(x)=>x',
  'react/jsx-runtime': 'export const Fragment=globalThis.__watchFragment;export const jsx=(t,p)=>globalThis.__watchJsx(t,p);export const jsxs=jsx',
  './api': 'export const cookrew=()=>({})',
  '../api': 'export const cookrew=()=>({})',
  './icons': 'export const CrIcon=()=>null',
  '../workspace-sheet': 'export const useSheetEscape=()=>{}',
}
const stub = {
  name: 'stub',
  setup(b) {
    b.onResolve({ filter: /^(react|react-dom|react\/jsx-runtime|\.\/api|\.\.\/api|\.\/icons|\.\.\/workspace-sheet)$/ }, (a) => ({ path: a.path, namespace: 'stub' }))
    b.onResolve({ filter: /\.css$/ }, (a) => ({ path: a.path, namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: stubs[a.path] ?? '', loader: 'js' }))
  },
}
const { outputFiles: [out] } = await build({
  absWorkingDir: repo, stdin: { contents: entry, resolveDir: repo, loader: 'ts' }, bundle: true, format: 'esm',
  platform: 'node', write: false, logLevel: 'error', jsx: 'automatic', plugins: [stub],
})
const v = await import(`data:text/javascript;base64,${Buffer.from(out.contents).toString('base64')}`)

/** A top-level `function name` or `const name` cut from its file and compiled alone. */
async function cut(file, name) {
  const lines = readFileSync(repo + file, 'utf8').split('\n')
  const at = lines.findIndex((l) => l.startsWith(`function ${name}(`) || l.startsWith(`const ${name} `))
  if (at < 0) throw new Error(`${name} not in ${file}`)
  const end = lines[at].startsWith('function') ? lines.indexOf('}', at) : at
  const { code } = await transform(lines.slice(at, end + 1).join('\n') + `\nexport { ${name} }`, { loader: 'ts', format: 'esm' })
  return (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`))[name]
}
const count = await cut(`${r}/sandbox-share/SandboxChangesPanel.tsx`, 'count')
const applyWords = await cut(`${r}/sandbox-share/SandboxChangesPanel.tsx`, 'applyWords')

/** The leaves a person reads, in order: elements whose children are all text. */
function words(node) {
  const said = []
  const walk = (n) => {
    if (n === null || n === undefined || n === false || n === true) return
    if (Array.isArray(n)) return n.forEach(walk)
    if (typeof n !== 'object') return
    if (typeof n.type === 'function') return walk(n.type(n.props))
    const kids = [].concat(n.props.children ?? []).flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false && k !== true)
    if (kids.length > 0 && kids.every((k) => typeof k === 'string' || typeof k === 'number')) {
      const text = kids.join('')
      if (text.trim() !== '') said.push(text)
      return
    }
    kids.forEach(walk)
  }
  walk(node)
  return said
}
const noop = () => undefined

// node watch.mjs --write: app/emoji-order.json, the pictographs past U+1F000
// in the order localeCompare (ICU) puts them, for sandboxDevicesOf's sort.
if (process.argv.includes('--write')) {
  const { writeFileSync } = await import('node:fs')
  const order = []
  for (let cp = 0x1f000; cp <= 0x1faff; cp++) if (/\p{So}/u.test(String.fromCodePoint(cp))) order.push(cp)
  order.sort((a, b) => String.fromCodePoint(a).localeCompare(String.fromCodePoint(b)) || a - b)
  const target = fileURLToPath(new URL('../../app/emoji-order.json', import.meta.url))
  // [codePoint, rank]: two ICU calls equal share a rank.
  let rank = 0
  const pairs = order.map((cp, i) => {
    if (i > 0 && String.fromCodePoint(order[i - 1]).localeCompare(String.fromCodePoint(cp)) !== 0) rank = i
    return [cp, rank]
  })
  writeFileSync(target, JSON.stringify(pairs) + '\n')
  console.log('wrote', target, order.length)
  process.exit(0)
}

const fns = {
  inviteRefusal: (reason, message, platform) => v.inviteRefusal(reason, message ?? undefined, platform ?? undefined),
  watchClaimed: (state, seen, expiresAt, now) => v.watchClaimed(state, seen, expiresAt, now),
  spacedCode: (code) => v.spacedCode(code),
  typedAddress: (bases) => v.typedAddress(bases),
  timeLeft: (expiresAt, now) => v.timeLeft(expiresAt, now),
  machineCopy: (s, p) => v.machineCopy(s, p ?? undefined),
  sandboxDevicesOf: (machines) => v.sandboxDevicesOf(machines),
  shareHead: (name) => v.SHARE_COPY.head(name).toUpperCase(),
  shareShared: (dir, files, skipped) => v.SHARE_COPY.shared(dir, files, skipped),
  shareCopy: () => Object.fromEntries(Object.entries(v.SHARE_COPY).filter(([, s]) => typeof s === 'string')),
  refusalOf: (answer) => v.refusalOf(answer),
  // SandboxShareSheet · share: the options, as the sheet writes them.
  shareOptions: (task, replace) => ({ ...(task.trim() ? { task: task.trim() } : {}), ...(replace ? { replace: true } : {}) }),
  count: (value, sign) => count(value, sign),
  applyWords: (result) => applyWords(result),
  answerFailed: (answer, said) => v.answerFailed(answer, said),
  upper: (s) => s.toUpperCase(),
  peerSheet: (peer, failed) => words(v.SealPeerSheet({ peer: peer ?? undefined, failed, busy: false, onAnswer: noop, onDismiss: noop })),
  watchSealWords: (pending, note) => words(v.WatchSealWordsView({ pending, busy: false, note, onSame: noop, onNotSame: noop })),
  sealedOnlyRow: (on) => words(v.SealedOnlyRowView({ on, onToggle: noop })),
  changesBody: (review) => words(v.ChangesBody({ review })),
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
