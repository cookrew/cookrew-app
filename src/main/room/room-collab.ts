import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { PRIVATE_DIR_MODE, PRIVATE_FILE_MODE } from '../atomic-file'
import type { AccountDevice, AccountResult } from '../../shared/account-v2'
import { ROOM_COLLAB_ACK } from '../../shared/room-chat'

/**
 * ROOM COLLABORATION, ON THIS SANDBOX (owner, 2026-12-01). A Room is shared
 * work: once the owner turns this on, members `@agent` in the same agent's
 * CHAT, and the agent reads the whole room. That agent runs as the sandbox's
 * account with every tool it has, so turning it on hands every member that
 * power (the owner is told so first: ROOM_CHAT_COPY.collab*).
 *
 * ON ONLY WHEN BOTH SAY SO, read fresh each time:
 *   consent  the owner's own switch, kept here (`collab.json`), written only
 *            through the owner's pairing (routes.ts), with the warning's
 *            version acknowledged. A switch the owner turned off, or a file
 *            that cannot be read, is OFF. A switch the owner NEVER set (no
 *            file) is the sandbox's default: ON for a Cookrew Cloud sandbox
 *            (owner 2026-12-20: sharing a cloud sandbox lets members prompt
 *            its agents; the share sheet says so and turns it off), OFF
 *            anywhere else;
 *   hosted   the REGISTRY's row for this device says it is a Cookrew Cloud
 *            hosted sandbox whose room is this owner's and open (index.ts ·
 *            hostedOf). The sandbox's own word (its boot file) is necessary,
 *            never sufficient. A read that fails or hangs is `unknown`: OFF.
 *
 * Turning it off is always allowed. It stops new tasks (room-service.ts ·
 * mayRun checks this at each task's turn); it cannot undo what ran.
 */

/** The warning's version: turning on must name it, so a stale or unseen warning cannot (shared with the owner's sheet). */
export { ROOM_COLLAB_ACK }
/** A registry read that has not answered by now is `unknown`. */
export const ROOM_COLLAB_DEADLINE_MS = 3_000
export const ROOM_COLLAB_FILE = 'collab.json'

export type HostedVerdict = 'verified' | 'not_hosted' | 'unknown'

export interface RoomCollabState {
  /** The owner's switch, as kept. */
  readonly consent: boolean
  readonly hosted: HostedVerdict
  /** Consent AND verified hosted: the only state in which a member's `@agent` runs. */
  readonly on: boolean
  /** The consent is the sandbox's default: the owner never set the switch. */
  readonly byDefault: boolean
  readonly since: number | null
  readonly by: string | null
}

export type CollabSet = { readonly ok: true; readonly state: RoomCollabState } | { readonly ok: false; readonly status: number; readonly error: string }

export interface RoomCollab {
  state(): Promise<RoomCollabState>
  /** The owner's switch; `ack` must be ROOM_COLLAB_ACK to turn it on. */
  set(on: boolean, by: string, ack: unknown): Promise<CollabSet>
}

export interface RoomCollabDeps {
  readonly file: string
  /** The registry's verdict on this device (never the sandbox's own); throws or hangs: unknown. */
  readonly hosted: (signal: AbortSignal) => Promise<HostedVerdict>
  /** What a switch the owner never set says (room-host.ts: on for a Cookrew Cloud sandbox). Absent: off. */
  readonly defaultOn?: boolean
  readonly now?: () => number
}

interface Kept {
  readonly on: true
  readonly at: number
  readonly by: string
  readonly ack: string
}

/** The switch as kept: the owner's on, `'never'` when there is no file at all, null for off or anything unreadable. */
const readConsent = (file: string): Kept | 'never' | null => {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    // Only "no such file" is "never set": a file that is there and cannot be read is off.
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'never' : null
  }
  try {
    const raw: unknown = JSON.parse(text)
    if (typeof raw !== 'object' || raw === null) return null
    const kept = raw as Record<string, unknown>
    // Only exactly what an owner's switch writes counts as on.
    if (kept.on !== true || kept.ack !== ROOM_COLLAB_ACK || typeof kept.by !== 'string' || typeof kept.at !== 'number') return null
    return { on: true, at: kept.at, by: kept.by, ack: kept.ack }
  } catch {
    return null
  }
}

