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
  // The launch nudge (first-run/AccountNudge.tsx): App mounts it only after a launch that finds
  // no account settles, so the view is mounted where App draws it: in .cr-app, outside
  // .zv-root, so its --zv-* fall back (ui-monospace, and Set one up has no fill).
  nudge: {
    steps: [['run', `const React = (await import('/@id/react')).default; const dom = await import('/@id/react-dom/client'); const createRoot = dom.createRoot ?? dom.default?.createRoot; const { AccountNudgeView } = await mod('first-run/AccountNudge.tsx'); const host = document.createElement('div'); document.querySelector('.cr-app').appendChild(host); createRoot(host).render(React.createElement(AccountNudgeView, { onOpen() {}, onLater() {} }))`], ['wait', 800]],
    rects: '.fr-nudge, .fr-nudge *'
  },
  // The Setup line's live screen, after a press that starts one (routing/SetupScreen.tsx).
  setup: {
    q: '?fresh=gaps',
    h: 1900,
    steps: [['click', '.zv-door.agents'], ['wait', 2500], ['click', '.fr-row .fr-fix', 'Install'], ['wait', 2500]],
    rects: '.fr-setup, .fr-setup *'
  }
}
