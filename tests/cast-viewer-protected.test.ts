import { describe, expect, it } from 'vitest'
import { CastViewer, UNNAMED_VIEWER, type ViewerSink } from '../src/main/cast-viewer'
import type { BrowserInstance } from '../src/main/browser-instance'
import { MAC_VIEWER, type ViewerWho } from '../src/shared/remote-access'
import { createCardControl, type CardControl } from '../src/main/card-control'

/**
 * DEFENSIVE BLOCK: a card the person is signing in to on the desktop
 * (desktop-session-cards.ts) is VIEW-ONLY to remote viewers — their cast input
 * is dropped on the Mac, so the real desktop browser is never driven without an
 * explicit control grant (none yet: everything remote is denied). The Mac's own
 * in-process viewer and ordinary cards are untouched. A release still lands so a
 * pointer can never stick.
 */
function viewer(opts: { who?: ViewerWho; protectedCard?: boolean; control?: CardControl; log?: (line: string) => void } = {}) {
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
  const cast = new CastViewer(sink, () => undefined, 'b1', opts.who ?? UNNAMED_VIEWER, opts.protectedCard ? { desktopSessionOnly: (id) => id === 'b1', ...(opts.control ? { control: opts.control } : {}), ...(opts.log ? { log: opts.log } : {}) } : {})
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

  it('refuses a stray release when control is not held — NO input reaches the page after Stop', () => {
    // Fails without the fix: the old gate let every release through, so a mouseup
    // landed on the Mac page after control ended (cast-9's "6 · mouseup").
    const { cast, commands, frame } = viewer({ protectedCard: true })
    frame()
    cast.handleMessage({ t: 'up', x: 10, y: 10, revision: 1, frameSeq: 1 })
    expect(commands).toEqual([])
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

describe('a granted device may drive a protected card; others, expiry and Stop fall back to view-only', () => {
  const phone: ViewerWho = { key: 'device:phone', name: 'Owner iPhone', here: false }
  const tablet: ViewerWho = { key: 'device:tablet', name: 'Owner iPad', here: false }

  it('drives only after this device takes control, and the Mac records who holds it', () => {
    const control = createCardControl({ ttlMs: 60_000 })
    const { cast, commands, frame } = viewer({ who: phone, protectedCard: true, control })
    frame()
    // View-only until this device takes control.
    cast.handleMessage({ t: 'down', x: 10, y: 10, revision: 1, frameSeq: 1 })
    expect(commands).toEqual([])
    cast.handleMessage({ t: 'take-control' })
    expect(control.holder('b1')).toMatchObject({ device: 'device:phone', name: 'Owner iPhone' })
    frame()
    cast.handleMessage({ t: 'down', x: 10, y: 10, revision: 1, frameSeq: 2 })
    expect(commands.length).toBeGreaterThan(0)
  })

  it('a different paired device still cannot drive while another holds control', () => {
    const control = createCardControl({ ttlMs: 60_000 })
    control.take('b1', tablet) // the iPad holds control
    const { cast, commands, frame } = viewer({ who: phone, protectedCard: true, control })
    frame()
    cast.handleMessage({ t: 'down', x: 10, y: 10, revision: 1, frameSeq: 1 })
    expect(commands).toEqual([]) // the phone is not the holder → view-only
  })

  it('Stop and expiry put the card back to view-only', () => {
    let t = 1000
    const control = createCardControl({ now: () => t, ttlMs: 60_000 })
    const { cast, commands, frame } = viewer({ who: phone, protectedCard: true, control })
    cast.handleMessage({ t: 'take-control' })
    frame()
    cast.handleMessage({ t: 'down', x: 10, y: 10, revision: 1, frameSeq: 1 })
    expect(commands.length).toBeGreaterThan(0)
    commands.length = 0
    // Stop (or hand-back) ends control at once.
    cast.handleMessage({ t: 'stop-control' })
    frame()
    cast.handleMessage({ t: 'down', x: 10, y: 10, revision: 1, frameSeq: 2 })
    expect(commands).toEqual([])
    // Take again, then let the lease expire: view-only once more.
    cast.handleMessage({ t: 'take-control' })
    t = 61_001
    frame()
    cast.handleMessage({ t: 'down', x: 10, y: 10, revision: 1, frameSeq: 3 })
    expect(commands).toEqual([])
  })

  it('a release lifts a genuine press after control ends, but a later stray release is refused', () => {
    const control = createCardControl({ ttlMs: 60_000 })
    control.take('b1', phone)
    const { cast, commands, frame } = viewer({ who: phone, protectedCard: true, control })
    frame()
    cast.handleMessage({ t: 'down', x: 10, y: 10, revision: 1, frameSeq: 1 }) // accepted; press outstanding
    expect(commands.length).toBeGreaterThan(0)
    control.stop('b1') // control ends
    commands.length = 0
    cast.handleMessage({ t: 'up', x: 10, y: 10, revision: 1, frameSeq: 1 }) // lifts the press -> allowed
    expect(kinds(commands)).toContain('mouseReleased')
    commands.length = 0
    cast.handleMessage({ t: 'up', x: 10, y: 10, revision: 1, frameSeq: 1 }) // nothing outstanding -> refused
    expect(commands).toEqual([])
  })
})

// The input log (cast-input-log.ts): every request and its fate, so a failure at
// the Mac is greppable after a retry instead of vanishing.
describe('cast input is logged with a reason', () => {
  const phone: ViewerWho = { key: 'device:phone', name: 'Owner iPhone', here: false }

  it('logs DROP no-control with WHY (an unnamed viewer)', () => {
    const lines: string[] = []
    const { cast, commands, frame } = viewer({ protectedCard: true, log: (l) => lines.push(l) })
    frame()
    cast.handleMessage({ t: 'down', x: 10, y: 10, revision: 1, frameSeq: 1 })
    expect(commands).toEqual([])
    expect(lines.some((l) => l.includes('input:down') && l.includes('DROP no-control') && l.includes('unnamed'))).toBe(true)
  })

  it('logs the take-control answer, then OK input once control is held', () => {
    const lines: string[] = []
    const control = createCardControl({ ttlMs: 60_000 })
    const { cast, commands, frame } = viewer({ who: phone, protectedCard: true, control, log: (l) => lines.push(l) })
    frame()
    cast.handleMessage({ t: 'take-control' })
    expect(lines.some((l) => l.includes('take-control') && l.includes('ok until='))).toBe(true)
    frame()
    cast.handleMessage({ t: 'down', x: 10, y: 10, revision: 1, frameSeq: 1 })
    expect(commands.length).toBeGreaterThan(0)
    expect(lines.some((l) => l.includes('input:down') && l.includes('OK revision=1'))).toBe(true)
  })

  it('logs DROP map-failure when the revision does not match, instead of dropping silently', () => {
    const lines: string[] = []
    const control = createCardControl({ ttlMs: 60_000 })
    control.take('b1', phone)
    const { cast, commands, frame } = viewer({ who: phone, protectedCard: true, control, log: (l) => lines.push(l) })
    frame() // revision 1 is the delivered frame
    cast.handleMessage({ t: 'down', x: 10, y: 10, revision: 9, frameSeq: 1 })
    expect(commands).toEqual([])
    expect(lines.some((l) => l.includes('input:down') && l.includes('DROP map-failure') && l.includes('revision 9'))).toBe(true)
  })
})
