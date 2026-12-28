import { once, type EventEmitter } from 'node:events'
import type { CloseOutcome } from './terminal-close'
import net from 'node:net'
import { StringDecoder } from 'node:string_decoder'
import { signPrompt } from '../shared/ask-sender'
import { removeLines, type WorkspaceCheck, type WorkspaceRemovePlan } from '../shared/workspace-door'
import { randomUUID } from 'node:crypto'
import {
  AgentRole,
  BrowserNodeData,
  CanvasNode,
  CliRequest,
  CliResponse,
  DEFAULT_NOTE_SIZE,
  DEFAULT_TERMINAL_SIZE,
  GitInfo,
  NoteNodeData,
  TeamForkSpec,
  TeamMeta,
  TerminalNodeData,
  WorkspaceList,
  WorkspaceMeta
} from '../shared/model'
import type { RoleDistillResult, RoleFinding, SavedRole, SessionRole } from '../shared/role'
import type { RoleDetail } from './role-service'
import type { RoleSaveResult } from './roles'
import { resolveCallerTerminalId } from '../shared/caller-identity'
import { WorkspaceStore, WorkspaceNodeHit } from './store'
import { claimSocket, type SocketClaim } from './socket-claim'
import { textLines } from './text-lines'
import { cliTransport } from './cli-transport'
import { noteWriteReply, parseNoteWrite } from './note-write-guard'
import { bareBrowserHint, bareNoteArgs } from './bare-card'
import { reachByName, type ReachKind, type WorkspaceCanvas } from './ask-reach'
import { adoptedNoteAnswer, findClaimedNote } from './note-adopt'
import type { PairingHandout } from '../shared/account-v2'
import type { MobileEndpoint } from './mobile-endpoints'
import { renderMobileHelp, renderRotated } from './mobile-cli-text'
import { readProxyConfig, tailnetProxyGaps } from './proxy-bypass'
import { AgentRegistry, AgentRegistryEntry } from './agent-registry'
import { planRecruitTarget } from '../shared/workspace-dirs'
import { cleanAgentName, nameFromPrompt } from '../shared/agent-name'
import type { RenameOutcome } from './agent-rename'
import { deliverToRecruit, type RecruitDeliveryOptions, type RecruitEvidence, type RecruitWitness } from './recruit-delivery'
import { PtyManager, multiplexer, sessionNameFor, type PtySession } from './pty'
import { askRaw, askTerminal, decodeRawEscapes, waitForReady } from './ask'
import { boxRefusal, waitForBox, type BoxWait } from './box-free'
import { adoptRequestPictures } from './picture-adopt'
import { browserVerbKind, browserVerbUsesCard, noteVerbKind } from '../shared/cable-signal'
import { servedUseRefusal } from './use-commands'
import { cmdBrowserScoped } from './cli-browser'
import { browserForCaller } from './browser-reach'
import type { EventActor } from './event-log'
import {
  DeliveryError,
  dispatchEndError,
  deliverAndConfirm,
  replyText,
  terminalDeliveryDeps
} from './ask-delivery'
import { cmdSecret, isServedPane, SECRET_EXIT, SecretCliError, type SecretAudit } from './secret-cli'
import { LOGIN_EXIT, LoginDoor, LoginRefused, type AccountDoor, type LoginAudit, type LoginConnection } from './login-cli'
import { paneInputs } from './pane-input'
import type { SecretsStore } from './secrets-store'
import { PRESETS } from './presets'
import { RoutineScheduler, parseInterval } from './routines'
import type { VoiceEngine } from './voice'
import type { SousCommandInput, SousCommandResult } from './sous-control'
import type { Surface as SousSurface } from '../shared/sous-intent'
import type { TurnTracker } from './turn-tracker'
import type { DispatchService } from './dispatch'
import { staleBooleanFlagError } from './cli-flags'
import { handbackWords, type HandbackSignin } from './handback-signin'
import { HANDOFF_EXIT, handoffTimeoutMs, type HandoffClose } from './browser-handoff'
import type { ToolDef } from './artifact-tools'
import type { TrustOutcome } from './claude-trust'
import type { LaunchFailure } from '../shared/launch-failure'
import { cmdRemote, type RemoteCliDeps } from './remote-cli'
import { cmdFtp, type FtpCliDeps } from './ftp/ftp-cli'
import type { FleetCaller, FleetSchedule, RemoteTarget } from './fleet-schedule/schedule'
import { ON_AUTO, ON_HERE } from '../shared/fleet-schedule'
import { stdinPlaceholderError } from './cli-stdin'
import { pathReports, type PathReportStore } from './path-reports'
import { summarizePathReports } from './path-report-summary'

export interface SocketServerDeps {
  /** A browser handed to the person until they hand it back (browser-handoff.ts); absent: no handoffs. */
  /** Whether what the person signed in with reached the card's Chrome (handback-signin.ts); null when there is nothing to compare. */
  handbackSignin?: (cardId: string) => Promise<HandbackSignin | null>
  browserHandoff?: (input: {
    me: TerminalNodeData
    card: { node: BrowserNodeData; workspaceId: string }
    reason: string
    timeoutMs: number
    signal: AbortSignal
  }) => Promise<HandoffClose>
  /**
   * The person as an MCP server (artifact-tools.ts): `cookrew artifact <tool> '<json>'`,
   * which `cookrew mcp` speaks for an agent. Absent: no artifacts.
   */
  artifacts?: {
    tools: () => readonly ToolDef[]
    run: (input: { me: TerminalNodeData; actor: EventActor | null; tool: string; input: Record<string, unknown>; signal: AbortSignal }) =>
      Promise<{ isError: boolean; result: Record<string, unknown> }>
  }
  /** A walk-through raised into the person's HITL box (guide-book.ts); absent: no guides. */
  guide?: (input: { agentId: string; agentName: string; workspaceId: string; title: string; steps: readonly string[] }) => { id: string }
  /** In-memory path reports, injected for tests; the process store otherwise. */
  pathReportStore?: PathReportStore
  /** The OS whose CLI transport is served (cli-transport.ts); this one by default. */
  platform?: NodeJS.Platform
  /** This process is cookrewd under the native app: on Windows the CLI is a named pipe (cli-transport.ts). */
  mygo?: boolean
  /**
   * Narrows a named pipe to this user alone (the native app does: libuv makes
   * the pipe with Windows' default security, which lets Everyone open it to read).
   * Rejects when it could not: the pipe is then closed, and no CLI is served.
   */
  narrowPipe?: (pipe: string) => Promise<void>
  /** A brief's pictures copied into the attach store, the brief naming the copies (picture-adopt.ts). */
  adoptPictures?: (text: string) => Promise<string>
  store: WorkspaceStore
  ptys: PtyManager
  /** Spawn a terminal's PTY with turn tracking (same path as IPC creation). */
  spawnTerminal: (t: { id: string; command: string; cwd: string }) => unknown
  /** Test seam: how long an ask waits for the box; production uses the defaults. */
  boxWait?: BoxWait
  /** Join the shared wake, including an in-flight resume, before sending input. */
  wakeAgent?: (id: string) => Promise<PtySession | undefined>
  /** Does a person's unsent text stand in this agent's box (box-free.ts)? Absent: never. */
  boxTaken?: (id: string) => Promise<boolean | 'unread'>
  /** End a teammate and take its card, once the process is proved gone (index.ts · removeNode). */
  dismissTerminal: (id: string, by?: 'orch' | 'agent') => Promise<CloseOutcome>
  /**
   * Close a card that is not an agent (a browser, a screen, a note), as its × on screen
   * does (index.ts · removeNode): its page stops, it is recoverable. `cookrew close`.
   */
  closeCard?: (id: string, actor: EventActor | null) => Promise<CloseOutcome>
  /**
   * The person's yes to Claude's trust question for a card's folder, home
   * included (`cookrew trust`, claude-card-prep.ts · trustChosen); the card's
   * block is looked at again. Absent in a test server: the verb says so.
   */
  trustCardFolder?: (id: string) => { dir: string; outcome: TrustOutcome; failure: LaunchFailure | null }
  /** Turn history source for `cookrew fork` validation/output. */
  turns: TurnTracker
  /**
   * The attach-free dispatch engine, for `ask --no-wait` and `cookrew
   * dispatch <id>`. Optional so embedders and tests construct the socket
   * server without one; absent, --no-wait refuses honestly rather than
   * silently falling back to a blocking ask the caller did not ask for.
   */
  dispatch?: DispatchService
  /** An asker that wanted a report (`ask --report`) looked for itself after the end: nothing more to tell it. */
  reportHeard?: (askerId: string, dispatchId: string) => void
  /**
   * The conductor's view of a card `cookrew recruit --prompt` just made
   * (recruit-delivery.ts): the brief waits for the harness's input prompt and
   * is called delivered only on evidence. Absent, the engine's record alone
   * decides, as in a test server with no panes.
   */
  recruitWitness?: RecruitWitness
  /** Test seam for the recruit brief's windows; production uses the defaults. */
  recruitTiming?: Pick<RecruitDeliveryOptions, 'admissionMs' | 'readyMs' | 'confirmMs' | 'retryMs'>
  /**
   * Light the cable between the asking pane and the agent it asks
   * (cable-signal.ts): once when the prompt is submitted, once when the reply
   * is back. The caller pane is the sender, which is why this lives here and
   * not in the ask itself — the ask does not know who is asking.
   */
  signal?: (moment: { from: string; to: string; kind: 'ask' | 'answer' | 'write' | 'read' }) => void
  /**
   * A command on an artifact, as the desktop's use bus takes it (rail_pip.go): an agent reading,
   * writing or editing a note is operating it, as a browser command is. Absent: only logged.
   */
  onArtifactUse?: (signal: { agent: string; card: string; use: 'browser'; verb: string; point: null; viewport: null; at: number }) => void
  /** Durable global agent directory (~/.cookrew/agents.json). */
  agents: AgentRegistry
  /**
   * Rename a card — agent, note or browser: checked against its workspace's
   * other cards, then the store, and for an agent herdr's pane title, tab and
   * agent name (index.ts · renameCard). Absent in a test server that has
   * none: `cookrew rename` then says so.
   */
  renameCard?: (id: string, wanted: string, onClash: 'refuse' | 'suffix', by?: string) => RenameOutcome
  /**
   * Sous's name for a card recruited from a prompt, once it answers (null: it
   * had none, or the card was renamed meanwhile). index.ts · autoNameTerminal.
   */
  autoNameTerminal?: (id: string, standIn: string, prompt: string) => Promise<RenameOutcome | null>
  /**
   * The sealed slots (secrets-store.ts) and their audit line. Absent in a
   * test server that has none: `cookrew secret` then says so and exits 3.
   */
  secrets?: SecretsStore
  audit?: (event: SecretAudit) => void
  /**
   * `cookrew login`, `logout`, `whoami` (login-cli.ts). A function because the
   * account's channels are registered after this server starts. Null or absent:
   * the verbs refuse.
   */
  account?: () => AccountDoor | null
  /** The line each attempt leaves in the event log. Never anything typed. */
  auditLogin?: (event: LoginAudit) => void
  /**
   * Was this terminal spawned for a served session? REQUIRED: an optional
   * predicate fails open when nobody wires it.
   *
   * @deprecated Owner, 2026-12-05: there are no served agents and nothing
   * spawns one. Name-reach (ask-reach.ts) no longer reads it; the secret and
   * browser refusals still do, until the served code is removed. Do not add
   * new readers.
   */
  isServed: (terminalId: string) => boolean
  /** Fork an agent from one of its turns (same path as IPC forking). */
  forkTerminal: (sourceId: string, turnIndex?: number) => TerminalNodeData
  routines: RoutineScheduler
  /**
   * Ask the engine to run a browser command; resolves with its output. `actor`
   * is who asked (agentActorOf): the card a create makes is logged as theirs.
   */
  browserCommand: (args: string[], terminalId: string, actor?: EventActor) => Promise<string>
  /**
   * Make a browser card in a workspace that is NOT on screen (an agent's own,
   * while the owner looks at another). No engine is booted for it: the page
   * runs when that workspace is shown. Absent in a test server that has none.
   */
  createBrowserInWorkspace?: (card: {
    url: string
    name: string
    terminalId: string
    workspaceId: string
  }) => { name: string; adopted: boolean }
  /**
   * True when browser cards are node-owned headless pages held by main, so a
   * card of ANY workspace can be driven whatever the window shows
   * (cli-browser.ts). Absent/false: the renderer's webviews, which exist only
   * for the canvas on screen.
   */
  browserAnyWorkspace?: (args: string[], terminalId: string) => boolean
  notify: (message: string) => void
  /** Posts what a job of this machine has to say to an agent (agent-notice.ts); false when there is no such card. */
  tellAgent?: (cardId: string, key: string, text: string) => boolean
  /** Debug helper: capture the app window to a PNG, returns the file path. */
  captureWindow: () => Promise<string>
  /** Debug helper: inject real input events into the app window. */
  injectInput: (args: string[]) => Promise<string>
  /** `cookrew remote`: the machine switch from a shell on the machine (remote-cli.ts). Absent: the verb refuses. */
  remote?: RemoteCliDeps
  /** `cookrew ftp …` (ftp/ftp-cli.ts); absent: this build has no FTP door. */
  ftp?: FtpCliDeps
  /** `cookrew fleet`, and recruit and ask across the account's machines (fleet-schedule/schedule.ts); absent: this machine alone. */
  fleet?: FleetSchedule
  /** `cookrew room`: an agent starts a shared sandbox room for its person (room-order.ts); absent: no cloud here. */
  rooms?: { cmd(request: CliRequest, caller: { cardId: string | null }): Promise<string> }
  voice: VoiceEngine
  /** Sous driving the canvas from a sentence — `cookrew sous "…"` is its CLI door. */
  sous: SousDoor
  /** LAN URLs of the mobile companion server. */
  mobileUrls: () => string[]
  /** The same endpoints, classified (tailnet / LAN) and ordered. */
  mobileEndpoints: () => MobileEndpoint[]
  /** Endpoint hosts the running HTTPS cert does not cover. */
  uncoveredCertHosts: () => string[]
  /** Revoke the pairing token; every paired device must re-pair. */
  rotatePairingToken: () => string
  /**
   * The one URL to scan (pairing-handout.ts). Read at print time, never
   * cached: it carries the live pairing token, and `--rotate` changes it in
   * the same command that prints it.
   */
  pairingHandout: () => PairingHandout | null
  /** This machine is signed in to an account. Absent = judged by the handout (mobile-cli-text.ts). */
  signedIn?: () => boolean
  /** LAN URLs of the TV wall (HTTP, wall-token bearing). */
  /** Workspace registry + switching (switching rebuilds PTYs). */
  listWorkspaces: () => WorkspaceList
  createWorkspace: (name: string, dir: string) => WorkspaceMeta
  /** What a new workspace would be told before it exists; makes nothing. */
  checkWorkspace: (name: string, dir: string) => WorkspaceCheck
  /** What removing it stops, deletes and leaves, said before it is done. */
  workspaceRemovePlan: (nameOrId: string) => Promise<WorkspaceRemovePlan>
  /** FEATURE 1: workspace pre-populated from a saved team template. */
  createWorkspaceFromTeam: (name: string, dir: string, team: string) => Promise<WorkspaceMeta>
  switchWorkspace: (nameOrId: string) => WorkspaceMeta
  /** The new name only: the folder, the id and the URL slug stay. Throws the reason it is refused. */
  renameWorkspace: (nameOrId: string, name: string) => WorkspaceMeta
  /** Workspace v2: remove + multi-directory + per-terminal cwd + git. */
  removeWorkspace: (nameOrId: string, options?: { worktree?: boolean }) => Promise<WorkspaceList>
  addWorkspaceDir: (id: string, dir: string) => WorkspaceList
  removeWorkspaceDir: (id: string, dir: string) => WorkspaceList
  setPrimaryDir: (id: string, dir: string) => WorkspaceList
  /** Async: the respawn waits for the old session to actually be gone. */
  setTerminalCwd: (nodeId: string, dir: string) => Promise<CanvasNode>
  gitInfo: (dir: string) => Promise<GitInfo>
  /** Team fork/save + roles (spec note team-fork-roles-v1). */
  teamFork: (spec: TeamForkSpec) => Promise<WorkspaceMeta>
  // Whole-canvas by design: the CLI has no selection, so no nodeIds and no
  // teamCopy here — the selection bar's copy rides IPC / the mobile API.
  teamSave: (name?: string) => TeamMeta
  teamList: () => TeamMeta[]
  roleSave: (input: { nodeId: string; name: string; rolePrompt: string }) => AgentRole
  roleList: () => (AgentRole & Partial<Pick<SavedRole, 'kind' | 'skills' | 'summary' | 'legacy'>>)[]
  roleDelete: (name: string) => boolean
  /** Saved roles v2 (role-service.ts). Absent in a test server that has none. */
  roles?: {
    show: (nameOrId: string) => RoleDetail
    distill: (terminalId: string) => Promise<RoleDistillResult>
    saveDraft: (draft: unknown) => RoleSaveResult
    give: (nameOrId: string, terminalId: string) => Promise<SessionRole>
    takeBack: (terminalId: string) => boolean
  }
}

export interface SocketServerHandle {
  server: net.Server
  /**
   * Settles (never rejects) once the path is probed: owned, or left to the
   * Cookrew already answering on it (socket-claim.ts). Release it on quit.
   */
  claim: Promise<SocketClaim>
}

/**
 * Newline-delimited JSON server on a Unix socket. This is the `cookrew` CLI's
 * backend over the local bridge socket.
 *
 * The path is shared by every Cookrew under this TMPDIR, so it is never
 * taken from a live owner: a second instance runs without a CLI socket
 * instead of cutting the whole fleet off theirs.
 */
export function startSocketServer(deps: SocketServerDeps): SocketServerHandle {
  const { ptys } = deps
  const login = loginDoorFor(deps)

  const server = net.createServer((socket) => {
    // Decoded across chunks: a character cut by a chunk's end is whole in the next.
    const decoder = new StringDecoder('utf8')
    // A line with no end loses its connection: nothing a CLI writes comes near the cap (text-lines.ts).
    const take = textLines((line) => void handleLine(line, socket, deps, login), () => socket.destroy())
    socket.on('data', (chunk) => take(decoder.write(chunk)))
    socket.on('error', () => socket.destroy())
  })

  // No transport on this OS (Windows): nothing is bound, and the reason is said once.
  const transport = cliTransport(deps.platform, deps.mygo === true)
  if (transport.kind === 'named-pipe') return { server, claim: claimPipe(server, ptys.socketPath, deps.narrowPipe) }
  if (transport.kind === 'none') {
    console.warn(`${transport.reason} This instance runs without a CLI.`)
    const none: SocketClaim = { owned: false, path: ptys.socketPath, reason: transport.reason, release: () => undefined }
    return { server, claim: Promise.resolve(none) }
  }

  const claim = claimSocket(server, ptys.socketPath).then(
    (outcome) => {
      if (!outcome.owned) {
        console.warn(
          `Cookrew CLI socket left alone at ${outcome.path}: ${outcome.reason}. ` +
            'This instance runs without one.'
        )
      }
      return outcome
    },
    (error: unknown): SocketClaim => {
      console.error(`Starting the CLI socket at ${ptys.socketPath} failed:`, error)
      return { owned: false, path: ptys.socketPath, reason: 'binding failed', release: () => undefined }
    }
  )
  return { server, claim }
}

/**
 * The CLI's named pipe on Windows (cli-transport.ts): listened on, then
 * narrowed to this user, and owned only once it is; if it cannot be narrowed
 * it is closed: no CLI rather than one other users could open. Its name is
 * published at boot (installCli), as the socket's path is; until it is
 * narrowed only this user, SYSTEM and Administrators may write to it (Windows'
 * default for a pipe: Everyone may only read, and the CLI says nothing unasked).
 * A pipe another Cookrew holds is left to it, as the Unix socket is.
 */
