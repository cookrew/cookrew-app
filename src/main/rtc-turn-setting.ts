/**
 * IS THE DIRECT LINK'S TURN PATH ON, ON THIS MAC? OFF BY DEFAULT.
 *
 * On only while ~/.cookrew/rtc-turn.json is exactly an object whose `enabled`
 * is `true`. No file, any other value or a file that does not read is off:
 * an answer is then LAN and tailnet only, as before TURN, and no credential
 * is asked of a relay node. Read at each answer, so turning it on or off
 * needs no restart.
 *
 *   echo '{"enabled": true}' > ~/.cookrew/rtc-turn.json   # on
 *   rm ~/.cookrew/rtc-turn.json                            # off
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

export const RTC_TURN_SETTING_FILE = path.join(homedir(), '.cookrew', 'rtc-turn.json')
const SETTING_MAX = 4 * 1024

export function readRtcTurnSetting(file: string = RTC_TURN_SETTING_FILE): boolean {
  try {
    const text = readFileSync(file, 'utf8')
    if (text.length > SETTING_MAX) return false
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null && !Array.isArray(value) && (value as { enabled?: unknown }).enabled === true
  } catch {
    return false
  }
}
