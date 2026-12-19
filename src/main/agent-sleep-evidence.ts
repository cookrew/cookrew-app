// WHEN DID THIS AGENT LAST DO ANYTHING? — asked of the agent, not guessed.
//
// Owner, 2026-11-01: "idle ten minutes and offline is unreasonable; many agents
// that were still running got killed." The audit agreed. Of the sleeps that
// day, Forge, Fresco, Velvet, Conductor, Dave and two more were MID-TURN: the
// model gateway was answering 502 and each claude sat on a retrying API
// request, spinner on, nothing new in its transcript. Cookrew's own signals
// (its turn tracker, herdr's screen guess) both said "not working" — and right
// after an app restart the tracker knows nothing at all, so the 20:19 burst
// came exactly one window after the 20:09 boot.
//
// The process knows. Claude writes ~/.claude/sessions/<pid>.json with
// `status: 'busy' | 'idle'` and `statusUpdatedAt`; a Bash-tool command
// (background ones too) runs as a child shell sourced from
// ~/.claude/shell-snapshots; a background agent writes under
// <session>/subagents/; a /loop that is waiting has a ScheduleWakeup in its
// transcript. So the sleep sweep's clock only nominates, and this decides:
// an agent sleeps when Claude itself says idle, nothing it started is still
// running, and the newest sign of life is a whole window old. Anything that
// cannot be read counts as "now" — a card we cannot see into stays awake.
//
// SCOPE — the decisions are pure; gatherSleepEvidence is the one reader (one
// async `ps`, a stat or two and a transcript tail per nominee, never per
// sweep for every card).

import { execFile } from 'node:child_process'
import { open, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { isPaneAgent } from '../shared/pane-agent.mjs'
import type { SessionHolder } from './claude-live-session'

const execFileAsync = promisify(execFile)

/** One row of `ps -axo pid=,ppid=,command=`. */
export interface ProcRow {
  ppid: number
  command: string
}

export type ProcTable = ReadonlyMap<number, ProcRow>

export function parsePsTable(text: string): Map<number, ProcRow> {
  const rows = new Map<number, ProcRow>()
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (match) rows.set(Number(match[1]), { ppid: Number(match[2]), command: match[3] })
  }
  return rows
}

/** Every process below `pid`, nearest first. */
export function descendantsOf(pid: number, table: ProcTable): number[] {
  const children = new Map<number, number[]>()
  for (const [child, row] of table) children.set(row.ppid, [...(children.get(row.ppid) ?? []), child])
  const out: number[] = []
  const queue = [...(children.get(pid) ?? [])]
  while (queue.length > 0 && out.length < 4096) {
    const next = queue.shift() as number
    out.push(next)
    queue.push(...(children.get(next) ?? []))
  }
  return out
}

/** How claude runs a Bash tool command: a shell that sources its snapshot. */
const TOOL_SHELL_RE = /\/shell-snapshots\/snapshot-/

/**
 * Work the pane's claude started that is still going: a Bash-tool command
 * (foreground or `run_in_background`) or a background agent of its own that
 * is not at rest. MCP servers are children too and never count.
 */
export function runningWorkUnder(pid: number, table: ProcTable, holders: readonly SessionHolder[]): string[] {
  const busyAgents = new Map(holders.filter((h) => h.status !== 'idle').map((h) => [h.pid, h]))
  const work: string[] = []
  for (const child of descendantsOf(pid, table)) {
    const row = table.get(child)
    if (row && TOOL_SHELL_RE.test(row.command)) work.push(`command ${child}`)
    else if (busyAgents.has(child)) work.push(`agent ${child}`)
  }
  return work
}

/** How far back a loop's last word is believed: a cron left from days ago is not a loop. */
export const LOOP_LOOKBACK_MS = 24 * 60 * 60_000

export interface LoopState {
  /** When the newest ScheduleWakeup fires; null when none is pending. */
  wakeAt: number | null
  /** A CronCreate without a matching CronDelete inside the lookback. */
  cronArmed: boolean
}

interface ToolUse {
  at: number
  name: string
  input: Record<string, unknown>
}

