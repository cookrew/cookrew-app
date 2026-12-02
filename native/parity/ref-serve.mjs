// scripts/site-demo/serve.mjs, serving native/parity/ref-fixture: the demo cast with a transcript.
// node native/parity/ref-serve.mjs [port] — this repository's renderer on the synthetic fixture, port 5397 by default, its own cache.
// The release-notes page the browser card opens is served separately on 5398 (another origin):
//   python3 -m http.server 5398 --bind 127.0.0.1 --directory scripts/site-demo/pages
import { createRequire } from 'node:module'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const port = Number(process.argv[2] ?? process.env.REF_PORT ?? 5397)
const here = realpathSync(path.dirname(fileURLToPath(import.meta.url)))
const repo = path.resolve(here, '../..')
const require = createRequire(repo + '/package.json')
const { createServer } = await import(repo + '/node_modules/vite/dist/node/index.js')
const react = require('@vitejs/plugin-react')
const server = await createServer({
  configFile: false,
  root: path.join(here, 'ref-fixture'),
  publicDir: repo + '/src/renderer/public',
  cacheDir: realpathSync('/tmp') + '/cookrew-native-ref-vite' + (port === 5397 ? '' : '-' + port),
  // The console's relay keeps its machines in a private let (relay-machine-call.ts · browserMachines):
  // the fixture alone gets a way to hand it fake ones (ref-fixture/console.tsx · scene.gauges).
  plugins: [(react.default ?? react)(), {
    name: 'ref-relay-hook',
    transform: (code, id) => (id.endsWith('/src/renderer/src/relay-machine-call.ts') ? code + '\nexport const __refSetRelayMachines = (m) => { browserMachines = m }\n' : null)
  }],
  resolve: { alias: { '@repo': repo } },
  server: { port, strictPort: true, host: '127.0.0.1', hmr: false, fs: { allow: [repo, realpathSync(path.join(repo, 'node_modules'))] } }
})
await server.listen()
console.log(`reference fixture on http://127.0.0.1:${port}/`)
