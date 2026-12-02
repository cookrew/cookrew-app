// node native/parity/oracle/fleet.mjs → native/app/testdata/fleet.json
//
// The demo cast the reference shots are taken of (scripts/site-demo/fixture),
// as the MyGo zoom view reads it: one FleetSnapshot per machine (shared/
// fleet.ts), this machine's first, with each machine's gauges.
//
// Build Server's is its own snapshot (the seed's machineFleetOf). Studio Mac
// has no feed in the browser demo (the React view seats its local workspaces
// from the canvas and the roster), so its snapshot is composed here from the
// same reads, as main's fleet feed would answer on a real desktop: the roster
// (listAgents), each agent's turn (listActivity), and the focused canvas's
// cards and wires (getWorkspace) for what is attached to whom.
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tab, sleep } from '../../../scripts/site-demo/cdp.mjs'

const src = fileURLToPath(new URL('../../../src/renderer/src/', import.meta.url))
const dir = fileURLToPath(new URL('../../app/testdata/', import.meta.url))
const t = await tab()
await t.size(1180, 760, { mobile: false, dsf: 1, scheme: 'light' })
await t.go('http://127.0.0.1:5397/')
await sleep(8000)
const json = await t.value(`import('/@fs${src}api.ts').then(async (m) => {
  const api = m.cookrew()
  return JSON.stringify({
    machines: await api.zoomFleetMachines(),
    build: await api.machineFleetOf('demo-build'),
    gauges: { 'demo-studio': await api.machineGauges(), 'demo-build': await api.machineGaugesOf('demo-build') },
    roster: await api.listAgents(),
    activity: await api.listActivity(),
    workspace: await api.getWorkspace(),
    list: await api.listWorkspaces(),
    name: await api.machineName()
  })
})`)
if (typeof json !== 'string') throw new Error('no fleet: ' + JSON.stringify(json))
const d = JSON.parse(json)

const harnessOf = (preset) => {
  const p = [['claude', /claude/i], ['codex', /codex/i], ['opencode', /opencode/i], ['pi', /^pi$|^pi |pi agent|^pi-agent$/i]]
  return (p.find(([, re]) => re.test(preset)) ?? ['shell'])[0]
}
const turn = new Map(d.activity.map((a) => [a.terminalId, a]))
const nodes = new Map(d.workspace.nodes.map((n) => [n.id, n]))
const wires = d.workspace.connections ?? []
// shared/item-look.ts · hostOf: the host and the path's first part.
const hostOf = (url) => { try { const u = new URL(url); return `${u.host}${u.pathname === '/' ? '' : u.pathname.split('/').slice(0, 2).join('/')}` } catch { return url } }
const attachment = (n, owners) => n.kind === 'note'
  ? { id: n.id, kind: 'note', title: n.name, shared: owners > 1 }
  : { id: n.id, kind: 'browser', title: n.name, host: hostOf(n.url), tabs: 1, shared: owners > 1 }
const ownersOf = (id) => wires.filter((w) => w.a === id || w.b === id).map((w) => (w.a === id ? w.b : w.a)).filter((o) => nodes.get(o)?.kind === 'terminal')
const focused = d.list.activeId
const workspaces = d.list.workspaces.map((w) => {
  const agents = d.roster.filter((r) => r.workspaceId === w.id).map((r) => {
    const a = turn.get(r.id)
    const attached = w.id === focused
      ? d.workspace.nodes.filter((n) => n.kind !== 'terminal' && ownersOf(n.id).includes(r.id)).map((n) => attachment(n, ownersOf(n.id).length))
      : []
    return {
      id: r.id, name: r.name, harness: harnessOf(r.preset), model: null, orch: r.orch,
      phase: a?.phase ?? 'idle', phaseSource: 'live', phaseSince: null,
      task: a?.prompt ?? null, reply: a?.reply ?? a?.glance?.message ?? null, status: a?.glance?.status ?? null,
      turns: 1, attachments: attached
    }
  })
  const items = w.id === focused ? d.workspace.nodes.filter((n) => n.kind !== 'terminal') : []
  const loose = items.filter((n) => ownersOf(n.id).length === 0).map((n) => attachment(n, 0))
  const browsers = items.filter((n) => n.kind === 'browser')
  return {
    id: w.id, name: w.name, icon: w.icon ?? null, state: w.id === focused ? 'focused' : 'background',
    agents, loose,
    ...(browsers.length ? { newest: attachment(browsers[browsers.length - 1], ownersOf(browsers[browsers.length - 1].id).length) } : {}),
    counts: { agents: agents.length, notes: items.length - browsers.length, browsers: browsers.length }
  }
})
const studio = d.machines.machines.find((m) => m.current)
const local = { v: d.build.v, rev: 1, at: d.build.at, machine: { name: d.name, appVersion: studio.appVersion, profile: studio.profile }, focusedWorkspaceId: focused, workspaces }
const out = {
  machines: [
    { id: studio.id, local: true, online: true, snapshot: local, gauges: d.gauges['demo-studio'] },
    ...d.machines.machines.filter((m) => !m.current).map((m) => ({ id: m.id, local: false, online: m.online, snapshot: m.id === 'demo-build' ? d.build : null, gauges: d.gauges[m.id] ?? null }))
  ],
  canvas: d.workspace,
  activity: d.activity
}
mkdirSync(dir, { recursive: true })
writeFileSync(dir + 'fleet.json', JSON.stringify(out, null, 1) + '\n')
console.log('fleet →', dir + 'fleet.json')
await t.close()
process.exit(0)
