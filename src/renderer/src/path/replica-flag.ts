/**
 * MAY THIS PHONE DRAW A BROWSER CARD AS THE LAYOUT STREAM? ON BY DEFAULT.
 *
 * One flag, `cookrew.replica` on the console's origin: `0` turns the layout stream off and the card is the live
 * picture exactly as 0.6.97 drew it; anything else (no value, `1`, unreadable storage) is on. `?replica=0` writes
 * it off and `?replica=1` writes it on, and both are taken off the address. The Mac's own switch
 * (~/.cookrew/replica.json) is a second lock: with it off the phone falls back to the picture either way.
 *
 *   localStorage.setItem('cookrew.replica', '0')   // off (the picture)
 *   localStorage.setItem('cookrew.replica', '1')   // on (the layout stream)
 */
export const REPLICA_FLAG = 'cookrew.replica'

/** The address parameter that sets the flag: `?replica=0` off, `?replica=1` on (kept). */
export const REPLICA_PARAM = 'replica'

const pageStorage = (): Pick<Storage, 'getItem'> | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** What this page's own address said, when storage could not keep it; null when it said nothing. */
let pageChoice: boolean | null = null

/** Tests only: the page's own choice forgotten. */
export const forgetPageReplicaChoice = (): void => {
  pageChoice = null
}

export function replicaEnabled(storage: Pick<Storage, 'getItem'> | null = pageStorage()): boolean {
  if (pageChoice !== null) return pageChoice
  // ON BY DEFAULT (owner 2026-12-05): the layout stream is the phone's view of a browser card.
  if (storage === null) return true
  try {
    return storage.getItem(REPLICA_FLAG) !== '0'
  } catch {
    return true
  }
}

/**
 * THE FLAG FROM THE ADDRESS. `1` turns it on and `0` off, both written so the choice outlives the page; any other
 * value changes nothing. The search the address should keep is returned (the parameter taken off the rest, in
 * order), or null when the parameter was not there and the address stays as it is. Storage that throws keeps the
 * choice for this page only.
 */
export function applyReplicaParam(search: string, storage: Pick<Storage, 'setItem'> | null): string | null {
  const params = new URLSearchParams(search)
  if (!params.has(REPLICA_PARAM)) return null
  const value = params.get(REPLICA_PARAM)
  params.delete(REPLICA_PARAM)
  if (value === '1' || value === '0') {
    try {
      if (storage === null) throw new Error('no storage')
      storage.setItem(REPLICA_FLAG, value)
      pageChoice = null
    } catch {
      // A private window or a full quota: this page holds the choice itself.
      pageChoice = value === '1'
    }
  }
  const rest = params.toString()
  return rest === '' ? '' : `?${rest}`
}
