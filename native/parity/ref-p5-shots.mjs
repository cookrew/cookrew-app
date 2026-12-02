import { readFileSync } from 'node:fs'
// The shots ref-p5.mjs takes: the routing sheets and the first run's own
// screens. Each one's data is what its parity test (native/app/p5_parity_test.go)
// hands the Go side: change them together.
//
// steps: ['run', js] (async; `api` = the page's api, `mod(rel)` imports a renderer module) |
//        ['click', css, text?] | ['key', name] | ['wait', ms] | ['scroll', css, top]
// rects: the selectors whose boxes are dumped to parity/out/p5-<name>-rects.json

const agentRows = `[
  { id: 'claude', name: 'Claude Code', bin: 'claude', version: '2.0.14', installed: true, signedIn: true, inDock: true,
    command: 'claude --permission-mode bypassPermissions', note: null, installLine: 'npm i -g @anthropic-ai/claude-code', loginLine: 'claude /login', magpieAgent: 'claude' },
  { id: 'codex', name: 'Codex', bin: 'codex', version: null, installed: false, signedIn: null, inDock: false,
    command: 'codex', note: 'Not on this computer yet.', installLine: 'npm i -g @openai/codex', loginLine: null, magpieAgent: 'codex' },
  { id: 'pi', name: 'Pi', bin: 'pi', version: '0.31.0', installed: true, signedIn: false, inDock: false,
    command: 'pi', note: null, installLine: '', loginLine: 'pi login', magpieAgent: null }
]`

// The account's computers (shared/zoom-fleet): this one, another, and a sandbox on it.
const machines = `[
  { id: 'desk-1', name: 'Studio Mac', current: true, online: true, sandbox: null, workspaces: [{ id: 'w1', name: 'Release Room' }, { id: 'w2', name: 'Docs Site' }] },
  { id: 'desk-2', name: 'Denis’s MacBook', current: false, online: true, sandbox: null, workspaces: [{ id: 'w3', name: 'Site' }] },
  { id: 'sb-1', name: 'review', current: false, online: false, sandbox: { by: 'desk-2' }, workspaces: [] }
]`
const remote = `{ list: { desktops: [{ id: 'desk-2', name: 'Denis’s MacBook', providerId: null }] }, busy: [], problems: {} }`

const launchPatch = `
  api.zoomFleetMachines = async () => ({ ok: true, machines: ${machines} })
  api.magpieRemoteList = async () => ({ ok: true, value: ${remote} })
  api.serverMachines = async () => ({ ok: true, machines: ${machines} })
`

// The header's ⋯ menu: Routing has its own row, the rest are .cr-more-item.
const more = (sel, label) => [
  ['click', '.cr-more-btn'],
  ['wait', 500],
  ['click', sel, label]
]

// P1's Activity shot: a fixed event log, so both sides read the same timestamps.
const p1Events = JSON.stringify(JSON.parse(readFileSync(new URL('./ref-fixture/p1-events.json', import.meta.url), 'utf8')))

// The watch pairing sheet's bridge (WatchPairSheet.tsx): a Mac with a password account,
// a frozen clock, a code with five minutes left, and a watch whose six words wait.
// p5_watch_parity_test.go hands the Go side the same answers.
export const WATCH_NOW = 1790000000000
const watchEarly = (account, arrived) => `
  { const now = ${WATCH_NOW}; Date.now = () => now }
  window.__refPatch = (api) => {
    let asked = 0
    api.watchState = async () => ({ paired: false, pending: null, account: '${account}', sealed: true, claims: ${arrived ? '(asked++ > 0 ? 1 : 0)' : '0'}, platform: 'darwin' })
    api.watchCode = async () => ({ code: '482915', expiresAt: ${WATCH_NOW} + 300000, claims: 0, bases: [{ kind: 'lan', url: 'http://192.168.1.20:8639' }] })
    api.watchInvite = async () => ({ ok: true, code: 'KQ7M-2XPD', expiresAt: ${WATCH_NOW} + 300000, claims: 0 })
    api.watchSealPending = async () => [{ deviceId: 'w1', x: 'x1', words: ['amber', 'canyon', 'lantern', 'meadow', 'quartz', 'harbor'] }]
    api.watchForget = async () => true
  }`
