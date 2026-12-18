import type { AccountRefusal } from '../shared/account-v2'
import type { SealedRequest, SealedResponse } from '../shared/seal2/http'

/**
 * THE ROAD TO ANOTHER MACHINE OF THE ACCOUNT (owner 2026-12-18: a sandbox is a hosted
 * service, so nothing to it goes in the clear, and nothing is paired).
 *
 * Every Cookrew answers nothing sent in the clear down the relay (seal-marks.ts, owner
 * 2026-12-08), so the machine-key lane (machine-keys.ts: api/pair, then Bearer reads)
 * never reaches a sandbox. A SANDBOX is reached through the sealed session instead
 * (seal-peers.ts, device mode): the sandbox lets its account's computers in on the
 * handshake alone (sandbox-owner-seal.ts) and sets their credential itself. So here:
 *
 *   keys     a sandbox "holds" a placeholder key, so the fleet read, the room, a share
 *            and entering it run exactly as they do for a keyed machine, and no
 *            pairing is ever asked of it;
 *   relayed  a sandbox's call goes sealed, the placeholder left out; any other
 *            machine's goes down the relay as before.
 *
 * Which machines are sandboxes is the account listing's word (/v2/me/desktops rows'
 * `sandbox` mark), learned each time main reads it.
 */

/** The key a sandbox is said to be held with: never sent, the sandbox sets the credential inside its seal. */
export const SEALED_ROAD_KEY = 'sealed-road'

export type RoadAnswer = { ok: true; response: Response } | { ok: false; reason: AccountRefusal }

export interface MachineRoadDeps {
  /** Down the relay, in the clear (account-v2.ts · relayed). */
  plain(machineId: string, route: string, init: RequestInit): Promise<RoadAnswer>
  /** Through the sealed session to that machine (seal-peers.ts · fetch). Throws when there is no way. */
  sealed(machineId: string, request: SealedRequest): Promise<SealedResponse>
  log?(line: string): void
}

export interface MachineRoad {
  /** The account listing's rows, as read: which of them are sandboxes. */
  learn(rows: readonly { readonly id: string; readonly sandbox?: unknown }[]): void
  /** Is that machine reached sealed (a sandbox of the account)? */
  sealed(machineId: string): boolean
  /** A key store (an object of its own functions) whose sandboxes hold SEALED_ROAD_KEY. */
  keys<T extends { token(machineId: string): string | null }>(store: T): T
  relayed(machineId: string, route: string, init?: RequestInit): Promise<RoadAnswer>
}

/** Statuses whose answer has no body (a Response refuses one). */
const NO_BODY = new Set([101, 204, 205, 304])

function headersOf(init: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  new Headers(init).forEach((value, name) => {
    out[name] = value
  })
  return out
}

function bodyOf(body: BodyInit | null | undefined): SealedRequest['body'] {
  if (body === undefined || body === null) return null
  if (typeof body === 'string' || body instanceof Uint8Array || body instanceof ReadableStream) return body as SealedRequest['body']
  if (body instanceof ArrayBuffer) return new Uint8Array(body)
  throw new Error('A body the sealed road cannot carry')
}

export function createMachineRoad(deps: MachineRoadDeps): MachineRoad {
  let sandboxes: ReadonlySet<string> = new Set()
  const sealed = (machineId: string): boolean => sandboxes.has(machineId.toLowerCase())

  const viaSeal = async (machineId: string, route: string, init: RequestInit): Promise<RoadAnswer> => {
    try {
      const headers = headersOf(init.headers)
      // The placeholder, or anything else: the sandbox sets this device's own credential inside the seal.
      delete headers.authorization
      const answer = await deps.sealed(machineId, {
        method: (init.method ?? 'GET').toUpperCase(),
        path: `/${route.replace(/^\/+/, '')}`,
        headers,
        body: bodyOf(init.body),
        ...(init.signal ? { signal: init.signal } : {})
      })
      const body = NO_BODY.has(answer.status) ? null : answer.body
      if (body === null) void answer.body.cancel().catch(() => undefined)
      return { ok: true, response: new Response(body, { status: answer.status, headers: answer.headers }) }
    } catch (error) {
      deps.log?.(`machine road: ${machineId.slice(0, 8)} not reached sealed: ${error instanceof Error ? error.message : 'unknown'}`)
      return { ok: false, reason: 'offline' }
    }
  }

  return {
    learn(rows) {
      sandboxes = new Set(rows.filter((row) => row.sandbox !== undefined && row.sandbox !== null).map((row) => row.id.toLowerCase()))
    },
    sealed,
    keys: (store) => ({ ...store, token: (machineId: string) => (sealed(machineId) ? SEALED_ROAD_KEY : store.token(machineId)) }),
    relayed: (machineId, route, init = {}) => (sealed(machineId) ? viaSeal(machineId, route, init) : deps.plain(machineId, route, init))
  }
}
