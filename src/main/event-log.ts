// Append-only cross-workspace observability log (~/.cookrew/events.jsonl),
// per note observability-event-log-spec. Every mutating store op flows here
// through the store's single emit choke-point; consumers are the toast feed,
// the metrics/history panel, and the derived agent roster.
//
// Guardrails: writes are BUFFERED and flushed on a short timer (never block
// PTY streams or the render loop), the file rolls at a size cap keeping N
// rotated files, and events carry METADATA ONLY — never prompt/reply text.
//
// Reads: each file is held as where its rows are, by type (event-index.ts),
// and a read parses the rows of the types it asks for, once. A rotated file
// never changes; the live one is read on from where it stood. So a read costs
// the rows of its types, not the log, and one walks newest-first and stops at
// its limit. Rows are SHARED objects — callers serialise them, never mutate.

import { EventEmitter } from 'node:events'
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from 'node:fs'
import path from 'node:path'
import { cookrewHome } from './cookrew-home'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from './atomic-file'
import { IndexedFile, parseLine, type Wanted } from './event-index'

export type EventActor = 'orch' | 'agent' | 'user'

export interface CookrewEvent {
  /** e.g. 'terminal.recruited', 'workspace.switched' — see note for the set. */
  type: string
  entityId: string
  entityName: string
  workspaceId: string
  workspaceName: string
  actor: EventActor
  /** Epoch ms. */
  timestamp: number
  /** Brief metadata (preset, target names) — never conversation content. */
  details?: string
  /**
   * How long the thing this event reports on TOOK, in milliseconds. Optional
   * and absent — not null, not zero — on every untimed event, which is most
   * of them: the log records that a note was created, not how long creating
   * it took. Consumers derive P50/P95/P98 from the events that carry one and
   * must keep working unchanged against the ones that do not.
   *
   * A duration is a count of milliseconds and nothing else. Emitters drop a
   * value that is not finite and non-negative rather than let a NaN reach a
   * percentile, where it would skew every number ranked above it.
   */
  durationMs?: number
}

export interface EventQuery {
  workspaceId?: string
  /** Exact type, or a 'terminal.' style prefix filter. */
  type?: string
  /** Exact-type set (Velvet's filter shape); OR-ed with `type` when both set. */
  types?: string[]
  /** Epoch ms range, inclusive since / exclusive until. */
  since?: number
  until?: number
  /** Newest-last cap applied after filtering. */
  limit?: number
  /**
   * The newest N of EACH event type, applied after filtering and before
   * `limit`: one busy type cannot crowd another out of a read of several.
   * Read as `limit` is: zero or less is nothing, a fraction rounds down,
   * NaN and +Infinity are no cap.
   */
  limitPerType?: number
  /**
   * Only the newest matching row of each entity (when each card was last touched), whatever its
   * type; `limit` then caps the entities, the newest kept. `limitPerType` does not apply.
   */
  latestPerEntity?: boolean
}

interface EventLogOptions {
  /** Roll the live file past this size. */
  maxBytes?: number
  /** Rotated files kept (events.1.jsonl … events.N.jsonl). */
  keepFiles?: number
  /** Buffer window before an async batched write. */
  flushMs?: number
}

const DEFAULTS = { maxBytes: 4 * 1024 * 1024, keepFiles: 3, flushMs: 200 }

function matches(event: CookrewEvent, query: EventQuery): boolean {
  if (query.workspaceId !== undefined && event.workspaceId !== query.workspaceId) return false
  if (query.type !== undefined || query.types !== undefined) {
    const single =
      query.type !== undefined &&
      (event.type === query.type ||
        (query.type.endsWith('.') && event.type.startsWith(query.type)))
    const listed = query.types !== undefined && query.types.includes(event.type)
    if (!single && !listed) return false
  }
  if (query.since !== undefined && event.timestamp < query.since) return false
  if (query.until !== undefined && event.timestamp >= query.until) return false
  return true
}

/** The types a read can match, as matches() reads `type` and `types`: every type when it names none. */
function wantedBy(query: EventQuery): Wanted {
  const { type, types } = query
  if (type === undefined && types === undefined) return () => true
  const listed = types === undefined ? null : new Set(types)
  const prefix = type !== undefined && type.endsWith('.') ? type : null
  return (candidate) =>
    (type !== undefined && (candidate === type || (prefix !== null && candidate.startsWith(prefix)))) ||
    (listed !== null && listed.has(candidate))
}

/**
 * The newest `limit` matches, oldest first: what filtering everything and
 * keeping the tail returned, found by walking from the newest row backwards
 * and stopping as soon as enough are held.
 */
function newestMatches(rows: Iterable<CookrewEvent>, query: EventQuery, limit: number): CookrewEvent[] {
  const collected: CookrewEvent[] = []
  if (!(collected.length < limit)) return collected
  for (const event of rows) {
    if (!matches(event, query)) continue
    collected.push(event)
    if (!(collected.length < limit)) break
  }
  return collected.reverse()
}

/**
 * The newest `perType` matches of each type, oldest first. With an exact
 * `types` list (and no prefix `type`) the walk stops once every listed type is
 * full; otherwise it reads to the oldest row, as an unlimited query does.
 */
function newestPerType(rows: Iterable<CookrewEvent>, query: EventQuery, perType: number): CookrewEvent[] {
  const taken = new Map<string, number>()
  const listed = query.type === undefined && query.types !== undefined ? new Set(query.types) : null
  let full = 0
  const collected: CookrewEvent[] = []
  for (const event of rows) {
    if (listed !== null && full >= listed.size) break
    if (!matches(event, query)) continue
    const n = taken.get(event.type) ?? 0
    if (n >= perType) continue
    taken.set(event.type, n + 1)
    if (n + 1 === perType) full += 1
    collected.push(event)
  }
  return collected.reverse()
}