function toolUsesIn(lines: readonly string[]): ToolUse[] {
  const uses: ToolUse[] = []
  for (const line of lines) {
    // Cheap reject first: most lines are not a loop tool's call.
    if (!line.includes('"ScheduleWakeup"') && !line.includes('"Cron')) continue
    try {
      const entry = JSON.parse(line) as { type?: string; timestamp?: string; message?: { content?: unknown } }
      const at = Date.parse(entry.timestamp ?? '')
      if (entry.type !== 'assistant' || !Number.isFinite(at) || !Array.isArray(entry.message?.content)) continue
      for (const block of entry.message.content as Array<{ type?: string; name?: string; input?: unknown }>) {
        if (block?.type !== 'tool_use' || typeof block.name !== 'string') continue
        uses.push({ at, name: block.name, input: (block.input ?? {}) as Record<string, unknown> })
      }
    } catch {
      // A torn line at the tail's cut, or a half-written last line.
    }
  }
  return uses
}

/** A /loop or a cron waiting in the transcript's tail. */
export function loopStateOf(lines: readonly string[], now: number): LoopState {
  const uses = toolUsesIn(lines).filter((u) => now - u.at <= LOOP_LOOKBACK_MS)
  const wake = uses.filter((u) => u.name === 'ScheduleWakeup').at(-1)
  const delay = Number(wake?.input.delaySeconds)
  const wakeAt = wake && wake.input.stop !== true && Number.isFinite(delay) ? wake.at + delay * 1000 : null
  const created = uses.filter((u) => u.name === 'CronCreate').length
  const deleted = uses.filter((u) => u.name === 'CronDelete').length
  return { wakeAt, cronArmed: created > deleted }
}

/**
 * The newest record's own timestamp, read from the end of the tail. Only a
 * record's top-level stamp counts: the unstamped lines claude writes on its way
 * out (last-prompt, cost-state) are not activity, and a tool result can carry
 * any number of `timestamp` keys inside it.
 */
export function lastEntryAt(lines: readonly string[]): number | null {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i]) continue
    try {
      const at = Date.parse((JSON.parse(lines[i]) as { timestamp?: string }).timestamp ?? '')
      if (Number.isFinite(at)) return at
    } catch {
      // A torn line at the tail's cut, or a half-written last line.
    }
  }
  return null
}

/** Recurring crons auto-expire after seven days (the CronCreate tool's contract). */
export const CRON_LIFETIME_MS = 7 * 24 * 60 * 60_000

/** What one transcript has said about crons so far, and where the scan stopped. */
interface CronScan {
  ino: number
  /** Bytes consumed: every complete line before this offset has been scanned. */
  offset: number
  /** The Cron tool calls seen in those lines (a handful; never the lines). */
  uses: ToolUse[]
}

/** Per transcript. Bounded: an evicted file scans again from the start, once. */
const cronScans = new Map<string, CronScan>()
export const CRON_SCAN_CACHE_MAX = 128
const CRON_SCAN_CHUNK_BYTES = 1024 * 1024
const CRON_NEEDLE = Buffer.from('"Cron')

/** Test seam: forget every remembered scan. */
export function resetCronScans(): void {
  cronScans.clear()
}

/**
 * The Cron tool calls in `bytes` (whole lines, or a final partial one). Only a
 * line that contains `"Cron` is ever decoded: the rest of the transcript stays
 * bytes, so an 85 MB file costs a byte search, not 85 MB of strings.
 */
function cronUsesIn(bytes: Buffer): ToolUse[] {
  const lines: string[] = []
  let at = bytes.indexOf(CRON_NEEDLE)
  while (at !== -1) {
    const start = bytes.lastIndexOf(0x0a, at) + 1
    const newline = bytes.indexOf(0x0a, at)
    const end = newline === -1 ? bytes.length : newline
    lines.push(bytes.toString('utf8', start, end))
    at = newline === -1 ? -1 : bytes.indexOf(CRON_NEEDLE, end)
  }
  return lines.length > 0 ? toolUsesIn(lines) : []
}

