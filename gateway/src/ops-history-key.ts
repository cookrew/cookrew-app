import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { writeAtomically } from './atomic-file'
import type { Log } from './log'

/**
 * THE KEY THE OPS HISTORY IS KEPT UNDER (security review L3). Each user's past
 * days are filed under HMAC(key, username), so a copy of ledger-history.json
 * cannot be tested against the public list of usernames by anyone who does not
 * also hold this key. It is the gateway's alone: made once on this host, 0600
 * beside sub-keys.json, never shared with the registry, never logged, never in
 * an answer or an error. The registry asks by name (src/shared/ops.ts).
 *
 * A key that cannot be read is a new key: the history kept under the old one
 * no longer matches (ledger-history.ts drops it) and starts again. Never a
 * reason to stop the gateway. A key that cannot be written is used from memory
 * for this run.
 */

export const OPS_HISTORY_KEY_FILE = 'ops-history.key'
const KEY_TEXT = /^[0-9a-f]{64}$/

export interface HistoryKeyer {
  /** The name a user's days are filed under. */
  keyOf(username: string): string
  /** Names the key without revealing it: history kept under another key is not this one's. */
  readonly keyId: string
}

const keyerOf = (key: Buffer): HistoryKeyer => ({
  keyOf: (username) => createHmac('sha256', key).update(`user:${username.trim().toLowerCase()}`).digest('base64url'),
  keyId: createHmac('sha256', key).update('cookrew-ops-history-key-id').digest('base64url').slice(0, 16)
})

function readKey(file: string): Buffer | null {
  try {
    if (!existsSync(file)) return null
    const text = readFileSync(file, 'utf8').trim()
    return KEY_TEXT.test(text) ? Buffer.from(text, 'hex') : null
  } catch {
    return null
  }
}

export function openHistoryKey(file: string, log: Log): HistoryKeyer {
  const held = readKey(file)
  if (held !== null) return keyerOf(held)
  const fresh = randomBytes(32)
  try {
    writeAtomically(file, `${fresh.toString('hex')}\n`)
    log({ ev: 'ops_history_key_made', note: 'the ops history starts empty' })
  } catch {
    log({ ev: 'ops_history_key_unwritable', note: 'kept in memory for this run; the ops history starts empty' })
  }
  return keyerOf(fresh)
}
