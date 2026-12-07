/**
 * A BROWSER CARD ON THE PHONE/CONSOLE, DRAWN BY THE LAYOUT STREAM (the default
 * for a web page there; path/layout-flag.ts · layoutEnabled).
 *
 * ONE LINE AT A TIME (owner, 2026-11-30): the picture (MobileBrowserFrame,
 * untouched) is mounted only once the layout stream has said it cannot draw
 * this card; while the first list comes, the stage holds a plain placeholder,
 * bounded by the run's own wait. The stage is the phone's view: the Mac lays the
 * page out at its size, and the run draws it into one canvas there and takes
 * the finger on it. The badge says which face is drawn and what it has cost
 * (layout-face.ts).
 */
import { useRef, type CSSProperties } from 'react'
import { MobileBrowserFrame } from '../MobileBrowserFrame'
import { LAYOUT_HINT_TEXT } from './layout-face'
import { layoutBadgeText } from './layout-face'
import { useLayoutStream } from './use-layout-stream'
import { LiveCursors } from '../use/UseOverlay'

type FrameProps = Parameters<typeof MobileBrowserFrame>[0]

const FACE: CSSProperties = { position: 'relative', display: 'flex', flexDirection: 'column', isolation: 'isolate' }

const stageStyle = (shown: boolean): CSSProperties => ({
  position: 'absolute',
  inset: 0,
  overflow: 'hidden',
  background: '#fff',
  zIndex: 1,
  ...(shown ? {} : { visibility: 'hidden', pointerEvents: 'none' })
})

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

export function LayoutFrame(props: FrameProps): React.JSX.Element {
  const stageRef = useRef<HTMLDivElement>(null)
  const { view, bytes, hint } = useLayoutStream(props.browserId, props.open, stageRef)
  const picture = view.kind === 'picture' || view.kind === 'off'
  const said = props.open ? layoutBadgeText(view, { bytes }) : null

  return (
    <div className="browser-body layout-face" data-layout={view.kind} data-layout-reason={view.kind === 'picture' ? view.reason : undefined} style={FACE}>
      {picture ? <MobileBrowserFrame {...props} /> : null}
      <div ref={stageRef} className="layout-stage nodrag nowheel" aria-hidden={picture} style={stageStyle(!picture)} />
      {/* The picture draws the agents' cursors itself; the stage is the page's viewport, so they go over it. */}
      {!picture && <LiveCursors card={props.browserId} />}
      {said !== null && (
        <span className="layout-badge" role="status" aria-live="polite" style={BADGE}>
          {said}
        </span>
      )}
      {!picture && hint !== null && (
        <span className="layout-hint" role="status" aria-live="polite" style={HINT}>
          {LAYOUT_HINT_TEXT[hint]}
        </span>
      )}
    </div>
  )
}
