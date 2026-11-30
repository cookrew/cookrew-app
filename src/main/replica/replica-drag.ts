/**
 * A DRAG AS A HAND MAKES IT, for a phone's drag on a tile (replica-intents.ts):
 * a slider captcha watches the path, not only its ends.
 *
 * REPLICA_DRAG_STEPS moves spread over REPLICA_DRAG_MS, eased in and out (a
 * hand starts slowly, speeds up and settles on its target), the last one
 * exactly on the end. Deterministic: the same drag is the same path.
 */

export const REPLICA_DRAG_STEPS = 12
export const REPLICA_DRAG_MS = 350

/** Two points of a box in viewport points (tile-script.ts · spot). */
export interface Spot {
  readonly x: number
  readonly y: number
  readonly tx: number
  readonly ty: number
  readonly inView: boolean
}

export interface DragStep {
  /** Milliseconds to wait before this move. */
  readonly wait: number
  readonly x: number
  readonly y: number
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** The recorder's `spot` answer read strictly; null for anything else. */
export function spotOf(raw: unknown): Spot | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { x, y, tx, ty, inView } = raw as Record<string, unknown>
  if (!finite(x) || !finite(y) || !finite(tx) || !finite(ty) || typeof inView !== 'boolean') return null
  return { x, y, tx, ty, inView }
}

const ease = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)

/** The moves from the start of `spot` to its end, after the press. */
export function dragPath(spot: Spot): DragStep[] {
  const wait = REPLICA_DRAG_MS / REPLICA_DRAG_STEPS
  return Array.from({ length: REPLICA_DRAG_STEPS }, (_, index) => {
    const t = ease((index + 1) / REPLICA_DRAG_STEPS)
    return {
      wait,
      x: Math.round((spot.x + (spot.tx - spot.x) * t) * 100) / 100,
      y: Math.round((spot.y + (spot.ty - spot.y) * t) * 100) / 100
    }
  })
}
