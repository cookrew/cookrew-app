import { useEffect, useState } from 'react'
import { cookrew } from '../api'
import type { BrowserHandoff } from '../../../shared/browser-handoff'

/**
 * Browser cards agents handed to the person (cookrew browser handoff), live from
 * the machine; none on a machine without handoffs. The HITL box pops each one's
 * own artifact card (BarGroups.tsx): no other UI.
 */
export function useBrowserHandoffs(): readonly BrowserHandoff[] {
  const [list, setList] = useState<readonly BrowserHandoff[]>([])
  useEffect(() => {
    let alive = true
    const api = cookrew()
    api.browserHandoffs?.().then((first) => { if (alive) setList(first) }).catch(() => {})
    const off = api.onBrowserHandoffs?.((next) => { if (alive) setList(next) })
    return () => { alive = false; off?.() }
  }, [])
  return list
}
