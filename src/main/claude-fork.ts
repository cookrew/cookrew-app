// Native Claude Code session integration, filesystem side.
//
// Every Claude terminal is bound to a known session id at spawn
// (claudeSpawnCommand), so session-file features never guess which session
// file under ~/.claude/projects belongs to a terminal. Forking copies the
// source's session file truncated at the fork turn under a fresh id — the
// origin file is opened read-only. Terminals from before ids were stored
// fall back to matching their scraped turn history against candidate files.

import { randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { readFileLines } from './file-lines'
import path from 'node:path'
import { cookrewHome } from './cookrew-home'
import type { TurnRecord } from '../shared/turn'
import { parseClaudeTrace } from '../shared/trace-blocks'
import { mayAdopt, sessionAuthority, type LiveClaudeView } from './claude-session-adoption'
import { claudeLaunchDir, findClaudeSessionHome } from './claude-session-home'
export { claudeLaunchDir, dirForSlug, findClaudeSessionHome, forgetClaudeSessionHomes } from './claude-session-home'
import {
  buildForkedSessionLinesAtTurn,
  buildForkedSessionLinesAtUuid,
  buildForkedSessionLinesForUuids,
  buildResumeCommand,
  buildSessionIdCommand,
  claudeProjectSlug,
  extractSessionFlag,
  isClaudeCommand,
  linePrompt,
  promptMatchKey,
  scoreMatchKeys,
  scoreSessionMatch,
  sessionPrompts
} from '../shared/claude-fork'

/** Newest session files considered by the legacy (no stored id) fallback. */
const CANDIDATE_FILES = 8

/**
 * The cwd as the AGENT process sees it: session files are keyed by the
 * realpath, not the symlink the terminal was launched with (macOS /tmp ->
 * /private/tmp). Resolving the wrong slug made existsSync miss the session
 * file, so recover silently minted a fresh session instead of resuming (R2).
 */
export function realCwd(cwd: string): string {
  try {
    return realpathSync(cwd)
  } catch {
    return cwd
  }
}

export function claudeProjectDir(cwd: string, projectsDir?: string): string {
  const base = projectsDir ?? path.join(homedir(), '.claude', 'projects')
  return path.join(base, claudeProjectSlug(realCwd(cwd)))
}

/** On-disk session file for a terminal bound to sessionId. */
export function claudeSessionFile(cwd: string, sessionId: string, projectsDir?: string): string {
  return path.join(claudeProjectDir(cwd, projectsDir), `${sessionId}.jsonl`)
}

/**
 * Effective launch command for a Claude terminal bound to sessionId:
 * --resume when its session file already exists (app restart after the tmux
 * session died, freshly forked copy), else --session-id so the new
 * conversation is recorded under the known id from its first turn.
 */
export function claudeSpawnCommand(
  command: string,
  cwd: string,
  sessionId: string,
  projectsDir?: string
): string {
  return existsSync(claudeSessionFile(cwd, sessionId, projectsDir))
    ? buildResumeCommand(command, sessionId)
    : buildSessionIdCommand(command, sessionId)
}

/** Session ids must be UUID-shaped before use in file paths / launch commands. */
const SESSION_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * True when a session id is UUID-shaped — the ONLY shape safe to interpolate
 * into session-file paths (claudeSessionFile is a bare path.join, so a
 * tampered id like '../../etc/x' would otherwise escape the project dir).
 */
export function isSessionUuid(id: string): boolean {
  return SESSION_UUID_RE.test(id)
}

/**
 * Session file to poll for durable turn history (SessionTurnSync), or null
 * when the stored id is unusable. Defense-in-depth (mirrors the codex
 * planted-ref defense): the id flows into a path on a poll timer, so it is
 * UUID-checked here even though spawn already validates it.
 */
export function claudeWatchFile(
  node: { cwd: string; claudeSessionId?: string | null },
  options: { projectsDir?: string } = {}
): string | null {
  const id = node.claudeSessionId
  if (!id || !isSessionUuid(id)) return null
  return locateClaudeSessionFile(node.cwd, id, options.projectsDir)
}

/**
 * The transcript of a session to READ: at the card's cwd when it is there,
 * else wherever claude really filed it (claude-session-home.ts), else the
 * cwd path — a session not written yet appears there. For readers only
 * (watch, rail, lineage, restore source); a WRITE target stays claudeSessionFile.
 */
export function locateClaudeSessionFile(cwd: string, sessionId: string, projectsDir?: string): string {
  const expected = claudeSessionFile(cwd, sessionId, projectsDir)
  if (existsSync(expected) || !isSessionUuid(sessionId)) return expected
  return findClaudeSessionHome(sessionId, { projectsDir })?.file ?? expected
}

/**
 * The directory a card must move to so its session resumes: the launch
 * directory of a transcript that lives under ANOTHER project dir than the
 * card's cwd — else null. Without the move, a respawn `cd`s into the card's
 * cwd, finds no file there and boots a BLANK conversation under the same id.
 */
export function claudeCwdRepair(input: { cwd: string; sessionId: string; projectsDir?: string }): string | null {
  if (!isSessionUuid(input.sessionId)) return null
  if (existsSync(claudeSessionFile(input.cwd, input.sessionId, input.projectsDir))) return null
  const home = findClaudeSessionHome(input.sessionId, { projectsDir: input.projectsDir })
  if (!home) return null
  const launch = claudeLaunchDir(home.file)
  if (launch === null) return null
  return realCwd(launch) === realCwd(input.cwd) ? null : launch
}

export interface ResolveSessionOptions {
  command: string
  cwd: string
  /** Session id currently persisted on the terminal node (may be stale/phantom). */
  storedId?: string | null
  /** The terminal's persisted turn history, used to recover a diverged id. */
  turns: TurnRecord[]
  /** Override for tests; defaults to ~/.claude/projects. */
  projectsDir?: string
  /**
   * What the LIVE claude processes say (claude-session-adoption.ts). Absent
   * means "read claude's own records"; a caller that already knows the pane's
   * pid passes it so the pane's own statement can win outright.
   */
  live?: LiveClaudeView
}

/**
 * The session id a Claude terminal should bind to at (re)spawn.
 *
 * A terminal whose tmux session is still alive keeps whatever session claude
 * is really running: `new-session -A` REATTACHES and ignores our boot command,
 * so any session id minted here never reaches claude and silently diverges
 * from the file claude actually writes. That divergence is invisible until a
 * COLD boot (system reboot / tmux server death), when the phantom id has no
 * session file and naively resuming it starts the agent from an EMPTY
 * conversation — the "agent didn't recover after reboot" bug.
 *
 * Resolution order:
 *  0. THE PANE'S OWN PROCESS. A live, non-background holder in this pane is
 *     the authority (claude-session-adoption.ts) — no directory is scored.
 *  1. A stored id whose session file exists — the normal resume path.
 *  2. A session id baked into the launch command whose file exists (legacy forks).
 *  3. Recovery: match the terminal's turn history against the real session files
 *     under its cwd and adopt the best (newest on ties). scoreSessionMatch only
 *     credits THIS terminal's own prompts, so a match is always one of this
 *     agent's own sessions — its real conversation, never a neighbour's.
 *  4. No signal → keep a valid stored id (idempotent) or mint a fresh one that
 *     claude adopts on a genuinely new terminal's first boot.
 *
 * Steps 2 and 3 DISCOVER a session, and everything discovered is filtered
 * through `mayAdopt`: a session a background job is writing is never adopted.
 * See claude-session-adoption.ts for the 2026-09-06 incident that rule ends.
 */
/**
 * Strict resolution for the RECOVER path (EXACT-CONTEXT gate): returns the
 * exact existing session id (stored-with-file, flagged, or turn-history
 * match) or NULL — it NEVER mints a fresh id. Recover uses null to report
 * "cannot restore exact session" instead of silently booting fresh.
 */
export function resolveExistingClaudeSession(options: ResolveSessionOptions): string | null {
  // The recover gate and the spawn resolver MUST agree on what "the existing
  // session" is — a drift between two copies is how recover minted fresh over
  // a live conversation (R2). Both derive from this ONE core; strict returns
  // its null, the spawn resolver falls back to minting.
  return findExistingClaudeSession(options)
}

/**
 * The exact existing session id — stored-with-file, a flagged id whose file
 * exists, or the best turn-history match — or NULL. Pure lookup, never mints.
 * Single source of truth for both the strict (recover) and minting (spawn)
 * resolvers so the EXACT-CONTEXT gate can never disagree with what spawns.
 */
function findExistingClaudeSession(options: ResolveSessionOptions): string | null {
  const { cwd, storedId, projectsDir } = options
  try {
    const authority = sessionAuthority(options.live ?? {}, cwd, realCwd)
    // 0. The pane's own process outranks every file. Bound to a name with a
    // file behind it: the live record precedes claude's first write by a
    // moment, and binding a card to a file that does not exist is a bug this
    // codebase has already paid for once (bindForkWhenWritten). In that one
    // moment the paths below answer, and the oracle's boot retries land the
    // real id seconds later.
    if (
      authority.paneSession &&
      existsSync(claudeSessionFile(cwd, authority.paneSession, projectsDir))
    ) {
      return authority.paneSession
    }
    // 1. The INCUMBENT binding — not an adoption, and deliberately exempt from
    // the bg filter: a card whose own session was grabbed by a leftover
    // `claude bg-spare` is repaired by planHeldSessionFork (resume from a copy),
    // never by forgetting the conversation.
    if (
      storedId &&
      SESSION_UUID_RE.test(storedId) &&
      existsSync(claudeSessionFile(cwd, storedId, projectsDir))
    ) {
      return followContinuedIn(cwd, storedId, projectsDir)
    }
    return discoverClaudeSession(options, (id) => mayAdopt(id, authority))
  } catch (error) {
    console.error('Claude session resolution failed:', error)
    return null
  }
}

/**
 * Steps 2 and 3: the paths that DISCOVER a session the card was not bound to.
 *
 * `adoptable` is applied to the flagged id AND to every scan candidate before
 * it is scored — an excluded session is not merely rejected as the winner, it
 * never competes, so the runner-up (this card's real, older transcript) still
 * wins. That is the whole of the 2026-09-06 fix: the background job's file was
 * both the newest and the best prompt match, and it must not be in the race.
 */
function discoverClaudeSession(
  options: ResolveSessionOptions,
  adoptable: (sessionId: string) => boolean
): string | null {
  const { command, cwd, turns, projectsDir } = options
  const flagged = extractSessionFlag(command)
  if (flagged && adoptable(flagged) && existsSync(claudeSessionFile(cwd, flagged, projectsDir))) {
    const followed = followContinuedIn(cwd, flagged, projectsDir)
    if (adoptable(followed)) return followed
  }
  const dir = claudeProjectDir(cwd, projectsDir)
  if (turns.length === 0 || !existsSync(dir)) return null
  // Newest-first; the strict-greater test keeps the newest file on score ties —
  // the live conversation over a stale sibling. Scored by each file's
  // remembered prompt keys (filePromptKeys), never by re-reading the files:
  // the idle-sleep sweep asks this for every card whose stored id has no
  // file, every minute.
  let best: { file: string; score: number } | null = null
  for (const file of newestCandidates(dir, adoptable)) {
    const score = scoreMatchKeys(filePromptKeys(file), turns)
    if (best === null || score > best.score) best = { file, score }
  }
  return best !== null && best.score >= 1 ? path.basename(best.file, '.jsonl') : null
}

/** What one session file's prompts are compared by, and where the scan stopped. */
interface PromptKeyScan {
  ino: number
  /** Bytes consumed: every complete line before this offset has been read. */
  offset: number
  keys: Set<string>
}

const promptKeyScans = new Map<string, PromptKeyScan>()
const PROMPT_KEY_CACHE_MAX = 256
const PROMPT_SCAN_CHUNK_BYTES = 1024 * 1024
/** Every prompt record is `"type":"user"`: a line without these bytes is never decoded. */
const USER_NEEDLE = Buffer.from('"user"')

/** Test seam: forget every remembered scan (prompt keys and continuation markers). */
export function resetPromptKeyScans(): void {
  promptKeyScans.clear()
  continuedInScans.clear()
}

function addPromptKeys(bytes: Buffer, keys: Set<string>): void {
  let at = bytes.indexOf(USER_NEEDLE)
  while (at !== -1) {
    const start = bytes.lastIndexOf(0x0a, at) + 1
    const newline = bytes.indexOf(0x0a, at)
    const end = newline === -1 ? bytes.length : newline
    const prompt = linePrompt(bytes.toString('utf8', start, end))
    if (prompt !== null) keys.add(promptMatchKey(prompt))
    at = newline === -1 ? -1 : bytes.indexOf(USER_NEEDLE, end)
  }
}

/**
 * The match keys (promptMatchKey) of every real prompt in a session file.
 *
 * INCREMENTAL (perf, 2026-12-20). The live daemon's RSS went 180 → 940 MB and
 * its CPU past 100% at the same second of every minute: the idle-sleep sweep
 * asks canRestoreExact of every card, and each card whose stored id has no
 * file scored the newest 8 transcripts of its project dir by reading every
 * one whole (readFileSync + split) — 109 MB per goat-dev card, synchronously.
 * Now a file's keys are kept with the offset they cover; a file that only grew
 * is read from there, a replaced or shrunk one (another inode, a smaller size)
 * from 0, in fixed chunks, decoding only lines that contain `"user"`.
 */
export function filePromptKeys(file: string): ReadonlySet<string> {
  let fd: number | null = null
  try {
    fd = openSync(file, 'r')
    const st = fstatSync(fd)
    const known = promptKeyScans.get(file)
    const scan: PromptKeyScan =
      known && known.ino === st.ino && known.offset <= st.size ? known : { ino: st.ino, offset: 0, keys: new Set() }
    let pending: Buffer | null = null
    if (scan.offset < st.size) {
      const chunk = Buffer.alloc(Math.min(PROMPT_SCAN_CHUNK_BYTES, st.size - scan.offset))
      let carry: Buffer[] = []
      let carryBytes = 0
      let position = scan.offset
      while (position < st.size) {
        const bytesRead = readSync(fd, chunk, 0, Math.min(chunk.length, st.size - position), position)
        if (bytesRead === 0) break
        position += bytesRead
        const read = chunk.subarray(0, bytesRead)
        const lastNewline = read.lastIndexOf(0x0a)
        if (lastNewline === -1) {
          carry.push(Buffer.from(read))
          carryBytes += bytesRead
          continue
        }
        const head = read.subarray(0, lastNewline + 1)
        const complete = carryBytes > 0 ? Buffer.concat([...carry, head], carryBytes + head.length) : head
        addPromptKeys(complete, scan.keys)
        scan.offset += complete.length
        const tail = read.subarray(lastNewline + 1)
        carry = tail.length > 0 ? [Buffer.from(tail)] : []
        carryBytes = tail.length
      }
      if (carryBytes > 0) pending = Buffer.concat(carry, carryBytes)
    }
    promptKeyScans.delete(file)
    promptKeyScans.set(file, scan)
    while (promptKeyScans.size > PROMPT_KEY_CACHE_MAX) promptKeyScans.delete(promptKeyScans.keys().next().value as string)
    // A last line with no newline yet counts now, and is read again once finished.
    if (pending === null) return scan.keys
    const keys = new Set(scan.keys)
    addPromptKeys(pending, keys)
    return keys
  } catch {
    return new Set()
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

/** The newest session files of a project dir, adoptable ones only — chosen by mtime, not read. */
function newestCandidates(dir: string, adoptable: (sessionId: string) => boolean): string[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.jsonl') && adoptable(path.basename(f, '.jsonl')))
    .map((f) => {
      const file = path.join(dir, f)
      try {
        return { file, mtimeMs: statSync(file).mtimeMs }
      } catch {
        return { file, mtimeMs: -Infinity }
      }
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, CANDIDATE_FILES)
    .map((c) => c.file)
}

/**
 * How far back a session file is searched for claude's continuation marker.
 * Not just the last few KB: a file that was RESUMED after its marker (the
 * exact accident this exists to end) carries megabytes of a stray branch
 * past it — Conductor's sat 520 KB from the end after one such resume.
 */
const CONTINUED_IN_SCAN_BYTES = 16 * 1024 * 1024
const CONTINUED_IN_CHUNK_BYTES = 256 * 1024
const CONTINUED_IN_MAX_HOPS = 8

/**
 * Claude's OWN statement that a conversation moved to another file.
 *
 * `{"type":"continued-in","continuedInSessionId":"…"}` is appended to a
 * session file when claude carries the conversation on in a new one (the
 * continuation after a compaction). From that line on, the old file is
 * history and every new turn lands in the named successor.
 *
 * The rotation scan in claude-rotation.ts could not see this shape: it looks
 * for a NEWER file whose head names the old one, and a continuation file was
 * created hours earlier (at the compaction) with a head that names nothing —
 * so the node stayed bound to the old id, and a recover resumed a
 * conversation that had ended at the marker (Conductor, 2026-09-02 21:36:
 * 74 minutes of turns "disappeared" into a file nothing was reading).
 */
export function continuedInOf(lines: readonly string[]): string | null {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]
    if (!line.includes('"continued-in"')) continue
    try {
      const entry = JSON.parse(line) as { type?: unknown; continuedInSessionId?: unknown }
      if (entry.type !== 'continued-in') continue
      const next = entry.continuedInSessionId
      return typeof next === 'string' && SESSION_UUID_RE.test(next) ? next : null
    } catch {
      continue
    }
  }
  return null
}

/**
 * The LAST continuation marker in a file, searching backwards in chunks and
 * stopping at the first chunk that holds one — a file with no marker (the
 * common case) costs at most the scan budget, a file with one costs little.
 * Sync, because the spawn path is.
 */
function lastContinuedInSync(file: string): string | null {
  let fd: number | null = null
  try {
    fd = openSync(file, 'r')
    const st = fstatSync(fd)
    const size = st.size
    // Remembered per file (perf, 2026-12-20): the sweep asks every minute, and
    // a live 63 MB transcript with no marker was 16 MB read backwards each
    // time. Unchanged: the same answer. Grown: only the appended bytes (and a
    // little before them, for a line that straddled the old end) are new — a
    // marker there is the newest; none there leaves the remembered one.
    const known = continuedInScans.get(file)
    const same = known !== undefined && known.ino === st.ino
    if (same && known.size === size) return known.found
    const grown = same && known.size < size
    const floor = grown
      ? Math.max(0, size - CONTINUED_IN_SCAN_BYTES, known.size - CONTINUED_IN_OVERLAP_BYTES)
      : Math.max(0, size - CONTINUED_IN_SCAN_BYTES)
    const found = scanContinuedIn(fd, floor, size) ?? (grown ? known.found : null)
    continuedInScans.delete(file)
    continuedInScans.set(file, { ino: st.ino, size, found })
    while (continuedInScans.size > PROMPT_KEY_CACHE_MAX) continuedInScans.delete(continuedInScans.keys().next().value as string)
    return found
  } catch {
    return null
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

/** What lastContinuedInSync last found in a file, at which size. */
const continuedInScans = new Map<string, { ino: number; size: number; found: string | null }>()
const CONTINUED_IN_OVERLAP_BYTES = 64 * 1024

/** The last marker in [floor, size), read backwards in chunks. */
function scanContinuedIn(fd: number, floor: number, size: number): string | null {
  let end = size
  let carry = ''
  while (end > floor) {
    const start = Math.max(floor, end - CONTINUED_IN_CHUNK_BYTES)
    const buffer = Buffer.alloc(end - start)
    readSync(fd, buffer, 0, end - start, start)
    const lines = (buffer.toString('utf8') + carry).split('\n')
    // The first piece may be a fragment of a line that began in the chunk
    // before; it is carried into that chunk's read rather than parsed here.
    carry = start > floor ? (lines.shift() ?? '') : ''
    const found = continuedInOf(lines)
    if (found) return found
    end = start
  }
  return null
}

/**
 * Follow `continued-in` markers from a session to the file claude is actually
 * writing now — bounded, and only onto files that exist here. Returns the
 * starting id when there is nothing to follow.
 */
export function followContinuedIn(cwd: string, sessionId: string, projectsDir?: string): string {
  let current = sessionId
  const seen = new Set<string>([current])
  for (let hop = 0; hop < CONTINUED_IN_MAX_HOPS; hop += 1) {
    const next = lastContinuedInSync(claudeSessionFile(cwd, current, projectsDir))
    if (!next || seen.has(next) || !existsSync(claudeSessionFile(cwd, next, projectsDir))) break
    seen.add(next)
    current = next
  }
  return current
}

export function resolveClaudeSessionId(options: ResolveSessionOptions): string {
  const existing = findExistingClaudeSession(options)
  if (existing !== null) return existing
  // No existing session: keep a valid stored id (idempotent) or mint a fresh
  // one that claude adopts on a genuinely new terminal's first boot.
  return options.storedId && SESSION_UUID_RE.test(options.storedId)
    ? options.storedId
    : randomUUID()
}

export interface ClaudeForkOptions {
  command: string
  cwd: string
  /** The source terminal's bound session id, when it has one. */
  sessionId?: string | null
  turns: TurnRecord[]
  turnIndex: number
  /**
   * Directory the FORK will run in; the copy is written into ITS project
   * dir (worktree / fresh team dir) so `--resume` finds it there. Defaults
   * to `cwd`.
   */
  targetCwd?: string
  /**
   * Snapshot session lines to fork from instead of the live file on disk
   * (team-save snapshots, checkpoint-program-spec item 2b). Treated as an
   * exact (uuid-capable) source.
   */
  sourceLines?: string[]
  /** Override for tests; defaults to ~/.claude/projects. */
  projectsDir?: string
}

export interface ClaudeForkResult {
  /** Session id of the truncated copy — bind the fork terminal to it. */
  sessionId: string
}

interface Candidate {
  file: string
  lines: string[]
  score: number
}

/**
 * The newest session files, scored against a terminal's turn history.
 *
 * `adoptable` drops a session from the race BEFORE it is read or scored — the
 * 2026-09-06 background job's transcript was both the newest file and the best
 * prompt match, and rejecting it only as the winner would still have hidden
 * this card's real, older session behind it.
 */
function readCandidates(
  dir: string,
  turns: TurnRecord[],
  adoptable: (sessionId: string) => boolean = () => true
): Candidate[] {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.jsonl') && adoptable(path.basename(f, '.jsonl')))
    .map((f) => path.join(dir, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
    .slice(0, CANDIDATE_FILES)
  return files.map((file) => {
    const lines = readFileLines(file)
    return { file, lines, score: scoreSessionMatch(sessionPrompts(lines), turns) }
  })
}

/**
 * The source session's lines. A stored session id resolves the file
 * directly — its turn records are session-derived (SessionTurnSync), so
 * `exact` truncation (uuid, else position) by real message boundaries
 * applies. Terminals from before ids existed fall back to scoring candidate
 * files against scraped turn history and cut by prompt position.
 */
function readSourceLines(
  dir: string,
  options: ClaudeForkOptions
): { lines: string[]; exact: boolean } | null {
  if (options.sourceLines) return { lines: options.sourceLines, exact: true }
  if (options.sessionId) {
    const file = path.join(dir, `${options.sessionId}.jsonl`)
    if (existsSync(file)) return { lines: readFileLines(file), exact: true }
  }
  // Newest-first order breaks score ties in favor of the most recent file.
  const best = readCandidates(dir, options.turns).reduce<Candidate | null>(
    (acc, c) => (acc === null || c.score > acc.score ? c : acc),
    null
  )
  return best !== null && best.score >= 1 ? { lines: best.lines, exact: false } : null
}

/**
 * Fork the Claude session behind a terminal at the given turn. Returns null
 * when the terminal is not Claude Code, its session file can't be found, or
 * anything goes wrong — callers must then fall back to the preamble fork.
 */
export function forkClaudeSession(options: ClaudeForkOptions): ClaudeForkResult | null {
  try {
    if (!isClaudeCommand(options.command)) return null
    const dir = claudeProjectDir(options.cwd, options.projectsDir)
    if (!options.sourceLines && !existsSync(dir)) return null

    const source = readSourceLines(dir, options)
    if (source === null) return null

    // Cutoff per the session-binding contract (team-fork-roles-spec-v1):
    // the cut binds to a precise session entry by message uuid whenever the
    // source was resolved exactly (stored sessionId / snapshot lines);
    // otherwise cut by prompt position. Never by timestamp — scrape timing
    // drifts from session write times.
    //
    // TWO INDEX SPACES meet here (checkpoint-session-alignment). The rail and
    // drawer number the CURRENT session file from T1 (file space), while the
    // durable ledger deliberately CONTINUES its numbering across a /compact
    // rotation (ledger space, bca5ed2) — so after a compact the same
    // turnIndex names DIFFERENT turns in the two spaces. The file's OWN block
    // at turnIndex wins: a rail-originated fork means "this row of the file I
    // am looking at", and the block's id is that row's message uuid. A
    // ledger-space caller (call-fork passes the chain's latest index, which
    // can exceed the file's block count) finds no such block and falls back
    // to the ledger record's uuid — the latest turn's uuid is identical in
    // both spaces, so that caller still cuts at the right entry.
    const fileBlock = source.exact
      ? parseClaudeTrace(source.lines).find((b) => b.index === options.turnIndex)
      : undefined
    const cutRecord = options.turns.find((t) => t.index === options.turnIndex)
    const cutoffUuid = fileBlock?.id ?? (source.exact ? cutRecord?.uuid : undefined)
    const sessionId = randomUUID()
    const forked = cutoffUuid
      ? buildForkedSessionLinesAtUuid(source.lines, {
          newSessionId: sessionId,
          cutoffUuid
        })
      : buildForkedSessionLinesAtTurn(source.lines, {
          newSessionId: sessionId,
          keepPrompts: options.turnIndex
        })
    if (forked.length === 0) return null

    writeForkedSession(options, sessionId, forked)
    return { sessionId }
  } catch (error) {
    console.error('Native Claude session fork failed, falling back to preamble:', error)
    return null
  }
}

/** The copy lands in the project dir of the dir the FORK runs in. */
function writeForkedSession(
  options: Pick<ClaudeForkOptions, 'cwd' | 'targetCwd' | 'projectsDir'>,
  sessionId: string,
  lines: string[]
): void {
  const targetDir = claudeProjectDir(options.targetCwd ?? options.cwd, options.projectsDir)
  mkdirSync(targetDir, { recursive: true })
  writeFileSync(path.join(targetDir, `${sessionId}.jsonl`), `${lines.join('\n')}\n`, 'utf8')
}

export interface ClaudeAssembledForkOptions extends Omit<ClaudeForkOptions, 'turnIndex'> {
  /** Checkpoint (turn) indexes whose uuid ranges the fork keeps. */
  turnIndexes: number[]
}

/**
 * Assembled native fork (checkpoint-program-spec item 2a): copy the session
 * keeping ONLY the selected checkpoints' uuid ranges. Requires an exact
 * source (stored session id or snapshot lines) and uuid-bearing records for
 * EVERY selected checkpoint — anything less returns null and the caller
 * falls back to the preamble replay (Codex/legacy).
 */
export function forkClaudeSessionAssembled(
  options: ClaudeAssembledForkOptions
): ClaudeForkResult | null {
  try {
    if (!isClaudeCommand(options.command)) return null
    const dir = claudeProjectDir(options.cwd, options.projectsDir)
    if (!options.sourceLines && !existsSync(dir)) return null

    const source = readSourceLines(dir, { ...options, turnIndex: 0 })
    if (source === null || !source.exact) return null

    // TODO(checkpoint-session-alignment, ruled 2026-08-30): keepUuids resolves
    // through the LEDGER by index, the exact wrong-space join forkClaudeSession
    // above was cured of — on a compacted terminal a rail-selected "T5" is the
    // ledger's fifth turn, which can be a pre-compact turn from another file.
    // Deliberately left as-is (owner ruling: implement when the multi-select
    // fork is actually used). The fix is the same shape as above: resolve each
    // selected index against parseClaudeTrace(source.lines) first, ledger
    // record second. The coverage check below at least refuses a fork whose
    // resolved uuid is absent from the source file, so the failure is an
    // honest null (preamble fallback), never a silently wrong assembly.
    const byIndex = new Map(options.turns.map((t) => [t.index, t]))
    const keepUuids = options.turnIndexes.map((i) => byIndex.get(i)?.uuid)
    if (keepUuids.length === 0 || keepUuids.some((u) => u === undefined)) return null

    const sessionId = randomUUID()
    const forked = buildForkedSessionLinesForUuids(source.lines, {
      newSessionId: sessionId,
      keepUuids: keepUuids as string[]
    })
    if (forked.length === 0) return null

    // A /rewind between reconcile and a live assembled fork can leave a
    // selected checkpoint's uuid absent from the source lines — the builder
    // then returns header-only/partial content while the fork notice still
    // claims every checkpoint. Verify coverage; fall back to preamble if any
    // selected checkpoint didn't actually make it into the fork.
    const forkedUuids = new Set(
      forked.map((line) => {
        try {
          return (JSON.parse(line) as { uuid?: string }).uuid
        } catch {
          return undefined
        }
      })
    )
    if ((keepUuids as string[]).some((u) => !forkedUuids.has(u))) return null

    writeForkedSession(options, sessionId, forked)
    return { sessionId }
  } catch (error) {
    console.error('Assembled native fork failed, falling back to preamble:', error)
    return null
  }
}
