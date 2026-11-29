/**
 * MAY THIS BROWSER TAKE THE PUBLIC PATHS (STUN, then TURN)? ON BY DEFAULT.
 *
 * Off only while localStorage `cookrew.rtcTurn` is "0" on the console's
 * origin, which `?rtc-turn=0` writes and `?rtc-turn=1` overwrites. Off, a
 * knock hands the browser no STUN server and never asks the Mac for TURN: the
 * LAN/tailnet knock and HTTPS, as before (path/companion.ts). Read at each knock.
 *
 * STORAGE THIS PAGE CANNOT READ counts as off: an opt-out written earlier may
 * be behind it, and a page that cannot see it must not override it.
 *
 *   localStorage.setItem('cookrew.rtcTurn', '0')   // off
 *   localStorage.setItem('cookrew.rtcTurn', '1')   // on (as is no value)
 */
export const RTC_TURN_FLAG = 'cookrew.rtcTurn'

const pageStorage = (): Pick<Storage, 'getItem'> | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/**
 * `?rtc-turn=0` that storage would not take (full, or refused): off for the
 * life of this page all the same, so the parameter taken off the address is
 * never an opt-out lost (security review, 2026-11-29).
 */
let pageOptOut = false

/** Tests only: the page's own opt-out forgotten. */
export const forgetPageOptOut = (): void => {
  pageOptOut = false
}

export function rtcTurnEnabled(storage: Pick<Storage, 'getItem'> | null = pageStorage()): boolean {
  if (pageOptOut || storage === null) return false
  try {
    return storage.getItem(RTC_TURN_FLAG) !== '0'
  } catch {
    return false
  }
}

/** The address parameter that sets the flag: `?rtc-turn=1` on, `?rtc-turn=0` off (kept). */
export const RTC_TURN_PARAM = 'rtc-turn'

/**
 * THE FLAG FROM THE ADDRESS, for a phone whose browser has no developer
 * console. `1` turns it on and `0` off, both written so the choice outlives
 * the page; any other value changes nothing. The search the address should
 * keep is returned (the parameter taken off, the rest in order), or null when
 * the parameter was not there and the address stays as it is. Storage that
 * throws leaves the flag as it was.
 */
export function applyRtcTurnParam(search: string, storage: Pick<Storage, 'setItem'> | null): string | null {
  const params = new URLSearchParams(search)
  if (!params.has(RTC_TURN_PARAM)) return null
  const value = params.get(RTC_TURN_PARAM)
  params.delete(RTC_TURN_PARAM)
  if (value === '0') pageOptOut = true
  if (value === '1') pageOptOut = false
  try {
    if (value === '1' || value === '0') storage?.setItem(RTC_TURN_FLAG, value)
  } catch {
    // A private window: what is stored stays as it was; a 0 still holds for this page.
  }
  const rest = params.toString()
  return rest === '' ? '' : `?${rest}`
}
