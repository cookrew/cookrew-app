// A CODEX CARD'S SUBAGENTS (Codex's multi_agent tools: spawn_agent, wait_agent).
//
// A Codex child is a thread of its own with its own rollout under
// ~/.codex/sessions/YYYY/MM/DD/, whose first line (session_meta) names its
// parent: payload.parent_thread_id, or payload.source.subagent.thread_spawn.
// The parent is the card's bound rollout (codexSessionRef), whose own
// session_meta.id is the thread id children point at. A child is
//   done     when its last turn ended (task_complete after its last task_started)
//   failed   when that turn was aborted, or it went quiet mid-turn for CODEX_STALL_MS
//   running  otherwise.
// Its transcript is its rollout, read by Codex's own parser (stream-service).

import { open, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import type { SubagentInfo, SubagentState } from '../shared/subagents'
import { readFirstLine } from './codex-bind'
import { asRec, oneLine, parseLines, stamp, tail, timeOf, type Rec } from './subagents'

/** A Codex child that has written nothing for this long mid-turn is not running any more. */
export const CODEX_STALL_MS = 10 * 60_000
/** How many days of rollouts back from today a child may have started in. */
const DAYS_BACK = 7
const TAIL_BYTES = 256 * 1024

export interface CodexHeader {
  readonly id: string
  readonly parent: string | null
  readonly nickname: string | null
  readonly role: string | null
  /** When the thread began (session_meta's own timestamp): a long child's tail no longer holds it. */
  readonly at: number | null
}

/** A rollout's session_meta line: its thread id and, for a child, its parent's. */
export function codexHeaderOf(line: string | null): CodexHeader | null {
  if (!line) return null
  let rec: Rec | null
  try {
    rec = asRec(JSON.parse(line))
  } catch {
    return null
  }
  const p = asRec(rec?.payload)
  if (rec?.type !== 'session_meta' || !p || typeof p.id !== 'string') return null
  const spawn = asRec(asRec(asRec(p.source)?.subagent)?.thread_spawn)
  const parent = typeof p.parent_thread_id === 'string' ? p.parent_thread_id : typeof spawn?.parent_thread_id === 'string' ? spawn.parent_thread_id : null
  const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null)
  const when = Date.parse(String(p.timestamp ?? rec?.timestamp ?? ''))
  return { id: p.id, parent, nickname: str(p.agent_nickname) ?? str(spawn?.agent_nickname), role: str(spawn?.agent_role), at: Number.isFinite(when) ? when : null }
}

const textOf = (content: unknown): string =>
  Array.isArray(content) ? content.map((c) => (typeof asRec(c)?.text === 'string' ? (asRec(c)?.text as string) : '')).join('\n') : ''

/** A message the person (or the parent, for a child) sent: not a harness frame (<…>). */
const userText = (p: Rec | null): string | null => {
  if (p?.type !== 'message' || p.role !== 'user') return null
  const text = textOf(p.content).trim()
  return text.length > 0 && !text.startsWith('<') ? text : null
}

export interface CodexFacts {
  readonly startedAt: number
  readonly lastAt: number
  readonly ended: 'done' | 'failed' | null
  readonly tokens: number
  readonly latest: string
  readonly brief: string
}

/** What a child rollout's lines say. `lines` is its head (for the brief) and its tail. */
export function codexFactsOf(lines: readonly string[]): CodexFacts | null {
  const recs = parseLines(lines)
  const times = recs.map(timeOf).filter((t): t is number => t !== null)
  if (times.length === 0) return null
  let ended: 'done' | 'failed' | null = null
  let tokens = 0
  let latest = ''
  let brief = ''
  for (const rec of recs) {
    const p = asRec(rec.payload)
    if (!p) continue
    if (rec.type === 'event_msg') {
      if (p.type === 'task_started') ended = null
      else if (p.type === 'task_complete') ended = 'done'
      else if (p.type === 'turn_aborted') ended = 'failed'
      else if (p.type === 'token_count') {
        // The context its newest request used, as a Claude card counts it; Codex's total_token_usage sums every request.
        const info = asRec(p.info)
        const used = asRec(info?.last_token_usage)?.total_tokens ?? asRec(info?.total_token_usage)?.total_tokens
        if (typeof used === 'number') tokens = used
      }
      continue
    }
    if (rec.type !== 'response_item') continue
    if (!brief) brief = userText(p) ?? ''
    if (p.type === 'function_call' || p.type === 'custom_tool_call') {
      const name = typeof p.name === 'string' ? p.name : 'tool'
      latest = oneLine(`${name} ${argsLine(p)}`.trim())
    } else if (p.type === 'message' && p.role === 'assistant') {
      const said = textOf(p.content).trim()
      if (said) latest = oneLine(said)
    }
  }
  return { startedAt: times[0], lastAt: times[times.length - 1], ended, tokens, latest, brief }
}

