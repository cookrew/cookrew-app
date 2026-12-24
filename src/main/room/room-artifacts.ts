import type http from 'node:http'
import { readJson, respondJson } from '../mobile-http'
import { guestRouteOf, type GuestRouteName } from '../../shared/room-guest-routes'
import type { BrowserHandoff } from '../../shared/browser-handoff'
import { ArtifactError, type ArtifactBook } from '../artifact-book'
import type { ArtifactDesk } from '../artifact-desk'
import type { ArtifactHandoffs } from '../artifact-handoffs'
import type { ArtifactFileRef } from '../artifact-view'
import { serveArtifactFile } from '../artifact-serve'
import type { RoomService } from './room-service'
import { refusedCaller, stateRefusal, type RoomCaller, type RoomCallerAnswer } from './routes'

/**
 * ARTIFACTS IN A ROOM (design docs/artifact-mcp-design-2026-12-22 · B6). An agent of the room
 * hands an artifact to one member (the `handoff` tool's `to`); that member sees it as "needs you"
 * in their own app, reads it, comments and hands it back, and the agent reads the threads with
 * feedback_list. Behind the room's door, as its cards are (card-routes.ts):
 *
 *   GET  /api/room/handoffs                      the open handoffs handed to the caller
 *   POST /api/room/handoffs/:card/handback       { outcome: done | declined }: the recipient's only
 *   GET  /api/room/artifacts/:card               versions and threads (artifact-desk.ts · detail)
 *   GET  /api/room/artifacts/:card/file          the shown version's bytes (range, ETag)
 *   POST /api/room/artifacts/:card/threads       { version?, anchor?, body }: the caller its author
 *   POST /api/room/artifacts/threads/:id/posts   { body }
 *   POST /api/room/artifacts/threads/:id/status  { resolve }
 *
 * ONLY THE ROOM'S WORKSPACE. An artifact is answered when its card is in the workspace the room
 * works in and the book files it there; anything else reads "not found", as a card of another
 * workspace does. Who wrote a comment is the door's answer, never the body's. Every change checks
 * the member again on a list read in the last 2 s, and that the room is open.
 *
 * Switching the card to another version and "Ask to read" stay the owner's: the first changes what
 * everyone in the room is shown, the second prompts the agent. A member hands back instead.
 */

export interface RoomArtifactDeps {
  readonly book: ArtifactBook
  readonly desk: ArtifactDesk
  readonly handoffs: ArtifactHandoffs
  /** The workspace the room works in; null while the room has no agent card. */
  readonly workspaceId: () => string | null
  /** The artifact card's shown file, checked as the owner's devices read it (artifact-view.ts · artifactRef). */
  readonly fileOf: (cardId: string) => ArtifactFileRef | null
}

type Answer = { readonly status: number; readonly body: unknown }
const notFound: Answer = { status: 404, body: { error: 'Not found' } }
const BODY_MAX = 64 * 1024
const ROUTES: ReadonlySet<GuestRouteName> = new Set(['handoffs', 'handback', 'artifact', 'artifact-file', 'artifact-comment', 'thread-post', 'thread-status'])

export const isArtifactRoomPath = (pathname: string): boolean =>
  pathname === '/api/room/handoffs' || pathname.startsWith('/api/room/handoffs/') || pathname.startsWith('/api/room/artifacts/')

export interface RoomArtifacts {
  handoffs(caller: RoomCaller): BrowserHandoff[]
  handBack(cardId: string, outcome: unknown, caller: RoomCaller): Answer
  detail(cardId: string): Answer
  file(cardId: string): ArtifactFileRef | null
  comment(cardId: string, body: unknown, caller: RoomCaller): Answer
  thread(threadId: string, what: 'posts' | 'status', body: unknown, caller: RoomCaller): Answer
}

/** Is a handoff the caller's to answer: handed to them by name, or, for the owner, to no one by name. */
const mine = (h: { readonly to?: string }, caller: RoomCaller): boolean =>
  h.to === caller.username || (caller.role === 'owner' && h.to === undefined)

