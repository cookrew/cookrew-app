// The .tsx files the renderer reaches from main.tsx (and console.tsx): what the porting ledger counts.
import { build } from 'esbuild'
const r = await build({ absWorkingDir: new URL('../../../', import.meta.url).pathname, entryPoints: ['src/renderer/src/main.tsx', 'src/renderer/src/console-main.tsx'], outdir: '/tmp/crn-reach-out', bundle: true, write: false, metafile: true, logLevel: 'error', format: 'esm', platform: 'browser', loader: { '.png': 'empty', '.svg': 'empty', '.css': 'empty', '.woff2': 'empty', '.woff': 'empty', '.ttf': 'empty', '.mp3': 'empty', '.wav': 'empty', '.jpg': 'empty', '.webp': 'empty' }, external: ['electron'] })
const ins = Object.keys(r.metafile.inputs).filter((f) => f.startsWith('src/renderer/src/') && f.endsWith('.tsx')).map((f) => f.slice('src/renderer/src/'.length))
console.log(JSON.stringify(ins))
