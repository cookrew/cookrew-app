import type { IncomingHttpHeaders } from 'node:http'
import type { ModelPassClaims } from '../../src/shared/cloud'
import type { KeyRing } from './keys'
import { verifyModelPass, type PassKeys } from './pass'

/**
 * WHO IS ASKING. The model pass arrives as `Authorization: Bearer <pass>`
 * (OpenAI clients, Claude Code with an auth token) or `x-api-key: <pass>`
 * (Claude Code with an API key); either one that verifies admits. A pass
 * whose key the gateway does not hold (a rotation) has the keys asked for
 * again, once, before it is refused. Every failure is the same null: the
 * caller is told 401 and nothing about which part was wrong.
 */

export interface Auth {
  check(headers: IncomingHttpHeaders): Promise<ModelPassClaims | null>
}

const one = (value: string | string[] | undefined): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

/** The passes a request offers, in the order they are tried. */
export function passesIn(headers: IncomingHttpHeaders): readonly string[] {
  const bearer = /^Bearer\s+(\S+)$/i.exec(one(headers.authorization) ?? '')?.[1] ?? null
  const apiKey = one(headers['x-api-key'])
  return [...new Set([bearer, apiKey].filter((pass): pass is string => pass !== null))]
}

const firstGood = (passes: readonly string[], keys: PassKeys, now: number): { claims: ModelPassClaims | null; keyMissing: boolean } => {
  const verdicts = passes.map((pass) => verifyModelPass(pass, keys, now))
  const good = verdicts.find((verdict) => verdict.ok)
  const keyMissing = verdicts.some((verdict) => !verdict.ok && (verdict.reason === 'unknown_key' || verdict.reason === 'bad_signature'))
  return { claims: good !== undefined && good.ok ? good.claims : null, keyMissing }
}

export function createAuth(ring: KeyRing, now: () => number = Date.now): Auth {
  return {
    check: async (headers) => {
      const passes = passesIn(headers)
      if (passes.length === 0) return null
      const keys = await ring.current()
      if (keys === null) return null
      const first = firstGood(passes, keys, now())
      if (first.claims !== null || !first.keyMissing) return first.claims
      const again = await ring.refetch()
      return again === null || again === keys ? null : firstGood(passes, again, now()).claims
    }
  }
}