async function claimPipe(server: net.Server, pipe: string, narrow: SocketServerDeps['narrowPipe']): Promise<SocketClaim> {
  const none = (reason: string): SocketClaim => {
    console.warn(`Cookrew CLI pipe left alone at ${pipe}: ${reason}. This instance runs without one.`)
    return { owned: false, path: pipe, reason, release: () => undefined }
  }
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(pipe, () => {
        server.off('error', reject)
        resolve()
      })
    })
  } catch (error) {
    return none((error as NodeJS.ErrnoException).code === 'EADDRINUSE' ? 'another Cookrew serves it' : `binding failed: ${String(error)}`)
  }
  try {
    if (!narrow) throw new Error('nothing here can narrow it to this user')
    await narrow(pipe)
  } catch (error) {
    server.close()
    return none(`it could not be made this user's alone (${error instanceof Error ? error.message : String(error)})`)
  }
  return { owned: true, path: pipe, release: () => server.close() }
}

/**
 * THE ONE PLACE A TYPED ANSWER EXISTS AS A REQUEST FIELD.
 *
 * `cookrew login` sends what a person typed in `secret`, never in `args` or
 * `flags`, and it comes off here, ahead of everything: from this line on
 * `request` cannot carry a password into a dispatch, a log, an error or a
 * retry, whatever is added to those later. Only the login door gets it.
 */
const takeSecret = (sent: CliRequest & { secret?: unknown }): { request: CliRequest; secret: string | undefined } => {
  const { secret, ...request } = sent
  return { request, secret: typeof secret === 'string' ? secret : undefined }
}

const LOGIN_VERBS: ReadonlySet<string> = new Set(['login', 'logout'])

/** A verb that speaks for the account, not for a card. */
const answerAccountVerb = (
  request: CliRequest,
  secret: string | undefined,
  connection: LoginConnection,
  login: LoginDoor
): Promise<string> | null => {
  if (LOGIN_VERBS.has(request.cmd)) return login.handle(request, secret, connection)
  return request.cmd === 'whoami' ? Promise.resolve().then(() => login.whoami(request)) : null
}

async function handleLine(
  line: string,
  socket: net.Socket,
  deps: SocketServerDeps,
  login: LoginDoor
): Promise<void> {
  let sent: CliRequest
  try {
    const parsed: unknown = JSON.parse(line)
    // JSON that is no request (null, a number, a list) is answered as unreadable JSON is: read on
    // as one, it threw where nobody heard, and its CLI waited for an answer that never came.
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not a request')
    sent = parsed as CliRequest
  } catch {
    socket.write(JSON.stringify({ id: 'unknown', ok: false, error: 'Bad request JSON' }) + '\n')
    return
  }
  const { request, secret } = takeSecret(sent)
  try {
    // A handoff waits for a person: never retried, and the agent leaving (its CLI closing) ends it.
    const handoff = request.cmd === 'browser' && request.args[0] === 'handoff' ? cmdBrowserHandoff(request, deps, socket)
      : request.cmd === 'artifact' ? cmdArtifact(request, deps, socket) : null
    const output = await (handoff ?? answerAccountVerb(request, secret, socket, login) ??
      retryTransient(() => dispatch(request, deps)))
    respond(socket, { id: request.id, ok: true, output })
  } catch (error) {
    respond(socket, {
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      // Per-outcome exit code (delivery contract): a shell caller's next
      // action differs per outcome, so collapsing every failure to 1 would
      // rebuild the ambiguity one layer down.
      // Any error that names its exit code — an ask delivery, a refused
      // secret — hands it to the shell; the rest leave with 1.
      ...(hasExitCode(error) ? { exitCode: error.exitCode } : {})
    })
  }
}

/**
 * A dispatch failure that a brief wait may resolve: the target terminal's
 * PTY is momentarily unreachable during a workspace switch (teardown →
 * rebuild). Retried once; a persistent condition (wrong workspace, not the
 * orch, unknown command) is a plain Error and never retried.
 */
const hasExitCode = (error: unknown): error is { exitCode: number } =>
  error instanceof Error && typeof (error as { exitCode?: unknown }).exitCode === 'number'

export class RetryableDispatchError extends Error {}

/** How long to wait before the single retry across a workspace switch. */
const SWITCH_RETRY_MS = 500

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * Run a dispatch, retrying ONCE after a short delay if it fails with a
 * transient not-attached error — so a command that races a workspace switch
 * succeeds once the PTYs finish rebuilding instead of spuriously failing.
 * The retryable throws happen before any side effect (session lookup fails
 * before a prompt is sent), so a retry never double-acts.
 */
export async function retryTransient<T>(
  fn: () => Promise<T>,
  sleep: (ms: number) => Promise<void> = defaultSleep
): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    if (!(error instanceof RetryableDispatchError)) throw error
    await sleep(SWITCH_RETRY_MS)
    return fn()
  }
}

function respond(socket: net.Socket, response: CliResponse): void {
  try {
    socket.write(JSON.stringify(response) + '\n')
  } catch (error) {
    console.error('Socket write failed:', error)
  }
}

// ---- command dispatch ----

async function dispatch(sent: CliRequest, deps: SocketServerDeps): Promise<string> {
  // A brief's pictures outside the attach store go into it, so the phone can draw them (picture-adopt.ts).
  const request = deps.adoptPictures ? await adoptRequestPictures(sent, deps.adoptPictures) : sent
  const { cmd, args } = request
  // A lone - the client did not expand would reach the agent as its brief.
  const unread = stdinPlaceholderError(request)
  if (unread) throw new Error(unread)
  // A valueless flag that arrives with a value swallowed one of the args.
  const swallowed = staleBooleanFlagError(request)
  if (swallowed) throw new Error(swallowed)
  switch (cmd) {
    case 'list':
      return cmdList(request, deps)
    case 'ask':
      return cmdAsk(request, deps)
    case 'check':
      return cmdCheck(request, deps)
    case 'status':
      return cmdStatus(request, deps)
    case 'dispatch':
      return cmdDispatch(request, deps)
    case 'note':
      return cmdNote(request, deps)
    case 'secret':
      return cmdSecretVerb(request, deps)
    case 'connect':
      return cmdConnect(request, deps)
    case 'recruit':
      return cmdRecruit(request, deps)
    case 'rename':
      return cmdRename(request, deps)
    case 'dismiss':
      return cmdDismiss(request, deps)
    case 'close':
      return cmdClose(request, deps)
    case 'trust':
      return cmdTrust(request, deps)
    case 'orch':
      return cmdOrch(request, deps)
    case 'fork':
      return cmdFork(request, deps)
    case 'preset':
      return cmdPreset()
    case 'tell':
      return cmdTell(request, deps)
    case 'notify':
      requireOrch(request, deps)
      deps.notify(args.join(' '))
      return 'OK'
    case 'browser':
      return cmdBrowser(request, deps)
    case 'guide':
      return cmdGuide(request, deps)
    case 'routine':
      return cmdRoutine(request, deps)
    case 'voice':
      return cmdVoice(request, deps)
    case 'sous':
      return cmdSous(request, deps)
    case 'mobile':
      return cmdMobile(request, deps)
    case 'path':
      return cmdPathReports(request, deps)
    case 'workspace':
      return cmdWorkspace(request, deps)
    case 'team':
      return cmdTeam(request, deps)
    case 'role':
      return cmdRole(request, deps)
    case 'terminal':
      return cmdTerminalCwd(request, deps)
    case 'git':
      return cmdGit(request, deps)
    case 'app-shot':
      return deps.captureWindow()
    case 'ui':
      return deps.injectInput(args)
    case 'remote':
      if (!deps.remote) throw new Error('Remote control is not available in this build.')
      return cmdRemote(request, deps.remote)
    case 'ftp':
      if (!deps.ftp) throw new Error('FTP is not available in this build.')
      return cmdFtp(request, deps.ftp)
    case 'fleet':
      if (!deps.fleet) throw new Error('The fleet is not available in this build.')
      return deps.fleet.cmd(request, fleetCaller(request, deps))
    case 'room': {
      if (!deps.rooms) throw new Error('Shared rooms are not available in this build.')
      // The owner at a terminal, or an agent of this machine's own workspaces: never one a served workspace runs.
      const mine = !request.terminalId && typeof request.flags.as !== 'string' ? null : self(request, deps)
      if (mine !== null && deps.isServed(mine.id)) throw new Error('A room is started from the owner’s own workspace, not from a served one.')
      return deps.rooms.cmd(request, { cardId: mine?.id ?? null })
    }
    case 'help':
      return HELP_TEXT
    default:
      throw new Error(`Unknown command '${cmd}'. Run 'cookrew help'.`)
  }
}

/**
 * WHO DID IT, FOR THE ACTIVITY LOG (plan docs/hitl-cross-workspace-2026-11-15):
 * an agent's own pane, or the owner at a terminal. A request with a pane
 * identity whose card runs an agent is that agent (its orch, when it is one);
 * a plain shell speaking `--as` has no pane identity, and a Shell card runs no
 * command: both are the owner, whose changes never land in the HITL bar.
 */
export function agentActorOf(request: CliRequest, me: TerminalNodeData): Extract<EventActor, 'agent' | 'orch'> | null {
  // A pane identity, as self() reads it: the env id, else the session that binds a
  // pane (a background agent's env can be missing); `--as` is neither.
  const fromPane = Boolean(request.terminalId) || (typeof request.flags.as !== 'string' && Boolean(request.sessionId))
  if (!fromPane || me.command.trim().length === 0) return null
  return me.orch ? 'orch' : 'agent'
}

/** Run a synchronous store write as `actor`; the owner's run as they always did. */
function asActor<T>(deps: SocketServerDeps, actor: EventActor | null, fn: () => T): T {
  return actor ? deps.store.withOpContext({ actor }, fn) : fn()
}

/** The browser verbs that change what a card shows: one `browser.navigated` each. */
const NAVIGATING_VERBS = new Set(['navigate', 'tab-new', 'tab-select', 'tab-close'])

/**
 * The verbs that change a page in place (owner 12-09: an agent operating a card lands it
 * in the HITL box). One `browser.navigated` per card per CHANGE_LOG_GAP_MS at most, so a
 * run of clicks is one change, and reads (snapshot, text, screenshot…) are none.
 */
export const CHANGING_VERBS = new Set(['click', 'fill', 'type', 'key', 'select', 'check', 'uncheck', 'upload', 'drag', 'press', 'submit'])
export const CHANGE_LOG_GAP_MS = 20_000
const lastChangeLogged = new Map<string, number>()

/** Whether an in-place change on this card is due a log row now (and notes that it was). */
export function changeLogDue(cardId: string, now: number, last: Map<string, number> = lastChangeLogged): boolean {
  const before = last.get(cardId)
  if (before !== undefined && now - before < CHANGE_LOG_GAP_MS) return false
  last.set(cardId, now)
  if (last.size > 500) last.delete(last.keys().next().value as string)
  return true
}

/** One `browser.navigated`, by the agent that drove the card, in the card's own workspace. */
function logNavigated(deps: SocketServerDeps, actor: EventActor, card: { id: string; name: string }, workspaceId: string, verb: string): void {
  try {
    deps.store.withOpContext({ actor }, () => deps.store.recordEventIn(workspaceId, 'browser.navigated', card.id, card.name, verb))
  } catch (error) {
    // The verb ran; a log row that cannot land is no reason to fail it.
    console.error('browser.navigated could not be recorded:', error)
  }
}

function self(request: CliRequest, deps: SocketServerDeps): TerminalNodeData {
  // `--as "Agent Name"`: the caller is a plain shell, not a pane, so it names
  // the terminal to speak as. Only consulted when there is no pane identity —
  // an agent inside its own pane can never impersonate another by passing it.
  if (!request.terminalId && typeof request.flags.as === 'string') {
    return resolveSelfByName(request.flags.as, deps.store, deps.agents)
  }
  // A pane's exported COOKREW_TERMINAL_ID is right for that pane's own agent
  // and wrong for one the harness spawned in the background under it, which
  // inherits the environment wholesale. The session→node binding is the fact
  // that travels with the agent, so it outranks the env when the two disagree.
  // Optional-call for the same reason `nodeAcrossWorkspaces?.()` is below: a
  // fake store in a test need not implement the global walk, and an identity
  // repair that cannot see the bindings simply does not repair.
  const identity = resolveCallerTerminalId({
    envTerminalId: request.terminalId,
    sessionId: request.sessionId ?? null,
    terminals: deps.store.terminalsAcross?.() ?? []
  })
  if (identity.repairedFrom !== null) {
    console.error(
      `cli identity repaired: env claimed ${identity.repairedFrom}, ` +
        `session binds to ${identity.terminalId}`
    )
  }
  return resolveSelf(identity.terminalId, deps.store, deps.agents)
}

/**
 * Resolve a caller identity from an agent NAME.
 *
 * Exists for `cookrew` on the system PATH: outside a pane there is no terminal
 * id, and every identity-scoped command needs one. Names are what the user
 * actually knows — they are what the canvas and `cookrew list` show.
 *
 * Ambiguity is an ERROR, not a first match: two agents may share a name across
 * workspaces, and silently picking one would send a prompt to the wrong agent.
 */
export function resolveSelfByName(
  name: string,
  store: WorkspaceStore,
  agents?: AgentRegistry
): TerminalNodeData {
  const wanted = name.trim().toLowerCase()
  const terminals = store.terminalsAcross?.() ?? store.terminals()
  const matches = terminals.filter((t) => t.name.trim().toLowerCase() === wanted)
  if (matches.length === 1) return matches[0]
  if (matches.length > 1) {
    throw new Error(
      `More than one terminal is named "${name}". Run it from that agent's own ` +
        'terminal, or pass its card id (--as <id>), or rename one so the name is unambiguous.'
    )
  }
  // No name matched. Then the card's id, which never changes and is never
  // shared (workspace.json's node id, or the first 8+ characters of it).
  const byId = terminalByIdOrPrefix(wanted, terminals)
  if (byId) return byId
  // Then the name as the card draws it: its harness beside its name
  // ("远程桌面对标 Alma", 2026-12-19), which a person copies off the canvas.
  const drawn = terminals.filter((t) => drawnNames(t).includes(wanted))
  if (drawn.length === 1) return drawn[0]
  // Same reboot-safe fallback resolveSelf has: the registry outlives workspace
  // files, so a name (or id) it still knows is a valid identity.
  const registry = agents?.list() ?? []
  const entry =
    registry.find((e) => e.name.trim().toLowerCase() === wanted) ??
    registry.find((e) => e.id.toLowerCase() === wanted)
  if (entry) return terminalFromRegistry(entry)
  throw new Error(`No terminal named "${name}". See: cookrew list --all (a card's id works too: --as <id>)`)
}

/** Fewest characters of an id that may stand for it: a short one could be a name. */
const ID_PREFIX_MIN = 8

function terminalByIdOrPrefix(wanted: string, terminals: readonly TerminalNodeData[]): TerminalNodeData | null {
  const exact = terminals.find((t) => t.id.toLowerCase() === wanted)
  if (exact) return exact
  if (wanted.length < ID_PREFIX_MIN || !/^[0-9a-f-]+$/.test(wanted)) return null
  const prefixed = terminals.filter((t) => t.id.toLowerCase().startsWith(wanted))
  return prefixed.length === 1 ? prefixed[0] : null
}

/** "<name> <harness>" and "<name> · <harness>", as a card's head reads. */
function drawnNames(t: TerminalNodeData): string[] {
  const name = t.name.trim().toLowerCase()
  const harness = (t.preset ?? '').trim().toLowerCase()
  return harness ? [`${name} ${harness}`, `${name} · ${harness}`] : []
}

/** Minimal terminal node synthesized from a registry entry (reboot fallback). */
function terminalFromRegistry(entry: AgentRegistryEntry): TerminalNodeData {
  return {
    kind: 'terminal',
    id: entry.id,
    name: entry.name,
    preset: entry.preset,
    command: entry.command,
    cwd: entry.cwd,
    orch: entry.orch,
    role: entry.role,
    position: { x: 0, y: 0 },
    size: DEFAULT_TERMINAL_SIZE
  }
}

/**
 * Neighbors of a node with their owning workspaces: cross-workspace when the
 * store supports it (mirrored edges resolve globally), else active-scoped.
 */
function connectedOf(store: WorkspaceStore, id: string): WorkspaceNodeHit[] {
  return (
    store.connectedToAcross?.(id) ??
    store.connectedTo(id).map((node) => ({ node, workspaceId: store.ownerOf(id) ?? store.focusedId }))
  )
}

/**
 * Resolve the terminal a CLI request came from. When the node isn't in the
 * active workspace, name BOTH workspaces explicitly — the home one it lives
 * in and the active one — so an orch command run from a switched-away
 * workspace says what to do instead of a bare "not attached". Split from
 * `self` so it is unit-testable without a full deps object.
 */
export function resolveSelf(
  terminalId: string,
  store: WorkspaceStore,
  agents?: AgentRegistry
): TerminalNodeData {
  const node = store.node(terminalId)
  if (node && node.kind === 'terminal') return node
  // Layer 1 (cross-workspace-orch-fix-dec): the orch keeps working after a
  // switch — resolve across ALL workspaces before touching error paths.
  // Optional-call: fake stores in tests may not implement the global lookup.
  const hit = store.nodeAcrossWorkspaces?.(terminalId)
  if (hit && hit.node.kind === 'terminal') return hit.node
  // Reboot-safe fallback: the durable agent registry still knows who this is
  // even when no workspace file does.
  const entry = agents?.lookup(terminalId)
  if (entry) return terminalFromRegistry(entry)
  if (!node) {
    const home = store.workspaceOfNode(terminalId)
    const active = store.activeMeta()
    if (home && home.id !== active.id) {
      throw new Error(
        `Your terminal lives in workspace "${home.name}", but "${active.name}" is active. ` +
          `Switch back with: cookrew workspace switch "${home.name}"`
      )
    }
  }
  if (!terminalId) {
    // The `cookrew` on the system PATH lands here: a plain shell has no pane,
    // so say what to do rather than only what is wrong.
    throw new Error(
      'No caller identity: this shell is not a Cookrew terminal. Name one with ' +
        '--as (its name or card id), e.g. `cookrew --as "Conductor" list`, or use `cookrew list --all`.'
    )
  }
  throw new Error('This shell is not attached to a Cookrew terminal node')
}

/**
 * The workspace a CLI command is ABOUT: the one owning the pane it came from.
 *
 * Every `cookrew` invocation arrives from inside a terminal, and that terminal
 * already knows which workspace it lives in — so the CLI never has to consult
 * what a desktop happens to be showing. This is what lets one global CLI socket
 * serve N concurrent workspace sessions (marketplace-architecture §11): scope
 * travels with the caller, not with focus.
 *
 * Falls back to focus only when the caller cannot be placed at all — a shell
 * invoking `cookrew --as "Name"` against a registry entry whose node is gone.
 */
export function callerWorkspaceId(request: CliRequest, deps: SocketServerDeps): string {
  return deps.store.ownerOf(self(request, deps).id) ?? deps.store.focusedId
}

/**
 * callerWorkspaceId for commands that must still work WITHOUT a caller.
 *
 * self() throws 'not attached to a Cookrew terminal' for a plain shell, which
 * is right for identity-scoped commands (ask, fork, recruit) and wrong for
 * commands that merely prefer the caller's scope. `cookrew workspace dir list`
 * from a normal terminal is a legitimate invocation and used to work; making
 * scope resolution throw would have regressed it.
 */
