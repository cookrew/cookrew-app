import type { BookRow, HitlMark } from '../shared/hitl-book'
import { cameOverRelayLine, sealedV2Of } from './seal-proof'
import { passesSealedOnly, SEALED_ONLY_ERROR, type SealMarks } from './seal-marks'
import http from 'node:http'
import https from 'node:https'
import type net from 'node:net'
import type { Duplex } from 'node:stream'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { publishedLocalAddresses } from './local-interfaces'
import { MOBILE_PORT, MOBILE_HTTPS_PORT, OWN_PORTS } from './mobile-ports'
import {
  nodeIdOfRoute,
  nodeInScope,
  resolveScopedRoute,
  scopedRouteSupported
} from './mobile-slug-route'
import { agentStatus } from './herdr-agent-status'
import {
  endpointCertHosts,
  mobileEndpoints,
  trustedOriginsOf,
  type MobileEndpoint
} from './mobile-endpoints'
import { loadOrCreatePairingToken, rotatePairingToken } from './pairing-token'
import type { VersionPinRecord } from '../shared/version-pin'
import { readTailnetAsync, type CertHosts, type TailnetIdentity } from './tailscale'
import { existsSync, readFileSync } from 'node:fs'
import { powerSaveBlocker, screen } from 'electron'
import type { WorkspaceStore } from './store'
import type { GitInfo, RecoverResult, RestoreResult, WorkspaceState } from '../shared/model'
import type { PtyManager, PtySession } from './pty'
import type { VoiceEngine } from './voice'
import type { TurnTracker } from './turn-tracker'
import type { TurnRecord } from '../shared/turn'
import type { MachineCredit } from '../shared/fleet'
import type { EventLog } from './event-log'
import type { AgentRegistry } from './agent-registry'
import type { TraceReader } from './trace'
import type { BoardSources } from './board-index'
import type { DispatchService } from './dispatch'
import type { ThumbFrame } from './browser-thumb-cache'
import { X509Certificate } from 'node:crypto'
import { askTerminal, ownerSubmit } from './ask'
import {
  DeliveryError,
  deliverAndConfirm,
  replyText,
  terminalDeliveryDeps
} from './ask-delivery'
import { ASK_HTTP_STATUS, ASK_REMEDY } from '../shared/ask-outcome'
import { ensureCert, missingHosts, sansOf } from './cert'
import { liteStateJson } from './canvas-json'
import { handleMobileApi, MobileApiDeps, MobileOps, type ServeOps } from './mobile-api'
import type { LoopHealthSnapshot } from './loop-health'
import { holdSocketsOpen, presentedToken, readJson, respondJson, respondJsonText, STREAM_GZIP_HEADER } from './mobile-http'
import { companionAccepted } from './companion-gate'
import { cutOpenWith, openedWith } from './open-callers'
import { createPackedReader } from './packed-asset'
import { COMPANION_BOOTSTRAPS } from '../shared/lan-token-mode'
import { FixedWindowLimiter } from '../shared/fixed-window-limiter'
import { handleCallRoutes, type CallEndpointDeps } from './call-endpoints'
import { handlePathReportRoutes } from './path-report-routes'
import { handleSandboxRoutes } from './sandbox-host/routes'
import type { SandboxHost } from './sandbox-host/host'
import { handleShareRoutes } from './sandbox-share/routes'
import type { ShareSink } from './sandbox-share/sink'
import { handleGuestRequest, handleRoomRoutes, type RoomDoor } from './room/routes'
import { createTlsPortGate, httpsRedirectTarget } from './tls-port-gate'
import { sendBody } from './http-compress'
import { batchFrames, ownerBrowserIds, parseBatchIds, parseKnownVersions, scopedBrowserIds, scopedThumbLookup } from './browser-thumb-batch'
import {
  ADMIT_PER_MINUTE,
  handleIdentityRoutes,
  type MobileIdentityDeps
} from './mobile-identity-routes'
import { companionAccount } from './companion-account'
import { RELAY_MARKER } from './relay-base'
import { createOwnerDoor, fromOwnerDoor, type OwnerDoor } from './owner-door'
import { countAnswer } from './route-ledger'
import { isSealPath, routeSeal, type SealTerminus } from './canvas-seal-terminus'
import { takeRelayDevice, type RelayDevice } from './relay-device'
import { certFingerprint, reachAnswer, reachCard, type PublishState } from './reach'
import { applyCompanionCors } from './companion-cors'
import { companionHostsOf, LOOPBACK_HOSTS } from './companion-hosts'
import { refuseMisdirected, refuseMisdirectedUpgrade, relayedRequest } from './host-gate'
import { activeForwardGate, createForwardGate, setActiveForwardGate } from './name-forward'
import { createNameSni } from './name-sni'
import type { DesktopCert } from './desktop-cert'
import { handleFleetRoutes } from './fleet/routes'
import { openStream as openFleetStream } from './fleet/routes'
import { fleetServiceFor, prewarmFleet, type FleetMountOptions } from './fleet/mount'
import { turnHistoryOf } from './stream-adapters'
import { roomFleetView } from './fleet/member-fleet'
import { activityOnWire } from './activity-wire'
import { readMachineDisplay } from './machine-display'
import type { FleetService } from './fleet/service'
import { consoleOrigin } from './registry-origin'
import { CONSOLE_POINTER_CSP, consolePointerFor } from './console-pointer'
import { machineCopy } from '../shared/machine-words'

/** What the fleet feed needs from this server: its app version, and the token to scrub by value. */
const levelsOptions = (deps: MobileServerDeps): FleetMountOptions => ({
  appVersion: () => deps.appVersion?.() ?? null,
  tokens: () => [activePairingToken ?? deps.pairingToken],
  display: () => readMachineDisplay(() => screen),
  credit: () => deps.credit?.() ?? null,
  observe: (ms) => deps.fleetBuilt?.(ms),
  turnsOf: (terminalId) => turnHistoryOf(deps, terminalId),
  onMarkWrite: (listener) => deps.stream?.onMarkWrite?.(listener) ?? (() => {}),
  ...(deps.fleetRestFile ? { restKeptFile: deps.fleetRestFile } : {})
})

/** The deps the companion server was started with: the window's zoom fleet feed shares its fleet service. */
let levelsDeps: MobileServerDeps | null = null

/**
 * The owner's own door (owner-door.ts): this server's handler for the owner's
 * window, in process. Null until the server starts; the window is told so (503)
 * rather than left waiting.
 */
let ownerDoor: OwnerDoor | null = null

