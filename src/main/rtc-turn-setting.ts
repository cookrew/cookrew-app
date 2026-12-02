/**
 * IS THE DIRECT LINK'S TURN PATH ON, ON THIS MAC? ON BY DEFAULT.
 *
 * TURN is the second stage of the direct link (after direct ICE: LAN, tailnet
 * and the public address by STUN; before the relay's HTTPS line), and only at
 * the trusted node (rtc-trusted-node.ts). No ~/.cookrew/rtc-turn.json is on.
 * A file that is there is on only while it is exactly an object whose
 * `enabled` is `true`: `false`, any other value, a file that does not parse
 * or does not read is off, and an answer is then LAN, tailnet and STUN only,
 * and no credential is asked of a relay node. Read at each answer, so turning
 * it on or off needs no restart.
 *
 *   echo '{"enabled": false}' > ~/.cookrew/rtc-turn.json   # off
 *   rm ~/.cookrew/rtc-turn.json                             # on (the default)
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { cookrewHome } from './cookrew-home'

export const RTC_TURN_SETTING_FILE = path.join(cookrewHome(), 'rtc-turn.json')
const SETTING_MAX = 4 * 1024

const isMissing = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'ENOENT'

export function readRtcTurnSetting(file: string = RTC_TURN_SETTING_FILE): boolean {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch (error) {
    return isMissing(error)
  }
  if (text.length > SETTING_MAX) return false
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null && !Array.isArray(value) && (value as { enabled?: unknown }).enabled === true
  } catch {
    return false
  }
}
