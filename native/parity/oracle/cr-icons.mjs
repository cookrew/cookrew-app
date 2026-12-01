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
// Every name CrIconName lists (icons.tsx), read from the source so the set
// cannot fall behind the renderer's.
import { readFileSync } from 'node:fs'
const src = readFileSync(repo + 'src/renderer/src/icons.tsx', 'utf8')
const union = src.slice(src.indexOf('export type CrIconName'), src.indexOf('\n\n', src.indexOf('export type CrIconName')))
const names = [...union.matchAll(/\|\s*'([a-z-]+)'/g)].map((m) => m[1])
const out = {}
for (const name of names) {
  out[name] = render(name).replace('<svg class="cr-icon"', '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"').replace(/ aria-hidden="true"| focusable="false"/g, '')
}
writeFileSync(target, JSON.stringify(out, null, 1) + '\n')
const { unlinkSync } = await import('node:fs')
unlinkSync(tmp)
console.log(Object.keys(out).join(' '))
