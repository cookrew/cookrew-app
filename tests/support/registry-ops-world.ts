import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { createRegistry } from '../../registry/src/server'
import { RegistryStore } from '../../registry/src/store'
import { TransparencyLog } from '../../registry/src/log'
import { createV2 } from '../../registry/src/v2-routes'
import type { V2Identity } from '../../registry/src/v2-http'
import { openOpsAudit } from '../../registry/src/ops-audit'
import type { OpsMount } from '../../registry/src/ops-routes'

/**
 * A REGISTRY WITH AN OPS OWNER, as production starts one: the owner's account
 * exists before the boot that names it (the panel mounts only then, security
 * review M1). `before` signs up on a first boot without the panel; the second
 * boot, on the same data, names the owner. Tokens from the first stay good.
 */

export const PASSWORD = 'correct horse battery staple'
export const JWK = { kty: 'OKP', crv: 'Ed25519', x: 'Zm9vYmFyZm9vYmFyZm9vYmFyZm9vYmFyZm9vYmFyYWE' }
export const DEVICE_NAME = 'Secret Mac Name'

export interface OpsWorld {
  readonly dir: string
  readonly origin: string
  readonly v2: V2Identity
  /** Session tokens of the accounts made before the boot, by username. */
  readonly tokens: Readonly<Record<string, string>>
  signUp(username: string): Promise<string>
  close(): Promise<void>
}

const listen = async (server: Server): Promise<string> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const shut = (server: Server): Promise<void> =>
  new Promise((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })

async function signUpAt(origin: string, username: string): Promise<string> {
  const response = await fetch(`${origin}/v2/accounts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: PASSWORD, device: { id: randomUUID(), kind: 'desktop', name: DEVICE_NAME, jwk: JWK } })
  })
  if (response.status !== 201) throw new Error(`sign-up ${username}: ${response.status}`)
  return ((await response.json()) as { session: { token: string } }).session.token
}

const v2Of = (dir: string, reserved: readonly string[] = []): V2Identity =>
  createV2(dir, { secondStep: 'legacy', limits: { accountsPerMinute: 1000, sessionsPerMinute: 1000 }, reserved })

export async function makeOpsWorld(ops: Omit<OpsMount, 'audit'>, before: readonly string[] = []): Promise<OpsWorld> {
  const dir = mkdtempSync(path.join(tmpdir(), 'ops-world-'))
  const tokens: Record<string, string> = {}
  if (before.length > 0) {
    const first = createRegistry({ store: new RegistryStore(dir), log: new TransparencyLog(dir), v2: v2Of(dir) })
    const at = await listen(first)
    for (const name of before) tokens[name] = await signUpAt(at, name)
    await shut(first)
  }
  const v2 = v2Of(dir, ops.owner === '' ? [] : [ops.owner])
  const server = createRegistry({ store: new RegistryStore(dir), log: new TransparencyLog(dir), v2, ops: { ...ops, audit: openOpsAudit(dir) } })
  const origin = await listen(server)
  return {
    dir,
    origin,
    v2,
    tokens,
    signUp: (username) => signUpAt(origin, username),
    close: async () => {
      await shut(server)
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
