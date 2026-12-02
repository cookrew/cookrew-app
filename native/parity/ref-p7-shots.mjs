// The shots ref-p7.mjs takes. Each one's data is what its parity test
// (native/app/p7_*_parity_test.go) hands the Go side: change them together.
//
// steps: ['run', js] (async, `api` = the page's api, `mod(rel)` imports a renderer module) |
//        ['click', css, text?] | ['key', name] | ['type', text] | ['wait', ms]

// The rest frame: a blink or a spin caught mid-way is the shot's clock, not the board.
const still = "document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '*, *::before, *::after { animation: none !important; transition: none !important }'; document.head.append(s) })"
const pop = '.cr-board-search, .cr-board-search *, .cr-board-pop, .cr-board-pop *'
const open = [['key', '/'], ['wait', 2500]]
const select = [...open, ['click', '.roster-panel button', 'SELECT'], ['click', '.ags-row', 'Planner']]

// The fork picker's teams (as P3's team-fork) and Planner's checkpoints.
export const teams = `[{ name: 'Release Room', savedAt: 2000, nodeCount: 5, terminalCount: 3 }, { name: 'Docs Site', savedAt: 1000, nodeCount: 2, terminalCount: 1 }]`
export const turns = `[{ index: 1, title: 'Read the merged changes since v1.3', prompt: 'What changed since v1.3?' }, { index: 2, title: null, prompt: 'Draft the v1.4 release notes from the merged changes, grouped by area, with the breaking changes first and a migration note for each' }, { index: 3, title: null, prompt: '' }]`
const fork = [
  ['run', `api.teamList = async () => ${teams}; api.listTurns = async (id) => id === 'rr-planner' ? ${turns} : []`],
  ...open,
  ['click', '.roster-panel button', 'SELECT'],
  ['click', '.ags-row', 'Planner'],
  ['click', '.roster-edit-bar button', 'FORK TEAM']
]

// Templates for New workspace · FROM TEMPLATE: one saved with its shape (TeamGraphThumb), one without.
export const preview = `{ items: [
  { id: 'p', kind: 'terminal', name: 'Planner', position: { x: 0, y: 0 }, size: { width: 300, height: 200 } },
  { id: 'r', kind: 'terminal', name: 'Reviewer', position: { x: 420, y: 40 }, size: { width: 300, height: 200 } },
  { id: 'n', kind: 'note', name: 'release-checklist', position: { x: 160, y: 320 }, size: { width: 240, height: 160 } },
  { id: 'b', kind: 'browser', name: 'Release notes', position: { x: 620, y: 300 }, size: { width: 400, height: 300 } }
], cables: [{ a: 'p', b: 'r' }, { a: 'p', b: 'n' }, { a: 'r', b: 'b' }] }`
export const templates = `[{ name: 'Release crew', savedAt: 2000, nodeCount: 4, terminalCount: 2, preview: ${preview} }, { name: 'Docs Site', savedAt: 1000, nodeCount: 2, terminalCount: 1 }]`

// Two panes running without a card: one this app started (RECOVER / END), one it cannot prove.
export const strays = `[{ session: 'cr-7f3a', name: 'Scout', terminalId: 'scout-1', workspaceName: 'Release Room', cwd: '~/release', proved: true }, { session: 'tmux-old-2', name: null, terminalId: null, workspaceName: null, cwd: null, proved: false }]`

// A room's data (shared/room-chat.ts · ChatRoomNow), the same in the Go tests.
export const roomOf = `{ role: 'owner', roomId: 'room-1', deviceId: 'box-2', owner: 'drej', workspace: 'Ops', state: 'open',
  members: [{ username: 'drej', role: 'owner' }, { username: 'mira', role: 'member' }, { username: 'carol', role: 'member' }],
  present: ['mira'], cardId: 'scout-1', agentName: 'Scout', collab: false }`
