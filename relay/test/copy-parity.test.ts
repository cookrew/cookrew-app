import { describe, expect, it } from 'vitest'
import type { ServerResponse } from 'node:http'
import { RELAY_SENTENCES, relayError, relayRefuse, type RelayError } from '../src/copy'
import { v2Error } from '../../registry/src/v2-copy'
import { refuse } from '../../registry/src/v2-http'

/**
 * THE RELAY'S REFUSALS READ AS THE REGISTRY'S. relay/src/copy.ts keeps its own
 * copy of each sentence so the relay never imports the registry; this is what
 * stops the copy drifting. Byte for byte: the body a client parses and the
 * head it is sent under.
 */

const CODES = Object.keys(RELAY_SENTENCES) as RelayError[]

/** What one refusal wrote, captured from a stand-in response. */
interface Written {
  code: number
  headers: Record<string, string>
  body: string
}

const capture = (write: (response: ServerResponse) => void): Written => {
  const seen: { code: number; headers: Record<string, string>; body: string } = { code: 0, headers: {}, body: '' }
  const response = {
    writeHead: (code: number, headers: Record<string, string>) => {
      seen.code = code
      seen.headers = headers
      return response
    },
    end: (payload?: Buffer) => {
      seen.body = payload === undefined ? '' : payload.toString('utf8')
      return response
    }
  }
  write(response as unknown as ServerResponse)
  return { ...seen }
}

describe('the relay’s refusal copy', () => {
  it('covers the five refusals it shares with /v2', () => {
    expect([...CODES].sort()).toEqual(['bad_origin', 'method_not_allowed', 'not_found', 'not_this_device', 'unauthenticated'])
  })

  for (const code of CODES) {
    it(`says what the registry says for ${code}`, () => {
      expect(relayError(code)).toEqual(v2Error(code))
      // Same key order too: the body is the same bytes, not just the same object.
      expect(JSON.stringify(relayError(code))).toBe(JSON.stringify(v2Error(code)))
    })

    it(`writes ${code} exactly as the registry's refuse does`, () => {
      const extra = { 'x-extra': 'kept', vary: 'origin' }
      const ours = capture((response) => relayRefuse(response, 418, code, extra))
      const theirs = capture((response) => refuse(response, 418, code, undefined, extra))
      expect(ours).toEqual(theirs)
      expect(Object.keys(ours.headers)).toEqual(Object.keys(theirs.headers))
    })
  }
})
