import { useCallback, useEffect, useState } from 'react'
import { cookrew } from '../api'
import { useDesktopDeviceCreation } from '../new-thing/DesktopDeviceCreation'
import type { WatchHere } from './device-rows'

export function DevicePairing({ disabled }: { readonly disabled: boolean }): React.JSX.Element {
  const creation = useDesktopDeviceCreation()
  return (
    <div className="cr-acct-row cr-acct-add">
      <button type="button" className="gs-ghost" disabled={disabled || !creation} aria-haspopup="dialog" onClick={creation?.open}>
        <span aria-hidden="true">＋</span> NEW DEVICE
      </button>
    </div>
  )
}

/**
 * Whether a watch is paired with THIS machine, and the verb that forgets it.
 * `seen` is bumped by the caller when a pairing sheet closes, so a watch paired
 * a moment ago is on the list without reopening the tab.
 */
export function useWatchHere(seen: number): WatchHere & { readonly forget: () => Promise<boolean> } {
  const api = cookrew()
  const [here, setHere] = useState<WatchHere>(NOT_PAIRED)
  useEffect(() => {
    let live = true
    void api.watchState?.().then(
      (state) => {
        if (live) setHere({ paired: state.paired, deviceId: state.deviceId ?? null })
      },
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [api, seen])
  const forget = useCallback(async (): Promise<boolean> => {
    const call = api.watchForget
    if (!call) return false
    try {
      await call()
      setHere(NOT_PAIRED)
      return true
    } catch {
      return false
    }
  }, [api])
  return { ...here, forget }
}

const NOT_PAIRED: WatchHere = { paired: false, deviceId: null }
