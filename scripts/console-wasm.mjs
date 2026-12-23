// THE WASM CONSOLE'S DEPLOY: a MyGo web build (`go tool mygo build -platform web`, native/build/web)
// made into console.cookrew.dev's static files. The input directory is untouched.
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { brotliCompressSync, constants as zlibConstants } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'
import { consoleHeaders, relayOriginsFrom, withIntegrity } from './console-host-files.mjs'
import { consoleWorkerSource } from './console-sw.mjs'
import { consoleNoteConnect } from './console-note-connect.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const input = resolve(process.argv[2] ?? join(root, 'native/build/web'))
const output = resolve(process.argv[3] ?? join(root, 'out/console-wasm'))
const version = process.env.COOKREW_CONSOLE_VERSION
if (!version || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) throw new Error('set COOKREW_CONSOLE_VERSION (without the tag’s v)')
if (existsSync(output)) throw new Error(`output already exists: ${output}`)

const local = process.env.COOKREW_CONSOLE_LOCAL === '1'
// Verification only: COOKREW_CONSOLE_PAGE=machine leaves out the console mode, so the same shell
// opens one machine (?machine=…) and the replica stage can be driven by parity/p2-replica-check.mjs.
// COOKREW_CONSOLE_PAGE=lan is A MACHINE'S OWN PAGE (scripts/lan-page-build.mjs): packaged into the app
// and served by its LAN server (mobile-server.ts), its API this origin (<meta name="cookrew-machine">,
// connect_web.go · lanClient), where the React renderer's remote mode used to be.
const page = process.env.COOKREW_CONSOLE_PAGE ?? 'console'
if (page !== 'console' && page !== 'lan' && (page !== 'machine' || !local)) throw new Error('COOKREW_CONSOLE_PAGE=machine is for local checks only')
const lan = page === 'lan'
const origin = (name, fallback) => {
  const url = new URL(process.env[name] || fallback)
  if (relayOriginsFrom(url.origin, local).length !== 1 || url.href !== url.origin + '/') {
    throw new Error(`${name} must be a bare origin`)
  }
  return url.origin
}
const api = origin('COOKREW_API_ORIGIN', 'https://api.cookrew.dev')
const auth = origin('COOKREW_AUTH_ORIGIN', 'https://auth.cookrew.dev')
const relays = relayOriginsFrom(process.env.COOKREW_RELAY_ORIGINS, local)
const wasmNames = readdirSync(input).filter((name) => name.endsWith('.wasm'))
const html = readFileSync(join(input, 'index.html'), 'utf8')
const loader = /<script src="wasm_exec\.js"><\/script>\s*<script>[\s\S]*?<\/script>/g
if (wasmNames.length !== 1 || !html.includes(`fetch("${wasmNames[0]}")`) || [...html.matchAll(loader)].length !== 1 || !html.includes('</head>')) {
  throw new Error('unexpected MyGo web output')
}
const wasm = readFileSync(join(input, wasmNames[0]))
if (wasm.subarray(0, 8).toString('hex') !== '0061736d01000000') throw new Error('invalid Wasm header')
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const shards = []
const shardSize = 8 * 1024 * 1024 // Pages allows at most 25 MiB in a single file.
mkdirSync(join(output, 'assets/wasm'), { recursive: true })
function assetName(name, ext, bytes) {
  return `/assets/${name}.${digest(bytes)}.${ext}`
}
function writeAsset(name, ext, bytes) {
  const file = assetName(name, ext, bytes)
  writeFileSync(join(output, file), bytes)
  return file
}
for (let offset = 0; offset < wasm.length; offset += shardSize) {
  const part = wasm.subarray(offset, offset + shardSize)
  if (lan) {
    // The app ships only the brotli copy, under the part's own name + .br (mobile-server.ts ·
    // servePageAsset sends it as is, or unpacks it for a reader that takes no brotli): the raw
    // parts were 40 MB of every download. Compressing at request time would stall the daemon.
    const file = assetName('wasm/cookrew', 'wasm', part)
    writeFileSync(join(output, `${file}.br`), brotliCompressSync(part, {
      params: {
        [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
        [zlibConstants.BROTLI_PARAM_LGWIN]: 24,
        [zlibConstants.BROTLI_PARAM_SIZE_HINT]: part.length
      }
    }))
    shards.push(file)
    continue
  }
  shards.push(writeAsset('wasm/cookrew', 'wasm', part))
}
const runtime = writeAsset('wasm_exec', 'js', readFileSync(join(input, 'wasm_exec.js')))
// The replica stage's bundle: not on the first load. The page names it in
// <meta name="cookrew-replica"> and the Go view adds its <script> the first time
// a browser card shows (native/app/p2_replica_js.go · p2ReplicaLoad); no JS eval.
// Minified here, whitespace and syntax (0.81 MB → 0.51): the checked-in file stays readable. Its
// global (P2ReplicaBundle) and every name stay.
const replicaBytes = Buffer.from(transformSync(readFileSync(join(root, 'native/app/p2_replica_stage.js'), 'utf8'), { minifyWhitespace: true, minifySyntax: true, legalComments: 'none' }).code)
const replica = writeAsset('replica', 'js', replicaBytes)
// Pinned like the page's own scripts (withIntegrity): the Go view sets it on the <script> it adds.
const replicaIntegrity = `sha384-${createHash('sha384').update(replicaBytes).digest('base64')}`
const boot = writeAsset('console-boot', 'js', `
// MyGo v0.10's web backend makes its no-op .catch handlers with new Function(""),
// which the console's policy (no 'unsafe-eval') refuses, and the Go program dies on the
// first font. That one call gets a shared no-op; any other source still meets the policy.
const NOOP = () => {}
globalThis.Function = new Proxy(Function, {
  construct(target, args, newTarget) {
    if (args.length === 1 && args[0] === '') return NOOP
    return Reflect.construct(target, args, newTarget)
  }
})
async function start() {
  // Every part is asked for at once (one round trip, not one per part) and read in order.
  const urls = ${JSON.stringify(shards)}
  const parts = urls.map((url) => {
    const part = fetch(url)
    part.catch(() => {}) // a failed part is reported where it is read
    return part
  })
  let reader
  const body = new ReadableStream({
    async pull(controller) {
      while (reader || parts.length) {
        if (!reader) {
          const response = await parts.shift()
          if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'application/wasm' || !response.body) {
            throw new Error('Could not download a console module part')
          }
          reader = response.body.getReader()
        }
        const {value, done} = await reader.read()
        if (!done) { controller.enqueue(value); return }
        reader.releaseLock()
        reader = undefined
      }
      controller.close()
    },
    cancel(reason) { return reader?.cancel(reason) }
  })
  const go = new Go()
  const {instance} = await WebAssembly.instantiateStreaming(new Response(body, {headers: {'Content-Type': 'application/wasm'}}), go.importObject)
  await go.run(instance)
}
start().catch((error) => {
  const message = document.createElement('p')
  message.className = 'error'
  message.setAttribute('role', 'alert')
  message.textContent = 'The app did not load: ' + error.message
  document.body.replaceChildren(message)
})
`)
// A machine's own page is a phone's (the React remote mode's boot pinned this): the canvas pinches
// itself, and a keyboard must not resize the layout and the PTY it shares (owner, 2026-11-01).
const LAN_VIEWPORT = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, interactive-widget=resizes-visual'
const viewport = /<meta name="viewport" content="[^"]*" \/>/
if (lan && !viewport.test(html)) throw new Error('unexpected MyGo web output: no viewport')
const shell = (lan ? html.replace(viewport, `<meta name="viewport" content="${LAN_VIEWPORT}" />`) : html).replace('href="icon.png"', 'href="/icon-192.png"').replace(loader,
  [runtime, boot].map((file) => `<script src="${file}" defer></script>`).join('\n    '))
  .replace('</head>', `  ${page === 'machine' ? '' : lan ? '<meta name="cookrew-machine" content="self" />\n    ' : '<meta name="cookrew-mode" content="console" />\n    '}<meta name="cookrew-replica" content="${replica}" data-integrity="${replicaIntegrity}" />
    <meta name="cookrew-api" content="${api}" />
    <meta name="cookrew-auth" content="${auth}" />
    <meta name="cookrew-relays" content="${relays.join(',')}" />
    <link rel="manifest" href="/manifest.webmanifest" />
  </head>`)
