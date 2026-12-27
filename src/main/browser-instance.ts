import type { FieldReport } from './page-fields'
import type { CdpInputCommand } from '../shared/cast-input'
import type { ViewerWho } from '../shared/remote-access'
import type { UseStatus } from '../shared/use-signal'
import type { Gesture } from './vphone-input'
import type { ViewportMetrics } from '../shared/cast-viewport'
import type { BrowserTab } from '../shared/model'
import type { BrowserViewportState } from './browser-viewport'
import type { ArrivingDownload } from './browser-downloads'
import type { FrameMeta, HeadlessCookie, HeadlessPageState, HeadlessStopResult } from './headless-chrome'
import type { LayoutCdp } from './layout/cdp'
import type { AxElementRef } from './mac-ax'
import type { ElementAction, ElementOutcome, ElementTree } from './pixel-instance'

/**
 * WHAT A BROWSER CARD'S BACKING INSTANCE HAS TO BE.
 *
 * The cast (browser-cast.ts), the manager (headless-browser-manager.ts) and
 * the agent command engine (headless-browser-command.ts) were written
 * against the headless Chrome instance. This is the part of it they use,
 * spelled as a contract so a second kind of instance — a vphone-cli guest
 * (vphone-instance.ts) — can stand in the same place without the three of
 * them learning what a phone is. HeadlessInstance satisfies it as it stands.
 */
export interface BrowserInstance {
  readonly frameListeners: Set<(jpegBase64: string, meta: FrameMeta) => void>
  /** Text the page copied (page-copy.ts). Absent where nothing copies — a phone's screen. */
  readonly copyListeners?: Set<(text: string) => void>
  onExit: () => void
  /** Where the page is now; false when the card keeps its own address (chrome-page-state.ts). */
  onPageState: (tabId: string, state: HeadlessPageState) => boolean | void
  onTabOpened: (tab: BrowserTab) => void
  onTabClosed: (tabId: string) => void

  start(): Promise<void>
  /** Set cookies in the running browser. Absent where there is no web page to sign in (a phone). */
  setCookies?(cookies: readonly HeadlessCookie[]): Promise<void>
  /** Every cookie the running browser holds, as CDP Network.Cookie objects (card-cookie-vault.ts). Absent where there is none (a phone). */
  getCookies?(): Promise<readonly unknown[]>
  stop(gracefulTimeoutMs?: number): Promise<HeadlessStopResult>
  syncTabs(tabs: BrowserTab[], activeTabId: string): Promise<void>
  resize(width: number, height: number): Promise<void>
  snapshot(maxSide?: number): Promise<string | null>
  /** A frame taken for this look, where snapshot only reads what is held. Absent: snapshot is as fresh as it gets. */
  look?(): Promise<string | null>
  /** Asks the device what it knows, for `status`. Absent: the status is kept current. */
  check?(): Promise<void>
  /** A phone attached: keep this card's page bodies from now on (headless-chrome.ts · markWatched). */
  markWatched?(): Promise<void> | void
  /** This viewer's page went out of sight, or came back. */
  viewerHidden?(id: string, hidden: boolean): void
  /**
   * Someone is on this page right now — a frame subscriber (canvas, cast, a
   * phone), a viewport viewer, an agent holding the viewport, a download still
   * arriving. Absent means "can't tell": such a device is never hibernated.
   */
  inUse?(): boolean
  evaluate(expression: string): Promise<unknown>
  /**
   * A real mouse press at a page point, through CDP's input path, for controls
   * that ignore script-dispatched events (Aliyun's swas-select opens only on a
   * trusted press: 2026-11-28). Absent where the device has no page of its own.
   */
  clickAt?(x: number, y: number): Promise<void>
  /** Someone acts in the page (an agent's click or words): where it goes next is the card's. Absent where the address is the device's. */
  acted?(): void
  /** When someone last acted in it; 0 for never. */
  readonly lastActAt?: number
  navigate(url: string): Promise<void>
  pageInfo(): Promise<HeadlessPageState & { viewport: string }>

  /** `looking` false: it is here, and is not to be shown anything yet (viewerHidden says when). */
  registerViewportViewer(id: string, looking?: boolean): void
  offerViewport(id: string, metrics: ViewportMetrics): void
  claimViewport(id: string, metrics: ViewportMetrics): boolean
  releaseViewport(id: string): void
  unregisterViewportViewer(id: string): void
  onViewportState(listener: (state: BrowserViewportState) => void): () => void
  beginAgentViewportActivity(): Promise<() => void>
  /** May resolve when the device took it (a Chrome does); a pinch step paces on that. */
  dispatchInput(method: CdpInputCommand['method'], params: CdpInputCommand['params'], who?: ViewerWho): Promise<void> | void

