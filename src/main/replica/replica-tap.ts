import { CHECKPOINT_EXPRESSION, REPLICA_BINDING, REPLICA_WORLD, STOP_EXPRESSION, recorderScript, scrollExpression } from './recorder-script'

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

  const onBinding = (params: Record<string, unknown>): void => {
    if (stopped || params.name !== REPLICA_BINDING || typeof params.payload !== 'string') return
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
    throw error
  }

  return {
    scroll: (id, x, y) => (stopped ? Promise.resolve() : inWorld(scrollExpression(id, x, y))),
    checkpoint: () => (stopped ? Promise.resolve() : inWorld(CHECKPOINT_EXPRESSION)),
    stop: async () => {
      if (stopped) return
      stopped = true
      cdp.off('Runtime.bindingCalled', onBinding)
      cdp.off('Runtime.executionContextCreated', onContext)
      cdp.off('Runtime.executionContextsCleared', onCleared)
      // Each step on its own: a page that went away mid-stop must not keep the rest from running.
      const steps = [
        scriptId === null ? null : cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: scriptId }),
        context === null ? null : cdp.send('Runtime.evaluate', { expression: STOP_EXPRESSION, contextId: context }),
        cdp.send('Runtime.removeBinding', { name: REPLICA_BINDING })
      ]
      await Promise.allSettled(steps.filter((step) => step !== null))
    }
  }
}
