import type { AccountRefusal } from '../shared/account-v2'
import type { SealedRequest, SealedResponse } from '../shared/seal2/http'
import { ABORT } from '../shared/seal2/spec'
import { Seal2StreamError } from '../shared/seal2/stream'
import { MACHINE_KEY_REFUSED } from './machine-device-http'
import { SealPeerRelayError } from './seal-peers'

/**
 * Pairing and calls to another machine of the account both use a sealed session.
 * A sandbox sets its own credential inside the session, so the account listing's
 * sandbox mark supplies a placeholder at the caller and skips pairing.
 */

/** The key a sandbox is said to be held with: never sent, the sandbox sets the credential inside its seal. */
export const SEALED_ROAD_KEY = 'sealed-road'

export type RoadAnswer = { ok: true; response: Response } | { ok: false; reason: AccountRefusal }

export interface MachineRoadDeps {
  /** The local account can expire while a peer session is still open. */
  accountRefusal?(): 'no_account' | 'session-expired' | null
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
    const refusal = deps.accountRefusal?.()
    if (refusal) return { ok: false, reason: refusal }
    try {
      const sandbox = sealed(machineId)
      const requestHeaders = Object.fromEntries(Object.entries(headersOf(init.headers)).filter(([name]) => name !== 'accept-encoding' && (!sandbox || name !== 'authorization')))
      const answer = await deps.sealed(machineId, {
        method: (init.method ?? 'GET').toUpperCase(),
        path: `/${route.replace(/^\/+/, '')}`,
        headers: requestHeaders,
        body: bodyOf(init.body),
        ...(init.signal ? { signal: init.signal } : {})
      })
      const body = NO_BODY.has(answer.status) ? null : answer.body
      if (body === null) void answer.body.cancel().catch(() => undefined)
      return { ok: true, response: new Response(body, { status: answer.status, headers: answer.headers }) }
    } catch (error) {
      if (error instanceof SealPeerRelayError) return { ok: false, reason: error.reason }
      if (error instanceof Seal2StreamError && error.remote && error.code === ABORT.refused && error.reason === MACHINE_KEY_REFUSED) {
        return { ok: true, response: new Response(null, { status: 401 }) }
      }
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
    relayed: (machineId, route, init = {}) => viaSeal(machineId.toLowerCase(), route, init)
  }
}
