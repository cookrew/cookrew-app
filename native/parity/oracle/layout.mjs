// The zoom view's geometry as the current renderer computes it, for
// native/app/zoom's oracle test. stdin: one JSON case per line
// {fn, args}; stdout: one JSON answer per line.
//
//   fn: crewOf | thumbsOf | deviceOf | gridColsFor | screenCols | machinesAt | shelfRow | tileOf
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const { outputFiles: [bundle] } = await build({
  absWorkingDir: repo,
  entryPoints: ['src/renderer/src/zoom/zoom-layout.ts'],
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  // Assets the module graph pulls in (avatars' logos, sheets) mean nothing here.
  loader: { '.png': 'empty', '.svg': 'empty', '.css': 'empty' },
  logLevel: 'error'
})
const L = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`)

const answer = ({ fn, args }) => {
  switch (fn) {
    case 'crewOf': {
      const r = L.crewOf(args.agents, args.narrow, args.cols || undefined, args.ties)
      return { at: r.at, next: r.next, box: r.box, rows: L.crewRows(args.agents, args.ties, args.cols || L.defaultCrewCols(args.narrow)).map((row) => ({ width: row.width, slots: row.slots.map((a) => (a ? a.id : null)) })) }
    }
    case 'thumbsOf':
      return L.thumbsOf(args.items, args.agents, args.narrow)
    case 'shelfRow':
      return L.shelfRow(args.shelf, args.scroll, args.k)
    case 'deviceOf':
      return L.deviceOf(args.ids, args.narrow, args.aspect, args.picked || undefined, args.size, args.fitCols || undefined)
    case 'gridColsFor':
      return L.gridColsFor(args.w, args.narrow, args.size)
    case 'screenCols':
      return L.screenCols(args.count, args.aspect)
    case 'machinesAt':
      return L.machinesAt(args.count, args.frame, args.narrow)
    case 'tileOf':
      return L.tileOf(args.narrow, args.cols)
  }
  throw new Error('unknown fn ' + fn)
}

for await (const line of createInterface({ input: process.stdin })) {
  if (line.trim()) process.stdout.write(JSON.stringify(answer(JSON.parse(line))) + '\n')
}