// Another of the account's computers waiting for its words (SealPeerWords.tsx); NOT THE SAME
// answered false is the block written only in part. p5_watch_parity_test.go sets the same peer.
const peerEarly = `window.__refPatch = (api) => {
  api.sealPeersWaiting = async () => [{ deviceId: 'd7f3a9c2e41b', mine: ['copper', 'willow', 'saddle', 'orbit', 'thistle', 'gravel'], theirs: ['falcon', 'ember', 'nectar', 'lagoon', 'pewter', 'meadow'] }]
  api.sealPeerAnswer = async () => false
}`
// The ⋯ rows the bridge has to back (UpdateRow, WatchPairRow, TelemetryRow, SealedOnlyRow): an update
// found, the check on, a watch paired, sealed only off; over the devices stop as ref-shell.mjs shoots d-more.
const moreEarly = `window.__refPatch = (api) => {
  api.updateStatus = async () => ({ on: true, auto: false, install: 'page', available: { version: '0.7.0', url: 'https://github.com/cookrew/cookrew-app/releases/tag/v0.7.0' } })
  api.onUpdateStatus = () => () => undefined
  api.sealedOnly = async () => false
  api.setSealedOnly = async (on) => on
  api.watchState = async () => ({ paired: true, pending: null, account: 'password', sealed: true, claims: 1, platform: 'darwin' })
  api.watchCode = async () => ({ code: '482915', expiresAt: Date.now() + 300000, claims: 1, bases: [] })
  api.watchForget = async () => true
}`
// ONE PAIR CODE (new-thing/NewDeviceSheet.tsx · PairCodePane.tsx): the devices stop signed in, the bridge
// offering cloud sandboxes (so the New device dialog is there, as ref-p8.mjs gives it), the clock frozen, and
// the pair channels answered as p5_pair_parity_test.go answers them.
const pairEarly = ({ account = 'passwordless', waiting = null, answer = null, joins = false, claims = false } = {}) => `
  { const now = ${WATCH_NOW}; Date.now = () => now }
  window.__refPatch = (api) => {
    const ok = (value) => async () => ({ ok: true, value })
    api.cloudSandboxProviders = ok([])
    api.cloudSandboxOrders = ok([])
    api.cloudSandboxOrder = async () => ({ ok: false, why: 'not here' })
    api.cloudSandboxEnd = ok(null)
    const expiresAt = ${WATCH_NOW} + 300000
    let watchAsked = 0, profileAsked = 0
    api.watchState = async () => ({ paired: false, pending: null, account: '${account}', sealed: true, claims: ${claims ? '(watchAsked++ > 1 ? 1 : 0)' : '0'}, platform: 'darwin' })
    api.watchCode = async () => ({ code: '482915', expiresAt, claims: 0, bases: [] })
    api.watchInvite = async () => ({ ok: true, code: 'wq7m2xpd', expiresAt, claims: 0 })
    api.watchSealPending = async () => []
    api.accountJoinCode = async () => ({ ok: true, value: { code: 'KQ7M2XPD', expiresAt, url: 'https://cookrew.dev/j' } })
    api.phonePairInvite = async () => ({ ok: true, code: 'PH4N-3C0D', expiresAt, url: 'https://console.cookrew.dev/pair' })
    api.phonePairWaiting = async () => (${JSON.stringify(waiting)})
    api.phonePairAnswer = async () => (${JSON.stringify(answer)})
    api.phonePairClear = async () => undefined
    const desk = (id, name) => ({ id, kind: 'desktop', name, addedAt: 0, lastSeenAt: 0, current: id === 'd1' })
    api.accountProfile = async () => ({ ok: true, value: { username: 'fixture', devices: ${joins ? '(profileAsked++ > 0 ? [desk("d1", "Studio Mac"), desk("d2", "Denis’s MacBook")] : [desk("d1", "Studio Mac")])' : '[desk("d1", "Studio Mac")]'} } })
  }`
