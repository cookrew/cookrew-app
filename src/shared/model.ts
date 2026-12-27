// Shared data model between main, renderer and CLI protocol.

import type { SessionRole } from './role'

export interface CanvasPosition {
  x: number
  y: number
}

export interface CanvasSize {
  width: number
  height: number
}

/** Lineage of a terminal forked from another agent's turn. */
export interface ForkOrigin {
  sourceId: string
  sourceName: string
  turnIndex: number
}

/** One reversible step: the session the agent was on before a restore. */
export interface RestorePoint {
  sessionId: string
  /** Epoch ms of the restore. */
  at: number
  /** Checkpoint the agent was rewound TO (for the undo label) — the rewind
   *  TARGET, not a source range. Named `rewoundToIndex` (M9): the old name
   *  `fromIndex` read as "where the rewind came FROM" and invited an
   *  off-by-semantics bug. */
  rewoundToIndex: number
  /** LEGACY persisted name of `rewoundToIndex` (pre-M9 undo stacks) —
   *  read-compat only, new writes never set it. Read via restorePointIndex(). */
  fromIndex?: number
}

/** The rewind target of a restore point, tolerant of pre-M9 persisted stacks. */
export function restorePointIndex(point: RestorePoint): number {
  return point.rewoundToIndex ?? point.fromIndex ?? 0
}

/** What a caller was told, and paid, when a served session was admitted. */
export interface ServedSessionFacts {
  /** The door's public origin and slug — the address, never a credential. */
  origin: string
  slug: string
  /** Epoch ms the session was admitted. */
  openedAt: number
  /**
   * What was paid, verbatim from the quote the caller approved. Absent on a
   * free door — and absent is not zero: "free" and "nothing yet" are
   * different statements, and only one of them is true here.
   */
  paid?: { price: string; asset: string; rail: 'x402' | 'stripe' }
  /**
   * The published `@handle/team` name, when the door is reached THROUGH THE
   * RELAY rather than dialled. The record behind the card is read from this
   * name's loopback end; a dialled door's record is read at `origin`.
   */
  door?: string
}

