// terminal-theme.ts · terminalTheme for every skin, light and night → native/app/term-themes.json
import { build } from 'esbuild'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const target = fileURLToPath(new URL('../../app/term-themes.json', import.meta.url))
const { outputFiles: [b] } = await build({ absWorkingDir: repo, entryPoints: ['src/renderer/src/terminal-theme.ts'], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error', loader: { '.png': 'empty', '.svg': 'empty', '.css': 'empty', '.woff2': 'empty' } })
const { terminalTheme } = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
const skins = Object.keys(JSON.parse(readFileSync(fileURLToPath(new URL('../../app/tokens.json', import.meta.url)), 'utf8')))
const out = {}
for (const skin of skins) for (const night of [false, true]) out[`${skin}/${night ? 'night' : 'day'}`] = terminalTheme(skin, night)
writeFileSync(target, JSON.stringify(out, null, 1) + '\n')
console.log(Object.keys(out).length, 'themes →', target)
