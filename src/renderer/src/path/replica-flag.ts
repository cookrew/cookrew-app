/**
 * MAY THIS PHONE DRAW A BROWSER CARD AS A NATIVE PAGE REPLICA? OFF BY DEFAULT
 * (pending the final security audit, 2026-12-02; see replicaEnabled).
 *
 * On only while localStorage `cookrew.replica` is "1" on the console's origin,
 * which `?replica=1` writes and `?replica=0` overwrites. Off, the card is the
 * live picture exactly as 0.6.97 drew it: the browser layer renders
 * MobileBrowserFrame itself and no replica code runs (replica/replica-face.ts).
 * Read at each render of a card.
 *
 * STORAGE THIS PAGE CANNOT USE counts as off, unless the address said otherwise
 * on this very page: a `?replica=` that storage would not take (a private
 * window, a full quota) still holds for the life of the page, so a phone with no
 * developer console can try the replica, and turn it off, all the same.
 *
 *   localStorage.setItem('cookrew.replica', '1')   // on
 *   localStorage.setItem('cookrew.replica', '0')   // off (as is no value, or any other)
 */
export const REPLICA_FLAG = 'cookrew.replica'

/** The address parameter that sets the flag: `?replica=1` on, `?replica=0` off (kept). */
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
  // OFF BY DEFAULT, PENDING THE FINAL SECURITY AUDIT (2026-12-02). The owner's
  // 2026-11-30 ruling ("manus按这一版本开发": on by default, only '0' off) is held
  // back until the audit clears the replica's handling of secrets; then this
  // goes back to `!== '0'`. Meanwhile only an explicit '1' (or ?replica=1) turns
  // it on, and storage a page cannot read is off. The host switch
  // (~/.cookrew/replica.json) is off by default as well.
  if (storage === null) return false
  try {
    return storage.getItem(REPLICA_FLAG) === '1'
  } catch {
    return false
  }
}

/**
 * THE FLAG FROM THE ADDRESS. `1` turns it on and `0` off, both written so the
 * choice outlives the page; any other value changes nothing. The search the
 * address should keep is returned (the parameter taken off, the rest in order),
 * or null when the parameter was not there and the address stays as it is.
 * Storage that throws keeps the choice for this page only.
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
 * the page, as the replica flag does.
 *
 *   localStorage.setItem('cookrew.replica.data', 'low')   // low data
 *   localStorage.setItem('cookrew.replica.data', 'high')  // today's plan
 */
export const REPLICA_DATA_FLAG = 'cookrew.replica.data'

/** The address parameter that sets the flag: `?data=low`, `?data=high` (kept). */
export const REPLICA_DATA_PARAM = 'data'

const LOW = 'low'
const HIGH = 'high'

const dataStorage = (): Pick<Storage, 'getItem'> | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** What this page's own address said, when storage could not keep it; null when it said nothing. */
let dataPageChoice: boolean | null = null

/** Tests only: the page's own choice forgotten. */
export const forgetPageReplicaDataChoice = (): void => {
  dataPageChoice = null
}

export function replicaDataLow(storage: Pick<Storage, 'getItem'> | null = dataStorage()): boolean {
  if (dataPageChoice !== null) return dataPageChoice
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
      dataPageChoice = null
    } catch {
      // A private window or a full quota: this page holds the choice itself.
      dataPageChoice = value === LOW
    }
  }
  const rest = params.toString()
  return rest === '' ? '' : `?${rest}`
}

/**
 * MAY THIS PHONE DRAW A BROWSER CARD AS THE LAYOUT STREAM? YES BY DEFAULT
 * (owner 2026-12-03: 这一版可以了，集成并发个版本).
 *
 * The Mac's Chrome lays the page out and the phone draws the result itself
 * (layout/LayoutFrame.tsx); a Mac that cannot, or will not, says so and the
 * card is the picture exactly as 0.6.97 drew it. Only `cookrew.layout` = "0"
 * turns it off, which `?layout=0` writes and `?layout=1` overwrites. Storage a
 * page cannot read counts as on (the Mac still decides), unless the address
 * said otherwise on this very page. An explicit `cookrew.replica` = "1" keeps
 * the old DOM replica instead (replica/replica-face.ts).
 *
 *   localStorage.setItem('cookrew.layout', '0')   // off: the picture
 *   localStorage.setItem('cookrew.layout', '1')   // on (as is no value)
 */
export const LAYOUT_FLAG = 'cookrew.layout'

/** The address parameter that sets the flag: `?layout=0` off, `?layout=1` on (kept). */
export const LAYOUT_PARAM = 'layout'

/** What this page's own address said, when storage could not keep it; null when it said nothing. */
let layoutPageChoice: boolean | null = null

/** Tests only: the page's own choice forgotten. */
export const forgetPageLayoutChoice = (): void => {
  layoutPageChoice = null
}

export function layoutEnabled(storage: Pick<Storage, 'getItem'> | null = pageStorage()): boolean {
  if (layoutPageChoice !== null) return layoutPageChoice
  if (storage === null) return true
  try {
    return storage.getItem(LAYOUT_FLAG) !== '0'
  } catch {
    return true
  }
}

/**
 * THE FLAG FROM THE ADDRESS, as applyReplicaParam: `1` on and `0` off, both
 * written; any other value changes nothing. The search to keep is returned, or
 * null when the parameter was not there. Storage that throws keeps the choice
 * for this page only.
 */
export function applyLayoutParam(search: string, storage: Pick<Storage, 'setItem'> | null): string | null {
  const params = new URLSearchParams(search)
  if (!params.has(LAYOUT_PARAM)) return null
  const value = params.get(LAYOUT_PARAM)
  params.delete(LAYOUT_PARAM)
  if (value === '1' || value === '0') {
    try {
      if (storage === null) throw new Error('no storage')
      storage.setItem(LAYOUT_FLAG, value)
      layoutPageChoice = null
    } catch {
      layoutPageChoice = value === '1'
    }
  }
  const rest = params.toString()
  return rest === '' ? '' : `?${rest}`
}
