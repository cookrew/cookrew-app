import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { cookrewHome } from '../cookrew-home'

/**
 * THE LAYOUT STREAM'S SWITCH.
 *
 * `~/.cookrew/replica.json` with `{"enabled": true}` lets a phone open a card's layout stream
 * (layout-route.ts). Anything else is off: no file, a file that does not parse, `"enabled": "true"`. Off, the
 * socket is refused before any card is looked at, so the picture (browser-cast.ts, frozen at 0.6.97) is what
 * every phone gets, as before.
 *
 * Read for every viewer that dials, never cached: turning it on or off takes effect for the next viewer without a
 * restart. A viewer already watching keeps its stream until it leaves.
 */

export function layoutSettingFile(): string {
  return path.join(cookrewHome(), 'replica.json')
}

/** On only for exactly `{"enabled": true}`. */
export function parseLayoutSetting(raw: unknown): boolean {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw) && (raw as { enabled?: unknown }).enabled === true
}

/** Is the replica on now? Absent or unreadable is off. */
export function layoutOn(file: string = layoutSettingFile()): boolean {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return false
  }
  try {
    return parseLayoutSetting(JSON.parse(text))
  } catch (error) {
    console.error('The layout stream switch could not be read; it stays off:', error)
    return false
  }
}
