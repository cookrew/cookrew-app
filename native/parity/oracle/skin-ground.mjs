// The skins' grounds as Chrome draws them: skin-look.ts's own texture layers
// (layered(texture, false)) on the paper, a 640×400 page at 1×, one picture
// per skin and scheme → native/parity/ref/skin-<id>-<day|night>.png, the
// references app/skin_ground_parity_test.go holds the MyGo ground to.
//
//   node native/parity/oracle/skin-ground.mjs   (needs Google Chrome; its own profile in a temp dir)
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const ref = fileURLToPath(new URL('../ref/', import.meta.url))
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const [W, H] = [640, 400]
const entry = `
  import { LOOKS, paletteOf } from './src/renderer/src/skins/skin-look'
  export const grounds = () => Object.keys(LOOKS).flatMap((id) => {
    const look = LOOKS[id]
    const schemes = [look.light && 'day', look.dark && 'night'].filter(Boolean)
    return schemes.map((scheme) => {
      const p = paletteOf(id, scheme === 'night')
      return { id, scheme, paper: p.paper, layers: look.texture(p) }
    })
  })`
const { outputFiles: [b] } = await build({ absWorkingDir: repo, stdin: { contents: entry, resolveDir: repo, loader: 'ts' }, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error', external: ['@xterm/xterm'] })
const { grounds } = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
const tmp = mkdtempSync(join(tmpdir(), 'skin-ground-'))
try {
  for (const g of grounds()) {
    // skin-look.ts · layered(texture, false), written out as the stylesheet does.
    const css = {
      'background-color': g.paper,
      'background-image': g.layers.map((l) => l.image).join(', '),
      'background-size': g.layers.map((l) => l.size ?? 'auto').join(', '),
      'background-position': g.layers.map((l) => l.position ?? '0 0').join(', '),
      'background-repeat': g.layers.map((l) => l.repeat ?? 'repeat').join(', ')
    }
    const html = `<!doctype html><html><head><style>html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden}body{${Object.entries(css).map(([k, v]) => `${k}:${v}`).join(';')}}</style></head><body></body></html>`
    const page = join(tmp, `${g.id}-${g.scheme}.html`)
    writeFileSync(page, html)
    const out = join(ref, `skin-${g.id}-${g.scheme}.png`)
    execFileSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', `--user-data-dir=${join(tmp, 'profile')}`, `--window-size=${W},${H}`, `--screenshot=${out}`, 'file://' + page], { stdio: 'ignore' })
    console.log(out)
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}