const roomApi = (role = 'owner') => `const shotRoom = { ...(${roomOf}), role: '${role}' }
  const rapi = {
    chatRoom: async () => ({ ok: true, value: { room: shotRoom, messages: [] } }),
    chatShare: async (_d, names) => ({ ok: true, value: names }),
    chatLeave: async () => ({ ok: true, value: true }),
    roomInvitesNew: async () => ({ ok: true, value: { token: 'k'.repeat(43), url: 'https://console.cookrew.dev/invite#' + 'k'.repeat(43), expiresAt: Date.now() + 24 * 3600 * 1000 } }),
    roomInvitesRevoke: async () => ({ ok: true, value: true }),
    chatCollab: async () => ({ ok: true, value: ${collabOff} }),
    chatCards: async () => ({ ok: true, value: ${grants} }),
    chatCardGrant: async (_d, id, user, on) => ({ ok: true, value: { grantees: on ? ['mira'] : [] } })
  }`
const collabOff = `{ consent: false, hosted: 'not_hosted', on: false }`
const grants = `{ workspace: 'Ops', cards: [
  { kind: 'browser', id: 'b1', name: 'Release notes', url: 'https://notes.example/release', title: 'Release notes 1.4', creator: 'drej', operable: true, grantees: ['mira'] },
  { kind: 'browser', id: 'b2', name: 'Docs', url: 'https://docs.example', title: '', creator: 'drej', operable: true, grantees: [] },
  { kind: 'note', id: 'n1', name: 'checklist', lines: 12, author: 'drej' } ] }`
// A cream card 420 wide, as the sheet lays its parts (their own CSS, resolved vars).
const inSheet = (inner) => `const box = document.createElement('div')
  box.style.cssText = 'position:fixed;inset:0;display:grid;place-items:center;background:var(--cream)'
  const card = document.createElement('div')
  card.className = 'cr-ws-new cr-room-sheet'
  card.style.cssText = 'width:min(420px,100%);background:var(--cream-hi);border:2px solid var(--line);border-radius:4px;box-shadow:4px 4px 0 rgba(45,42,32,.18);padding:12px;display:grid;gap:8px'
  box.append(card); document.body.append(box)
  createRoot(card).render(${inner})`

// Mount a renderer component over the hidden app with the page's own React (the
// same instance the app's modules hold, read from the loaded resources).
const mount = (body) => `
  const urls = performance.getEntriesByType('resource').map((e) => e.name)
  const React = (await import(urls.find((u) => /\\/deps\\/react\\.js/.test(u)))).default
  const dom = await import(urls.find((u) => /\\/deps\\/react-dom_client\\.js/.test(u)))
  const createRoot = dom.createRoot ?? dom.default.createRoot
  document.getElementById('root').style.display = 'none'
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;inset:0'
  document.body.append(host)
  ${body}
  return document.body.className`

// The event feed: every subscriber kept, so a shot can fire events into the page.
// No freeze here: the toasts' one-shot entrances (the hatch ring, forwards to opacity 0) must run out.
const feed = `globalThis.__refPatch = (a) => { const subs = new Set(); a.onEvent = (cb) => { subs.add(cb); return () => subs.delete(cb) }; globalThis.__emit = (e) => subs.forEach((cb) => cb(e)) }`
// EventToast's three faces (the Go test fires the same): a recruit elsewhere, a burst, a connection.
export const events = `[
  { type: 'terminal.recruited', entityId: 'w2', entityName: 'Writer', workspaceId: 'demo-ws-1796031256500-1', workspaceName: 'Docs Site', details: null },
  { type: 'terminal.killed', entityId: 'k1', entityName: 'Scout', workspaceId: 'demo-ws', workspaceName: 'Release Room', details: null },
  { type: 'terminal.killed', entityId: 'k2', entityName: 'Scout 2', workspaceId: 'demo-ws', workspaceName: 'Release Room', details: null },
  { type: 'terminal.killed', entityId: 'k3', entityName: 'Scout 3', workspaceId: 'demo-ws', workspaceName: 'Release Room', details: null },
  { type: 'connection.made', entityId: 'c1', entityName: 'Planner', workspaceId: 'demo-ws', workspaceName: 'Release Room', details: 'Planner → Reviewer' }
]`

// Two doors of this Mac served from another of the account's (DoorMovedNotice); taking one back is refused.
export const doors = `[{ slug: 'review-desk', team: 'Review Desk', by: 'Studio Mini' }, { slug: 'night-shift', team: 'Night Shift', by: 'Ada’s MacBook' }]`
const doorFeed = `globalThis.__refPatch = (a) => { a.servingMoved = async () => ${doors}; a.onServingMoved = () => () => {}; a.servingTakeBack = async () => ({ ok: false }); a.servingMovedClear = async () => {} }`

