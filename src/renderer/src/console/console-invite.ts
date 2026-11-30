/**
 * THE JOIN PAGE'S FLOW (docs/room-ux/panel-join.html): what someone holding a
 * room's invite link sees, and the one thing it lets them do.
 *
 *   no token here           unknown
 *   signed out              signed-out: SIGN IN, or create an account; both come back to /invite
 *   signed in               loading → preview (JOIN) | already (OPEN) | expired | ended | unknown | failed
 *   JOIN / OPEN             POST { accept: true } (idempotent for a member) → the room's sandbox opens
 *
 * The routes are the registry's (shared/room-invites.ts), asked with this
 * page's own session. The token is a path segment of the call and nothing else:
 * never logged, never in a query, let go once the link has said what it is.
 *
 * Pure of the DOM: the page (ConsoleInvite.tsx) draws `get()` and calls the acts.
 */
import { isRoomInviteToken, parseRoomInvitePreview, type RoomInvitePreview } from '../../../shared/room-invites'
import { parseRoomView, type RoomView } from '../../../shared/rooms'
import { isMachineId } from '../../../shared/machine-relay'
import type { Answer } from './console-session'

/** One authed call at the registry: this page's session as a bearer. Status 401 when there is none. */
export type InviteCall = (method: 'GET' | 'POST', path: string, body?: unknown) => Promise<Answer>

export type InviteState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'signed-out' }
  | { readonly kind: 'preview'; readonly preview: RoomInvitePreview; readonly joining: boolean; readonly line: string | null }
  | { readonly kind: 'already'; readonly preview: RoomInvitePreview; readonly joining: boolean; readonly line: string | null }
  | { readonly kind: 'expired' }
  | { readonly kind: 'ended' }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'joined'; readonly room: RoomView }

export const INVITE_WORDS = {
  invited: (owner: string): string => `@${owner} invited you to a room.`,
  invitedNoName: 'Someone invited you to a room.',
  signInWhy: 'Sign in to see which room it is, and join it.',
  already: 'You are in this room already.',
  expired: 'This invite has expired. Ask the owner for a new one.',
  ended: 'This sandbox has ended.',
  unknown: 'That invite link does not open anything any more. Ask the room’s owner for a new one.',
  offline: 'Cookrew could not be reached. Check your connection and try again.',
  limited: 'Too many tries for now. Try again in an hour.',
  full: 'That room is full.',
  tooManyRooms: 'Your account has reached its room limit. Leave another room before joining this one.',
  sandbox: 'A sandbox cannot join a room.',
  generic: 'That did not work. Try again in a moment.'
} as const

/** Fixed copy keeps request values out of error messages. */
function sentenceOf(answer: Answer): string {
  const body = typeof answer.body === 'object' && answer.body !== null ? (answer.body as { error?: unknown; usernames?: unknown }) : {}
  if (answer.status === 0) return INVITE_WORDS.offline
  if (answer.status === 429) return INVITE_WORDS.limited
  if (body.error === 'guest_full') return Array.isArray(body.usernames) && body.usernames.length > 0 ? INVITE_WORDS.tooManyRooms : INVITE_WORDS.full
  if (body.error === 'sandbox_device') return INVITE_WORDS.sandbox
  return INVITE_WORDS.generic
}

/** What a status says of the LINK, whatever was asked: the link is over, or this was something else. */
type LinkOver = { readonly kind: 'expired' } | { readonly kind: 'ended' } | { readonly kind: 'unknown' } | { readonly kind: 'signed-out' }
function linkOver(answer: Answer): LinkOver | null {
  if (answer.status === 401) return { kind: 'signed-out' }
  if (answer.status === 410) return { kind: 'expired' }
  if (answer.status === 409) return { kind: 'ended' }
  if (answer.status === 404) return { kind: 'unknown' }
  return null
}

export type LookAnswer = { readonly kind: 'preview'; readonly preview: RoomInvitePreview } | LinkOver | { readonly kind: 'failed'; readonly message: string }
export type JoinAnswer = { readonly kind: 'joined'; readonly room: RoomView } | LinkOver | { readonly kind: 'failed'; readonly message: string }