export interface TerminalNodeData {
  kind: 'terminal'
  id: string
  name: string
  preset: string
  command: string
  cwd: string
  orch: boolean
  /** A SAVED role's name (roles.ts), never free text — the pane chrome and team fork read it as one. */
  role: string | null
  /**
   * A role given to this session only (role-give.ts): the DASHED badge. Set by
   * main alone (not patchable); gone when the session ends or Cookrew restarts.
   * `pending` while it waits for the agent's turn to end.
   */
  sessionRole?: SessionRole
  /**
   * THE BRIEF THIS CARD WAS RECRUITED FOR (Sous, route program R3): the
   * sentence that was delivered to it once, kept as what the card is about.
   * Display only — nothing types it on a spawn or respawn (recruit-node.ts).
   */
  brief?: string | null
  /**
   * The card whose `cookrew recruit` made this one: it may dismiss it, beside the
   * Orch (socket-server.ts · cmdDismiss). Set by main at recruit, never patchable.
   */
  recruitedBy?: string | null
  /**
   * The room member who made this card from a sandbox room (room/room-make.ts): their user id. Set by main alone,
   * never patchable; every view's agent row says it.
   */
  madeBy?: string | null
  /**
   * Its name was chosen, not guessed (main/agent-rename.ts): set by a rename
   * by hand, `cookrew rename` or the voice, by main alone (not patchable from
   * a renderer or the phone). Sous never names over it.
   */
  nameByHand?: boolean
  /**
   * WHAT THIS CARD WAS ADMITTED WITH — a placed orch card only.
   *
   * A caller pays once, at admission, for a session; after that the product
   * used to say nothing, and closing the card threw the session away in
   * silence. These are the facts they were shown at the gate, kept so the card
   * can state them and so the close prompt can quote a real price rather than
   * re-deriving one (a re-derived price would drift from what was charged).
   *
   * NO CREDENTIAL LIVES HERE. The Bearer and the account key stay in the main
   * process; this is the receipt, not the key.
   */
  servedSession?: ServedSessionFacts | null
  /**
   * The cwd's git state, EMBEDDED by the companion's /api/workspace
   * (mobile-api enrichStateWithGit) so a phone card never asks for it again.
   * Absent on the desktop IPC path, where GitChip still fetches per card;
   * null when the companion looked and found no repo. Perf lane L7: thirty
   * per-card /api/git calls were the whole gap between a 1.9 s and an 8.7 s
   * remote open.
   */
  git?: GitInfo | null
  /**
   * LANES (main/lanes.ts). AUTO-LAND: when this agent's turn ends and its
   * lane is committed and ahead, the app lands it — no prompt, no errand in
   * the conversation. `laneLast` is what the last landing (manual or auto)
   * answered, kept on the node so the card can show a conflict or a failed
   * gate as a state rather than a log line.
   */
  laneAutoLand?: boolean
  laneLast?: LaneOutcome | null
  /** Set when this agent was forked from another agent's turn. */
  forkOf?: ForkOrigin | null
  /**
   * Claude Code session id this terminal is bound to at spawn
   * (--session-id / --resume), so session-file features (native fork)
   * locate the exact session on disk without guessing. Absent for
   * non-Claude presets and terminals from before ids were stored.
   */
  claudeSessionId?: string | null
  /**
   * Codex rollout file this terminal is bound to (~/.codex/sessions/...,
   * absolute path) — the Codex analogue of claudeSessionId, matched by
   * session_meta cwd + spawn-time window (note trace-sourced-context-final).
   */
  codexSessionRef?: string | null
  /**
   * OpenCode session id this terminal is bound to (`opencode --session <id>`),
   * the OpenCode analogue of claudeSessionId. Absent for other harnesses.
   */
  opencodeSessionId?: string | null
  /**
   * Pi session id discovered in this node's exclusive `--session-dir` after
   * Pi persists it, then resumed exactly with `--session <id>`. Absent for
   * other harnesses and for a new session before its first persisted reply.
   */
  piSessionId?: string | null
  /**
   * Antigravity CLI conversation id (a lowercase UUID) this terminal is bound
   * to: the conversation whose presence lock the pane's agy process holds
   * (agy-bind.ts), resumed with `agy --conversation <id>`.
   */
  agySessionId?: string | null
  /**
   * Devin CLI session slug (`wary-seeker`) this terminal is bound to: the
   * session whose lock the pane's Devin worker holds (devin-bind.ts), resumed
   * with `devin -r <slug>`.
   */
  devinSessionId?: string | null
  /**
   * DeepSeek Harness session id (a UUID) this terminal is bound to: the
   * session whose transcript Cookrew's ACP host in the pane holds open
   * (hosted-bind.ts), resumed with `cookrew-acp dsh --resume <id>`.
   */
  dshSessionId?: string | null
  /**
   * Alma thread this terminal is bound to: the thread whose transcript
   * Cookrew's host in the pane holds open (hosted-bind.ts), resumed with
   * `cookrew-acp alma --resume <threadId>`.
   */
  almaThreadId?: string | null
  /**
   * Claude session lineage: prior claudeSessionIds this node ran on, oldest
   * first (a /clear, restore, undo, or re-resolve each append one). The
   * checkpoint rail UNIONS across it so pre-clear endpoints stay visible and
   * rewind can reach into earlier session files. Capped; persisted with the
   * workspace.
   */
  sessionLineage?: string[]
  /** Undo stack for endpoint restore: prior sessions, newest first. */
  restoreStack?: RestorePoint[]
  /**
   * Context preamble a copy could not deliver at creation time because its
   * workspace was inactive (PTYs boot on activation). The switch boot
   * injects it once the terminal is live, then clears it. Absent otherwise.
   */
  pendingInject?: string | null
  /**
   * The card's model route (route program, shared/route.ts): 'direct', or a
   * Magpie model/group id. Absent = the fleet default at spawn time.
   */
  route?: string
  /** What the running process was actually handed at its last spawn; null before one. */
  routeEffective?: string | null
  position: CanvasPosition
  size: CanvasSize
}