  /**
   * The most device scale this instance's frames honour (headless-chrome.ts ·
   * CAST_SCALE_CEILING). Absent = 1: a device screen's frames are its own size
   * whatever a viewer asks, so no viewer is invited to ask.
   */
  readonly scaleCeiling?: number
  /** Its pictures are made as large as its viewers show them (a computer's screen): an offer's `scale` is shownScale's. */
  readonly sizedByViewers?: boolean
  /**
   * A small picture of it as it is now, for a viewer that has none and waits for its first key frame. Null when none
   * could be taken; absent where the viewer has a still already (a page).
   */
  preview?(): Promise<{ readonly jpeg: string; readonly meta: FrameMeta } | null>
  /** The JPEG quality the frames now streaming were started with (cast-tuning.ts); absent where it is not Chrome's to say. */
  readonly frameQualityInUse?: number
  /**
   * How long each new picture taken since `at` (epoch ms) was in the making, in ms: from asking the device to having
   * it in hand. Only for the viewers' report (cast-stats-log.ts · CastCapture). Absent where Chrome makes them.
   */
  capturesSince?(at: number): readonly { readonly ms: number; readonly named: boolean }[]
  /** How often its pictures were refused by name since the app began (named-picture.ts). */
  readonly nameRefusals?: number
  /** This viewer's pictures are H.264 now and nothing else, or no longer: a picture's name does for it (named-picture.ts). */
  takesNames?(viewerId: string, takes: boolean): void
  /**
   * A viewer wants the screencast at least this sharp (an H.264 viewer: the
   * JPEG is the encoder's input), or no longer does (null). The stream runs at
   * the highest any viewer asked. Absent where the frames' quality is not Chrome's.
   */
  preferSourceQuality?(viewerId: string, quality: number | null): void
  readonly viewport: { width: number; height: number }
  readonly viewportState: BrowserViewportState
  readonly processId: number | null

  /**
   * A USE's device state (pixel-instance.ts): live, or offline with the
   * sentence that says why. Absent on a Chrome — a page has no cable to pull.
   */
  readonly status?: UseStatus
  readonly statusListeners?: Set<(status: UseStatus) => void>
  /** This viewer's own reading of a status. Absent: every viewer reads the same. */
  statusFor?(status: UseStatus, who: ViewerWho): UseStatus
  /** The status a viewer who may not watch is left with; null when it may. */
  refusalFor?(who: ViewerWho): UseStatus | null
  /** A viewer arrived; the answer is its leaving. */
  enterViewer?(viewerId: string, who: ViewerWho): (() => void) | null
  /** This viewer holds control right now. Absent: the question does not arise. */
  mayDrive?(who: ViewerWho): boolean
  /** Input here needs a viewer with a name: a route with none is refused. */
  readonly needsViewer?: boolean
  /**
   * Where the page's text fields are and whether one has focus (page-fields.ts),
   * while someone watches. The listener gets the last report at once. Absent
   * on a use card: a device screen has no DOM to ask.
   */
  watchFields?(listener: (report: FieldReport) => void): () => void
  /** The viewer's paste: a page paste event, typed in if the page leaves it. Absent → Input.insertText. */
  paste?(text: string): Promise<void>
  /** Files the page is saving right now. Absent on a use card: a device screen saves nothing here. */
  activeDownloads?(): readonly ArrivingDownload[]
  /** The agent's hand on a screen: gestures in viewport points, resolved once the device took them. */
  act?(gestures: readonly Gesture[]): Promise<void>
  /** The screen takes any key with any modifiers (a Mac), not only the named keys and ⌘/Ctrl with a letter. */
  readonly keyCombos?: boolean
  /** The screen lists its controls (pixel-instance.ts · elements): `snapshot` prints them with refs. */
  readonly hasElements?: boolean
  elements?(): Promise<ElementTree>
  /** What a ref of the latest snapshot stands for, while it still does; null otherwise. */
  elementRef?(ref: string): AxElementRef | null
  /** A ref of the latest snapshot, acted on through accessibility where it can be. */
  actOnElement?(ref: string, action: ElementAction, value?: string): Promise<{ readonly ref: AxElementRef; readonly outcome: ElementOutcome }>
  /**
   * The active page's CDP connection, for the layout stream's hooks
   * (replica/replica-tap.ts). Absent on a use card: a device screen has no DOM to record.
   */
  replicaTarget?(): LayoutCdp | null
  /** Hear when another tab becomes the active one (replica/replica-hub.ts). */
  onActiveTab?(listener: () => void): () => void
}