const pinned = withIntegrity(shell, (file) => readFileSync(join(output, file)))
const build = digest(pinned).slice(0, 16)
const write = (file, value) => writeFileSync(join(output, file), value)
write('index.html', pinned.replace('</head>', `  <meta name="cookrew-build" content="${build}" />\n  </head>`))
write('version.json', JSON.stringify({ version, build }) + '\n')
const publicDir = join(root, 'resources/console-public')
const icons = ['manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png']
for (const file of icons) cpSync(join(publicDir, file), join(output, file))
// A machine's own page is served by the machine (its headers are mobile-server.ts's) and registers
// no worker (only the console does, console_web.go); the rest is console.cookrew.dev's.
if (!lan) {
  write('note-connect.html', consoleNoteConnect(api))
  cpSync(join(publicDir, 'note-connect.js'), join(output, 'note-connect.js'))
  write('_headers', consoleHeaders({ api, local, relays })
    .replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval'") +
    '\n/\n  Cache-Control: no-cache\n\n/index.html\n  Cache-Control: no-cache\n')
  // Keep notifications and migration from the React worker. Only pre-cache the small shell.
  write('sw.js', consoleWorkerSource({ version: `${version}-wasm-${build}`, assets: [runtime, replica, boot, ...icons.map((file) => `/${file}`)], wasmShards: true }))
}
console.log(`Wasm console ${version} (${build}): ${wasm.length} bytes in ${shards.length} immutable parts → ${output}`)
