// AN OPENCODE CARD'S SUBAGENTS (OpenCode's `task` tool, background tasks).
//
// OpenCode 2 keeps sessions in ~/.local/share/opencode/opencode.db: a child is
// a session_v2 row whose parent_id is the card's session (opencodeSessionId),
// and its messages are session_message rows ({agent, content: [reasoning |
// text | tool parts], finish, error, tokens}). Read with the sqlite3 CLI, as
// opencode-bind.ts does, ids passed as bound parameters; a database that
// cannot be read means no children, never an error. A child is
//   done     when its last message finished with 'stop'
//   failed   when it carries an error (an abort included), or went quiet for OPENCODE_STALL_MS
//   running  otherwise.

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { SubagentInfo, SubagentState } from '../shared/subagents'
import type { TraceBlock, TraceToolCall } from '../shared/trace-blocks'
import { defaultOpencodeDatabase } from './opencode-bind'
import { asRec, oneLine, stamp } from './subagents'

const run = promisify(execFile)

export const OPENCODE_STALL_MS = 10 * 60_000
const SESSION_ID = /^ses_[A-Za-z0-9]+$/

export interface OpencodeChildRow {
  readonly id: string
  readonly title: string | null
  readonly agent: string | null
  readonly created: number
  readonly updated: number
  readonly tokens: number
  readonly finish: string | null
  readonly error: string | null
  readonly lastType: string | null
  readonly lastText: string | null
  readonly lastTool: string | null
}

const CHILDREN_SQL = `select s.id as id, s.title as title, s.agent as agent, s.time_created as created, s.time_updated as updated,
  s.tokens_input + s.tokens_output + s.tokens_cache_read as tokens,
  json_extract(m.data, '$.finish') as finish, json_extract(m.data, '$.error.type') as error,
  json_extract(m.data, '$.content[#-1].type') as lastType, substr(json_extract(m.data, '$.content[#-1].text'), 1, 300) as lastText,
  json_extract(m.data, '$.content[#-1].name') as lastTool
from session_v2 s left join session_message m on m.session_id = s.id and m.seq = (select max(seq) from session_message where session_id = s.id)
where s.parent_id = @id order by s.time_created`

export function opencodeStateOf(row: OpencodeChildRow, now: number): SubagentState {
  if (row.error) return 'failed'
  if (row.finish === 'stop') return 'done'
  return now - row.updated < OPENCODE_STALL_MS ? 'running' : 'failed'
}

export function opencodeInfoOf(row: OpencodeChildRow, now: number): SubagentInfo {
  const title = (row.title ?? '').replace(/\s*\(@\w+ subagent\)\s*$/, '')
  return {
    id: row.id,
    type: row.agent || 'subagent',
    description: oneLine(title || 'OpenCode subagent', 200),
    background: /^background:/i.test(title),
    state: opencodeStateOf(row, now),
    startedAt: row.created,
    lastAt: row.updated,
    tokens: row.tokens,
    latest: row.error ? `stopped: ${row.error}` : row.lastType === 'tool' && row.lastTool ? row.lastTool : oneLine(row.lastText ?? '')
  }
}

/** A child's messages as one exchange: the first user text, every tool call, the closing text. */
export function opencodeBlockOf(id: string, rows: readonly { type: string; data: string }[], now: number, updated: number): TraceBlock | null {
  let prompt = ''
  let reply = ''
  let startedAt = 0
  let endedAt = 0
  let finish: string | null = null
  let error: string | null = null
  const activity: TraceToolCall[] = []
  for (const row of rows) {
    let data: Record<string, unknown> | null
    try {
      data = asRec(JSON.parse(row.data))
    } catch {
      continue
    }
    if (!data) continue
    const time = asRec(data.time)
    const created = typeof time?.created === 'number' ? time.created : 0
    if (!startedAt && created) startedAt = created
    if (created) endedAt = Math.max(endedAt, created)
    if (row.type === 'user') {
      if (!prompt && typeof data.text === 'string') prompt = data.text
      continue
    }
    finish = typeof data.finish === 'string' ? data.finish : finish
    error = typeof asRec(data.error)?.type === 'string' ? (asRec(data.error)?.type as string) : error
    const texts: string[] = []
    for (const part of Array.isArray(data.content) ? data.content : []) {
      const p = asRec(part)
      if (p?.type === 'text' && typeof p.text === 'string' && p.text.trim()) texts.push(p.text)
      if (p?.type === 'tool') {
        const state = asRec(p.state)
        const out = state?.output ?? asRec((Array.isArray(state?.content) ? state.content : [])[0])?.text
        activity.push({ tool: String(p.name ?? 'tool'), args: JSON.stringify(state?.input ?? {}).slice(0, 400), result: typeof out === 'string' ? out.slice(0, 600) : '' })
      }
    }
    if (texts.length > 0) reply = texts.join('\n\n')
  }
  if (!prompt && activity.length === 0 && !reply) return null
  const state = opencodeStateOf({ id, title: null, agent: null, created: startedAt, updated, tokens: 0, finish, error, lastType: null, lastText: null, lastTool: null }, now)
  return {
    id: `opencode-child-${id}`,
    index: 1,
    prompt,
    reply: reply || (error ? `Stopped: ${error}` : ''),
    activity,
    startedAt,
    endedAt: endedAt || startedAt,
    final: state !== 'running',
    ...(state === 'failed' ? { outcome: 'failed' as const } : {})
  }
}

async function query<T>(database: string, id: string, sql: string): Promise<T[] | null> {
  try {
    const { stdout } = await run('sqlite3', ['-readonly', '-json', database, '-cmd', `.parameter set @id '${id}'`, sql], { timeout: 8000, maxBuffer: 64 * 1024 * 1024 })
    const text = stdout.trim()
    return text ? (JSON.parse(text) as T[]) : []
  } catch {
    return null
  }
}

export class OpencodeChildReader {
  private readonly lists = new Map<string, { key: string; rows: OpencodeChildRow[] }>()

  constructor(private readonly database: string = defaultOpencodeDatabase()) {}

  /** The file whose changes move a card's children: watched for a child transcript (latest-watch). */
  get databaseFile(): string {
    return this.database
  }

  async read(sessionId: string, now: number = Date.now()): Promise<SubagentInfo[]> {
    if (!SESSION_ID.test(sessionId)) return []
    // OpenCode writes through a WAL: a change shows in either file.
    const key = `${await stamp(this.database)}|${await stamp(`${this.database}-wal`)}`
    if (key.startsWith('null')) return []
    const hit = this.lists.get(sessionId)
    const rows = hit && hit.key === key ? hit.rows : await query<OpencodeChildRow>(this.database, sessionId, CHILDREN_SQL)
    if (rows === null) return []
    this.lists.set(sessionId, { key, rows })
    return rows.filter((r) => SESSION_ID.test(r.id)).map((r) => opencodeInfoOf(r, now))
  }

  async block(childId: string, now: number = Date.now()): Promise<TraceBlock | null> {
    if (!SESSION_ID.test(childId)) return null
    const rows = await query<{ type: string; data: string }>(this.database, childId, 'select type, data from session_message where session_id = @id order by seq')
    const meta = await query<{ updated: number }>(this.database, childId, 'select time_updated as updated from session_v2 where id = @id')
    return rows ? opencodeBlockOf(childId, rows, now, meta?.[0]?.updated ?? 0) : null
  }
}