export interface NoteNodeData {
  kind: 'note'
  id: string
  /** Slug name derived from first line unless customName is set. */
  name: string
  customName: string | null
  /** Markdown body. Persisted as a real .md file on disk. */
  content: string
  /**
   * ON THE WIRE ONLY, and only when `content` is a HEAD of the body: the whole
   * length. A workspace switch sends the canvas light first so it can be drawn
   * (wire-canvas.ts) and whole a beat later; while a note is only half here it
   * must not be written over, and `noteIsWhole` is how anything asks.
   */
  contentBytes?: number
  /** ON THE WIRE ONLY, beside `contentBytes`: which body this is, for a client that reads bodies apart (main/canvas-light.ts). */
  contentTag?: string
  locked: boolean
  /**
   * Who last wrote these words through a room (main/room/room-cards.ts): the
   * member's or the owner's username. Absent: written on this machine itself.
   */
  author?: string
  /** Shown in the Agents view's right rail, beside the crew. */
  pinned?: boolean
  position: CanvasPosition
  size: CanvasSize
}

export interface BrowserTab {
  id: string
  url: string
  /** Last page title reported by the webview; empty until first load. */
  title: string
}

export interface BrowserNodeData {
  kind: 'browser'
  id: string
  name: string
  /** URL of the active tab (kept in sync for cards, `cookrew list`, older readers). */
  url: string
  /** Tab group; absent on workspaces saved before tabs existed — normalize via browserTabs(). */
  tabs?: BrowserTab[]
  activeTabId?: string
  /**
   * The account that made this card (its username), written once when it is
   * added. Absent: made before this was kept, which is this machine's account.
   * A room's member may operate a card only as its creator or by the creator's
   * grant (main/room/room-grants.ts).
   */
  createdBy?: string
  /** Shown in the Agents view's right rail (the workspace's TODO board, note.cookrew.dev). */
  pinned?: boolean
  /**
   * Show this card as the Mac's own Chrome (the live cast) on the phone, never in
   * the phone's web view (owner 12-11, 云窗). Set with `cookrew browser cast <card>
   * on|off` or the phone card sheet. No cookie difference from an ordinary card.
   */
  castOnly?: boolean
  /**
   * A FILE ARTIFACT (main/file-artifacts.ts): this card IS one file — an APK,
   * a model, a dataset — kept in this machine's file store and named by its
   * hash. Its tab is that file's file:// address; no engine loads it as a page.
   */
  file?: FileFacts
  /**
   * An artifact with versions (main/artifact-book.ts): this card shows version
   * `version` of artifact `id` (the newest, unless the person went back to an
   * older one to read it). Absent on a card no agent published.
   */
  artifact?: {
    readonly id: string
    readonly version: number
    /**
     * Who it came from when not this machine's own agents: an outside harness through the person's MCP
     * endpoint ('remote'), or an agent a room member made ('member'). Kept once set. Its page runs with the
     * network off wherever it is shown (native/app/file_view.go · withNetworkOff).
     */
    readonly from?: 'remote' | 'member'
    /**
     * The game table this version's page names, when it is a ticket (main/ticket-opens.ts): the card shows
     * that table. Read by the computer that holds the file; every device checks the address again.
     */
    readonly opens?: string
  }
  position: CanvasPosition
  size: CanvasSize
}

/** One stored file, as a card and the wire carry it. */
export interface FileFacts {
  readonly name: string
  readonly size: number
  /** sha256 of the bytes, lower-case hex. */
  readonly hash: string
  readonly mime: string
}

export type CanvasNode = TerminalNodeData | NoteNodeData | BrowserNodeData

export interface Connection {
  id: string
  a: string
  b: string
}

