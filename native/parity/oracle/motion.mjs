// The zoom's path, motion and frame as the current renderer computes them,
// for native/app/zoom's M15 oracle test. stdin: one JSON case per line
// {fn, args}; stdout: one JSON answer per line.
//
//   fn: path   — zoom-path.ts, every function at (dir, v)
//       motion — use-zoom-motion.ts · tick's integrator over a run of frames
//       paint  — zoom-frame.ts · paint on a desk, with stand-in elements: the
//                transforms and opacities it writes
//
// The tick is a closure inside a React hook, so it cannot be imported: the
// lines it is made of are checked against the source below, and replayed.
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const bundle = async (entry) => {
  const { outputFiles: [b] } = await build({
    absWorkingDir: repo,
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    loader: { '.png': 'empty', '.svg': 'empty', '.css': 'empty' },
    logLevel: 'error'
  })
  return import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
}
const Z = await bundle('src/renderer/src/zoom/zoom-path.ts')
const F = await bundle('src/renderer/src/zoom/zoom-frame.ts')

// The tick's own lines: if any changed, this oracle no longer speaks for it.
const tickSrc = readFileSync(`${repo}src/renderer/src/zoom/use-zoom-motion.ts`, 'utf8')
for (const line of [
  'const dt = last ? Math.min(64, now - last) : 16',
  'if (jump === target.jump && at.dir !== target.dir && at.v <= -1 + 0.001) at.dir = target.dir',
  'if (jump !== target.jump || at.dir !== target.dir) {',
  '} else if (reduced) at.v = target.v',
  'else at.v += (target.v - at.v) * (1 - Math.exp(-dt / 90))',
  'if (Math.abs(target.v - at.v) < 0.0005) at.v = target.v',
  'at.amount *= Math.exp(-dt / 75)',
  'if (at.amount < 0.002) {',
  'else hv.amt += (hv.target - hv.amt) * (1 - Math.exp(-dt / 110))',
  'if (Math.abs(hv.target - hv.amt) < 0.002) hv.amt = hv.target',
  "const enter = at.dir === 'agents' ? at.v > 2.85 : at.v > 0.85",
  "const fade = ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, fill: 'forwards' })"
]) {
  if (!tickSrc.includes(line)) throw new Error('use-zoom-motion.ts changed: ' + line)
}

function motion({ start, frames }) {
  const at = { dir: start.dir, v: start.v, leaving: start.leaving ?? null, amount: start.amount ?? 0 }
  const hv = { id: null, amt: 0, target: 0, next: null }
  let jump = start.jump
  let last = 0
  const out = []
  for (const f of frames) {
    if (f.hover !== undefined) {
      const id = f.hover
      if (id === null) { hv.target = 0; hv.next = null }
      else if (id === hv.id) { hv.target = 1; hv.next = null }
      else if (hv.id === null || hv.amt < 0.02) { hv.id = id; hv.target = 1; hv.next = null }
      else { hv.target = 0; hv.next = id }
    }
    const target = f.target
    const now = f.now
    const reduced = !!f.reduced
    const dt = last ? Math.min(64, now - last) : 16
    last = now
    let ghost = false
    if (jump === target.jump && at.dir !== target.dir && at.v <= -1 + 0.001) at.dir = target.dir
    if (jump !== target.jump || at.dir !== target.dir) {
      ghost = !reduced
      at.dir = target.dir
      at.v = target.v
      jump = target.jump
    } else if (reduced) at.v = target.v
    else at.v += (target.v - at.v) * (1 - Math.exp(-dt / 90))
    if (Math.abs(target.v - at.v) < 0.0005) at.v = target.v
    if (at.leaving) {
      at.amount *= Math.exp(-dt / 75)
      if (at.amount < 0.002) { at.leaving = null; at.amount = 0 }
    }
    if (reduced) hv.amt = hv.target
    else hv.amt += (hv.target - hv.amt) * (1 - Math.exp(-dt / 110))
    if (Math.abs(hv.target - hv.amt) < 0.002) hv.amt = hv.target
    if (hv.amt === 0 && hv.target === 0) {
      hv.id = hv.next
      hv.next = null
      if (hv.id !== null) hv.target = 1
    }
    const moving = at.v !== target.v || !!at.leaving || hv.amt !== hv.target
    if (!moving) last = 0
    out.push({ dir: at.dir, v: at.v, leaving: at.leaving ?? '', amount: at.amount, hid: hv.id ?? '', amt: hv.amt, htarget: hv.target, next: hv.next ?? '', ghost, moving })
  }
  return out
}

