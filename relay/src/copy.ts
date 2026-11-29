import type { ServerResponse } from 'node:http'
import { v2Json } from './answer'

/**
 * WHAT A PERSON READS WHEN THE RELAY REFUSES THEM, in the words the registry
 * uses for the same refusal (registry/src/v2-copy.ts). Copied rather than
 * imported, so the relay never reaches into the registry; a parity test
 * (relay/test/copy-parity.test.ts) holds each sentence equal to the
 * registry's `v2Error(code)`, so the two cannot drift apart unnoticed.
 *
 * Only the refusals the relay shares with /v2. The ones it words itself
 * (no_link, busy, too_large …) stay beside the code that sends them.
 */
export const RELAY_SENTENCES = {
  unauthenticated: 'Sign in to see this.',
  not_found: 'There is nothing at that address.',
  not_this_device: 'Only that desktop can say what is on it.',
  bad_origin: 'That request came from another site, so it was not carried out.',
  method_not_allowed: 'That address does not answer to this method.'
} as const

export type RelayError = keyof typeof RELAY_SENTENCES

/** The body of a refusal: `{error, message}`, the shape every /v2 refusal has. */
export const relayError = (error: RelayError): { error: RelayError; message: string } => ({
  error,
  message: RELAY_SENTENCES[error]
})

/** A refusal written out, as the registry's `refuse` writes one. */
export const relayRefuse = (
  response: ServerResponse,
  code: number,
  error: RelayError,
  headers: Record<string, string> = {}
): void => v2Json(response, code, relayError(error), headers)
