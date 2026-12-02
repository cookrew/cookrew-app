import {
  CHECKPOINT_EXPRESSION,
  CONTROL_FUNCTION,
  REMOVED_FUNCTION,
  REPLICA_BINDING,
  REPLICA_WORLD,
  STOP_EXPRESSION,
  recorderScript,
  scrollExpression,
  type ReplicaControlName
} from './recorder-script'
import { ClosedRootGuard } from './closed-root-guard'
import { REPLICA_TILE_QUALITY, type TileClip } from './replica-tiles'

/**
 * PUTTING THE RECORDER INTO ONE CARD PAGE, AND TAKING IT OUT (recorder-script.ts).
 *
 * The card injects its page scripts this way already (headless-chrome.ts ·
 * watchCopies): a binding, a script for every new document, one evaluation for
 * the document already there. The replica's go into their own isolated world:
 * the binding is scoped to it (`executionContextName`), the script runs in it
 * (`worldName`), and every evaluation here names its context, so nothing is
 * ever run in the page's own world.
 *
 * The world's context changes with every top document; it is followed from
 * `Runtime.executionContextCreated` (the top frame's, by name), so a scroll goes
 * to the recorder of the page on screen and not to a child frame's.
 *
 * A phone's intent (replica-intents.ts) goes through the same tap: `control`
 * calls one of the recorder's controls in that world with
 * `Runtime.callFunctionOn`, the phone's values passed as call ARGUMENTS, so
 * nothing a phone wrote is ever parsed as code; `input` sends one trusted
 * `Input.*` command to the page, as a person's mouse and keyboard would. A
 * stopped tap does neither, so an intent queued for a page the card has left
 * reaches no page at all.
 */

/** The part of a page's CDP connection this needs (cdp-client.ts). */
export interface ReplicaCdp {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>
  on(method: string, cb: (params: Record<string, unknown>) => void): void
  off(method: string, cb: (params: Record<string, unknown>) => void): void
}

export interface ReplicaTap {
  /** Scroll the card page (or one of its scroll boxes, by recorded id); clamped by the page. */
  scroll(id: number, x: number, y: number): Promise<void>
  /** Ask the recorder for a fresh full snapshot: a new gen. */
  checkpoint(): Promise<void>
  stop(): Promise<void>
  /** One of the recorder's controls (intent-script.ts), its answer by value; null with no recorder world. */
  control(name: ReplicaControlName, args: readonly (string | number)[]): Promise<unknown>
  /** One trusted input command on the page. */
  input(method: ReplicaInputMethod, params: Record<string, unknown>): Promise<void>
  /**
   * The card page's own pixels in `clip` (page CSS pixels), a JPEG as base64,
   * for a tile (replica-tiles.ts), at `quality` (REPLICA_TILE_QUALITY unless
   * the pump asks another); null once stopped or when the page gave none.
   * Never beyond the viewport: that would resize the page under its scripts.
   */
  capture(clip: TileClip, quality?: number): Promise<string | null>
}

/** The input a phone's intent may become: a mouse press, text, a key. */
export type ReplicaInputMethod = 'Input.dispatchMouseEvent' | 'Input.insertText' | 'Input.dispatchKeyEvent'

interface CallAnswer {
  readonly result?: { readonly value?: unknown }
  readonly exceptionDetails?: unknown
}

interface ContextDescription {
  readonly id?: unknown
  readonly name?: unknown
  readonly auxData?: { readonly frameId?: unknown; readonly isDefault?: unknown }
}

