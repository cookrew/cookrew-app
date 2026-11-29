import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

/**
 * THE OWNER'S SWITCH FOR A SECOND LINE, AT A STANDALONE RELAY — OFF BY DEFAULT.
 *
 * The Mac's own line at the registry (canvas-link.ts, held on the account
 * session) is not touched by any of this. A second line, at one relay node of
 * the operator's (relay/), is held on a relay pass instead (relay-pass-line.ts)
 * and only when this file says so, exactly:
 *
 *   ~/.cookrew/relay-pass-line.json   { "enabled": true, "node": "hk-1" }
 *
 * Anything else is off: no file, a file that cannot be read, a file that is
 * not that object, a node id the relay itself would refuse, or any other
 * field. Off is the answer to every doubt, because a line nobody asked for is
 * a path into this Mac nobody is watching.
 *
 * THE ADDRESS IS NEVER READ FROM THE FILE. The file names a node; where that
 * node answers is the registry's to say, with every pass it mints for it (its
 * allow-list, `hk-1=https://…`; relay-pass-line-cache.ts · readLinePass). A
 * file that names an origin of its own is refused whole rather than having the
 * field ignored: a setting that looks like it does something it does not is
 * worse than one that is plainly off.
 */

export const RELAY_PASS_LINE_FILE = 'relay-pass-line.json'
/** The setting is two fields; anything this large is not one. */
export const RELAY_PASS_LINE_FILE_MAX = 1024
/** The relay's own rule for `node.id` (relay/src/config-values.ts), and the registry's (v2-relay-pass.ts). */
const NODE_ID = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const FIELDS = new Set(['enabled', 'node'])

export type RelayPassLineOff = 'absent' | 'unreadable' | 'malformed' | 'disabled' | 'bad_node' | 'unknown_field'

export type RelayPassLineSetting = { readonly on: false; readonly why: RelayPassLineOff } | { readonly on: true; readonly node: string }

const off = (why: RelayPassLineOff): RelayPassLineSetting => ({ on: false, why })

/** The file's text (null: there is none), read as the setting. */
export function readRelayPassLineSetting(raw: string | null): RelayPassLineSetting {
  if (raw === null) return off('absent')
  if (raw.length > RELAY_PASS_LINE_FILE_MAX) return off('malformed')
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return off('malformed')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return off('malformed')
  const fields = parsed as Record<string, unknown>
  if (Object.keys(fields).some((key) => !FIELDS.has(key))) return off('unknown_field')
  if (fields.enabled !== true) return off('disabled')
  const node = fields.node
  return typeof node === 'string' && NODE_ID.test(node) ? { on: true, node } : off('bad_node')
}

export const relayPassLinePath = (home: string = homedir()): string => path.join(home, '.cookrew', RELAY_PASS_LINE_FILE)

const isMissing = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'

/** The setting as the file says it now. Never throws: an unreadable file is off. */
export function loadRelayPassLineSetting(
  file: string = relayPassLinePath(),
  read: (file: string) => string = (at) => readFileSync(at, 'utf8')
): RelayPassLineSetting {
  try {
    return readRelayPassLineSetting(read(file))
  } catch (error) {
    return isMissing(error) ? off('absent') : off('unreadable')
  }
}