// Terminals under a herdr server from an earlier login (TerminalSessionNotice): the Go test's numbers.
export const oldLogin = `{ stale: true, serverPid: 4242, serverStartedAt: 1796000000000, loginAt: 1796030000000 }`

// LanePane in the card menu (CardMenu → LANE), its lanes from laneList; the Go test's numbers.
export const lanes = `[{ path: '/w/release', branch: 'main', base: 'main', isMain: true, dirty: false, conflicts: [], ahead: 0, behind: 0 },
  { path: '/w/release/.lanes/scout', branch: 'lane/scout', base: 'main', isMain: false, dirty: true, conflicts: ['notes.md'], ahead: 2, behind: 1 }]`
const laneMenu = (cwd, last) => [['run', mount(`const { CardMenu } = await mod('CardMenu.tsx')
  const node = { id: 'scout-1', kind: 'terminal', name: 'Scout', cwd: '${cwd}', command: 'claude', laneLast: ${last}, x: 0, y: 0, width: 300, height: 200 }
  createRoot(host).render(React.createElement(CardMenu, { anchor: { nodeId: 'scout-1', x: 400, y: 120 }, workspace: { name: 'Release Room', nodes: [node], connections: [] }, onClose: () => {} }))`)],
  ['wait', 300], ['click', '.cr-cardmenu-item', 'LANE'], ['wait', 500]]
const laneFeed = `${still}; globalThis.__refPatch = (a) => { a.laneList = async () => ${lanes} }`

// CompanionAvatar at (100,100) on the paper: the real component (not remote here, so nobody: "?"), and
// beside it at (140,100) its claimed face as it renders for "Drej Ren" (its own markup, the page's CSS).
const companion = (open) => [['run', mount(`const { CompanionAvatar } = await mod('PathBadge.tsx')
  host.style.cssText = 'position:fixed;inset:0'
  const a = document.createElement('div'); a.style.cssText = 'position:fixed;left:100px;top:100px'; host.append(a)
  const b = document.createElement('div'); b.style.cssText = 'position:fixed;left:140px;top:100px'; host.append(b)
  createRoot(a).render(React.createElement(CompanionAvatar))
  createRoot(b).render(React.createElement('button', { type: 'button', className: 'cr-acct-avatar cr-acct-claimed', 'aria-label': 'Account DR' }, React.createElement('span', { className: 'cr-acct-initials' }, 'DR')))`)],
  ['wait', 400], ...(open ? [['click', '.cr-acct-none', ''], ['wait', 400]] : [])]

// HeaderRoute inside another machine (remote-machine-store): Studio Mini, then what its guest reports.
const inside = (ws, agent) => [['run', `const { remotePlace } = await mod('zoom/remote-machine-store.ts')
  remotePlace.enter({ id: 'm-studio', name: 'Studio Mini', os: 'mac' })
  ${ws === null ? '' : `remotePlace.heard({ kind: 'route', workspace: ${JSON.stringify(ws)}, agent: ${JSON.stringify(agent)} })`}
  return document.body.className`], ['wait', 600]]

// The devices stop with this Mac's proof missing and the others online but unread (MachineTrustRow).
const untrusted = `${still}; globalThis.__refPatch = (a) => { a.machineTrust = async () => ({ trusted: false }); a.proveMachine = () => new Promise(() => {}); a.machineFleetOf = async () => null; a.machineGaugesOf = async () => null }`

