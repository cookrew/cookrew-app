/**
 * AN ARTIFACT WITH VERSIONS AND FEEDBACK (design docs/artifact-mcp-design-2026-12-22).
 *
 * An agent hands work to a person: it publishes an artifact, each publish is a
 * new VERSION that never changes after (its bytes are the file store's, named
 * by sha256), and the person's feedback is THREADS that each belong to the
 * version they were opened on. A newer version does not carry an older one's
 * threads over: they stay where they were said, read-only with that version.
 *
 * The threads are a log of events, folded here; nothing is ever rewritten.
 * Pure: the machine keeps the files (main/artifact-book.ts).
 */

export const ARTIFACT_KINDS = ['html', 'markdown', 'file'] as const
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number]

export const TITLE_MAX = 120
export const BODY_MAX = 4000
export const QUOTE_MAX = 1000
export const NOTE_MAX = 300

export interface ArtifactMeta {
  readonly id: string
  readonly title: string
  readonly kind: ArtifactKind
  readonly workspaceId: string
  /** The card that shows the newest version; null once it is gone and before the first is made. */
  readonly cardId: string | null
  /** Who published the first version: an agent's name. */
  readonly createdBy: string
  /** That agent's card id: who "Ask to read" asks. Absent on an artifact of a test or an older book. */
  readonly createdById?: string
  readonly createdAt: number
}

export interface ArtifactVersion {
  /** 1, 2, 3 … in the order they were published. */
  readonly n: number
  readonly sha256: string
  readonly name: string
  readonly mime: string
  readonly size: number
  readonly by: string
  readonly at: number
  readonly note?: string
}

export type Anchor =
  | { readonly kind: 'artifact' }
  | { readonly kind: 'text'; readonly quote: string; readonly prefix?: string; readonly suffix?: string }
  | { readonly kind: 'mark'; readonly box: readonly [number, number, number, number]; readonly description: string; readonly underText?: string }

export type AuthorKind = 'person' | 'agent'

export interface Post {
  readonly id: string
  readonly author: string
  readonly authorKind: AuthorKind
  readonly body: string
  readonly at: number
}

export interface Thread {
  readonly id: string
  readonly version: number
  readonly anchor: Anchor
  readonly status: 'open' | 'resolved'
  readonly posts: readonly Post[]
  readonly openedAt: number
  /** The newest post's time, or the resolve's: what "since" compares with. */
  readonly changedAt: number
}

export type ThreadEvent =
  | { readonly t: 'open'; readonly id: string; readonly version: number; readonly anchor: Anchor; readonly post: Post }
  | { readonly t: 'post'; readonly thread: string; readonly post: Post }
  | { readonly t: 'resolve'; readonly thread: string; readonly by: string; readonly at: number }
  | { readonly t: 'reopen'; readonly thread: string; readonly by: string; readonly at: number }

/** The threads a log of events says, oldest first. An event about a thread never opened is skipped. */
export function foldThreads(events: readonly ThreadEvent[]): Thread[] {
  const threads = new Map<string, Thread>()
  for (const e of events) {
    if (e.t === 'open') {
      if (threads.has(e.id)) continue
      threads.set(e.id, { id: e.id, version: e.version, anchor: e.anchor, status: 'open', posts: [e.post], openedAt: e.post.at, changedAt: e.post.at })
      continue
    }
    const held = threads.get(e.thread)
    if (!held) continue
    if (e.t === 'post') {
      if (held.posts.some((p) => p.id === e.post.id)) continue
      threads.set(held.id, { ...held, posts: [...held.posts, e.post], changedAt: Math.max(held.changedAt, e.post.at) })
    } else {
      threads.set(held.id, { ...held, status: e.t === 'resolve' ? 'resolved' : 'open', changedAt: Math.max(held.changedAt, e.at) })
    }
  }
  return [...threads.values()]
}

const text = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed.slice(0, max)
}

const unit = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null

/** An anchor as said by a device or an agent, checked; null when it is not one. Absent: the whole artifact. */
export function readAnchor(raw: unknown): Anchor | null {
  if (raw === undefined || raw === null) return { kind: 'artifact' }
  if (typeof raw !== 'object') return null
  const a = raw as Record<string, unknown>
  if (a.kind === 'artifact') return { kind: 'artifact' }
  if (a.kind === 'text') {
    const quote = text(a.quote, QUOTE_MAX)
    if (quote === null) return null
    const prefix = typeof a.prefix === 'string' ? a.prefix.slice(-200) : undefined
    const suffix = typeof a.suffix === 'string' ? a.suffix.slice(0, 200) : undefined
    return { kind: 'text', quote, ...(prefix ? { prefix } : {}), ...(suffix ? { suffix } : {}) }
  }
  if (a.kind === 'mark') {
    const box = Array.isArray(a.box) ? a.box.map(unit) : []
    const description = text(a.description, NOTE_MAX)
    if (box.length !== 4 || box.some((v) => v === null) || description === null) return null
    const [x0, y0, x1, y1] = box as number[]
    const underText = text(a.underText, QUOTE_MAX)
    return {
      kind: 'mark',
      box: [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)],
      description,
      ...(underText ? { underText } : {})
    }
  }
  return null
}

/** A post's words, trimmed and capped; null when there are none. */
export const readBody = (raw: unknown): string | null => text(raw, BODY_MAX)

/** An artifact's title: one line, capped; null when there is none. */
export const readTitle = (raw: unknown): string | null =>
  typeof raw === 'string' ? text(raw.replace(/\s+/g, ' '), TITLE_MAX) : null

/** The unresolved threads of one version. */
export const openOn = (threads: readonly Thread[], version: number): number =>
  threads.filter((t) => t.version === version && t.status === 'open').length
