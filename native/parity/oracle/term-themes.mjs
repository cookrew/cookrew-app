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
// The Setup line's own screen (routing/SetupScreen.tsx · PHOSPHOR), the same by day and at
// night: its colours over xterm's defaults (ThemeService.ts · DEFAULT_ANSI_COLORS), read
// from both sources as they stand.
const setupSrc = readFileSync(repo + 'src/renderer/src/routing/SetupScreen.tsx', 'utf8')
const phosphor = Object.fromEntries([...setupSrc.match(/const PHOSPHOR = \{([^}]*)\}/)[1].matchAll(/(\w+):\s*'(#[0-9A-Fa-f]{6})'/g)].map((m) => [m[1], m[2].toLowerCase()]))
const ansi = [...readFileSync(repo + 'node_modules/@xterm/xterm/src/browser/services/ThemeService.ts', 'utf8').matchAll(/css\.toColor\('(#[0-9a-f]{6})'\)/g)].map((m) => m[1]).slice(4, 20)
const names = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite']
if (ansi.length !== 16 || !phosphor.background) throw new Error('setup theme: sources moved')
const setup = { ...Object.fromEntries(names.map((n, i) => [n, ansi[i]])), ...phosphor }
out['setup/day'] = out['setup/night'] = setup
writeFileSync(target, JSON.stringify(out, null, 1) + '\n')
console.log(Object.keys(out).length, 'themes →', target)
