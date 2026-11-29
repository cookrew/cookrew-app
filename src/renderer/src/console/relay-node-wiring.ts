/**
 * THE CONSOLE'S HALF OF STANDALONE RELAY NODES, MADE ONCE AT BOOT
 * (console-wiring.ts).
 *
 * A caller pass is asked of the registry's API host, with the console session as
 * a Bearer (the same way the console asks /v2 anything), and no cookie. The
 * session goes there and nowhere else: what a node is shown is the pass
 * (path/relay-node-line.ts). Only the relay origins the page was built with are
 * taken (console-config.ts · relayOrigins). Signed out, every pass and every
 * machine's node is let go, so nothing is kept for whoever signs in next.
 */
import { CROSS_ORIGIN_NO_COOKIE } from '../data-plane'
import { CALLER_PASS_PATH, createCallerPasses, type CallerPassAsk } from '../path/relay-caller-pass'
import { configureRelayNodes, forgetRelayNodes } from '../path/relay-node-book'

/** A registry that takes the ask and never answers is one that did not answer. */
const PASS_ANSWER_MS = 20_000

export interface RelayPassAskDeps {
  readonly apiOrigin: string
  /** The console session, renewed if it is about to end; null when signed out. */
  readonly token: () => Promise<string | null>
  readonly fetchImpl?: typeof fetch
}

export function relayPassAsk(deps: RelayPassAskDeps): CallerPassAsk {
  const fetchImpl = deps.fetchImpl ?? ((input, init) => fetch(input, init))
  return async (body) => {
    const token = await deps.token()
    if (token === null || token === '') return null
    return fetchImpl(`${deps.apiOrigin}${CALLER_PASS_PATH}`, {
      method: 'POST',
      // No `cache: 'no-store'`: it would cost a preflight on every call (data-plane.ts · CROSS_ORIGIN_NO_COOKIE).
      ...CROSS_ORIGIN_NO_COOKIE,
      redirect: 'error',
      signal: AbortSignal.timeout(PASS_ANSWER_MS),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })
  }
}

export interface RelayNodeSession {
  fresh(): Promise<string | null>
  get(): { readonly status: string }
  subscribe(listener: () => void): () => void
}

export interface RelayNodeWiring {
  readonly apiOrigin: string
  readonly relayOrigins: readonly string[]
  readonly session: RelayNodeSession
}

export function wireRelayNodes(deps: RelayNodeWiring): void {
  const passes = createCallerPasses({ ask: relayPassAsk({ apiOrigin: deps.apiOrigin, token: () => deps.session.fresh() }) })
  configureRelayNodes({ allowedOrigins: deps.relayOrigins, passes })
  deps.session.subscribe(() => {
    if (deps.session.get().status === 'signed-out') forgetRelayNodes()
  })
}