/** One request of the owner's window, answered by the handler every listener runs. */
export function ownerDoorFetch(request: Request): Promise<Response> {
  if (ownerDoor === null) {
    return Promise.resolve(
      new Response(JSON.stringify({ error: 'starting' }), { status: 503, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
    )
  }
  return ownerDoor.handle(request)
}

/**
 * This desktop's fleet service — the one the companion's /api/fleet routes
 * serve — for the window's zoom navigator (zoom-fleet.ts). Null before the
 * server starts, or when the board is not wired.
 */
export function localFleetService(): FleetService | null {
  return levelsDeps ? fleetServiceFor(levelsDeps, levelsOptions(levelsDeps)) : null
}

// Re-exported so existing importers keep their import path; the constants
// themselves live in an Electron-free module so pure code can use them.
export { MOBILE_PORT, MOBILE_HTTPS_PORT } from './mobile-ports'

let httpsReady = false

/**
 * REACH v2.1 — the trusted certificate this Mac holds, or null.
 *
 * Module state beside the pairing token and for the same reason: the endpoint
 * list, the origin allow-list and the reach card are read by `cookrew mobile`,
 * by index.ts and by the routes here, none of which hold the server's deps.
 * Null before the server starts, and null for ever on a Mac with no account —
 * every reader treats that as "the self-signed certificate, as always".
 */
let nameCert: DesktopCert | null = null

/**
 * The active pairing token (C1), minted per app run by startMobileServer and
 * surfaced to the phone via the `?token=` query on mobileUrls(). Null before
 * the server starts (mobileUrls then returns tokenless loopback URLs).
 */
let activePairingToken: string | null = null

/**
 * The active WALL token (TV wall, P8). Separate from the pairing token on
 * purpose: the wall URL is pasted into a Home Assistant script and lives on a
 * always-on TV, so it must be revocable and scopeable WITHOUT invalidating
 * every paired phone. Minted per run like the pairing token unless the caller
 * injects one (`deps.wallToken`).
 */
let activeWallToken: string | null = null
/**
 * DOES THE ROOT TOKEN STILL OPEN EVERY ROUTE (v3, V3-21 · H2)?
 *
 * THE DEFAULT IS THE BUILD'S OWN FACT, not an environment variable. It was
 * `true` here and lowered only by `COOKREW_LAN_TOKEN_STRICT`, a string set in
 * no config and no running environment — so the demotion was off in every
 * build that shipped while the product's copy told the owner it was on. The
 * answer now comes from shared/lan-token-mode.ts, which the revoke SENTENCE
 * reads too, so the two cannot disagree again (tests/lan-revoke-contract).
 *
 * `deps.perDeviceOnly` survives as an override for QA and for a test that
 * wants the strict world before the build has it. An override is honest; a
 * switch that is the only way to reach the secure path is not.
 */
let rootEverywhere = !COMPANION_BOOTSTRAPS

/**
 * HOW OFTEN ONE CREDENTIAL MAY ADMIT A DEVICE (mobile-identity-routes.ts).
 * Module scope because a per-request limiter bounds nothing, and per process
 * because a restart forgiving everyone is the right trade for a burst bound.
 */
const admitLimiter = new FixedWindowLimiter(ADMIT_PER_MINUTE)

/** SAN list of the cert actually in use; empty until HTTPS starts. */
let certSans: string[] = []

/**
 * SHA-256 of the DER of the cert actually in use, null until HTTPS starts.
 *
 * Kept at module scope because the cert Buffer was function-local and the
 * reach card needs the fingerprint of the cert BEING SERVED, not of whatever
 * ensureCert would return if asked again. watchTailnetCert can swap the
 * context mid-run, and a published pin that outlives the cert it names turns
 * every direct path into a refusal.
 */
let activeCertFp: string | null = null

/** Active power-save-blocker id, boxed so tests can reset it. */
const powerBlockerId: { current: number | null } = { current: null }

export interface MobileServerDeps {
  store: WorkspaceStore
  /** The app's version for the fleet snapshot; injected so this listener never imports electron's app. */
  appVersion?: () => string
  /** Today's Cookrew Cloud model credit for the fleet snapshot (fleet/machine-credit.ts); absent, none is said. */
  credit?: () => MachineCredit | null
  ptys: PtyManager
  /**
   * Bring back an agent that is not running — slept by the idle sweep or
   * offline for any other reason (agent-wake.ts) — resolving with its session
   * once it is ready for input; undefined when it is no terminal card or would
   * not start. Absent (tests, embedders): a missing PTY stays a 404.
   */
  wakeAgent?: (terminalId: string) => Promise<PtySession | undefined>
  /**
   * The owner's words to a card as they go (room/room-service.ts · ownerPrompt): to a shared card, under the
   * Room's context line. Absent (no room here, tests, embedders): as they are.
   */
  roomPrompt?: (terminalId: string, text: string) => Promise<string>
  /** Keys for an offline or waking agent, held until it is up (agent-wake.ts · hold). */
  holdInput?: (terminalId: string, data: string) => boolean
  voice: VoiceEngine
  turns: TurnTracker
  /** Observability event log + agent roster (mobile query endpoints). */
  events: EventLog
  /** The HITL book's machine half (hitl-marks.ts), handed on to mobile-api.ts whole. */
  hitl?: { cutoff: () => number; book: () => { cutoff: number; rows: BookRow[] }; mark: (marks: HitlMark[]) => number }
  /** Browser handoffs (browser-handoff.ts), handed on to mobile-api.ts whole. */
  handoffs?: MobileApiDeps['handoffs']
  /** The phone app's line of notifications (note-line.ts), handed on to mobile-api.ts whole. */
  noteLine?: MobileApiDeps['noteLine']
  /** An artifact's feedback for the owner's devices (artifact-desk.ts), handed on to mobile-api.ts whole. */
  artifactDesk?: MobileApiDeps['artifactDesk']
  /** This person's MCP endpoint for outside harnesses (artifact-mcp-remote.ts): POST /api/mcp, admitted by its own token. */
  remoteMcp?: (request: http.IncomingMessage, response: http.ServerResponse) => Promise<void>
  /** This computer's sheets for the person's coboard on the web (app-board-remote.ts): /api/apps/note/…, admitted by its own token and the relay's mark. */
  appBoard?: (request: http.IncomingMessage, response: http.ServerResponse, url: URL) => Promise<void>
  /** The game tables an agent hosts on this computer, for the person's page on the web (app-table-remote.ts): /api/apps/table/…, admitted the same way. */
  appTables?: (request: http.IncomingMessage, response: http.ServerResponse, url: URL) => Promise<void>
  /** A card's real page on the owner's phone (card-signin.ts), handed on to mobile-api.ts whole. */
  cardSignin?: MobileApiDeps['cardSignin']
  /** Guides (guide-book.ts), handed on to mobile-api.ts whole. */
  guides?: MobileApiDeps['guides']
  agents: AgentRegistry
  traces: Pick<TraceReader, 'index' | 'boundaryMarkers' | 'page' | 'latestCheckpoint'>
  /** Capability-routed history for local terminals and placed crews. */
  turnHistory?: (terminalId: string) => Promise<TurnRecord[]>
  /** THE DIALS (agent-tuning) — passed straight through; absent = the three
   *  tuning routes simply do not match and the phone draws no tags. */
  tuning?: MobileApiDeps['tuning']
  tuningBus?: MobileApiDeps['tuningBus']
  /** Each card's subagents — passed straight through to the /api/events stream. */
  subagents?: MobileApiDeps['subagents']
  /** Each card's live monitors — passed straight through to the /api/events stream. */
  monitors?: MobileApiDeps['monitors']
  /** Signals on the cables (cable-signal.ts) — passed straight through to the /api/events stream. */
  signalBus?: MobileApiDeps['signalBus']
  /** Agents acting on cards (use-signal-bus.ts) — passed straight through to /api/events. */
  useBus?: MobileApiDeps['useBus']
  /** The route program's endpoints and stream frames — see MobileApiDeps; passed through as-is. */
  route?: MobileApiDeps['route']
  routeBus?: MobileApiDeps['routeBus']
  ownerBus?: MobileApiDeps['ownerBus']
  /** Folders shared beyond the workspace's own, for GET /api/files/* — see MobileApiDeps. */
  sharedFolders?: MobileApiDeps['sharedFolders']
  /** The owner's own list, changed from the owner's pairing — see MobileApiDeps. */
  saveSharedFolders?: MobileApiDeps['saveSharedFolders']
  /** 'changed' when the registry took a different reach card — the phone re-races on it. */
  reachBus?: MobileApiDeps['reachBus']
  /** The one stream (T2) — passed straight through to handleMobileApi, which
   *  serves /stream* from it and, behind COOKREW_STREAM_ADAPTERS, the five
   *  old routes as well. Absent = the new routes 503, the old ones unchanged. */
  stream?: MobileApiDeps['stream']
  /** Activity Board data plane; absent = /api/board answers 503. */
  board?: BoardSources
  /** Event-loop health (loop-health.ts); absent = /api/health answers 503. */
  health?: () => LoopHealthSnapshot
  /** How long a build of the fleet snapshot held the main thread, for that health readout. */
  fleetBuilt?: (ms: number) => void
  /**
   * Where the fleet keeps what it knows of the offline agents' newest replies between starts
   * (fleet/rest-reply-kept.ts). Named by whoever starts the server: absent, nothing is kept.
   */
  fleetRestFile?: string
  /** Told each answered request's route and how long its answer took (route-ledger.ts); absent, nothing is counted. */
  countRoute?: (label: string, ms: number) => void
  /** Importing a served team from the phone (mobile-api ServeOps). */
  serve?: ServeOps
  /** Attach-free dispatch engine (v4 §3); absent = the routes answer 503. */
  dispatch?: DispatchService
  /**
   * TurnTracker.hasArmedDispatch, threaded to handleMobileApi: the /input
   * and /ask producers refuse 409 while a dispatch stamp is armed on the
   * terminal, so HTTP producers are serialized against in-flight dispatches.
   */
  hasArmedDispatch?: (terminalId: string) => boolean
  acquireTerminalView?: (terminalId: string) => boolean
  releaseTerminalView?: (terminalId: string) => void
  subscribeTerminal?: (terminalId: string) => void
  unsubscribeTerminal?: (terminalId: string) => void
  /**
   * Answer a request whose slug names a SERVED CREW rather than a live
   * workspace (share-on-save). Returns true when the route was handled;
   * false falls through to the 404. Absent = nothing is served.
   */
  servedSlug?: (
    request: http.IncomingMessage,
    response: http.ServerResponse,
    url: URL,
    slug: string
  ) => Promise<boolean>
  /** Version pins (§10) for the rail's third marker class; absent = []. */
  listPins?: (terminalId: string) => readonly VersionPinRecord[]
  /** The sealed slots — passed straight through; names only ever leave. */
  secrets?: MobileApiDeps['secrets']
  secretsHere?: MobileApiDeps['secretsHere']
  ownerOps?: MobileApiDeps['ownerOps']
  /** The Mac's WebRTC end (rtc-peer.ts) — passed straight through. */
  rtc?: MobileApiDeps['rtc']
  /** The browser card's socket over plain HTTP (socket-bridge.ts) — passed straight through. */
  socketBridge?: MobileApiDeps['socketBridge']
  /** The build this Mac serves — passed straight through. */
  build?: MobileApiDeps['build']
  /** The account's skin (skin-store.ts) — passed straight through. */
  skin?: MobileApiDeps['skin']
  /** Setting up unlock from a new device (unlock-grant.ts) — passed straight through. */
  unlockGrants?: MobileApiDeps['unlockGrants']
  /** Sous's door and its `ui` bus — see MobileApiDeps; passed through as-is. */
  sous?: MobileApiDeps['sous']
  /** The Mac's ear for the phone's recordings — see MobileApiDeps; passed through as-is. */
  hear?: MobileApiDeps['hear']
  /**
   * The Mac's local voice for spoken replies — see MobileApiDeps; passed through as-is. It
   * was on MobileApiDeps alone, so no server ever had one: every device but the owner's own
   * window was told this machine has no voice.
   */
  speak?: MobileApiDeps['speak']
  /** Every preset a new agent can be made of — see MobileApiDeps; passed through as-is. */
  presetList?: MobileApiDeps['presetList']
  uiBus?: MobileApiDeps['uiBus']
  /** The HITL inbox (R3) — see MobileApiDeps; passed through as-is. */
  inbox?: MobileApiDeps['inbox']
  inboxHold?: MobileApiDeps['inboxHold']
  inboxBus?: MobileApiDeps['inboxBus']
  inboxAct?: MobileApiDeps['inboxAct']
  inboxDismiss?: MobileApiDeps['inboxDismiss']
  /** Loose words — see MobileApiDeps; passed through as-is. */
  loose?: MobileApiDeps['loose']
  /** The owner's answer to an agent's menu, noted — see MobileApiDeps; passed through as-is. */
  menuAnswered?: MobileApiDeps['menuAnswered']
  sousBus?: MobileApiDeps['sousBus']
  /** The screen wall's pictures for the phone — see MobileApiDeps; passed through as-is. */
  workspaceShots?: MobileApiDeps['workspaceShots']
  /** Whether the terminals' herdr server predates this macOS login — see MobileApiDeps; passed through as-is. */
  terminalSession?: MobileApiDeps['terminalSession']
  /** RESTART TERMINALS and the board's search in turns — see MobileApiDeps; passed through as-is. */
  terminalRestart?: MobileApiDeps['terminalRestart']
  searchTurns?: MobileApiDeps['searchTurns']
  /**
   * Where the reach publisher stands with the registry (reach.ts · state).
   * Absent reads as "never accepted", which withholds the trusted names —
   * the honest answer for a server with no publisher behind it.
   */
  reachPublish?: () => PublishState
  recoverAgent: (id: string) => RecoverResult
  restoreCheckpoint: (id: string, checkpointIndex: number) => Promise<RestoreResult>
  undoRestore: (id: string) => Promise<RestoreResult>
  ops: MobileOps
  presets: readonly { name: string; command: string }[]
  /** Persist a phone-uploaded attachment; returns its absolute path. */
  saveAttachment: (name: string, data: Buffer) => string
  /** Keep bytes as a file artifact — see MobileApiDeps; passed through as-is. */
  addFileArtifact?: MobileApiDeps['addFileArtifact']
  /** A file artifact to another machine of the account — see MobileApiDeps; passed through as-is. */
  ftpMachines?: MobileApiDeps['ftpMachines']
  ftpSend?: MobileApiDeps['ftpSend']
  /** A prompt's pictures, read as a view scrolls to them — see MobileApiDeps; passed through as-is. */
  promptImage?: MobileApiDeps['promptImage']
  smallPictures?: MobileApiDeps['smallPictures']
  /** Latest card frame for a browser, whichever owner produced it. */
  browserThumb: (browserId: string) => ThumbFrame | undefined
  /** Whether browser nodes are backed by the node-owned headless runtime. */
  interactiveBrowserEnabled: () => boolean
  /**
   * Identity v2.1: `/api/hello`, and the phones this Mac has let in. Absent =
   * the route does not exist and nothing is recorded, which is exactly the
   * state of a desktop that has not claimed a username.
   */
  /**
   * The identity routes' own deps, MINUS the three this server owns and
   * supplies per request: the origins it answers on, the running root token,
   * and the admission ceiling. index.ts knows about none of the three — it
   * would have to be told about listeners it deliberately knows nothing
   * about, a singleton it does not hold, and a burst bound whose lifetime is
   * this process rather than that module.
   */
  identity?: Omit<MobileIdentityDeps, 'selfOrigins' | 'pairingToken' | 'admitLimiter'>
  /**
   * Whether workspace sessions are multi-instance. Gates slug routing: off,
   * /<slug>/... is not a route and every path keeps its existing meaning.
   */
  multiInstance: () => boolean
  /**
   * The internet gate (§9 · ④). ABSENT means no agent in this app is callable
   * over the internet and the routes do not exist — a 404, not a 501, because
   * "nothing is exported" is a true statement about this app rather than a
   * missing implementation. Nothing else in this server consults it, and it
   * consults nothing else in this server.
   */
  calls?: CallEndpointDeps
  /**
   * A phone polled /thumb. Awaited, because with headless browsers this is
   * what TAKES the picture (the desktop renderer no longer owns the page);
   * with legacy webviews it just relays the keep-capturing heartbeat.
   */
  browserThumbRequested?: (browserId: string) => void | Promise<void>
  /** The owner's workspaces view: tile pages with no picture yet, to be started and photographed once. */
  browserTileWake?: (browserIds: readonly string[]) => void
  /**
   * Override the read-only (wall) token (tests / a caller that owns token
   * lifecycle); a fresh one is minted per run otherwise.
   */
  wallToken?: string
  /**
   * The machine's own page (scripts/lan-page-build.mjs → out/lan-page): the
   * wasm console's web build, its API this origin. Served to phones.
   */
  pageDir: string
  /** The sealed session's end (canvas-seal-terminus.ts). */
  sealTerminus?: () => SealTerminus | undefined
  /** This computer's sandbox devices (sandbox-host/), for the owner's pairing: absent in an embedder that has none. */
  sandboxes?: () => SandboxHost | null
  /** Inside a sandbox device, what takes a shared workspace (sandbox-share/sink.ts); null or absent anywhere else. */
  shares?: () => ShareSink | null
  /** A sandbox device's room (main/room): null or absent on any other computer. */
  room?: () => RoomDoor | null
  /** Who is refused in the clear on the relay line (seal-marks.ts). */
  sealMarks?: () => SealMarks | undefined
  /** Override the pairing token (tests); a fresh one is minted per run. */
  pairingToken?: string
  /**
   * STRICT MODE (v3, V3-21 · H2) — an OVERRIDE, not the switch.
   *
   * The root pairing token opens the admission route and nothing else; every
   * other route wants a per-device token. The default is the build's own
   * answer (shared/lan-token-mode.ts · COMPANION_BOOTSTRAPS); this exists so
   * QA and a test can have the strict world before the build does. Read once
   * at start, like the tokens.
   */
  perDeviceOnly?: () => boolean
  /**
   * WebSocket 'upgrade' handler for the interactive-browser stream
   * (/api/browser/:id/stream). Attached to both the HTTP and HTTPS servers so
   * phones get ws:// on localhost and wss:// on the LAN.
   */
  onUpgrade?: (request: http.IncomingMessage, socket: import('node:stream').Duplex) => void
  /**
   * The trusted-name certificate (reach v2.1). Absent = this Mac serves the
   * self-signed certificate on every name, prints bare addresses, and
   * publishes no trusted origins — which is exactly what it did before.
   */
  nameCert?: DesktopCert
}

/**
 * Mobile companion: a small LAN HTTP server the phone's browser connects to.
 * It serves the machine's own page: the same MyGo app as the desktop window,
 * built for the web (out/lan-page), whose API is this server's HTTP/SSE
 * endpoints, so the phone gets the full canvas experience. There is no
 * separate lightweight client.
 */
export function startMobileServer(deps: MobileServerDeps): void {
  // Phones poll this server while the Mac's display is off; without a power
  // assertion macOS App-Naps the process and idle-sleeps the system, killing
  // every mobile session. Held for the app's lifetime (the server has no stop
  // path) and cleared by process exit.
  if (!powerBlockerId.current) {
    powerBlockerId.current = powerSaveBlocker.start('prevent-app-suspension')
  }
  // The first fleet build at idle, not on the first reader's request.
  levelsDeps = deps
  prewarmFleet(deps, levelsOptions(deps))

  // C1: resolve the pairing token BEFORE any route can run — every mutating
  // route on this server requires it (see handleMobileApi's gate). The
  // fallback is the PERSISTED token: a per-run UUID silently unpaired every
  // phone on each restart, and the renderer swallowed the resulting 401s.
  //
  // REACH v2.1 MAKES THIS THE ONLY CREDENTIAL. A phone pairs by holding this
  // token, whether it scanned the relay URL that carries it in a fragment or
  // the direct `?token=` URL on this Wi-Fi. There is no second ceremony and no
  // second thing to revoke: `cookrew mobile --rotate` ends every session on
  // every path at once.
  activePairingToken = deps.pairingToken ?? loadOrCreatePairingToken()
  activeWallToken = deps.wallToken ?? randomUUID()
  rootEverywhere = !(deps.perDeviceOnly?.() ?? COMPANION_BOOTSTRAPS)
  nameCert = deps.nameCert ?? null
  // B1: this Mac's loopback ports under its own trusted names, for the owner's
  // browser on the same Wi-Fi or tailnet (name-forward.ts). TLS listener only.
  setActiveForwardGate(
    createForwardGate({
      naming: () => nameCert?.naming() ?? null,
      published: () => companionHosts(),
      ownPorts: () => OWN_PORTS,
      tlsPort: MOBILE_HTTPS_PORT,
      relayed: (request) => relayedRequest(request)
    })
  )

  const requestHandler = (request: http.IncomingMessage, response: http.ServerResponse): void => {
    if (deps.countRoute) countAnswer(deps.countRoute, fromOwnerDoor(request) ? 'own' : 'net', request, response)
    void handle(request, response, deps).catch((error: Error) => {
      // Its head is out (a stream, an answer being piped): there is no 500 left to send, and a
      // second head would throw where nobody hears and leave the answer open for good.
      if (response.headersSent) response.destroy()
      else respondJson(response, 500, { error: error.message })
    })
  }

  const attachUpgrade = (server: http.Server | https.Server): void => {
    server.on('upgrade', (request, socket, head) => handleUpgrade(deps, request, socket, head))
  }

  // The owner's own door: the same handler on a server that never listens (owner-door.ts).
  // First, so the owner's window is answered whether or not a port could be bound.
  ownerDoor = createOwnerDoor(http.createServer(requestHandler))

  // Plain HTTP: fine for the Mac's own localhost (a secure context) and as a
  // no-mic fallback on the LAN.
  const plain = http.createServer(requestHandler)
  holdSocketsOpen(plain)
  attachUpgrade(plain)
  listenWithRetry(plain, MOBILE_PORT)

  // HTTPS with a self-signed cert: the only way phones on the LAN get a
  // secure context, which the Web Speech / mic APIs require. The tailnet
  // address and MagicDNS name go in the SAN list too — without them the one
  // endpoint that works away from home is the one the phone refuses to load.
  const cert = ensureCert(advertisedCertHosts())
  if (cert) {
    certSans = sansOf(new X509Certificate(cert.cert).subjectAltName)
    activeCertFp = certFingerprint(cert.cert)
    const secure = https.createServer(
      {
        key: cert.key,
        cert: cert.cert,
        // The self-signed pair stays the DEFAULT — bare IPs, localhost, the
        // MagicDNS name and a Mac with no account all keep working exactly as
        // they did. The callback answers the CA-issued chain for
        // `<label>.<deviceId>.<zone>` and defers to the default for
        // everything else. See name-sni.ts.
        SNICallback: createNameSni({
          held: () => nameCert?.held() ?? null,
          naming: () => nameCert?.naming() ?? null,
          log: (message) => console.error(message)
        })
      },
      requestHandler
    )
    // Long keep-alive matters MOST here: this is the server the phone reaches
    // over the tailnet, where a re-handshake is a visible typing stall.
    holdSocketsOpen(secure)
    attachUpgrade(secure)
    // The TLS server does not bind the port itself — the gate does, and hands
    // it the connections that are actually TLS. See tls-port-gate.ts: a phone
    // that types the URL without `https://` otherwise gets a blank page and
    // zero bytes back, which is indistinguishable from the app being down.
    const gate = createTlsPortGate({ secure, plain: httpsRedirector() })
    gate.on('listening', () => {
      httpsReady = true
    })
    listenWithRetry(gate, MOBILE_HTTPS_PORT)
    watchTailnetCert(secure)
  }
}

/**
 * ONE WEBSOCKET UPGRADE, FOR BOTH LISTENERS.
 *
 * Lifted out of `startMobileServer` so the gate below can be tested without
 * binding a port — an upgrade never reaches `handle()`, so every check it gets
 * it gets here, and a check that cannot be tested is a check that rots.
 */
export function handleUpgrade(
  deps: MobileServerDeps,
  request: http.IncomingMessage,
  socket: Duplex,
  head: Buffer
): void {
  // AN UPGRADE MUST NOT THROW. It is answered inside the server's own listener: `handle()` has a catch behind
  // it, this has nothing, so an exception here is an uncaught one and ends the daemon with every agent's turn.
  // Whatever a route below could not read, the caller loses its socket and nobody else loses anything.
  try {
    routeUpgrade(deps, request, socket, head)
  } catch {
    socket.destroy()
  }
}

function routeUpgrade(
  deps: MobileServerDeps,
  request: http.IncomingMessage,
  socket: Duplex,
  head: Buffer
): void {
  // THE SAME HOST GATE, because an upgrade never reaches `handle()`.
  //
  // A WebSocket is the rebinding path that survives everything else: the
  // browser attaches no CORS check to it at all, so a rebound page can open
  // one and the only field that still tells the truth is the Host in the
  // handshake. FIRST here too.
  // A port name (B1) is its own exact host check, cookie and origin gate, and
  // is answered entirely there; anything else meets the host gate as before.
  if (activeForwardGate()?.upgrade(request, socket, head)) return
  if (refuseMisdirectedUpgrade(request, socket, companionHosts())) return
  openedWith(upgradeKey(request), socket)
  deps.onUpgrade?.(request, socket)
}

/** The key a socket's handshake carries: in its URL, as the handlers read it. */
function upgradeKey(request: http.IncomingMessage): string | null {
  try {
    return new URL(request.url ?? '/', 'http://localhost').searchParams.get('token')
  } catch {
    return null
  }
}

/**
 * Answers plaintext requests on the TLS port with a redirect to the same URL
 * over https — including the `?token=` the pairing URL carries, so a mistyped
 * scheme costs a round trip rather than a re-pair.
 */
function httpsRedirector(): http.Server {
  return http.createServer((request, response) => {
    const location = httpsRedirectTarget({
      hostHeader: request.headers.host,
      target: request.url,
      localAddress: request.socket.localAddress,
      advertisedHosts: mobileEndpointList().map((endpoint) => endpoint.host),
      port: MOBILE_HTTPS_PORT
    })
    if (!location) {
      respondJson(response, 400, { error: 'This port speaks HTTPS — reconnect with https://' })
      return
    }
    // Temporary and uncached: this is a courtesy for a mistyped scheme, not a
    // fact about the port that a browser should remember.
    response.writeHead(307, { location, 'cache-control': 'no-store' })
    response.end()
  })
}

/**
 * Every host we hand out, as a cert requirement. One source for both, so the
 * cert can never fail to cover a URL the desktop just printed.
 */
function advertisedCertHosts(tailnet = cachedTailnet()): CertHosts {
  return endpointCertHosts(
    mobileEndpoints({
      addresses: localAddresses(),
      tailnet,
      // Neither affects which HOSTS are advertised, only how they are spelled.
      secure: false,
      token: null
    })
  )
}

/**
 * How often to ask whether the tailnet has appeared. Tailscale is a launch
 * agent and routinely finishes coming up after the app does; a minute is far
 * below the "pick up the phone and it fails" timescale and costs one short
 * `tailscale status` fork.
 */
const TAILNET_WATCH_MS = 60_000

/**
 * Re-issue the cert IN PLACE when the tailnet turns up after startup.
 *
 * The old code read Tailscale exactly once, at boot. Start Cookrew before
 * Tailscale finishes connecting — the ordinary case, since both are launch
 * agents — and the cert had no tailnet SAN for the rest of the run, while the
 * URL list (which re-reads on a 15s TTL) cheerfully advertised the tailnet
 * address anyway. The phone got a name mismatch on the only endpoint that
 * works off the LAN, and Wi-Fi looked like the only thing that ever worked.
 *
 * `setSecureContext` swaps the cert on the RUNNING listener: new handshakes
 * get the new cert and every open SSE stream survives, so a phone that is
 * already connected is not knocked off to fix one that is not yet.
 */
function watchTailnetCert(secure: https.Server): void {
  secureServer = secure
  const refresh = (): void => {
    void refreshMobileCert().catch((error) =>
      console.error('Tailscale certificate refresh failed:', error)
    )
  }
  // Fill the cold cache immediately, but outside the startup call stack.
  refresh()
  const timer = setInterval(refresh, TAILNET_WATCH_MS)
  timer.unref()
}

/** The running TLS listener, once there is one; the cert is swapped on it. */
let secureServer: https.Server | null = null

/**
 * Re-read the tailnet and the interfaces NOW and re-issue the self-signed
 * certificate if an advertised host is missing from it. The clock above calls
 * this every minute; a network change (index.ts · network watch) calls it the
 * moment it is noticed, so a phone that probes the new bare address seconds
 * later meets a certificate that names it. No-op before the listener is up.
 */
export async function refreshMobileCert(): Promise<void> {
  const secure = secureServer
  if (!secure) return
  const tailnet = await refreshTailnetNow(true)
  const hosts = advertisedCertHosts(tailnet)
  const missing = missingHosts(certSans, hosts)
  if (missing.length === 0) return
  const reissued = ensureCert(hosts)
  if (!reissued) return
  certSans = sansOf(new X509Certificate(reissued.cert).subjectAltName)
  activeCertFp = certFingerprint(reissued.cert)
  secure.setSecureContext({ key: reissued.key, cert: reissued.cert })
  console.error(`Mobile cert reissued for ${missing.join(', ')} — no restart needed`)
}

/**
 * Bind both address families with one socket. `::` with ipv6Only off accepts
 * IPv4 as well (as ::ffff:… mapped peers), and nothing here reads the peer
 * address, so the mapping is invisible to every route.
 *
 * `0.0.0.0` alone was IPv4-only, which made the tailnet IPv6 URL — advertised
 * by mobileEndpoints and covered by the cert — answer ECONNREFUSED. That is
 * the worst kind of endpoint: printed, trusted, and dead. It matters most on
 * exactly the network the user is complaining about, since a phone on a
 * v6-only carrier reaches the v6 address first.
 */
export function listenWithRetry(server: net.Server, port: number): void {
  let retries = 0
  let dualStack = true
  const bind = (): void => {
    if (dualStack) server.listen({ port, host: '::', ipv6Only: false })
    else server.listen({ port, host: '0.0.0.0' })
  }
  server.on('error', (error: NodeJS.ErrnoException) => {
    if (server.listening) {
      // It is bound: this is an accept that failed (no descriptors left), not a bind. Binding
      // again would throw inside this listener, and that ends the daemon.
      console.error(`Mobile server error on :${port}:`, error.code ?? error.name)
      return
    }
    if (error.code === 'EADDRINUSE') {
      // Another (usually outgoing) app instance still holds the port — keep
      // trying so this instance takes over whenever it frees up. A capped
      // retry left the mobile server permanently dead after 30s of overlap,
      // with phones unable to connect until the app was relaunched.
      retries += 1
      if (retries % 10 === 1) {
        console.error(`Mobile port :${port} in use — retrying every 3s (attempt ${retries})`)
      }
      setTimeout(bind, 3000)
    } else if (dualStack) {
      // A host with IPv6 disabled outright. Fall back rather than leaving the
      // companion unreachable on both families.
      dualStack = false
      console.error(`Mobile port :${port} could not bind IPv6 (${error.code}) — IPv4 only`)
      bind()
    } else {
      console.error(`Mobile server error on :${port}:`, error)
    }
  })
  bind()
}

/**
 * The LAN addresses worth handing a phone — real interfaces only, en* first.
 *
 * This used to be every non-internal IPv4 the OS reported, which on a Mac with
 * a container runtime is the Wi-Fi plus four host-only bridges (five addresses,
 * four bridges, 2026-09-08). Filtering HERE rather than downstream is what
 * makes the endpoint list, the reach card, the trusted names and the cert SANs
 * agree: they all derive from this one answer.
 */
function localAddresses(): string[] {
  return publishedLocalAddresses()
}

/**
 * Tailscale can come up long after the app did, so the identity is re-read on
 * demand rather than pinned at startup — but not on every call: `tailscale
 * status` forks a process, and `cookrew mobile` is not the only caller.
 */
const tailnetCache: {
  value: TailnetIdentity | null
  readAt: number
  refreshing: Promise<TailnetIdentity | null> | null
} = { value: null, readAt: 0, refreshing: null }
const TAILNET_TTL_MS = 15_000

function refreshTailnetNow(force = false): Promise<TailnetIdentity | null> {
  const fresh = Date.now() - tailnetCache.readAt < TAILNET_TTL_MS
  if (!force && fresh) return Promise.resolve(tailnetCache.value)
  if (tailnetCache.refreshing) return tailnetCache.refreshing

  const pending = readTailnetAsync()
    .then((value) => {
      tailnetCache.value = value
      tailnetCache.readAt = Date.now()
      return value
    })
    .finally(() => {
      if (tailnetCache.refreshing === pending) tailnetCache.refreshing = null
    })
  tailnetCache.refreshing = pending
  return pending
}

/**
 * THE ADDRESSES AS THEY ARE, WITHOUT ASKING TAILSCALE. The network watch
 * (index.ts) reads this every few seconds; going through `cachedTailnet()`
 * there would fork `tailscale status` every fifteen seconds for the life of
 * the app. The interfaces are one syscall; the tailnet is whatever the
 * minute clocks (watchTailnetCert, the reach publisher) last read, which is
 * exactly as fresh as the card they publish.
 */
export function advertisedHostsNow(): string[] {
  return [...localAddresses(), ...(tailnetCache.value?.ips ?? [])]
}

/**
 * Return immediately from the last snapshot and refresh stale data behind it.
 *
 * Exported because the SERVED address needs the same answer the phone gets: a
 * door advertised on the LAN while a tailnet is up would hand out the narrower
 * of two links the owner already has.
 */
export function cachedTailnet(): TailnetIdentity | null {
  if (Date.now() - tailnetCache.readAt >= TAILNET_TTL_MS) {
    void refreshTailnetNow().catch(() => undefined)
  }
  return tailnetCache.value
}

/**
 * Every address the phone could use, classified and ordered — tailnet first,
 * then the LAN. The pairing token rides each URL as ?token= (C1): the desktop
 * shows the URL, the phone lifts the token into storage and sends it back as
 * a bearer header on mutating routes.
 */
export function mobileEndpointList(): MobileEndpoint[] {
  return mobileEndpoints({
    addresses: localAddresses(),
    tailnet: cachedTailnet(),
    secure: httpsReady,
    token: activePairingToken,
    // Non-null ONLY while a chain is actually held: a printed name with no
    // certificate behind it is a URL that fails to resolve or fails to
    // validate, and either reads as the product being broken.
    trusted: nameCert?.naming() ?? null
  })
}

export function mobileUrls(): string[] {
  return mobileEndpointList().map((endpoint) => endpoint.url)
}

/**
 * The origins this server answers on, WITHOUT the token that rides the URLs.
 *
 * Two callers, both phase 3: the CORS allow-list on `/api/hello`, so a
 * companion on one of these addresses may ask another whether it is the same
 * Mac; and `/api/reach`, which hands the companion the candidates to race. A
 * `?token=` in either would be the pairing credential leaving on a route that
 * is not the pairing URL, so it is stripped rather than trusted not to matter.
 */
export function mobileSelfOrigins(): string[] {
  const seen = new Set<string>()
  for (const endpoint of mobileEndpointList()) {
    // Both spellings of the same listener. The trusted name is an origin this
    // server genuinely answers on, so a companion loaded there is as much
    // "itself" as one loaded on the bare address — and leaving it out would
    // refuse the very path the certificate exists to open.
    for (const raw of [endpoint.url, endpoint.trustedUrl]) {
      if (raw === undefined) continue
      try {
        const url = new URL(raw)
        seen.add(`${url.protocol}//${url.host}`)
      } catch {
        // An endpoint that is not a URL cannot be an origin either.
      }
    }
  }
  return [...seen]
}

/**
 * THE ORIGINS THIS MAC CAN BE TRUSTED AT, for the reach card and /api/reach.
 *
 * Empty unless a valid chain is held — the phone reads this list as "these
 * names will load without a warning", and an entry that is only true once the
 * certificate arrives is a promise made too early.
 *
 * NARROWED TO THE CARD'S OWN ADDRESSES (reach-slots.ts): every `lan[]` entry
 * plus the single `tailnet` entry when it is an IP. The registry's zone
 * answers exactly those; it answers NXDOMAIN for a second tailnet address and
 * cannot spell a MagicDNS name at all, and both used to be advertised here as
 * trusted. Loopback is excluded for the same reason it is excluded everywhere
 * else: a phone cannot reach it.
 */
/**
 * EVERY HOST THIS SERVER ANSWERS FOR, READ LIVE ON EVERY REQUEST.
 *
 * READ LIVE, NEVER CAPTURED. The set changes underneath a running process all
 * the time: joining a Wi-Fi network, a tailnet coming up minutes after boot, a
 * certificate arriving and adding a trusted name. A set captured at startup
 * would refuse the address the phone is being told to use — a Host gate that
 * fails on a network change is indistinguishable from a broken Mac, and the
 * fix would be "restart the app", which is how a safety check gets deleted.
 * `mobileEndpointList()` already re-reads the interfaces, the tailnet cache
 * and the held certificate on every call; this is one more caller of it.
 *
 * FAIL CLOSED, WITH ONE NARROW EXCEPTION. If the live read THROWS — a broken
 * `os.networkInterfaces()`, a certificate module in a bad state — the answer
 * is the loopback literals and nothing else: the desktop's own renderer, the
 * CLI and the relay bridge keep working, and every LAN and internet caller is
 * refused until the read recovers on the next request. That is the only
 * fail-open worth having, because those three names are constants that cannot
 * be stale, and because a rebound page reaches this Mac by NAME — being on
 * loopback buys it nothing that the pairing token does not still gate.
 */
export function companionHosts(): string[] {
  try {
    return companionHostsOf(mobileEndpointList())
  } catch (error) {
    console.error('Could not read this Mac’s own addresses; answering only for loopback:', error)
    return [...LOOPBACK_HOSTS]
  }
}

export function trustedOrigins(): string[] {
  return trustedOriginsOf(mobileEndpointList())
}

/**
 * EVERY ORIGIN THIS SERVER ANSWERS CROSS-ORIGIN FOR — and no others.
 *
 * Two families, both exact strings rather than patterns: THE CONSOLE from
 * config (`COOKREW_CONSOLE`, so a test deployment and a self-hosted one are
 * not hard-coded out), which since 0.6.0 is the one page that reaches a
 * machine from another origin (its direct path: this machine's own name on
 * the LAN or the tailnet); and this Mac's own origins — bare addresses and,
 * once a certificate is held, their trusted names. The registry's hosts are
 * not in it: the intro site and the sign-in page have no business here, and
 * the API host serves no page. Nothing is loosened for anybody else; a suffix
 * match is how `notcookrew.dev` gets in.
 */
export function allowedCompanionOrigins(console: string): string[] {
  return [console, ...mobileSelfOrigins()].filter((origin) => origin.length > 0)
}

/**
 * The fingerprint a phone will see on the TLS handshake, or null when HTTPS
 * never came up. This is what the reach card pins, so a direct connection is
 * never trust-on-first-use.
 */
export function activeCertFingerprint(): string | null {
  return httpsReady ? activeCertFp : null
}

/**
 * DOES THIS CREDENTIAL OPEN THE COMPANION? The socket's authentication.
 *
 * The browser-cast WebSocket cannot call `pairingAuthorized` — there is no
 * request/URL pair to read at the point it decides — but it must not answer
 * the question a second way either, so it asks here and the comparison stays
 * the one in mobile-http.ts. `extra` is the admitted-device door, exactly as
 * on the HTTP routes.
 *
 * False when no token has been minted yet: before startMobileServer runs there
 * is no session to join, and "no token configured" must not read as "everyone
 * is welcome" on a socket that carries INPUT.
 */
export function companionTokenAccepted(
  credential: string | null,
  /**
   * The per-device door — `admitted-devices.deviceFor`, which NAMES the
   * phone rather than nodding at it. This route does not need the name; it
   * takes the naming shape anyway so there is exactly ONE per-device reader
   * in the codebase. Two shapes is how the admission route came to be handed
   * a yes with no who, and to take the who from the request body instead (H1).
   */
  extra?: (candidate: string) => string | null
): boolean {
  if (activePairingToken === null) return false
  return companionAccepted({
    route: 'other',
    presented: credential,
    rootToken: activePairingToken,
    perDevice: extra ?? (() => null),
    rootEverywhere
  })
}

/**
 * THE ONE GATE, for the HTTP routes: what the C1 choke point in mobile-api
 * asks. Handed to it as a function so the decision — root only on admission,
 * per-device everywhere, and the migration flag — is made in exactly one
 * module (companion-gate.ts) for the HTTP routes, the WebSocket and the
 * bridge sighting alike.
 */
function companionGate(
  presented: string | null,
  perDevice: (candidate: string) => string | null,
  /**
   * The Mac's root token. Defaults to the running server's, and is passed
   * explicitly by the request path because `handle` is a legitimate entry
   * point on its own: a caller that supplies `deps.pairingToken` without
   * having started a server must not be refused for a singleton it never
   * primed. The wall token one field below already reads this way.
   */
  root: string | null = activePairingToken,
  /**
   * WHETHER THE ROOT STILL OPENS THIS ROUTE, for THIS request.
   *
   * Same argument as the token above, and the same defect it fixes: the mode
   * was a module `let` that only `startMobileServer` could set, so the world
   * where the root has been demoted was unreachable through `handle` and had
   * no route-level coverage at all — which is why every revocation assertion
   * in this lane was against the store or the pure gate (V3-05's review, and
   * the cut-2 review after it).
   *
   * It cannot be used to LOOSEN anything: the request path passes
   * `perDeviceOnlyFor`, which answers the deps' own function and otherwise
   * the mode the server was started in. Omitting the field gets you the
   * server's mode, never the open door.
   */
  everywhere: boolean = rootEverywhere
): boolean {
  if (root === null) return false
  return companionAccepted({
    route: 'other',
    presented,
    rootToken: root,
    perDevice,
    rootEverywhere: everywhere
  })
}

/**
 * Strict for THIS request: what the deps say, else the mode the server was
 * started in. Never looser than the server — see `companionGate` above.
 */
function perDeviceOnlyFor(deps: MobileServerDeps): boolean {
  return deps.perDeviceOnly?.() ?? !rootEverywhere
}

/** The credential a paired phone holds; null before the server starts. */
export function activePairingTokenValue(): string | null {
  return activePairingToken
}

/**
 * Revoke the pairing token and adopt the new one IN THE RUNNING SERVER.
 *
 * Rotating the file alone would be worse than not rotating at all: the
 * process keeps authorizing the old token, so every device that was supposed
 * to be revoked still works, while the freshly-printed URL is rejected until
 * the next restart. The write and the swap belong together.
 */
export function rotateActivePairingToken(): string {
  const next = rotatePairingToken()
  cutOpenWith(activePairingToken)
  activePairingToken = next
  return next
}

/**
 * Hosts the running HTTPS cert does NOT cover. Non-empty means those endpoints
 * fail with a name mismatch the user cannot wave away — worth saying out loud
 * rather than letting them debug it on a phone. Empty when HTTPS is off (the
 * cert is then irrelevant) or when the cert covers everything.
 */
export function uncoveredCertHosts(): string[] {
  if (!httpsReady || certSans.length === 0) return []
  return missingHosts(certSans, {
    ips: mobileEndpointList().map((endpoint) => endpoint.host),
    dnsNames: []
  })
}

/**
 * What the machine's own page is told, as <meta> tags: the wasm page runs no
 * inline script (its scripts are pinned files). The React renderer's remote
 * mode was a boot script setting window.COOKREW_SLUG and COOKREW_MOBILE; the
 * wasm page reads these instead (connect_web.go · lanClient): its API is this
 * origin, for this workspace.
 *
 * `slug` is the workspace this client is FOR (marketplace §11 step 3). The
 * page issues root-absolute /api/... requests, so without it a client loaded
 * at /playground would read and write the FOCUSED canvas under a URL naming a
 * different workspace. The page prefixes every request with it.
 *
 * Escaped as an attribute: a slug reaches this from a URL path. The route
 * splitter already allow-lists the minted slug shape and the page checks it
 * again (core/console · LanSlug); this is one more lock, not the only one.
 *
 * IT NAMES NO BASE, and nothing about the request decides what it says. A
 * machine serves its page at its own root and nowhere else: the relay carries
 * no page (shared/machine-relay.ts), and the console, which does reach a
 * machine under a prefix, is another page (console.cookrew.dev).
 */
export const pageMeta = (slug: string | null): string => {
  const attr = (value: string): string => value.replace(/[&"<>]/g, (c) => `&#${c.charCodeAt(0)};`)
  return `<meta name="cookrew-machine" content="self" />\n    <meta name="cookrew-slug" content="${attr(slug ?? '')}" />\n  `
}

const STATIC_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.map': 'application/json',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm'
}

/** Serve the machine's own page with its <meta> tags (pageMeta) added. */
function servePageIndex(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  deps: MobileServerDeps,
  slug: string | null
): boolean {
  const index = path.join(deps.pageDir, 'index.html')
  if (!existsSync(index)) return false
  const html = readFileSync(index, 'utf8').replace('</head>', `${pageMeta(slug)}</head>`)
  // no-store, not no-cache: assets are hash-named, but iOS Safari's
  // crash-recovery reload ("因为出现问题,此网页已重新载入") reuses a cached
  // index REGARDLESS of no-cache — measured 2026-08-27: the phone kept
  // booting a two-builds-old bundle through an entire crash loop, so every
  // fix shipped and none of them ever reached the device. no-store forbids
  // the copy that made that possible; the index is ~6 KB, the price is noise.
  sendBody(
    response,
    200,
    { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    Buffer.from(html),
    request.headers['accept-encoding']
  )
  return true
}

const pagePacked = createPackedReader()

/** A wasm part shipped only brotli-packed: as is, or unpacked for a reader without brotli (packed-asset.ts). */
function servePacked(response: http.ServerResponse, packed: string, acceptEncoding: string | string[] | undefined): void {
  pagePacked.read(packed, acceptEncoding).then(
    ({ body, encoding }) => {
      response.writeHead(200, {
        'content-type': 'application/wasm',
        ...(encoding ? { 'content-encoding': encoding } : {}),
        vary: 'accept-encoding, origin',
        'cache-control': 'public, max-age=31536000, immutable',
        'content-length': String(body.length)
      })
      response.end(body)
    },
    (error: unknown) => {
      console.error('[cookrew] page asset could not be read:', packed, error)
      if (!response.headersSent) response.writeHead(500)
      response.end()
    }
  )
}

/** Static files of the machine's own page, with a path-traversal guard. */
function servePageAsset(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  deps: MobileServerDeps,
  pathname: string
): boolean {
  const root = path.resolve(deps.pageDir)
  const file = path.resolve(root, '.' + pathname)
  if (!file.startsWith(root + path.sep)) return false
  // The wasm parts are 8 MB each and ship only as their brotli copy (console-wasm.mjs · lan):
  // compressing them here would hold this process up for seconds on a phone's first load.
  if (pathname.startsWith('/assets/') && path.extname(file).toLowerCase() === '.wasm') {
    const packed = `${file}.br`
    if (existsSync(packed)) {
      servePacked(response, packed, request.headers['accept-encoding'])
      return true
    }
  }
  if (!existsSync(file)) return false
  // A PAGE IS NEVER SERVED AS AN ASSET. The app's page goes out by the one branch that decides
  // who gets it (a machine of an account points at the console instead, console-pointer.ts); a
  // spelling of its path that slips past that branch must not find it here.
  if (path.extname(file).toLowerCase() === '.html') return false
  const mime = STATIC_MIME[path.extname(file).toLowerCase()]
  if (!mime) return false
  // Bundle assets carry a content hash in the name, so the answer can never
  // change under that URL — let the phone keep it instead of re-fetching a
  // megabyte of JavaScript over a relay on every reload.
  const immutable = pathname.startsWith('/assets/')
  sendBody(
    response,
    200,
    {
      'content-type': mime,
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache'
    },
    readFileSync(file),
    request.headers['accept-encoding'],
    // Safe to cache the compressed copy only because the name IS the content
    // hash — brotli on the 1.6 MB bundle costs 25 ms of main-process time,
    // which is a visible stall if it happens per request.
    immutable ? { cacheKey: pathname } : {}
  )
  return true
}

/**
 * The phone the bridge named, once it has proved it holds the credential.
 *
 * TWO INDEPENDENT FACTS, and neither stands in for the other. The headers say
 * WHO — the registry knows the caller's session and this Mac cannot — and they
 * are believed only from the bridge (relay-device.ts). The pairing token says
 * MAY, and it is the same check every other route on this server makes. So a
 * named request without the token records nothing, and a request with the
 * token and no name is served exactly as it always was; the row in the ledger
 * needs both.
 *
 * A ledger that cannot be written is not a reason to refuse the request: the
 * phone is authorised either way, and a full disk must not take the companion
 * down with it.
 */
function recordBridgeDevice(
  request: http.IncomingMessage,
  url: URL,
  deps: MobileServerDeps,
  device: RelayDevice | null
): void {
  const admitted = deps.identity?.admitted
  if (!device || !admitted) return
  // The same gate as every route: in strict mode a root token names nothing
  // here either, because a sighting is a fact about an AUTHORISED request.
  if (
    !companionGate(
      presentedToken(request, url),
      (candidate) => admitted.deviceFor(candidate),
      activePairingToken ?? deps.pairingToken ?? null,
      !perDeviceOnlyFor(deps)
    )
  )
    return
  try {
    admitted.record(device)
  } catch (error) {
    console.error('Could not record the phone the relay named:', error)
  }
}

/**
 * A ROOM MEMBER'S READ OF THE ROOM'S CANVAS (room/routes.ts · memberViewOf,
 * shared/room-guest-routes.ts · MEMBER_VIEW_ROUTES; owner 2026-12-10: a member
 * sees the room as the owner's app draws it). The member's door admitted the
 * pass and the proof; this answers the owner's own route for it, three ways
 * narrower than any pairing:
 *
 *   scoped     to the room's one workspace, as a slug scopes a phone: a route
 *              not proven scope-aware is refused, a node of another workspace
 *              is 404, and the roster names the room's workspace alone;
 *   read-only  the API's read scope (mobile-api.ts · memberReader): GET only,
 *              never the owner's pairing, so the owner-only frames (HITL book,
 *              guides, handoffs, unlock grants) are not sent;
 *   gated      the pairing gate stays on: a server with no pairing token (an
 *              embedder with every route open) answers a member nothing.
 */
/**
 * The live stream's frames a member is sent: the room's canvas and its cards'
 * turns, dials, subagents and monitors, each already scoped to the room's
 * workspace by the stream itself (mobile-api.ts · inScopedCanvas). Everything
 * else the stream carries is the owner's (every store mutation across
 * workspaces, the board, the inbox, Sous, the window picker, the skin, the
 * Mac's addresses) and is dropped here, by name, so a frame added to the
 * stream later reaches a member only when it is named on this list.
 */
export const MEMBER_STREAM_EVENTS: ReadonlySet<string> = new Set([
  'workspace',
  'workspaces',
  'activity',
  'tuning',
  'subagents',
  'subagents-all',
  'monitors',
  'monitors-all',
  'ui',
  // startSse's heartbeat (SSE_HEARTBEAT_FRAME): without it a quiet room reads as a dead stream (api.StreamIdle).
  'hb'
])

/** One frame as startSse writes it, and the line a stream opens with. */
const MEMBER_FRAME = /^event: ([^\n]*)\ndata: [^\n]*\n\n$/
const MEMBER_COMMENT = /^:[^\n]*\n\n$/

/**
 * The member's stream: what is written is one frame whose name is on MEMBER_STREAM_EVENTS, or a comment.
 * Anything this cannot read as that is not written: a frame with no name, more than one at once, bytes
 * that are no words.
 */
export function memberStreamOnly(response: http.ServerResponse): void {
  const write = response.write.bind(response) as (chunk: unknown, ...rest: unknown[]) => boolean
  response.write = ((chunk: unknown, ...rest: unknown[]): boolean => {
    const text = typeof chunk === 'string' ? chunk : Buffer.isBuffer(chunk) ? chunk.toString('utf8') : null
    if (text === null) return true
    const named = MEMBER_FRAME.exec(text)
    if (named === null ? !MEMBER_COMMENT.test(text) : !MEMBER_STREAM_EVENTS.has(named[1])) return true
    return write(chunk, ...rest)
  }) as typeof response.write
}

export async function answerMemberView(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  url: URL,
  deps: MobileServerDeps,
  workspaceId: string
): Promise<void> {
  const gate = activePairingToken ?? deps.pairingToken ?? null
  const roster = deps.ops.listWorkspaces()
  if (gate === null || !roster.workspaces.some((one) => one.id === workspaceId)) {
    respondJson(response, 404, { error: 'no_room_workspace' })
    return
  }
  // The Agents view is drawn from the fleet feed: the room's workspace alone (fleet/member-fleet.ts).
  if (url.pathname === '/api/fleet/stream') {
    const service = fleetServiceFor(deps, levelsOptions(deps))
    if (service === null) {
      respondJson(response, 503, { error: 'fleet not wired' })
      return
    }
    openFleetStream(request, response, service, undefined, roomFleetView(workspaceId))
    return
  }
  // 404, as a slug's refusals are: a member's URL must not confirm what exists outside the room.
  const nodeId = nodeIdOfRoute(url.pathname)
  if (!scopedRouteSupported(url.pathname) || (nodeId !== null && !nodeInScope(workspaceId, deps.store.ownerOf(nodeId)))) {
    respondJson(response, 404, { error: 'Not in this room' })
    return
  }
  // Plain frames, so the stream below can be read frame by frame: startSse compresses when asked, in either way.
  delete request.headers['accept-encoding']
  delete request.headers[STREAM_GZIP_HEADER]
  const inRoom = (terminalId: string): boolean => deps.store.ownerOf(terminalId) === workspaceId
  // The cards' turns are kept across every workspace (turn-tracker.ts): a member hears the room's alone.
  if (url.pathname === '/api/activity') {
    respondJson(response, 200, deps.turns.list().filter((one) => inRoom(one.terminalId)).map(activityOnWire))
    return
  }
  if (url.pathname === '/api/events') memberStreamOnly(response)
  const member: MobileApiDeps = {
    ...deps,
    scope: workspaceId,
    memberReader: true,
    latestCheckpoint: (terminalId: string) => deps.traces.latestCheckpoint(terminalId),
    pairingToken: gate,
    pairingTokenNow: () => gate,
    companionToken: () => false,
    companionGate: () => false,
    wallToken: undefined,
    bridgedDeviceId: null,
    bridgedDeviceName: null,
    ops: {
      ...deps.ops,
      listWorkspaces: () => {
        const all = deps.ops.listWorkspaces()
        return { workspaces: all.workspaces.filter((one) => one.id === workspaceId), activeId: workspaceId }
      }
    }
  } as MobileApiDeps
  if (!(await handleMobileApi(request, response, url, member))) respondJson(response, 404, { error: 'Not in this room' })
}

export async function handle(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  deps: MobileServerDeps
): Promise<void> {
  /**
   * THE HOST GATE, FIRST — before auth, before routing, before CORS.
   *
   * DNS rebinding is the one attack this listener cannot otherwise see: the
   * page keeps its own origin, so nothing below is ever consulted about it.
   * The Host header is the only field that still names where the client
   * thinks it is, so it is checked here and the request is finished if it is
   * wrong. Ahead of the CORS gate deliberately — a refusal must not carry an
   * allow-origin header, and answering a preflight for a name we do not serve
   * would be telling a scanning page that something is here. See host-gate.ts.
   *
   * It is also ahead of the `new URL()` below, which parses the same header.
   *
   * ONE THING GOES FIRST: a port name (B1, name-forward.ts). It is not in
   * companionHosts and never reaches a product route; the gate there checks
   * the exact name against this Mac's own id and published addresses, TLS and
   * SNI, the claim cookie and the origin, and answers the request itself.
   */
  if (activeForwardGate()?.request(request, response)) return
  if (refuseMisdirected(request, response, companionHosts())) return

  const url = new URL(request.url ?? '/', `http://${request.headers.host}`)

  /**
   * CROSS-ORIGIN ACCESS, DECIDED ONCE FOR THE WHOLE SERVER.
   *
   * Reach v2.1 keeps the phone's page at cookrew.dev and moves the DATA plane
   * onto this Mac's own trusted name, so every route the companion uses is a
   * cross-origin request. The headers are SET (not written) here, so the 200-
   * odd call sites below keep their own `writeHead` and Node merges these
   * underneath — one gate, and no route can forget it.
   *
   * The preflight is answered BEFORE the pairing gate, because a browser
   * sends `OPTIONS` with no Authorization header by construction: behind the
   * gate it would be a 401 the browser reports as a CORS failure, and the real
   * request would never leave the phone. The answer is a list of methods and
   * header names, identical for every path here, so answering it early
   * reveals nothing. See companion-cors.ts for the allow-list rule.
   */
  if (applyCompanionCors(request, response, allowedCompanionOrigins(consoleOrigin()))) {
    return
  }

  // The sealed session reads the bridge's own device headers, so it goes
  // first, and it answers nothing the bridge did not carry (canvas-seal-terminus.ts).
  if (isSealPath(url.pathname)) return routeSeal(request, response, deps.sealTerminus?.())

  // FIRST, and before any route can read them: the caller's own
  // `x-cookrew-device` headers are taken off the request whatever they say, so
  // only the bridge can name a phone here. See relay-device.ts.
  const bridgeDevice = takeRelayDevice(request)

  // While it is open, whose key it came with: a device taken out loses its streams with its admission.
  openedWith(presentedToken(request, url), response)

  // A PERSON'S MCP ENDPOINT (artifact-mcp-remote.ts): its own registry-signed token admits it, checked there, and
  // it answers that route alone; no pairing token, guest pass or session is read for it.
  if (url.pathname === '/api/mcp' && deps.remoteMcp) return deps.remoteMcp(request, response)

  // THE PERSON'S COBOARD ON THE WEB (app-board-remote.ts): admitted the same way, by its own registry-signed
  // token and by having come down the relay, checked there; it answers under that prefix alone.
  if (url.pathname.startsWith('/api/apps/note/') && deps.appBoard) return deps.appBoard(request, response, url)
  if (url.pathname.startsWith('/api/apps/table/') && deps.appTables) return deps.appTables(request, response, url)

  // A GUEST PASS IS ANSWERED HERE AND NOWHERE ELSE (main/room/routes.ts): a room route for an admitted
  // guest, a 403 for every other route, before any of them (and the sealed-only refusal, which a guest
  // reached plainly over the relay cannot meet) is consulted.
  const guest = await handleGuestRequest(request, response, url, { door: deps.room?.() ?? null, bridgedDeviceId: bridgeDevice?.deviceId ?? null })
  if (guest !== false) {
    // A member's read of the room's canvas: the owner's own routes, READ-ONLY and scoped to the room's one workspace.
    if (guest !== true) {
      guest.hold(response)
      await answerMemberView(request, response, url, deps, guest.memberView)
    }
    return
  }

  // A device that speaks cookrew-seal/2, or every device once the owner said so,
  // is answered nothing in the clear on the relay line (seal-marks.ts says what
  // that does and does not stop). Sealed requests and the direct link are not this,
  // and neither is a watch's claim, the one way it gets the key it seals with (passesSealedOnly).
  if (cameOverRelayLine(request) && !passesSealedOnly(request.method, url.pathname) && deps.sealMarks?.()?.refuses(bridgeDevice?.deviceId ?? null)) {
    return respondJson(response, 403, { error: SEALED_ONLY_ERROR })
  }

  // Step 3: /<slug>/... addresses ONE workspace session. The path is rewritten
  // to what the existing handlers expect, and `scope` carries which session
  // they are answering for. Unslugged paths keep their meaning exactly — bound
  // to the focused session — because every paired phone has a bookmark to /.
  //
  // An unknown slug is 404, never a fall back to focus: silently serving a
  // different workspace than the URL names is the confusion slugs exist to end.
  //
  // GATED. Flag off, a slug is not a route at all and the path is served
  // exactly as it always was — the whole surface, unchanged, for every paired
  // phone. Flag on, a slug scopes the request to one workspace session.
  const route = deps.multiInstance()
    ? resolveScopedRoute(url.pathname, (slug) => deps.store.bySlug(slug)?.id)
    : ({ kind: 'unscoped', pathname: url.pathname } as const)
  if (route.kind === 'unknown-slug') {
    // A slug no live workspace holds may name a SERVED CREW (share-on-save):
    // the one place a stranger's sign-in, 402 and ask are answered. The
    // adapter owns its own gate; a live workspace always wins the slug above,
    // so a served crew can never shadow the owner's own canvas.
    if (deps.servedSlug && (await deps.servedSlug(request, response, url, route.slug))) return
    respondJson(response, 404, { error: `No workspace at /${route.slug}` })
    return
  }
  const scope = route.kind === 'scoped' ? route.workspaceId : null
  /** The slug this client was loaded at; '' at the unslugged root. */
  const servedSlug = route.kind === 'scoped' ? route.slug : null
  url.pathname = route.pathname

  if (scope !== null) {
    // FAIL CLOSED. Most of mobile-api still answers for the focused session
    // whatever the path says, so a slug may only reach the routes proven to
    // honour it. A wrong answer that looks right is worse than a refusal the
    // caller can see — see scopedRouteSupported.
    if (!scopedRouteSupported(url.pathname)) {
      respondJson(response, 501, {
        error: 'This route is not workspace-scoped yet — use the unslugged path',
        route: url.pathname
      })
      return
    }
    // One check for every scoped node route, so a new one cannot forget it.
    const nodeId = nodeIdOfRoute(url.pathname)
    if (nodeId !== null && !nodeInScope(scope, deps.store.ownerOf(nodeId))) {
      // 404, not 403: a scoped URL must not confirm that nodes exist outside it.
      respondJson(response, 404, { error: 'Not in this workspace' })
      return
    }
  }
  /**
   * THE INTERNET GATE (§9, §11 · ④), mounted per workspace session.
   *
   * FIRST, and deliberately ahead of handleMobileApi. Two reasons, and both
   * would be bugs if this sat below it:
   *
   *  1. The pairing gate (C1) is the LAN tier's credential. An internet caller
   *     holds a call credential and no pairing token, so a call route behind C1
   *     would demand the very thing §9 exists to replace — "the internet tier
   *     swaps pairing token → passkey token", not "in addition to".
   *  2. C1 lets everything through when no pairing token is configured. A route
   *     below it would inherit that escape. Mounted here, it cannot: the only
   *     thing that opens this route is a credential this gate verified.
   *
   * So the two gates are independent, and this one never asks what the other
   * decided, never reads the pairing token, and never looks at which listener
   * the bytes arrived on — the mobile listener binds 0.0.0.0, so the LAN and
   * the internet are the same socket and a listener tells you nothing.
   *
   * `scope === null` is the whole guard for unslugged paths: an exported agent
   * is addressable because the WORKSPACE is, so a call that named no workspace
   * has no focused-session reading. It falls through to the 404 at the bottom.
   */
  if (deps.calls && scope !== null) {
    if (await handleCallRoutes(request, response, url, deps.calls, scope)) return
  }
  /** The workspace this request is answering for. */
  const scopedId = scope ?? deps.store.focusedId
  const scopedState = (): WorkspaceState => deps.store.workspaceState(scopedId)
  /**
   * The machine's own page is the phone client. When it is missing, say so
   * plainly rather than serving something else that looks like the app — a
   * silent fallback to a different UI is how /lite survived long after
   * anything pointed at it.
   */
  const pageMissing = (): void => {
    response.writeHead(503, { 'content-type': 'text/html; charset=utf-8' })
    response.end(
      '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<title>Cookrew — not built</title>' +
        '<body style="font:16px/1.6 -apple-system,sans-serif;padding:32px;background:#faf8f4;color:#2d2a20">' +
        '<h1 style="font-size:18px">This Mac’s page is not built</h1>' +
        '<p>The phone client is the web build in out/lan-page. Run <code>npm run lan:build</code> and reload.</p>'
    )
  }

  // `/api/hello`, ABOVE the pairing gate on purpose: it exists for a phone
  // that does not hold the pairing token yet, and proves this Mac is the
  // device the registry named before the phone sends it anything. It answers
  // nothing without an account.
  if (
    await handleIdentityRoutes(
      request,
      response,
      url,
      // The origins are the SERVER's, not the account's, so they are threaded
      // in here rather than asked of index.ts — which would have to learn
      // about listeners it deliberately knows nothing about.
      deps.identity && {
        ...deps.identity,
        selfOrigins: mobileSelfOrigins,
        /**
         * The admission route is the one place the root token opens on its
         * own (v3, V3-21). It reads the RUNNING token first, because that is
         * the one a rotation updates — and falls back to the injected one, so
         * a caller that drives `handle` without starting a server is not
         * refused for a singleton it never primed. The 'other' gate one block
         * down already reads this way; the two disagreeing meant a
         * direct-handle caller could use the root on every ordinary route and
         * not on the one route this module says it may open.
         */
        pairingToken: () => activePairingToken ?? deps.pairingToken ?? null,
        // Per process, because that is the lifetime of the burst it bounds.
        admitLimiter
      },
      bridgeDevice
    )
  ) {
    return
  }

  if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    // A machine of an account points at the console instead of handing out its app (console-pointer.ts).
    const account = deps.identity?.account() ?? null
    const pointer = consolePointerFor({
      signedIn: account !== null,
      remoteAddress: request.socket.remoteAddress,
      viaRelay: request.headers[RELAY_MARKER] === '1',
      consoleOrigin: consoleOrigin(),
      machineId: account?.deviceId ?? null,
      machineName: account?.name ?? machineCopy('This Mac', process.platform)
    })
    if (pointer !== null) {
      sendBody(
        response,
        200,
        { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': CONSOLE_POINTER_CSP, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' },
        Buffer.from(pointer, 'utf8'),
        request.headers['accept-encoding']
      )
      return
    }
    if (!servePageIndex(request, response, deps, servedSlug)) pageMissing()
    return
  }


  // Renderer bundle + full remote API (consumed by remote-api.ts).
  // Hand the API the RESOLVED credentials, not the caller's optional ones.
  //
  // handleMobileApi's C1 gate reads `deps.pairingToken` and, by design, lets
  // everything through when it is absent (the loopback-embedder escape, pinned
  // in tests/mobile-auth.test.ts). index.ts simply never passed one — so this
  // 0.0.0.0 listener selected that escape and every mutating route (terminal
  // input, workspace switch, recover, restore, uploads) was open on the LAN.
  //
  // startMobileServer always mints a token, so injecting it here means the gate
  // can no longer be disabled by a caller forgetting a field. The escape now
  // requires deliberately constructing MobileApiDeps without one, which only an
  // in-process embedder can do.
  const authed = {
    ...deps,
    // The resolved workspace travels WITH the request into the API layer,
    // rather than each handler re-deriving it (or, as before, not deriving it
    // at all and answering for focus).
    scope,
    // Trace-perf T1: the phone card's latest checkpoint, off the TraceReader
    // this server already holds — tail-read, no PTY.
    latestCheckpoint: (terminalId: string) => deps.traces.latestCheckpoint(terminalId),
    pairingToken: activePairingToken ?? deps.pairingToken,
    // Read at each check, not once per request: an open stream must lose owner
    // detail when rotation revokes the token it was opened with.
    pairingTokenNow: () => activePairingTokenValue() ?? deps.pairingToken ?? null,
    // The second door: each admitted phone's own companion token. Checked by
    // the same gate as the global one, so a per-device credential is not a
    // phone that half works.
    companionToken: (candidate: string) => deps.identity?.admitted.accepts(candidate) ?? false,
    // v3 (V3-21): the decision, not the tokens. mobile-api keeps `pairingToken`
    // to know a gate exists at all; whether THIS credential opens it is asked
    // here, so the root-only-on-admission rule cannot be re-derived there.
    // THE OWNER'S OWN DOOR NEEDS NO TOKEN (owner-door.ts): a request that came through it
    // came down the owner link, which nothing else can reach. Answered here, in the one
    // gate every route below asks, so the owner's window is the owner on all of them.
    companionGate: (presented: string | null) =>
      fromOwnerDoor(request) ||
      companionGate(
        presented,
        (candidate) => deps.identity?.admitted.deviceFor(candidate) ?? null,
        activePairingToken ?? deps.pairingToken ?? null,
        !perDeviceOnlyFor(deps)
      ),
    wallToken: activeWallToken ?? deps.wallToken,
    bridgedDeviceId: bridgeDevice?.deviceId ?? null,
    bridgedDeviceName: bridgeDevice?.name ?? null
  }
  recordBridgeDevice(request, url, deps, bridgeDevice)
  if (await handleMobileApi(request, response, url, authed as MobileApiDeps)) return

  // The fleet feed (src/main/fleet). Below the /api GET gate, and asking
  // for the PAIRING scope on top of it: the wall token reads no note bodies.
  if (
    handleFleetRoutes(request, response, url, {
      service: () => fleetServiceFor(deps, levelsOptions(deps)),
      paired: (req, u) => !authed.pairingToken || authed.companionGate(presentedToken(req, u))
    })
  )
    return


  // MOVED BELOW THE DELEGATION, and that is the whole change to it.
  //
  // It used to answer ABOVE handleMobileApi, which meant it was the one /api
  // route that never reached the C1 choke point at all — not "open because
  // reads were open", but structurally out of the gate's reach. It leaks
  // little on its own (a feature flag), and that is exactly why it is worth
  // moving rather than gating in place: a second copy of the auth check here
  // is a second thing to keep in step, and one gate in one place is the
  // property that made the read hole findable in the first place.
  if (request.method === 'GET' && url.pathname === '/api/browser/capabilities') {
    respondJson(response, 200, { interactive: deps.interactiveBrowserEnabled() })
    return
  }

  /**
   * WHAT THE PHONE FOUND WHEN IT TRIED TO REACH THIS MAC.
   *
   * Beside /api/reach and gated the same way — below handleMobileApi, so the
   * POST has already been challenged for the pairing (or an admitted phone's
   * own) token and the GET for at least the read-only one. On top of that both
   * require a cookrew-seal/2 inner request and owner pairing
   * (path-report-routes.ts): a report names this Mac's addresses. The device is the
   * one the BRIDGE named, never one the body claims: `bridgeDevice` was taken
   * off the request above and cannot be set by the caller.
   *
   * It exists because the alternative was a photograph of a phone screen. See
   * path-reports.ts.
   */
  if (
    await handlePathReportRoutes(request, response, url, {
      device: { deviceId: bridgeDevice?.deviceId ?? null, ...(bridgeDevice?.name ? { name: bridgeDevice.name } : {}) },
      // The owner's credential, as the fleet feed above asks it: a GET needs
      // it on top of a cookrew-seal/2 road; the wall token reads nothing here.
      owner: !!authed.pairingToken && authed.companionGate(presentedToken(request, url))
    })
  ) {
    return
  }

  // A sandbox host's sandboxes (sandbox-host/routes.ts): below the credential gate, the owner's pairing only.
  if (
    await handleSandboxRoutes(request, response, url, {
      host: deps.sandboxes?.() ?? null,
      owner: !!authed.pairingToken && authed.companionGate(presentedToken(request, url))
    })
  ) {
    return
  }

  // A workspace shared into this sandbox device, and its patch back (sandbox-share/routes.ts): 404 off a sandbox, the owner's pairing only.
  if (
    await handleShareRoutes(request, response, url, {
      sink: deps.shares?.() ?? null,
      owner: !!authed.pairingToken && authed.companionGate(presentedToken(request, url))
    })
  ) {
    return
  }

  // A sandbox device's room (main/room/routes.ts), for the owner's pairing; a guest was answered above.
  if (
    await handleRoomRoutes(request, response, url, {
      room: deps.room?.()?.service ?? null,
      cards: deps.room?.()?.cards ?? null,
      artifacts: deps.room?.()?.artifacts?.() ?? null,
      caller: async () => {
        const username = deps.identity?.account()?.username
        return username && authed.pairingToken && authed.companionGate(presentedToken(request, url)) ? { role: 'owner', username } : null
      }
    })
  ) {
    return
  }

  /**
   * WHERE ELSE THIS MAC ANSWERS — the companion's own copy of the reach card.
   *
   * A phone reached over the relay has no way to discover that the Mac is on
   * the Wi-Fi it just joined: its origin is cookrew.dev and cookrew.dev is the
   * long way round. So the desktop tells it, over whatever path it is already
   * on, and the phone races what it is told (path/switch.ts).
   *
   * THE SAME CARD IT PUBLISHES, built by the same function — a second
   * classification here would be a second chance to call a tailnet address a
   * LAN one and switch a phone onto a path that cannot carry it.
   *
   * Below handleMobileApi for the ordinary credential gate; the route also
   * requires owner pairing and v2 seal proof before building the answer.
   * `relay` is absent because this route cannot know it —
   * the link is index.ts's, and a phone reading this is not looking for the
   * path it is already on.
   */
  if (request.method === 'GET' && url.pathname === '/api/reach') {
    // This legacy response can contain LAN addresses. Neither the relay nor a
    // read-only wall credential may receive it without an authenticated v2 seal.
    if (!sealedV2Of(request)) return respondJson(response, 403, { error: 'sealed session required' })
    if (!authed.pairingToken || !authed.companionGate(presentedToken(request, url))) {
      return respondJson(response, 403, { error: 'owner pairing required' })
    }
    const account = deps.identity?.account() ?? null
    if (!account) {
      respondJson(response, 404, { error: 'no account on this desktop' })
      return
    }
    const card = reachCard({
      deviceId: account.deviceId,
      endpoints: mobileEndpointList(),
      certFp: activeCertFingerprint(),
      relay: false,
      at: Date.now()
    })
    /**
     * `trusted` SITS BESIDE THE CARD, NEVER INSIDE IT.
     *
     * The card's members are the ones the registry's reader names and the
     * ones a signature covers (registry/src/v2-reach.ts · `cardOf`); a field
     * added inside it would break every verification on the phone. This is a
     * fact about the CERTIFICATE rather than about where the Mac is, so it
     * travels alongside — and it is EMPTY unless a valid chain is held, so a
     * phone that reads a name here can dial it without a warning.
     */
    respondJson(
      response,
      200,
      reachAnswer({
        deviceId: card.deviceId,
        lan: card.lan,
        tailnet: card.tailnet,
        trusted: trustedOrigins(),
        publish: deps.reachPublish?.() ?? { acceptedAt: null, refused: null },
        now: Date.now()
      })
    )
    return
  }

  /**
   * THE OWNER'S PUBLIC FACE, for the companion's avatar and its path sheet.
   *
   * Below handleMobileApi, so it needs a read credential. Unlike /api/reach,
   * this public-face route does not require a sealed session. A paired phone is an admitted
   * device of this account and may see what any of the account's devices see:
   * a name, two initials, an avatar. companion-account.ts builds the answer
   * member by member; nothing here may grow a field by accident.
   *
   * The registry origin is in it because the companion cannot work it out.
   * Its own origin is this Mac or the relay, so "Switch desktop" had been a
   * hard-coded cookrew.dev — wrong for anyone self-hosting, and wrong in every
   * test environment.
   */
  if (request.method === 'GET' && url.pathname === '/api/account') {
    const face = companionAccount(
      deps.identity?.account() ?? null,
      deps.identity?.registryOrigin() ?? '',
      deps.identity?.profileFace?.() ?? null
    )
    if (!face) {
      respondJson(response, 404, { error: 'no account on this desktop' })
      return
    }
    respondJson(response, 200, face)
    return
  }

  if (request.method === 'GET' && url.pathname === '/api/state') {
    // Activities are tracked globally by terminal id, so an unfiltered map
    // leaks every OTHER workspace's agents into a scoped canvas — the node
    // list is scoped but the activity map was not, which is the same
    // wrong-answer-looks-right shape the scope check exists to stop.
    const scopedNodeIds = new Set(scopedState().nodes.map((node) => node.id))
    const activities = Object.fromEntries(
      deps.turns
        .list()
        .filter((activity) => scope === null || scopedNodeIds.has(activity.terminalId))
        .map((activity) => [activity.terminalId, activity])
    )
    // Git-enriched like /api/workspace (same coalescing cache), so the lite
    // client's git chips light up too — terminals carry node.git.
    // The full canvas — the mobile client mirrors the desktop layout, so
    // every node ships with its position/size, not just terminals.
    const running = (id: string): boolean => deps.ptys.get(id) !== undefined
    const json = await liteStateJson(scopedState(), deps.ops.gitGlance ?? deps.ops.gitInfo, running, { activities, voiceEnabled: deps.voice.enabled })
    respondJsonText(response, 200, json)
    return
  }

  const outputMatch = url.pathname.match(/^\/api\/terminal\/([^/]+)\/output$/)
  if (request.method === 'GET' && outputMatch) {
    const session = deps.ptys.get(outputMatch[1])
    if (!session) {
      respondJson(response, 404, { error: 'Terminal not running' })
      return
    }
    respondJson(response, 200, {
      // Full scrollback, not just the viewport — the phone's fullscreen view
      // is scrollable, so history has to travel with the payload.
      output: session.fullText(),
      // ASKED, not inferred, when the multiplexer models agents: herdr
      // reports working/idle directly, and 2s of silence mid tool-call is
      // not idleness. The heuristic stays for backends that cannot say.
      busy: agentStatus(session.sessionName) === 'working' || session.idleFor() < 2000,
      // Screen geometry so the phone can scale the full view to fit: lines
      // are at most `cols` chars, so font-size = screenWidth / cols.
      cols: session.cols,
      rows: session.rows
    })
    return
  }

  if (request.method === 'GET' && url.pathname === '/api/browser/thumbs') {
    // Many pictures in one exchange, and only the ones that changed — see
    // browser-thumb-batch.ts. The heartbeat is still sent per id, because
    // asking is what makes a headless frame exist.
    // ONLY THIS CANVAS'S BROWSER CARDS. The ids arrive on the query, so the
    // slug layer's node-membership check never sees them; a client scoped to
    // one workspace must not be able to read another's pictures by naming
    // their ids. Anything else asked for answers as "no frame".
    const ids = parseBatchIds(url.searchParams.get('ids'))
    // A slug reads its own canvas; the owner's unslugged client reads every workspace's.
    const browsers =
      scope !== null
        ? scopedBrowserIds(scopedState().nodes)
        : ownerBrowserIds(ids, (id) => deps.store.nodeAcrossWorkspaces(id)?.node)
    // The heartbeat for every card THIS canvas owns, frame or no frame yet —
    // under the headless runtime asking is what makes the picture exist.
    // Every asked id is answered; one outside the canvas answers no-frame.
    await Promise.all(ids.map((id) => (browsers.has(id) ? deps.browserThumbRequested?.(id) : undefined)))
    if (scope === null) {
      const wake = parseBatchIds(url.searchParams.get('wake')).filter((id) => browsers.has(id))
      if (wake.length > 0) deps.browserTileWake?.(wake)
    }
    const frames = batchFrames(
      ids,
      parseKnownVersions(url.searchParams.get('known')),
      scopedThumbLookup(browsers, (id) => deps.browserThumb(id))
    )
    sendBody(
      response,
      200,
      { 'content-type': 'application/json', 'cache-control': 'no-store' },
      Buffer.from(JSON.stringify({ frames })),
      request.headers['accept-encoding']
    )
    return
  }

  const thumbMatch = url.pathname.match(/^\/api\/browser\/([^/]+)\/thumb$/)
  if (request.method === 'GET' && thumbMatch) {
    // Heartbeat first, and AWAITED — this is what produces the frame when the
    // headless runtime owns the page, and what restarts the desktop's legacy
    // capture when it does not. Either way, asking is what makes a picture
    // exist, so reading the cache before it would answer 404 forever.
    await deps.browserThumbRequested?.(thumbMatch[1])
    const thumb = deps.browserThumb(thumbMatch[1])
    if (!thumb) {
      respondJson(response, 404, { error: 'No thumbnail yet' })
      return
    }
    response.writeHead(200, {
      // The type the frame really is: png from a webview capture, jpeg from a
      // headless screenshot. Mislabelling leaves the phone decoding a lie.
      'content-type': thumb.type,
      'cache-control': 'no-store'
    })
    response.end(thumb.data)
    return
  }

  const inputMatch = url.pathname.match(/^\/api\/terminal\/([^/]+)\/(input|ask)$/)
  if (request.method === 'POST' && inputMatch) {
    // An offline agent is woken (resumed on its session) rather than refused;
    // one still waking is waited for, so the words never beat its boot.
    const session = deps.wakeAgent ? await deps.wakeAgent(inputMatch[1]) : deps.ptys.get(inputMatch[1])
    if (!session) {
      respondJson(response, 404, { error: 'Terminal not running' })
      return
    }
    const body = await readJson<{ text?: string }>(request)
    const typed = (body.text ?? '').trim()
    if (!typed) {
      respondJson(response, 400, { error: 'Missing text' })
      return
    }
    // A shared card is told which Room this is and that its owner is speaking (room-service.ts · ownerPrompt).
    const text = deps.roomPrompt ? await deps.roomPrompt(inputMatch[1], typed).catch(() => typed) : typed
    // Producer serialization: mobile-api's 409 while a dispatch stamp is
    // armed ran BEFORE this handler, but it is a fast-path refusal only, not
    // load-bearing (Sol r5 P0-1) — a dispatch can arm in the await gaps
    // between that check and the writes below. The invariant is enforced at
    // the submit sites (Sol r7 P0-2): /input routes through ownerSubmit — THE
    // lease-holding submit primitive, one owner holder across paste and CR —
    // and /ask through askTerminal's own acquisition. Either refusal (a
    // dispatch mid-delivery, another owner submission, a contaminated input
    // box) is surfaced as a 409 the phone can show, never a silent byte drop.
    if (inputMatch[2] === 'input') {
      const verdict = await ownerSubmit(session, `${text}\r`)
      if (verdict.ok) respondJson(response, 200, { ok: true })
      else respondJson(response, 409, { error: verdict.reason })
    } else {
      try {
        // ONE CONTRACT, EVERY CALLER: the phone runs the SAME verified path as
        // the CLI. This route used to return the bare reply, so a dropped
        // brief came back as 200 with an empty string — and the phone is
        // exactly where an owner is least able to tell that from a slow agent.
        const { reply, submitRetries } = await deliverAndConfirm({
          terminalId: inputMatch[1],
          agentName: deps.store.node(inputMatch[1])?.name ?? inputMatch[1],
          prompt: text,
          deliver: () => askTerminal(session, text, { timeoutMs: 120000 }),
          observe: terminalDeliveryDeps(deps.turns, (data) => session.write(data)),
          history: () => deps.turns.history(inputMatch[1])
        })
        respondJson(response, 200, { ok: true, reply: replyText(reply, submitRetries) })
      } catch (error) {
        if (error instanceof DeliveryError) {
          // The outcome and its remedy ride the BODY, and a caller MUST NOT
          // switch on the status alone: `unsubmitted` and `dropped` are both
          // 502 while their remedies are OPPOSITE — one wants a bare carriage
          // return, the other wants the whole brief resent, and each corrupts
          // the input box when applied to the other. HTTP's vocabulary is too
          // small to carry that distinction; `outcome` is the fact.
          respondJson(response, ASK_HTTP_STATUS[error.outcome], {
            error: error.message,
            outcome: error.outcome,
            remedy: ASK_REMEDY[error.outcome]
          })
          return
        }
        respondJson(response, 409, {
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }
    return
  }

  if (request.method === 'POST' && url.pathname === '/api/say') {
    const body = await readJson<{ text?: string }>(request)
    await deps.voice.speak(body.text ?? '')
    respondJson(response, 200, { ok: true })
    return
  }

  if (request.method === 'GET' && servePageAsset(request, response, deps, url.pathname)) return

  respondJson(response, 404, { error: 'Not found' })
}