export interface WorkspaceState {
  name: string
  /** Primary directory; kept === dirs[0] for back-compat. */
  dir: string
  /** Ordered working directories; dirs[0] is primary. */
  dirs: string[]
  nodes: CanvasNode[]
  connections: Connection[]
  /**
   * The crew as the hand arranged it: which agent stands in whose laid-out place
   * (shared/crew-slots.ts). On the machine, so every view shows one arrangement
   * (owner, 2026-12-05). Absent when nobody moved anyone.
   */
  crewSlots?: Record<string, string>
}

/** Sidebar entry for a workspace — its canvas lives in a separate file. */
export interface WorkspaceMeta {
  id: string
  name: string
  /**
   * URL identity — the `<slug>` in https://<host>/<slug> (marketplace §11).
   * Minted once from the name and FROZEN: a rename never moves it, because a
   * slug is an address a paired phone has bookmarked and an exported agent is
   * called at. Optional on the type for registries written before step 3;
   * the store backfills one at load.
   */
  slug?: string
  /** Primary directory; kept === dirs[0] for back-compat. */
  dir: string
  /** Ordered working directories; dirs[0] is primary. */
  dirs: string[]
  /** One emoji shown in the switcher. */
  icon: string
  /**
   * One line the owner writes about the project (workspace-brief.ts: at most
   * BRIEF_MAX characters, trimmed, newlines collapsed). It picks the
   * workspace's traits on cookrew.dev and never reaches cookrew.dev itself;
   * only the desktop and its paired devices see it. Absent = unset.
   */
  brief?: string
  /**
   * A served (marketplace) session's workspace: a customer's, never the
   * owner's to be notified about (main/store.ts · markServed). Absent = not.
   */
  served?: true
}

/** Git state of a workspace directory (main/git.ts). */
/**
 * LANES (main/lanes.ts): one worktree of a repo and where it stands against
 * the base branch the shared tree is on. The shared tree itself is listed too
 * (isMain), so a card can tell "in the shared tree" from "in a lane".
 */
export interface LaneInfo {
  path: string
  branch: string | null
  /** The branch the shared tree is on — what a lane lands onto. */
  base: string
  isMain: boolean
  /** Uncommitted changes to tracked files. */
  dirty: boolean
  /** Files left in conflict by a landing that stopped. */
  conflicts: string[]
  /** Commits on the lane that base does not have — unlanded work. */
  ahead: number
  /** Commits on base the lane has not taken. */
  behind: number
}

/** A landing's answer, stamped, as a card keeps it. */
export type LaneOutcome = LandResult & { at: number; auto: boolean }

/**
 * What LAND answered. Every refusal is a reason a card can show.
 *
 * `gate` is the command that stood between the lane and the shared tree —
 * `npm run typecheck`, the repo's own `gate:lane`, an explicit one — or null
 * when none did. Present on a landing and on a gate refusal, so the card says
 * WHAT was passed or failed rather than that something was; absent on the
 * refusals that stop before any gate runs.
 */
export type LandResult =
  | { ok: true; landed: string; commits: number; closed: boolean; gate?: string | null }
  | {
      ok: false
      reason: 'not-a-lane' | 'dirty' | 'conflict' | 'main-branch' | 'main-dirty' | 'gate' | 'nothing'
      detail?: string
      files?: string[]
      gate?: string | null
    }

export interface GitInfo {
  isRepo: boolean
  root: string | null
  branch: string | null
  dirty: boolean
  ahead: number
  behind: number
  /** Set when the git query itself failed (not "not a repo"). */
  error?: string
}

/**
 * Normalize a workspace's directory list from either shape: a legacy
 * single `dir`, a `dirs` array, or both. Result is deduped, non-empty, and
 * its first entry is the primary. `primary` (when still present) is moved to
 * the front. Returns [] only when nothing usable is given.
 */
export function normalizeDirs(input: {
  dir?: string
  dirs?: string[]
  primary?: string
}): string[] {
  const raw = [
    ...(input.dirs ?? []),
    ...(input.dir !== undefined ? [input.dir] : [])
  ].map((d) => d.trim()).filter((d) => d.length > 0)
  const deduped = [...new Set(raw)]
  if (input.primary && deduped.includes(input.primary)) {
    return [input.primary, ...deduped.filter((d) => d !== input.primary)]
  }
  return deduped
}

