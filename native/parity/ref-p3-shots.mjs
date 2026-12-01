// The shots ref-p3.mjs takes. Each one's data is what its parity test
// (native/app/p3_*_parity_test.go) hands the Go side: change them together.
//
// steps: ['run', js] (async, `api` = the page's api, `mod(rel)` imports a renderer module) |
//        ['click', css, text?] | ['key', name] | ['wait', ms]

const teams = `[{ name: 'Release Room', savedAt: 2000, nodeCount: 5, terminalCount: 3 }, { name: 'Docs Site', savedAt: 1000, nodeCount: 2, terminalCount: 1 }]`
const seats = `{ serving: [], held: [{ seat: { id: 's1', team: '@ada/review-desk', source: 'bought', createdAt: 5 } }, { seat: { id: 's2', team: '@kim/night-shift', source: 'granted', by: 'kim', createdAt: 4, endedAt: 9 } }] }`
const face = (access) => `{ name: 'Review Desk', serviceId: 'svc-1', slug: 'review-desk', door: 'door-1', access: '${access}', ${access === 'paid' ? "priceUsd: '2.00', paymentRails: ['stripe']," : 'paymentRails: [],'} version: 3, agents: 4 }`
const importPatch = (access) => `
  api.teamList = async () => ${teams}
  api.accountSeats = async () => ({ ok: true, value: ${seats} })
  api.serveBrowse = async () => ({ ok: false })
  api.serveInspect = async () => ({ ok: true, face: ${face(access)} });
`

const gatePay = `{ ok: true, door: 'install', phase: { kind: 'pay', rails: [{ rail: 'stripe', price: '2.00', asset: 'USD', chain: '', expiry: 0 }] }, team: '@ada/review-desk', owner: 'ada', account: 'me', seat: null }`
const toGate = (gate) => [
  ['run', importPatch('paid') + `api.serveGate = ${gate}; (await mod('import-request.ts')).requestImport('@ada/review-desk')`],
  ['wait', 600],
  ['click', '.gs-primary', 'CONTINUE'],
  ['wait', 600]
]