/**
 * A recurring cron is held in the claude process and dies with it, and it can
 * be days old: far outside the tail and the day loopStateOf believes. So the
 * last question before a sleep needs the whole transcript. A transcript that
 * cannot be read counts as armed.
 *
 * INCREMENTAL (perf, 2026-12-20). The sweep can nominate the same card every
 * minute (a nominee that putAgentToSleep then declines keeps its window), and
 * this used to stream the whole file through readline each time: measured on
 * the owner's machine, 7–10 transcripts up to 62 MB re-read every 60 s and the
 * daemon's RSS 190 MB → 1.1 GB per sweep. Now the scan remembers how far it
 * got and the Cron calls it saw; a file that only grew is read from there, a
 * file that shrank or was replaced (another inode) is read again from 0. Read
 * in fixed 1 MB chunks, so memory stays flat whatever the file's size.
 */
export async function cronArmedIn(transcript: string, now: number): Promise<boolean> {
  let uses: ToolUse[]
  try {
    const handle = await open(transcript, 'r')
    try {
      const st = await handle.stat()
      const known = cronScans.get(transcript)
      const scan: CronScan =
        known && known.ino === st.ino && known.offset <= st.size ? known : { ino: st.ino, offset: 0, uses: [] }
      let carry: Buffer[] = []
      let carryBytes = 0
      let position = scan.offset
      const chunk = Buffer.alloc(CRON_SCAN_CHUNK_BYTES)
      while (position < st.size) {
        const { bytesRead } = await handle.read(chunk, 0, Math.min(chunk.length, st.size - position), position)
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
        scan.uses.push(...cronUsesIn(complete))
        scan.offset += complete.length
        const tail = read.subarray(lastNewline + 1)
        carry = tail.length > 0 ? [Buffer.from(tail)] : []
        carryBytes = tail.length
      }
      // A final line with no newline yet is read (it may be a whole record) but
      // not consumed: the next scan starts at its first byte again.
      const pending = carryBytes > 0 ? cronUsesIn(Buffer.concat(carry, carryBytes)) : []
      cronScans.delete(transcript)
      cronScans.set(transcript, scan)
      while (cronScans.size > CRON_SCAN_CACHE_MAX) cronScans.delete(cronScans.keys().next().value as string)
      uses = [...scan.uses, ...pending]
    } finally {
      await handle.close()
    }
  } catch {
    return true
  }
  const live = uses.filter((u) => now - u.at <= CRON_LIFETIME_MS)
  const created = live.filter((u) => u.name === 'CronCreate' && u.input.recurring !== false).length
  return created > live.filter((u) => u.name === 'CronDelete').length
}

/**
 * The pane is running another conversation than the card names (a /clear, a
 * rotation the oracle has not caught). Everything read from the card's id
 * describes the wrong transcript, so this is never evidence for a sleep.
 */
export function sessionMoved(holder: SessionHolder | null, sessionId: string): boolean {
  return holder !== null && holder.sessionId !== sessionId
}

export interface SleepEvidence {
  /** Claude's record for the pane's process; null when there is none to read. */
  claude: { status: string | null; since: number | null } | null
  /** What runningWorkUnder found. */
  running: readonly string[]
  /** Newest record in the conversation, or newest write by any of its subagents. */
  lastWrite: number | null
  loop: LoopState
}

/** A loop's wakeup counts as activity a little past its due time: it has to start. */
export const WAKE_GRACE_MS = 5 * 60_000

/**
 * The last moment this agent did, or will do, anything. `now` whenever it is
 * doing something or cannot be read; a time in the future for a loop that is
 * waiting to wake. The caller sleeps it once this is a whole window old.
 */
export function quietSince(e: SleepEvidence, now: number): { at: number; why: string } {
  if (!e.claude || e.claude.status === null) return { at: now, why: 'claude keeps no status for this pane' }
  if (e.claude.status !== 'idle') return { at: now, why: `claude says ${e.claude.status}` }
  if (e.running.length > 0) return { at: now, why: `still running ${e.running.join(', ')}` }
  if (e.loop.cronArmed) return { at: now, why: 'a cron job is armed' }
  const marks: Array<[number, string]> = [[e.claude.since ?? now, 'idle since']]
  if (e.lastWrite !== null) marks.push([e.lastWrite, 'last write'])
  if (e.loop.wakeAt !== null) marks.push([e.loop.wakeAt + WAKE_GRACE_MS, 'loop wakes'])
  const [at, why] = marks.reduce((a, b) => (b[0] > a[0] ? b : a))
  return { at, why }
}