export async function startReplicaTap(cdp: ReplicaCdp, onPayload: (payload: string) => void): Promise<ReplicaTap> {
  let stopped = false
  let topFrame: string | null = null
  let context: number | null = null
  let scriptId: string | null = null

  /** A closed shadow root appeared: the session is told at once (in CDP order, before what follows) and the page sealed. */
  const onClosed = (): void => {
    if (stopped) return
    onPayload('{"k":"over"}')
    void control('seal', []).catch(() => undefined)
  }
  // CLOSED SHADOW ROOTS (closed-root-guard.ts): one capped read per document, then only what each batch touched.
  const guard = new ClosedRootGuard(cdp, { context: () => context, removedFunction: REMOVED_FUNCTION, onClosed })
  /** One decision at a time, in the order asked: a ready, then each check. */
  let decisions: Promise<void> = Promise.resolve()
  /** The recorder said it is ready: it begins unsealed only when the guard can read the document and finds no closed root. */
  const onReady = (): void => {
    decisions = decisions.then(async () => {
      if (stopped) return
      const clean = domWatched && (await guard.start().catch(() => false))

      if (stopped) return
      // A sealed begin: the recorder still says hello, then only that nothing can be sent (the picture).
      await control('begin', [clean ? 0 : 1]).catch(() => undefined)
    })
  }
  /**
   * THE VERIFY GATE (recorder-script.ts): the recorder holds its events and asks. They go only when everything
   * observed for them was inspected in time and no closed root was in it; otherwise they are dropped and sealed.
   */
  const onVerify = (payload: string): void => {
    let token: unknown
    let frames: unknown
    try {
      const raw = JSON.parse(payload) as { t?: unknown; frames?: unknown }
      token = raw.t
      frames = raw.frames
    } catch {
      return
    }
    if (typeof token !== 'number' || !Number.isSafeInteger(token)) return
    const at = context
    decisions = decisions.then(async () => {
      if (stopped) return
      // The frames the page put in and reported with this check: a same-origin one (or one that cannot be told
      // apart) seals before anything held for it is released (closed-root-guard.ts · framesProven).
      const framesClean = Array.isArray(frames) ? guard.framesProven(frames as never[]) : false
      const clean = framesClean && domWatched && (await guard.check(token as number))
      // A check for the document before the navigation must not reach the one after it (its world holds another
      // recorder, and sealing it there would make the new page the picture for no reason).
      if (stopped || context !== at) return
      if (!clean && !guard.sealed) onClosed()
      await control('release', [token as number, clean ? 0 : 1]).catch(() => undefined)
    })
  }
  const onBinding = (params: Record<string, unknown>): void => {
    if (stopped || params.name !== REPLICA_BINDING || typeof params.payload !== 'string') return
    if (params.payload.startsWith('{"k":"ready"')) return onReady()
    if (params.payload.startsWith('{"k":"verify"')) return onVerify(params.payload)
    onPayload(params.payload)
  }
  const onContext = (params: Record<string, unknown>): void => {
    const described = params.context as ContextDescription | undefined
    if (!described || described.name !== REPLICA_WORLD || described.auxData?.isDefault === true) return
    if (topFrame !== null && described.auxData?.frameId !== topFrame) return
    if (typeof described.id === 'number') context = described.id
  }
  const onCleared = (): void => {
    context = null
  }
  cdp.on('Runtime.bindingCalled', onBinding)
  cdp.on('Runtime.executionContextCreated', onContext)
  cdp.on('Runtime.executionContextsCleared', onCleared)
  // CDP's view of the DOM, shadow roots included (closed-roots.ts). Without it nothing proves a page has none: every begin is sealed.
  let domWatched = false
  const unwatchClosed = (): void => guard.stop()
  try {
    await cdp.send('DOM.enable')
    domWatched = true
  } catch (error) {
    console.error('The page replica cannot watch the card page for closed shadow roots; it stays the picture:', error)
  }

  const inWorld = async (expression: string): Promise<void> => {
    if (context === null) return
    await cdp.send('Runtime.evaluate', { expression, contextId: context, returnByValue: true })
  }

  try {
    const script = recorderScript()
    await cdp.send('Runtime.addBinding', { name: REPLICA_BINDING, executionContextName: REPLICA_WORLD })
    const added = (await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: script, worldName: REPLICA_WORLD })) as { identifier?: unknown }
    scriptId = typeof added?.identifier === 'string' ? added.identifier : null
    const tree = (await cdp.send('Page.getFrameTree')) as { frameTree?: { frame?: { id?: unknown } } }
    const frameId = tree?.frameTree?.frame?.id
    if (typeof frameId !== 'string') throw new Error('the card page has no top frame')
    topFrame = frameId
    const world = (await cdp.send('Page.createIsolatedWorld', { frameId, worldName: REPLICA_WORLD })) as { executionContextId?: unknown }
    if (typeof world?.executionContextId !== 'number') throw new Error('the card page made no replica world')
    context = world.executionContextId
    await cdp.send('Runtime.evaluate', { expression: script, contextId: context })
  } catch (error) {
    stopped = true
    cdp.off('Runtime.bindingCalled', onBinding)
    cdp.off('Runtime.executionContextCreated', onContext)
    cdp.off('Runtime.executionContextsCleared', onCleared)
    unwatchClosed()
    throw error
  }

  const control = async (name: ReplicaControlName, args: readonly (string | number)[]): Promise<unknown> => {
    if (stopped || context === null) return null
    const answer = (await cdp.send('Runtime.callFunctionOn', {
      functionDeclaration: CONTROL_FUNCTION,
      executionContextId: context,
      arguments: [name, ...args].map((value) => ({ value })),
      returnByValue: true,
      // On behalf of a person's tap: the page may do what a tap lets it (open a popup, play).
      userGesture: true
    })) as CallAnswer | undefined
    if (answer?.exceptionDetails) throw new Error(`the replica's ${name} control failed in the page`)
    return answer?.result?.value ?? null
  }

  return {
    control,
    input: async (method, params) => {
      if (!stopped) await cdp.send(method, params)
    },
    capture: async (clip, quality = REPLICA_TILE_QUALITY) => {
      if (stopped) return null
      const shot = (await cdp.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality,
        clip,
        captureBeyondViewport: false,
        fromSurface: true
      })) as { data?: unknown } | undefined
      return !stopped && typeof shot?.data === 'string' ? shot.data : null
    },
    scroll: (id, x, y) => (stopped ? Promise.resolve() : inWorld(scrollExpression(id, x, y))),
    checkpoint: () => (stopped ? Promise.resolve() : inWorld(CHECKPOINT_EXPRESSION)),
    stop: async () => {
      if (stopped) return
      stopped = true
      cdp.off('Runtime.bindingCalled', onBinding)
      cdp.off('Runtime.executionContextCreated', onContext)
      cdp.off('Runtime.executionContextsCleared', onCleared)
      unwatchClosed()
      // Each step on its own: a page that went away mid-stop must not keep the rest from running.
      const steps = [
        scriptId === null ? null : cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: scriptId }),
        context === null ? null : cdp.send('Runtime.evaluate', { expression: STOP_EXPRESSION, contextId: context }),
        cdp.send('Runtime.removeBinding', { name: REPLICA_BINDING }),
        domWatched ? cdp.send('DOM.disable') : null
      ]
      await Promise.allSettled(steps.filter((step) => step !== null))
    }
  }
}