/** What the renderer needs to render the workspace switcher. */
export interface WorkspaceList {
  workspaces: WorkspaceMeta[]
  activeId: string
  /** A phone's own workspace, when the answer gave it one (mobile-api, device seat). */
  seat?: string
  /** Something a remove could not do, as a sentence. */
  notice?: string
}

export interface RoutineSpec {
  id: string
  name: string
  command: string
  schedule: { type: 'every'; ms: number } | { type: 'daily'; time: string }
  terminalId: string | null
  enabled: boolean
  fireCount: number
}

/** Per-node choice inside a team fork (terminals pick a turn strategy). */
export interface TeamForkChoice {
  nodeId: string
  /**
   * latest/first: single-turn fork (native Claude truncation when possible).
   * assembled: replay turnIndexes as a preamble. role: fresh boot from a
   * saved role, no history.
   */
  mode: 'latest' | 'first' | 'assembled' | 'role'
  /** 1-based TurnRecord.index values from the source history (assembled). */
  turnIndexes?: number[]
  /** Saved role to boot from (mode 'role'). */
  roleName?: string
  /**
   * Which forked-workspace directory this terminal lands in. Defaults to its
   * source cwd when still present, else the primary. When the chosen dir is a
   * repo and the fork uses worktrees, the terminal is repointed to the
   * worktree path instead.
   */
  targetDir?: string
}

export interface TeamForkSpec {
  /** Name for the forked workspace; defaults to '<source> fork'. */
  name?: string
  /** Ids of ALL nodes to include (terminals, notes, browsers). */
  nodeIds: string[]
  /** Turn strategy per included terminal; terminals without one get 'latest'. */
  choices: TeamForkChoice[]
  /** Fork the SAVED snapshot of this team instead of the live canvas. */
  fromSavedTeam?: string
  /**
   * Which live canvas the nodeIds belong to. Defaults to the focused one for
   * callers that are a seat; the CLI passes the calling pane's workspace,
   * which with sessions resident need not be the focused one (marketplace §11).
   */
  fromWorkspaceId?: string
  /** Directory set for the forked workspace; defaults to the source dirs. */
  dirs?: string[]
  /**
   * When a target dir is a git repo, `git worktree add` a fresh branch and
   * point the forked terminal there (default true). False forks in place.
   */
  worktree?: boolean
}

/** Copy selected canvas nodes (+cables among them) into a workspace. */
export interface TeamCopySpec {
  /** Node ids to copy; cables among them travel too. */
  nodeIds: string[]
  /** Workspace that receives the copies (the active one = duplicate in place). */
  intoWorkspaceId: string
  /**
   * Workspace the nodes live in; defaults to the active one. Set by PASTE
   * when the clipboard was filled before a workspace switch.
   */
  fromWorkspaceId?: string
  /**
   * Spawn the copies into a FRESH git worktree of the selection's shared
   * repo workdir (requires every selected agent in one repo dir). The name
   * becomes the worktree dir + `cookrew/<slug>` branch. Explicitly
   * requested → failures throw; never the silent in-place fallback.
   */
  worktree?: { name: string }
  /**
   * CUT-paste identity transfer: these node ids keep their ORIGINAL id in
   * the target (ownership moves). Non-terminals only: terminals always
   * re-id because they carry sessions.
   *
   * STATEFULNESS CONTRACT: headless browser profiles (cookies, sessions,
   * localStorage) live on disk keyed by node id — so a cut-pasted browser
   * is a COMPLETE stateful transfer, while copy-paste and save→fork mint
   * fresh ids and are deliberately stateless.
   */
  preserveIdentity?: string[]
  /**
   * CUT-paste session transfer: these TERMINAL ids MOVE their conversation to
   * the copy instead of forking it — same session ref, same checkpoint
   * ordinals, no lineage transition.
   *
   * The two are separate because a terminal cannot do what a note does: it
   * must re-id (its id keys a live pty, a tmux session and a turn ledger, and
   * the source is still standing when the paste runs), yet the conversation
   * must still arrive. So identity moves for notes/browsers, and the SESSION
   * moves for terminals.
   *
   * Only a CUT may set this. A copy's source keeps running, and an inherited
   * ref would put two live processes on one rollout — which is exactly why
   * the fork engine nulls these bindings by default.
   */
  carrySessions?: string[]
}

