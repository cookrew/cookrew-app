import type { AccountRefusal } from '../shared/account-v2'
import type { SealedRequest, SealedResponse } from '../shared/seal2/http'
import { ABORT } from '../shared/seal2/spec'
import { Seal2StreamError } from '../shared/seal2/stream'
import { MACHINE_KEY_REFUSED } from './machine-device-http'
import { STREAM_GZIP_EVENT, STREAM_GZIP_HEADER } from './mobile-http'
import { inflatedBody } from './road-inflate'
import { SealPeerRelayError } from './seal-peers'

/**
 * Pairing and calls to another machine of the account both use a sealed session.
 * A sandbox sets its own credential inside the session, so the account listing's
 * sandbox mark supplies a placeholder at the caller and skips pairing.
 *
 * WHAT CROSSES IS COMPRESSED, AND NOTHING ABOVE THE ROAD KNOWS. A fetch inflates what it asked for;
 * an answer out of a sealed session is only its bytes. So the road asks in its own name, whatever its
 * caller offered (that was for the caller's own line), and inflates on arrival (road-inflate.ts).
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

const isEvents = (type: string | undefined): boolean => type?.includes('text/event-stream') === true

/** The two asks that are the road's own to make: a caller's is left out. */
const ASKS = new Set(['accept-encoding', STREAM_GZIP_HEADER])

/**
 * What the road asks of an answer's encoding. A range is of the file's own bytes and stays as it is. For
 * an event stream it says STREAM_GZIP_EVENT and never offers gzip: the machine answers the word for the
 * live view's pictures alone, each event by itself (mobile-http.ts · streamFlush), and one that does not
 * know it stays plain.
 */
function offered(method: string, headers: Record<string, string>): Record<string, string> {
  if (method === 'HEAD' || headers.range !== undefined) return {}
  if (!isEvents(headers.accept)) return { 'accept-encoding': 'gzip' }
  return method === 'GET' ? { [STREAM_GZIP_HEADER]: STREAM_GZIP_EVENT } : {}
}

/**
 * The answer as its reader gets it: inflated if it came compressed, with headers that say so no more.
 * `events` is what was ASKED for, never what the answer calls itself: a stream has no bound in all.
 */
function plainAgain(answer: SealedResponse, events: boolean): Response {
  const headers = new Headers(answer.headers)
  // Part of something compressed inflates to nothing: a range is left as it came.
  if (answer.status === 206 || headers.get('content-encoding')?.toLowerCase() !== 'gzip') return new Response(answer.body, { status: answer.status, headers })
  headers.delete('content-encoding')
  headers.delete('content-length')
  return new Response(inflatedBody(answer.body, events), { status: answer.status, headers })
}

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
      const method = (init.method ?? 'GET').toUpperCase()
      const requestHeaders = Object.fromEntries(Object.entries(headersOf(init.headers)).filter(([name]) => !ASKS.has(name) && (!sandbox || name !== 'authorization')))
      const answer = await deps.sealed(machineId, {
        method,
        path: `/${route.replace(/^\/+/, '')}`,
        headers: { ...requestHeaders, ...offered(method, requestHeaders) },
        body: bodyOf(init.body),
        ...(init.signal ? { signal: init.signal } : {})
      })
      if (!NO_BODY.has(answer.status) && method !== 'HEAD') return { ok: true, response: plainAgain(answer, isEvents(requestHeaders.accept)) }
      void answer.body.cancel().catch(() => undefined)
      return { ok: true, response: new Response(null, { status: answer.status, headers: answer.headers }) }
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
