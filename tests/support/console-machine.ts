import { EventEmitter } from 'node:events'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createAccountPairDoor } from '../../src/main/account-pair'
import { readCardSignin, writeCardSignin, type CardSigninDeps } from '../../src/main/card-signin'
import { createBrowserCast } from '../../src/main/browser-cast'
import { createSocketBridge } from '../../src/main/socket-bridge'
import { createCardControl } from '../../src/main/card-control'
import { markSigninHandoffs } from '../../src/main/mobile-api'
import { findChrome, HeadlessInstance } from '../../src/main/headless-chrome'
import type { ViewerWho } from '../../src/shared/remote-access'
import { forwardLoopback, LOOPBACK_BODY_MAX, loopbackPortAllowed, readLoopbackRequest } from '../../src/main/loopback-forward'
import { handleAccountPairRoutes } from '../../src/main/account-pair-routes'
import type { AgentRegistryEntry } from '../../src/main/agent-registry'
import { companionAccount } from '../../src/main/companion-account'
import { ADD_KEY_STEM, setupLines } from '../../src/main/route/setup'
import { createAdmittedDeviceStore } from '../../src/main/admitted-devices'
import { createCanvasBridge, loopbackDialer, RELAY_MARKER } from '../../src/main/canvas-bridge'
import { createSealTerminus, isSealPath, routeSeal, type SealTerminus } from '../../src/main/canvas-seal-terminus'
import { createConnectCodes } from '../../src/main/connect-code'
import { handlePhonePairRoutes, PhonePairing } from '../../src/main/phone-pairing'
import { carriesSealProof, sealProofHeaders } from '../../src/main/seal-proof'
import { passesSealedOnly } from '../../src/main/seal-marks'
import { createCanvasLink, type CanvasLink } from '../../src/main/canvas-link'
import { handleFleetRoutes } from '../../src/main/fleet/routes'
import { createFleetService } from '../../src/main/fleet/service'
import { levelsSourcesFrom } from '../../src/main/fleet/sources'
import type { BoardSources } from '../../src/main/board-index'
import { bearerToken, presentedToken, readJson, respondJson, startSse, type SseSend } from '../../src/main/mobile-http'
import { takeRelayDevice } from '../../src/main/relay-device'
import { handleUseSourceRoutes, isUseSourceRoute } from '../../src/main/use-source-routes'
import type { WorkspaceStore } from '../../src/main/store'
import { handleStreamRoutes } from '../../src/main/stream-routes'
import { createStreamService } from '../../src/main/stream-service'
import { createV2CallTokenVerifier, v2KeysOverHttp } from '../../src/main/v2-call-token'
import type { AccountFile } from '../../src/main/account-v2'
import type { BoardPhase } from '../../src/shared/board'
import type { TerminalNodeData, WorkspaceMeta, WorkspaceState } from '../../src/shared/model'
import { PATH_REPORT_ROUTE } from '../../src/shared/path-report'
import type { AgentTuningState } from '../../src/shared/agent-tuning'
import type { CardRouteState, RouteState } from '../../src/shared/route'
import type { TerminalActivity, TurnRecord } from '../../src/shared/turn'
import { GIT, PROFILE, activity, browser, note, terminal } from '../fleet-fixture'

/**
 * ONE MACHINE OF AN ACCOUNT, FOR THE CONSOLE'S ACCEPTANCE: what the console
 * meets when it reaches a desktop through the relay, without the app.
 *
 * WHAT IS REAL: the line it holds to the registry and the bridge that turns
 * frames back into requests (main/canvas-link.ts, canvas-bridge.ts), the door
 * a browser enters with the account's pass (main/account-pair.ts, checked
 * against the registry's own keys), the list of devices that door admitted,
 * and the fleet feed (main/fleet). A request reaches the routes below exactly
 * as it reaches a desktop's: on loopback, marked by the bridge, naming the
 * device the registry says is asking.
 *
 * WHAT IS A FIXTURE: the canvas (two workspaces, three agents, a note and a
 * browser, all invented), the terminals (a few frames with colours, a wide
 * character and a cursor; what is typed is echoed and kept) and everything a
 * desktop answers from its own state. Every request is recorded, and so is
 * every address the fixture had no answer for: a route the console asks that
 * is missing here is a finding, not a silent 404.
 */

export const KITCHEN = 'w-kitchen'
export const GARDEN = 'w-garden'
export const ADA = 't-ada'
export const BASIL = 't-basil'
export const CLEO = 't-cleo'

export interface MachineRequest {
  readonly method: string
  readonly path: string
  readonly status: number
  readonly at: number
}

export interface TypedInput {
  readonly terminalId: string
  readonly data: string
  readonly id: string | null
  readonly at: number
}