export interface TeamCopyResult {
  workspaceId: string
  workspaceName: string
  copiedNodes: number
  copiedCables: number
  /**
   * True when the source workspace was inactive at paste time: detached
   * agents aren't turn-tracked, so the copied context is as of the last
   * visit to that workspace — surfaced, never silently pretended fresh.
   */
  staleSource?: boolean
}

/** One element of a team mini-graph (clipboard tray, template previews). */
export interface TeamGraphItem {
  id: string
  kind: CanvasNode['kind']
  name: string
  position: CanvasPosition
  size: CanvasSize
}

/**
 * The simplified shape of a set of elements: what they are, where they sit
 * relative to each other, and the cables among them. Rendered as a tiny SVG
 * (TeamGraphThumb) wherever a selection travels — the clipboard tray and
 * the saved-template picker.
 */
export interface TeamGraph {
  items: TeamGraphItem[]
  cables: { a: string; b: string }[]
}

/** One staged element, enough to preview it and ghost its landing spot. */
export interface TeamClipItem extends TeamGraphItem {
  /** Identity transfer on paste (cut, session-less kinds): stateful move. */
  moves: boolean
}

/** What the COPY-PASTE clipboard is holding, for the PASTE affordance. */
export interface TeamClipStatus {
  count: number
  fromWorkspaceName: string
  /** Source workspace id — lets the renderer detect a cross-workspace paste. */
  fromWorkspaceId: string
  /** True when a PASTE will also remove the sources (cut = move). */
  cut: boolean
  /** Set when the paste will spawn into a fresh worktree of this name. */
  worktreeName?: string
  /** The staged elements, pruned against reality (see TeamClipboard). */
  items: TeamClipItem[]
  /** Cables among the staged elements (both ends staged) — the thumbnail. */
  cables: { a: string; b: string }[]
}

/** Listing entry for a saved team snapshot (~/.cookrew/teams). */
export interface TeamMeta {
  name: string
  savedAt: number
  nodeCount: number
  terminalCount: number
  /** Mini-graph of the snapshot for template pickers (absent pre-feature). */
  preview?: TeamGraph
}

/**
 * Result of an ENDPOINT RESTORE — rewinding a live teammate in place to one of
 * its checkpoints. Refusals carry `reason` so the UI never pretends a rewind
 * happened (same honesty rule as the recover exact-context gate).
 */
export interface RestoreResult {
  ok: boolean
  id: string
  name: string
  /** Checkpoint the agent was rewound to. */
  checkpointIndex: number
  /** Why the restore was refused (present only when ok=false). */
  reason?: string
  /** Session the agent now runs (the truncated copy). */
  sessionId?: string
  /** Session it was on before — kept on the undo stack. */
  previousSessionId?: string | null
  /** True when this result came from undoing a previous restore. */
  undone?: boolean
}

/** Outcome of an agent recovery, surfaced to the roster toast (agent-recover). */
export interface RecoverResult {
  ok: boolean
  id: string
  name: string
  workspaceId: string
  workspaceName: string
  /** True when the PTY (re)booted now; false when deferred to workspace activation. */
  spawned: boolean
  /** It should have booted now and could not: why (shared/launch-failure.ts). */
  blocked?: string
  /** Best-effort restore with no full snapshot (legacy pre-feature kill). */
  legacy: boolean
  /**
   * True when the EXACT prior session was restored (same ref + first turn).
   * False = the exact session couldn't be located, so the node's shell is
   * restored but NOT booted into a fresh/stray session (EXACT-CONTEXT gate) —
   * the toast says so instead of pretending.
   */
  exact: boolean
  /**
   * True when the prior session was still HELD by another live claude process
   * (a leftover background agent, a pane we cannot reach), so recovery had to
   * branch off a copy of it — `--fork-session`.
   *
   * The context is intact; the session id is new. Worth saying out loud
   * because the old id keeps living somewhere, and because the alternative
   * this replaced was a pty that booted, printed one error and died while the
   * card reported READY.
   */
  forked?: boolean
}

