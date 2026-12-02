// The remote desk's words and models (renderer/src/use/, shared/remote-access.ts,
// shared/unlock-grant.ts, RemoteKeyBar.tsx) as the oracle for app/use_*.go and
// app/unlock_*.go. stdin: {fn, args} per line; stdout: {out} per line.
// Views are rendered with react-dom/server and answered as their text nodes.
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { webcrypto } from 'node:crypto'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const use = './src/renderer/src/use'
const entry = `
export * from './src/shared/remote-access.ts'
export { machineCopy } from './src/shared/machine-words.ts'
export { coverState, frameIsStale, RemotePanel, RemoteBarView, RemoteConfirmView, RemoteHostBannerView } from '${use}/RemotePanel.tsx'
export { deviceLine, remoteBarControl, goneOffered, GoneOfferView } from '${use}/UseOverlay.tsx'
export { sheetBody, firstTab, autoUnlock } from '${use}/source-sheet.ts'
export { SourceSheet } from '${use}/SourceSheet.tsx'
export { remoteLayout, hitArea } from '${use}/remote-layout.ts'
export { fitContain } from './src/renderer/src/browser-frame.ts'
export { parseStreamObject } from './src/renderer/src/browser-stream.ts'
export { switchWords } from '${use}/RemoteSwitch.tsx'
export { UnlockSheetView, afterForget, rememberOffered, FORGET_NOT_TOLD } from '${use}/UnlockSheet.tsx'
export { UnlockGrantSheetView } from '${use}/UnlockGrantSheet.tsx'
export { UnlockGrantPromptView } from '${use}/UnlockGrantPrompt.tsx'
export { pollGrant } from '${use}/unlock-grant-flow.ts'
export { commitmentOf, grantDigest, wordsOfGrant, sealGrantCode, openGrantCode, b64u } from './src/shared/unlock-grant.ts'
export { decodeBase64Url, fingerprintOfDigest } from './src/shared/key-fingerprint.ts'
export { wordsOfKey } from '${use}/unlock-seal.ts'
export { connectCodeFromInput } from './src/renderer/src/auth-gate.ts'
export { RemoteKeyBar } from './src/renderer/src/RemoteKeyBar.tsx'
export { createElement } from 'react'
export { renderToStaticMarkup } from 'react-dom/server'
`
const stubs = {
  '../api': 'export const cookrew=()=>({});export const isRemoteMode=()=>false',
  '../agent-registry': 'export const useRoster=()=>[]',
  '../use-cursors': 'export const useCardCursors=()=>[]',
  'react-dom': "export const createPortal=(c)=>c;export default {createPortal:(c)=>c}",
  './keyboard-inset': 'export const keyboardInset=()=>0',
}
const stub = {
  name: 'stub',
  setup(b) {
    b.onResolve({ filter: /^(\.\.\/api|\.\.\/agent-registry|\.\.\/use-cursors|react-dom|\.\/keyboard-inset)$/ }, (a) => ({ path: a.path, namespace: 'stub' }))
    b.onResolve({ filter: /\.css$/ }, (a) => ({ path: a.path, namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: stubs[a.path] ?? '', loader: 'js' }))
  },
}
const { outputFiles: [out] } = await build({
  absWorkingDir: repo, stdin: { contents: entry, resolveDir: repo, loader: 'ts' }, bundle: true, format: 'esm',
  platform: 'node', write: false, logLevel: 'error', jsx: 'automatic', plugins: [stub],
  define: { 'process.env.NODE_ENV': '"production"' },
  // react-dom/server requires node's own modules (stream, util) at run time.
  banner: { js: `import { createRequire as __cr } from 'node:module'; const require = __cr(${JSON.stringify(repo)});` },
})
globalThis.window ??= { location: { host: 'localhost', href: 'http://localhost/' }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, addEventListener() {}, removeEventListener() {} }
globalThis.crypto ??= webcrypto
globalThis.document ??= { body: null } // RemoteKeyBar portals to it (createPortal is stubbed to its children)
const v = await import(`data:text/javascript;base64,${Buffer.from(out.contents).toString('base64')}`)

