/**
 * A ROOM'S INVITE TOKEN, FROM THE ADDRESS TO THE JOIN PAGE (shared/room-invites.ts).
 *
 * The link is <console>/invite#<token>; /invite/<token> is read too. The token
 * is a secret that admits anyone holding it, so:
 *
 *   · it is read from the FRAGMENT (or that one path segment), never the query;
 *   · it is taken off the address at boot (console-wiring.ts), so no reload,
 *     history entry, share sheet or Referer carries it;
 *   · it is kept for THIS TAB only (sessionStorage), because a person with no
 *     sign-in yet goes to the sign-in page and comes back to /invite, and the
 *     token has to survive that trip without riding the return address;
 *   · it is never logged, and is let go once the link has said what it is
 *     (joined, or it opens nothing any more).
 */
import { isRoomInviteToken, roomInviteTokenOf } from '../../../shared/room-invites'
import type { KeyValue } from './console-session'

export const INVITE_TOKEN_KEY = 'cr_console_invite'

/** The token an invite address carries: its fragment, else `/invite/<token>`. Null for anything else. */
export function inviteTokenOf(pathname: string, hash: string): string | null {
  const parts = pathname.split('/').filter((part) => part !== '')
  if (parts[0] !== 'invite' || parts.length > 2) return null
  if (hash !== '') return roomInviteTokenOf(hash)
  return isRoomInviteToken(parts[1]) ? parts[1] : null
}

/** A fresh address replaces any previous invite in this tab. Bare /invite resumes an auth round trip. */
export function takeInviteToken(input: { pathname: string; hash: string; search: string; pending: KeyValue }): string | null {
  const { pathname, hash, search, pending } = input
  if (pathname === '/invite' && hash === '' && search === '') return heldInviteToken(pending)
  const token = inviteTokenOf(pathname, hash)
  forgetInviteToken(pending)
  if (token !== null) {
    try {
      pending.setItem(INVITE_TOKEN_KEY, token)
    } catch {
      // The current page can still use the token when storage is unavailable.
    }
  }
  return token
}

/** The token this tab holds, or null. */
export function heldInviteToken(pending: KeyValue): string | null {
  try {
    const held = pending.getItem(INVITE_TOKEN_KEY)
    return isRoomInviteToken(held) ? held : null
  } catch {
    return null
  }
}

export function forgetInviteToken(pending: KeyValue): void {
  try {
    pending.removeItem(INVITE_TOKEN_KEY)
  } catch {
    // Nothing held.
  }
}

/** What the Join page reads its token from: this tab's, made once by the wiring. */
export interface InviteTokenHold {
  token(): string | null
  forget(): void
}

export function inviteTokenHold(pending: KeyValue, initial = heldInviteToken(pending)): InviteTokenHold {
  let token = initial
  return {
    token: () => token,
    forget: () => {
      token = null
      forgetInviteToken(pending)
    }
  }
}
