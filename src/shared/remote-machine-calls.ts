/**
 * THE CALLS ONE MACHINE MAKES ON ANOTHER OF THE ACCOUNT FROM ITS OWN VIEW,
 * OUTSIDE THAT MACHINE (owner 2026-11-10, design B): the devices stop's
 * quick-reply card (zoom/RemotePickCard.tsx) and the HITL bar's read. INSIDE
 * that machine its own app is drawn as the console draws it (owner 2026-11-25,
 * main/machine-guest.ts), and asks it what the console asks.
 *
 * The other machine is entered with the full key this one holds for it
 * (main/machine-keys.ts), and there that key is an owner's pairing: the
 * account's machines trust each other with full control (owner, 2026-11-09).
 * So these are not a sandbox. Words to a terminal reach a shell as they would
 * from this machine's own card; the watch's refusals of shells and of words
 * into a menu are a wrist's, not an owner's. What this list does is keep this
 * relay to what that card does (read cards, answer, stop, see an item's
 * picture, say why it cannot start and give the person's yes to Claude's
 * trust question for its folder, as the card's own button does) and nothing
 * else: no raw keys, no workspace edits, no settings, no unlock. Checked here,
 * once, in main, before anything leaves.
 *
 * ONE MORE, A HOST'S SANDBOXES (2026-11-29, main/sandbox-host/routes.ts): the
 * devices view lists another machine's sandbox devices, makes one and takes one
 * away there, as it does for this one over IPC. Exactly those three routes, and
 * a new sandbox's body holds a name and a first task only: the host picks the
 * rest, and the join code it mints never comes back over this line.
 *
 * AND A WORKSPACE SHARED INTO A SANDBOX DEVICE (2026-11-29,
 * main/sandbox-share/): its parts in, its done, its patch back. Exactly those
 * three, each with its own size: a part's body is a megabyte of base64 (more
 * than the 64 KB a call carries otherwise), the patch answer up to
 * SHARE_PATCH_ANSWER_MAX (more than the 2 MB of any other answer).
 * AND A SANDBOX'S ROOM (S6, main/room/routes.ts): the owner reads its card,
 * its messages a page at a time, its diff, and says a line in it. Not its
 * stream: a call here answers once, so the owner's view asks for new messages.
 */

import { SHARE_ID_PATTERN, SHARE_PART_BODY_MAX, SHARE_PATCH_ANSWER_MAX, SHARE_SLUG_PATTERN } from './sandbox-share'

export interface RemoteMachineCall {
  readonly method: 'GET' | 'POST'
  readonly route: string
  /** A picture: answered as bytes, not JSON. */
  readonly binary: boolean
  /** This call's own ceiling on the body sent, in place of main/zoom-fleet.ts · BODY_MAX. */
  readonly bodyMax?: number
  /** This call's own ceiling on the JSON answer read, in place of main/zoom-fleet.ts · JSON_MAX. */
  readonly answerMax?: number
}

const ID = '[A-Za-z0-9_-]{1,128}'
/**
 * THE HITL BAR'S ONE READ OF ANOTHER MACHINE'S ACTIVITY LOG (phase 6:
 * renderer zoom/remote-hitl.ts): its agents' note and browser changes and their
 * ends, newest HITL_EVENTS_LIMIT. Exactly this address and nothing near it: the
 * caller's key is an owner's pairing there, so any other type (secret.*,
 * account.*) would come back with its details, and a read without `types`
 * walks the whole log for counts.
 */
// The owner's marks there are not in it: they come folded from api/hitl/book, so they never take these rows.
export const HITL_EVENT_TYPES: readonly string[] = ['note.created', 'note.updated', 'browser.created', 'browser.navigated', 'note.deleted', 'browser.closed', 'workspace.deleted']
export const HITL_EVENTS_LIMIT = 300
export const HITL_EVENTS_ROUTE = `api/events/query?types=${HITL_EVENT_TYPES.join(',')}&limit=${HITL_EVENTS_LIMIT}`

