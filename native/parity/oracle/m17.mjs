// M17's pure logic as the oracle for app/m17_*.go: zoom/remote-machine.ts,
// shared/turn-failure.ts, shared/first-run-copy.ts REFUSED_COPY,
// zoom/hitl-artifacts.ts, zoom/bar-seen.ts, zoom/bar-inbox.ts · sinceWord,
// zoom/bar-reach.ts · badgeOf, zoom/remote-hitl.ts · machineMark,
// zoom/machine-trust.ts, zoom/bar-pick/BarCards · barCardSpot.
// stdin: one JSON {fn, ...} per line; stdout: one JSON answer per line.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const entry = `
export { parseRemoteCards, sendRefusal, menuCall, replyCall, stopCall, trustCall, launchCheckRoute, launchFailureOf, remoteAgentView, answered } from './src/renderer/src/zoom/remote-machine.ts'
export { turnFailure, refusalKind } from './src/shared/turn-failure.ts'
export { REFUSED_COPY } from './src/shared/first-run-copy.ts'
export { asLogEvent, foldArtifacts, artifactInbox, EMPTY_ARTIFACTS, ARTIFACT_TYPES, ENDING_TYPES } from './src/renderer/src/zoom/hitl-artifacts.ts'
export { withCutoff, EMPTY_BOOK } from './src/renderer/src/zoom/bar-seen.ts'
export { asHitlMark, rowOfMark, markOfRow, foldHitlBook, itemSeenAt, itemSnoozed, agentHeld, nextSnoozeEnd, EMPTY_HITL_BOOK, HITL_BOOK_TYPES, SNOOZE_MS, MARKS_MAX } from './src/shared/hitl-book.ts'
export { HITL_EVENTS_ROUTE, remoteMachineCall } from './src/shared/remote-machine-calls.ts'
export { sinceWord, groupSize } from './src/renderer/src/zoom/bar-inbox.ts'
export { badgeOf } from './src/renderer/src/zoom/bar-reach.ts'
export { machineMark, remoteAgentLabel, remoteItemLabel, oneOrder, remoteKey } from './src/renderer/src/zoom/remote-hitl.ts'
export { blockedByTrust, machineTrustLine, TRUST_BUTTON } from './src/renderer/src/zoom/machine-trust.ts'
export { barCardSpot } from './src/renderer/src/zoom/BarCards.tsx'
export { buildAttachmentPaste, shellQuotePath } from './src/shared/attach.ts'
export { canonicalExternalUrl, externalOpenMode } from './src/shared/external-url.ts'
export { createVersionWatch } from './src/renderer/src/console/console-version.ts'
export { keyGesture } from './src/renderer/src/touch-key-gesture.ts'
export { watchBuild } from './src/renderer/src/build-watch.ts'
export { withCover } from './src/renderer/src/fullscreen.ts'
export { fitFontSize, shrunkFontSize, cursorScrollTop } from './src/renderer/src/routing/screen-fit.ts'
export { pushSupport, isIos, pushLabel, keyBytes, pushWords, pushRowLine, routeOfOpenMessage, takePendingOpen } from './src/renderer/src/console/console-push.ts'
export { passcodeView, firstPasswordView } from './src/renderer/src/account/provider-store.ts'
export { PROVIDER_LABEL } from './src/shared/oauth.ts'
`
await build({
  absWorkingDir: repo,
  stdin: { contents: entry, resolveDir: repo, loader: 'ts' },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: `${repo}native/parity/out/m17-oracle.mjs`,
  logLevel: 'error',
  jsx: 'automatic',
  jsxImportSource: 'react',
  loader: { '.css': 'empty', '.png': 'dataurl', '.svg': 'dataurl' }
})
const m = await import(`file://${repo}native/parity/out/m17-oracle.mjs`)

const mapOf = (obj) => new Map(Object.entries(obj ?? {}))
const stateIn = (s) => ({ entries: mapOf(s.entries), gone: mapOf(s.gone), ready: s.ready === true })
const stateOut = (s) => ({
  entries: Object.fromEntries([...s.entries].sort(([a], [b]) => (a < b ? -1 : 1))),
  gone: Object.fromEntries([...s.gone].sort(([a], [b]) => (a < b ? -1 : 1))),
  ready: s.ready === true
})

// The HITL book in and out as [key, value] pairs in its Maps' order (the order the trim forgets by).
const hitlIn = (b) => ({ items: new Map(b.items), waits: new Map(b.waits), snoozes: new Map(b.snoozes) })
const hitlOut = (b) => ({ items: [...b.items], waits: [...b.waits], snoozes: [...b.snoozes] })
const finite = (v) => (Number.isFinite(v) ? v : null)

