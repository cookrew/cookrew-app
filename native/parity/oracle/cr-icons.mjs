// node native/parity/oracle/cr-icons.mjs → native/app/cr-icons.json
// The renderer's CrIcon set (icons.tsx) as SVG in currentColor, rendered from
// the component itself, for the card controls (card menu, pager, vault, turns).
import { build } from 'esbuild'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const target = fileURLToPath(new URL('../../app/cr-icons.json', import.meta.url))
const entry = `import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CrIcon } from './src/renderer/src/icons.tsx'
export const render = (name) => renderToStaticMarkup(createElement(CrIcon, { name }))`
const { outputFiles: [b] } = await build({ absWorkingDir: repo, stdin: { contents: entry, resolveDir: repo, loader: 'tsx' }, bundle: true, format: 'esm', platform: 'node', jsx: 'automatic', write: false, logLevel: 'error', external: ['react', 'react-dom'] })
const tmp = fileURLToPath(new URL('./.cr-icons.tmp.mjs', import.meta.url))
writeFileSync(tmp, b.text)
const { render } = await import(tmp)
const names = ['lock', 'prev', 'next', 'fork', 'close', 'bash', 'note', 'search', 'browser', 'agent', 'dot', 'expand', 'select',
  'check', 'caret-down', 'caret-right', 'plus', 'remote-desktop', 'device', 'mobile', 'watch',
  // The shell (M16): the ⋯ rows, the toasts' glyphs (event-log.ts META icons), the update rows.
  'more', 'summary', 'canvas', 'speaker', 'skin', 'terminal', 'arrow-up', 'arrow-down', 'demo', 'fullscreen', 'connect',
  // P2: the page's own head (BrowserLayer.tsx · New tab, Full screen / Exit, Minimize).
  'collapse', 'minimize',
  // A card's "open in browser" (M17 · nodes/OpenExternal.tsx).
  'external']
const out = {}
for (const name of names) {
  out[name] = render(name).replace('<svg class="cr-icon"', '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"').replace(/ aria-hidden="true"| focusable="false"/g, '')
}
writeFileSync(target, JSON.stringify(out, null, 1) + '\n')
const { unlinkSync } = await import('node:fs')
unlinkSync(tmp)
console.log(Object.keys(out).join(' '))
