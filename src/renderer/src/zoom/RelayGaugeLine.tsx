import { memo, useEffect, useState } from 'react'
import { parseMachineGauges } from '../../../shared/machine-gauges'
import { GaugeRow, type GaugeReading } from './gauge-row'

/**
 * A MACHINE'S GAUGES UNDER ITS NAME ON THE CONSOLE'S DEVICES LEVEL (owner,
 * 2026-11-28: every device drawn as the desktop draws this one, its gauges
 * too). The desktop's line (MachineGauges.tsx · MachineGaugeLine) reads
 * through the app's store, which the console's first load must not carry; this
 * leaf asks that machine itself, through the page's relay, the way the desktop
 * asks another machine: one question out at a time, the next set only once it
 * has answered, none while the tab is hidden, and none once the line is gone.
 */

/** As the desktop asks another machine (gauge-store.ts · GAUGE_REMOTE_POLL_MS): each question crosses the relay twice. */
export const RELAY_GAUGE_POLL_MS = 10_000

export type ReadGauges = (machineId: string) => Promise<unknown | null>

export const RelayGaugeLine = memo(function RelayGaugeLine({ machineId, read }: { machineId: string; read: ReadGauges }): React.JSX.Element {
  const [reading, setReading] = useState<GaugeReading>(undefined)
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | null = null
    const hidden = (): boolean => typeof document !== 'undefined' && document.visibilityState === 'hidden'
    const ask = async (): Promise<void> => {
      timer = null
      if (!hidden()) {
        const answer = await read(machineId).catch(() => null)
        if (!alive) return
        setReading(parseMachineGauges(answer))
      }
      if (alive) timer = setTimeout(() => void ask(), RELAY_GAUGE_POLL_MS)
    }
    void ask()
    return () => {
      alive = false
      if (timer !== null) clearTimeout(timer)
    }
  }, [machineId, read])
  return (
    <span className="zv-gauge-line">
      <GaugeRow reading={reading} />
    </span>
  )
})
