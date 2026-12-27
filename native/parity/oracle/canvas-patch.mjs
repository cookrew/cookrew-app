// shared/canvas-patch.ts as the oracle for core/source/canvas_doc.go: a run of random changes to a canvas, each as the
// store makes it (a new canvas, every node nobody touched the same object). argv: seed, steps. stdout, a JSON a line:
// {whole} the canvas it begins with, then {patch, whole} for each step.
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [b] } = await build({ absWorkingDir: repo, entryPoints: ['src/shared/canvas-patch.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' })
const { canvasPatch } = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)

let seed = Number(process.argv[2])
const steps = Number(process.argv[3])
const rand = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648), Math.floor((seed / 2147483648) * n))
let made = 0
const words = () => ['a', 'he said "git": no', 'ünï 日本 \u2028 <b>&', '{"id":"x"}', '', 'x'.repeat(rand(400))][rand(6)]
const node = () => {
  const id = `n${(made += 1)}`
  const at = { x: rand(900), y: rand(900) }
  return [
    { id, kind: 'note', name: words(), position: at, content: words() },
    { id, kind: 'terminal', name: words(), position: at, cwd: `/w${rand(3)}`, recruitedBy: null },
    { id, kind: 'browser', name: words(), position: at, url: 'https://a.example/', tabs: [{ id: 't', url: 'https://a.example/', title: words() }] }
  ][rand(3)]
}
const pick = (list) => list[rand(list.length)]
const change = (s) => {
  const some = s.nodes.length > 0 ? pick(s.nodes).id : null
  const at = rand(s.nodes.length + 1)
  switch (rand(12)) {
    case 0: return { ...s, nodes: [...s.nodes, node()] }
    case 1: return { ...s, nodes: s.nodes.filter((n) => n.id !== some) }
    case 2: return { ...s, nodes: s.nodes.map((n) => (n.id === some ? { ...n, name: words(), content: words() } : n)) }
    case 3: return { ...s, nodes: s.nodes.map((n) => (n.id === some ? { ...n } : n)) } // written with what was there
    case 4: return { ...s, nodes: [...s.nodes].sort(() => rand(3) - 1) }
    case 5: return { ...s, nodes: [...s.nodes.slice(0, at), node(), ...s.nodes.slice(at)] }
    case 6: return { ...s, connections: [...s.connections, { id: `c${(made += 1)}`, a: some ?? 'x', b: 'y' }] }
    case 7: return { ...s, connections: s.connections.slice(1) }
    case 8: return { ...s, name: words(), dirs: [`/w${rand(3)}`] }
    case 9: return { ...s, crewSlots: rand(2) ? { a: `${rand(9)}` } : undefined }
    case 10: return { ...s, nodes: [node(), node(), ...s.nodes.filter((_, i) => i % 3 !== 0)] }
    default: return { ...s, nodes: s.nodes.map((n) => (n.kind === 'browser' ? { ...n, tabs: [...n.tabs, { id: `${rand(99)}`, url: '', title: words() }] } : n)) }
  }
}
let state = { name: 'w', dir: '/w', dirs: ['/w'], nodes: Array.from({ length: 12 }, node), connections: [] }
const say = (line) => process.stdout.write(`${JSON.stringify(line)}\n`)
say({ whole: state })
for (let i = 1; i <= steps; i += 1) {
  let next = change(state)
  if (rand(5) === 0) next = change(change(next)) // told of several at once: one that came back
  say({ patch: canvasPatch(state, next, { from: `t${i}`, to: `t${i + 1}`, seq: `run.${i + 1}` }), whole: next })
  state = next
}