// BarRemote: Build Server's Builder waits (5 min) and its Triage replied (6 min; older than this Mac's own, 2 min) (its fleet read, as the Go test's
// fleet.json says plus these phases), and after the first log read an agent changed its Build notes.
const remoteBar = `${still}; globalThis.__refPatch = (a) => {
  const fleetOf = a.machineFleetOf
  a.machineFleetOf = async (id) => { const f = await fleetOf(id); if (id !== 'demo-build' || !f) return f
    return { ...f, workspaces: f.workspaces.map((w) => ({ ...w, agents: w.agents.map((g) => g.id === 'nb-builder' ? { ...g, phase: 'waiting', phaseSince: Date.now() - 300000, task: 'Ship the nightly to staging?' } : g.id === 'nb-triage' ? { ...g, phase: 'replied', phaseSince: Date.now() - 360000, reply: 'Three flaky tests, all in the upload suite.' } : g) })) } }
  let reads = 0
  a.callMachine = async (id, method, route) => {
    if (id !== 'demo-build' || !route.startsWith('api/events/query')) return { status: 404, body: null }
    reads += 1
    return { status: 200, body: { events: reads === 1 ? [] : [{ type: 'note.updated', entityId: 'nb-notes', entityName: 'Build notes', workspaceId: 'demo-nightly', workspaceName: 'Nightly Builds', actor: 'agent', timestamp: Date.now() - 60000 }] } }
  } }`

// The same, with this Mac's own agents quiet: the bar's agents are the other machine's alone.
const remoteAlone = remoteBar.replace('globalThis.__refPatch = (a) => {', 'globalThis.__refPatch = (a) => { const acts = a.listActivity; a.listActivity = async (...x) => (await acts(...x)).map((v) => ({ ...v, phase: \'idle\' }));')

