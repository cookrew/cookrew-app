// The current renderer's look as data for the MyGo views: each skin's picker
// swatch and every --sumi-* token, day and night. Generated, never copied:
//
//   node native/parity/oracle/skins.mjs --write     → native/app/tokens.json
//
// Drawn skins come from skin-look.ts · sumiTokens(paletteOf(...)); ink (the
// default, Paper) from zoom/ink-theme.css, its :root and its dark block.
// Root keeps ink's tokens with its own swatch until root-theme.css is ported.
import { build } from 'esbuild'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const target = fileURLToPath(new URL('../../app/tokens.json', import.meta.url))
const { outputFiles: [bundle] } = await build({
  absWorkingDir: repo,
  stdin: {
    resolveDir: repo,
    contents: `
      import { SKINS, skinInfo, skinVI } from './src/shared/skins';
      import { skinSwatch, sumiTokens, paletteOf, isDrawnSkin } from './src/renderer/src/skins/skin-look';
      export default Object.fromEntries(SKINS.map(({ id, mode }) => {
        const at = (night) => ({ swatch: skinSwatch(id, night), tokens: isDrawnSkin(id) ? sumiTokens(paletteOf(id, night), skinInfo(id).accent) : null });
        return [id, { mode, vi: skinVI(id), light: at(mode === 'dark'), dark: at(mode !== 'light') }];
      }));`
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'error'
})
const { default: skins } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`)

// ink-theme.css: the first :root block is day, the block under prefers-color-scheme: dark is night.
const css = readFileSync(repo + 'src/renderer/src/zoom/ink-theme.css', 'utf8')
const block = (from) => {
  const at = css.indexOf('{', from)
  const end = css.indexOf('}', at)
  return Object.fromEntries([...css.slice(at, end).matchAll(/(--sumi-[\w-]+)\s*:\s*([^;]+);/g)].map(([, k, v]) => [k, v.trim()]))
}
const day = block(css.indexOf(':root'))
const night = block(css.indexOf(":root[data-scheme='auto']"))
if (Object.keys(day).length < 25 || Object.keys(night).length < 25) throw new Error('ink-theme.css: blocks not found')
for (const id of Object.keys(skins)) {
  if (skins[id].light.tokens) continue
  skins[id].light.tokens = id === 'root' ? night : day
  skins[id].dark.tokens = night
}

// Only the tokens the views read, without the prefix.
for (const s of Object.values(skins))
  for (const scheme of ['light', 'dark'])
    s[scheme].tokens = Object.fromEntries(Object.entries(s[scheme].tokens).filter(([k]) => k.startsWith('--sumi-')).map(([k, v]) => [k.slice(7), v]))

const json = JSON.stringify(skins, null, 1) + '\n'
if (process.argv.includes('--write')) writeFileSync(target, json)
else process.stdout.write(json)
