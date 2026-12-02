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
 * A hint at the foot says when the finger's tap or typing was not done by the
 * Mac (read-only) or could not be sent (replica-acting.ts); like the badge it
 * takes no touch.
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { MobileBrowserFrame } from '../MobileBrowserFrame'
import { REPLICA_HINT_TEXT } from './replica-acting'
import { replicaBadgeText, replicaFit, type ReplicaFit } from './replica-face'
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

const HINT: CSSProperties = {
  position: 'absolute',
  left: '50%',
  bottom: 16,
  transform: 'translateX(-50%)',
  zIndex: 4,
  maxWidth: 'calc(100% - 32px)',
  padding: '6px 12px',
  borderRadius: 999,
  font: '500 12px/18px system-ui, sans-serif',
  color: '#fff',
  background: 'rgba(20, 17, 10, 0.78)',
  pointerEvents: 'none',
  textAlign: 'center'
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
  const { view, hint, bytes, lowData } = useReplicaStream(props.browserId, props.open, stageRef)
  const box = useBoxSize(faceRef)
  const fit = view.kind === 'native' ? replicaFit(box, view.vw, view.vh) : null
  // The face, why the picture, what the card has cost so far, and whether low data was asked for.
  const said = props.open ? replicaBadgeText(view, { bytes, lowData }) : null

  return (
    <div
      ref={faceRef}
      className="browser-body replica-face"
      data-replica={view.kind}
      data-replica-reason={view.kind === 'picture' ? view.reason : undefined}
      style={FACE}
    >
      {/*
        ONE LINE AT A TIME (owner, 2026-11-30: 两路画面同时在加载). The picture is
        mounted only once the replica has said it cannot be drawn: its own line
        would otherwise stream pixels nobody looks at, and a card opening would
        load two views at once. While the copy loads, the stage holds a plain
        placeholder; the fallback mounts the picture at the moment it is needed.
        NEVER BLANK (owner, 2026-12-01): the placeholder lasts at most
        REPLICA_MOUNT_MS (replica-run.ts), a line that fails before a copy is the
        picture at once, and a card showing the picture keeps it while its replica
        line is dialled again (replica-redial.ts).
      */}
      {view.kind === 'picture' || view.kind === 'off' ? <MobileBrowserFrame {...props} /> : null}
      <div ref={stageRef} className="replica-stage nodrag nowheel" aria-hidden={fit === null} style={stageStyle(fit)} />
      {said !== null && (
        <span className="replica-badge" role="status" aria-live="polite" style={BADGE}>
          {said}
        </span>
      )}
      {fit !== null && hint !== null && (
        <span className="replica-hint" role="status" aria-live="polite" data-hint={hint} style={HINT}>
          {REPLICA_HINT_TEXT[hint]}
        </span>
      )}
    </div>
  )
}