const FNS = {
  parseRemoteCards: (q) => m.parseRemoteCards(q.body),
  sendRefusal: (q) => m.sendRefusal(q.answer, q.machine),
  turnFailure: (q) => m.turnFailure(q.turn),
  refusalKind: (q) => m.refusalKind(q.raw),
  refusedCopy: () => m.REFUSED_COPY,
  launchFailureOf: (q) => m.launchFailureOf(q.body),
  replyCall: (q) => m.replyCall(q.card, q.words),
  menuCall: (q) => m.menuCall(q.card, q.choice, q.act),
  stopCall: (q) => m.stopCall(q.card),
  trustCall: (q) => m.trustCall(q.card),
  launchCheckRoute: (q) => m.launchCheckRoute(q.id),
  answered: (q) => m.answered({ status: q.status, body: null }),
  asLogEvent: (q) => m.asLogEvent(q.raw),
  foldArtifacts: (q) => stateOut(m.foldArtifacts(stateIn(q.state), q.events)),
  withCutoff: (q) => m.withCutoff(q.book, q.at),
  artifactInbox: (q) =>
    m.artifactInbox(
      Object.values(q.entries),
      { cutoff: q.cutoff, book: hitlIn(q.book) },
      { workspaces: new Map(q.workspaces.map((w) => [w.id, { name: w.name, icon: w.icon ?? null, ...(w.served === true ? { served: true } : {}) }])), here: q.here, onCanvas: (id) => (q.canvas ?? []).includes(id) },
      q.now
    ),
  hitlConsts: () => ({ types: m.HITL_BOOK_TYPES, snoozeMs: m.SNOOZE_MS, marksMax: m.MARKS_MAX, route: m.HITL_EVENTS_ROUTE }),
  remoteCallAllowed: (q) => m.remoteMachineCall(q.method, q.route) !== null,
  asHitlMark: (q) => m.asHitlMark(q.raw),
  rowOfMark: (q) => m.rowOfMark(q.mark),
  markOfRow: (q) => m.markOfRow(q.row),
  foldHitlBook: (q) => hitlOut(m.foldHitlBook(hitlIn(q.book), q.rows)),
  itemSeenAt: (q) => finite(m.itemSeenAt(hitlIn(q.book), q.id)),
  itemSnoozed: (q) => m.itemSnoozed(hitlIn(q.book), q.id, q.at, q.now),
  agentHeld: (q) => m.agentHeld(hitlIn(q.book), q.agent, q.now),
  nextSnoozeEnd: (q) => m.nextSnoozeEnd(hitlIn(q.book), q.now),
  sinceWord: (q) => m.sinceWord(q.at, q.now),
  groupSize: (q) => m.groupSize(q.narrow),
  badgeOf: (q) => m.badgeOf(q.ws),
  machineMark: (q) => m.machineMark(q.name),
  remoteKey: (q) => m.remoteKey(q.machine, q.id),
  remoteAgentLabel: (q) => m.remoteAgentLabel(q.entry),
  remoteItemLabel: (q) => m.remoteItemLabel(q.entry),
  oneOrder: (q) => m.oneOrder(q.entries).map((e) => e.key),
  blockedByTrust: (q) => m.blockedByTrust(q.machines),
  machineTrustLine: (q) => m.machineTrustLine(q.state, q.blocked, q.platform),
  barCardSpot: (q) => m.barCardSpot(q.face, q.card, q.viewportWidth, q.floor, q.ceiling),
  remoteAgentView: (q) => m.remoteAgentView(q.card),
  buildAttachmentPaste: (q) => m.buildAttachmentPaste(q.paths),
  shellQuotePath: (q) => m.shellQuotePath(q.path),
  canonicalExternalUrl: (q) => m.canonicalExternalUrl(q.url),
  externalOpenMode: (q) => m.externalOpenMode(q.bridge, q.url),
  pushSupport: (q) => m.pushSupport(q.env),
  isIos: (q) => m.isIos(q.ua, q.points),
  pushLabel: (q) => m.pushLabel(q.ua, q.points),
  keyBytes: (q) => m.keyBytes(q.key),
  pushWords: (q) => m.pushWords(q.state),
  withCover: (q) => m.withCover(q.content),
  // A run of builds said and sights of the page: how many reloads each sight makes.
  watchBuild: (q) => {
    let onBuild = () => undefined
    let onSight = () => undefined
    let reloads = 0
    m.watchBuild({ onBuild: (cb) => { onBuild = cb; return () => undefined }, reload: () => { reloads += 1 }, onVisibility: (cb) => { onSight = cb; return () => undefined } })
    return q.events.map((e) => { if ('build' in e) onBuild(e.build); else onSight(); return reloads })
  },
  // A run of the key row's gesture from rest: each step's result.
  keyGesture: (q) => { let state = { kind: 'idle' }; return q.events.map((e) => { const r = m.keyGesture(state, e); state = r.state; return r }) },
  // A throw is nothing landing (the page's listener would just stop): null, as the Go side answers.
  openMessage: (q) => { try { return m.routeOfOpenMessage(JSON.parse(q.data)) } catch { return null } },
  pendingOpen: async (q) => {
    let deleted = false
    const store = { open: async () => ({ match: async () => ({ json: async () => JSON.parse(q.note) }), delete: async () => { deleted = true; return true } }) }
    return { route: await m.takePendingOpen(store, q.now), deleted }
  },
  pushRowLine: (q) => m.pushRowLine(q.row),
  passcodeView: (q) => m.passcodeView(q.next, q.confirm).canGo,
  firstPasswordView: (q) => m.firstPasswordView(q.next, q.confirm).canGo,
  providerLabel: () => m.PROVIDER_LABEL,
  fitFontSize: (q) => m.fitFontSize(q.input),
  shrunkFontSize: (q) => m.shrunkFontSize(q.input),
  cursorScrollTop: (q) => m.cursorScrollTop(q.input),
  // console-version.ts through its own state machine: is there a newer build than this page's.
  newerCheck: async (q) => {
    const watch = m.createVersionWatch({
      own: q.own === '' ? null : q.own,
      fetchVersion: async () => (q.served === '' ? null : { build: q.served }),
      registration: async () => null,
      controlled: () => false,
      onControllerChange: () => undefined,
      reload: () => undefined,
      wait: async () => undefined
    })
    await watch.check()
    return watch.get()
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const q = JSON.parse(line)
  const fn = FNS[q.fn]
  if (!fn) {
    process.stdout.write(JSON.stringify({ error: `no such fn ${q.fn}` }) + '\n')
    continue
  }
  let out
  try {
    out = { ok: await fn(q) }
  } catch (e) {
    out = { error: String(e && e.message) }
  }
  process.stdout.write(JSON.stringify(out) + '\n')
}
