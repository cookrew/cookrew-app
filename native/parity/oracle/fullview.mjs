// The full view's pure parts as the oracle for app/transcript_page.go and
// app/fullview_words.go: the transcript's paging (transcript.ts,
// TranscriptView.tsx, stream-reducer.ts · anchorFor), the rail's rows
// (stream-rows.ts), the deck's words (deck-words.ts, deck.ts), a translation's
// pieces and echo check, a prompt's pictures, and a secret's and a new card's
// name and spot. stdin: {fn, args} per line; stdout: {out} per line.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
globalThis.window ??= globalThis
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} }
const load = async (entry) => {
  const { outputFiles: [b] } = await build({
    absWorkingDir: repo, entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error',
    loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty', '.woff2': 'empty' }, jsx: 'automatic'
  })
  return import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
}
const t = await load('src/renderer/src/transcript.ts')
const tv = await load('src/renderer/src/TranscriptView.tsx')
const red = await load('src/renderer/src/stream/stream-reducer.ts')
const rows = await load('src/renderer/src/stream/stream-rows.ts')
const words = await load('src/renderer/src/stage/deck-words.ts')
const tr = await load('src/shared/translate.ts')
const check = await load('src/shared/translate-check.ts')
const pics = await load('src/shared/prompt-images.ts')
const secret = await load('src/shared/secret-slot.ts')
const make = await load('src/renderer/src/zoom/make-card.ts')

const fns = {
  space: (ids, blocks) => tv.transcriptIdentitySpace(ids, blocks),
  active: (ids, tops, top) => tv.activeIdentityForOffsets(ids, (id) => tops[String(id)], top),
  merge: (a, b) => t.mergeTrace(a, b),
  evict: (blocks, anchor, max) => t.evictTrace(blocks, anchor, max),
  prune: (blocks, total) => t.pruneToTotal(blocks, total),
  live: (blocks, tail) => t.withLiveTail(blocks, tail),
  atFrac: (ids, f) => t.identityAtFraction(ids, f),
  fracOf: (ids, id) => t.fractionOfIdentity(ids, id),
  refine: (prev, hs) => t.refineEstimate(prev, hs),
  bottom: (a, b, c) => t.isAtBottom(a, b, c),
  stick: (p, a, b, c) => t.shouldStick(p, a, b, c),
  anchor: (index, id, limit) => red.anchorFor(index, id, limit),
  rows: (index) => rows.rowsOfIndex(index),
  markers: (index, rolled) => rows.markersOfIndex(index, rolled),
  title: (row, mode) => rows.checkpointRowTitle(row, mode),
  age: (ms) => words.ageWords(ms),
  tokens: (n) => words.tokenWords(n),
  split: (text, limit) => tr.splitForTranslation(text, limit),
  echo: (src, out, code) => check.looksUntranslated(src, out, code),
  pics: (text) => pics.imagePathsIn(text),
  secret: (raw) => secret.secretNameFrom(raw),
  slots: (content) => secret.secretSlotsOf(content),
  free: (base, taken) => make.freeName(base, taken),
  spot: (nodes) => make.nextSpot(nodes)
}
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const q = JSON.parse(line)
  let out
  try {
    out = fns[q.fn](...q.args)
  } catch (error) {
    out = { thrown: String(error && error.message) }
  }
  process.stdout.write(JSON.stringify({ out: out === undefined ? null : out }) + '\n')
}
