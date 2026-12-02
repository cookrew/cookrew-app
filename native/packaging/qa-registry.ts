// A real registry for packaged QA, with a fresh database supplied by the runner.
// This uses the password-only configuration from tests/login-registry-e2e.test.ts.
import type { AddressInfo } from 'node:net'
import { createRegistry } from '../../registry/src/server'
import { RegistryStore } from '../../registry/src/store'
import { TransparencyLog } from '../../registry/src/log'
import { IdentityService } from '../../registry/src/identity'
import { DoorStore } from '../../registry/src/doors'
import { StarStore } from '../../registry/src/stars'
import { createV2 } from '../../registry/src/v2-routes'

const dir = process.argv[2]
if (!dir) throw new Error('a private scratch directory is required')
const server = createRegistry({
  store: new RegistryStore(dir),
  log: new TransparencyLog(dir),
  identity: new IdentityService(dir),
  doors: new DoorStore(dir, { allowPrivate: true }),
  stars: new StarStore(dir),
  v2: createV2(dir, { secondStep: 'legacy' })
})
server.listen(0, '127.0.0.1', () => {
  process.stdout.write(`http://127.0.0.1:${(server.address() as AddressInfo).port}\n`)
})