export const shots = {
  'bar-remote-alone': { early: remoteAlone, steps: [['wait', 18000]], rects: '.zv-gf, .zv-gf *' },
  'bar-remote': { early: remoteBar, steps: [['wait', 18000]], rects: '.zv-gf.remote, .zv-gf.remote *' },
  'bar-remote-agent': { early: remoteBar, steps: [['wait', 18000], ['click', '.zv-gf.agent.remote.waiting', '']], rects: '.zv-away-card, .zv-away-card *' },
  'bar-remote-item': { early: remoteBar, steps: [['wait', 18000], ['click', '.zv-gf.item.remote', '']], rects: '.zv-away-card, .zv-away-card *' },
  'trust-row': { early: untrusted, steps: [['click', 'button[aria-label="devices"]'], ['wait', 1500]], rects: '.zv-trust-bar, .zv-trust-bar *' },
  'trust-row-busy': { early: untrusted, steps: [['click', 'button[aria-label="devices"]'], ['wait', 1500], ['click', '.zv-trust-go', ''], ['wait', 400]], rects: '.zv-trust-bar, .zv-trust-bar *' },
  'route-remote': { early: still, steps: inside(null, null), rects: '.cr-route, .cr-route *' },
  'route-remote-ws': { early: still, steps: inside('Ops', null), rects: '.cr-route, .cr-route *' },
  'route-remote-agent': { early: still, steps: inside('Ops', 'Scout'), rects: '.cr-route, .cr-route *' },
  'companion': { early: still, steps: companion(false), rects: '.cr-acct-avatar, .cr-acct-avatar *' },
  'companion-sheet': { early: still, steps: companion(true), rects: '.cr-path-sheet, .cr-path-sheet *' },
  // PathSheet for a phone on the Wi-Fi, 42 ms, on the console (Your machines).
  'path-sheet': {
    early: still,
    steps: [['run', mount(`const { PathSheet } = await mod('PathBadge.tsx')
      const { pathBadgeView } = await mod('../../shared/path-badge.ts')
      const view = pathBadgeView({ origin: 'https://192-168-2-40.0f3a9b2c7d.d.cookrew.dev', link: 'live', latencyMs: 42, desktopName: 'Studio Mac', machinesUrl: '/' })
      createRoot(host).render(React.createElement(PathSheet, { view, onClose: () => {} }))`)], ['wait', 500]],
    rects: '.cr-path-sheet, .cr-path-sheet *'
  },
  // PathBadge as HeaderMore's Connection row wears it (.cr-more-item .cr-path), every state, stacked.
  'path-badges': {
    early: still,
    steps: [['run', mount(`const { PathBadge } = await mod('PathBadge.tsx')
      const { pathBadgeView } = await mod('../../shared/path-badge.ts')
      host.style.cssText = 'position:fixed;left:40px;top:40px;display:flex;flex-direction:column;gap:10px;align-items:flex-start'
      const views = [
        { origin: 'https://192-168-2-40.0f3a9b2c7d.d.cookrew.dev', link: 'live' },
        { origin: 'https://my-mac.ts.net', link: 'live' },
        { origin: 'https://cookrew.dev', link: 'live', relayed: true },
        { origin: 'https://cookrew.dev', link: 'live', relayed: true, plane: 'TURN' },
        { origin: 'https://cookrew.dev', link: 'reconnecting' },
        { origin: 'https://cookrew.dev', link: 'failed' }].map(pathBadgeView)
      createRoot(host).render(React.createElement(React.Fragment, null, ...views.map((view, i) =>
        React.createElement('span', { key: i, className: 'cr-more-item', style: { all: 'unset', display: 'block' } }, React.createElement(PathBadge, { view })))))`)], ['wait', 500]],
    rects: '.cr-path, .cr-path *'
  },
  // LanePane in the shared tree: the hint, the name, OPEN LANE.
  'lane-open': { early: laneFeed, steps: laneMenu('/w/release', 'undefined'), rects: '.cr-cardmenu, .cr-cardmenu *' },
  // LanePane inside a lane: its state, the conflict, LAND / LAND & CLOSE / CLOSE, AUTO-LAND, the last answer.
  'lane-in': { early: laneFeed, steps: laneMenu('/w/release/.lanes/scout', `{ ok: false, reason: 'conflict', files: ['notes.md'] }`), rects: '.cr-cardmenu, .cr-cardmenu *' },
  // GitChip: the card's dark pill and the directory manager's on-cream one (dirty, 2 ahead, 1 behind),
  // and a clean branch with nothing to push.
  'git-chip': {
    early: still,
    steps: [['run', mount(`const { GitChip } = await mod('GitChip.tsx')
      host.style.cssText = 'position:fixed;left:40px;top:40px;display:flex;flex-direction:column;gap:12px;align-items:flex-start'
      const git = { isRepo: true, branch: 'feat/release-notes', dirty: true, ahead: 2, behind: 1, error: null }
      const clean = { isRepo: true, branch: 'main', dirty: false, ahead: 0, behind: 0, error: null }
      createRoot(host).render(React.createElement(React.Fragment, null,
        React.createElement(GitChip, { git }), React.createElement(GitChip, { git, onCream: true }),
        React.createElement(GitChip, { git: clean }), React.createElement(GitChip, { git: clean, onCream: true })))`)], ['wait', 500]],
    rects: '.cr-git, .cr-git *'
  },
  // TerminalSessionNotice alone at the top right, 340 wide.
  'old-login': {
    early: `${still}; globalThis.__refPatch = (a) => { a.terminalSession = async () => (${oldLogin}) }`,
    steps: [['wait', 800]],
    rects: '.door-moved, .door-moved *'
  },
  // DoorMovedNotice under the toast stack, the first door's take-back refused.
  'door-moved': {
    early: `${still}; ${doorFeed}`,
    steps: [['wait', 600], ['click', '.door-moved-b', 'TAKE IT BACK'], ['wait', 600]],
    rects: '.door-moved, .door-moved *'
  },
  // workspace-arrival.ts · announce: the one calm message after this device makes a workspace.
  'event-announce': {
    early: feed,
    steps: [['run', `(await mod('workspace-arrival.ts')).announce({ title: 'Ops is ready', detail: 'Press ＋ and describe the first task. Agents work in its folder.' })`], ['wait', 1200]],
    rects: '.spawn-toasts, .spawn-toasts *'
  },
  // EventToastLayer at the top right.
  'event-toasts': {
    early: feed,
    steps: [['run', `for (const e of ${events}) globalThis.__emit({ id: e.entityId, timestamp: Date.now(), ...e })`], ['wait', 1200]],
    rects: '.spawn-toasts, .spawn-toasts *'
  },
  // App's ErrorBoundary over a render that throws (the Go test's message).
  'crash': {
    early: still,
    steps: [['run', mount(`const { ErrorBoundary } = await mod('ErrorBoundary.tsx')
      const Boom = () => { throw new Error('the wall fell 🧱') }
      createRoot(host).render(React.createElement(ErrorBoundary, null, React.createElement(Boom)))`)], ['wait', 800]],
    rects: '.crash-panel, .crash-panel *'
  },
  // The bar at the workspaces stop: the mark, the route, the box, More (Header.tsx, HeaderRoute.tsx).
  'header': { early: still, steps: [['wait', 300]], rects: '.cr-header, .cr-header *' },
  // StrayPanes: under BOARD's head, over the facets.
  'board-strays': { early: still, steps: [['run', `api.listStrayPanes = async () => ${strays}`], ...open], rects: pop },
  // New workspace with templates: the shape of the one saved with it (TeamGraphThumb).
  'new-template': {
    early: still,
    steps: [['run', `api.teamList = async () => ${templates}`], ['click', 'button', 'New workspace'], ['wait', 1200]],
    rects: 'dialog, [role=dialog], [role=dialog] *, .cr-sheet, .cr-sheet *'
  },
  // TeamTurnChooser: Planner's mode chip opened on its three checkpoints.
  'team-turns': { early: still, steps: [...fork, ['click', '.tf-mode-chip', 'LATEST'], ['wait', 600]], rects: '.tf-scrim, .tf-scrim *' },
  // ASSEMBLE: the turns become a pick, the first and third ticked.
  'team-assemble': {
    early: still,
    steps: [...fork, ['click', '.tf-mode-chip', 'LATEST'], ['wait', 600], ['click', '.tf-chooser .tf-mode-chip', 'ASSEMBLE'], ['click', '.tf-turn', 'T1'], ['click', '.tf-turn', 'T3']],
    rects: '.tf-scrim, .tf-scrim *'
  },
  // The board searched: the kinds it found, a head per kind, why each row matched.
  'board-search': { early: still, steps: [['run', 'api.searchTurns = async () => []'], ...open, ['type', 'release'], ['wait', 1200]], rects: pop },
  // What the box can do besides find (board-actions.ts): "new" offers New workspace over the board.
  'board-action': { early: still, steps: [['run', 'api.searchTurns = async () => []'], ...open, ['type', 'new'], ['wait', 1200]], rects: pop },
  // A note found by its body: NoteRow with MatchLine, the word marked.
  'board-note-hit': { early: still, steps: [['run', 'api.searchTurns = async () => []'], ...open, ['type', 'ship'], ['wait', 1200]], rects: pop },
  // A browser found by its address: BrowserRow lists its sites, the words marked.
  'board-site-hit': { early: still, steps: [['run', 'api.searchTurns = async () => []'], ...open, ['type', 'notes.example'], ['wait', 1200]], rects: pop },
  // The board at rest: '/' drops it under the header's box.
  'board': { early: still, steps: open, rects: pop },
  // SELECT: rows become checkboxes, the foot becomes SAVE TEAM / FORK TEAM.
  'board-select': { early: still, steps: select, rects: pop },
  // SAVE TEAM: the name bar (TeamSaveBar) under the edit bar.
  'board-save': { early: still, steps: [...select, ['click', '.roster-edit-bar button', 'SAVE TEAM']], rects: pop },
  // The room's share sheet as a member sees it: the members, and Leave / Close.
  'room-sheet': {
    early: still,
    steps: [['run', mount(`const { RoomShareSheet } = await mod('room-chat/RoomShareSheet.tsx')
      ${roomApi('member')}
      createRoot(host).render(React.createElement(RoomShareSheet, { api: rapi, deviceId: 'box-2', initial: shotRoom, onClose: () => undefined }))`)], ['wait', 900]],
    rects: '.cr-room-sheet, .cr-room-sheet *'
  },
  // The owner's: People with INVITE, the invite link's row, the members with REMOVE.
  'room-sheet-owner': {
    early: still,
    steps: [['run', mount(`const { RoomShareSheet } = await mod('room-chat/RoomShareSheet.tsx')
      ${roomApi()}
      createRoot(host).render(React.createElement(RoomShareSheet, { api: rapi, deviceId: 'box-2', initial: shotRoom, onClose: () => undefined }))`)], ['wait', 900]],
    rects: '.cr-room-sheet, .cr-room-sheet *'
  },
  // A link minted: the field, COPY LINK, expires in 24 h, NEW LINK / REVOKE.
  'room-invite-link': {
    early: still,
    steps: [['run', mount(`const { RoomShareSheet } = await mod('room-chat/RoomShareSheet.tsx')
      ${roomApi()}
      createRoot(host).render(React.createElement(RoomShareSheet, { api: rapi, deviceId: 'box-2', initial: shotRoom, onClose: () => undefined }))`)], ['wait', 700],
      ['click', '.cr-invite-link button', 'CREATE A LINK'], ['wait', 600]],
    rects: '.cr-invite-link, .cr-invite-link *'
  },
  // The collaboration switch, off, on a sandbox cookrew.dev does not confirm as hosted: the
  // owner's own sheet, scrolled to it (its part of the sheet, not a card of its own).
  'room-collab': {
    early: still,
    steps: [['run', mount(`const { RoomShareSheet } = await mod('room-chat/RoomShareSheet.tsx')
      ${roomApi()}
      createRoot(host).render(React.createElement(RoomShareSheet, { api: rapi, deviceId: 'box-2', initial: shotRoom, onClose: () => undefined }))`)], ['wait', 800],
      ['run', `document.querySelector('.cr-room-collab').scrollIntoView({ block: 'start' })`], ['wait', 400]],
    rects: '.cr-room-collab, .cr-room-collab *'
  },
  // Who can use each browser, further down the same sheet.
  'room-grants': {
    early: still,
    steps: [['run', mount(`const { RoomShareSheet } = await mod('room-chat/RoomShareSheet.tsx')
      ${roomApi()}
      createRoot(host).render(React.createElement(RoomShareSheet, { api: rapi, deviceId: 'box-2', initial: shotRoom, onClose: () => undefined }))`)], ['wait', 800],
      ['run', `const el = document.querySelector('.cr-room-sheet'); const r = (e) => e ? [Math.round(e.getBoundingClientRect().top), Math.round(e.offsetHeight)] : null; const box = { scrollH: el.scrollHeight, clientH: el.clientHeight, grants: r(document.querySelector('.cr-room-grants')), foot: r(document.querySelector('.cr-ws-new-foot')), said: r(document.querySelector('.cr-ws-new-foot + *')) }; el.scrollTop = el.scrollHeight; return JSON.stringify(box)`], ['wait', 400]],
    rects: '.cr-room-grants, .cr-room-grants *'
  },
  // The room's lines in a card's chat: a member's prompt bubble with who said it, the agent's answer.
  'room-lines': {
    early: still,
    steps: [['run', mount(`const { RoomLines } = await mod('room-chat/RoomLines.tsx')
      const lines = [
        { id: 1, at: 1796000000000, author: { username: 'mira', role: 'guest' }, text: 'The deploy is green — notes are in the ops folder.' },
        { id: 2, at: 1796000060000, author: { username: 'drej', role: 'owner' }, text: 'Thanks. @agent draft the release note from it.' },
        { id: 3, at: 1796000120000, author: { username: 'agent', role: 'agent' }, text: 'Drafted it as **v1.4 — ops** in the ops folder; two lines need your eyes.' }
      ]
      const chat = document.createElement('div')
      chat.className = 'ctx-transcript cr-room-view-chat'
      chat.style.cssText = 'position:fixed;left:40px;top:40px;width:520px;padding:6px 16px 24px;background:var(--cream-hi)'
      document.body.append(chat)
      createRoot(chat).render(React.createElement(RoomLines, { lines }))`)], ['wait', 700]],
    rects: '.ctx-transcript, .ctx-transcript *'
  },
  // The header's members before SHARE: five faces, a count, the one here now marked.
  'room-avatars': {
    early: still,
    steps: [['run', mount(`const { RoomMembers } = await mod('room-chat/CardRoomTools.tsx')
      const room = { owner: 'drej', members: [{ username: 'drej' }, { username: 'mira' }, { username: 'carol' }, { username: 'tom' }, { username: 'ann' }, { username: 'ben' }], present: ['mira', 'tom'] }
      host.style.cssText = 'position:fixed;left:40px;top:40px;display:flex;align-items:center;gap:8px;background:var(--cream-hi);padding:10px'
      createRoot(host).render(React.createElement(RoomMembers, { room }))`)], ['wait', 600]],
    rects: '.cr-room-members, .cr-room-members *'
  }
}