export interface FixtureMachine {
  readonly deviceId: string
  readonly name: string
  readonly origin: string
  readonly requests: readonly MachineRequest[]
  /** `METHOD /path` of every address this fixture had no answer for, once each. */
  readonly unanswered: readonly string[]
  /** What was typed into a terminal, in the order it arrived. */
  readonly typed: readonly TypedInput[]
  /** Is the line to the registry held now. */
  held(): boolean
  /** A sealed-only machine: sealed sessions open with it now, and plain relayed requests it refused. */
  sealed(): { readonly sessions: number; readonly refusedPlain: number }
  /**
   * The owner at a sealed-only machine, New device → A phone: a pair code minted at the registry (its
   * step-up is the account password) and armed here. Answers the code the machine shows.
   */
  armPhonePair(password: string): Promise<string>
  /**
   * The owner presses SAME WORDS for the browser waiting with its six words (main/index.ts ·
   * 'phone-pair:answer', as tests/pair-qa-matrix.test.ts · macSays reproduces it): the console page
   * of this machine, its connect code in the fragment, sealed to that browser, then published.
   * Answers the words both screens showed, or null when nobody waits.
   */
  sameWords(): Promise<readonly string[] | null>
  /** Hold the line (a machine with Cookrew open), or let go of it (closed). */
  online(): Promise<void>
  offline(): Promise<void>
  close(): Promise<void>
  /** With options.interactive: mark a card desktop-session-only (it detaches to the cast at once). */
  markSigninHandoff(cardId: string): void
  endSigninHandoff(cardId: string): void
  /** Who holds control of a cast card now, or null. */
  controlHolder(cardId: string): { device: string; name: string; until: number } | null
  /** The localhost demo page Chrome shows on the cast, or null. */
  demoOrigin(): string | null
  /** The Mac browser's own cookies (to prove its session stayed put), or []. */
  macCookies(): Promise<readonly unknown[]>
  /** What the demo echo page in the Mac browser shows it received: "<count> · <last event>" + its input value. */
  macEcho(): Promise<string>
}

export interface FixtureMachineOptions {
  /** The registry, as a desktop dials it. */
  readonly registry: string
  readonly username: string
  readonly deviceId: string
  readonly name: string
  readonly appVersion: string
  /** The desktop's own session at the registry: what holds its line. */
  readonly token: string
  readonly now?: () => number
  /**
   * TAKES ONLY SEALED CONNECTIONS on the relay line (the owner's MacBook, 2026-12-04: main/seal-marks.ts ·
   * sealedOnly), answering cookrew-seal/2 on its connect code. A browser reaches it only once paired:
   * console.cookrew.dev/pair with the code its New device → A phone shows, then the code in the handout.
   */
  readonly sealedOnly?: { readonly consoleOrigin: string }
  /** The Menu card's page (example.invalid when not named). */
  readonly menuUrl?: string
  /** Answers GET/POST /api/browser/<card>/signin as a desktop does (card-signin.ts); none when not given. */
  readonly cardSignin?: CardSigninDeps
  /** Forwards POST /api/loopback/<port> to this computer's 127.0.0.1 as a desktop does (loopback-forward.ts). */
  readonly loopback?: boolean
  /**
   * Serve a browser card's LIVE CAST (createBrowserCast on a real Chrome) over the
   * relay the way a phone reaches it — /api/socket-bridge, not a WebSocket — with
   * card-control and a desktop-session-only mark the driver can set. cardId is the
   * browser node that becomes interactive; demoUrl is the localhost page Chrome
   * loads (one is served if absent). Off by default; other fixtures are unchanged.
   */
  readonly interactive?: { readonly cardId: string; readonly demoUrl?: string }
}

const ESC = '\u001b'
const CLEAR = `${ESC}[2J${ESC}[H`

/** A terminal's screen as a desktop serializes it: cleared, then drawn, the cursor left after the prompt. */
export const terminalFrame = (name: string): string =>
  [
    CLEAR,
    `${ESC}[1;32m✓${ESC}[0m ${name} on the acceptance stage\r\n`,
    `${ESC}[31mred${ESC}[0m ${ESC}[32mgreen${ESC}[0m ${ESC}[34mblue${ESC}[0m ${ESC}[1;33mbold yellow${ESC}[0m ${ESC}[30;46m on cyan ${ESC}[0m\r\n`,
    `wide: 你好，世界 ｜ ok\r\n`,
    `${ESC}[38;5;208morange 256${ESC}[0m ${ESC}[38;2;120;200;255mtruecolor${ESC}[0m\r\n`,
    `$ `
  ].join('')

interface Session {
  readonly bus: EventEmitter
  readonly cols: number
  readonly rows: number
  screen: string
}

