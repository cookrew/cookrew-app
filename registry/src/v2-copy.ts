/**
 * IDENTITY v2 — WHAT A PERSON READS WHEN THEY ARE REFUSED.
 *
 * Every /v2 error is `{error, message}`: the error is for a client, the
 * message is a sentence for whoever is looking at the screen. They live here
 * rather than beside the routes because the sheet, the /me page and the app
 * all show the same refusal, and three copies of a sentence become three
 * different sentences. The wording is the UI/UX note's copy table.
 *
 * R14 still holds for /v1: no code and no token reaches a rendered sheet.
 * What changed is that a v2 refusal now CARRIES its sentence instead of
 * leaving each client to invent one from a machine value.
 */

export type V2Error =
  | 'taken'
  /**
   * PHASE 6. A name that exists in the OLD credential file and has no account
   * behind it yet. It is not free and it is not somebody else's — it is this
   * person's, and what they are missing is a password.
   */
  | 'legacy'
  | 'bad_username'
  | 'weak_password'
  | 'same_password'
  | 'bad_device'
  | 'bad_credentials'
  | 'rate_limited'
  | 'unauthenticated'
  | 'not_found'
  | 'last_device'
  | 'bad_profile'
  | 'bad_desktop'
  | 'bad_reach'
  | 'not_this_device'
  /** A delete must name the account, so no client can do it by accident. */
  | 'confirm_mismatch'
  | 'account_deleted'
  /**
   * REACH v2.1. The cert route is the desktop's OWN, not the account's: a
   * phone signed in on the same account asking for a Mac's certificate is a
   * different refusal from a stranger's, and the sentence has to say so.
   */
  | 'not_this_desktop'
  /** A phone's code is shown by a machine (⋯ → Phone app): a phone or a browser does not mint one. */
  | 'not_machine'
  /** A sandbox (v2-accounts.ts · V2Device.sandbox) is entered by the account's machines and acts on none of them. */
  | 'sandbox_device'
  /** Only a trusted machine that is not itself a sandbox makes or tears down a sandbox. */
  | 'not_sandbox_host'
  /** A sandbox's guest list (S6) is up to twenty other accounts' usernames, never the owner's own. */
  | 'bad_guests'
  /** Usernames no account holds, named in the body's `usernames`. */
  | 'unknown_user'
  /** No sandbox by that owner and id lists the caller as a guest — said the same whether it exists or not. */
  | 'not_guest'
  /** These usernames are already guests of as many sandboxes as one person may be (v2-accounts.ts · GUEST_ROOMS_MAX). */
  | 'guest_full'
  /** ROOMS (src/shared/rooms.ts): a room's members are a list of usernames. */
  | 'bad_members'
  /** A room is handed only to one of its members. */
  | 'not_member'
  /** A room ends with its sandbox and changes no more. */
  | 'room_ended'
  /** The room's owner, or the account its sandbox is on, does not leave it: hand it on, or end the sandbox. */
  | 'owner_must_transfer'
  /** ROOM INVITE LINKS (src/shared/room-invites.ts): a link lasts a whole number of hours, 1 to 168. */
  | 'bad_invite'
  /** The link's time ran out; the room's owner can make another. */
  | 'invite_expired'
  /** COOKREW CLOUD (src/shared/cloud.ts): no official provider offers models right now. */
  | 'not_offered'
  /** A user holds as many live sandbox orders as one person may (USER_SANDBOXES_AT_ONCE). */
  | 'limit'
  /** The provider has no free sandbox right now. */
  | 'full'
  /** Only a proved machine of an account this registry names as a provider runs the provider routes. */
  | 'not_provider'
  /** That order is not in a state this move starts from. */
  | 'bad_move'
  /** That order already has its join code. */
  | 'already'
  | 'bad_offer'
  /** Live and revoked model passes reached the published list's cap (MODEL_KEYS_MAX_ENTRIES). */
  | 'passes_full'
  | 'bad_order'
  | 'bad_csr'
  | 'in_flight'
  | 'names_disabled'
  | 'bad_origin'
  | 'no_seat'
  | 'not_owner'
  | 'already_seated'
  | 'bad_seat'
  | 'malformed'
  | 'method_not_allowed'
  /** A console session asked for something only the auth host or a machine's own session does (console-scope.ts). */
  | 'console_scope'
  | 'busy'
  /** Phone push (HITL phase 4): this deployment has no VAPID key, so there is nothing to subscribe to. */
  | 'push_off'
  | 'bad_push'
  /** Reading the push keys and sending are a desktop's own: the machine that knows an agent is waiting. */
  | 'desktop_only'
  | 'push_gone'
  | 'push_failed'
  /** Every account together is sending more than the registry posts at once (review L2). */
  | 'push_busy'
  /**
   * OURS, NOT THEIRS. A handler that raised owes the caller a status code all
   * the same: without one the request hangs until Node's own timeout, and a
   * Mac polling a certificate reads that as "still working" for five minutes.
   */
  | 'server_error'

