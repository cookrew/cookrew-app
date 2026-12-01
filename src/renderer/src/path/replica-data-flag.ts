/**
 * MAY THIS PHONE ASK FOR THE LOW-DATA PLAN? NO BY DEFAULT.
 *
 * Owner 2026-12-02: the phone used 2.22 GB of a 2 GB monthly plan in two days;
 * the replica's ROI tiles dominate. Low data is opt-in: `?data=low` on the
 * console address, or localStorage `cookrew.replica.data = 'low'`. On, the
 * phone's replica socket carries `data=low` (shared/replica-wire.ts), and the
 * Mac runs the stricter tile plan for this card while every viewer asks for it
 * (main/replica/replica-tiles.ts). A phone that says nothing keeps today's URL
 * and plan exactly.
 *
 * `?data=high` is the way back, written the same way; any other value changes
 * nothing. Storage a page cannot use holds the address's choice for the life of
 * the page, as the replica flag does (path/replica-flag.ts).
 *
 *   localStorage.setItem('cookrew.replica.data', 'low')   // low data
 *   localStorage.setItem('cookrew.replica.data', 'high')  // today's plan
 */
export const REPLICA_DATA_FLAG = 'cookrew.replica.data'

/** The address parameter that sets the flag: `?data=low`, `?data=high` (kept). */
export const REPLICA_DATA_PARAM = 'data'

const LOW = 'low'
const HIGH = 'high'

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
export const forgetPageReplicaDataChoice = (): void => {
  pageChoice = null
}

export function replicaDataLow(storage: Pick<Storage, 'getItem'> | null = pageStorage()): boolean {
  if (pageChoice !== null) return pageChoice
  // NO storage still means today's plan: a phone in a private window is not
  // silently put on a throttled card.
  if (storage === null) return false
  try {
    return storage.getItem(REPLICA_DATA_FLAG) === LOW
  } catch {
    return false
  }
}

/**
 * THE FLAG FROM THE ADDRESS. `low` turns it on and `high` off, both written so
 * the choice outlives the page; any other value changes nothing. The search the
 * address should keep is returned (the parameter taken off, the rest in order),
 * or null when the parameter was not there and the address stays as it is.
 * Storage that throws keeps the choice for this page only.
 */
export function applyReplicaDataParam(search: string, storage: Pick<Storage, 'setItem'> | null): string | null {
  const params = new URLSearchParams(search)
  if (!params.has(REPLICA_DATA_PARAM)) return null
  const value = params.get(REPLICA_DATA_PARAM)
  params.delete(REPLICA_DATA_PARAM)
  if (value === LOW || value === HIGH) {
    try {
      if (storage === null) throw new Error('no storage')
      storage.setItem(REPLICA_DATA_FLAG, value)
      pageChoice = null
    } catch {
      // A private window or a full quota: this page holds the choice itself.
      pageChoice = value === LOW
    }
  }
  const rest = params.toString()
  return rest === '' ? '' : `?${rest}`
}
