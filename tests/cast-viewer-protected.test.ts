import { describe, expect, it } from 'vitest'
import { CastViewer, type ViewerSink } from '../src/main/cast-viewer'
import type { BrowserInstance } from '../src/main/browser-instance'
import { MAC_VIEWER, UNNAMED_VIEWER, type ViewerWho } from '../src/shared/remote-access'

/**
 * DEFENSIVE BLOCK: a card the person is signing in to on the desktop
 * (desktop-session-cards.ts) is VIEW-ONLY to remote viewers — their cast input
 * is dropped on the Mac, so the real desktop browser is never driven without an
 * explicit control grant (none yet: everything remote is denied). The Mac's own
 * in-process viewer and ordinary cards are untouched. A release still lands so a
 * pointer can never stick.
 */
function viewer(opts: { who?: ViewerWho; protectedCard?: boolean } = {}) {
  const commands: { method: string; params: Record<string, unknown> }[] = []
  const frameListeners = new Set<(data: string, meta: Record<string, unknown>) => void>()
  const viewportState = { width: 390, height: 700, mobile: true, revision: 1, transitioning: false, agentHeld: false, owner: 'none' }
  const instance = {
    viewportState,
    frameListeners,
    registerViewportViewer: () => undefined,
    unregisterViewportViewer: () => undefined,
    onViewportState: () => () => undefined,
    dispatchInput: async (method: string, params: Record<string, unknown>) => void commands.push({ method, params })
  } as unknown as BrowserInstance
  const sink: ViewerSink = { sendControl: () => undefined, frameReady: () => true, sendFrame: () => undefined, onceReady: () => undefined, close: () => undefined }
  const cast = new CastViewer(sink, () => undefined, 'b1', opts.who ?? UNNAMED_VIEWER, opts.protectedCard ? { desktopSessionOnly: (id) => id === 'b1' } : {})
  cast.attach(instance)
  const frame = (): void => {
    for (const l of frameListeners) l('QUJD', { deviceWidth: 390, deviceHeight: 700, revision: viewportState.revision, pageScaleFactor: 1 })
  }
  return { cast, commands, frame }
}
const kinds = (c: { params: Record<string, unknown> }[]): unknown[] => c.map((x) => x.params.type)

describe('a desktop-session-only card is view-only to remote viewers', () => {
  it('drops a remote viewer’s press, move and wheel — the real browser is never driven', () => {
    const { cast, commands, frame } = viewer({ protectedCard: true })
    frame()
    cast.handleMessage({ t: 'down', x: 10, y: 10, revision: 1, frameSeq: 1 })
    cast.handleMessage({ t: 'move', x: 20, y: 20, revision: 1, frameSeq: 1 })
    cast.handleMessage({ t: 'wheel', x: 20, y: 20, dy: 5, revision: 1, frameSeq: 1 })
    cast.handleMessage({ t: 'key', key: 'a', code: 'KeyA', revision: 1, frameSeq: 1 })
    expect(commands).toEqual([])
  })

  it('still lets a release through, so a pointer never sticks down', () => {
    const { cast, commands, frame } = viewer({ protectedCard: true })
    frame()
    cast.handleMessage({ t: 'up', x: 10, y: 10, revision: 1, frameSeq: 1 })
    expect(kinds(commands)).toContain('mouseReleased')
  })

  it('never blocks the Mac’s own in-process viewer of the same card', () => {
    const { cast, commands, frame } = viewer({ who: MAC_VIEWER, protectedCard: true })
    frame()
    cast.handleMessage({ t: 'down', x: 10, y: 10, revision: 1, frameSeq: 1 })
    expect(commands.length).toBeGreaterThan(0)
  })

  it('never blocks a remote viewer of an ordinary card', () => {
    const { cast, commands, frame } = viewer({})
    frame()
    cast.handleMessage({ t: 'down', x: 10, y: 10, revision: 1, frameSeq: 1 })
    expect(commands.length).toBeGreaterThan(0)
  })
})
