import { pathToFileURL } from 'node:url'
import { readAnchor, readBody, type Thread } from '../shared/artifact-book'
import { ArtifactError, type ArtifactBook, type ArtifactRecord } from './artifact-book'
import type { ArtifactHandoff, ArtifactHandoffs } from './artifact-handoffs'

/**
 * THE PERSON'S SIDE OF AN ARTIFACT (design docs/artifact-mcp-design-2026-12-22 · B3):
 * what the HITL box and the artifact's full view read and do, by the card that
 * shows it. The owner's own devices only (the routes check the pairing).
 *
 *   detail     the versions, every version's threads, the open handoff
 *   comment    a thread on a version: the whole artifact, or quoted text
 *   reply      a post in a thread; resolve / reopen
 *   view       the card shows another version (an older one, to read it)
 *   askRead    the person asks the agent to read the feedback: a waiting
 *              handoff is handed back; else the agent that published it gets
 *              ONE fixed line (who, which version, how many open), never the
 *              feedback's words, which it reads itself with feedback_list.
 *
 * Writing feedback starts nothing: only askRead reaches an agent, and only
 * because the person pressed it.
 */

export interface DeskDeps {
  readonly book: ArtifactBook
  readonly handoffs: ArtifactHandoffs
  /** The person's name for their posts. */
  readonly person: () => string
  /** Points the card at a version (artifact-host.ts · show, as the owner). */
  readonly showVersion: (record: ArtifactRecord, n: number) => void
  /** Sends the agent one line as the owner's prompt, queued behind its turn; false when it could not. */
  readonly tellAgent: (agentId: string, text: string) => Promise<boolean>
  /** The card id of an agent of this workspace by its name, when there is exactly one. */
  readonly agentNamed: (workspaceId: string, name: string) => string | null
}

export interface DeskDetail {
  readonly artifactId: string
  readonly title: string
  readonly kind: string
  readonly head: number
  readonly agent: string
  readonly versions: ReadonlyArray<{ readonly n: number; readonly at: number; readonly by: string; readonly note?: string; readonly url: string; readonly open: number }>
  readonly threads: readonly Thread[]
  readonly handoff: ArtifactHandoff | null
}

export interface ArtifactDesk {
  detail(cardId: string): DeskDetail | null
  /** `author`: who wrote it, as the door knows them (a room member); absent: this machine's person. */
  comment(cardId: string, input: { version?: unknown; anchor?: unknown; body?: unknown }, author?: string): Thread
  reply(threadId: string, body: unknown, author?: string): Thread
  resolve(threadId: string, resolve: boolean, author?: string): Thread
  view(cardId: string, version: unknown): DeskDetail
  askRead(cardId: string, by: string): Promise<{ how: 'handed-back' | 'asked' }>
}

/** The one line "Ask to read" sends: never the feedback's words. */
export function askReadLine(person: string, record: ArtifactRecord, open: number): string {
  const head = record.versions.length
  const threads = open === 1 ? '1 open comment' : `${open} open comments`
  return `${person} asks you to read their feedback on the artifact "${record.meta.title}" (artifact_id ${record.meta.id}, newest version ${head}, ${threads}). ` +
    'Read it with feedback_list, then publish a new version or reply in the threads.'
}

export function createArtifactDesk(deps: DeskDeps): ArtifactDesk {
  const byCard = (cardId: string): ArtifactRecord => {
    const record = deps.book.byCard(cardId)
    if (!record) throw new ArtifactError('not_found', 'That card shows no artifact.')
    return record
  }
  const detailOf = (record: ArtifactRecord): DeskDetail => {
    const threads = deps.book.threads(record.meta.id)
    return {
      artifactId: record.meta.id,
      title: record.meta.title,
      kind: record.meta.kind,
      head: record.versions.length,
      agent: record.meta.createdBy,
      versions: record.versions.map((v) => ({
        n: v.n, at: v.at, by: v.by, ...(v.note ? { note: v.note } : {}),
        url: pathToFileURL(deps.book.versionPath(record.meta.id, v.n) ?? '').href,
        open: threads.filter((t) => t.version === v.n && t.status === 'open').length
      })),
      threads,
      // Handed to several people at once, the one shown here is the owner's, else the first.
      handoff: ((open) => open.find((h) => h.to === undefined) ?? open[0] ?? null)(deps.handoffs.pending().filter((h) => h.artifactId === record.meta.id))
    }
  }
  const threadArtifact = (threadId: string): ArtifactRecord => {
    const id = threadId.split('.')[0] ?? ''
    const record = deps.book.get(id)
    if (!record) throw new ArtifactError('not_found', 'No such thread.')
    return record
  }

  return {
    detail(cardId) {
      const record = deps.book.byCard(cardId)
      return record ? detailOf(record) : null
    },
    comment(cardId, input, author) {
      const record = byCard(cardId)
      const body = readBody(input.body)
      if (body === null) throw new ArtifactError('invalid', 'Write something to comment.')
      const anchor = readAnchor(input.anchor)
      if (anchor === null) throw new ArtifactError('invalid', 'That is not a place in the artifact.')
      const version = typeof input.version === 'number' && Number.isInteger(input.version) ? input.version : record.versions.length
      return deps.book.openThread(record.meta.id, { version, anchor, body, author: author ?? deps.person(), authorKind: 'person' })
    },
    reply(threadId, raw, author) {
      threadArtifact(threadId)
      const body = readBody(raw)
      if (body === null) throw new ArtifactError('invalid', 'Write something to reply.')
      return deps.book.reply(threadId, { body, author: author ?? deps.person(), authorKind: 'person' }).thread
    },
    resolve(threadId, resolve, author) {
      threadArtifact(threadId)
      return deps.book.setStatus(threadId, resolve ? 'resolve' : 'reopen', author ?? deps.person())
    },
    view(cardId, version) {
      const record = byCard(cardId)
      const n = typeof version === 'number' && Number.isInteger(version) ? version : record.versions.length
      if (n < 1 || n > record.versions.length) throw new ArtifactError('invalid', `There is no version ${n}.`)
      deps.showVersion(record, n)
      return detailOf(record)
    },
    async askRead(cardId, by) {
      const record = byCard(cardId)
      if (deps.handoffs.finish(cardId, 'done', by)) return { how: 'handed-back' }
      const agentId = record.meta.createdById ?? deps.agentNamed(record.meta.workspaceId, record.meta.createdBy)
      if (!agentId) throw new ArtifactError('not_found', `${record.meta.createdBy} is not on this canvas any more.`)
      const open = deps.book.threads(record.meta.id).filter((t) => t.status === 'open').length
      if (!(await deps.tellAgent(agentId, askReadLine(deps.person(), record, open)))) {
        throw new ArtifactError('refused', `${record.meta.createdBy} could not be asked right now.`)
      }
      return { how: 'asked' }
    }
  }
}