const invitePath = (token: string): string => `/v2/room-invites/${token}`

/** GET /v2/room-invites/:token — which room the link opens. */
export async function lookupInvite(call: InviteCall, token: string): Promise<LookAnswer> {
  if (!isRoomInviteToken(token)) return { kind: 'unknown' }
  const answer = await call('GET', invitePath(token)).catch((): Answer => ({ status: 0, body: null }))
  if (answer.status === 200) {
    const preview = parseRoomInvitePreview(answer.body)
    return preview === null ? { kind: 'failed', message: INVITE_WORDS.generic } : { kind: 'preview', preview }
  }
  return linkOver(answer) ?? { kind: 'failed', message: sentenceOf(answer) }
}

/** POST /v2/room-invites/:token { accept: true } — this account joins. */
export async function acceptInvite(call: InviteCall, token: string): Promise<JoinAnswer> {
  if (!isRoomInviteToken(token)) return { kind: 'unknown' }
  const answer = await call('POST', invitePath(token), { accept: true }).catch((): Answer => ({ status: 0, body: null }))
  if (answer.status === 200) {
    const room = parseRoomView(answer.body)
    return room === null || !isMachineId(room.deviceId) ? { kind: 'failed', message: INVITE_WORDS.generic } : { kind: 'joined', room }
  }
  return linkOver(answer) ?? { kind: 'failed', message: sentenceOf(answer) }
}

export interface InviteFlowDeps {
  /** The token this tab holds (console-invite-token.ts), or null. */
  readonly token: () => string | null
  /** Let go of it: the link has said what it is. */
  readonly forget: () => void
  readonly signedIn: () => boolean
  readonly call: InviteCall
  /** In the room: its sandbox, the way the console goes to a machine (console-runtime.ts · selectRoom). */
  readonly open: (room: RoomView) => void
}

export interface InviteFlow {
  get(): InviteState
  subscribe(listener: () => void): () => void
  /** Ask what the link opens (again, after a sign-in or a failure). */
  load(): Promise<void>
  /** JOIN, or OPEN for a member: accept, then go to the room's sandbox. */
  join(): Promise<void>
  /** Ignore responses after this view or its account has changed. */
  cancel(): void
}

export function createInviteFlow(deps: InviteFlowDeps): InviteFlow {
  const listeners = new Set<() => void>()
  let state: InviteState = { kind: 'loading' }
  // Each load or join is a turn; an answer that comes back for an older turn changes nothing.
  let turn = 0
  const set = (next: InviteState): void => {
    state = next
    for (const listener of listeners) listener()
  }
  const over = (kind: 'expired' | 'ended' | 'unknown'): void => {
    deps.forget()
    set({ kind })
  }

  const load = async (): Promise<void> => {
    const mine = ++turn
    const token = deps.token()
    if (token === null) return set({ kind: 'unknown' })
    if (!deps.signedIn()) return set({ kind: 'signed-out' })
    set({ kind: 'loading' })
    const answer = await lookupInvite(deps.call, token)
    if (mine !== turn) return
    if (answer.kind === 'preview') {
      set({ kind: answer.preview.alreadyMember ? 'already' : 'preview', preview: answer.preview, joining: false, line: null })
      return
    }
    if (answer.kind === 'signed-out' || answer.kind === 'failed') return set(answer)
    over(answer.kind)
  }

  const join = async (): Promise<void> => {
    const token = deps.token()
    if ((state.kind !== 'preview' && state.kind !== 'already') || state.joining) return
    if (token === null) return over('unknown')
    const shown = state
    const mine = ++turn
    set({ ...shown, joining: true, line: null })
    const answer = await acceptInvite(deps.call, token)
    if (mine !== turn) return
    if (answer.kind === 'joined') {
      deps.forget()
      set(answer)
      deps.open(answer.room)
      return
    }
    if (answer.kind === 'failed') return set({ ...shown, joining: false, line: answer.message })
    if (answer.kind === 'signed-out') return set(answer)
    over(answer.kind)
  }

  return {
    get: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    load,
    join,
    cancel: () => { turn += 1 }
  }
}
