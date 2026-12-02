// A real registry for the Wasm console's sign-in QA: one process, three hosts, as
// tests/auth-site-http.test.ts runs it — the site at http://localhost:<port>, the API at
// http://api.localhost:<port> (the console's calls, CORS for its origin only), the
// auth site at http://auth.localhost:<port> — and the console's origin let in.
// Password-only (secondStep: 'legacy'); a fresh database in the folder given.
//
//   node <bundled> <dir> <port> <console origin>
import { createRegistry } from '../../registry/src/server'
import { RegistryStore } from '../../registry/src/store'
import { TransparencyLog } from '../../registry/src/log'
import { IdentityService } from '../../registry/src/identity'
import { DoorStore } from '../../registry/src/doors'
import { StarStore } from '../../registry/src/stars'
import { createV2 } from '../../registry/src/v2-routes'

const [dir, portArg, consoleOrigin] = process.argv.slice(2)
const port = Number(portArg)
if (!dir || !port || !consoleOrigin) throw new Error('usage: <dir> <port> <console origin>')
const origin = `http://localhost:${port}`
const v2 = createV2(dir, {
  secondStep: 'legacy',
  origin,
  authOrigin: `http://auth.localhost:${port}`,
  apiOrigin: `http://api.localhost:${port}`,
  consoleOrigin,
  limits: { accountsPerMinute: 1000, sessionsPerMinute: 1000, oauthPerMinute: 1000, lookupsPerMinute: 1000, joinPerMinute: 1000 }
} as Parameters<typeof createV2>[1])
const server = createRegistry({
  store: new RegistryStore(dir),
  log: new TransparencyLog(dir),
  identity: new IdentityService(dir),
  doors: new DoorStore(dir, { allowPrivate: true }),
  stars: new StarStore(dir),
  origin,
  v2
})
server.listen(port, '127.0.0.1', () => process.stdout.write(`${origin}\n`))
