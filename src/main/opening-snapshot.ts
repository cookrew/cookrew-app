import type http from 'node:http'
import { gzipSync } from 'node:zlib'
import { DYNAMIC_GZIP_LEVEL } from './http-compress'
import { padded, SEALED_COMPRESS_MIN } from './seal-pad'
import { carriesSealProof } from './seal-proof'

/**
 * WHAT A STREAM OPENS WITH IS AN ANSWER IN ALL BUT NAME: the whole state, once for each opening. So inside a seal
 * it may cross as a compressed answer does (seal-pad.ts), each opening event a gzip member of its own with a pad
 * of its own, as base64 in the event. Everything after it stays plain (mobile-http.ts · streamFlush says why).
 *
 * Asked for in the stream's query. A room member is never sent one: the routes see to that, since a member's
 * stream is read by its frames' names (mobile-server.ts · memberStreamOnly). The app puts the event back as it
 * was before anything reads it (native/core/api/opening_snapshot.go).
 */
export function asksPackedOpening(request: http.IncomingMessage, query: URLSearchParams | undefined): boolean {
  return query?.get('opening') === 'gzip' && carriesSealProof(request)
}

/** The most the app inflates an opening to (native/core/api · OpeningMax): a longer one goes plain. */
export const OPENING_MAX = 12 * 1024 * 1024

/** Each opening part stands alone. Serialize the member and its pad into one SSE frame. */
export function packedOpeningFrame(kind: 'snapshot' | 'rest' | 'workspace', json: string): string | null {
  const bytes = Buffer.byteLength(json)
  // A small one crosses plain, as a one-shot answer does.
  if (bytes < SEALED_COMPRESS_MIN || bytes > OPENING_MAX) return null
  const member = padded(gzipSync(json, { level: DYNAMIC_GZIP_LEVEL })).toString('base64')
  return `event: ${kind}-gzip\ndata: "${member}"\n\n`
}