/**
 * A pre-v2 role file (~/.cookrew/roles/<slug>.json), and the shape the role
 * pickers read. Saved roles v2 (src/shared/role.ts) list as this too, with
 * their prompt as rolePrompt (roles.ts · ListedRole).
 */
export interface AgentRole {
  name: string
  preset: string
  command: string
  /** First message injected when an agent boots from this role. */
  rolePrompt: string
  savedAt: number
}

/** A single request over the cookrew Unix socket (newline-delimited JSON). */
export interface CliRequest {
  id: string
  terminalId: string
  /**
   * The claude session the caller's own process tree says it is, when it could
   * be read. A CLAIM the app checks against its bindings — see caller-identity:
   * a background-spawned agent inherits its host pane's COOKREW_TERMINAL_ID, so
   * the env alone attributes its commands to the wrong card. Absent for
   * non-claude harnesses and for CLIs older than this field.
   */
  sessionId?: string | null
  cmd: string
  args: string[]
  flags: Record<string, string | boolean>
}

export interface CliResponse {
  id: string
  ok: boolean
  output?: string
  error?: string
  /**
   * Process exit code the CLI must leave with (delivery contract,
   * shared/ask-outcome.ts). Absent = 1, the ordinary failure. Present when the
   * caller's next action depends on WHICH failure it was: `unsubmitted` (3)
   * wants a carriage return, `dropped` (4) wants the brief resent, and
   * applying either remedy to the other case corrupts the input box.
   */
  exitCode?: number
}

export const DEFAULT_CANVAS_POSITION: CanvasPosition = { x: 240, y: 200 }
export const DEFAULT_TERMINAL_SIZE: CanvasSize = { width: 640, height: 420 }
export const DEFAULT_NOTE_SIZE: CanvasSize = { width: 280, height: 220 }
export const DEFAULT_BROWSER_SIZE: CanvasSize = { width: 720, height: 560 }

/** Tabs of a browser, synthesizing a single tab for pre-tabs workspaces. */
export function browserTabs(node: BrowserNodeData): BrowserTab[] {
  if (node.tabs && node.tabs.length > 0) return node.tabs
  return [{ id: `${node.id}-tab-0`, url: node.url, title: '' }]
}

export function activeBrowserTab(node: BrowserNodeData): BrowserTab {
  const tabs = browserTabs(node)
  return tabs.find((t) => t.id === node.activeTabId) ?? tabs[0]
}

/** A note's title: its first line, in the words and the case it was written. */
export function noteNameFromContent(content: string): string {
  const firstLine = content.split('\n')[0] ?? ''
  const title = firstLine
    .replace(/^[\s#>*-]+/, '')
    .replace(/[^\p{L}\p{N}'’.-]+/gu, ' ')
    .trim()
    .slice(0, 28)
    .trim()
  return title.length > 0 ? title : 'untitled'
}

/**
 * The name a note's first line used to give it, kept for one job: a note named
 * by the old rule keeps that name until its first line really changes, so an
 * agent that reads it by name is not cut off by an unrelated edit.
 */
export function legacyNoteName(content: string): string {
  const slug = (content.split('\n')[0] ?? '')
    .toLowerCase()
    .replace(/[#*`>\-\[\]()!]/g, ' ')
    .trim()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
    .replace(/-+$/g, '')
  return slug.length > 0 ? slug : 'untitled'
}

/** Ensure a name is unique among existing names by appending (2), (3)... */
export function uniqueName(base: string, existing: string[]): string {
  if (!existing.includes(base)) return base
  let n = 2
  while (existing.includes(`${base} (${n})`)) n += 1
  return `${base} (${n})`
}