const writeConsent = (file: string, kept: Kept | null): void => {
  mkdirSync(path.dirname(file), { recursive: true, mode: PRIVATE_DIR_MODE })
  const next = `${file}.next`
  writeFileSync(next, JSON.stringify(kept ?? { on: false }), { mode: PRIVATE_FILE_MODE })
  renameSync(next, file)
}

async function hostedNow(read: RoomCollabDeps['hosted']): Promise<HostedVerdict> {
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<HostedVerdict>((resolve) => {
    timer = setTimeout(() => {
      resolve('unknown')
      abort.abort()
    }, ROOM_COLLAB_DEADLINE_MS)
    timer.unref?.()
  })
  const asked = Promise.resolve()
    .then(() => read(abort.signal))
    .then((verdict): HostedVerdict => (verdict === 'verified' || verdict === 'not_hosted' ? verdict : 'unknown'), () => 'unknown' as const)
  try {
    return await Promise.race([asked, deadline])
  } finally {
    clearTimeout(timer)
  }
}

export function createRoomCollab(deps: RoomCollabDeps): RoomCollab {
  const now = deps.now ?? Date.now
  /** Turned off in this process: off whatever the file still says (a write that failed cannot leave it on). */
  let revoked = false
  const state = async (): Promise<RoomCollabState> => {
    const read = revoked ? null : readConsent(deps.file)
    const byDefault = read === 'never' && deps.defaultOn === true
    const kept = read === 'never' ? null : read
    const consent = kept !== null || byDefault
    const hosted = await hostedNow(deps.hosted)
    return { consent, hosted, on: consent && hosted === 'verified', byDefault, since: kept?.at ?? null, by: kept?.by ?? null }
  }
  return {
    state,
    set: async (on, by, ack) => {
      if (on) {
        if (ack !== ROOM_COLLAB_ACK) return { ok: false, status: 400, error: 'warning_not_acknowledged' }
        const hosted = await hostedNow(deps.hosted)
        if (hosted !== 'verified') return { ok: false, status: 409, error: hosted === 'unknown' ? 'hosted_unknown' : 'not_hosted' }
      }
      // Off takes effect here and now, before (and whatever) the disk says.
      if (!on) revoked = true
      try {
        writeConsent(deps.file, on ? { on: true, at: now(), by, ack: ROOM_COLLAB_ACK } : null)
        if (on) revoked = false
      } catch (error) {
        console.error('[cookrew] room: collaboration could not be kept:', error instanceof Error ? error.message : 'unknown')
        return { ok: false, status: 503, error: 'not_kept' }
      }
      return { ok: true, state: await state() }
    }
  }
}

/**
 * HOSTED, AS ONLY THE REGISTRY MAY SAY IT: this device's own row (GET /v2/me,
 * read by the owner's account) carries Cookrew Cloud's mark, which the
 * registry writes when the sandbox joins with its provider's code and never
 * lets a device add later (registry v2-accounts.ts); the mark names THIS
 * sandbox's order (its boot file's `cloud`); and the row's room is this
 * owner's and open. A mismatch is `not_hosted`; no answer is `unknown`.
 */
export function roomHostedVerdict(
  devices: AccountResult<readonly AccountDevice[]>,
  self: { readonly username: string; readonly deviceId: string } | null,
  order: { readonly orderId: string; readonly account: string }
): HostedVerdict {
  if (self === null || !devices.ok) return 'unknown'
  const row = devices.value.find((device) => device.id === self.deviceId)
  if (row === undefined) return 'unknown'
  const mark = row.sandbox
  const hosted = mark?.hostedBy
  if (mark === undefined || hosted === undefined) return 'not_hosted'
  if (hosted.orderId !== order.orderId || hosted.account !== order.account) return 'not_hosted'
  if (typeof mark.roomId !== 'string' || mark.roomOwner !== self.username) return 'not_hosted'
  if (mark.roomState === undefined) return 'unknown'
  return mark.roomState === 'open' ? 'verified' : 'not_hosted'
}