/**
 * The pane agent's own record, by the pane's pid (see pane-agent.mjs). The cwd
 * test exists to refuse a recycled pid, and a holder of this card's own session
 * id has already passed it: an adopted pane can run in a directory the card
 * does not name, and refusing it reads as "no record", which never sleeps.
 */
export function paneHolder(
  panePid: number | null,
  holders: readonly SessionHolder[],
  cwd: string,
  real?: (dir: string) => string,
  sessionId?: string
): SessionHolder | null {
  if (panePid === null) return null
  const holder = holders.find((h) => h.pid === panePid)
  if (!holder) return null
  if (sessionId !== undefined && holder.sessionId === sessionId && holder.kind !== 'bg') return holder
  return isPaneAgent(holder, cwd, real) ? holder : null
}

/** One process listing per sweep that nominated anybody; null when ps fails (see gatherSleepEvidence). */
export async function readProcTable(): Promise<Map<number, ProcRow> | null> {
  try {
    const { stdout } = await execFileAsync('ps', ['-axo', 'pid=,ppid=,command='], { maxBuffer: 16 * 1024 * 1024, timeout: 10_000 })
    return parsePsTable(stdout)
  } catch {
    return null
  }
}

async function mtimeOf(file: string): Promise<number | null> {
  try {
    return (await stat(file)).mtimeMs
  } catch {
    return null
  }
}

/**
 * The transcript's newest record, or a subagent's write under
 * <session>/subagents/. The main transcript's mtime is NOT a sign of life:
 * measured 2026-11-05, 36 of 37 idle agents had an mtime under an hour old on a
 * file with no new line for up to two days, so with an hour's window nothing
 * ever slept. It is only the fallback for a tail with no stamped record, where
 * it errs awake. Subagent files showed honest mtimes and stay on them.
 */
async function lastWriteOf(transcript: string, lines: readonly string[]): Promise<number | null> {
  const own = lastEntryAt(lines) ?? (await mtimeOf(transcript))
  const subDir = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents')
  let subs: string[] = []
  try {
    subs = (await readdir(subDir)).filter((name) => name.endsWith('.jsonl'))
  } catch {
    // No background agents ever ran in this session.
  }
  const times = await Promise.all(subs.map((name) => mtimeOf(path.join(subDir, name))))
  const all = [own, ...times].filter((t): t is number => t !== null)
  return all.length > 0 ? Math.max(...all) : null
}

/** The transcript's last `bytes`, as whole lines. */
export async function tailLines(file: string, bytes = 512 * 1024): Promise<string[]> {
  try {
    const handle = await open(file, 'r')
    try {
      const { size } = await handle.stat()
      const start = Math.max(0, size - bytes)
      const buffer = Buffer.alloc(size - start)
      await handle.read(buffer, 0, buffer.length, start)
      const lines = buffer.toString('utf8').split('\n')
      return start > 0 ? lines.slice(1) : lines
    } finally {
      await handle.close()
    }
  } catch {
    return []
  }
}

/**
 * Everything quietSince needs for one nominee. `procs === null` (ps failed)
 * reads as running work, so a failed listing can never be what lets a sleep
 * through.
 */
export async function gatherSleepEvidence(input: {
  holder: SessionHolder | null
  holders: readonly SessionHolder[]
  procs: ProcTable | null
  transcript: string
  now: number
}): Promise<SleepEvidence> {
  const { holder, holders, procs, transcript, now } = input
  const claude = holder ? { status: holder.status ?? null, since: holder.statusSince ?? null } : null
  const running = !holder ? [] : procs ? runningWorkUnder(holder.pid, procs, holders) : ['(process list unreadable)']
  const lines = await tailLines(transcript)
  return { claude, running, lastWrite: await lastWriteOf(transcript, lines), loop: loopStateOf(lines, now) }
}
