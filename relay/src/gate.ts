import type { IncomingMessage } from 'node:http'

/**
 * WHO THE RELAY IS TALKING TO, asked of whoever runs it.
 *
 * The relay moves frames; it does not know what an account is. Every question
 * about identity is put to a gate, so the same relay can sit behind the
 * registry's own sessions today (registry/src/v2-canvas-relay.ts ·
 * sessionGate) and behind something else once it is a process of its own.
 */

/** One verified caller: the facts the relay acts on, and nothing it could not vouch for. */
export interface RelayCaller {
  /** The account's username: half of every line name (`@account/desktop/<id>`). */
  readonly account: string
  /** The device the presented session was issued to. A line is only ever opened for this one. */
  readonly tokenDevice: string
  /** The device asking, as the machine is told it (`callerDeviceHeaders`). */
  readonly device: { readonly id: string; readonly name: string }
  /** Every device id of the account: the machines this caller may reach. */
  readonly machines: readonly string[]
  /**
   * Machines this caller may reach by their SEALED session only (`~seal/…`), never their plain API: a
   * sandbox device's host, for the host's Magpie (registry v2-canvas-relay.ts · callerOf). Absent = none.
   */
  readonly sealedOnlyTo?: readonly string[]
  /** The session id the caller presented, when the gate has one (the registry's): what a guest's standing is asked about. */
  readonly session?: string
}

/** A machine of ANOTHER account a caller may reach as its guest (CanvasGate · guestRoom): whose it is. */
export interface GuestRoom {
  readonly owner: string
}

/**
 * What a gate says of a line's pass offered in place of the one it stands on
 * (CanvasGate · renewLine). `already`: that pass is the seat already, so
 * nothing changes. A reason is for the operator's log, never the asker.
 */
export type LineRenewal =
  | { readonly ok: true; readonly caller: RelayCaller; readonly exp: number; readonly already: boolean }
  | { readonly ok: false; readonly reason: string }

export interface CanvasGate {
  /** The session a desktop opens its own line with, or null when there is none that may. */
  line(request: IncomingMessage): RelayCaller | null
  /** The session a caller presents on the relay path (its own header), or null. */
  caller(request: IncomingMessage): RelayCaller | null
  /** Was this account deleted? Its lines' sightings are not kept. */
  isRetired(account: string): boolean
  /** The one page origin answered on the relay path; null answers no page. */
  readonly consoleOrigin: string | null
  /**
   * Does the credential this caller was let in on still stand? Asked on a
   * clock about every line held and every exchange carried (canvas.ts ·
   * recheck), and whatever it says no to is ended. A caller this gate did not
   * itself let in must be a no. Optional: a gate without it (the registry's
   * sessionGate, which hangs up a deleted account itself) is never asked,
   * and nothing it let in is ended on its account.
   */
  stillValid?(caller: RelayCaller): boolean
  /**
   * Was this device taken back (signed out, revoked, or one of a deleted
   * account's)? Its line's sighting is forgotten (canvas.ts · recheck). The
   * registry's relay feed publishes a deleted account this way, and no name.
   * Optional, like stillValid; a gate without it forgets by isRetired only.
   */
  deviceGone?(deviceId: string): boolean
  /**
   * May `next` (a token) take the place of the pass a held line stands on?
   * `seated` is who the line stands on now, `presented` who sent the renewal
   * (canvas.ts · renewal): both must be callers this gate let in. Yes only for
   * the same account, device and sitting, a seat that still stands, and either
   * `presented` IS the seat and `next` runs later, or `next` already is it.
   * Optional: a gate without it (the registry's) has no renewal path at all.
   */
  renewLine?(seated: RelayCaller, presented: RelayCaller, next: string): LineRenewal
  /**
   * A GUEST AT SOMEBODY ELSE'S SANDBOX (S6): is machine `deviceId`, which is
   * not one of `caller.machines`, a room of another account that lets this
   * caller in as a guest — and still, when asked again about an exchange in
   * flight (CanvasRelay · recheckGuests)? Null is no. Optional, and a gate
   * without it admits no guest at all: the standalone relay holds no guest
   * lists, so nothing there ever crosses accounts.
   */
  guestRoom?(caller: RelayCaller, deviceId: string): GuestRoom | null
}