export function tryCallerWorkspaceId(
  request: CliRequest,
  deps: SocketServerDeps
): string | undefined {
  try {
    return deps.store.ownerOf(self(request, deps).id)
  } catch {
    return undefined
  }
}

/**
 * A card of the CALLER's canvas by name — the canvas on screen only for a
 * caller no workspace holds (a plain shell, a registry-only identity). Owner
 * ruling 2026-11-04: what a command sees never depends on what the window
 * shows, and a same-named card on screen must never be the one acted on.
 */
function callerCanvasNodeByName(
  request: CliRequest,
  deps: SocketServerDeps,
  name: string,
  kind?: CanvasNode['kind']
): CanvasNode | undefined {
  const workspaceId = tryCallerWorkspaceId(request, deps) ?? deps.store.focusedId
  const wanted = name.toLowerCase()
  return deps.store
    .workspaceState(workspaceId)
    .nodes.find((n) => n.name.toLowerCase() === wanted && (kind === undefined || n.kind === kind))
}

function requireOrch(request: CliRequest, deps: SocketServerDeps): TerminalNodeData {
  const me = self(request, deps)
  if (!me.orch) throw new Error('This terminal is not the Orch')
  return me
}

function findConnected(
  request: CliRequest,
  deps: SocketServerDeps,
  name: string,
  kind: 'terminal' | 'note' | 'browser'
) {
  const me = self(request, deps)
  const hit = connectedOf(deps.store, me.id).find(
    (h) => h.node.kind === kind && h.node.name.toLowerCase() === name.toLowerCase()
  )
  if (hit) return hit.node
  // Reboot fallback: a teammate the workspace files lost but the durable
  // registry still tracks as active (agent-registry-spawn-broadca).
  if (kind === 'terminal') {
    const entry = deps.agents
      .list()
      .find((e) => e.active && e.name.toLowerCase() === name.toLowerCase())
    if (entry) return terminalFromRegistry(entry)
  }
  throw new Error(`${kind === 'terminal' ? 'Agent' : kind} '${name}' is not wired to you. Run 'cookrew list'.`)
}

/** No card of that name anywhere on this machine: `cookrew ask` then looks on the account's other machines. */
export class CardNotFoundError extends Error {}

/**
 * WHO ASKS THE POOL (fleet-schedule/schedule.ts): an agent's own pane, or a plain shell on this
 * machine. Never a served session: its agents work for a customer, and the owner's other machines
 * are not theirs to see, to ask or to spend.
 */
function fleetCaller(request: CliRequest, deps: SocketServerDeps): FleetCaller {
  if (!request.terminalId && typeof request.flags.as !== 'string') {
    return { cardId: null, name: 'owner', workspaceName: deps.store.activeMeta().name }
  }
  const me = self(request, deps)
  if (deps.isServed(me.id)) throw new Error('The owner’s other machines are not reached from a served workspace.')
  return { cardId: me.id, name: me.name, workspaceName: deps.store.workspaceOfNode(me.id)?.name ?? null }
}

/** `--on <machine>` as it was typed; undefined when it was not given. A bare --on is refused. */
function onFlagOf(request: CliRequest): string | undefined {
  if (request.flags.on === true) throw new Error('--on needs a machine: its name, here, or auto. See: cookrew fleet')
  return typeof request.flags.on === 'string' ? request.flags.on : undefined
}

/**
 * The card a teammate names: from its wires, else from its own canvas, else
 * from the one other workspace that has it (ask-reach.ts). Reaching an unwired
 * card lays the cable, its event labelled with the verb that asked — the
 * inquiry IS the relation (owner, 2026-10-31; any workspace, 2026-12-05).
 */
export function reachCard(
  request: CliRequest,
  deps: SocketServerDeps,
  name: string | undefined,
  kind: ReachKind,
  via: string
): CanvasNode {
  const label = kind === 'terminal' ? 'Agent' : kind === 'note' ? 'Note' : 'Browser'
  if (!name) throw new Error(`Missing ${label.toLowerCase()} name. Run 'cookrew list'.`)
  const me = self(request, deps)
  if (kind === 'terminal' && name.toLowerCase() === me.name.toLowerCase()) {
    throw new Error(`That is you ('${me.name}') — ask a teammate. Run 'cookrew list'.`)
  }
  const hit = reachByName({
    selfId: me.id,
    name,
    kind,
    wired: connectedOf(deps.store, me.id),
    canvas: ownCanvas(deps, me.id),
    elsewhere: () => otherCanvases(deps)
  })
  if (hit && 'ambiguous' in hit) {
    // Checked before the registry fallback: a name two workspaces wear must not
    // be settled by whichever registry entry happens to come first.
    throw new Error(
      `More than one ${label.toLowerCase()} is named '${name}' in other workspaces ` +
        `(${workspaceNames(deps, hit.ambiguous).join(', ')}). Nothing was done. ` +
        `Wire the one you mean first (cookrew connect), or rename one.`
    )
  }
  if (hit) {
    if (hit.wire) wire(deps, me, hit.node.id, via)
    return hit.node
  }
  // Reboot fallback: a teammate the workspace files lost but the durable
  // registry still tracks as active (agent-registry-spawn-broadca).
  if (kind === 'terminal') {
    const entry = deps.agents
      .list()
      .find((e) => e.active && e.name.toLowerCase() === name.toLowerCase())
    if (entry) return terminalFromRegistry(entry)
  }
  throw new CardNotFoundError(
    `${label} '${name}' not found in any workspace or among your connections. Run 'cookrew list --all'.`
  )
}

/** The caller's own canvas, or null for a caller no workspace holds (registry-only). */
function ownCanvas(deps: SocketServerDeps, selfId: string): WorkspaceCanvas | null {
  const workspaceId = deps.store.ownerOf(selfId)
  if (workspaceId === undefined) return null
  return { workspaceId, nodes: deps.store.workspaceState(workspaceId).nodes }
}

/** Every workspace's canvas; reachByName skips the caller's own. Read only when needed. */
function otherCanvases(deps: SocketServerDeps): WorkspaceCanvas[] {
  const metas = deps.store.list?.().workspaces ?? []
  return metas.map((meta) => ({ workspaceId: meta.id, nodes: deps.store.workspaceState(meta.id).nodes }))
}

/** Workspace ids as the names the caller knows them by. */
function workspaceNames(deps: SocketServerDeps, ids: readonly string[]): string[] {
  const metas = deps.store.list?.().workspaces ?? []
  return ids.map((id) => metas.find((meta) => meta.id === id)?.name ?? id)
}

/** Lay the cable an inquiry made, attributed to the asker and the verb. */
function wire(deps: SocketServerDeps, me: TerminalNodeData, otherId: string, via: string): void {
  deps.store.withOpContext({ actor: me.orch ? 'orch' : 'agent', via }, () => deps.store.connectAcross(me.id, otherId))
}

/**
 * Why browser commands need a scope check that `ask`/`check`/`note` do not:
 * those act on store data or a tmux session, which resolveSelf deliberately
 * reaches ACROSS workspaces so an orch keeps working after a switch. A browser
 * is different — it is driven through a webview (or a headless instance) that
 * exists only for the ACTIVE workspace, while `cookrew list` enumerates
 * connections across all of them. That mismatch produced a closed loop: list
 * advertised a browser, the webview lookup answered "not found. Run 'cookrew
 * list'", and an agent could bounce between the two forever. Refuse up front,
 * naming the workspace to switch to. Pure so the wording is pinned by tests.
 */
export function browserWorkspaceError(scope: {
  active: { id: string; name: string }
  /** Workspace holding the CALLING terminal; absent = registry-only (post
   *  reboot), which is not evidence of a cross-workspace call. */
  caller?: { id: string; name: string }
  /** The browser the subcommand names, when it resolves to a connected node. */
  browser?: { name: string; workspaceId: string; workspaceName: string }
}): string | null {
  // The browser's own home is the more actionable answer, so it wins.
  if (scope.browser && scope.browser.workspaceId !== scope.active.id) {
    return (
      `Browser '${scope.browser.name}' lives in workspace "${scope.browser.workspaceName}", ` +
      `but "${scope.active.name}" is active. Browsers are driven in the active workspace only — ` +
      `switch with: cookrew workspace switch "${scope.browser.workspaceName}"`
    )
  }
  if (scope.caller && scope.caller.id !== scope.active.id) {
    return (
      `Your terminal lives in workspace "${scope.caller.name}", but "${scope.active.name}" is active. ` +
      `Browser commands run in the active workspace only — ` +
      `switch with: cookrew workspace switch "${scope.caller.name}"`
    )
  }
  return null
}

/**
 * WHICH WORKSPACE A CLI CALL MAY TOUCH (owner, 2026-11-01).
 *
 * An agent may make cards in ITS OWN workspace and nowhere else: `--workspace`
 * is how it says which one it means, and naming another is refused rather than
 * quietly done. A caller with no home workspace (a plain shell after a reboot)
 * may name any. Pure, so the wording is pinned by tests.
 */
export function cliWorkspaceScope(input: {
  wanted: string | null
  /** Every workspace, for resolving a name or an id. */
  all: readonly { id: string; name: string }[]
  /** Where the calling terminal lives; null for a caller no workspace holds. */
  caller: { id: string; name: string } | null
  focused: string
  /** What the call does there: a read (`list`) is refused in its own words. */
  use?: 'make' | 'read'
}): { id: string; name: string } {
  const { wanted, all, caller, focused } = input
  const byName = (value: string): { id: string; name: string } | undefined =>
    all.find((w) => w.id === value) ?? all.find((w) => w.name.toLowerCase() === value.toLowerCase())
  if (wanted !== null && wanted !== '') {
    const found = byName(wanted)
    if (!found) throw new Error(`No workspace called '${wanted}'. You have: ${all.map((w) => w.name).join(', ')}.`)
    if (caller !== null && found.id !== caller.id && input.use === 'read') {
      throw new Error(
        `You can only read your own workspace ("${caller.name}"), not "${found.name}". ` +
          `Leave out --workspace to list "${caller.name}".`
      )
    }
    if (caller !== null && found.id !== caller.id) {
      throw new Error(
        `You can only make cards in your own workspace ("${caller.name}"), not "${found.name}". ` +
          `Nothing was created. Ask the owner to switch, or keep the card in "${caller.name}".`
      )
    }
    return found
  }
  // No flag: the caller's own workspace, never the one the owner happens to be looking at.
  if (caller !== null) return caller
  const current = all.find((w) => w.id === focused)
  if (!current) throw new Error('No workspace is open.')
  return current
}

export async function cmdBrowser(request: CliRequest, deps: SocketServerDeps): Promise<string> {
  // `cookrew browser "Name"`, as the prompt box names a browser: its verbs (bare-card.ts).
  const bare = bareBrowserHint(request.args)
  if (bare) throw new Error(bare)
  const me = self(request, deps)
  // An agent's navigate and tab verbs are one `browser.navigated` each, for the
  // card resolved BEFORE the verb runs (a page can rename its card meanwhile)
  // and logged only once the verb succeeded.
  const actor = agentActorOf(request, me)
  const [sub, name] = request.args
  // `cookrew browser close "<card>"`: `cookrew close`, for a browser card only.
  if (sub === 'close') return cmdClose({ ...request, args: request.args.slice(1) }, deps, 'browser')
  // `cookrew browser cast "<card>" on|off`: show the card as the Mac's own Chrome
  // (the live cast) on the phone, never the phone's web view (owner 12-11, 云窗).
  if (sub === 'cast') return cmdBrowserCast(deps, me, name ?? '', request.args[2])
  const verb = sub ?? ''
  const changes = NAVIGATING_VERBS.has(verb) || CHANGING_VERBS.has(verb)
  const card = actor && name && changes ? browserCardOf(deps, me, name) : null
  const result = await browserVerb(request, deps, me, actor)
  if (actor && card && (NAVIGATING_VERBS.has(verb) || changeLogDue(card.node.id, Date.now()))) {
    logNavigated(deps, actor, card.node, card.workspaceId, verb || 'navigate')
  }
  return result
}

/**
 * `cookrew browser cast "<card>" on|off` (owner 12-11, 云窗): the card shows as the
 * Mac's own Chrome — the live cast — on the phone, never in the phone's web view. It
 * is a real desktop Chrome either way (the Mac's card Chrome), so a site, Google
 * included, sees a real desktop browser; no UA, client hints or fingerprint change.
 * Bare `cast "<card>"` turns it on.
 */
function cmdBrowserCast(deps: SocketServerDeps, me: TerminalNodeData, name: string, arg: string | undefined): string {
  if (!name) throw new Error('Usage: cookrew browser cast "<card>" on|off')
  if (arg !== undefined && arg !== 'on' && arg !== 'off') throw new Error('Usage: cookrew browser cast "<card>" on|off')
  const found = browserCardOf(deps, me, name)
  if (!found) throw new Error(`No browser card named "${name}".`)
  const on = arg !== 'off'
  deps.store.updateNodeUnsafe(found.node.id, { castOnly: on } as Partial<typeof found.node>)
  return on
    ? `${found.node.name} now opens on the Mac's browser (this Mac's real Chrome) on the phone.`
    : `${found.node.name} opens in the phone's browser again.`
}

/**
 * `cookrew artifact <tool> ['<json input>']` (artifact-tools.ts): one tool call as
 * this pane's agent; `cookrew artifact tools` lists them. The answer is JSON,
 * `{ isError, result }`, for `cookrew mcp` to hand on. Never retried: a publish
 * or a handoff must not happen twice, and the agent leaving ends a wait.
 */