/** The newest match of each entity, oldest first, at most `limit` of them. */
function newestPerEntity(rows: Iterable<CookrewEvent>, query: EventQuery, limit: number): CookrewEvent[] {
  const newest = new Map<string, CookrewEvent>()
  if (!(newest.size < limit)) return []
  for (const event of rows) {
    if (newest.has(event.entityId) || !matches(event, query)) continue
    newest.set(event.entityId, event)
    if (!(newest.size < limit)) break
  }
  return [...newest.values()].reverse()
}

/**
 * Emits 'event' with each appended CookrewEvent (renderer + mobile SSE
 * broadcast hook) in append order, before the batched write lands.
 */
export class EventLog extends EventEmitter {
  private buffer: string[] = []
  private flushTimer: NodeJS.Timeout | null = null
  private readonly opts: Required<EventLogOptions>
  /** The log's files as they were last read, oldest first: what exists now is found among them on every read. */
  private held: readonly IndexedFile[] = []

  constructor(
    private file = path.join(cookrewHome(), 'events.jsonl'),
    options: EventLogOptions = {}
  ) {
    super()
    // Rotated names are made by replacing the suffix; without it every
    // rotated name would BE the live file.
    if (!file.endsWith('.jsonl')) throw new Error(`EventLog file must end in .jsonl: ${file}`)
    this.opts = { ...DEFAULTS, ...options }
  }

  append(event: CookrewEvent): void {
    this.buffer.push(JSON.stringify(event))
    this.emit('event', event)
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => this.flush(), this.opts.flushMs)
    }
  }

  /** Drain the buffer to disk now (also called on app quit). */
  flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    if (this.buffer.length === 0) return
    const lines = this.buffer
    this.buffer = []
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: PRIVATE_DIR_MODE })
      this.rotateIfNeeded()
      appendFileSync(this.file, lines.join('\n') + '\n', { encoding: 'utf8', mode: PRIVATE_FILE_MODE })
    } catch (error) {
      console.error('Event log write failed:', error)
    }
  }

  private rotated(n: number): string {
    return this.file.replace(/\.jsonl$/, `.${n}.jsonl`)
  }

  /** events.jsonl → events.1.jsonl → … → events.N.jsonl (oldest dropped). */
  private rotateIfNeeded(): void {
    try {
      if (!existsSync(this.file) || statSync(this.file).size < this.opts.maxBytes) return
      for (let n = this.opts.keepFiles - 1; n >= 1; n -= 1) {
        if (existsSync(this.rotated(n))) renameSync(this.rotated(n), this.rotated(n + 1))
      }
      renameSync(this.file, this.rotated(1))
    } catch (error) {
      console.error('Event log rotation failed:', error)
    }
  }

  /**
   * The log's files as they stand now, oldest first: the rotated ones, then
   * the live one. Each is the one already held when it has not changed (a
   * rotation renames a file and leaves it what it was), read on when it grew,
   * read from its start when it is new. What is held of a file that is gone
   * is dropped.
   */
  private files(wanted: Wanted): readonly IndexedFile[] {
    const names = [this.file]
    for (let n = 1; n <= this.opts.keepFiles; n += 1) names.unshift(this.rotated(n))
    const known = this.held
    this.held = names.flatMap((name) => IndexedFile.at(name, known, wanted) ?? [])
    return this.held
  }

  /** Every row of the wanted types, newest first: the lines not yet written, then each file from the live one back. */
  private *newestFirst(wanted: Wanted): Generator<CookrewEvent> {
    const files = this.files(wanted)
    for (let i = this.buffer.length - 1; i >= 0; i -= 1) {
      const event = parseLine(this.buffer[i])
      if (event !== null && wanted(event.type)) yield event
    }
    for (let f = files.length - 1; f >= 0; f -= 1) yield* files[f].newestFirst(wanted)
  }

  /** Filtered events, oldest first; `limit` keeps the NEWEST matches. */
  query(query: EventQuery = {}): CookrewEvent[] {
    const rows = this.newestFirst(wantedBy(query))
    // NaN and +Infinity never trimmed anything (the old `length > limit`
    // test is false for both), so they are no limit here; every other value,
    // -Infinity included, trims exactly as the old tail slice did.
    const { limit, limitPerType } = query
    const capped = limit !== undefined && !Number.isNaN(limit) && limit !== Infinity
    if (query.latestPerEntity === true) return newestPerEntity(rows, query, capped ? limit : Infinity)
    // As `limit` reads it: NaN and +Infinity are no cap; zero or less is
    // nothing; a fraction rounds down — never an unbounded read by accident.
    if (limitPerType !== undefined && !Number.isNaN(limitPerType) && limitPerType !== Infinity) {
      const perType = Math.floor(limitPerType)
      if (perType <= 0) return []
      const each = newestPerType(rows, query, perType)
      return capped ? each.slice(Math.max(0, each.length - Math.max(0, limit))) : each
    }
    if (capped) {
      return newestMatches(rows, query, limit)
    }
    return [...rows].reverse().filter((e) => matches(e, query))
  }

  /** Metric counts by event type over the same filter. */
  count(query: EventQuery = {}): Record<string, number> {
    const counts: Record<string, number> = {}
    for (const e of [...this.newestFirst(wantedBy(query))].reverse()) {
      if (!matches(e, query)) continue
      counts[e.type] = (counts[e.type] ?? 0) + 1
    }
    return counts
  }
}