function canvas(menuUrl = 'https://example.invalid/menu'): { metas: WorkspaceMeta[]; states: Record<string, WorkspaceState> } {
  const kitchen = {
    name: 'Kitchen',
    dir: '/work/kitchen',
    dirs: ['/work/kitchen'],
    nodes: [
      terminal(ADA, 'Ada', 'claude', { orch: true, brief: 'Keep the invented kitchen running', cwd: '/work/kitchen', git: GIT }),
      terminal(BASIL, 'Basil', '', { cwd: '/work/kitchen', git: GIT, position: { x: 480, y: 0 } }),
      note('n-plan', '# Kitchen plan\n\nmise en place, then service'),
      browser('b-menu', 'Menu', [menuUrl])
    ],
    connections: [
      { id: 'c1', a: 'n-plan', b: ADA },
      { id: 'c2', a: ADA, b: 'b-menu' }
    ]
  } as unknown as WorkspaceState
  const garden = {
    name: 'Garden',
    dir: '/work/garden',
    dirs: ['/work/garden'],
    nodes: [terminal(CLEO, 'Cleo', 'codex', { cwd: '/work/garden', git: GIT })],
    connections: []
  } as unknown as WorkspaceState
  return {
    metas: [
      { id: KITCHEN, name: 'Kitchen', dir: '/work/kitchen', dirs: ['/work/kitchen'], icon: '🍳', slug: 'kitchen' },
      { id: GARDEN, name: 'Garden', dir: '/work/garden', dirs: ['/work/garden'], icon: '🌿', slug: 'garden' }
    ] as unknown as WorkspaceMeta[],
    states: { [KITCHEN]: kitchen, [GARDEN]: garden }
  }
}