function path({ dir, v, isFocus, full, was }) {
  const ac = Z.agentClick(dir, v, isFocus)
  const ic = Z.itemClick(dir, v)
  const enter = dir === 'agents' ? v > 2.85 : v > 0.85
  const stay = was !== '' && was === (dir === 'agents' ? 'agent' : 'item') && (dir === 'agents' ? v > 2.4 : v > 0.4)
  const fullKind = was !== '' && was !== (dir === 'agents' ? 'agent' : 'item') ? '' : enter || stay ? (dir === 'agents' ? 'agent' : 'item') : ''
  return {
    derive: Z.derive(dir, v),
    nearest: Z.nearestStop(dir, v),
    bar: Z.barStop(dir, v),
    side: Z.barSide(dir, v) ?? '',
    newAt: Z.newAtStop(dir, v, full) ?? '',
    out: Z.stepOut(dir, v),
    settle: Z.settle(dir, v),
    clamp: Z.clampTo(dir, v),
    pops: Z.popsCard(dir, v, full),
    agent: { kind: ac.kind, v: ac.v ?? 0 },
    item: { kind: ic.kind, dir: ic.dir ?? '', v: ic.v ?? 0 },
    fullKind
  }
}

const el = () => ({ style: { setProperty() {}, removeProperty() {} }, dataset: {}, classList: { add() {}, remove() {}, toggle() {} } })
function paint({ model, st }) {
  const L = F.layoutOf(model, false)
  const agents = new Map(model.agents.map((a) => [a.id, { node: el(), cardl: el(), card: el(), av: el(), nm: el(), st: el(), cnt: el(), dft: null, body: null, reply: null, emp: null, dot: null, nmW: 60, stW: 40, cntW: 30, nmH: 18, stH: 13 }]))
  const els = { devices: el(), device: el(), scene: el(), panel: el(), wash: el(), label: el(), labelW: 120, labelH: 26, newCap: el(), agents, links: new Map(), items: new Map(), ties: new Map(), marks: new Map(), next: null, machine: el(), localAgents: el(), glow: el(), fold: el() }
  // The fold round a hovered agent and the light at rest (⋯ → Agent light) are drawn too.
  F.paint(model, L, els, { ...st, narrow: false, pan: 0, tilesPan: 0, shelf: 0, hover: st.hover ?? null, light: st.light, drag: null })
  const read = (e) => ({ t: e.style.transform ?? '', o: e._o ?? 1 })
  const faces = {}
  for (const [id, e] of agents) faces[id] = { node: read(e.node), av: { ...read(e.av), lift: e.av._l ?? 0 }, card: read(e.card) }
  const svg = (e) => ({ html: e._h ?? '', o: e._o ?? 1 })
  return { scene: read(els.scene), device: read(els.device), devices: read(els.devices), localAgents: read(els.localAgents), wash: read(els.wash), faces, glow: svg(els.glow), fold: svg(els.fold) }
}

const answer = ({ fn, args }) => {
  switch (fn) {
    case 'path':
      return path(args)
    case 'motion':
      return motion(args)
    case 'paint':
      return paint(args)
  }
  throw new Error('unknown fn ' + fn)
}

for await (const line of createInterface({ input: process.stdin })) {
  if (line.trim()) process.stdout.write(JSON.stringify(answer(JSON.parse(line))) + '\n')
}
