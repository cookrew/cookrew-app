// A real registry for the side copy's QA, with a fresh database the runner supplies.
// Password-only (secondStep: 'legacy'), as tests/login-registry-e2e.test.ts uses it: the
// flow under test is registration → sign-in, not the passkey rung.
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
