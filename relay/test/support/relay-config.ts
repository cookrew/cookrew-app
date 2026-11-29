import { parseConfig, type RelayConfig } from '../../src/config'
import type { PublicJwk } from '../../src/config'
import { NODE_ID } from './pass-kit'
import type { TestTls } from './tls'

/**
 * The raw config file a test relay runs from: every listener on loopback, ports from the system.
 * A test box with pinned keys and no registry, so it says in so many words that no revocation
 * list is coming (registry.allowNoRevocations); a test of revocation brings its own key ring.
 */
export const rawTestConfig = (
  dir: string,
  tls: TestTls,
  pinned: readonly PublicJwk[],
  over: Record<string, unknown> = {}
): Record<string, unknown> => ({
  node: { name: 'Test Relay', id: NODE_ID },
  publicOrigin: 'https://localhost',
  listen: { https: '127.0.0.1:0', http: '127.0.0.1:0', health: '127.0.0.1:0' },
  tls: { cert: tls.certFile, key: tls.keyFile },
  registry: { pinnedKeys: pinned, allowNoRevocations: true },
  stateDir: dir,
  limits: { shutdownGraceMs: 200 },
  ...over
})

/** The same, validated the way the program validates it. */
export const testConfig = (...args: Parameters<typeof rawTestConfig>): RelayConfig => {
  const result = parseConfig(rawTestConfig(...args), {})
  if (!result.ok) throw new Error(`test config invalid:\n${result.errors.join('\n')}`)
  return result.config
}
