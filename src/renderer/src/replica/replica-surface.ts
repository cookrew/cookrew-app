/**
 * THE COPY ITSELF: rrweb's Replayer, run in live mode inside the host document
 * (replica-host-doc.ts), where it builds the page with DOM calls from the
 * console's own code and draws it in a frame of its own (same-origin only, no
 * scripts, the host's policy inherited).
 *
 * rrweb's defaults are made for playing a recorded session back, not for
 * mirroring a live one, and three of them draw a wrong page here:
 *
 *   pauseAnimation  live mode is never "playing", so rrweb marks every rebuilt
 *                   document paused and every CSS animation stays at frame 0
 *                   (the spike's www.aliyun.com sections stayed invisible).
 *   useVirtualDom   an event older than the replay's baseline is applied "in
 *                   sync", and in sync a change goes to a virtual DOM that only
 *                   playback ever flushes. The baseline is a clock on the
 *                   phone, the events carry the Mac's: with the phone's clock
 *                   ahead, every change would wait for a flush that never comes.
 *   the baseline    with the Mac's clock ahead instead, rrweb holds each change
 *                   back by the difference. LIVE_BASELINE is later than any
 *                   timestamp, so every event is applied at once, in the order
 *                   it arrived, whatever either clock says.
 *
 * The frame is pinned to the layout viewport the Mac reported (hello.vw/vh),
 * not the Meta event's innerWidth, which on a page wider than the screen is the
 * widened width and lays the copy out wrong (the spike's fix 1).
 */
import type { ReplicaHello } from '../../../shared/replica-wire'
import type { RecordedEvent, ReplicaSurface } from './replica-apply'
import type { ReplicaMirror } from './replica-node'
import { patchCopy } from './replica-patch'

/** The part of rrweb's Replayer this uses. */
export interface ReplayerLike {
  readonly iframe: HTMLIFrameElement
  addEvent(event: RecordedEvent): void
  startLive(baselineTime?: number): void
  enableInteract(): void
  destroy(): void
  /** Node -> recorded id for the copy it built (replica-node.ts): what an intent names. */
  getMirror(): ReplicaMirror
}

export type ReplayerMaker = (events: [], config: Record<string, unknown>) => ReplayerLike

export const LIVE_REPLAYER_CONFIG = {
  liveMode: true,
  pauseAnimation: false,
  useVirtualDom: false,
  UNSAFE_replayCanvas: false,
  mouseTail: false,
  triggerFocus: false,
  showWarning: false,
  showDebug: false,
  skipInactive: false
} as const

/** Later than any event's timestamp: every event is applied as it arrives. */
export const LIVE_BASELINE = Number.MAX_SAFE_INTEGER

const META = 4
const FULL_SNAPSHOT = 2

/**
 * The snapshot with a Meta event in front of its full snapshot. rrweb shows its
 * frame only on a Meta (until then it is display:none), and the Mac sends one
 * only when the recorder made one: when it did not, the hello says the size.
 */
export function withMeta(hello: ReplicaHello, events: readonly RecordedEvent[]): readonly RecordedEvent[] {
  if (events.some((event) => event.type === META)) return events
  const full = events.find((event) => event.type === FULL_SNAPSHOT)
  const meta: RecordedEvent = { type: META, timestamp: full?.timestamp ?? 0, data: { href: '', width: hello.vw, height: hello.vh } }
  return [meta, ...events]
}

export interface RrwebSurfaceOptions {
  /** Where rrweb builds: the host document's body. */
  readonly root: () => HTMLElement
  readonly make: ReplayerMaker
  /**
   * A new copy is built in this frame, its nodes' recorded ids in `mirror`.
   * Called after rrweb's rebuild, which reopens the frame's document and so
   * drops any listener added before it.
   */
  readonly onMounted?: (frame: HTMLIFrameElement, mirror: ReplicaMirror) => void
  /** Events handed to rrweb are applied (after a mount, after onMounted). */
  readonly onApplied?: (frame: HTMLIFrameElement) => void
}

export function createRrwebSurface(options: RrwebSurfaceOptions): ReplicaSurface {
  let replayer: ReplayerLike | null = null

  const feed = (target: ReplayerLike, events: readonly RecordedEvent[], mounted: boolean): void => {
    for (const event of events) target.addEvent(event)
    // rrweb applies each event in a microtask of its own; one queued after them runs after all of them.
    void Promise.resolve().then(() => {
      if (replayer !== target) return
      if (mounted) options.onMounted?.(target.iframe, target.getMirror())
      options.onApplied?.(target.iframe)
    })
  }

  const close = (): void => {
    const old = replayer
    replayer = null
    old?.destroy()
  }

  return {
    mount: (hello, events) => {
      close()
      const next = options.make([], { ...LIVE_REPLAYER_CONFIG, root: options.root() })
      replayer = next
      next.startLive(LIVE_BASELINE)
      // The copy scrolls under the finger: rrweb's frame takes pointer events and scrolls.
      next.enableInteract()
      next.iframe.style.setProperty('width', `${hello.vw}px`, 'important')
      next.iframe.style.setProperty('height', `${hello.vh}px`, 'important')
      feed(next, withMeta(hello, events), true)
    },
    apply: (events) => {
      if (replayer) feed(replayer, events, false)
    },
    // After what was fed before it (rrweb applies in microtasks): a node a batch added is there to be patched.
    patch: (patch) => {
      const target = replayer
      if (target === null) return
      void Promise.resolve().then(() => {
        if (replayer === target) patchCopy(target.iframe.contentDocument, target.getMirror(), patch)
      })
    },
    close
  }
}
