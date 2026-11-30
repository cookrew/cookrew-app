/**
 * A BROWSER CARD ON THE PHONE/CONSOLE, WITH THE NATIVE PAGE REPLICA (flag on).
 *
 * The picture (MobileBrowserFrame, untouched) stays underneath and keeps its
 * own line: it is what the card shows while the replica loads, and what it is
 * again the moment the replica falls back. Over it, a stage holds the replica's
 * host frame (replica-host-doc.ts); it is shown, and takes the finger, only
 * while the copy is drawn and healthy. The copy is laid out at the page's own
 * viewport and scaled to fit, letterboxed as the picture is.
 *
 * The stage sits above the picture's canvas but under its live dot, its
 * buttons and its notes, so "open in browser" and the rest stay in reach.
 * The badge in the corner says which face is drawn, native or picture, and why (replica-face.ts).
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { MobileBrowserFrame } from '../MobileBrowserFrame'
import { replicaBadge, replicaFit, type ReplicaFit } from './replica-face'
import { useReplicaStream } from './use-replica-stream'

type FrameProps = Parameters<typeof MobileBrowserFrame>[0]

const FACE: CSSProperties = { position: 'relative', display: 'flex', flexDirection: 'column', isolation: 'isolate' }

const HIDDEN_STAGE: CSSProperties = { position: 'absolute', inset: 0, visibility: 'hidden', pointerEvents: 'none', zIndex: 1 }

const stageStyle = (fit: ReplicaFit | null): CSSProperties =>
  fit === null
    ? HIDDEN_STAGE
    : {
        position: 'absolute',
        left: fit.left,
        top: fit.top,
        width: fit.width,
        height: fit.height,
        transform: fit.scale === 1 ? undefined : `scale(${fit.scale})`,
        transformOrigin: '0 0',
        overflow: 'hidden',
        background: '#fff',
        borderRadius: 10,
        zIndex: 1
      }

const BADGE: CSSProperties = {
  position: 'absolute',
  top: 8,
  left: 8,
  zIndex: 4,
  padding: '2px 8px',
  borderRadius: 999,
  font: '500 11px/16px system-ui, sans-serif',
  color: '#fff',
  background: 'rgba(20, 17, 10, 0.62)',
  pointerEvents: 'none',
  whiteSpace: 'nowrap'
}

/** The face's content box, kept as it resizes. */
function useBoxSize(ref: React.RefObject<HTMLElement | null>): { w: number; h: number } {
  const [box, setBox] = useState({ w: 0, h: 0 })
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = (): void => {
      const w = element.clientWidth
      const h = element.clientHeight
      setBox((prev) => (prev.w === w && prev.h === h ? prev : { w, h }))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return box
}

export function ReplicaFrame(props: FrameProps): React.JSX.Element {
  const faceRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const view = useReplicaStream(props.browserId, props.open, stageRef)
  const box = useBoxSize(faceRef)
  const fit = view.kind === 'native' ? replicaFit(box, view.vw, view.vh) : null
  const badge = props.open ? replicaBadge(view) : null
  const said = badge === null ? null : badge.why === null ? badge.text : `${badge.text} · ${badge.why}`

  return (
    <div
      ref={faceRef}
      className="browser-body replica-face"
      data-replica={view.kind}
      data-replica-reason={view.kind === 'picture' ? view.reason : undefined}
      style={FACE}
    >
      <MobileBrowserFrame {...props} />
      <div ref={stageRef} className="replica-stage nodrag nowheel" aria-hidden={fit === null} style={stageStyle(fit)} />
      {said !== null && (
        <span className="replica-badge" role="status" aria-live="polite" style={BADGE}>
          {said}
        </span>
      )}
    </div>
  )
}