function argsLine(p: Rec): string {
  if (typeof p.input === 'string') return p.input.split('\n').find((l) => l.trim() && !l.startsWith('***'))?.trim() ?? ''
  if (typeof p.arguments !== 'string') return ''
  try {
    const a = asRec(JSON.parse(p.arguments))
    const pick = a?.description ?? a?.cmd ?? a?.command ?? a?.path ?? a?.query
    return typeof pick === 'string' ? pick : Array.isArray(pick) ? pick.join(' ') : ''
  } catch {
    return ''
  }
}

export function codexStateOf(f: CodexFacts, mtimeMs: number, now: number): SubagentState {
  if (f.ended) return f.ended
  return now - mtimeMs < CODEX_STALL_MS ? 'running' : 'failed'
}

/** The day directories a child of a parent could live in: from the parent's own day (or a week back) to today. */
export function codexDayDirs(root: string, parentDayMs: number, now: number): string[] {
  const from = Math.max(parentDayMs, now - DAYS_BACK * 86_400_000)
  const out: string[] = []
  for (let t = from - 86_400_000; t <= now + 86_400_000; t += 86_400_000) {
    const d = new Date(t)
    const dir = path.join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
    if (!out.includes(dir)) out.push(dir)
  }
  return out
}

export class CodexChildReader {
  /** A rollout's first line never changes: its header is read once. */
  private readonly headers = new Map<string, CodexHeader | null>()
  private readonly facts = new Map<string, { key: string; facts: CodexFacts | null }>()
  /** Each child thread's rollout, for its transcript (subagentFileFor). */
  private readonly files = new Map<string, string>()

  /** The children of the thread whose rollout is `parentRollout`, newest last. */
  async read(parentRollout: string, now: number = Date.now()): Promise<SubagentInfo[]> {
    const parent = this.header(parentRollout)
    if (!parent) return []
    const root = path.resolve(parentRollout, '..', '..', '..', '..')
    const parentDay = parentDayOf(parentRollout) ?? now
    const out: SubagentInfo[] = []
    for (const dir of codexDayDirs(root, parentDay, now)) {
      let names: string[]
      try {
        names = await readdir(dir)
      } catch {
        continue
      }
      for (const name of names) {
        if (!name.endsWith('.jsonl')) continue
        const file = path.join(dir, name)
        const h = this.header(file)
        if (!h || h.parent !== parent.id) continue
        this.files.set(h.id, file)
        const st = await stat(file).catch(() => null)
        const f = st ? await this.factsOf(file) : null
        if (!st || !f) continue
        out.push({
          id: h.id,
          type: h.nickname ?? h.role ?? 'subagent',
          description: oneLine(f.brief || (h.role ?? 'Codex subagent'), 200),
          background: true,
          state: codexStateOf(f, st.mtimeMs, now),
          startedAt: h.at ?? f.startedAt,
          lastAt: f.lastAt,
          tokens: f.tokens,
          latest: f.latest
        })
      }
    }
    return out.sort((a, b) => a.startedAt - b.startedAt)
  }

  /** A child's rollout, once a read has seen it. */
  fileOf(childId: string): string | null {
    return this.files.get(childId) ?? null
  }

  private header(file: string): CodexHeader | null {
    if (!this.headers.has(file)) this.headers.set(file, codexHeaderOf(readFirstLine(file)))
    return this.headers.get(file) ?? null
  }

  private async factsOf(file: string): Promise<CodexFacts | null> {
    const key = await stamp(file)
    const hit = this.facts.get(file)
    if (hit && key !== null && hit.key === key) return hit.facts
    const lines = await tail(file, TAIL_BYTES)
    // The brief is the child's first words: in the tail while the file is small, else its head.
    const facts = codexFactsOf(lines)
    const withBrief = facts && !facts.brief ? { ...facts, brief: codexFactsOf(await headOf(file))?.brief ?? '' } : facts
    if (key !== null) this.facts.set(file, { key, facts: withBrief })
    return withBrief
  }
}

/** The date in a rollout's path: …/YYYY/MM/DD/rollout-…. */
function parentDayOf(file: string): number | null {
  const m = /(\d{4})[\\/](\d{2})[\\/](\d{2})[\\/][^\\/]+$/.exec(file)
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : null
}

async function headOf(file: string): Promise<string[]> {
  try {
    const h = await open(file, 'r')
    try {
      const buf = Buffer.alloc(TAIL_BYTES)
      const { bytesRead } = await h.read(buf, 0, TAIL_BYTES, 0)
      return buf.subarray(0, bytesRead).toString('utf8').split('\n').slice(0, -1)
    } finally {
      await h.close()
    }
  } catch {
    return []
  }
}
