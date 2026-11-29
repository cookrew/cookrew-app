import { creditsFor, type Price } from './prices'

/**
 * A REQUEST'S WORST CASE, reserved before it goes upstream: at most one
 * input token per two body bytes (at least one), at the input price, plus
 * the most output it may ask for, at the output price. A body that names no
 * maximum gets the ceiling written into it, so the upstream cannot outrun
 * the reservation.
 */

export type ModelRoute = 'chat' | 'responses' | 'messages'

/** Each route's max-output fields; the first is the one forced when none is given. */
export const MAX_OUTPUT_FIELDS: Readonly<Record<ModelRoute, readonly string[]>> = {
  chat: ['max_tokens', 'max_completion_tokens'],
  responses: ['max_output_tokens'],
  messages: ['max_tokens']
}

export interface Reservation {
  readonly credits: number
  readonly body: Readonly<Record<string, unknown>>
}

const isTokens = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0

/** The plan for one call: the body to forward (a ceiling written in if need be), and the worst case of THAT body. */
export function planCall(route: ModelRoute, body: Readonly<Record<string, unknown>>, price: Price, ceiling: number): Reservation & { readonly outbound: Buffer } {
  const forced = estimateReservation(route, body, 0, price, ceiling).body
  const outbound = Buffer.from(JSON.stringify(forced), 'utf8')
  return { ...estimateReservation(route, forced, outbound.length, price, ceiling), outbound }
}

export function estimateReservation(route: ModelRoute, body: Readonly<Record<string, unknown>>, bytes: number, price: Price, ceiling: number): Reservation {
  const fields = MAX_OUTPUT_FIELDS[route]
  const named = fields.map((field) => body[field]).filter(isTokens)
  const output = named.length > 0 ? Math.max(...named) : ceiling
  const forced = named.length > 0 ? body : { ...body, [fields[0]]: ceiling }
  const input = Math.max(1, Math.ceil(bytes / 2))
  return { credits: creditsFor({ input, output }, price), body: forced }
}
