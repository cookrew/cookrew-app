/**
 * THE LAYOUT STREAM'S HOOKS IN ONE CARD PAGE: the watcher in its own isolated
 * world (layout-watch.ts), the binding it calls, top-frame navigations, and the
 * read-back of fields that stopped being secret.
 *
 * Every name carries the session's random tag, so two phones watching one card
 * never hear each other, and nothing here ever runs in the page's own world.
 * `stop` takes everything out again, each step on its own (a page that went
 * away mid-stop must not keep the rest from running).
 */
import { randomBytes } from 'node:crypto'
import type { ReplicaCdp } from '../replica/replica-tap'
import { LAYOUT_STOP, LAYOUT_TURNED_STORE, layoutBindingName, layoutWatchScript, layoutWorldName } from './layout-watch'

export type WatchSignal = 'm' | 'f1' | 'f0' | 's' | 'p'

export interface LayoutPageHooks {
  /** The node ids of fields the watcher saw stop being secret since the last ask; throws when they cannot be read. */
  takeTurned(): Promise<number[]>
  /** Scroll the document from the layout world (never the page's own); where it really is now. */
  scrollTo(y: number): Promise<number>
  stop(): Promise<void>
}

export interface LayoutPageEvents {
  readonly onSignal: (signal: WatchSignal) => void
  /** The top frame committed a new document. */
  readonly onNavigated: () => void
}

interface Answer {
  readonly result?: { readonly objectId?: unknown; readonly value?: unknown }
  readonly exceptionDetails?: unknown
}

const SIGNALS = new Set<WatchSignal>(['m', 'f1', 'f0', 's', 'p'])
/** Turned fields read back in one ask, at most (more: the document fails closed). */
const TURNED_MAX = 256

export async function startLayoutPage(cdp: ReplicaCdp, events: LayoutPageEvents): Promise<LayoutPageHooks> {
  const tag = randomBytes(6).toString('hex')
  const world = layoutWorldName(tag)
  const binding = layoutBindingName(tag)
  const script = layoutWatchScript(binding)
  let stopped = false
  let topFrame: string | null = null
  let context: number | null = null
  let scriptId: string | null = null

  const onBinding = (params: Record<string, unknown>): void => {
    if (stopped || params.name !== binding || typeof params.payload !== 'string') return
    if (SIGNALS.has(params.payload as WatchSignal)) events.onSignal(params.payload as WatchSignal)
  }
  const onContext = (params: Record<string, unknown>): void => {
    const described = params.context as { id?: unknown; name?: unknown; auxData?: { frameId?: unknown } } | undefined
    if (!described || described.name !== world) return
    if (topFrame !== null && described.auxData?.frameId !== topFrame) return
    if (typeof described.id === 'number') context = described.id
  }
  const onNavigated = (params: Record<string, unknown>): void => {
    const frame = params.frame as { parentId?: unknown; id?: unknown } | undefined
    if (stopped || !frame || frame.parentId) return
    if (typeof frame.id === 'string') topFrame = frame.id
    events.onNavigated()
  }
  cdp.on('Runtime.bindingCalled', onBinding)
  cdp.on('Runtime.executionContextCreated', onContext)
  cdp.on('Page.frameNavigated', onNavigated)
  const unhook = (): void => {
    cdp.off('Runtime.bindingCalled', onBinding)
    cdp.off('Runtime.executionContextCreated', onContext)
    cdp.off('Page.frameNavigated', onNavigated)
  }

  try {
    await cdp.send('Runtime.addBinding', { name: binding, executionContextName: world })
    const added = (await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: script, worldName: world })) as { identifier?: unknown }
    scriptId = typeof added?.identifier === 'string' ? added.identifier : null
    const tree = (await cdp.send('Page.getFrameTree')) as { frameTree?: { frame?: { id?: unknown } } }
    const frameId = tree?.frameTree?.frame?.id
    if (typeof frameId !== 'string') throw new Error('the card page has no top frame')
    topFrame = frameId
    const made = (await cdp.send('Page.createIsolatedWorld', { frameId, worldName: world })) as { executionContextId?: unknown }
    if (typeof made?.executionContextId !== 'number') throw new Error('the card page made no layout world')
    context = made.executionContextId
    await cdp.send('Runtime.evaluate', { expression: script, contextId: context })
  } catch (error) {
    stopped = true
    unhook()
    throw error
  }

  const takeTurned = async (): Promise<number[]> => {
    if (stopped) return []
    if (context === null) throw new Error('the layout world is not there')
    const group = `layout-${tag}`
    try {
      const answer = (await cdp.send('Runtime.evaluate', {
        expression: `globalThis.${LAYOUT_TURNED_STORE}()`,
        contextId: context,
        objectGroup: group,
        returnByValue: false
      })) as Answer
      const arrayId = answer?.result?.objectId
      if (answer?.exceptionDetails || typeof arrayId !== 'string') throw new Error('the turned fields could not be read')
      const props = (await cdp.send('Runtime.getProperties', { objectId: arrayId, ownProperties: true })) as {
        result?: { name?: unknown; value?: { objectId?: unknown } }[]
      }
      const items = (props?.result ?? []).filter((p) => typeof p.name === 'string' && /^\d+$/.test(p.name))
      if (items.length > TURNED_MAX) throw new Error('too many turned fields')
      const ids: number[] = []
      for (const item of items) {
        const objectId = item.value?.objectId
        if (typeof objectId !== 'string') throw new Error('a turned field is not an element')
        const described = (await cdp.send('DOM.describeNode', { objectId })) as { node?: { backendNodeId?: unknown } }
        const id = described?.node?.backendNodeId
        if (typeof id !== 'number') throw new Error('a turned field has no node')
        ids.push(id)
      }
      return ids
    } finally {
      await cdp.send('Runtime.releaseObjectGroup', { objectGroup: group }).catch(() => undefined)
    }
  }

  const scrollTo = async (y: number): Promise<number> => {
    if (stopped || context === null) return y
    const answer = (await cdp.send('Runtime.evaluate', {
      expression: `(window.scrollTo(0, ${Number.isFinite(y) ? Math.max(0, Math.round(y * 100) / 100) : 0}), window.scrollY)`,
      contextId: context,
      returnByValue: true
    })) as Answer
    const value = answer?.result?.value
    return typeof value === 'number' ? value : y
  }

  return {
    takeTurned,
    scrollTo,
    stop: async () => {
      if (stopped) return
      stopped = true
      unhook()
      const steps = [
        scriptId === null ? null : cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: scriptId }),
        context === null ? null : cdp.send('Runtime.evaluate', { expression: `globalThis.${LAYOUT_STOP} && globalThis.${LAYOUT_STOP}()`, contextId: context }),
        cdp.send('Runtime.removeBinding', { name: binding })
      ]
      await Promise.allSettled(steps.filter((step) => step !== null))
    }
  }
}