// hueOf is not exported: its own source, read out of UseOverlay.tsx.
const overlay = readFileSync(`${repo}/src/renderer/src/use/UseOverlay.tsx`, 'utf8')
const hueSrc = overlay.match(/const HUES = .*?\n/)[0] + overlay.match(/function hueOf\(id: string\): number \{[\s\S]*?\n\}/)[0].replace('(id: string): number', '(id)')
const hueOf = new Function(`${hueSrc}; return hueOf`)()

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', '#x27': "'", '#39': "'", nbsp: '\u00a0' }
// The text nodes of a rendered view, in order: adjacent expressions in one element are one node.
const texts = (el) =>
  v.renderToStaticMarkup(el).replace(/<!-- -->/g, '').split(/<[^>]*>/)
    .map((t) => t.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => entities[e] ?? (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : m)).trim())
    .filter((t) => t !== '')
const noop = () => {}
// A status as the card holds it: read off the wire by the stream's own parser.
const st = (raw) => { const m = v.parseStreamObject({ ...raw, t: 'status' }); return m && m.kind === 'status' ? m.status : null }
const view = (Comp, props) => texts(v.createElement(Comp, props))
const bytes = (b) => Buffer.from(b).toString('hex')

const fns = {
  machineCopy: (s, p) => v.machineCopy(s, p ?? undefined),
  lastSeenWords: (at, now) => v.lastSeenWords(at, now),
  restartConfirm: (b, w) => v.restartConfirm(b, w),
  remoteView: (st, w, now, reach) => v.remoteView(st, w, now, reach),
  hostWords: (view, p) => v.hostWords(view, p ?? undefined),
  parseRemoteState: (raw) => v.parseRemoteState(raw),
  parseCardControl: (raw) => v.parseCardControl(raw),
  parseStatus: (raw) => { const m = v.parseStreamObject({ ...raw, t: 'status' }); return m && m.kind === 'status' ? m.status : null },
  coverState: (status, lineLost, at) => v.coverState({ status: st(status), lineLost, lastHeardAt: at }),
  frameIsStale: (c, h, l) => v.frameIsStale({ computer: c, hasPicture: h, live: l }),
  deviceLine: (s, r) => v.deviceLine(st(s), r),
  remoteBarControl: (s) => v.remoteBarControl(st(s)),
  goneOffered: (s) => v.goneOffered(st(s)),
  sheetBody: (load, tab) => v.sheetBody(load, tab),
  firstTab: (list) => v.firstTab(list),
  autoUnlock: (load, rd, w, reach) => v.autoUnlock(load, rd, w, reach),
  remoteLayout: (view, frame, bar) => v.remoteLayout(view, frame, bar),
  hitArea: (layout, pic, pt) => v.hitArea(layout, pic, pt),
  fitContain: (a, b, c, d) => v.fitContain(a, b, c, d),
  switchWords: (p) => v.switchWords(p ?? undefined),
  hueOf: (id) => hueOf(id),
  afterForget: (t) => v.afterForget(t),
  rememberOffered: (own, shown) => v.rememberOffered(own, shown),
  pollGrantOf: async (said) => v.pollGrant({ status: async () => said }, { id: 'x', privateKey: null, macKey: '', digest: new Uint8Array(32) }).catch((e) => ({ kind: 'threw', message: String(e) })),
  commitmentOf: (k, n) => v.commitmentOf(k, n),
  grantDigest: async (r) => bytes(await v.grantDigest(r)),
  wordsOfDigest: (hex) => v.fingerprintOfDigest(Buffer.from(hex, 'hex')).words,
  wordsOfGrant: (hex) => v.wordsOfGrant(Buffer.from(hex, 'hex')),
  wordsOfKey: async (k) => v.wordsOfKey(k).catch((e) => ({ error: e.message })),
  decodeBase64Url: (s) => { const b = v.decodeBase64Url(s); return b === null ? null : bytes(b) },
  connectCodeFromInput: (s) => v.connectCodeFromInput(s),
  // A grant answer sealed by the renderer's own code, for Go to open.
  grantSeal: async (code) => {
    const mk = await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])
    const pk = await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])
    const macKey = v.b64u(await crypto.subtle.exportKey('spki', mk.publicKey))
    const phoneKey = v.b64u(await crypto.subtle.exportKey('spki', pk.publicKey))
    const digest = await v.grantDigest({ id: 'g1', macKey, macNonce: 'n1', unlockKey: 'u1', phoneKey, phoneNonce: 'n2' })
    const sealed = await v.sealGrantCode(mk.privateKey, phoneKey, digest, code)
    const d = (await crypto.subtle.exportKey('jwk', pk.privateKey)).d
    return { macKey, phoneKey, phoneD: d, digest: bytes(digest), sealed }
  },
  // Go's grant seal, opened by the renderer's own code.
  grantOpen: async (jwkD, jwkX, macKey, hex, sealed) => {
    const priv = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'X25519', d: jwkD, x: jwkX }, { name: 'X25519' }, false, ['deriveBits'])
    return v.openGrantCode(priv, macKey, Buffer.from(hex, 'hex'), sealed)
  },
  // Go's sealForMac, opened the way the Mac does (main/remote-unlock): ECDH with the
  // Mac's key, HKDF(info), AES-GCM with a zero IV.
  macPair: async () => {
    const k = await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])
    return { key: v.b64u(await crypto.subtle.exportKey('spki', k.publicKey)), jwk: await crypto.subtle.exportKey('jwk', k.privateKey) }
  },
  macOpen: async (jwk, sealed, info) => {
    const [mine, box] = sealed.split('.')
    const priv = await crypto.subtle.importKey('jwk', jwk, { name: 'X25519' }, false, ['deriveBits'])
    const pub = await crypto.subtle.importKey('spki', v.decodeBase64Url(mine), { name: 'X25519' }, false, [])
    const shared = await crypto.subtle.deriveBits({ name: 'X25519', public: pub }, priv, 256)
    const ikm = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveBits'])
    const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode(`cookrew-relay/1 body ${info}`) }, ikm, 256)
    const aes = await crypto.subtle.importKey('raw', bits, 'AES-GCM', false, ['decrypt'])
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(12), tagLength: 128 }, aes, v.decodeBase64Url(box)))
  },
  // ---- views, as text
  barView: (p) => view(v.RemoteBarView, { ...p, onTake: noop, onGive: noop, onEnd: noop, onFit: noop, onSetUpUnlock: p.setUpButton ? noop : undefined }),
  panelView: (state, where, reach, note) => view(v.RemotePanel, { state, where, reach, busy: false, note, onAct: noop }),
  confirmView: (confirm) => view(v.RemoteConfirmView, { confirm, onYes: noop, onNo: noop }),
  hostBannerView: (hv, platform) => view(v.RemoteHostBannerView, { view: hv, platform: platform ?? undefined, onStop: noop }),
  goneView: (error) => view(v.GoneOfferView, { error, busy: false, onScreen: noop, onAnother: noop }),
  sourceSheetView: (p) => view(v.SourceSheet, { ...p, onTab: noop, onPick: noop, onRefresh: noop, onAct: noop, onClose: noop }),
  unlockSheetView: (p) => view(v.UnlockSheetView, { ...p, onCode: noop, onSetUp: p.setUp ? noop : undefined, onPassword: noop, onRemember: noop, onUnlock: noop, onForget: noop, onTrustNew: noop, onClose: noop }),
  grantSheetView: (phase) => view(v.UnlockGrantSheetView, { phase, onRetry: noop, onClose: noop }),
  grantPromptView: (ask, error) => view(v.UnlockGrantPromptView, { ask, busy: false, error, onAllow: noop, onDeny: noop, onLater: noop }),
  keyBarView: (composition, typed, mode, note) => view(v.RemoteKeyBar, { composition, typed, mode, note, onPaste: noop, onCopy: noop, onSelectAll: noop, onHide: noop }),
}

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const { fn, args } = JSON.parse(line)
  let result
  try {
    result = await fns[fn](...(args ?? []))
  } catch (e) {
    result = { threw: String(e && e.message || e) }
  }
  process.stdout.write(JSON.stringify({ out: result === undefined ? null : result }) + '\n')
}
