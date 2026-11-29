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