const SENTENCES: Record<V2Error, string> = {
  taken: 'That name is someone else’s. Try another.',
  legacy:
    'That name already exists from before passwords — sign in with the key that holds it and set a password.',
  bad_username: 'A username is lowercase letters, digits and dashes, up to 32 of them.',
  weak_password: 'Too easy to guess. Use 12 characters or more; a sentence works.',
  same_password: 'That is the password you already have. Pick a different one.',
  bad_device: 'This device did not say what it is, so it cannot be attached to an account.',
  bad_credentials: 'That name and password do not go together. Try again, or use a recovery code.',
  rate_limited: 'Too many tries from here. Wait a minute, then try again.',
  unauthenticated: 'Sign in to see this.',
  not_found: 'There is nothing at that address.',
  last_device: 'This is the last device on the account. Add another before you revoke this one.',
  bad_profile: 'A display name is up to 40 characters, a picture is a PNG, JPEG or WebP under 64 KB, and a skin is one Cookrew draws.',
  bad_desktop: 'A desktop registers its own name and up to 64 workspaces, each by name and id.',
  bad_reach:
    'That address card is not this Mac’s. A desktop signs its own addresses, and they must be on your own network, your tailnet or a .local name.',
  not_this_device: 'Only that desktop can say what is on it.',
  confirm_mismatch: 'Type your username exactly as it is written to confirm.',
  account_deleted: 'This account was deleted.',
  not_this_desktop: 'Only that Mac itself can ask for its own certificate.',
  not_machine: 'A code for the phone app is shown on a Mac: open ⋯ → Phone app there.',
  sandbox_device: 'This is a sandbox. Your machines can enter it, but it cannot enter them or change your account. Do this on one of your Macs.',
  not_sandbox_host: 'Only a Mac of this account that has proved itself can make or remove a sandbox.',
  bad_guests: 'A sandbox’s guests are a list of up to 20 other people’s usernames. Your own is not one: you enter as its owner.',
  unknown_user: 'Nobody on cookrew.dev goes by one or more of those usernames. Check the spelling.',
  not_guest: 'You are not a guest of that sandbox. Ask its owner to invite you.',
  guest_full: 'One or more of those people are already guests in as many sandboxes as one person can be. They can leave one first.',
  bad_members: 'A room’s members are a list of usernames.',
  not_member: 'A room can only be handed to one of its members. Invite them first.',
  room_ended: 'This room ended with its sandbox. Nothing in it can change now.',
  owner_must_transfer: 'You manage this room, so you cannot leave it. Hand it to someone first, or end the sandbox.',
  bad_invite: 'An invite link lasts a whole number of hours, from 1 to 168 (a week).',
  invite_expired: 'This invite link has expired. Ask the room’s owner for a new one.',
  not_offered: 'Cookrew Cloud is not offering models right now. Try again later, or use your own provider.',
  limit: 'You already have a Cookrew Cloud sandbox. End it before you order another.',
  full: 'Every Cookrew Cloud sandbox is taken right now. Try again in a little while.',
  not_provider: 'Only a proved machine of a provider account can offer sandboxes or take orders.',
  bad_move: 'That sandbox order has moved on, so this step no longer applies to it.',
  already: 'That sandbox order already has its join code.',
  passes_full: 'Cookrew Cloud is handing out as many model passes as it can right now. Try again later today.',
  bad_offer:
    'An offer is sandboxes (a whole capacity up to 64, and a lifetime up to a day) or null, and models (an https origin and up to 64 model names) or null.',
  bad_order: 'An order names its provider, and may name the sandbox (80 characters at most) and a first task (2,000 at most).',
  bad_csr:
    'That certificate request is not this Mac’s. It must ask for this Mac’s name and no other, with an EC P-256 or 2048-bit RSA key.',
  in_flight: 'This Mac already has a certificate on the way. Ask again in a moment.',
  names_disabled: 'This registry is not issuing certificates — no DNS zone is configured for it.',
  bad_origin: 'That request came from another site, so it was not carried out.',
  no_seat: 'No seat here yet. Buy one, or ask the owner for one.',
  not_owner: 'Only the owner of this team can seat people at it.',
  already_seated: 'That account already has a seat here.',
  bad_seat: 'A seat names a username, and a receipt is one short line of text.',
  malformed: 'That request was not something this registry could read.',
  method_not_allowed: 'That address does not answer to this method.',
  console_scope: 'That is not done from the console. Account and security changes are made at auth.cookrew.dev.',
  busy: 'cookrew.dev is checking more passwords than it can right now. Try again in a few seconds.',
  server_error: 'Something went wrong at cookrew.dev, not on your machine. Try again in a moment.',
  push_off: 'Notifications are not turned on at this registry.',
  bad_push: 'That notification subscription or message is not one cookrew.dev can carry.',
  desktop_only: 'Only a desktop signed in to this account can do that.',
  push_gone: 'That browser no longer takes notifications, so it was taken off the account.',
  push_failed: 'The push service did not take the notification. Try again in a moment.',
  push_busy: 'cookrew.dev is sending more notifications than it can right now. Try again in a few seconds.'
}

