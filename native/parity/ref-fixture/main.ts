// The site-demo's cast (scripts/site-demo/fixture), and a transcript for two
// of its agents, so the full view's chat look has turns to draw. The parity
// references are shot from this page (native/parity/ref-serve.mjs).
import { cookrew } from '@repo/src/renderer/src/api'
import { seed } from '@repo/scripts/site-demo/fixture/seed'
import transcript from './transcript.json'
import { installScene } from './scenes'

type Block = { id: string; ordinal: number; prompt: string; startedAt: number; endedAt: number; compacted: boolean; file: string }
const api = cookrew() as unknown as Record<string, unknown>
await seed(api as never, { page: `http://notes.example/release-notes.html` })
// P1 (ref-p1.mjs): ?scene=<name> answers the account and settings channels from account-scenes.json.
installScene(api, new URLSearchParams(location.search).get('scene'))
// P5 (ref-p5.mjs): ?fresh=gaps is the browser demo's fresh install, and nothing on this
// canvas is seen working, so its first run stays on its own screens (FirstRunScreens ·
// otherAgentEnds would step past preflight seeing the fixture's agents at work).
if (new URLSearchParams(location.search).get('fresh')) {
  api.listActivity = () => Promise.resolve([])
  api.onTerminalActivity = () => () => undefined
}
// P5 (ref-p5.mjs · guide): ?guide=1 lists another computer of the account, so the first
// run draws Your computers (routing/DevicesGuide.tsx); p5_parity_test.go reads the same file.
if (new URLSearchParams(location.search).get('guide')) {
  const list = (await import('./p5-guide.json')).default
  api.magpieRemoteList = async () => list
}

const of = (id: string): { blocks: Block[]; final: boolean } | null => (transcript.terminals as Record<string, { blocks: Block[]; final: boolean }>)[id] ?? null
const checkpoint = (b: Block) => ({ identity: b.id, ordinal: b.ordinal, startedAt: b.startedAt, endedAt: b.endedAt, promptHead: b.prompt.split('\n')[0], compacted: false, file: b.file })
const tail = (id: string) => {
  const t = of(id)
  if (!t || t.blocks.length === 0) return null
  const block = t.blocks[t.blocks.length - 1]
  return { block, final: t.final, ordinal: block.ordinal, total: t.blocks.length }
}
api.streamOpen = async (id: string) => {
  const t = of(id)
  return { index: (t?.blocks ?? []).map(checkpoint), tail: tail(id), backwardsCursor: null, source: 'file', anomalies: {}, rolledBack: [] }
}
api.streamIndex = async (id: string) => ({ checkpoints: (of(id)?.blocks ?? []).map(checkpoint), total: of(id)?.blocks.length ?? 0 })
api.streamBlocks = async (id: string, cursor: { after?: string; before?: string; limit?: number } = {}) => {
  const all = of(id)?.blocks ?? []
  const at = (identity?: string) => all.findIndex((b) => b.id === identity)
  let from = 0
  let to = all.length
  if (cursor.before) to = Math.max(0, at(cursor.before))
  if (cursor.after) from = at(cursor.after) + 1
  const limit = cursor.limit ?? 20
  const blocks = cursor.after ? all.slice(from, Math.min(to, from + limit)) : all.slice(Math.max(from, to - limit), to)
  return { blocks, total: all.length, source: 'file' }
}
api.streamTail = async (id: string) => tail(id)
api.streamMarks = async () => ({})
api.streamMark = async () => ({ ok: true })
// A shot that must change the api before the app first reads it (ref-p3.mjs · early) leaves its patch here.
const early = (globalThis as { __refPatch?: (a: Record<string, unknown>) => void }).__refPatch
if (early) early(api)
await import('@repo/src/renderer/src/main.tsx')
