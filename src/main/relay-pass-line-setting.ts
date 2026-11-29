import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

/**
 * THE OWNER'S SWITCH FOR A SECOND LINE, AT A STANDALONE RELAY — ON BY DEFAULT.
 *
 * The Mac's own line at the registry (canvas-link.ts, held on the account
 * session) is not touched by any of this. A second line, at one relay node of
 * the operator's (relay/), is held on a relay pass instead (relay-pass-line.ts),
 * and this file decides where:
 *
 *   no file                            auto: ask the registry which relays
 *                                      there are (GET /v2/me/relay-nodes) and
 *                                      hold the line at the first by id
 *                                      (relay-pass-line-auto.ts)
 *   ~/.cookrew/relay-pass-line.json    { "enabled": false }                 off
 *                                      { "enabled": true, "node": "hk-1" }  that node only
 *
 * A FILE THAT IS THERE MUST SAY ONE OF THOSE EXACTLY. One that cannot be read,
 * is not that object, names a node id the relay itself would refuse, or has any
 * other field is off: the owner wrote something, and a line they cannot have
 * meant is a path into this Mac nobody is watching. Only the absence of a file
 * is the default.
 *
 * THE ADDRESS IS NEVER READ FROM THE FILE, nor from the registry's node list.
 * Where a node answers is the registry's to say, with every pass it mints for
 * it (its allow-list, `hk-1=https://…`; relay-pass-line-cache.ts ·
 * readLinePass). A file that names an origin of its own is refused whole rather
 * than having the field ignored: a setting that looks like it does something it
 * does not is worse than one that is plainly off.
 */

export const RELAY_PASS_LINE_FILE = 'relay-pass-line.json'
/** The setting is two fields; anything this large is not one. */
export const RELAY_PASS_LINE_FILE_MAX = 1024
/** The relay's own rule for `node.id` (relay/src/config-values.ts), and the registry's (v2-relay-pass.ts). */
const NODE_ID = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const FIELDS = new Set(['enabled', 'node'])

export type RelayPassLineOff = 'unreadable' | 'malformed' | 'disabled' | 'bad_node' | 'unknown_field'

/** `node: null` is auto (no file): the registry's first listed node. A string is the one node the file pins. */
export type RelayPassLineSetting = { readonly on: false; readonly why: RelayPassLineOff } | { readonly on: true; readonly node: string | null }

const AUTO: RelayPassLineSetting = { on: true, node: null }

const off = (why: RelayPassLineOff): RelayPassLineSetting => ({ on: false, why })

/** The file's text (null: there is none, which is auto), read as the setting. */
export function readRelayPassLineSetting(raw: string | null): RelayPassLineSetting {
  if (raw === null) return AUTO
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

/** The setting as the file says it now. Never throws: no file is auto, an unreadable one is off. */
export function loadRelayPassLineSetting(
  file: string = relayPassLinePath(),
  read: (file: string) => string = (at) => readFileSync(at, 'utf8')
): RelayPassLineSetting {
  try {
    return readRelayPassLineSetting(read(file))
  } catch (error) {
    return isMissing(error) ? AUTO : off('unreadable')
  }
}
