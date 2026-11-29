/**
 * WHETHER THE MAGPIE SHEET IS OPEN (routing/MagpieSheet.tsx). One sheet for
 * the app, opened from wherever Magpie's settings are offered (Launch
 * settings, the routing panel, the first run) and drawn once by its host.
 * `hosted` says a host is mounted: without one, Magpie's page opens in a card.
 */

type Listener = () => void

let open = false
let hosts = 0
const listeners = new Set<Listener>()

const emit = (): void => {
  for (const listener of [...listeners]) listener()
}

export const magpieSheet = {
  get: (): boolean => open,
  subscribe: (listener: Listener): (() => void) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  },
  show: (): void => {
    if (open) return
    open = true
    emit()
  },
  hide: (): void => {
    if (!open) return
    open = false
    emit()
  },
  /** A host mounted; the returned function unmounts it. */
  host: (): (() => void) => {
    hosts += 1
    return () => {
      hosts -= 1
      if (hosts === 0) magpieSheet.hide()
    }
  },
  hosted: (): boolean => hosts > 0
}
