import { gaugeCells, NO_GPU, NO_READING, type GaugeCell, type MachineGauges } from '../../../shared/machine-gauges'
import './gauges.css'

/**
 * ONE MACHINE'S GAUGES AS A ROW OF CELLS (CPU, MEM, DISK, GPU), whoever read
 * them: the desktop's gauge store (MachineGauges.tsx) or the console's relay
 * (RelayGaugeLine.tsx). Apart from both so the console's first load carries the
 * row and not the app's store (tests/console-first-load.test.ts).
 *
 * undefined: nothing has answered yet; null: no reading; else the reading.
 */
export type GaugeReading = MachineGauges | null | undefined

const WAITING_CELLS: readonly GaugeCell[] = (['CPU', 'MEM', 'DISK', 'GPU'] as const).map((label) => ({
  key: label === 'MEM' ? 'memory' : (label.toLowerCase() as GaugeCell['key']),
  label,
  value: '…',
  sub: null,
  share: null,
  tone: 'calm'
}))

/** No number in the cell: a failed read, or no GPU at all. Both are muted words, which may wrap. */
const numberless = (cell: GaugeCell): boolean => cell.value === NO_READING || cell.value === NO_GPU

const spoken = (cell: GaugeCell): string => `${cell.label} ${cell.value}${cell.sub ? `, ${cell.sub}` : ''}`

function Cell({ cell }: { cell: GaugeCell }): React.JSX.Element {
  return (
    <span className="zv-gauge" data-gauge={cell.key} data-tone={cell.tone} data-none={numberless(cell) ? '' : undefined} role="img" aria-label={spoken(cell)}>
      <span className="zv-gauge-label">{cell.label}</span>
      <span className="zv-gauge-value">{cell.value}</span>
      {cell.sub !== null && <span className="zv-gauge-sub">{cell.sub}</span>}
      {cell.share !== null && (
        <span className="zv-gauge-track"><span className="zv-gauge-fill" style={{ transform: `scaleX(${Number(cell.share.toFixed(3))})` }} /></span>
      )}
    </span>
  )
}

/** What a reading looks like, whoever holds it. */
export function GaugeRow({ reading }: { reading: GaugeReading }): React.JSX.Element {
  if (reading === null) return <span className="zv-gauges zv-gauges-none">{NO_READING}</span>
  const waiting = reading === undefined
  return (
    <span className="zv-gauges" data-waiting={waiting ? '' : undefined}>
      {(waiting ? WAITING_CELLS : gaugeCells(reading)).map((cell) => <Cell key={cell.key} cell={cell} />)}
    </span>
  )
}

