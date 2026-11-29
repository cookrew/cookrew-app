import { readFileSync } from 'node:fs'
import type { BridgeDialer } from './canvas-bridge'
import { createCanvasRelay } from './canvas-relay'
import { LINE_PASS_PATH, createRelayPassCache, type LinePassIdentity, type PassAsk } from './relay-pass-line-cache'
import { createRelayPassLine, type PassLineFactory, type RelayPassLine } from './relay-pass-line'
import { createAutoRelayPassLine } from './relay-pass-line-auto'
import { RELAY_NODES_PATH, askRelayNodes } from './relay-pass-line-nodes'
import { loadRelayPassLineSetting, relayPassLinePath } from './relay-pass-line-setting'

/**
 * THE SECOND LINE FROM THE APP'S OWN ACCOUNTS — OR NOTHING.
 *
 * What index.ts calls, once, beside the original line:
 *
 *   const passLine = bootRelayPassLine({
 *     accounts,
 *     dial: loopbackDialer(MOBILE_PORT, undefined, relayLineHeaders()),
 *     log: (message) => console.error(`[cookrew] ${message}`)
 *   })
 *   passLine?.start()                 // beside canvasLink.start()
 *   passLine?.refresh()               // wherever canvasLink.refresh() runs
 *   passLine?.stop()                  // beside canvasLink.stop()
 *
 * ON BY DEFAULT (relay-pass-line-setting.ts). With no setting file the line is
 * auto (relay-pass-line-auto.ts): the registry is asked which relays there are
 * (GET /v2/me/relay-nodes) and the line is held at the first by id. A file
 * pinning a node holds that node only. A file that turns it off, or that says
 * anything else, is null: no request is made, no line is built and no timer
 * runs. The setting is read once, here; a change takes effect at the next
 * launch.
 *
 * THE ADDRESS IS THE REGISTRY'S, with each pass (`origin` in its 201, from the
 * operator's allow-list), never this Mac's guess, never the setting file's and
 * never the node list's. A registry that names none answers no line here.
 *
 * HELD UNDER THE SAME TWO CONDITIONS AS THE ORIGINAL LINE: a live session, and
 * the account's workspaces reachable. The pass is asked through
 * Accounts.authedResponse, so the session token stays inside the accounts
 * class; the token it hands back beside the response is dropped here, unread.
 */

export interface PassLineAccounts {
  account(): { readonly username: string; readonly deviceId: string; readonly workspacesReachable: boolean } | null
  sessionLive(): boolean
  authedResponse(
    pathname: string,
    init?: RequestInit
  ): Promise<{ readonly ok: true; readonly response: Response; readonly token?: string } | { readonly ok: false; readonly reason: string }>
}

export interface RelayPassLineBootDeps {
  readonly accounts: PassLineAccounts
  /** How a relayed request reaches the companion: the same dialer, and the same line marks, as the original line. */
  readonly dial: BridgeDialer
  readonly settingPath?: string
  readonly readFile?: (file: string) => string
  readonly log?: (message: string) => void
  /** canvas-relay.ts, unless a test stands in for it. */
  readonly build?: PassLineFactory
}

export function bootRelayPassLine(deps: RelayPassLineBootDeps): RelayPassLine | null {
  const log = deps.log ?? ((): void => undefined)
  const setting = loadRelayPassLineSetting(deps.settingPath ?? relayPassLinePath(), deps.readFile ?? ((file) => readFileSync(file, 'utf8')))
  if (!setting.on) {
    // Only a file that is there is ever off (no file is auto): it says why, once.
    log(`relay pass line: off (${setting.why})`)
    return null
  }
  const { accounts } = deps
  const identity = (): LinePassIdentity | null => {
    const account = accounts.account()
    return account === null ? null : { username: account.username, deviceId: account.deviceId }
  }
  const enabled = (): boolean => {
    const account = accounts.account()
    return account !== null && account.workspacesReachable && accounts.sessionLive()
  }
  // Response only: whatever else the accounts class answers, the token included, goes no further.
  const ask: PassAsk = async (init) => {
    const sent = await accounts.authedResponse(LINE_PASS_PATH, init)
    return sent.ok ? { ok: true, response: sent.response } : { ok: false, reason: sent.reason }
  }
  const build: PassLineFactory = deps.build ?? ((origin, credential) => createCanvasRelay({ origin, credential, dial: deps.dial, log }))
  const lineFor = (node: string): RelayPassLine =>
    createRelayPassLine({
      node,
      // Where the node answers comes with each pass, as an exact https origin. Never loopback: that is a test's alone.
      cache: createRelayPassCache({ node, ask, identity, log, allowLoopbackOrigin: false }),
      identity,
      enabled,
      build,
      log
    })
  try {
    if (setting.node !== null) return lineFor(setting.node)
    // No file: auto. The list is asked the same way as a pass, and the token is dropped the same way.
    const listAsk: PassAsk = async (init) => {
      const sent = await accounts.authedResponse(RELAY_NODES_PATH, init)
      return sent.ok ? { ok: true, response: sent.response } : { ok: false, reason: sent.reason }
    }
    return createAutoRelayPassLine({ list: () => askRelayNodes(listAsk), lineFor, enabled, log })
  } catch (error) {
    log(`relay pass line: off (${error instanceof Error ? error.message : String(error)})`)
    return null
  }
}