export async function startFixtureMachine(options: FixtureMachineOptions): Promise<FixtureMachine> {
  const now = options.now ?? Date.now
  const started = now()
  const base = mkdtempSync(path.join(tmpdir(), 'cookrew-console-machine-'))
  const requests: MachineRequest[] = []
  const unanswered: string[] = []
  const typed: TypedInput[] = []
  const { metas, states } = canvas(options.menuUrl)
  const focused = KITCHEN

  // ── the live cast (createBrowserCast on a real Chrome), when asked ──────────
  const handoffCards = new Set<string>()
  const handoffBus = new EventEmitter()
  let cast: { socketBridge: ReturnType<typeof createSocketBridge>; control: ReturnType<typeof createCardControl>; instance: HeadlessInstance; demoOrigin: string; servers: http.Server[] } | null = null
  const chromePath = options.interactive ? findChrome() : null
  if (options.interactive && chromePath) {
    const card = options.interactive.cardId
    const servers: http.Server[] = []
    let demoOrigin = options.interactive.demoUrl ?? ''
    if (!demoOrigin) {
      // An ECHO page: it records every press/key/touch it receives and shows the
      // typed value, so a driver can read (evaluate) exactly what the Mac browser
      // got from the phone — proof the cast input landed, not just pixels.
      const demo = http.createServer((_q, s) => {
        s.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'demo_session=yes; Path=/' })
        s.end(`<!doctype html><title>Echo</title><meta name=viewport content="width=device-width,initial-scale=1">
<body style="margin:0;background:#0a5;color:#fff;font:600 22px system-ui">
<h1 style="margin:16px 20px 6px">Echo sign-in</h1>
<input id=f autofocus placeholder="type here" autocomplete=off style="position:absolute;left:20px;top:110px;width:calc(100% - 40px);height:110px;font-size:24px;padding:12px;box-sizing:border-box">
<button id=b type=button style="position:absolute;left:20px;top:238px;font-size:18px;padding:10px 18px">Log in</button>
<div id=echo style="position:absolute;left:20px;top:300px;font:600 18px ui-monospace">(nothing yet)</div>
<div id=val style="position:absolute;left:20px;top:340px;font:600 18px ui-monospace">value: </div>
<script>
let n=0; const E=document.getElementById('echo'), V=document.getElementById('val'), F=document.getElementById('f')
function say(s){ n++; E.textContent = n+' · '+s; V.textContent='value: '+F.value }
for (const ev of ['mousedown','mouseup','touchstart','touchend','pointerdown','click'])
  document.addEventListener(ev,(e)=>{ if(ev==='click'&&(e.target===document.getElementById('b'))) return; say(ev+' '+Math.round(e.clientX||0)+','+Math.round(e.clientY||0)) },true)
F.addEventListener('input',()=>say('input')); F.addEventListener('keydown',(e)=>say('key '+e.key))
document.getElementById('b').addEventListener('click',()=>say('LOGIN clicked'))
</script></body>`)
      })
      await new Promise<void>((r) => demo.listen(0, '127.0.0.1', () => r()))
      demoOrigin = `http://127.0.0.1:${(demo.address() as AddressInfo).port}/`
      servers.push(demo)
    }
    const instance = new HeadlessInstance({ executablePath: chromePath, profileDir: path.join(base, 'chrome'), width: 390, height: 700, tabs: [{ id: 'tab-a', url: demoOrigin, title: '' }], activeTabId: 'tab-a' })
    await instance.start()
    const control = createCardControl({})
    const phoneWho: ViewerWho = { key: 'device:sim', name: 'Owner iPhone', here: false }
    const castApi = createBrowserCast({
      getInstance: async (id) => (id === card ? instance : null),
      enabled: (id) => id === card,
      desktopToken: () => 'desk',
      paired: () => true, // the relay already gated this line; the cast server is loopback-only
      who: () => phoneWho,
      desktopSessionOnly: (id) => handoffCards.has(id),
      control
    })
    const castServer = http.createServer((_q, s) => { s.writeHead(426); s.end() })
    castServer.on('upgrade', (req, sock) => castApi.upgrade(req, sock))
    await new Promise<void>((r) => castServer.listen(0, '127.0.0.1', () => r()))
    servers.push(castServer)
    cast = { socketBridge: createSocketBridge({ port: (castServer.address() as AddressInfo).port }), control, instance, demoOrigin, servers }
  }

  // ── the canvas and its agents, as the fleet feed reads them ────────────────
  const store = Object.defineProperty(
    Object.assign(new EventEmitter(), {
      list: () => ({ workspaces: metas, activeId: focused }),
      workspaceState: (id: string) => states[id]
    }),
    'focusedId',
    { get: () => focused }
  )
  const live: TerminalActivity[] = [
    activity(ADA, 'thinking', { prompt: 'Plate the invented special', turnStartedAt: started - 20_000, updatedAt: started, glance: { status: '✻ Simmering…', tools: [], message: 'Tasting the sauce' } }),
    activity(CLEO, 'idle', { updatedAt: started })
  ]
  const ledger = new Map<string, TurnRecord[]>([
    [BASIL, [{ index: 1, prompt: 'Chop the invented herbs', reply: 'Chopped.', startedAt: started - 90_000, endedAt: started - 80_000 } as TurnRecord]]
  ])
  const board: BoardSources = {
    activeWorkspaceId: () => focused,
    live: () => live,
    ledger: () => ledger,
    registry: () => [],
    probe: () => new Map<string, BoardPhase>(),
    probeSubscribe: () => () => undefined,
    probeOnChange: () => () => undefined
  }
  const sources = levelsSourcesFrom({
    store: store as unknown as WorkspaceStore,
    board,
    turns: new EventEmitter(),
    machine: { name: () => options.name, appVersion: options.appVersion, profile: () => PROFILE },
    now,
    traits: () => []
  })
  const fleet = createFleetService({ ...sources, now }, 30)

  // ── the door, and who it has let in ───────────────────────────────────────
  const admitted = createAdmittedDeviceStore({ base, now })
  const verifier = createV2CallTokenVerifier({ keys: v2KeysOverHttp(options.registry), now })
  const account = { username: options.username, deviceId: options.deviceId, kind: 'desktop', name: options.name } as unknown as AccountFile
  const door = createAccountPairDoor({ account: () => account, grants: (token) => verifier.grant(token), admitted, platform: 'darwin', now })

  // ── the terminals ─────────────────────────────────────────────────────────
  const sessions = new Map<string, Session>()
  for (const state of Object.values(states)) {
    for (const node of state.nodes) {
      if (node.kind === 'terminal') sessions.set(node.id, { bus: new EventEmitter(), cols: 80, rows: 24, screen: terminalFrame(node.name) })
    }
  }

  const nodeOf = (terminalId: string): TerminalNodeData | null => {
    for (const state of Object.values(states)) {
      const node = state.nodes.find((one) => one.id === terminalId)
      if (node?.kind === 'terminal') return node
    }
    return null
  }
  // Everything the reader keeps (marks, its index) stays under this machine's own directory.
  const records = createStreamService({
    nodeOf,
    documentOf: () => Promise.reject(new Error('this fixture machine holds no transcript')),
    chainOptions: { projectsDir: path.join(base, 'projects'), lineageIds: () => [] },
    markOptions: { dir: path.join(base, 'marks') },
    stateOptions: { dir: path.join(base, 'stream') },
    now
  })

  const seatOf = (url: URL): string => {
    const seat = url.searchParams.get('seat')
    return seat !== null && states[seat] !== undefined ? seat : focused
  }
  const stateOf = (url: URL): WorkspaceState & { dirsGit: Record<string, unknown> } => {
    const state = states[seatOf(url)]
    // A card under a sign-in handoff carries signinHandoff, as a desktop does.
    const nodes = cast ? markSigninHandoffs(state.nodes as { id: string; kind: string }[], (id) => handoffCards.has(id)) : state.nodes
    return { ...state, nodes: nodes as typeof state.nodes, dirsGit: Object.fromEntries(state.dirs.map((dir) => [dir, GIT])) }
  }
  // A seated request reads its seat as the workspace in front (mobile-api.ts · store.enterSeat).
  const listOf = (url: URL): { workspaces: WorkspaceMeta[]; activeId: string } => ({ workspaces: metas, activeId: seatOf(url) })
  /** The roster, as the agent registry lists it: every agent of every workspace. */
  const roster = (): AgentRegistryEntry[] =>
    metas.flatMap((meta) =>
      states[meta.id].nodes.flatMap((node): AgentRegistryEntry[] =>
        node.kind !== 'terminal'
          ? []
          : [{ id: node.id, name: node.name, preset: node.preset, command: node.command, role: node.role ?? null, cwd: node.cwd, workspaceId: meta.id, workspaceName: meta.name, orch: node.orch === true, spawnedAt: started, active: true, updatedAt: started }]
      )
    )
  /** Routing as a desktop without a gateway says it: absent, nothing routed. */
  const routeState = (): RouteState => ({
    status: 'absent',
    gateway: null,
    why: null,
    defaultModel: null,
    providers: 0,
    models: [],
    quotas: [],
    live: [],
    harnesses: [],
    checkedAt: now(),
    autoGroup: false,
    sharedMcp: true,
    mcpServers: null,
    setup: { ...setupLines('/work/plugin'), addKeyLine: ADD_KEY_STEM }
  })
  const streams = new Set<http.ServerResponse>()

  const route = async (request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> => {
    const method = request.method ?? 'GET'
    const p = url.pathname
    const bridged = takeRelayDevice(request)
    // A phone's pair ceremony, above everything: its code is single use and minted here (phone-pairing.ts).
    if (pairing !== null && (await handlePhonePairRoutes({ request, response, method, path: p, deviceId: bridged?.deviceId ?? null, deviceName: bridged?.name ?? null, pairing, machine: () => options.deviceId }))) return true
    // Above the gate, as on a desktop: the door is for a device that holds no key here yet.
    if (await handleAccountPairRoutes(request, response, url, door, bridged)) return true
    if (method === 'POST' && p === '/api/pair') {
      // The door's last step shares its path with the offer; the routes above take GET and `/begin`.
      const reply = await door.finish({ body: await readJson<unknown>(request, 16 * 1024).catch(() => null), bridged: bridged === null ? null : { deviceId: bridged.deviceId } })
      respondJson(response, reply.status, reply.body)
      return true
    }
    const token = bearerToken(request)
    const holder = token === null ? null : admitted.deviceFor(token)
    if (method === 'GET' && p === '/api/auth/status') {
      respondJson(response, 200, { scope: holder === null ? 'none' : 'pairing', required: true, canWrite: holder !== null })
      return true
    }
    if (holder === null) {
      respondJson(response, 401, { error: 'Unauthorized — open the pairing URL shown on the desktop (it carries ?token=).' })
      return true
    }
    if (bridged !== null) admitted.record(bridged)
    if (handleFleetRoutes(request, response, url, { service: () => fleet, paired: () => true, gauges: { read: () => null } as never })) return true

    if (method === 'GET' && p === '/api/workspace') return respondJson(response, 200, stateOf(url)), true
    if (method === 'GET' && p === '/api/workspaces') return respondJson(response, 200, listOf(url)), true
    if (method === 'GET' && p === '/api/events') {
      const send = startSse(response)
      streams.add(response)
      request.on('close', () => streams.delete(response))
      if (!url.searchParams.get('boot')) send('workspace', stateOf(url))
      send('workspaces', listOf(url))
      for (const one of live) send('activity', one)
      if (cast) {
        // Browser sign-in handoffs, live: a card detaches to the cast the moment it is marked.
        const handoffs = (): { cardId: string; kind: string }[] => [...handoffCards].map((cardId) => ({ cardId, kind: 'signin' }))
        send('handoffs', handoffs())
        const onChange = (): void => send('handoffs', handoffs())
        handoffBus.on('change', onChange)
        request.on('close', () => handoffBus.removeListener('change', onChange))
      }
      return true
    }
    if (method === 'POST' && p === '/api/workspaces/switch') {
      const body = await readJson<{ id?: unknown }>(request).catch(() => ({}) as { id?: unknown })
      const id = typeof body.id === 'string' ? body.id : ''
      if (states[id] === undefined) return respondJson(response, 404, { error: `Workspace '${id}' not found` }), true
      // Nothing moves on the machine: the answer gives the device its seat.
      return respondJson(response, 200, { workspaces: metas, activeId: id, seat: id }), true
    }
    if (method === 'GET' && p === '/api/activity') return respondJson(response, 200, live.filter((one) => stateOf(url).nodes.some((node) => node.id === one.terminalId))), true
    if (method === 'GET' && p === '/api/account') return respondJson(response, 200, companionAccount(account, options.registry)), true
    if (method === 'GET' && p === '/api/agents') return respondJson(response, 200, { agents: roster() }), true
    if (method === 'GET' && (p === '/api/presets' || p === '/api/roles' || p === '/api/teams')) return respondJson(response, 200, []), true
    if (method === 'GET' && p === '/api/tuning') return respondJson(response, 200, {}), true
    if (method === 'GET' && p === '/api/route') return respondJson(response, 200, routeState()), true
    if (method === 'GET' && p === '/api/git') return respondJson(response, 200, GIT), true
    // No ear, no voice, no interactive browser: a desktop says so, it does not go silent.
    if (method === 'GET' && p === '/api/listen') return respondJson(response, 200, { available: false, locale: null }), true
    if (method === 'GET' && p === '/api/speak') return respondJson(response, 200, { available: false }), true
    if (method === 'GET' && p === '/api/browser/capabilities') return respondJson(response, 200, { interactive: cast !== null }), true
    if (method === 'GET' && p === '/api/browser/thumbs') return respondJson(response, 200, { frames: [] }), true
    // The browser card's live cast, reached as a phone reaches it (socket-bridge.ts).
    if (cast && method === 'GET' && p === '/api/socket-bridge') {
      const resuming = url.searchParams.get('resume')
      if (resuming !== null) {
        if (!cast.socketBridge.resume(resuming, Number(url.searchParams.get('after') ?? 0), response, presentedToken(request, url), false)) respondJson(response, 404, { error: 'no such bridged socket' })
        return true
      }
      const v = Number(url.searchParams.get('v') ?? 1)
      if (!cast.socketBridge.open(url.searchParams.get('path') ?? '', response, presentedToken(request, url), { v, plainLine: false })) respondJson(response, 503, { error: 'that socket cannot be bridged now' })
      return true
    }
    const bridgePost = cast ? p.match(/^\/api\/socket-bridge\/([0-9a-f-]{36})$/) : null
    if (cast && bridgePost && method === 'POST') {
      const body = await readJson<{ m?: unknown; s?: unknown; a?: unknown; v?: unknown; end?: unknown }>(request).catch(() => ({}) as Record<string, unknown>)
      const messages = Array.isArray(body.m) ? body.m.filter((m): m is string => typeof m === 'string') : []
      cast.socketBridge.post(bridgePost[1], { m: messages, s: Number(body.s) || undefined, a: Number.isInteger(body.a) ? (body.a as number) : undefined, v: Number(body.v) || undefined, end: body.end === true }, presentedToken(request, url), false)
      response.writeHead(204).end()
      return true
    }
    const loop = /^\/api\/loopback\/(\d{2,5})$/.exec(p)
    if (loop && method === 'POST' && options.loopback === true) {
      const port = Number(loop[1])
      if (!loopbackPortAllowed(port, [])) return respondJson(response, 403, { error: 'bad_port' }), true
      const asked = readLoopbackRequest(await readJson<unknown>(request, Math.ceil(LOOPBACK_BODY_MAX * 1.4) + 64 * 1024).catch(() => null))
      if (!asked) return respondJson(response, 400, { error: 'bad_request' }), true
      const answer = await forwardLoopback(port, asked)
      return respondJson(response, 'error' in answer ? answer.status : 200, answer), true
    }
    const signin = /^\/api\/browser\/([^/]+)\/signin$/.exec(p)
    if (signin && options.cardSignin && (method === 'GET' || method === 'POST')) {
      const cardId = decodeURIComponent(signin[1])
      if (method === 'GET') {
        const read = await readCardSignin(options.cardSignin, cardId)
        return respondJson(response, 'reason' in read ? 404 : 200, read), true
      }
      const body = await readJson<{ cookies?: unknown }>(request).catch(() => null)
      const wrote = await writeCardSignin(options.cardSignin, cardId, body?.cookies)
      return respondJson(response, 'reason' in wrote ? 400 : 200, wrote), true
    }
    if (method === 'GET' && /^\/api\/browser\/[^/]+\/thumb$/.test(p)) return respondJson(response, 404, { error: 'No thumbnail yet' }), true
    // An agent's record (the rail, a window of it, its open tail): the desktop's own routes over
    // the desktop's own reader. These agents have written no transcript yet, and that is what it says.
    if (await handleStreamRoutes(request, response, url, { stream: records, turnHistory: async (terminalId) => ledger.get(terminalId) ?? [] })) return true
    // Where a translation would be sent: nowhere, no remote model is configured.
    if (method === 'GET' && p === '/api/translate/host') return respondJson(response, 200, null), true
    // What is on the owner's screen: this machine has nothing to show one with, and says so in the desktop's own words.
    if (isUseSourceRoute(p)) return await handleUseSourceRoutes(request, response, p, { service: undefined, workspaceId: seatOf(url), paired: true, credential: token }), true
    if (method === 'GET' && p === '/api/terminal-session') return respondJson(response, 200, { stale: false, serverPid: null, serverStartedAt: null, loginAt: null }), true
    if (method === 'POST' && p === '/api/beacon') {
      await readJson<unknown>(request).catch(() => null)
      response.writeHead(204)
      response.end()
      return true
    }
    // No nearer way than the relay: no name on this network, no tailnet, and no direct link offered.
    if (method === 'GET' && p === '/api/reach') return respondJson(response, 200, { deviceId: options.deviceId, lan: [], tailnet: null, trusted: [] }), true
    if (method === 'POST' && p === '/api/rtc/offer') {
      await readJson<unknown>(request).catch(() => null)
      return respondJson(response, 503, { error: 'no direct link offered' }), true
    }
    if (method === 'POST' && p === PATH_REPORT_ROUTE) {
      await readJson<unknown>(request).catch(() => null)
      return respondJson(response, 204, {}), true
    }

    // One card's dials and its route: stock, and direct.
    if (method === 'GET' && /^\/api\/terminal\/[^/]+\/tuning$/.test(p)) {
      const tuning: AgentTuningState = { harness: null, knobs: [], tuning: null, asks: [], caveat: null, records: [] }
      return respondJson(response, 200, tuning), true
    }
    if (method === 'GET' && /^\/api\/terminal\/[^/]+\/route$/.test(p)) {
      const card: CardRouteState = { route: 'direct', effective: null, appliesOn: 'restart', live: null, turn: null, offline: false, note: null, gateway: 'absent', routable: true }
      return respondJson(response, 200, card), true
    }
    const pty = /^\/api\/terminal\/([^/]+)\/(stream|raw|resize|seed|seen|jump)$/.exec(p)
    if (pty) {
      const terminalId = decodeURIComponent(pty[1])
      const session = sessions.get(terminalId)
      if (!session) return respondJson(response, 404, { error: 'Terminal not running' }), true
      if (method === 'GET' && pty[2] === 'stream') {
        const send: SseSend = startSse(response)
        streams.add(response)
        // The size first, then the screen: a viewer sizes its grid before a byte is drawn.
        send('hello', { cols: session.cols, rows: session.rows, stream: randomUUID() })
        send('data', session.screen)
        const onData = (data: string): void => send('data', data)
        session.bus.on('data', onData)
        request.on('close', () => {
          streams.delete(response)
          session.bus.removeListener('data', onData)
        })
        return true
      }
      if (method === 'POST' && pty[2] === 'raw') {
        const body = await readJson<{ data?: unknown; id?: unknown }>(request).catch(() => ({}) as { data?: unknown; id?: unknown })
        if (typeof body.data === 'string' && body.data.length > 0) {
          typed.push({ terminalId, data: body.data, id: typeof body.id === 'string' ? body.id : null, at: now() })
          // What a shell does with keys: shows them.
          const echo = body.data.replace(/\r/g, '\r\n$ ')
          session.screen += echo
          session.bus.emit('data', echo)
        }
        return respondJson(response, 200, { ok: true }), true
      }
      if (method === 'POST' && pty[2] === 'seed') {
        await readJson<unknown>(request).catch(() => null)
        // No history beyond the screen: nothing to seed a viewer with.
        return respondJson(response, 200, { ok: false }), true
      }
      if (method === 'POST') {
        await readJson<unknown>(request).catch(() => null)
        return respondJson(response, 200, { ok: true }), true
      }
    }
    return false
  }

  let terminus: SealTerminus | undefined
  let refusedPlain = 0
  const pairing = options.sealedOnly === undefined ? null : new PhonePairing({ now })
  const codes = options.sealedOnly === undefined ? null : createConnectCodes(path.join(base, 'connect-code'))
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://machine.invalid')
    const method = request.method ?? 'GET'
    if (options.sealedOnly !== undefined) {
      if (isSealPath(url.pathname)) return void routeSeal(request, response, terminus)
      // As a Mac with "sealed only" on answers a plain request off the relay line (mobile-server.ts): refused,
      // but for the one ceremony that has to come plain, a phone's pairing (seal-marks.ts · passesSealedOnly).
      if (request.headers[RELAY_MARKER] !== undefined && !carriesSealProof(request) && !passesSealedOnly(method, url.pathname)) {
        refusedPlain += 1
        return void respondJson(response, 403, { error: 'sealed-only' })
      }
    }
    response.on('finish', () => requests.push({ method, path: `${url.pathname}${url.search}`, status: response.statusCode, at: now() }))
    response.on('close', () => {
      if (!response.writableFinished) requests.push({ method, path: `${url.pathname}${url.search}`, status: response.statusCode, at: now() })
    })
    void route(request, response, url)
      .then((handled) => {
        if (handled) return
        const what = `${method} ${url.pathname}`
        if (!unanswered.includes(what)) unanswered.push(what)
        respondJson(response, 404, { error: `this fixture machine has no ${url.pathname}` })
      })
      .catch((error: unknown) => {
        if (!response.headersSent) respondJson(response, 500, { error: error instanceof Error ? error.message : 'fixture failed' })
        else response.destroy()
      })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  if (codes !== null) {
    terminus = createSealTerminus({
      codeFor: (id) => codes.codeFor(id),
      replacedKeyFor: (id) => codes.replacedKeyFor(id),
      currentCodeId: async () => codes.currentId(),
      dial: loopbackDialer(port, undefined, sealProofHeaders()),
      now
    })
  }
  const registryCall = async (method: string, route: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> => {
    const answer = await fetch(`${options.registry}${route}`, {
      method,
      headers: { authorization: `Bearer ${options.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
    const text = await answer.text()
    return { status: answer.status, body: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>) }
  }

  // ── its line to the registry ──────────────────────────────────────────────
  let link: CanvasLink | null = null
  const online = async (): Promise<void> => {
    if (link !== null) return
    const made = createCanvasLink({ origin: () => options.registry, credential: () => ({ token: options.token, deviceId: options.deviceId }) })
    const bridge = createCanvasBridge({ send: (line) => made.send(line), dial: loopbackDialer(port) })
    made.onFrame(bridge.frame)
    made.onDrop(bridge.reset)
    made.start()
    link = made
    const deadline = Date.now() + 8000
    while (!made.held()) {
      if (Date.now() > deadline) throw new Error(`${options.name} never held its line to the registry`)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  const offline = async (): Promise<void> => {
    link?.stop()
    link = null
  }

  return {
    deviceId: options.deviceId,
    name: options.name,
    origin: `http://127.0.0.1:${port}`,
    requests,
    unanswered,
    typed,
    held: () => link?.held() ?? false,
    sealed: () => ({ sessions: terminus?.stats().sessions ?? 0, refusedPlain }),
    // The live cast (when options.interactive): mark a card desktop-session-only (it
    // detaches to the cast at once), read who controls it, and read the Mac browser's
    // own cookies to prove its session stayed put.
    markSigninHandoff: (cardId: string): void => { handoffCards.add(cardId); handoffBus.emit('change') },
    endSigninHandoff: (cardId: string): void => { handoffCards.delete(cardId); handoffBus.emit('change') },
    controlHolder: (cardId: string) => cast?.control.holder(cardId) ?? null,
    demoOrigin: () => cast?.demoOrigin ?? null,
    macCookies: async () => (cast ? await cast.instance.getCookies() : []),
    macEcho: async () => (cast ? String(await cast.instance.evaluate("(document.getElementById('echo')?.textContent||'')+' | '+(document.getElementById('f')?.value||'')")) : ''),
    armPhonePair: async (password) => {
      if (pairing === null) throw new Error(`${options.name} pairs no phone: it is not sealed only`)
      const minted = await registryCall('POST', '/v2/me/join-codes', { current: password })
      if (minted.status !== 201) throw new Error(`no pair code: ${minted.status} ${JSON.stringify(minted.body)}`)
      pairing.arm(String(minted.body.code), Number(minted.body.expiresAt))
      return String(minted.body.code)
    },
    sameWords: async () => {
      const waiting = pairing?.waiting() ?? null
      if (pairing === null || codes === null || waiting === null || options.sealedOnly === undefined) return null
      const url = `${options.sealedOnly.consoleOrigin}/d/${options.deviceId}#code=${codes.encoded()}`
      if (!(await pairing.seal(waiting.deviceId, { url, machine: options.deviceId }))) throw new Error('the handout could not be sealed')
      // Kept at the registry as a phone; a browser the account already knows is answered no, and is published all the same.
      await registryCall('POST', `/v2/me/phones/${encodeURIComponent(waiting.deviceId)}/keep`, {})
      if (!pairing.publish(waiting.deviceId)) throw new Error('the handout was not published')
      return waiting.words
    },
    online,
    offline,
    close: async () => {
      terminus?.close()
      await offline()
      for (const stream of streams) stream.destroy()
      if (cast) {
        await cast.instance.stop().catch(() => undefined)
        for (const s of cast.servers) await new Promise<void>((r) => s.close(() => r()))
      }
      await new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
      rmSync(base, { recursive: true, force: true })
    }
  }
}