const literal = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const ALLOWED: readonly { method: 'GET' | 'POST'; pattern: RegExp; binary?: true; bodyMax?: number; answerMax?: number }[] = [
  // The tiles alone (?cards=0), or a crew with at most one card's whole reply (&full=): watch-routes.ts · cardsShapeOf.
  { method: 'GET', pattern: new RegExp(`^api/watch/cards(\\?cards=0|\\?workspace=${ID}(&full=${ID})?)?$`) },
  { method: 'POST', pattern: new RegExp(`^api/terminal/${ID}/(input|menu|seen)$`) },
  { method: 'POST', pattern: new RegExp(`^api/watch/card/${ID}/stop$`) },
  // Why a card cannot start, and the card's Trust this folder (owner 2026-11-29: the same card on every machine).
  { method: 'GET', pattern: new RegExp(`^api/terminal/${ID}/launch-check$`) },
  { method: 'POST', pattern: new RegExp(`^api/terminal/${ID}/trust$`) },
  { method: 'GET', pattern: new RegExp(`^api/watch/item/${ID}/frame\\?w=\\d{1,4}(&peek=1)?$`), binary: true },
  // Its activity log: the HITL bar's one read (above), exactly.
  { method: 'GET', pattern: new RegExp(`^${literal(HITL_EVENTS_ROUTE)}$`) },
  // The owner's marks on its faces (shared/hitl-book.ts · parseHitlMarks checks each there).
  // Its one starting point for news (a number), so every surface counts from the same moment.
  { method: 'GET', pattern: /^api\/hitl\/cutoff$/ },
  // Its book folded (shared/hitl-book.ts · compactBook): what was looked at, dismissed or put off, apart from the log's 300 rows.
  { method: 'GET', pattern: /^api\/hitl\/book$/ },
  { method: 'POST', pattern: /^api\/hitl\/marks$/, bodyMax: 32_768 },
  // A sandbox host's sandboxes: the list, a new one, one taken away (above).
  { method: 'GET', pattern: /^api\/sandboxes$/ },
  { method: 'POST', pattern: /^api\/sandboxes$/ },
  { method: 'POST', pattern: new RegExp(`^api/sandboxes/${ID}/destroy$`) },
  // A workspace shared into a sandbox device: a part, the done, the patch back (above).
  { method: 'POST', pattern: new RegExp(`^api/share/${SHARE_ID_PATTERN}/part$`), bodyMax: SHARE_PART_BODY_MAX },
  { method: 'POST', pattern: new RegExp(`^api/share/${SHARE_ID_PATTERN}/done$`) },
  { method: 'GET', pattern: new RegExp(`^api/share/${SHARE_SLUG_PATTERN}/patch$`), answerMax: SHARE_PATCH_ANSWER_MAX },
  // A sandbox's room, for its owner (above): its card, a page of messages, its diff, a line said.
  { method: 'GET', pattern: /^api\/room$/ },
  { method: 'GET', pattern: /^api\/room\/messages(\?after=\d{1,15})?$/ },
  { method: 'POST', pattern: /^api\/room\/messages$/ },
  { method: 'GET', pattern: /^api\/room\/diff$/ },
  // Room collaboration's switch (main/room/room-collab.ts): the owner reads and sets it from the owner's own device.
  { method: 'GET', pattern: /^api\/room\/collab$/ },
  { method: 'POST', pattern: /^api\/room\/collab$/ }
]

/** The call, if it is one a machine may make on another; null for anything else. */
export function remoteMachineCall(method: unknown, route: unknown): RemoteMachineCall | null {
  if ((method !== 'GET' && method !== 'POST') || typeof route !== 'string' || route.length > 300) return null
  const allowed = ALLOWED.find((one) => one.method === method && one.pattern.test(route))
  if (!allowed) return null
  return {
    method,
    route,
    binary: allowed.binary === true,
    ...(allowed.bodyMax !== undefined ? { bodyMax: allowed.bodyMax } : {}),
    ...(allowed.answerMax !== undefined ? { answerMax: allowed.answerMax } : {})
  }
}

/** What a call answers (main/zoom-fleet.ts · answerOf): status 0 is "nothing answered". */
export type RemoteMachineAnswer =
  | { readonly status: number; readonly body: unknown }
  | { readonly status: number; readonly picture: { readonly type: string; readonly data: string } }