const openNewDevice = [['click', 'button[aria-label="devices"]'], ['wait', 5000], ['click', '.cr-device-tile-add'], ['wait', 900]]
const pick = (tile) => [['click', '.cr-ws-template-item', tile], ['wait', 500]]
const mint = [['click', '.cr-ws-create', 'SHOW A PAIR CODE'], ['wait', 1200]]
const pairShot = (early, steps) => ({ q: '?scene=signed-in', early, steps: [...openNewDevice, ...steps], rects: 'dialog, dialog *' })
const phoneRow = { deviceId: 'p9', name: 'Pixel 9', words: ['amber', 'canyon', 'lantern', 'meadow', 'quartz', 'harbor'] }

const openWatch = [['click', '.cr-more-btn'], ['wait', 500], ['click', '.cr-more-item', 'Apple Watch'], ['wait', 900]]

export const shots = {
  // The routing panel's agents page (routing/AgentsSheet.tsx).
  agents: {
    steps: [['run', `api.agentsPage = async () => ${agentRows}`], ...more('.cr-routing-entry'), ['wait', 900], ['click', 'button', 'Agents'], ['wait', 900]],
    rects: '.cr-routing-panel, .cr-routing-panel *'
  },
  // Launch settings with the account's computers (routing/SheetDevices.tsx).
  launch: {
    h: 1560,
    steps: [['run', launchPatch], ...more('.cr-more-item', 'Launch settings'), ['wait', 1500]],
    rects: '.ls-sheet, .ls-sheet *'
  },
  // Magpie's sheet (routing/MagpieSheet.tsx) on a bridge with no page for it.
  magpie: {
    steps: [['run', `(await mod('routing/magpie-sheet-store.ts')).magpieSheet.show()`], ['wait', 900]],
    rects: '.cr-magpie-sheet, .cr-magpie-sheet *'
  },
  // The first run's tool check, at its full height (first-run/Preflight.tsx).
  preflight: {
    q: '?fresh=gaps',
    h: 1900,
    steps: [['click', '.zv-door.agents'], ['wait', 2500]],
    rects: '.fr-stage, .fr-stage *'
  },
  // The account's ways in at its foot (first-run/AccountWays.tsx; P1's, measured by p1_parity_test.go).
  ways: {
    q: '?fresh=gaps',
    h: 1900,
    steps: [['click', '.zv-door.agents'], ['wait', 2500]],
    rects: '.fr-accounts, .fr-accounts *'
  },
  // The launch nudge over the canvas (first-run/AccountNudge.tsx; P1's): its view, mounted where App
  // mounts it — in .cr-app, beside .zv-root, the ink tokens on .fr-nudge itself (zoom.css).
  acctnudge: {
    steps: [['run', `const React = (await import('/@id/react')).default; const rd = await import('/@id/react-dom/client'); const createRoot = rd.createRoot ?? rd.default.createRoot; const m = await mod('first-run/AccountNudge.tsx'); const el = document.createElement('div'); document.querySelector('.cr-app').appendChild(el); createRoot(el).render(React.createElement(m.AccountNudgeView, { onOpen() {}, onLater() {} }))`], ['wait', 1200]],
    rects: '.fr-nudge, .fr-nudge *'
  },
  // The two hint cards after the first turns (first-run/FirstRunHints.tsx · HintCard), mounted in .cr-app as App mounts them.
  'hint-phone': { steps: [['run', `const React = (await import('/@id/react')).default; const rd = await import('/@id/react-dom/client'); const createRoot = rd.createRoot ?? rd.default.createRoot; const m = await mod('first-run/FirstRunHints.tsx'); const el = document.createElement('div'); document.querySelector('.cr-app').appendChild(el); createRoot(el).render(React.createElement(m.HintCard, { kind: 'phone', onGo() {}, onClose() {} }))`], ['wait', 900]], rects: '.fr-hint, .fr-hint *' },
  'hint-second': { steps: [['run', `const React = (await import('/@id/react')).default; const rd = await import('/@id/react-dom/client'); const createRoot = rd.createRoot ?? rd.default.createRoot; const m = await mod('first-run/FirstRunHints.tsx'); const el = document.createElement('div'); document.querySelector('.cr-app').appendChild(el); createRoot(el).render(React.createElement(m.HintCard, { kind: 'second', onGo() {}, onClose() {} }))`], ['wait', 900]], rects: '.fr-hint, .fr-hint *' },
  // Two account events, one plain and one a consequence (account/AccountToasts.tsx; P1's): a second
  // AccountToasts on the page's own React, its events fired by hand.
  toasts: {
    steps: [['run', `const res = performance.getEntriesByType('resource').map((e) => e.name); const pick = (part) => res.find((n) => n.includes(part)); const React = (await import(pick('/deps/react.js'))).default; const rd = await import(pick('/deps/react-dom_client.js')); const createRoot = rd.createRoot ?? rd.default.createRoot; let fire = null; api.onAccountEvent = (cb) => { fire = cb; return () => {} }; const m = await mod('account/AccountToasts.tsx'); const el = document.createElement('div'); document.body.appendChild(el); createRoot(el).render(React.createElement(m.AccountToasts)); await new Promise((r) => setTimeout(r, 400)); fire({ kind: 'joined', sentence: 'Fixture phone joined your account.' }); await new Promise((r) => setTimeout(r, 100)); fire({ kind: 'revoked', sentence: 'Old laptop was signed out of your account. It can no longer reach this Mac.' })`], ['wait', 900]],
    rects: '.cr-acct-toasts, .cr-acct-toasts *'
  },
  // The pairing gate over everything (ReauthOverlay.tsx; P1's): the server said none.
  reauth: {
    steps: [['run', `const g = await mod('auth-gate.ts'); g.authStore().report(new g.AuthError('Unauthorized', 'none'))`], ['wait', 1800]],
    rects: '.cr-reauth, .cr-reauth *'
  },
  // The pairing gate over everything (ReauthOverlay.tsx; P1's): the server said read-only.
  reauthro: {
    steps: [['run', `const g = await mod('auth-gate.ts'); g.authStore().report(new g.AuthError('Unauthorized', 'read-only'))`], ['wait', 1800]],
    rects: '.cr-reauth, .cr-reauth *'
  },
  // ⋯ → Activity on a bridge with the event log (MetricsPanel.tsx; P1's), range ALL.
  activity: {
    steps: [
      ['run', `api.onEvent = () => () => {}; api.queryEvents = async () => ${p1Events}`],
      ['click', '.cr-more-btn'], ['wait', 900], ['click', '.cr-more-item', 'Activity'], ['wait', 1500],
      ['click', '.metrics-seg .cr-chip', 'ALL'], ['wait', 1500]
    ],
    rects: '.metrics-panel, .metrics-panel *'
  },
  // + New workspace outside the wall: the host's own solo sheet round WorkspaceCreateSheet (WorkspaceWallHost.tsx; P1's).
  wsnew: {
    steps: [['click', 'button', 'New workspace'], ['wait', 1500]],
    rects: '.cr-wsw-solo, .cr-wsw-solo *'
  },
  // The account's way in on the pairing gate (ReauthAccountEntry.tsx; P1's): ReauthOverlay's card as it
  // leads with the account, the entry on deps that land in the password phase.
  reauthenter: {
    steps: [['run', `const res = performance.getEntriesByType('resource').map((e) => e.name); const pick = (part) => res.find((n) => n.includes(part)); const React = (await import(pick('/deps/react.js'))).default; const rd = await import(pick('/deps/react-dom_client.js')); const createRoot = rd.createRoot ?? rd.default.createRoot; const m = await mod('ReauthAccountEntry.tsx'); const g = await mod('auth-gate.ts'); const h = React.createElement; const deps = { machine: { get: async () => ({ status: 500, body: null }), post: async () => ({ status: 500, body: null }) }, registry: { get: async () => ({ status: 500, body: null }), post: async () => ({ status: 200, body: { methods: { password: true, passkey: false }, passkey: null, needsPassword: false } }) }, device: async () => ({ id: 'dev-1', jwk: {}, name: 'Fixture phone', sign: async () => new Uint8Array(64) }), passkey: null, grants: { read: () => null, write: () => {}, clear: () => {} } }; const offer = { offered: true, desktopId: 'desk-1', platform: 'darwin' }; const el = document.createElement('div'); document.body.appendChild(el); createRoot(el).render(h('div', { className: 'cr-reauth' }, h('div', { className: 'cr-reauth-card' }, h('h2', { className: 'cr-reauth-title' }, g.REAUTH_COPY.title), h(m.ReauthAccountEntry, { offer, deps, handle: null, onEntered: async () => false }), h('details', { className: 'cr-reauth-fold' }, h('summary', null, g.REAUTH_COPY.enterToken)))))`], ['wait', 1500]],
    rects: '.cr-reauth, .cr-reauth *'
  },
  // Remove… on the wall (WorkspaceRemoveSheet.tsx; P1's): its .cr-wsw-sheet on a plan with agents, a note,
  // a browser, a kept folder and a worktree that may go.
  wsremove: {
    steps: [['run', `const res = performance.getEntriesByType('resource').map((e) => e.name); const pick = (part) => res.find((n) => n.includes(part)); const React = (await import(pick('/deps/react.js'))).default; const rd = await import(pick('/deps/react-dom_client.js')); const createRoot = rd.createRoot ?? rd.default.createRoot; const m = await mod('WorkspaceRemoveSheet.tsx'); const h = React.createElement; const el = document.createElement('div'); document.body.appendChild(el); createRoot(el).render(h('div', { className: 'cr-wsw-solo' }, h('div', { className: 'cr-wsw-sheet' }, h(m.WorkspaceRemoveSheet, { plan: { id: 'w-docs', name: 'Docs Site', stops: ['Planner', 'Scout'], notes: 1, browsers: 1, keeps: ['~/docs', '~/wt/docs-review'], forks: [{ worktree: '~/wt/docs-review', branch: 'review/docs', removable: true }] }, onConfirm: async () => {}, onCancel() {} }))))`], ['wait', 1200]],
    rects: '.cr-wsw-solo .cr-ws-new, .cr-wsw-solo .cr-ws-new *'
  },
  // A browser in full (Dock.tsx; P1's): the prompt face pressed, and the dock stays away (browserFor).
  dockbrowser: {
    steps: [['click', 'button[aria-label="artifacts"]'], ['wait', 2000], ['point', '.zv-th.browser', 'notes.example'], ['wait', 2500],
      ['wait', 600]],
    rects: '.cr-dock, .cr-dock *'
  },
  // An agent's full view dragged 400 to the left by its head (stage/DeckParts.tsx · DeckPreview; P1's):
  // the next card's preview sliding in beside it, the press held.
  deckdrag: {
    steps: [['click', 'button[aria-label="agents"]'], ['wait', 1500], ['click', '.zv-av', 'Reviewer'], ['wait', 1000], ['click', 'button[aria-label="Open Reviewer in full"]'], ['wait', 1800],
      ['run', `document.getAnimations().filter((a) => /ink-blink|ink-lap/.test(a.animationName)).forEach((a) => { a.pause(); a.currentTime = 0 })`],
      ['hold-drag', '.cr-deck-sheet:not(.cr-deck-preview) .zv-fv-head', -400], ['wait', 300]],
    rects: '.cr-deck-sheet, .cr-deck-preview *'
  },
  // The own-endpoint rows inside it (first-run/AccessRows.tsx).
  access: {
    q: '?fresh=gaps',
    h: 1900,
    steps: [['click', '.zv-door.agents'], ['wait', 2500]],
    rects: '.fr-access, .fr-access *'
  },
  // Your computers' four steps under the account ways (routing/DevicesGuide.tsx): signed in,
  // one other computer, nobody's Magpie in use yet (ref-fixture/p5-guide.json).
  guide: {
    q: '?fresh=gaps&guide=1',
    h: 2400,
    steps: [['click', '.zv-door.agents'], ['wait', 2500]],
    rects: '.cr-devices, .cr-devices *'
  },
  'peer-words': { early: peerEarly, steps: [['wait', 1200]], rects: '[role=dialog] .gs-sheet, [role=dialog] .gs-sheet *' },
  'peer-failed': { early: peerEarly, steps: [['wait', 1200], ['click', '.gs-ghost', 'NOT THE SAME'], ['wait', 900]], rects: '[role=alertdialog] .gs-sheet, [role=alertdialog] .gs-sheet *' },
  'more-rows': { early: moreEarly, h: 1100, steps: [['click', 'button[aria-label="devices"]'], ['wait', 1500], ['click', '.cr-more-btn'], ['wait', 900]], rects: '.cr-more-menu, .cr-more-item, .cr-more-item *' },
  'pair-ask': pairShot(pairEarly({ account: 'password' }), pick('A phone')),
  'pair-computer': pairShot(pairEarly(), [...pick('A computer'), ...mint]),
  'pair-phone': pairShot(pairEarly(), [...pick('A phone'), ...mint]),
  'pair-watch': pairShot(pairEarly(), [...pick('A watch'), ...mint]),
  'pair-words': pairShot(pairEarly({ waiting: phoneRow }), [...pick('A phone'), ...mint, ['wait', 2500]]),
  'pair-joined': pairShot(pairEarly({ joins: true }), [...pick('A computer'), ...mint, ['wait', 3500]]),
  'pair-stranger': pairShot(pairEarly({ waiting: phoneRow, answer: { ok: false, joined: 'Pixel 9' } }), [...pick('A phone'), ...mint, ['wait', 2500], ['click', '.cr-ws-cancel', 'NOT THE SAME'], ['wait', 900]]),
  'watch-ask': { early: watchEarly('password', false), steps: openWatch, rects: '[role=dialog] .gs-sheet, [role=dialog] .gs-sheet *' },
  'watch-code': { early: watchEarly('passwordless', false), steps: [...openWatch, ['click', '.gs-primary', 'GET A CODE'], ['wait', 900]], rects: '[role=dialog] .gs-sheet, [role=dialog] .gs-sheet *' },
  'watch-digits': { early: watchEarly('password', false), steps: [...openWatch, ['click', '.gs-ghost', 'USE SIX DIGITS'], ['wait', 900]], rects: '[role=dialog] .gs-sheet, [role=dialog] .gs-sheet *' },
  'watch-done': { early: watchEarly('passwordless', true), steps: [...openWatch, ['click', '.gs-primary', 'GET A CODE'], ['wait', 4000]], rects: '[role=dialog] .gs-sheet, [role=dialog] .gs-sheet *' },
  // The Setup line's live screen, after a press that starts one (routing/SetupScreen.tsx).
  setup: {
    q: '?fresh=gaps',
    h: 1900,
    steps: [['click', '.zv-door.agents'], ['wait', 2500], ['click', '.fr-row .fr-fix', 'Install'], ['wait', 2500]],
    rects: '.fr-setup, .fr-setup *'
  }
}