async function cmdArtifact(request: CliRequest, deps: SocketServerDeps, socket: net.Socket): Promise<string> {
  if (!deps.artifacts) throw new Error('This Cookrew keeps no artifacts yet.')
  const [tool, raw] = request.args
  if (!tool) throw new Error("Usage: cookrew artifact <tool> ['<json input>'] (cookrew artifact tools lists them)")
  if (tool === 'tools') return JSON.stringify(deps.artifacts.tools())
  const me = self(request, deps)
  if (deps.isServed(me.id)) throw new Error('Artifacts are handed to the owner of this machine; an agent of a served workspace cannot.')
  let input: unknown = {}
  if (raw !== undefined && raw.trim() !== '') {
    try {
      input = JSON.parse(raw)
    } catch {
      throw new Error('The input is not JSON.')
    }
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new Error('The input must be a JSON object.')
  const controller = new AbortController()
  const leave = (): void => controller.abort()
  socket.once('close', leave)
  try {
    const answer = await deps.artifacts.run({
      me, actor: agentActorOf(request, me), tool, input: input as Record<string, unknown>, signal: controller.signal
    })
    return JSON.stringify(answer)
  } finally {
    socket.removeListener('close', leave)
  }
}

/**
 * `cookrew browser handoff "<card>" "<what to do>" [--timeout <s>]` (browser-handoff.ts):
 * the agent leaves the card on a page only the person should act on, the person is
 * told everywhere and opens it (on the phone at the phone's size), and the command
 * returns when they hand it back. Exit codes: done 0, timeout 3, declined 4, cancelled 5.
 */
async function cmdBrowserHandoff(request: CliRequest, deps: SocketServerDeps, socket: net.Socket): Promise<string> {
  if (!deps.browserHandoff) throw new Error('This Cookrew cannot hand a browser to the person yet.')
  const me = self(request, deps)
  if (deps.isServed(me.id)) throw new Error('A handoff asks the owner of this machine; an agent of a served workspace cannot.')
  const [, name, ...words] = request.args
  if (!name) throw new Error('Usage: cookrew browser handoff "<card>" "<what the person should do>" [--timeout <seconds>]')
  const card = browserCardOf(deps, me, name)
  if (!card) throw new Error(`No browser card named "${name}".`)
  const controller = new AbortController()
  const leave = (): void => controller.abort()
  socket.once('close', leave)
  try {
    const timeout = request.flags.timeout
    const close = await deps.browserHandoff({
      me, card, reason: words.join(' '), timeoutMs: handoffTimeoutMs(typeof timeout === 'string' ? timeout : undefined), signal: controller.signal
    })
    if (close.outcome === 'done') {
      const signin = await deps.handbackSignin?.(close.handoff.cardId).catch(() => null)
      return `Handed back (${close.by}): ${close.handoff.reason}. ${handbackWords(signin ?? null)}`
    }
    const said = close.outcome === 'timeout' ? 'Nobody handed it back in time; run it again to keep waiting.'
      : close.outcome === 'declined' ? 'The person declined.'
        : 'The handoff ended (the card went, or the wait was cancelled).'
    throw Object.assign(new Error(said), { exitCode: HANDOFF_EXIT[close.outcome] })
  } finally {
    socket.removeListener('close', leave)
  }
}

/** The browser card a name means for this caller: its own canvas, then its wires, then the screen. */
function browserCardOf(deps: SocketServerDeps, me: TerminalNodeData, name: string): { node: BrowserNodeData; workspaceId: string } | null {
  const hit = browserForCaller(deps.store, me.id, name, deps.isServed(me.id))
  if (hit) return { node: hit.node as BrowserNodeData, workspaceId: hit.workspaceId }
  const onScreen = deps.store.nodeByName(name, 'browser') as BrowserNodeData | undefined
  return onScreen ? { node: onScreen, workspaceId: deps.store.focusedId } : null
}

async function browserVerb(request: CliRequest, deps: SocketServerDeps, me: TerminalNodeData, actor: EventActor | null): Promise<string> {
  // Only an agent's call carries who asked: the owner's runs exactly as it always did.
  const command = (args: string[]): Promise<string> => (actor ? deps.browserCommand(args, me.id, actor) : deps.browserCommand(args, me.id))
  const createElsewhere = deps.createBrowserInWorkspace
  // Owner ruling 2026-11-04: every workspace works on its own. With the
  // headless engine nothing about a browser depends on the canvas on screen.
  if (deps.browserAnyWorkspace?.(request.args, me.id)) {
    return cmdBrowserScoped({
      me,
      args: request.args,
      flags: request.flags,
      store: deps.store,
      served: deps.isServed(me.id),
      createScope: () => {
        const homeId = deps.store.ownerOf(me.id)
        return cliWorkspaceScope({
          wanted: typeof request.flags.workspace === 'string' ? String(request.flags.workspace) : null,
          all: deps.listWorkspaces().workspaces,
          caller: homeId === undefined ? null : { id: homeId, name: workspaceName(deps, homeId) },
          focused: deps.store.focusedId
        })
      },
      browserCommand: (args, terminalId) => (actor ? deps.browserCommand(args, terminalId, actor) : deps.browserCommand(args, terminalId)),
      createElsewhere: createElsewhere ? (card) => asActor(deps, actor, () => createElsewhere(card)) : undefined,
      navigated: (card, workspaceId) => {
        if (actor) logNavigated(deps, actor, card, workspaceId, 'navigate')
      },
      wire: (otherId, via) => wire(deps, me, otherId, via),
      signal: deps.signal
    })
  }
  // DELIBERATELY focus, not the caller's workspace. Everything below resolves
  // through focused-scoped lookups (node/nodeByName) and browserCommand drives
  // the engine this process actually booted, so `active` here means "where a
  // browser can be driven", which is boot scope — the same question
  // bootsTerminalsFor() names in index.ts. Scoping it to the caller would emit
  // error messages that contradict what the engine then does. It converts when
  // the browser runtime is scoped per session, not before.
  const activeId = deps.store.focusedId
  const active = { id: activeId, name: workspaceName(deps, activeId) }
  const [sub, name] = request.args

  // A served caller never reaches the owner's screens, cameras or phones
  // (use-commands.ts · servedUseRefusal) — checked before anything resolves.
  if (deps.isServed(me.id)) {
    const refusal = servedUseRefusal(request.args, (cardName) => {
      const card = deps.store.nodeByName(cardName, 'browser') as BrowserNodeData | undefined
      return card ? (card.tabs ?? []).map((tab) => tab.url).concat(card.url) : []
    })
    if (refusal) throw new Error(refusal)
  }

  // Only `create` cares where the CALLER lives: it anchors the new node to the
  // caller's position and connects the two, which is impossible across a
  // workspace boundary. Every other subcommand just needs the BROWSER to be
  // here, so a caller parked elsewhere must keep working (it did before).
  if (sub === 'create') {
    const home = deps.store.workspaceOfNode(me.id)
    const wanted = typeof request.flags.workspace === 'string' ? String(request.flags.workspace) : null
    // WHERE the card goes: the caller's own workspace unless it says otherwise,
    // and never a workspace that is not its own (cliWorkspaceScope).
    const scope = cliWorkspaceScope({
      wanted,
      all: deps.listWorkspaces().workspaces,
      caller: home ? { id: home.id, name: home.name } : null,
      focused: activeId
    })
    // A card made where nobody is looking is stored, not driven: the page runs
    // when that workspace is shown. Same name-adoption rule as on screen.
    if (scope.id !== activeId) {
      const [, url, requestedName] = request.args
      if (!url) throw new Error('Usage: cookrew browser create URL ["Name"] [--workspace <name>] [--new]')
      if (!createElsewhere) {
        throw new Error(`This build cannot make a card in "${scope.name}" while "${active.name}" is on screen.`)
      }
      const made = asActor(deps, actor, () => createElsewhere({ url, name: requestedName || 'Browser', terminalId: me.id, workspaceId: scope.id }))
      return (
        `Created browser "${made.name}" in workspace "${scope.name}"` +
        (made.adopted ? ' (it was already there — wired to you and navigated)' : ' — it opens when that workspace is shown')
      )
    }
    // me.id, NOT request.terminalId. The raw id is the env the caller's process
    // INHERITED — for an agent the harness spawned in the background that is
    // the host pane, in another workspace entirely. self() is what repairs it
    // (ac57f2b), and the guard three lines up already trusts the repair. Handing
    // the raw id onward meant create()'s `store.node(terminalId)` missed, so the
    // card was anchored nowhere, owned no edge, and announced itself as "not
    // connected" — the caller's own browser, disowned by its caller.
    // A DELIVERABLE WITH THE SAME NAME IS THE SAME DELIVERABLE. Two agents
    // opened one page twice: the second could not see the first's card
    // (`cookrew list` is what is wired to YOU) and the store minted "(2)".
    // A name that already exists on this canvas is adopted — the caller is
    // wired to it, and it is navigated when the URL differs — unless the
    // caller says --new. The engine is never asked to create a second.
    const [, url, requestedName] = request.args
    if (requestedName && !request.flags.new) {
      const existing = deps.store.nodeByName(requestedName, 'browser') as BrowserNodeData | undefined
      if (existing) {
        const wired = deps.store.connectedTo(me.id).some((n) => n.id === existing.id)
        if (!wired) deps.store.connect(me.id, existing.id)
        const navigated = url !== undefined && url !== existing.url
        if (navigated) {
          await command(['navigate', existing.name, url])
          if (actor) logNavigated(deps, actor, existing, deps.store.focusedId, 'navigate')
        }
        const holders = deps.store
          .connectedTo(existing.id)
          .filter((n) => n.kind === 'terminal' && n.id !== me.id)
          .map((n) => n.name)
        return (
          `Browser "${existing.name}" already exists on this canvas` +
          (holders.length > 0 ? ` (wired to ${holders.join(', ')})` : '') +
          ` — ${wired ? 'already wired to you' : 'now wired to you too'}` +
          (navigated ? `, navigated to ${url}` : '') +
          '. Pass --new to create a second one.'
        )
      }
    }
    return command(request.args)
  }

  // Fast path (this runs per snapshot/click/type): an in-memory scan of the
  // ACTIVE workspace. Only when the name misses here do we pay the
  // across-workspaces reads — i.e. on the error path, never in the hot loop.
  // Resolving locally first also means a local browser always wins over a
  // same-named one parked elsewhere, matching what the engines will drive.
  if (name && !deps.store.nodeByName(name, 'browser')) {
    const parked = connectedOf(deps.store, me.id).find(
      (h) => h.node.kind === 'browser' && h.node.name.toLowerCase() === name.toLowerCase()
    )
    const error = parked
      ? browserWorkspaceError({
          active,
          browser: {
            name: parked.node.name,
            workspaceId: parked.workspaceId,
            workspaceName: workspaceName(deps, parked.workspaceId)
          }
        })
      : null
    if (error) throw new Error(error)
  }
  // Resolved by name on the active canvas: the same browser the engine will drive.
  const browser = name ? deps.store.nodeByName(name, 'browser') : undefined
  // Using a card of your own canvas wires you to it. Before the verb, as an ask does:
  // a use that is refused is still this agent at this card. Checked in memory first:
  // this runs on every click of a browser session.
  if (browser && browserVerbUsesCard(sub ?? '')) {
    const ownCanvasIsActive = deps.store.ownerOf(me.id) === deps.store.focusedId
    if (ownCanvasIsActive && !deps.isServed(me.id) && !deps.store.isConnected(me.id, browser.id)) {
      wire(deps, me, browser.id, `browser ${sub}`)
    }
  }
  // Same repair for every other subcommand. These do not anchor a node, but the
  // id still names who is driving, and one identity per command beats two.
  const result = await command(request.args)
  // The cable lights once the verb has run: driving the page is agent →
  // browser, reading it is browser → agent (shared/cable-signal browserVerbKind).
  const kind = browserVerbKind(sub ?? '')
  if (kind && browser) {
    deps.signal?.(kind === 'write' ? { from: me.id, to: browser.id, kind } : { from: browser.id, to: me.id, kind })
  }
  return result
}

function workspaceName(deps: SocketServerDeps, id: string): string {
  return deps.listWorkspaces().workspaces.find((w) => w.id === id)?.name ?? id
}

export function cmdList(request: CliRequest, deps: SocketServerDeps): string {
  if (request.flags.all) return cmdListAll(deps)
  // `list --workspace [name]` is the one spelling now (owner, 2026-11-01):
  // the workspace's every card, not just the ones wired to you. `--canvas`
  // still works so an agent's old habit is not a broken command, and says
  // nothing: a deprecation notice in the output of a tool call is noise.
  if (request.flags.workspace !== undefined) return cmdListCanvas(request, deps)
  if (request.flags.canvas) return cmdListCanvas(request, deps)
  const me = self(request, deps)
  // Relative to where the CALLER lives. An agent in workspace B asking what it
  // is connected to must be told "[workspace: X]" against B — its own canvas —
  // not against whichever workspace a desktop somewhere is displaying.
  const activeId = deps.store.ownerOf(me.id) ?? deps.store.focusedId
  const wsName = (id: string): string =>
    deps.listWorkspaces().workspaces.find((w) => w.id === id)?.name ?? id
  const connected = connectedOf(deps.store, me.id)
  const agents = connected.filter((h) => h.node.kind === 'terminal')
  const notes = connected.map((h) => h.node).filter((n) => n.kind === 'note') as NoteNodeData[]
  const browsers = connected.filter((h) => h.node.kind === 'browser')

  const lines: string[] = ['You:', `  - name: "${me.name}", orch: ${me.orch}`]
  if (agents.length > 0) {
    lines.push('', 'Connected agents (use `cookrew ask/check`):')
    for (const h of agents) {
      const a = h.node as TerminalNodeData
      const ws = h.workspaceId !== activeId ? ` [workspace: ${wsName(h.workspaceId)}]` : ''
      lines.push(`  - name: "${a.name}"${a.role ? `, role: "${a.role}"` : ''}${ws}`)
    }
  }
  if (browsers.length > 0) {
    lines.push('', 'Connected browsers (use `cookrew browser ...`):')
    for (const h of browsers) {
      const p = h.node as BrowserNodeData
      // Agents already carried this tag; browsers did not, so a listing could
      // advertise one that `cookrew browser ...` then refuses (it is driven in
      // the active workspace only). Say where it lives, and that it is parked.
      const ws =
        h.workspaceId !== activeId
          ? ` [workspace: ${wsName(h.workspaceId)} — switch to use it]`
          : ''
      lines.push(`  - name: "${p.name}" - url: ${p.url}${ws}`)
    }
  }
  if (notes.length > 0) {
    lines.push('', 'Connected notes (use `cookrew note read/write/edit`):')
    for (const n of notes) lines.push(`  - name: "${n.name}"${n.locked ? ' (locked)' : ''}`)
  }
  if (agents.length + notes.length + browsers.length === 0) {
    lines.push('', 'No connected agents, notes, or browsers. Connect nodes on the canvas or use `cookrew note create`.')
  }
  // The agents this card placed on other machines of the account (fleet-schedule/schedule.ts): no
  // cable reaches them, so without this line a recruiter's own listing would forget its recruits.
  const placed = deps.fleet && !deps.isServed(me.id) ? deps.fleet.placedBy(me.id) : []
  if (placed.length > 0) {
    lines.push('', 'Agents you placed on other machines (use `cookrew ask "name" "…" --on "machine"`; `cookrew fleet agents` shows them now):')
    for (const one of placed) lines.push(`  - name: "${one.name}", on: "${one.machineName}"`)
  }
  // WHAT YOU ARE NOT WIRED TO still exists. An orchestrator checking whether
  // a teammate's card is there read this list, saw nothing, and made the card
  // again. The count names the gap; --canvas lists every card and its wiring.
  const canvas = deps.store.workspaceState(activeId).nodes
  const wiredIds = new Set(connected.map((h) => h.node.id))
  const unwired = canvas.filter((n) => n.id !== me.id && !wiredIds.has(n.id))
  if (unwired.length > 0) {
    const count = `${unwired.length} more card${unwired.length === 1 ? '' : 's'} on this canvas ${unwired.length === 1 ? 'is' : 'are'} not wired to you`
    // Askable by name unless the caller is served (ask-reach.ts).
    const reach = deps.isServed(me.id)
      ? ''
      : ' yet; you can ask, read or drive any of them by name, and that wires you to it'
    lines.push('', `${count}${reach} — \`cookrew list --workspace\` lists every card and who it is wired to.`)
  }
  return lines.join('\n')
}

/**
 * Every card on the caller's canvas, whoever it is wired to. The answer to
 * "does a card called X already exist?", which the wired-only listing above
 * cannot give — and the reason a page was once opened twice.
 */
function cmdListCanvas(request: CliRequest, deps: SocketServerDeps): string {
  const me = self(request, deps)
  const home = deps.store.workspaceOfNode(me.id)
  // `list --workspace` alone means "mine"; with a value it names one.
  const named = typeof request.flags.workspace === 'string' ? String(request.flags.workspace) : null
  const wanted = request.flags.workspace === true ? null : named
  // Reading follows the same rule as writing: your own workspace, or one you
  // name when you have none. Naming another agent's is refused.
  const scope = cliWorkspaceScope({
    wanted,
    all: deps.listWorkspaces().workspaces,
    caller: home ? { id: home.id, name: home.name } : null,
    focused: deps.store.focusedId,
    use: 'read'
  })
  const activeId = scope.id
  const nodes = deps.store.workspaceState(activeId).nodes
  const wsName = deps.listWorkspaces().workspaces.find((w) => w.id === activeId)?.name ?? activeId
  // The listed workspace's own cables — never the canvas on screen's.
  const { connections } = deps.store.workspaceState(activeId)
  const terminalNames = (id: string): string[] =>
    connections
      .filter((c) => c.a === id || c.b === id)
      .map((c) => nodes.find((n) => n.id === (c.a === id ? c.b : c.a)))
      .filter((n): n is CanvasNode => n !== undefined && n.kind === 'terminal')
      .map((n) => n.name)
  const lines: string[] = [`Everything on "${wsName}" (${nodes.length} card${nodes.length === 1 ? '' : 's'}):`]
  for (const kind of ['terminal', 'note', 'browser'] as const) {
    const group = nodes.filter((n) => n.kind === kind)
    if (group.length === 0) continue
    lines.push('', `${kind === 'terminal' ? 'Agents' : kind === 'note' ? 'Notes' : 'Browsers'}:`)
    for (const n of group) {
      const wiredTo = terminalNames(n.id).filter((name) => name !== n.name)
      const you = n.id === me.id ? ' (you)' : ''
      const url = n.kind === 'browser' ? ` - url: ${(n as BrowserNodeData).url}` : ''
      lines.push(`  - "${n.name}"${you}${url}${wiredTo.length > 0 ? ` — wired to: ${wiredTo.join(', ')}` : ' — wired to nobody'}`)
    }
  }
  return lines.join('\n')
}


/**
 * A roster row's state. "inactive" alone read as a fault (「云沙箱无法点击」,
 * 2026-12-19 22:39–22:53): the idle sweep had put it to sleep, its process
 * ended on purpose and the card still on the canvas, and the next ask woke it.
 */
export function rosterState(entry: Pick<AgentRegistryEntry, 'active' | 'failure'>, onCanvas: boolean): string {
  if (entry.active) return 'active'
  if (entry.failure) return 'failed to start'
  return onCanvas ? 'asleep (its card is on the canvas; the next ask wakes it)' : 'inactive (no card)'
}

/** Global roster from the durable agent registry, grouped by workspace. */
function cmdListAll(deps: SocketServerDeps): string {
  const entries = deps.agents.list()
  if (entries.length === 0) return 'No agents recorded yet (the registry fills as agents spawn).'
  const activeId = deps.store.focusedId
  const byWorkspace = new Map<string, AgentRegistryEntry[]>()
  for (const e of entries) {
    byWorkspace.set(e.workspaceId, [...(byWorkspace.get(e.workspaceId) ?? []), e])
  }
  const lines: string[] = ['Global agent roster (all workspaces):']
  for (const [wsId, group] of byWorkspace) {
    const active = wsId === activeId ? ' (active workspace)' : ''
    lines.push('', `Workspace "${group[0].workspaceName}"${active}:`)
    for (const e of group) {
      const bits = [e.preset, e.orch ? 'orch' : '', e.role ?? ''].filter(Boolean).join(', ')
      const onCanvas = deps.store.nodeAcrossWorkspaces?.(e.id)?.node.kind === 'terminal'
      lines.push(`  - "${e.name}" (${bits}) — ${rosterState(e, onCanvas)} — ${e.cwd}`)
    }
  }
  return lines.join('\n')
}

/** What an asker that wants a report is told to do meanwhile. */
const REPORT_TOLD = 'you get a message when it ends; no need to wait or look'

/**
 * WHERE THE AGENT `cookrew ask` NAMES IS (fleet-schedule/schedule.ts): on this machine, as always,
 * unless --on names another machine of the account. A name no workspace here has is looked for on
 * the other machines before the ask is refused, so an agent placed elsewhere is asked like any other.
 * An agent here is answered at once, with nothing awaited: the ask joins its wake in the same tick.
 */
function askTargetOf(
  request: CliRequest,
  deps: SocketServerDeps,
  name: string
): { here: TerminalNodeData } | Promise<{ there: RemoteTarget; fleet: FleetSchedule }> {
  const typed = onFlagOf(request)?.trim()
  const on = typed === undefined || ON_AUTO.includes(typed.toLowerCase()) ? undefined : typed
  const fleet = deps.fleet
  if (on !== undefined && !ON_HERE.includes(on.toLowerCase())) {
    if (!fleet) throw new Error('This build cannot ask an agent on another machine.')
    if (request.flags.raw) throw new Error('--raw types into a terminal of this machine; an agent on another machine takes a prompt only.')
    const caller = fleetCaller(request, deps)
    return fleet.findAgent({ name, on, caller }).then((there) => {
      if (there === null) throw new Error(`"${on}" is this machine: leave out --on to ask an agent here.`)
      return { there, fleet }
    })
  }
  try {
    return { here: reachCard(request, deps, name, 'terminal', 'ask') as TerminalNodeData }
  } catch (error) {
    if (!(error instanceof CardNotFoundError) || !fleet || request.flags.raw || on !== undefined) throw error
    let caller: FleetCaller
    try {
      caller = fleetCaller(request, deps)
    } catch {
      throw error
    }
    return fleet.findAgent({ name, on: undefined, caller }).then((there) => {
      if (there === null) throw error
      return { there, fleet }
    })
  }
}

export async function cmdAsk(request: CliRequest, deps: SocketServerDeps): Promise<string> {
  const [name, prompt] = request.args
  if (!name) throw new Error(`Usage: cookrew ask "Agent Name" "prompt" | cookrew ask "Agent" - <<'EOF' (brief on stdin) | cookrew ask "Agent" --raw "bytes"`)
  if (!request.flags.raw && !prompt) throw new Error('Missing prompt')
  const where = askTargetOf(request, deps, name)
  if (!('here' in where)) {
    const elsewhere = await where
    const report = Boolean(request.flags.report)
    if (report && !request.flags['no-wait']) throw new Error('--report goes with --no-wait: an ask that waits gets its answer here.')
    return elsewhere.fleet.ask({ target: elsewhere.there, text: prompt, wait: !request.flags['no-wait'], report, caller: fleetCaller(request, deps) })
  }
  const target = where.here
  // Always join the shared wake: a mirror may exist while its resume is still
  // painting, and delivering into it then can swallow the submission.
  let session = deps.wakeAgent ? await deps.wakeAgent(target.id) : deps.ptys.get(target.id)
  let cold = false
  if (!session && deps.wakeAgent) {
    const failure = startFailure(deps, target.id, false)
    if (failure) throw new Error(`Agent '${target.name}' cannot start: ${failure.why} ${failure.fix}`)
    throw new Error(`Agent '${target.name}' has no running terminal or is not ready; no input was sent`)
  }
  if (!session) {
    // Cross-workspace / after reboot: the tmux session may be alive with its
    // PTY detached (workspace switch drops clients). Reattach through the
    // normal spawn path — tmux new-session -A rejoins, never restarts.
    let started: unknown = true
    try {
      started = deps.spawnTerminal(target)
    } catch (error) {
      console.error('Reattach failed:', error)
    }
    session = deps.ptys.get(target.id)
    cold = true
    // A card that cannot start says why on the card; the caller hears the same, once.
    const failure = session ? null : startFailure(deps, target.id, started)
    if (failure) throw new Error(`Agent '${target.name}' cannot start: ${failure.why} ${failure.fix}`)
  }
  // Still transient during a workspace switch (PTYs rebuilding) — retried once.
  if (!session) throw new RetryableDispatchError(`Agent '${target.name}' has no running terminal`)
  // A pane we just spawned is still painting its resumed transcript, and a
  // carriage return sent into that window is swallowed while the brief stays
  // in the box (measured live 2026-10-31: the whole ask came back
  // `unsubmitted`, and the same CR worked once the pane went quiet). Wait for
  // quiet before the first byte goes in. A warm agent pays nothing.
  if (cold) {
    const ready = await waitForReady(session)
    if (!ready) console.warn(`Agent '${target.name}' was still booting when the ask was delivered`)
  }
  if (request.flags.raw) {
    return askRaw(session, decodeRawEscapes(String(request.flags.raw)))
  }
  if (!prompt) throw new Error('Missing prompt')
  // The asking pane, for the cable between the two. Already resolved once by
  // reachCard; resolving is cheap and the id is what the canvas needs.
  const me = self(request, deps)
  // No armed-dispatch check here, on purpose (Sol r5 P0-1): a route-level
  // refusal would only be a fast path with a check-to-submit race behind it.
  // The load-bearing serialization lives at the submit site — askTerminal
  // acquires the per-terminal producer lease (Sol r6 P0-1) and holds it
  // through submission acknowledgement: an armed dispatch is durably
  // preempted, a dispatch DELIVERING right now is preempted-then-displaced,
  // and a second concurrent owner ask throws 'another owner submission is in
  // flight' — surfaced to the CLI caller as this command's error.
  // --no-wait: hand back a DISPATCH ID instead of blocking.
  //
  // The id is the correlation, and that is the whole point. A caller that
  // waits for "the next turn.completed" matches whatever finishes next —
  // including the PREVIOUS round's turn replayed by the event stream on
  // connect, which is how an all-quiet gets declared over agents that never
  // started. A dispatch id did not exist when the previous turn ended, so it
  // cannot match it. Correct by construction rather than by careful timing.
  const report = Boolean(request.flags.report)
  if (report && !request.flags['no-wait']) throw new Error('--report goes with --no-wait: an ask that waits gets its answer here.')
  if (request.flags['no-wait']) {
    if (!deps.dispatch) throw new Error('--no-wait needs the dispatch engine, which is not wired')
    // queue: a busy agent (answering another dispatch, or the owner typing in its
    // box) gets the message as soon as it is free, instead of a `busy` the sender
    // must loop on (owner 12-07: "消息要照发").
    const result = await deps.dispatch.dispatch(target.id, { text: signPrompt(me.name, prompt), origin: me.id, queue: true, ...(report ? { report } : {}) })
    const body = result.body as { dispatchId?: string; error?: string; queued?: boolean; position?: number; memoryOnly?: boolean; held?: boolean }
    if (result.status !== 202 || !body.dispatchId) {
      throw new Error(body.error ?? `dispatch refused (${result.status})`)
    }
    if (body.queued === true) {
      return `${body.dispatchId}\n(queued — ${body.held ? `its person stopped ${target.name}; it gets this once they write to it again` : `${target.name} is busy; it gets this as soon as it is free`} (#${body.position ?? 1} in line). ${body.memoryOnly ? 'It could not be written to disk: if Cookrew restarts first it is lost, and nobody is told; look before you resend.' : 'Do not resend.'} ${report ? REPORT_TOLD : `Await: cookrew dispatch ${body.dispatchId}`})`
    }
    return `${body.dispatchId}\n(started — ${report ? REPORT_TOLD : `await it with: cookrew dispatch ${body.dispatchId}`})`
  }

  // Never behind the person's own words: --no-wait has its queue, this waits here (box-free.ts).
  // Nothing is awaited between its answer and askTerminal's lease, so no key slips in between.
  const taken = deps.boxTaken
  const box = taken ? await waitForBox(() => taken(target.id), deps.boxWait) : 'free'
  if (box !== 'free') throw new DeliveryError('busy', target.name, boxRefusal(target.name, box))
  // Same verified path the phone uses — the order lives in deliverAndConfirm.
  deps.signal?.({ from: me.id, to: target.id, kind: 'ask' })
  const { reply, submitRetries } = await deliverAndConfirm({
    terminalId: target.id,
    agentName: target.name,
    prompt: signPrompt(me.name, prompt),
    // A wait can outlast the mirror it started with.
    deliver: () => askTerminal(deps.ptys.get(target.id) ?? session, signPrompt(me.name, prompt)),
    observe: terminalDeliveryDeps(deps.turns, (data) => session.write(data)),
    history: () => deps.turns.history(target.id)
  })
  deps.signal?.({ from: target.id, to: me.id, kind: 'answer' })

  if (deps.voice.enabled) {
    deps.voice.speakReply(target.name, reply).catch((error) => {
      console.error('Voice reply failed:', error)
    })
  }
  return replyText(reply, submitRetries)
}



/**
 * The truthful busy/idle fact — from the TURN TRACKER, never herdr.
 *
 * herdr's agent_status is a per-pane detector and it flaps: measured stuck at
 * `idle` under a live 48-second spinner, and the owner watched it report idle
 * for six actively-working agents. A status that is wrong in the direction of
 * "done" is the worst one to build an orchestrator on, because the orchestrator
 * then dispatches into a busy agent or declares an all-quiet that is not.
 *
 * The tracker already knows, and its four phases carry a distinction nothing
 * surfaced before: `replied` means the turn ENDED and nobody has looked at it.
 * An agent that answered with a plan and stopped is in `replied`, not `idle`
 * and not `thinking` — which is exactly the state that "looks identical to
 * still working" from the outside. Every continuation needs a fresh dispatch,
 * and this is the fact that says so.
 *
 * THE LIMIT, STATED: this cannot see a WEDGED pane. A pane that has stopped
 * reading input produces no output, so the tracker sees quiescence and reports
 * `idle` — which is exactly how a wedge masquerades as an idle agent and a
 * lane stops silently for an hour. A wedge is only provable RELATIVE TO A
 * WRITE (bytes in, nothing painted), so it is detected on the delivery path
 * and surfaced there as `unresponsive`. Reading `idle` here means "no turn is
 * running", never "this agent is healthy and available".
 */
export function cmdStatus(request: CliRequest, deps: SocketServerDeps): string {
  const [name] = request.args
  // NEVER herdr: this command's whole contract is the tracker's verified
  // busy/idle, because the per-pane detector flaps (measured stuck at idle
  // under a live spinner). A skeleton is that detector wearing an activity.
  const activities = deps.turns.listVerified()
  const rows = name
    ? activities.filter(
        (entry) =>
          entry.terminalId === (findConnected(request, deps, name, 'terminal') as TerminalNodeData).id
      )
    : activities

  if (rows.length === 0) {
    // No tracker entry is NOT idle — it is no view at all (a detached pane, a
    // dormant workspace). Saying "idle" here would be the same lie the
    // delivery contract refuses: our blindness reported as their state.
    return name
      ? `${name}: unverifiable — not tracked in this workspace (detached or dormant); no busy/idle fact available`
      : 'No tracked terminals in this workspace.'
  }

  return rows
    .map((entry) => {
      // By its name on whichever canvas it stands: the window mostly shows another workspace
      // than the one an agent works in, and its id's first letters name nobody.
      const node = deps.store.node(entry.terminalId) ?? deps.store.nodeAcrossWorkspaces?.(entry.terminalId)?.node
      const label = node?.name ?? entry.terminalId.slice(0, 8)
      const meaning: Record<string, string> = {
        thinking: 'working',
        waiting: 'BLOCKED on a human',
        replied: 'turn ENDED, unread — a continuation needs a fresh dispatch',
        idle: 'idle'
      }
      const since =
        entry.turnStartedAt !== null && entry.turnStartedAt !== undefined
          ? ` (${Math.round((Date.now() - entry.turnStartedAt) / 1000)}s)`
          : ''
      return `${label}: ${entry.phase} — ${meaning[entry.phase] ?? entry.phase}${since} · ${entry.turnCount} turns`
    })
    .join('\n')
}

/**
 * `cookrew dispatch <id>` — what became of THAT dispatch.
 *
 * Correlated by identity, never by time. The record walks submitted → running
 * → done{turnIndex, reply} | failed | interrupted, so a caller polls one id
 * and can never be handed a different turn's completion. This is the
 * side-step for the SSE replay trap rather than a documentation of it: the
 * event stream replays history on connect, so a watcher started AFTER a
 * dispatch matches the previous round and fires instantly-false.
 */
async function cmdDispatch(request: CliRequest, deps: SocketServerDeps): Promise<string> {
  const [dispatchId] = request.args
  if (!dispatchId) throw new Error('Usage: cookrew dispatch <dispatchId>')
  if (!deps.dispatch) throw new Error('The dispatch engine is not wired')
  const result = deps.dispatch.lookup(dispatchId)
  if (result.status !== 200) {
    // One this machine sent to another machine of the account (cookrew ask --on): asked about there.
    const elsewhere = deps.fleet ? await deps.fleet.dispatch(dispatchId) : null
    if (elsewhere !== null) return elsewhere
    throw new Error((result.body as { error?: string }).error ?? 'no such dispatch')
  }
  if (['done', 'failed', 'interrupted'].includes(String((result.body as { state?: unknown }).state))) heardByAsker(dispatchId, request, deps)
  const record = result.body as {
    state: string
    agentName?: string
    turnIndex?: number
    error?: string
    hasReply?: boolean
    held?: boolean
    position?: number
  }
  if (record.state === 'failed' || record.state === 'interrupted') throw dispatchEndError(record, dispatchId)
  const lines = [`${record.agentName ?? dispatchId}: ${record.state}`]
  if (record.state === 'queued') lines.push(`#${record.position ?? 1} in line, ${record.held ? 'waits: its person stopped the agent, and it goes out once they write to it again' : 'goes out when the agent is free'}`)
  if (record.turnIndex !== undefined) lines.push(`turn ${record.turnIndex}`)
  if (record.hasReply) lines.push('reply recorded')
  if (record.error) lines.push(record.error)
  return lines.join(' · ')
}

/** The asker has just read how it ended: the message it asked for would only say so again. */
function heardByAsker(dispatchId: string, request: CliRequest, deps: SocketServerDeps): void {
  const record = deps.dispatch?.get(dispatchId)
  if (record?.report !== 'owed' || record.origin === undefined || !request.terminalId) return
  try {
    if (self(request, deps).id === record.origin) deps.reportHeard?.(record.origin, dispatchId)
  } catch {
    // A caller nobody knows heard nothing on the asker's behalf.
  }
}

/** How long `cookrew check` waits for a terminal attached a moment ago to show its screen. */
export const CHECK_SHOWN_MS = 3000

/**
 * A terminal's screen, for `cookrew check`. A mirror is empty from its attach until its client's
 * first frame is parsed, and this verb attaches one itself. Read at once, that screen was nothing,
 * answered as success: the asker took the agent's pane for blank. So an empty screen that has held
 * no words since its attach is waited for, and one that stays empty is said, not answered. A pane
 * wiped after it had words is blank, and answers so at once.
 */
export async function screenToCheck(
  session: Pick<PtySession, 'viewportText' | 'hasShown'> & EventEmitter,
  name: string,
  wait: number = CHECK_SHOWN_MS
): Promise<string> {
  const unread = (): boolean => session.viewportText() === '' && !session.hasShown()
  const until = AbortSignal.timeout(wait)
  while (unread() && !until.aborted) {
    // Each frame parsed is looked at; the wait's end rejects, and leaves no listener behind.
    await once(session, 'parsed', { signal: until }).catch(() => undefined)
  }
  if (unread()) {
    throw new Error(`Agent '${name}': its terminal has shown nothing since it was attached. Ask again in a moment.`)
  }
  return session.viewportText()
}

export async function cmdCheck(request: CliRequest, deps: SocketServerDeps): Promise<string> {
  const [name] = request.args
  if (!name) throw new Error('Usage: cookrew check "Agent Name"')
  const target = reachCard(request, deps, name, 'terminal', 'check') as TerminalNodeData
  let session = deps.ptys.get(target.id)
  if (!session) {
    // An agent that is not running has no screen, and a look is not what wakes it. The spawn
    // below would start its process: four agents the idle sweep had ended were started again
    // by four checks, each answered with nothing (2026-12-28). What it said last is on disk.
    const entry = deps.agents.lookup(target.id)
    if (entry && !entry.active) {
      const resting = `Agent '${target.name}': ${rosterState(entry, true)}; it has no screen to read, and a check starts nothing.`
      const reply = deps.turns.history(target.id).at(-1)?.reply.trim() ?? ''
      if (reply === '') throw new Error(resting)
      return `${resting} Its last reply, as its conversation keeps it:\n\n${reply}`
    }
    // Cross-workspace / after reboot: the tmux session may be alive with its
    // PTY detached (workspace switch drops clients). Reattach through the
    // normal spawn path — tmux new-session -A rejoins, never restarts.
    try {
      deps.spawnTerminal(target)
    } catch (error) {
      console.error('Reattach failed:', error)
    }
    session = deps.ptys.get(target.id)
  }
  // Still transient during a workspace switch (PTYs rebuilding) — retried once.
  if (!session) throw new RetryableDispatchError(`Agent '${target.name}' has no running terminal`)
  return screenToCheck(session, target.name)
}

/**
 * THE CALLER OF A SECRET VERB — an owner pane of this app, and nothing else.
 *
 * Every other verb resolves its caller generously: `--as <name>` lets a
 * plain shell speak as an agent, and a terminal the store has forgotten is
 * still answered from the agent registry. A secret read must not be that
 * generous. It needs a real COOKREW_TERMINAL_ID (repaired against the
 * session bindings, as every verb's is) that resolves to a LIVE pane of
 * this app, and that pane must not have been spawned for a served session —
 * the fact the pty layer and the served spawn contexts hold, never the
 * node's `servedSession`, which marks the owner's receipt of a session
 * served somewhere else.
 */
export function ownerPaneOf(
  request: CliRequest,
  deps: SocketServerDeps,
  refuse: (why: string) => Error = (why) =>
    new SecretCliError(`refused: secrets are the owner's — ${why}`, SECRET_EXIT.refused)
): TerminalNodeData {
  if (typeof request.flags.as === 'string') throw refuse('--as names another pane')
  if (!request.terminalId) throw refuse('this shell is not a Cookrew terminal')
  const identity = resolveCallerTerminalId({
    envTerminalId: request.terminalId,
    sessionId: request.sessionId ?? null,
    terminals: deps.store.terminalsAcross?.() ?? []
  })
  const id = identity.terminalId
  const node = deps.store.node(id) ?? deps.store.nodeAcrossWorkspaces?.(id)?.node
  if (!node || node.kind !== 'terminal') throw refuse('no live pane of this app answers to this terminal')
  if (deps.isServed(id)) throw refuse('never readable from a served session')
  return node
}

/** The caller of `cookrew login`: the rule `cookrew secret` keeps, in its own words. */
function loginPaneOf(request: CliRequest, deps: SocketServerDeps): TerminalNodeData {
  // Nothing is read here, so the rule's own "never readable from" loses a word.
  const refuse = (why: string): LoginRefused =>
    new LoginRefused(`refused: signing in is the owner's — ${why.replace('readable ', '')}`, LOGIN_EXIT.refused)
  // The refusal a person on a windowless machine meets first, over SSH, so it
  // says where to go rather than only what this shell is not.
  if (!request.terminalId && typeof request.flags.as !== 'string') {
    throw refuse('this shell is not a Cookrew terminal. Run it in a Shell card (cookrew recruit --preset Shell)')
  }
  const pane = ownerPaneOf(request, deps, refuse)
  if (isServedPane(pane)) throw refuse('never from a served session')
  return pane
}

/**
 * An agent's tools only run in its turn, so a pane mid-turn is not a person at
 * a shell. `waiting` is a turn too: the agent is held at its own menu.
 */
const agentMidTurn = (terminalId: string, deps: SocketServerDeps): boolean => {
  // A pane with no mirror here is tracked by nobody; herdr still knows.
  const phase = deps.turns.phaseOf(terminalId) ?? deps.turns.backendPhaseFor(terminalId)
  return phase === 'thinking' || phase === 'waiting'
}

function loginDoorFor(deps: SocketServerDeps): LoginDoor {
  return new LoginDoor({
    account: () => deps.account?.() ?? null,
    ownerPane: (request) => loginPaneOf(request, deps),
    agentBusy: (terminalId) => agentMidTurn(terminalId, deps),
    driven: (terminalId) => paneInputs.driven(terminalId),
    // By id, so it holds whether or not a session here is mirroring the pane.
    seal: (terminalId) => {
      deps.turns.dropDraft(terminalId)
      return paneInputs.seal(terminalId)
    },
    audit: (event) => deps.auditLogin?.(event)
  })
}

/** `cookrew secret …` (secret-cli.ts), with the caller held to ownerPaneOf. */
function cmdSecretVerb(request: CliRequest, deps: SocketServerDeps): string {
  if (!deps.secrets) {
    throw new SecretCliError("refused: secrets are the owner's — this app holds none", SECRET_EXIT.refused)
  }
  return cmdSecret(request, {
    secrets: deps.secrets,
    self: (r) => ownerPaneOf(r, deps),
    audit: (event) => deps.audit?.(event)
  })
}

/** Wire the caller to a note it tried to create again, and say whose it is. */
function adoptNote(me: TerminalNodeData, note: NoteNodeData, deps: SocketServerDeps): string {
  const alreadyWired = connectedOf(deps.store, me.id).some((hit) => hit.node.id === note.id)
  if (!alreadyWired) deps.store.connectAcross(me.id, note.id)
  const holders = connectedOf(deps.store, note.id)
    .map((hit) => hit.node)
    .filter((node) => node.kind === 'terminal' && node.id !== me.id)
    .map((node) => node.name)
  return adoptedNoteAnswer(note, holders, alreadyWired)
}

export function cmdNote(request: CliRequest, deps: SocketServerDeps): string {
  // `cookrew note "Name"`, as the prompt box names a note, reads it (bare-card.ts).
  const [sub, ...rest] = bareNoteArgs(request.args)
  const me = self(request, deps)
  // An agent's notes are logged as its own (agentActorOf): the HITL bar shows them.
  const actor = agentActorOf(request, me)
  switch (sub) {
    case 'create': {
      const content = rest[0] ?? ''
      // A NOTE WITH THE SAME NAME IS THE SAME NOTE (note-adopt.ts): a first
      // line naming a note already on the caller's canvas wires the caller to
      // it and leaves its content alone, unless the caller says --new.
      if (!request.flags.new) {
        const home = deps.store.ownerOf(me.id)
        const canvas = home ? deps.store.workspaceState(home) : deps.store.focusedState
        const existing = findClaimedNote(content, canvas.nodes)
        if (existing) return adoptNote(me, existing, deps)
      }
      // THE CALLER'S CANVAS, NEVER THE ONE ON SCREEN. A note is made beside
      // the terminal that asked for it, and that terminal belongs to exactly
      // one workspace; using the focused one put every agent's card on
      // whichever canvas the owner happened to be looking at, joined by an
      // edge that spanned two workspaces.
      const note = asActor(deps, actor, () => {
        const made = deps.store.createNote(
          {
            customName: null,
            content,
            locked: false,
            position: { x: me.position.x - DEFAULT_NOTE_SIZE.width - 60, y: me.position.y },
            size: DEFAULT_NOTE_SIZE
          },
          deps.store.ownerOf(me.id)
        )
        deps.store.connectAcross(me.id, made.id)
        return made
      })
      deps.onArtifactUse?.({ agent: me.id, card: note.id, use: 'browser', verb: 'note-create', point: null, viewport: null, at: Date.now() })
      return `Created note "${note.name}"`
    }
    case 'read': {
      const note = reachCard(request, deps, rest[0], 'note', 'note read') as NoteNodeData
      // Reading takes the note's words out: the pulse runs note → agent.
      deps.signal?.({ from: note.id, to: me.id, kind: noteVerbKind('read') ?? 'read' })
      deps.onArtifactUse?.({ agent: me.id, card: note.id, use: 'browser', verb: 'note-read', point: null, viewport: null, at: Date.now() })
      const lines = note.content.split('\n')
      const offset = rest[1] ? Math.max(1, parseInt(rest[1], 10)) : 1
      const limit = rest[2] ? parseInt(rest[2], 10) : lines.length
      const slice = lines.slice(offset - 1, offset - 1 + limit)
      const numbered = slice.map((l, i) => `${offset + i}\t${l}`)
      return [`[${lines.length} lines total]`, ...numbered].join('\n')
    }
    case 'write': {
      // Refused before the card is reached: a write with no content (or a
      // stray flag) must neither clobber the note nor lay a cable to it.
      const write = parseNoteWrite(rest, request.flags)
      const note = reachCard(request, deps, write.name, 'note', 'note write') as NoteNodeData
      if (note.locked) throw new Error(`Note '${note.name}' is locked`)
      const written = asActor(deps, actor, () => deps.store.writeNote(note.id, write.content))
      if (!written) throw new Error(`Note '${note.name}' was not written`)
      // Writing puts words in: agent → note.
      deps.signal?.({ from: me.id, to: note.id, kind: noteVerbKind('write') ?? 'write' })
      deps.onArtifactUse?.({ agent: me.id, card: note.id, use: 'browser', verb: 'note-write', point: null, viewport: null, at: Date.now() })
      // The name follows the first line, so a write can rename the note —
      // the silent part of the old clobber. Say so.
      return noteWriteReply(note.name, written.name)
    }
    case 'edit': {
      const note = reachCard(request, deps, rest[0], 'note', 'note edit') as NoteNodeData
      if (note.locked) throw new Error(`Note '${note.name}' is locked`)
      const [, oldText, newText] = rest
      if (oldText === undefined || newText === undefined) {
        throw new Error('Usage: cookrew note edit "Name" "old text" "new text"')
      }
      if (!note.content.includes(oldText)) {
        throw new Error(`Text not found in note '${note.name}'`)
      }
      if (!asActor(deps, actor, () => deps.store.writeNote(note.id, note.content.replace(oldText, newText)))) {
        throw new Error(`Note '${note.name}' was not written`)
      }
      deps.onArtifactUse?.({ agent: me.id, card: note.id, use: 'browser', verb: 'note-edit', point: null, viewport: null, at: Date.now() })
      deps.signal?.({ from: me.id, to: note.id, kind: noteVerbKind('edit') ?? 'write' })
      return 'OK'
    }
    case 'delete': {
      const note = findConnected(request, deps, rest[0], 'note') as NoteNodeData
      deps.store.removeNode(note.id)
      return `Deleted note "${note.name}"`
    }
    default:
      throw new Error('Usage: cookrew note create|read|write|edit|delete ...')
  }
}

export function cmdConnect(request: CliRequest, deps: SocketServerDeps): string {
  requireOrch(request, deps)
  const [fromName, toName] = request.args
  if (!fromName || !toName) throw new Error('Usage: cookrew connect "From" "To"')
  const me = self(request, deps)
  const reach = [me as CanvasNode, ...connectedOf(deps.store, me.id).map((h) => h.node)]
  const resolve = (name: string): CanvasNode => {
    const found =
      reach.find((n) => n.name.toLowerCase() === name.toLowerCase()) ??
      callerCanvasNodeByName(request, deps, name)
    if (!found) throw new Error(`'${name}' not found`)
    return found
  }
  const a = resolve(fromName)
  const b = resolve(toName)
  deps.store.connectAcross(a.id, b.id)
  return `Connected "${a.name}" and "${b.name}"`
}

/**
 * Why a card just asked to start did not, in the card's own words: null when it
 * started, or when nothing on it says why (then the old answers stand).
 */
function startFailure(deps: SocketServerDeps, id: string, started: unknown): LaunchFailure | null {
  if (started !== false) return null
  return deps.agents.lookup(id)?.failure ?? null
}

const TRUST_USAGE = 'Usage: cookrew trust "Agent"  (trust that card\'s folder for Claude, home folder included)'

/**
 * The caller of `cookrew trust`: a person at a pane of this app. The rule
 * `cookrew login` keeps (loginPaneOf, agentMidTurn, driven): an agent whose
 * card names this command must not answer the question meant for the person.
 */
function trustPaneOf(request: CliRequest, deps: SocketServerDeps): TerminalNodeData {
  const refuse = (why: string): Error => new Error(`refused: trusting a folder for Claude is the person's answer — ${why.replace('readable ', '')}`)
  const elsewhere = 'Run it in a Shell card (cookrew recruit --preset Shell), or press Trust this folder on the card'
  if (!request.terminalId && typeof request.flags.as !== 'string') throw refuse(`this shell is not a Cookrew terminal. ${elsewhere}`)
  const pane = ownerPaneOf(request, deps, refuse)
  if (isServedPane(pane)) throw refuse('never from a served session')
  if (agentMidTurn(pane.id, deps)) throw refuse(`the agent here is mid-turn. ${elsewhere}`)
  if (paneInputs.driven(pane.id)) throw refuse(`typed here by something other than a keyboard. ${elsewhere}`)
  return pane
}

/**
 * `cookrew trust "Agent"`: the person's answer to Claude's "Is this a project you
 * trust?" for the folder a card works in. Cookrew answers it alone only for a
 * workspace's own folder, never for a home folder or anything above it
 * (claude-card-prep.ts); such a card says so and names this command. The answer
 * lands in the owner's ~/.claude.json, so only a person at an owner pane gives it.
 */
export async function cmdTrust(request: CliRequest, deps: SocketServerDeps): Promise<string> {
  const [name] = request.args
  if (!name) throw new Error(TRUST_USAGE)
  const me = trustPaneOf(request, deps)
  const wanted = name.toLowerCase()
  const target =
    connectedOf(deps.store, me.id).find((h) => h.node.kind === 'terminal' && h.node.name.toLowerCase() === wanted)?.node ??
    callerCanvasNodeByName(request, deps, name, 'terminal')
  if (!target) throw new Error(`Agent '${name}' not found in your workspace or among your connections. Run 'cookrew list --workspace'.`)
  if (!deps.trustCardFolder) throw new Error("This build cannot answer Claude's trust question.")
  const result = deps.trustCardFolder(target.id)
  if (result.outcome === 'skipped-unreadable' || result.outcome === 'failed') {
    throw new Error(
      `Claude's config (~/.claude.json) could not be ${result.outcome === 'failed' ? 'written' : 'read'}, so nothing was trusted. Answer Claude in the card's terminal instead.`
    )
  }
  const lines = [`Claude trusts ${result.dir} now, for every card that starts there (kept in ~/.claude.json).`]
  lines.push(
    result.failure
      ? `"${target.name}" still cannot start: ${result.failure.why} ${result.failure.fix}`
      : `"${target.name}" starts on the next send: cookrew ask "${target.name}" "…"`
  )
  return lines.join('\n')
}

const RECRUIT_USAGE =
  'Usage: cookrew recruit ["Name"] [--prompt "task" | --prompt - <<\'EOF\'] [--preset P] [--role R] [--dir PATH] [--on MACHINE|here|auto]\n' +
  '  With --prompt and no name, the agent is named from its prompt (Sous), the way /rename titles a chat.\n' +
  '  It is made on this machine while it is idle, and on another idle machine of your account when it is busy (cookrew fleet);\n' +
  '  --on names the machine, and --on here keeps it on this one.'

/**
 * `cookrew recruit` (owner, 2026-11-01): ANY agent may make a teammate in its
 * own workspace, wired to it — the Orch alone may also place one in another
 * workspace, or grow its workspace by a directory. `--prompt` is the new
 * agent's first prompt: it goes in through the dispatch engine (the verified
 * path Sous's recruit uses, recruit-delivery.ts) and, with no name given,
 * names the card — Sous's pick, else a stand-in read off the words. The answer
 * comes back once both have settled, so the name it prints is the one to ask.
 */
export async function cmdRecruit(request: CliRequest, deps: SocketServerDeps): Promise<string> {
  if (request.flags.help) return RECRUIT_USAGE
  const me = self(request, deps)
  const [nameArg] = request.args
  const chosen = nameArg === undefined ? '' : cleanAgentName(nameArg)
  if (nameArg !== undefined && chosen === '') throw new Error(`That is not a name. ${RECRUIT_USAGE}`)
  const promptFlag = request.flags.prompt
  const prompt = typeof promptFlag === 'string' ? promptFlag.trim() : ''
  if (promptFlag !== undefined && prompt === '') throw new Error(`--prompt needs the task in quotes. ${RECRUIT_USAGE}`)
  if (prompt && !deps.dispatch) throw new Error('This build cannot hand a recruit its prompt (no dispatch engine).')
  const presetName = String(request.flags.preset ?? 'Claude Code')
  const preset = PRESETS.find((p) => p.name.toLowerCase() === presetName.toLowerCase())
  if (!preset) {
    throw new Error(`Unknown preset '${presetName}'. Run 'cookrew preset list'.`)
  }
  const command = request.flags.command ? String(request.flags.command) : preset.command
  // A bare shell takes no first prompt: typed into zsh, the words would run as a command.
  if (prompt && !command.trim()) throw new Error(`The ${preset.name} preset is a bare shell; it takes no --prompt.`)
  const dirFlag = request.flags.dir ? String(request.flags.dir) : null
  const cwd = dirFlag ?? me.cwd
  // WHERE IT IS MADE (fleet-schedule/schedule.ts): this machine while it is idle, another idle machine
  // of the account when it is busy, or the one --on names. A folder, a command or a role given here is
  // this machine's own, so an agent asked for with one stays here.
  const on = onFlagOf(request)
  let placedHere: { route: string | null; why: string; news: boolean } | null = null
  if (deps.fleet && !deps.isServed(me.id)) {
    const localOnly = dirFlag
      ? '--dir names a folder of this machine'
      : request.flags.command
        ? '--command is a line of this machine'
        : request.flags.role
          ? '--role is a role saved on this machine'
          : !command.trim()
            ? 'A bare shell is this machine’s own'
            : null
    const caller = fleetCaller(request, deps)
    const placed = await deps.fleet.placeRecruit({ on, localOnly, caller })
    if (placed.where === 'there') {
      return deps.fleet.recruitThere({
        machine: placed.machine,
        route: placed.route,
        why: placed.why,
        name: chosen || (prompt ? nameFromPrompt(prompt) : preset.name),
        autoName: chosen === '' && prompt !== '',
        preset: preset.name,
        prompt,
        caller
      })
    }
    placedHere = placed
  } else if (on !== undefined && !ON_HERE.includes(on.trim().toLowerCase()) && !ON_AUTO.includes(on.trim().toLowerCase())) {
    throw new Error('This build cannot place an agent on another machine. Nothing was created.')
  }
  // Layer 2 (cross-workspace-orch-fix-dec): --dir routes to the workspace
  // OWNING that directory; an unowned dir is auto-added to the orch home.
  // Never silently spawn with a cwd outside the owning workspace.
  const home = deps.store.workspaceOfNode(me.id) ?? deps.store.activeMeta()
  const plan = planRecruitTarget(
    deps.listWorkspaces().workspaces.map((w) => ({ id: w.id, dirs: w.dirs })),
    home.id,
    dirFlag
  )
  if (!me.orch && (plan.workspaceId !== home.id || plan.autoAddDir)) {
    throw new Error(
      `${dirFlag} is not a directory of your workspace ("${home.name}"). Only the Orch recruits elsewhere or adds a directory; ` +
        'leave out --dir to recruit beside you. Nothing was created.'
    )
  }
  // A name the caller chose is the address it will ask by: refused when taken,
  // never quietly suffixed into one it does not know (agent-rename.ts).
  if (chosen && deps.store.workspaceState(plan.workspaceId).nodes.some((n) => n.name.trim().toLowerCase() === chosen.toLowerCase())) {
    throw new Error(`"${chosen}" is already a card in this workspace. Pick another name, or leave it out and give --prompt. Nothing was created.`)
  }
  if (plan.autoAddDir) deps.addWorkspaceDir(home.id, plan.autoAddDir)
  const siblings = connectedOf(deps.store, me.id).filter((h) => h.node.kind === 'terminal').length
  const standIn = chosen || (prompt ? nameFromPrompt(prompt) : preset.name)
  const terminal: TerminalNodeData = {
    kind: 'terminal',
    id: randomUUID(),
    name: standIn,
    preset: preset.name,
    command,
    cwd,
    orch: false,
    role: request.flags.role ? String(request.flags.role) : null,
    // Who may dismiss it besides the Orch (cmdDismiss). Set here alone: not patchable.
    recruitedBy: me.id,
    // The prompt is the card's BRIEF (display only, never typed on a respawn;
    // recruit-node.ts) — it goes in once, through the dispatch below.
    ...(prompt ? { brief: prompt } : {}),
    // The pool's egress (fleet-schedule/pool.ts): its model calls leave through the machine the owner named.
    ...(placedHere?.route ? { route: placedHere.route } : {}),
    position: {
      x: me.position.x + (siblings + 1) * (DEFAULT_TERMINAL_SIZE.width + 60),
      y: me.position.y + 120
    },
    size: DEFAULT_TERMINAL_SIZE
  }
  const added = deps.store.withOpContext({ actor: me.orch ? 'orch' : 'agent', via: 'recruit' }, () => {
    const node = deps.store.addNodeToWorkspace(plan.workspaceId, terminal) as TerminalNodeData
    deps.store.connectAcross(me.id, node.id)
    return node
  })
  const started = deps.spawnTerminal(added)
  const wsName = (id: string): string =>
    deps.listWorkspaces().workspaces.find((w) => w.id === id)?.name ?? id
  // A card that cannot start gets no brief: it would wait for a prompt that never
  // comes and give up a minute later, saying nothing. Said now, and the card stays.
  const failure = startFailure(deps, added.id, started)
  if (failure) {
    throw new Error(
      `Recruited "${added.name}" (${preset.name}) into workspace "${wsName(plan.workspaceId)}", but it cannot start: ` +
        `${failure.why} ${failure.fix}` +
        (prompt ? ` Its brief was not sent: once it can start, send it with cookrew ask "${added.name}" "…"` : '')
    )
  }
  // A command chosen by the caller runs with no keyboard anywhere near it.
  if (request.flags.command) paneInputs.noteDriven(added.id)

  // Named and briefed side by side: the name needs no running agent, and the
  // brief waits for the harness's prompt anyway.
  const [named, delivered] = await Promise.all([
    prompt && !chosen && deps.autoNameTerminal
      ? deps.autoNameTerminal(added.id, added.name, prompt).catch(() => null)
      : Promise.resolve(null),
    prompt && deps.dispatch
      ? deliverToRecruit(
          deps.dispatch,
          { nodeId: added.id, sentence: signPrompt(me.name, prompt), originId: me.id },
          { ...deps.recruitTiming, ...(deps.recruitWitness ? { witness: deps.recruitWitness } : {}) }
        ).then(
          ({ dispatchId, evidence }) => ({ ok: true as const, dispatchId, evidence }),
          (error: unknown) => ({ ok: false as const, error: error instanceof Error ? error.message : String(error) })
        )
      : Promise.resolve(null)
  ])
  const name = named?.ok ? named.name : added.name

  const lines = [`Recruited "${name}" (${preset.name}) into workspace "${wsName(plan.workspaceId)}", wired to you`]
  // Said only when the pool had something to say: an idle machine keeping its own recruit is no news.
  if (placedHere?.news) lines.push(`Made on this machine: ${placedHere.why}`)
  if (placedHere?.route) lines.push(`Models: ${placedHere.route} (the egress)`)
  if (named?.ok && named.changed) lines.push(`Named from its prompt by Sous (stand-in was "${added.name}")`)
  if (plan.autoAddDir) {
    lines.push(`Added ${plan.autoAddDir} to workspace "${home.name}" (no workspace owned it)`)
  }
  // Layer 4 guard: never let a recruit land somewhere else silently. Measured
  // against the ORCH's own workspace — it is the one being surprised.
  if (plan.workspaceId !== (deps.store.ownerOf(me.id) ?? deps.store.focusedId)) {
    lines.push(
      `⚠ "${name}" lives in workspace "${wsName(plan.workspaceId)}", not the active one — switch with: cookrew workspace switch "${wsName(plan.workspaceId)}"`
    )
  }
  if (delivered?.ok) {
    lines.push(`Prompt delivered (dispatch ${delivered.dispatchId}${EVIDENCE_WORDS[delivered.evidence ?? 'record']}). Follow it: cookrew status "${name}"`)
  }
  if (delivered && !delivered.ok) {
    // The card exists either way; say so, and fail, so a script does not
    // carry on as if the work had started. An unconfirmed brief may still be
    // in the box, so the remedy is to look before sending a second copy.
    lines.push(
      `⚠ Card created, brief NOT confirmed: ${delivered.error}. Until it is, the prompt did not reach "${name}" — ` +
        `look first (cookrew check "${name}"), then send it again: cookrew ask "${name}" "…"`
    )
    throw new Error(lines.join('\n'))
  }
  return lines.join('\n')
}

/** How `cookrew recruit` names the evidence a brief landed on. */
const EVIDENCE_WORDS: Record<RecruitEvidence | 'record', string> = {
  turn: ', its turn started',
  composer: ', seen on its screen',
  record: ''
}

const RENAME_KINDS: Record<string, ReachKind> = { agent: 'terminal', terminal: 'terminal', note: 'note', browser: 'browser' }
const KIND_WORD: Record<ReachKind, string> = { terminal: 'agent', note: 'note', browser: 'browser' }

/**
 * The card `cookrew rename "Card" "New"` may rename (owner, 2026-11-02): you,
 * or any agent, note or browser the ask-anyone rule reaches (ask-reach.ts) —
 * what you are wired to, wherever it lives, then every card on your own
 * canvas. A served caller is held to its wires. Unlike an inquiry a rename
 * lays no cable: it is an edit, not a conversation. Cards of different kinds
 * wearing the name are refused; --kind picks one.
 */
function renameTarget(request: CliRequest, deps: SocketServerDeps, me: TerminalNodeData, name: string): CanvasNode {
  const flag = request.flags.kind
  const only = typeof flag === 'string' ? RENAME_KINDS[flag.trim().toLowerCase()] : undefined
  if (flag !== undefined && only === undefined) throw new Error('--kind is one of: agent, note, browser')
  const wanted = name.trim().toLowerCase()
  if ((only === undefined || only === 'terminal') && me.name.trim().toLowerCase() === wanted) return me
  const named = (node: CanvasNode): boolean =>
    node.id !== me.id &&
    (node.kind === 'terminal' || node.kind === 'note' || node.kind === 'browser') &&
    (only === undefined || node.kind === only) &&
    node.name.trim().toLowerCase() === wanted
  const canvas = ownCanvas(deps, me.id)
  const sources = [connectedOf(deps.store, me.id).map((hit) => hit.node), canvas?.nodes ?? []]
  for (const nodes of sources) {
    const hits = nodes.filter(named)
    const kinds = [...new Set(hits.map((h) => KIND_WORD[h.kind as ReachKind]))]
    // Two of one kind (wired agents in two workspaces) resolve as ask does:
    // the first wins. Only kinds --kind can tell apart are refused.
    if (kinds.length === 1) return hits[0]
    if (kinds.length > 1) {
      throw new Error(
        `${hits.length} cards are called '${name}' (${kinds.join(', ')}). ` +
          `Pick one with --kind ${kinds.join('|')}.`
      )
    }
  }
  throw new Error(
    `'${name}' is not you or a card ${canvas ? 'in your workspace or ' : ''}wired to you. ` +
      `Rename yourself with: cookrew rename "New name". Run 'cookrew list --workspace'.`
  )
}

/**
 * `cookrew rename ["Card"] "New name"` (owner, 2026-11-01; any card of the
 * workspace 2026-11-02): one argument renames the caller, the way /rename
 * names the chat it is typed in. For an agent herdr's pane title, tab and
 * agent name follow. A name another card of the workspace wears is refused,
 * not suffixed: a name is the address `cookrew ask` resolves.
 */
export function cmdRename(request: CliRequest, deps: SocketServerDeps): string {
  const usage = 'Usage: cookrew rename "New name"  |  cookrew rename "Card" "New name" [--kind agent|note|browser]'
  if (request.flags.help) return usage
  if (!deps.renameCard) throw new Error('This build cannot rename a card.')
  const me = self(request, deps)
  const [first, second] = request.args
  if (first === undefined || request.args.length > 2) throw new Error(usage)
  const target = second === undefined ? me : renameTarget(request, deps, me, first)
  // The Orch is the workspace's door: its name is how the team and served
  // callers reach it, so only it — or the owner, in the card menu — renames it.
  if (target.kind === 'terminal' && (target as TerminalNodeData).orch && target.id !== me.id) {
    throw new Error(`"${target.name}" is the Orch. Only it, or the owner from the card menu, can rename it.`)
  }
  const by = `"${me.name}" (${me.orch ? 'orch' : 'agent'}, cookrew rename)`
  const done = deps.store.withOpContext({ actor: me.orch ? 'orch' : 'agent', via: 'rename' }, () =>
    deps.renameCard!(target.id, second ?? first, 'refuse', by)
  )
  if (!done.ok) throw new Error(done.error)
  if (!done.changed) return `"${done.name}" is already called that.`
  return `Renamed "${target.name}" → "${done.name}"`
}

function cmdFork(request: CliRequest, deps: SocketServerDeps): string {
  requireOrch(request, deps)
  const [name] = request.args
  if (!name) throw new Error('Usage: cookrew fork "Agent" [--turn N]')
  const target = findConnected(request, deps, name, 'terminal') as TerminalNodeData
  const turnIndex = request.flags.turn ? parseInt(String(request.flags.turn), 10) : undefined
  if (request.flags.turn !== undefined && Number.isNaN(turnIndex)) {
    throw new Error('--turn must be a turn number (see the card pager or omit for the latest turn)')
  }
  const me = self(request, deps)
  const fork = deps.store.withOpContext({ actor: 'orch', via: 'fork' }, () => {
    const forked = deps.forkTerminal(target.id, turnIndex)
    deps.store.connectAcross(me.id, forked.id)
    return forked
  })
  return `Forked "${target.name}" at turn ${fork.forkOf?.turnIndex} → "${fork.name}" (context is being replayed to it now)`
}

/**
 * Promote one terminal to ORCH — the workspace's door.
 *
 * Exactly one per workspace: the orch is what a served crew exposes and what
 * routing resolves to, so promoting demotes whoever held it. Without this the
 * flag could only be set at creation, which made "make X the orch" impossible
 * without destroying and recreating the card (and its session with it).
 */
export function cmdOrch(request: CliRequest, deps: SocketServerDeps): string {
  const name = request.args[0]
  if (!name) throw new Error('Usage: cookrew orch "Agent"')
  const node = callerCanvasNodeByName(request, deps, name, 'terminal')
  if (!node) throw new Error(`No terminal named '${name}' on the canvas`)
  const workspaceId = deps.store.ownerOf(node.id) ?? deps.store.focusedId
  const demoted: string[] = []
  for (const other of deps.store.workspaceState(workspaceId).nodes) {
    if (other.kind !== 'terminal' || other.id === node.id) continue
    if ((other as TerminalNodeData).orch) {
      deps.store.updateNodeUnsafe(other.id, { orch: false })
      demoted.push(other.name)
    }
  }
  deps.store.updateNodeUnsafe(node.id, { orch: true })
  return demoted.length > 0
    ? `"${name}" is now the orch (was ${demoted.map((d) => `"${d}"`).join(', ')})`
    : `"${name}" is now the orch`
}

/**
 * `cookrew close "Card"`: close a card that is not an agent — a browser, a screen, a note —
 * as its × on screen does. The card is looked for among what is wired to the caller first,
 * then in the caller's workspace. An agent is never closed this way (its process would have
 * to end first): `cookrew dismiss` is for agents. A served caller closes only what is wired
 * to it, never the owner's other cards.
 */
export async function cmdClose(request: CliRequest, deps: SocketServerDeps, only?: 'browser'): Promise<string> {
  const name = request.args[0]
  const usage = only === 'browser' ? 'Usage: cookrew browser close "Browser"' : 'Usage: cookrew close "Card"'
  if (!name || !name.trim()) throw new Error(usage)
  const me = self(request, deps)
  const wanted = name.trim().toLowerCase()
  const wired = connectedOf(deps.store, me.id).map((h) => h.node).find((n) => n.name.toLowerCase() === wanted && (!only || n.kind === only))
  const card = wired ?? (deps.isServed(me.id) ? undefined : callerCanvasNodeByName(request, deps, name.trim(), only))
  if (!card) {
    const what = only === 'browser' ? 'browser card' : 'card'
    throw new Error(`No ${what} named "${name}" ${deps.isServed(me.id) ? 'wired to you' : 'in your workspace'}.`)
  }
  if (card.id === me.id) throw new Error('A card cannot close itself.')
  if (card.kind === 'terminal') {
    throw new Error(`"${card.name}" is an agent: an agent is taken away with cookrew dismiss "${card.name}".`)
  }
  const actor = agentActorOf(request, me)
  if (deps.closeCard) {
    const closed = await deps.closeCard(card.id, actor)
    if (!closed.ok) throw new Error(`"${card.name}" did not close: ${closed.error}`)
  } else {
    asActor(deps, actor, () => deps.store.removeNodeAcross(card.id))
  }
  return `Closed "${card.name}"`
}

/**
 * `cookrew dismiss`: the Orch, or the card that recruited this one. A caller
 * that made a teammate with `cookrew recruit` can take it away again; anyone
 * else's card stays the Orch's to remove.
 */
export async function cmdDismiss(request: CliRequest, deps: SocketServerDeps): Promise<string> {
  const me = self(request, deps)
  const target = findConnected(request, deps, request.args[0], 'terminal') as TerminalNodeData
  if (!me.orch && target.recruitedBy !== me.id) {
    throw new Error(`Only the Orch, or the card that recruited "${target.name}", may dismiss it.`)
  }
  const closed = await deps.dismissTerminal(target.id, me.orch ? 'orch' : 'agent')
  // The card stays, as the only handle on what is still running.
  if (!closed.ok) throw new Error(`"${target.name}" did not stop: ${closed.error}`)
  return `Dismissed "${target.name}"`
}

async function cmdVoice(request: CliRequest, deps: SocketServerDeps): Promise<string> {
  const [sub, ...rest] = request.args
  switch (sub) {
    case 'on':
      deps.voice.setEnabled(true)
      return 'Voice replies on — agents will speak when an ask completes.'
    case 'off':
      deps.voice.setEnabled(false)
      return 'Voice replies off'
    case 'status':
    case undefined:
      return deps.voice.status()
    case 'list':
      return deps.voice.listVoices()
    case 'set':
      if (!rest[0]) throw new Error('Usage: cookrew voice set "Voice Name" (see `cookrew voice list`)')
      deps.voice.setVoice(rest[0])
      return `Voice set to "${rest[0]}"`
    case 'rate': {
      const rate = parseInt(rest[0] ?? '', 10)
      if (Number.isNaN(rate)) throw new Error('Usage: cookrew voice rate 200')
      deps.voice.setRate(rate)
      return `Voice rate set to ${rate} wpm`
    }
    case 'say':
      if (!rest[0]) throw new Error('Usage: cookrew voice say "text"')
      await deps.voice.speak(rest.join(' '))
      return 'OK'
    default:
      throw new Error('Usage: cookrew voice on|off|status|list|set|rate|say')
  }
}

/**
 * The mic-less door: the same controller the ⌘-hold, the phone and the
 * speaker reach, driven by a typed sentence. The answer is the controller's
 * own JSON so a driver can assert on the intent and the spoken reply.
 */
async function cmdSous(request: CliRequest, deps: SocketServerDeps): Promise<string> {
  const text = request.args.join(' ').trim()
  if (!text) {
    throw new Error('Usage: cookrew sous "what you would say" [--surface canvas|zoom|phone|home|cli]')
  }
  const surface = String(request.flags.surface ?? 'cli')
  if (!SOUS_SURFACES.has(surface)) {
    throw new Error(`Unknown surface '${surface}'. One of: ${[...SOUS_SURFACES].join(', ')}`)
  }
  const focusedAgentId = request.flags.focused ? String(request.flags.focused) : null
  const result = await deps.sous.handle({ text, surface: surface as SousSurface, callerId: 'cli', focusedAgentId })
  return JSON.stringify(result)
}

const SOUS_SURFACES: ReadonlySet<string> = new Set(['canvas', 'zoom', 'phone', 'home', 'cli'])

/** The one method of the controller a door needs; tests fake it in one line. */
export interface SousDoor {
  handle: (input: SousCommandInput) => Promise<SousCommandResult>
  /** The box's commit of a shown decision (R3); optional for a door with no decide step. */
  commit?: (token: string, choice?: { target?: string }, caller?: { surface: SousSurface; callerId?: string }) => Promise<SousCommandResult>
  /** The box closed with the decision uncommitted: drop the token. */
  cancel?: (token: string, caller?: { surface: SousSurface; callerId?: string }) => boolean
}

export async function cmdWorkspace(request: CliRequest, deps: SocketServerDeps): Promise<string> {
  const [sub, name] = request.args
  if (sub === 'list' || sub === undefined) {
    const { workspaces, activeId } = deps.listWorkspaces()
    return workspaces
      .map((w) => {
        const extra = w.dirs.length > 1 ? ` (+${w.dirs.length - 1} more)` : ''
        return `${w.id === activeId ? '* ' : '  '}${w.icon} ${w.name}  —  ${w.dir}${extra}`
      })
      .join('\n')
  }
  if (sub === 'dir') return cmdWorkspaceDir(request, deps)
  // create/switch/rename/remove restructure the canvas, so gate them behind Orch.
  requireOrch(request, deps)
  switch (sub) {
    case 'create': {
      if (!name) {
        throw new Error('Usage: cookrew workspace create "Name" --dir PATH [--team "Template"]')
      }
      const dir = request.flags.dir ? String(request.flags.dir) : ''
      // The same check as the sheet: refused here in its sentence, and what
      // the sheet would have said first goes under the answer.
      const check = deps.checkWorkspace(name, dir)
      if (!check.ok) throw new Error(check.reason)
      if (request.flags.team) {
        const meta = await deps.createWorkspaceFromTeam(name, dir, String(request.flags.team))
        return [`Created workspace "${meta.name}" from team template "${String(request.flags.team)}" (${meta.dir}) and switched to it`, ...check.notes].join('\n')
      }
      const meta = deps.createWorkspace(name, dir)
      return [`Created and switched to workspace "${meta.name}" (${meta.dir})`, ...check.notes].join('\n')
    }
    case 'switch': {
      if (!name) throw new Error('Usage: cookrew workspace switch "Name"')
      const meta = deps.switchWorkspace(name)
      return `Switched to workspace "${meta.name}"`
    }
    case 'rename': {
      const [, first, second] = request.args
      if (!first || request.args.length > 3) {
        throw new Error('Usage: cookrew workspace rename "New name"  |  cookrew workspace rename "Name" "New name"')
      }
      // One name renames the caller's own workspace, never whichever is on screen.
      const { workspaces } = deps.listWorkspaces()
      const wanted = second === undefined ? callerWorkspaceId(request, deps) : first
      const was =
        workspaces.find((w) => w.id === wanted) ?? workspaces.find((w) => w.name.toLowerCase() === wanted.toLowerCase())
      if (!was) throw new Error(`Workspace '${wanted}' not found`)
      const meta = deps.store.withOpContext({ actor: 'orch', via: 'rename' }, () =>
        deps.renameWorkspace(was.id, second ?? first)
      )
      return `Renamed workspace "${was.name}" → "${meta.name}"`
    }
    case 'remove': {
      if (!name) throw new Error('Usage: cookrew workspace remove "Name" [--remove-worktree]')
      const worktree = request.flags['remove-worktree'] === true
      const plan = await deps.workspaceRemovePlan(name)
      const list = await deps.removeWorkspace(name, { worktree })
      return [`Removed workspace "${plan.name}".`, ...removeLines(plan, true, worktree), ...(list.notice ? [list.notice] : [])].join('\n')
    }
    default:
      throw new Error('Usage: cookrew workspace list|create|switch|rename|remove|dir ...')
  }
}

/** Directory subcommands operate on the CALLER's workspace. */
function cmdWorkspaceDir(request: CliRequest, deps: SocketServerDeps): string {
  const [, action, dirPath] = request.args
  // An agent enrolling a directory means ITS workspace. Reading this from focus
  // meant a command run in one workspace could silently edit another's dirs the
  // moment a second seat looked elsewhere. A plain shell has no workspace of
  // its own, so it keeps the old behaviour rather than being refused.
  const activeId = tryCallerWorkspaceId(request, deps) ?? deps.listWorkspaces().activeId
  if (action === 'list' || action === undefined) {
    const ws = deps.listWorkspaces().workspaces.find((w) => w.id === activeId)
    return (ws?.dirs ?? [])
      .map((d, i) => `${i === 0 ? '* ' : '  '}${d}`)
      .join('\n')
  }
  requireOrch(request, deps)
  switch (action) {
    case 'add':
      if (!dirPath) throw new Error('Usage: cookrew workspace dir add PATH')
      deps.addWorkspaceDir(activeId, dirPath)
      return `Added directory ${dirPath}`
    case 'remove':
      if (!dirPath) throw new Error('Usage: cookrew workspace dir remove PATH')
      deps.removeWorkspaceDir(activeId, dirPath)
      return `Removed directory ${dirPath}`
    case 'primary':
      if (!dirPath) throw new Error('Usage: cookrew workspace dir primary PATH')
      deps.setPrimaryDir(activeId, dirPath)
      return `Primary directory is now ${dirPath}`
    default:
      throw new Error('Usage: cookrew workspace dir list|add|remove|primary ...')
  }
}

async function cmdTerminalCwd(request: CliRequest, deps: SocketServerDeps): Promise<string> {
  const dir = request.args[1]
  if (!dir) throw new Error('Usage: cookrew terminal cwd PATH')
  const me = self(request, deps)
  await deps.setTerminalCwd(me.id, dir)
  return `Terminal cwd set to ${dir} (respawned, session carried over)`
}

async function cmdGit(request: CliRequest, deps: SocketServerDeps): Promise<string> {
  const me = self(request, deps)
  const info = await deps.gitInfo(me.cwd)
  if (!info.isRepo) return `${me.cwd} is not a git repository`
  const state = [
    info.dirty ? 'dirty' : 'clean',
    info.ahead ? `↑${info.ahead}` : '',
    info.behind ? `↓${info.behind}` : ''
  ]
    .filter(Boolean)
    .join(' ')
  return `${info.branch ?? 'detached'} — ${state}  (${info.root})`
}

/** Address-free local diagnostic. Full reports are available only over an authenticated v2 session. */
export function cmdPathReports(request: CliRequest, deps: SocketServerDeps): string {
  if (request.args.length !== 1 || request.args[0] !== 'reports' || Object.keys(request.flags).length !== 0) {
    throw new Error('Usage: cookrew path reports')
  }
  return JSON.stringify(summarizePathReports((deps.pathReportStore ?? pathReports()).list()))
}

export function cmdMobile(request: CliRequest, deps: SocketServerDeps): string {
  // `flags`, not `args`: the CLI's parseArgv routes every `--token` into flags
  // and leaves args empty, so reading args[0] here meant `cookrew mobile
  // --rotate` exited 0, printed the ordinary URL list, and revoked NOTHING.
  // Silent success on a revocation path is the dangerous shape — an operator
  // burning a leaked token would believe it was dead while it stayed live.
  if (request.flags.rotate === true) {
    deps.rotatePairingToken()
    // AFTER the rotation, so the URL carries the token that now works.
    return renderRotated(deps.mobileEndpoints(), deps.pairingHandout(), deps.signedIn?.())
  }
  const endpoints = deps.mobileEndpoints()
  const tailnetHosts = endpoints
    .filter((endpoint) => endpoint.kind === 'tailscale')
    .map((endpoint) => endpoint.host)
  return renderMobileHelp({
    endpoints,
    pairing: deps.pairingHandout(),
    signedIn: deps.signedIn?.(),
    // `--token` alone or with any value: asking to see the secret is the act.
    showToken: request.flags.token !== undefined && request.flags.token !== false,
    secure: endpoints.some((endpoint) => endpoint.url.startsWith('https')),
    uncovered: deps.uncoveredCertHosts(),
    tailnet: endpoints.some((endpoint) => endpoint.kind === 'tailscale'),
    // Read at print time, not at startup: the user may well fix their bypass
    // list because of this warning, and the next run should stop nagging.
    proxyBypassGaps: tailnetProxyGaps(tailnetHosts, readProxyConfig())
  })
}

function cmdRoutine(request: CliRequest, deps: SocketServerDeps): string {
  requireOrch(request, deps)
  const [sub, name] = request.args
  switch (sub) {
    case 'list': {
      const all = deps.routines.list()
      if (all.length === 0) return "No routines yet. Create one with 'cookrew routine create \"Name\" --command \"...\" --every 30m'."
      return all
        .map((r) => {
          const schedule = r.schedule.type === 'every' ? `every ${Math.round(r.schedule.ms / 60000)}m` : `daily ${r.schedule.time}`
          return `  - "${r.name}" — ${schedule}, ${r.enabled ? 'enabled' : 'paused'}, fired ${r.fireCount}x`
        })
        .join('\n')
    }
    case 'create': {
      if (!name || !request.flags.command) {
        throw new Error('Usage: cookrew routine create "Name" --command "..." --every 30m | --daily 09:00')
      }
      const schedule = request.flags.every
        ? ({ type: 'every', ms: parseInterval(String(request.flags.every)) } as const)
        : request.flags.daily
          ? ({ type: 'daily', time: String(request.flags.daily) } as const)
          : null
      if (!schedule) throw new Error('Pick a schedule: --every 30m or --daily 09:00')
      let terminalId: string | null = null
      if (request.flags.terminal) {
        const target = findConnected(request, deps, String(request.flags.terminal), 'terminal')
        terminalId = target.id
      } else {
        terminalId = self(request, deps).id
      }
      const created = deps.routines.create({
        name,
        command: String(request.flags.command),
        schedule,
        terminalId,
        enabled: !request.flags.disabled
      })
      return `Created routine "${created.name}"`
    }
    case 'delete':
      return `Deleted routine "${deps.routines.remove(name).name}"`
    case 'enable':
      return `Enabled routine "${deps.routines.setEnabled(name, true).name}"`
    case 'disable':
      return `Paused routine "${deps.routines.setEnabled(name, false).name}"`
    case 'run':
      return `Fired routine "${deps.routines.run(name).name}"`
    default:
      throw new Error('Usage: cookrew routine list|create|delete|enable|disable|run ...')
  }
}

async function cmdTeam(request: CliRequest, deps: SocketServerDeps): Promise<string> {
  const [sub, name] = request.args
  switch (sub) {
    case 'list': {
      const all = deps.teamList()
      if (all.length === 0) return "No saved teams yet. Save one with 'cookrew team save [\"Name\"]'."
      return all
        .map(
          (t) =>
            `  - "${t.name}" — ${t.terminalCount} agents / ${t.nodeCount} nodes, saved ${new Date(t.savedAt).toLocaleString()}`
        )
        .join('\n')
    }
    case 'save': {
      requireOrch(request, deps)
      const meta = deps.teamSave(name)
      return `Saved team "${meta.name}" (${meta.terminalCount} agents, ${meta.nodeCount} nodes)`
    }
    case 'fork': {
      // CLI forks the whole live canvas at latest turns; fine-grained
      // selection (per-turn, assembled, roles) lives in the picker UI.
      // A saved team gets nodeIds: [] — "the whole snapshot" — since live
      // canvas ids never match snapshot node ids (BUG 1).
      requireOrch(request, deps)
      const fromSavedTeam = request.flags.from ? String(request.flags.from) : undefined
      const forkFrom = callerWorkspaceId(request, deps)
      const spec: TeamForkSpec = {
        name: request.flags.name ? String(request.flags.name) : undefined,
        // Both halves from the SAME workspace: ids and the canvas they index.
        nodeIds: fromSavedTeam ? [] : deps.store.workspaceState(forkFrom).nodes.map((n) => n.id),
        fromWorkspaceId: fromSavedTeam ? undefined : forkFrom,
        choices: [],
        fromSavedTeam
      }
      const meta = await deps.teamFork(spec)
      return `Forked team into workspace "${meta.name}" and switched to it`
    }
    default:
      throw new Error('Usage: cookrew team save ["Name"] | team list | team fork [--name N] [--from "Saved Team"]')
  }
}

const ROLE_USAGE =
  'Usage: cookrew role list | role show "Role" [--full] | role make "Agent" [--save] | role save --draft - | ' +
  'role give "Role" "Agent" | role take-back "Agent" | role delete "Role" | role save "Agent" "Role" --prompt "..."'

/** A role as `role show` prints it: the prompt, then each skill (its body with --full). */
export function renderRole(detail: RoleDetail, full: boolean): string {
  const { role, skills } = detail
  const head = `${role.name}${role.legacy ? ' · legacy, prompt only' : ''}`
  const lines = [head, ...(role.summary ? [role.summary] : []), '', '## Prompt', role.prompt, '', `## Skills (${skills.length})`]
  for (const s of skills) {
    lines.push(`- ${s.name}: ${s.description}`)
    if (full) lines.push('', s.body.split('\n').map((l) => `    ${l}`).join('\n'), '')
  }
  if (skills.length === 0) lines.push('  (none)')
  return lines.join('\n')
}

const findingsText = (findings: readonly RoleFinding[]): string =>
  findings.map((f) => `  - ${f.where}: looks like ${f.kind}`).join('\n')

export async function cmdRole(request: CliRequest, deps: SocketServerDeps): Promise<string> {
  const [sub, first, second] = request.args
  switch (sub) {
    case 'list': {
      const all = deps.roleList()
      if (all.length === 0) return "No saved roles yet. Make one from an agent's work: cookrew role make \"Agent\""
      return all
        .map((r) => `  - "${r.name}" · ${r.skills?.length ?? 0} skill(s)${r.legacy ? ' · legacy' : ''} — ${(r.summary || r.rolePrompt).slice(0, 80)}`)
        .join('\n')
    }
    case 'show': {
      if (!first) throw new Error('Usage: cookrew role show "Role" [--full]')
      if (!deps.roles) throw new Error('Roles are not available here')
      return renderRole(deps.roles.show(first), request.flags.full === true || request.flags.full === 'true')
    }
    case 'make': {
      if (!first) throw new Error('Usage: cookrew role make "Agent" [--save]')
      if (!deps.roles) throw new Error('Roles are not available here')
      const node = callerCanvasNodeByName(request, deps, first, 'terminal')
      if (!node) throw new Error(`No terminal named '${first}' on the canvas`)
      const { draft, findings } = await deps.roles.distill(node.id)
      const named = request.flags.name ? { ...draft, name: String(request.flags.name) } : draft
      if (request.flags.save !== true && request.flags.save !== 'true') {
        const warn = findings.length > 0 ? `\n# It cannot be saved until these are removed:\n${findingsText(findings).replace(/^/gm, '#')}` : ''
        return `${JSON.stringify(named, null, 2)}${warn}\n# Review and edit it, then: cookrew role save --draft - < draft.json`
      }
      const saved = deps.roles.saveDraft(named)
      if (!saved.ok) throw new Error(`${saved.error}${saved.findings.length ? `\n${findingsText(saved.findings)}` : ''}`)
      return `Saved role "${saved.role.name}" (${saved.role.skills.length} skill(s))${saved.replaced ? ', replacing the one of that name' : ''}`
    }
    case 'give': {
      if (!first || !second) throw new Error('Usage: cookrew role give "Role" "Agent"')
      if (!deps.roles) throw new Error('Roles are not available here')
      const node = callerCanvasNodeByName(request, deps, second, 'terminal')
      if (!node) throw new Error(`No terminal named '${second}' on the canvas`)
      const given = await deps.roles.give(first, node.id)
      return given.pending
        ? `"${second}" is busy: the role "${given.name}" goes in when its turn ends (this session only).`
        : `"${second}" has the role "${given.name}" for this session.`
    }
    case 'take-back': {
      if (!first) throw new Error('Usage: cookrew role take-back "Agent"')
      if (!deps.roles) throw new Error('Roles are not available here')
      const node = callerCanvasNodeByName(request, deps, first, 'terminal')
      if (!node) throw new Error(`No terminal named '${first}' on the canvas`)
      return deps.roles.takeBack(node.id) ? `Took the session role back from "${first}".` : `"${first}" holds no session role.`
    }
    case 'save': {
      if (request.flags.draft !== undefined) {
        if (!deps.roles) throw new Error('Roles are not available here')
        let draft: unknown
        try {
          draft = JSON.parse(String(request.flags.draft).replace(/^#.*$/gm, ''))
        } catch (error) {
          throw new Error(`--draft is not JSON: ${(error as Error).message}`)
        }
        const saved = deps.roles.saveDraft(draft)
        if (!saved.ok) throw new Error(`${saved.error}${saved.findings.length ? `\n${findingsText(saved.findings)}` : ''}`)
        return `Saved role "${saved.role.name}" (${saved.role.skills.length} skill(s))${saved.replaced ? ', replacing the one of that name' : ''}`
      }
      if (!first || !second) {
        throw new Error('Usage: cookrew role save "Agent" "RoleName" --prompt "role instructions" (or make one from its work: cookrew role make "Agent")')
      }
      const node = callerCanvasNodeByName(request, deps, first, 'terminal')
      if (!node) throw new Error(`No terminal named '${first}' on the canvas`)
      const prompt = request.flags.prompt ? String(request.flags.prompt) : ''
      if (!prompt.trim()) {
        throw new Error(`Pass --prompt "...", or make the role from ${first}'s work: cookrew role make "${first}"`)
      }
      const role = deps.roleSave({ nodeId: node.id, name: second, rolePrompt: prompt })
      return `Saved role "${role.name}" (prompt only). A role made from the agent's work also carries skills: cookrew role make "${first}"`
    }
    case 'delete': {
      requireOrch(request, deps)
      if (!first) throw new Error('Usage: cookrew role delete "RoleName"')
      return deps.roleDelete(first)
        ? `Deleted role "${first}"`
        : `No saved role '${first}'`
    }
    default:
      throw new Error(ROLE_USAGE)
  }
}

const TELL_MAX = 4000

/**
 * `cookrew tell <card id> --key <key> "text"`: a job of this machine (a CI watch) has something
 * to say to one agent. By card id only, since a name may have changed; gathered, held while the
 * agent works, capped and never doubled by key (agent-notice.ts). In memory only: a restart
 * drops what still waits, and the answer says so. It speaks as Cookrew, so an
 * agent in a pane, which has its own name, uses `cookrew ask`.
 */
export function cmdTell(request: CliRequest, deps: Pick<SocketServerDeps, 'tellAgent'>): string {
  const [cardId, text] = request.args
  const key = request.flags.key
  if (request.terminalId) throw new Error('cookrew tell is for a job outside any pane; an agent uses cookrew ask.')
  if (!cardId || !text?.trim() || typeof key !== 'string' || !key) throw new Error('Usage: cookrew tell <card id> --key <key> "text"')
  if (!deps.tellAgent) throw new Error('This Cookrew cannot tell an agent anything yet.')
  if (!deps.tellAgent(cardId, key, text.trim().slice(0, TELL_MAX))) throw new Error(`No agent has the card id ${cardId}; nothing was sent.`)
  return 'Posted: it goes in once the agent is at rest. If Cookrew restarts before that, it is lost: send it again.'
}

function cmdPreset(): string {
  return [
    'Available agent presets (use as `--preset "Name"` for `cookrew recruit`):',
    ...PRESETS.map((p) => `  - "${p.name}"`)
  ].join('\n')
}

export const HELP_TEXT = `Cookrew — an open-source spatial workspace for AI agents.

Usage (\`crew\` is the short name: \`crew list\` = \`cookrew list\`):
  (flags go anywhere; --new --no-wait --report --all --canvas --help --rotate --disabled never take a value)
  cookrew list                                  List connected agents, notes, and browsers
  cookrew list --workspace [<name>]             Every card in your workspace (or the one named)
  cookrew ask "Agent" "prompt"                  Send a prompt to any agent in your workspace, wait for the reply
                                                (asking, checking, reading a note or driving a browser by name
                                                wires you to it if you were not already)
  cookrew ask "Agent" --raw "bytes"             Send raw input (\\n or \\r Enter, \\t Tab, \\e ESC, \\xNN byte)
  cookrew check "Agent"                         Read the agent's screen; of one asleep, its last reply (starts nothing)
  cookrew ask "Agent" "prompt" --no-wait        Dispatch without blocking; prints a dispatchId
      --report                                  and one message to you when it ends, with the start of the reply: end
                                                your turn meanwhile, do not poll (needs --no-wait)
  cookrew ask "Agent" - <<'EOF'                 A lone - reads the brief from stdin, byte for byte: the shell
    brief with \`backticks\`, $(…), $VARS, !      runs nothing inside a QUOTED heredoc. Prefer it for any brief
  EOF                                           with code in it (--no-wait may sit anywhere)
  cookrew dispatch <dispatchId>                 What became of THAT dispatch (id-correlated)
  cookrew tell <card id> --key <key> "text"     For a job outside any pane: one message to that agent, once it is at rest
                                                (kept in memory: a restart of Cookrew before that drops it)
  cookrew status ["Agent"]                      Busy/idle from the TURN TRACKER, not herdr:
                                                thinking | waiting (blocked on you) | replied
                                                (turn ENDED, needs a fresh dispatch) | idle
  cookrew note create ["content"] [--new]       Create a connected note on the canvas (a first line naming
                                                a note already there wires you to it instead; --new forces a second)
  cookrew note read "Name" [offset] [limit]     Read a note with line numbers (a bare note "Name" reads it too)
  cookrew note write "Name" "content"           Replace a note's content ("" clears it)
  cookrew note edit "Name" "old" "new"          Replace a substring within a note
  cookrew note delete "Name"                    Remove a note wired to you (destructive)
  cookrew secret exec <name> -- <command…>      Run a command with the secret as COOKREW_SECRET_<NAME> in its environment
                                                (its children inherit it; nothing is printed — the better of the two paths)
  cookrew secret read <name>                    Print a sealed secret — into the pane and its transcript; prefer exec
  cookrew secret list                           Sealed secret names, never values
                                                (owner panes only; every read is logged)
  cookrew login [username]                      Sign this machine in, in an owner pane: a code to enter at the sign-in page, in any browser
  cookrew login [username] --password           The same at a hidden password prompt, then the second factor (an older registry always asks this way)
  cookrew login --github                        The same with no password: GitHub's device flow, for a machine with no browser
  cookrew logout                                Take this machine off the account, in an owner pane
  cookrew whoami                                The account and device this machine is signed in as
  cookrew browser create URL ["Name"] [--workspace <name>] [--new]
                                                Create a browser card in YOUR workspace
  cookrew browser close "Browser"               Close a browser card, as its × does
  cookrew browser snapshot|click|fill|type|key|navigate|screenshot|evaluate|html|text|info "Browser" ...
  cookrew browser create screen://main|window://App[/Title]|adb://SERIAL|vphone://VM|cam://0 ["Name"]
                                                A USE card: a Mac display or window (?roi=x,y,w,h), a phone, a camera
  cookrew browser sources                       This machine's displays and windows, front to back, as addresses to create
                                                and the account's other computers: a card of one opens that computer's
                                                screen for a person, in the app, with no sign-in; hand it over with handoff
  cookrew browser screenshot \"Card\" [file.jpg]   Save what the card shows; prints its point size
  cookrew browser snapshot \"Card\"               On a Mac screen card: the window's controls with refs (e1, e2…), then a
                                                screenshot. Prefer refs to points: they need no guessing and no pointer
  cookrew browser click|menu \"Card\" e5          Press a control / open its context menu, through accessibility: the
                                                owner's pointer does not move and nothing comes to the front
  cookrew browser fill \"Card\" e3 \"text\"         Set a field's (or a slider's) value; never a password field (use handoff)
  cookrew browser action \"Card\" e5 Increment    Any action the control has (Decrement, Confirm, Cancel, Pick, Raise…);
                                                refs hold until the next snapshot; scroll \"Card\" down [N] e7 scrolls that list
  cookrew browser tap \"Card\" X Y | swipe \"Card\" X1 Y1 X2 Y2 [ms]   Point at a screen (any card)
  cookrew browser key \"Card\" cmd+s              A key or a combo (ctrl+shift+t, alt+left, F5, PageDown); on a Mac, exit 3
                                                when its menu item is disabled: nothing was sent
  cookrew browser type|scroll|status \"Card\" ...   Drive a screen card; take a screenshot first, and again
                                                after a pause: with nobody watching a card takes no frames
                                                and rests after a minute; status says live, why offline, or resting
  cookrew browser handoff "Card" "Sign in to GitHub" [--timeout 900]
                                                A password, a code, a passkey or a CAPTCHA: leave the card on that page and
                                                hand it to the person. They are told on every screen (the HITL bar, a push
                                                that opens the card on their phone) and hand it back; exit 0 done, 3 timeout,
                                                4 declined, 5 cancelled. Never ask for a password in the chat.
  cookrew browser tabs "Browser"                  List the browser's tabs (pages opened by the site land here)
  cookrew browser downloads "Browser"             Files the card saved, newest first: absolute paths to read
  cookrew browser tab-new "Browser" URL           Open a new tab in the browser
  cookrew browser tab-select|tab-close "Browser" N   Switch to / close tab N
  cookrew connect "From" "To"                   (Orch) Wire two nodes together
  cookrew recruit ["Name"] [--prompt "task"] [--preset P] [--role R] [--dir PATH]
                                                Spawn a teammate wired to you, in your workspace (any agent);
                                                --prompt is its first prompt, and with no name it is named
                                                from the prompt (Sous). --dir elsewhere is Orch only;
                                                --prompt - <<'EOF' reads the prompt from stdin, like ask -
  cookrew rename ["Card"] "New name"            Rename yourself, or any agent, note or browser of your
                                                workspace (--kind agent|note|browser when two share a name);
                                                for an agent herdr's pane title, tab and agent name follow
  cookrew dismiss "Name"                        Remove a teammate (the Orch, or the card that recruited it)
  cookrew close "Card"                          Close a card that is not an agent (a browser, a screen, a note)
  cookrew trust "Agent"                         Answer Claude's "trust this folder?" for that card's folder (home too)
  cookrew orch "Name"                           Make this agent the workspace's orch (the door)
  cookrew fork "Agent" [--turn N]               (Orch) Fork a NEW agent from a past turn (original untouched)
  cookrew preset list                           List agent presets
  cookrew voice on|off|status                   Spoken replies when an ask completes (macOS say)
  cookrew voice list | set "Name" | rate 200    Pick the voice that talks back, set speed
  cookrew voice say "text"                      Speak now
  cookrew sous "sentence" [--surface S]        What Sous would do with that sentence, and does it:
                                                switch / ask / create / connect / rename / back (zh or en)
  cookrew path reports                         Read address-free connection diagnostic summaries
  cookrew mobile                               Print (and QR) the phone companion URL — dictation + spoken replies
  cookrew remote status|on|off|stop             This machine's remote control switch, from a shell on it: on asks at
                                                the terminal first and is refused in a Cookrew terminal; stop ends
                                                every remote session
  cookrew ftp                                   This machine's FTP door (FTPS, loopback): address, user, password, a curl line
  cookrew ftp connect <machine>                 A loopback FTP address for another machine of the account, sealed
  cookrew ftp send <file> <machine> [<folder>]  Send a file (a path, or a file artifact's name) there: it is a file artifact there
  cookrew ftp get <machine> <path>              Fetch a file from there into this workspace's artifacts
  cookrew room                                  The shared room of your person's account that is up, if any
  cookrew room new ["Name"] [--prompt "task"]   Start one: a free cloud sandbox, removed after a day; its agent starts on the
                                                task. For what friends must be able to join (a game table seats only the
                                                person on their own computer). The person adds the friends, in Share
  cookrew fleet                                 The machines of your account as one pool: each one's load, and where a new
                                                agent would go now (this machine while it is idle, else another idle one)
  cookrew fleet agents                          Every agent on every machine of your account
  cookrew recruit … --on <machine>|here|auto    Make the agent on that machine (auto, the default: the pool decides)
  cookrew ask "Agent" "prompt" --on <machine>   Ask an agent of another machine, by name or id (a name no workspace
                                                here has is looked for on the other machines too)
  cookrew fleet policy [set <key> <value>]      placement auto|local · busy-agents <n>|auto · busy-cpu <percent> ·
                                                sandbox never|fallback|prefer|only (may a sandbox device take agents)
  cookrew fleet cordon|uncordon <machine>       Keep the pool from placing anything new on a machine; let it again
  cookrew fleet egress <machine> [<model>]|off  One machine every placed agent's model calls leave through
  cookrew artifact tools                        The artifact tools (JSON): what \`cookrew mcp\` serves an agent
  cookrew artifact <tool> '<json>'              Call one: artifact_publish, artifact_read, feedback_list, …
  cookrew mcp                                   This person as an MCP server over stdio (Cookrew adds it to its agents)
  cookrew workspace list                        List workspaces (* = active)
  cookrew workspace create "Name" --dir PATH [--team "Template"]   (Orch) New workspace (optionally from a saved team template) + switch
  cookrew team list                             List saved team templates (name, agents, saved date)
  cookrew workspace switch "Name"               (Orch) Switch workspace — stops the current one's terminals
  cookrew workspace rename ["Name"] "New name"  (Orch) Rename your workspace (or the one named); its folder stays
  cookrew team save ["Name"]                    (Orch) Snapshot the team (nodes, layout, turn histories)
  cookrew team fork [--name N] [--from "Team"]  (Orch) Fork the whole canvas (or a saved team) into a new workspace
  cookrew role make "Agent"                     Distill a role (prompt + skills) from the agent's work; prints a draft
  cookrew role make "Agent" --save              The same, saved at once (refused if it holds a secret)
  cookrew role save --draft - < draft.json      Save a reviewed draft
  cookrew role show "Role" [--full]             A role's prompt and its skills (--full: each SKILL.md body)
  cookrew role give "Role" "Agent"              The agent takes the role on for this session (waits for its turn to end)
  cookrew role take-back "Agent"                End the session role it was given
  cookrew role save "Agent" "RoleName" --prompt "..."   A role written by hand (prompt only)
  cookrew role save "Agent" "RoleName" --prompt - <<'EOF'   The role text from stdin, like ask -
  cookrew role list                             List saved roles
  cookrew role delete "RoleName"                (Orch) Remove a saved role
  cookrew notify "message"                      (Orch) Desktop notification`

/**
 * `cookrew guide "<title>" "<step>" "<step>" …` (guide-book.ts): a walk-through in the
 * person's HITL box, one step at a time with the agent's cursor on it. Returns at once
 * with the guide's id; the person's Next/Done is heard nowhere else (they tell the agent
 * when they are back).
 */
function cmdGuide(request: CliRequest, deps: SocketServerDeps): string {
  if (!deps.guide) throw new Error('This Cookrew cannot raise a guide to the person yet.')
  const me = self(request, deps)
  const [title, ...steps] = request.args
  if (!title || steps.length === 0) throw new Error('Usage: cookrew guide "<title>" "<step>" ["<step>" …]')
  const workspaceId = deps.store.ownerOf(me.id) ?? deps.store.focusedId
  const guide = deps.guide({ agentId: me.id, agentName: me.name, workspaceId, title, steps })
  return `Guide ${guide.id} is in the person's HITL box: ${steps.length} step${steps.length === 1 ? '' : 's'}. They walk it there; nothing else to do.`
}