/**
 * The subject is who or what the refusal is ABOUT — a username being typed, a
 * team being knocked on, the owner who could seat you. A sentence that can
 * name it says something a person can act on; the same sentence without it is
 * a shrug, so these four are written twice rather than once.
 */
export function sentenceFor(error: V2Error, subject?: string): string {
  if (subject === undefined) return SENTENCES[error]
  // The one refusal that is worth naming its subject: "taken" is the sentence
  // a person reads while typing, and "that name" is a worse answer than theirs.
  if (error === 'taken') return `@${subject} is someone else’s. Try another.`
  // Phase 6's whole point is that the name is NOT lost, so the sentence names
  // it and says the one thing that will get it back.
  if (error === 'legacy') {
    return `@${subject} already exists from before passwords — sign in with the key that holds it and set a password.`
  }
  // At a door the 401 is not "sign in to see this" — it is the reason a seat
  // is worth signing in for at all (the copy table's own sentence).
  if (error === 'unauthenticated') return 'A seat is yours, not a browser’s. Sign in so it follows you.'
  if (error === 'no_seat') return `No seat here yet. Buy one, or ask @${subject} for one.`
  if (error === 'not_owner') return `Only @${subject} can seat people at this team.`
  if (error === 'already_seated') return `@${subject} already has a seat here.`
  return SENTENCES[error]
}

export const v2Error = (error: V2Error, subject?: string): { error: V2Error; message: string } => ({
  error,
  message: sentenceFor(error, subject)
})
