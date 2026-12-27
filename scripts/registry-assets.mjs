// Generates registry/src/assets-bundle.ts from registry/assets/{*.js,fonts}.
//
// The registry ships as ONE esbuild bundle (a ConfigMap on the cluster, a
// single file under systemd), so anything it serves as a static asset has to
// travel inside that bundle. This turns the scripts of the pages it still
// serves (the sign-in page and the account page, both on the auth host) and
// the two fonts into string constants; the bundle build runs it first
// (`npm run registry:build`), and the generated file is committed so tests and
// type-checks see the same bytes production serves. The static site takes its
// fonts, and the version it names them by, from the same file (site-static.ts).
import { readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'acorn'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const assets = path.join(root, 'registry', 'assets')

const LINE_END = /[\n\r\u2028\u2029]/

/** Every token of a script or a module, as the parser itself reads them. */
function tokensOf(source, sourceType) {
  const tokens = []
  parse(source, { ecmaVersion: 'latest', sourceType, allowReturnOutsideFunction: true, onToken: tokens })
  return tokens
}

/** Each token's own text, and whether a line ends before it: all a parser reads of a program. */
function programOf(source, sourceType) {
  const tokens = tokensOf(source, sourceType)
  return tokens.map(({ start, end }, index) => {
    const lineEnded = index > 0 && LINE_END.test(source.slice(tokens[index - 1].end, start))
    return `${lineEnded ? '\n' : ''}${source.slice(start, end)}`
  })
}

/**
 * What stands between two tokens is blank space and comments. A line that ended there still ends
 * there, with the next token's indentation; the comments and the blank lines go.
 */
function between(gap, first) {
  if (LINE_END.test(gap)) return `${first ? '' : '\n'}${/[ \t]*$/.exec(gap)[0]}`
  return gap.trim() === '' ? gap : ' '
}

/**
 * The scripts and the modules lose their comments and blank lines on the way in: half of each file
 * is explanation, and the whole bundle has to fit one ConfigMap. Only what stands BETWEEN two
 * tokens is cut, found by a real parser, so every token (a template's text among them) ships byte
 * for byte. The result is read again, and has to be the program the source was.
 */
export function shipped(source, file) {
  const sourceType = file.endsWith('.mjs') ? 'module' : file.endsWith('.js') ? 'script' : null
  if (sourceType === null) return source
  const { text } = tokensOf(source, sourceType).reduce(
    (kept, { start, end }) => ({ text: kept.text + between(source.slice(kept.at, start), kept.at === 0) + source.slice(start, end), at: end }),
    { text: '', at: 0 }
  )
  const was = programOf(source, sourceType)
  const is = programOf(text, sourceType)
  if (was.length !== is.length || was.some((token, at) => token !== is[at])) throw new Error(`${file}: cutting its comments changed the program`)
  return text
}

/** name on the wire → source file, content type. */
const FILES = [
  // The account page (auth-host.ts · ACCOUNT_ASSETS).
  ['device-id.js', 'device-id.js', 'text/javascript; charset=utf-8'],
  ['site.js', 'site.js', 'text/javascript; charset=utf-8'],
  ['factors.js', 'factors.js', 'text/javascript; charset=utf-8'],
  ['step-up.js', 'step-up.js', 'text/javascript; charset=utf-8'],
  // The sign-in page (auth-host.ts · ASSETS).
  ['auth-kit.js', 'auth-kit.js', 'text/javascript; charset=utf-8'],
  ['auth-enrol.js', 'auth-enrol.js', 'text/javascript; charset=utf-8'],
  ['auth-step.js', 'auth-step.js', 'text/javascript; charset=utf-8'],
  ['auth-grant.js', 'auth-grant.js', 'text/javascript; charset=utf-8'],
  ['auth.js', 'auth.js', 'text/javascript; charset=utf-8'],
  ['nunito.woff2', 'fonts/nunito.woff2', 'font/woff2', 'base64'],
  ['jetbrains-mono.woff2', 'fonts/jetbrains-mono.woff2', 'font/woff2', 'base64'],
  ['note-page.html', '../../note-site/page.html', 'text/html; charset=utf-8'],
  ['note-board.mjs', '../../note-site/board.mjs', 'text/javascript; charset=utf-8'],
  ['note-rules.mjs', '../../note-site/rules.mjs', 'text/javascript; charset=utf-8'],
  ['note-local.mjs', '../../note-site/local.mjs', 'text/javascript; charset=utf-8'],
  ['five-page.html', '../../note-site/five.html', 'text/html; charset=utf-8'],
  ['note-five.mjs', '../../note-site/five.mjs', 'text/javascript; charset=utf-8'],
  ['note-five-rules.mjs', '../../note-site/five-rules.mjs', 'text/javascript; charset=utf-8'],
  ['swarm-page.html', '../../note-site/swarm.html', 'text/html; charset=utf-8'],
  ['note-swarm.mjs', '../../note-site/swarm.mjs', 'text/javascript; charset=utf-8'],
  ['note-swarm-rules.mjs', '../../note-site/swarm-rules.mjs', 'text/javascript; charset=utf-8'],
  ['host-page.html', '../../note-site/host.html', 'text/html; charset=utf-8'],
  ['table-page.html', '../../note-site/table.html', 'text/html; charset=utf-8'],
  ['table-frame.html', '../../note-site/table-frame.html', 'text/html; charset=utf-8'],
  ['note-host-kit.mjs', '../../note-site/host-kit.mjs', 'text/javascript; charset=utf-8'],
  ['note-host-blackjack.mjs', '../../note-site/host-blackjack.mjs', 'text/javascript; charset=utf-8'],
]

/** Every asset as the bundle carries it: a text one as it is served, a binary one in base64. */
export function bundledAssets() {
  return FILES.map(([name, file, type, encoding]) => {
    const raw = readFileSync(path.join(assets, file))
    return encoding === 'base64' ? { name, type, encoding, body: raw.toString('base64') } : { name, type, body: shipped(raw.toString('utf8'), file) }
  })
}

// TEXT TRAVELS GZIPPED, inflated once when the registry loads (unzip below): the
// bundle is one ConfigMap, under 1 MB, and the pages, scripts and modules it
// carries are text that shrinks to a third. A binary asset (a font) stays base64.
// gzip at level 9 with no name and no time is the same bytes every build.
function generated() {
  const entries = bundledAssets().map(({ name, type, encoding, body }) => {
    if (encoding === 'base64') return `  ${JSON.stringify(name)}: { type: ${JSON.stringify(type)}, body: ${JSON.stringify(body)}, encoding: 'base64' }`
    const packed = gzipSync(Buffer.from(body, 'utf8'), { level: 9 }).toString('base64')
    return `  ${JSON.stringify(name)}: { type: ${JSON.stringify(type)}, body: unzip(${JSON.stringify(packed)}) }`
  })
  const version = createHash('sha256').update(entries.join('\n')).digest('hex').slice(0, 12)
  return `// GENERATED by scripts/registry-assets.mjs — do not edit. Sources: registry/assets/.
import { gunzipSync } from 'node:zlib'

/** A text asset, gzipped in the bundle and inflated once here. */
const unzip = (packed: string): string => gunzipSync(Buffer.from(packed, 'base64')).toString('utf8')

/** A content hash of every asset: pages link /assets/x?v=… so a new bundle is never a stale script. */
export const ASSET_VERSION = ${JSON.stringify(version)}

export interface BundledAsset {
  type: string
  body: string
  /** Binary assets travel as base64; text ones as they are. */
  encoding?: 'base64'
}

export const ASSETS: Readonly<Record<string, BundledAsset>> = {
${entries.join(',\n')}
}
`
}

// Run as a command it writes the file; a test imports it to hold the committed file to its sources.
if (process.argv[1]?.endsWith('registry-assets.mjs')) {
  const out = generated()
  writeFileSync(path.join(root, 'registry', 'src', 'assets-bundle.ts'), out)
  console.log(`assets-bundle.ts: ${FILES.length} files, ${(out.length / 1024).toFixed(0)} KB`)
}