export const shots = {
  'import-shelves': {
    steps: [['run', importPatch('account') + `(await mod('import-request.ts')).requestImport('')`]]
  },
  'import-face': {
    steps: [['run', importPatch('account') + `(await mod('import-request.ts')).requestImport('@ada/review-desk')`], ['wait', 600]]
  },
  'gate-pay': { steps: toGate(`async () => (${gatePay})`) },
  'gate-identify': { steps: toGate('() => new Promise(() => {})') },
  'skin-sheet': {
    steps: [['click', 'button[aria-label="devices"]'], ['click', '.cr-more-btn'], ['click', '.cr-more-item', 'Skin']],
    rects: '.skin-sheet, .skin-sheet *'
  },
  'sandbox-share': {
    early: `window.__refPatch = (api) => { api.shareStart = async () => ({ ok: false, why: 'x' }); api.sharePatch = async () => ({ ok: false }); api.shareApply = async () => ({ ok: false });
        api.shareList = async () => [{ deviceId: 'box-2', slug: 'release-room', dir: '/work/release-room', sharedAt: 1, appliedAt: null }];
 }`,
    steps: [
      ['click', 'button[aria-label="devices"]'], ['click', '.cr-more-btn'], ['click', '.cr-more-item', 'Workspaces'], ['wait', 900],
      ['run', `api.zoomFleetMachines = async () => ({ ok: true, machines: [
          { id: 'me', name: 'Studio Mac', current: true, online: true, sandbox: false },
          { id: 'box-2', name: 'Night Box', current: false, online: true, sandbox: true },
          { id: 'box-1', name: 'Cloud sandbox', current: false, online: false, sandbox: true }] })`],
      ['click', '.cr-wsw-actions button', 'SANDBOX'], ['wait', 900]
    ],
    rects: '.cr-share-sheet, .cr-share-sheet *, .cr-wsw-sheet'
  },
  'sandbox-changes': {
    early: `window.__refPatch = (api) => { api.shareStart = async () => ({ ok: false, why: 'x' }); api.shareApply = async () => ({ ok: false, why: 'x' });
        api.shareList = async () => [{ deviceId: 'box-2', slug: 'release-room', dir: '/work/release-room', sharedAt: 1, appliedAt: null }];
        api.sharePatch = async () => ({ ok: true, reviewId: 'rv-1', baseChanged: true, cut: false,
          files: [{ path: 'src/notes.md', adds: 12, dels: 3 }, { path: 'src/release/check.ts', adds: 4, dels: 0 }, { path: 'assets/logo.png', adds: null, dels: null }],
          text: 'diff --git a/src/notes.md b/src/notes.md\\n--- a/src/notes.md\\n+++ b/src/notes.md\\n@@ -1,3 +1,4 @@\\n # Release notes\\n-Draft\\n+Ready for review\\n+Links checked: 12 of 12\\n' }) }`,
    steps: [
      ['click', 'button[aria-label="devices"]'], ['click', '.cr-more-btn'], ['click', '.cr-more-item', 'Workspaces'], ['wait', 900],
      ['run', `api.zoomFleetMachines = async () => ({ ok: true, machines: [
          { id: 'me', name: 'Studio Mac', current: true, online: true, sandbox: false },
          { id: 'box-2', name: 'Night Box', current: false, online: true, sandbox: true }] })`],
      ['click', '.cr-wsw-actions button', 'SANDBOX'], ['wait', 900],
      ['click', '.cr-share-sheet button', 'CHANGES'], ['wait', 900]
    ],
    rects: '.cr-share-changes, .cr-share-changes *'
  },
  'unlock-password': {
    steps: [['run', `await mount(async (R) => R.createElement((await mod('use/UnlockSheet.tsx')).UnlockSheetView, { needsCode: false, stale: false, canRemember: true, trust: 'known', words: null, saved: false, busy: false, error: null, password: '', remember: false, onCode() {}, onPassword() {}, onRemember() {}, onUnlock() {}, onForget() {}, onTrustNew() {}, onClose() {} }))`], ['wait', 600]],
    rects: '.rp-unlock-dialog, .rp-unlock-dialog *'
  },
  'unlock-code': {
    steps: [['run', `await mount(async (R) => R.createElement((await mod('use/UnlockSheet.tsx')).UnlockSheetView, { needsCode: true, stale: true, changed: false, canRemember: false, onSetUp() {}, trust: null, words: null, saved: false, busy: false, error: null, password: '', remember: false, onCode() {}, onPassword() {}, onRemember() {}, onUnlock() {}, onForget() {}, onTrustNew() {}, onClose() {} }))`], ['wait', 600]],
    rects: '.rp-unlock-dialog, .rp-unlock-dialog *'
  },
  'grant-sheet': {
    steps: [['run', `await mount(async (R) => R.createElement((await mod('use/UnlockGrantSheet.tsx')).UnlockGrantSheetView, { phase: { kind: 'waiting', words: ['amber', 'river', 'stone', 'lamp', 'owl', 'tide'] }, onRetry() {}, onClose() {} }))`], ['wait', 600]],
    rects: '.rp-unlock-dialog, .rp-unlock-dialog *'
  },
  'grant-prompt': {
    steps: [['run', `await mount(async (R) => R.createElement((await mod('use/UnlockGrantPrompt.tsx')).UnlockGrantPromptView, { ask: { id: 'g1', name: 'Kim’s iPhone', words: ['amber', 'river', 'stone', 'lamp', 'owl', 'tide'], askedAt: 1, until: 2 }, busy: false, error: null, onAllow() {}, onDeny() {}, onLater() {} }))`], ['wait', 600]],
    rects: '.rp-confirm-scrim, .rp-confirm-scrim *'
  },
  'source-sheet': {
    steps: [['run', `await mount(async (R) => R.createElement((await mod('use/SourceSheet.tsx')).SourceSheet, { load: { status: 'ready', list: { state: 'ready', windows: [{ id: 'window:1', kind: 'window', title: 'Release notes', app: 'Safari', address: 'use://w/1', thumb: null, icon: null, width: 1200, height: 800 },{ id: 'window:2', kind: 'window', title: 'Terminal', app: 'Terminal', address: 'use://w/2', thumb: null, icon: null, width: 1200, height: 800 },{ id: 'window:3', kind: 'window', title: 'Figma — Dock', app: 'Figma', address: 'use://w/3', thumb: null, icon: null, width: 1200, height: 800 },{ id: 'window:4', kind: 'window', title: 'Notes', app: null, address: 'use://w/4', thumb: null, icon: null, width: 1200, height: 800 }], screens: [], message: null, remote: null, windowsNote: null } }, tab: 'windows', replacing: false, busy: false, error: null, remoteDesktop: false, where: 'desktop', actNote: null, actBusy: false, onTab() {}, onPick() {}, onRefresh() {}, onAct() {}, onClose() {} }))`], ['wait', 600]],
    rects: '.sp-scrim, .sp-scrim *'
  },
  'remote-panel': {
    steps: [['run', `await mount(async (R) => R.createElement((await mod('use/SourceSheet.tsx')).SourceSheet, { load: { status: 'ready', list: { state: 'ready', windows: [], screens: [], message: null, remote: { id: 'needs-screen-recording', platform: 'darwin', build: { settingsName: 'Cookrew', sourceBuild: false, restart: 'self', agents: 'keep' }, then: null, detail: null, lastSeenAt: null, until: null, waiting: false }, windowsNote: null } }, tab: 'screens', replacing: false, busy: false, error: null, remoteDesktop: true, where: 'here', actNote: null, actBusy: false, onTab() {}, onPick() {}, onRefresh() {}, onAct() {}, onClose() {} }))`], ['wait', 600]],
    rects: '.sp-remote, .sp-remote *'
  },
  'host-banner': {
    steps: [['run', `await mount(async (R) => R.createElement((await mod('use/RemotePanel.tsx')).RemoteHostBannerView, { view: { rows: [{ key: 'k1', who: 'Ada', card: 'c1', cardName: 'Main display', mode: 'controlling', since: 1 }], awake: true }, platform: 'darwin', onStop() {} }))`], ['wait', 600]],
    rects: '.rp-host, .rp-host *'
  },
  'use-cover': {
    steps: [['run', `await mount(async (R) => R.createElement((await mod('use/UseOverlay.tsx')).UseOverlay, { card: 'c1', box: null, status: { state: 'live', message: null, use: 'computer', input: true, remote: { id: 'locked', platform: 'darwin', build: { settingsName: 'Cookrew', sourceBuild: false, restart: 'self', agents: 'keep' }, then: null, detail: null, lastSeenAt: null, until: null, waiting: false } }, reconnecting: false, live: true, hasPicture: false, lastFrameAt: null, onEnd() {} }))`], ['wait', 600]],
    rects: '.rp-cover, .rp-cover *'
  },
  'use-bar': {
    steps: [['run', `await mount(async (R) => R.createElement('div', { style: { position: 'fixed', inset: 0, zIndex: 9999, background: '#16161a' } }, R.createElement((await mod('use/UseOverlay.tsx')).UseOverlay, { card: 'c1', box: { left: 0, top: 0, width: 1180, height: 760 }, status: { state: 'live', message: null, use: 'computer', input: true, control: { switchOn: true, until: null, heldBy: null, awake: false, machine: 'darwin' } }, reconnecting: false, live: true, hasPicture: true, lastFrameAt: null, onEnd() {}, band: { place: 'row', rect: { left: 0, top: 0, width: 1180, height: 44 } } })))`], ['wait', 600]],
    rects: '.rp-bar, .rp-bar *'
  },
  'use-line': {
    steps: [['run', `await mount(async (R) => R.createElement('div', { style: { position: 'fixed', inset: 0, zIndex: 9999, background: '#16161a' } }, R.createElement((await mod('use/UseOverlay.tsx')).UseOverlay, { card: 'c1', box: { left: 0, top: 0, width: 1180, height: 760 }, status: { state: 'offline', message: 'Screen Recording is off', use: 'computer', input: false }, reconnecting: false, live: false, hasPicture: false, lastFrameAt: null, onEnd() {} })))`], ['wait', 600]],
    rects: '.use-overlay, .use-overlay *'
  },
  'use-gone': {
    steps: [['run', `await mount(async (R) => R.createElement('div', { style: { position: 'fixed', inset: 0, zIndex: 9999, background: '#16161a' } }, R.createElement((await mod('use/UseOverlay.tsx')).UseOverlay, { card: 'c1', box: { left: 0, top: 0, width: 1180, height: 760 }, status: { state: 'offline', message: null, use: 'computer', input: false, gone: 'window' }, reconnecting: false, live: false, hasPicture: false, lastFrameAt: null, onEnd() {} })))`], ['wait', 600]],
    rects: '.use-overlay, .use-overlay *'
  },
  'use-pill': {
    steps: [['run', `await mount(async (R) => R.createElement('div', { style: { position: 'fixed', inset: 0, zIndex: 9999, background: '#16161a' } }, R.createElement((await mod('use/UseOverlay.tsx')).UseOverlay, { card: 'c1', box: { left: 0, top: 0, width: 1180, height: 760 }, status: { state: 'live', message: null, use: 'computer', input: true, control: { switchOn: true, until: null, heldBy: null, awake: false, machine: 'darwin' } }, reconnecting: false, lastFrameAt: null, onEnd() {}, live: true, hasPicture: true, band: { place: 'pill', rect: { left: 1116, top: 0, width: 64, height: 760 } } })))`], ['wait', 600]],
    rects: '.rp-bar, .rp-bar *'
  },
  'use-stale': {
    steps: [['run', `await mount(async (R) => R.createElement('div', { style: { position: 'fixed', inset: 0, zIndex: 9999, background: '#16161a' } }, R.createElement((await mod('use/UseOverlay.tsx')).UseOverlay, { card: 'c1', box: { left: 0, top: 0, width: 1180, height: 760 }, status: { state: 'live', message: null, use: 'computer', input: true, control: { switchOn: true, until: null, heldBy: null, awake: false, machine: 'darwin' } }, reconnecting: false, lastFrameAt: null, onEnd() {}, live: false, hasPicture: true, band: { place: 'row', rect: { left: 0, top: 0, width: 1180, height: 44 } } })))`], ['wait', 600]],
    rects: '.rp-stale, .rp-bar, .rp-bar *'
  },
  'agent-pets': {
    steps: [['run', `const crewMod = await mod('stage/crew-rows.ts'); const pets = await mod('pets/AgentPets.tsx'); const att = await mod('terminal-attachments.ts');
  const ws = await api.getWorkspace(); window.__p3ws = { id: ws.id ?? null, nodes: ws.nodes.length };
  for (const el of document.body.children) el.style.visibility = 'hidden'; document.body.style.background = '#f4efe4';
  await mount(async (R) => R.createElement(crewMod.CrewProvider, { workspace: ws, workspaceId: ws.id ?? null },
      R.createElement(crewMod.WithCrew, null, (crew) => (window.__p3crew = { now: crew.now, rows: crew.crew.map((r) => ({ id: r.id, name: r.name, phase: r.phase, unread: r.unread, active: r.active, last: r.lastActivityAt })) }, R.createElement(pets.AgentPets, { crew, attachIndex: att.attachmentIndex(ws.nodes, ws.connections ?? []), onOpen() {} })))))`], ['wait', 1500], ['run', `return { floor: (await mod('pets/stage-floor.ts')).stageFloorNow(), crew: window.__p3crew }`],
      ['run', `for (const a of document.getAnimations()) if (/ink-(blink|lap)/.test(a.animationName ?? '')) { a.pause(); a.currentTime = 0 }`], ['wait', 200]],
    rects: '.cr-pet-troop, .cr-pet-troop *, [class*="cr-pet"]'
  },
  'agent-pet-card': {
    steps: [['run', `const crewMod = await mod('stage/crew-rows.ts'); const pets = await mod('pets/AgentPets.tsx'); const att = await mod('terminal-attachments.ts');
  const ws = await api.getWorkspace(); window.__p3ws = { id: ws.id ?? null, nodes: ws.nodes.length };
  for (const el of document.body.children) el.style.visibility = 'hidden'; document.body.style.background = '#f4efe4';
  await mount(async (R) => R.createElement(crewMod.CrewProvider, { workspace: ws, workspaceId: ws.id ?? null },
      R.createElement(crewMod.WithCrew, null, (crew) => (window.__p3crew = { now: crew.now, rows: crew.crew.map((r) => ({ id: r.id, name: r.name, phase: r.phase, unread: r.unread, active: r.active, last: r.lastActivityAt })) }, R.createElement(pets.AgentPets, { crew, attachIndex: att.attachmentIndex(ws.nodes, ws.connections ?? []), onOpen() {}, onDelete() {} })))))`], ['wait', 1500], ['run', `return { floor: (await mod('pets/stage-floor.ts')).stageFloorNow(), crew: window.__p3crew }`],
      ['run', `for (const a of document.getAnimations()) if (/ink-(blink|lap)/.test(a.animationName ?? '')) { a.pause(); a.currentTime = 0 }`], ['click', '.cr-pet.working'], ['wait', 900], ['run', `for (const a of document.getAnimations()) if (/ink-(blink|lap)/.test(a.animationName ?? '')) { a.pause(); a.currentTime = 0 }`], ['wait', 200]],
    rects: '.cr-pet-card, .cr-pet-card *'
  },
  'item-pets': {
    steps: [['run', `const pets = await mod('pets/ItemPets.tsx'); const att = await mod('terminal-attachments.ts'); const ws = await api.getWorkspace();
  for (const el of document.body.children) el.style.visibility = 'hidden'; document.body.style.background = '#f4efe4';
  await mount(async (R) => R.createElement(pets.ItemPets, { workspace: ws, attachIndex: att.attachmentIndex(ws.nodes, ws.connections ?? []), dock: null, onStage: null, onOpen() {} }))`], ['wait', 1500], ['run', `const st = await mod('activity-thumb-store.ts'); return { floor: (await mod('pets/stage-floor.ts')).stageFloorNow(), busy: st.busyAgentsKey(st.activityStore.getSnapshot()) }`]],
    rects: '.cr-pets, .cr-pets *'
  },
  'item-pets-tucked': {
    steps: [['run', `const pets = await mod('pets/ItemPets.tsx'); const att = await mod('terminal-attachments.ts'); const ws = await api.getWorkspace();
  for (const el of document.body.children) el.style.visibility = 'hidden'; document.body.style.background = '#f4efe4';
  await mount(async (R) => R.createElement(pets.ItemPets, { workspace: ws, attachIndex: att.attachmentIndex(ws.nodes, ws.connections ?? []), dock: null, onStage: null, onOpen() {} }))`], ['wait', 1500], ['run', `const st = await mod('activity-thumb-store.ts'); return { floor: (await mod('pets/stage-floor.ts')).stageFloorNow(), busy: st.busyAgentsKey(st.activityStore.getSnapshot()) }`], ['click', '.cr-pets.left .cr-pets-grip'], ['wait', 900]],
    rects: '.cr-pets, .cr-pets *'
  },
  'keybar-rest': {
    steps: [['run', `for (const el of document.body.children) el.style.visibility = 'hidden'; document.body.style.background = '#f4efe4';
  await mount(async (R) => R.createElement((await mod('RemoteKeyBar.tsx')).RemoteKeyBar, { composition: '', typed: '', mode: 'text', note: null, onPaste() {}, onCopy() {}, onSelectAll() {}, onHide() {} }))`], ['wait', 600]],
    rects: '.remote-keybar, .remote-keybar *'
  },
  'keybar-composing': {
    steps: [['run', `for (const el of document.body.children) el.style.visibility = 'hidden'; document.body.style.background = '#f4efe4';
  await mount(async (R) => R.createElement((await mod('RemoteKeyBar.tsx')).RemoteKeyBar, { composition: 'Hello wor', typed: 'Hello ', mode: 'text', note: null, onPaste() {}, onCopy() {}, onSelectAll() {}, onHide() {} }))`], ['wait', 600]],
    rects: '.remote-keybar, .remote-keybar *'
  },
  'phone-prompt': {
    w: 390, h: 844, mobile: true,
    steps: [['click', '.pf-face'], ['wait', 1200]],
    rects: '.cr-prompt, .cr-prompt *, .cr-dock, .voice-bar, .voice-bar *, .pf-face'
  },
  'team-fork': {
    steps: [
      ['run', `api.teamList = async () => ${teams}`],
      ['key', '/'],
      ['wait', 2500],
      ['run', `return {focus: document.activeElement?.className, board: document.querySelector('.cr-board-pop')?.innerText.slice(0, 220)}`],
      ['click', '.roster-panel button', 'SELECT'],
      ['click', '.ags-row', 'Planner'],
      ['click', '.roster-edit-bar button', 'FORK TEAM']
    ],
    rects: '.tf-scrim, .tf-scrim *, .roster-edit-bar'
  }
}