export function createRoomArtifacts(deps: RoomArtifactDeps): RoomArtifacts {
  /** The card's artifact, when it is the room's. */
  const inRoom = (cardId: string): boolean => {
    const ws = deps.workspaceId()
    const record = ws === null ? null : deps.book.byCard(cardId)
    return record !== null && record.meta.workspaceId === ws
  }
  const said = (error: unknown): Answer => {
    if (error instanceof ArtifactError) return { status: error.code === 'not_found' ? 404 : 400, body: { error: error.message } }
    throw error
  }
  const fields = (body: unknown): Record<string, unknown> => (body && typeof body === 'object' ? (body as Record<string, unknown>) : {})

  return {
    handoffs: (caller) => deps.handoffs.listed().filter((h) => mine(h, caller)),
    handBack(cardId, outcome, caller) {
      if (outcome !== 'done' && outcome !== 'declined') return { status: 400, body: { error: 'outcome is done or declined' } }
      // One card may be handed to several people at once: each hands back their own.
      const theirs = (h: { readonly to?: string }): boolean => mine(h, caller)
      if (!deps.handoffs.pending().some((h) => h.cardId === cardId && theirs(h))) return notFound
      return { status: 200, body: { ok: deps.handoffs.finish(cardId, outcome, caller.username, theirs) } }
    },
    detail(cardId) {
      const detail = inRoom(cardId) ? deps.desk.detail(cardId) : null
      if (!detail) return notFound
      // A version's address on the sandbox's disk is no member's business: they read it through /file.
      const versions = detail.versions.map(({ url: _url, ...rest }) => rest)
      return { status: 200, body: { ...detail, versions } }
    },
    file: (cardId) => (inRoom(cardId) ? deps.fileOf(cardId) : null),
    comment(cardId, body, caller) {
      if (!inRoom(cardId)) return notFound
      try {
        return { status: 200, body: deps.desk.comment(cardId, fields(body), caller.username) }
      } catch (error) {
        return said(error)
      }
    },
    thread(threadId, what, body, caller) {
      const record = deps.book.get(threadId.split('.')[0] ?? '')
      if (!record?.meta.cardId || !inRoom(record.meta.cardId)) return notFound
      const said0 = fields(body)
      // Resolving or reopening a thread is its author's, or the owner's: a member may say what they think in
      // anyone's thread, but not close one somebody else opened.
      if (what === 'status' && caller.role !== 'owner') {
        const thread = deps.book.threads(record.meta.id).find((t) => t.id === threadId)
        if (!thread) return notFound
        if (thread.posts[0]?.author !== caller.username) return { status: 403, body: { error: 'Only who opened this thread, or the room\'s owner, resolves it.' } }
      }
      try {
        return what === 'posts'
          ? { status: 200, body: deps.desk.reply(threadId, said0.body, caller.username) }
          : { status: 200, body: deps.desk.resolve(threadId, said0.resolve === true, caller.username) }
      } catch (error) {
        return said(error)
      }
    }
  }
}

/** One of the room's artifact routes, answered; false when the path is not one. */
export async function handleArtifactRoute(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  url: URL,
  deps: { readonly room: RoomService; readonly artifacts: RoomArtifacts | null; readonly caller: (options?: { readonly fresh?: boolean }) => Promise<RoomCallerAnswer> }
): Promise<boolean> {
  if (!isArtifactRoomPath(url.pathname)) return false
  const method = (request.method ?? 'GET').toUpperCase()
  const hit = guestRouteOf(method, `${url.pathname.slice(1)}${url.search}`)
  const artifacts = deps.artifacts
  if (hit === null || !ROUTES.has(hit.name) || artifacts === null) {
    respondJson(response, 404, notFound.body)
    return true
  }
  const changes = method === 'POST'
  const caller = await deps.caller(changes ? { fresh: true } : undefined)
  if (refusedCaller(response, caller) || caller === null || caller === 'unchecked') return true
  deps.room.seen(caller.username)
  const answer = (a: Answer): true => {
    respondJson(response, a.status, a.body)
    return true
  }
  // Only while the room is open, reads too: a read on the state the registry gave in the last 30 s, a change on a fresh one.
  const refused = await stateRefusal(deps.room, caller.role, changes ? { refresh: true } : undefined)
  if (refused !== null) return answer(refused)
  const id = hit.cardId ?? ''
  if (hit.name === 'handoffs') return answer({ status: 200, body: artifacts.handoffs(caller) })
  if (hit.name === 'artifact') return answer(artifacts.detail(id))
  if (hit.name === 'artifact-file') {
    const ref = artifacts.file(id)
    if (ref === null) return answer(notFound)
    // Bytes, never a page: the relays refuse an answer typed as one (relay/src/canvas-policy.ts · isPageType),
    // and the member's app knows the type from the card and checks the sha256 itself.
    await serveArtifactFile(request, response, { ...ref, mime: 'application/octet-stream' })
    return true
  }
  let body: unknown
  try {
    body = await readJson<unknown>(request, BODY_MAX)
  } catch {
    return answer({ status: 400, body: { error: 'The request could not be read.' } })
  }
  if (response.destroyed || response.writableEnded) return true
  if (hit.name === 'handback') return answer(artifacts.handBack(id, (body as { outcome?: unknown } | null)?.outcome, caller))
  if (hit.name === 'artifact-comment') return answer(artifacts.comment(id, body, caller))
  return answer(artifacts.thread(id, hit.name === 'thread-post' ? 'posts' : 'status', body, caller))
}
