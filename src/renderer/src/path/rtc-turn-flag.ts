/**
 * IS THE DIRECT LINK'S TURN PATH ON, IN THIS BROWSER? OFF BY DEFAULT.
 *
 * On only while localStorage `cookrew.rtcTurn` is "1" on the console's
 * origin. Off, a knock asks no relay node for anything and never tells the
 * Mac it is off the LAN, which is exactly the knock before TURN
 * (path/rtc-turn.ts, path/companion.ts). Read at each knock.
 *
 *   localStorage.setItem('cookrew.rtcTurn', '1')   // on
 *   localStorage.removeItem('cookrew.rtcTurn')     // off
 */
export const RTC_TURN_FLAG = 'cookrew.rtcTurn'

const pageStorage = (): Pick<Storage, 'getItem'> | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

export function rtcTurnEnabled(storage: Pick<Storage, 'getItem'> | null = pageStorage()): boolean {
  try {
    return storage?.getItem(RTC_TURN_FLAG) === '1'
  } catch {
    return false
  }
}

/** The address parameter that sets the flag: `?rtc-turn=1` on, `?rtc-turn=0` off. */
export const RTC_TURN_PARAM = 'rtc-turn'

/**
 * THE FLAG FROM THE ADDRESS, for a phone whose browser has no developer
 * console. `1` turns it on and `0` off; any other value changes nothing. The
 * search the address should keep is returned (the parameter taken off, the
 * rest in order), or null when the parameter was not there and the address
 * stays as it is. Storage that throws leaves the flag as it was.
 */
export function applyRtcTurnParam(search: string, storage: Pick<Storage, 'setItem' | 'removeItem'> | null): string | null {
  const params = new URLSearchParams(search)
  if (!params.has(RTC_TURN_PARAM)) return null
  const value = params.get(RTC_TURN_PARAM)
  params.delete(RTC_TURN_PARAM)
  try {
    if (value === '1') storage?.setItem(RTC_TURN_FLAG, '1')
    else if (value === '0') storage?.removeItem(RTC_TURN_FLAG)
  } catch {
    // A private window: the flag stays as it was.
  }
  const rest = params.toString()
  return rest === '' ? '' : `?${rest}`
}
