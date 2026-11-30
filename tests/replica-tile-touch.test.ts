// THE FINGER ON A TILE (renderer/replica/replica-tile-touch.ts): a tap or a drag
// inside a painted box goes to the Mac as fractions of that box, and nothing
// else in the copy hears it.
import { describe, expect, it } from 'vitest'
import { createTileTouch, TILE_TAP_SLOP, type TileGesture } from '../src/renderer/src/replica/replica-tile-touch'
import { FakeWindow, type Box } from './support/replica-fake-tile'

function rig(boxes: Record<number, Box> = { 9: { left: 20, top: 100, width: 300, height: 200 } }) {
  const sent: TileGesture[] = []
  const win = new FakeWindow()
  const touch = createTileTouch({
    targets: () => Object.entries(boxes).map(([id, box]) => ({ id: Number(id), box: () => box })),
    send: (gesture) => void sent.push(gesture)
  })
  touch.attach(win as unknown as Window)
  const press = (x: number, y: number, pointerId = 1) => win.fire('pointerdown', { clientX: x, clientY: y, pointerId })
  const move = (x: number, y: number, pointerId = 1) => win.fire('pointermove', { clientX: x, clientY: y, pointerId })
  const lift = (x: number, y: number, pointerId = 1) => win.fire('pointerup', { clientX: x, clientY: y, pointerId })
  return { sent, win, touch, press, move, lift }
}

describe('a tap on a tile', () => {
  it('is the finger’s point as fractions of the box, and the copy below never hears the press or its click', () => {
    const { sent, win, press, lift } = rig()
    const down = press(170, 200)
    const up = lift(170, 200)
    const click = win.fire('click', { clientX: 170, clientY: 200 })
    expect(sent).toEqual([{ kind: 'tap', id: 9, fx: 0.5, fy: 0.5 }])
    expect([down.stopped, up.stopped, click.stopped]).toEqual([true, true, true])
    expect(click.prevented).toBe(true)
  })

  it('at the box’s corner is (0, 0); a finger that wobbles less than the slop is still a tap where it went down', () => {
    const { sent, press, move, lift } = rig()
    press(20, 100)
    move(20 + TILE_TAP_SLOP - 1, 100)
    lift(20 + TILE_TAP_SLOP - 1, 100)
    expect(sent).toEqual([{ kind: 'tap', id: 9, fx: 0, fy: 0 }])
  })

  it('outside every tile is not the tile’s: nothing sent, nothing stopped, and the next click is the copy’s', () => {
    const { sent, win, press, lift } = rig()
    const down = press(5, 5)
    lift(5, 5)
    const click = win.fire('click', { clientX: 5, clientY: 5 })
    expect(sent).toEqual([])
    expect([down.stopped, click.stopped]).toEqual([false, false])
  })

  it('a touch tap leaves no click (its start was the tile’s): the next press elsewhere gets its click', () => {
    const { win, press, lift } = rig()
    press(170, 200)
    lift(170, 200)
    press(5, 5)
    lift(5, 5)
    expect(win.fire('click', { clientX: 5, clientY: 5 }).stopped).toBe(false)
  })

  it('names the tile the finger is in, when there are several', () => {
    const { sent, press, lift } = rig({ 9: { left: 0, top: 0, width: 100, height: 100 }, 12: { left: 0, top: 200, width: 100, height: 50 } })
    press(25, 225)
    lift(25, 225)
    expect(sent).toEqual([{ kind: 'tap', id: 12, fx: 0.25, fy: 0.5 }])
  })
})

describe('a drag on a tile', () => {
  it('goes from where the finger went down to where it lifted, both as fractions of the box (a slider captcha)', () => {
    const { sent, press, move, lift } = rig()
    press(35, 200)
    move(150, 200)
    move(305, 200)
    lift(305, 200)
    expect(sent).toEqual([{ kind: 'drag', id: 9, fx: 0.05, fy: 0.5, tx: 0.95, ty: 0.5 }])
  })

  it('that runs past the box ends at its edge', () => {
    const { sent, press, move, lift } = rig()
    press(35, 200)
    move(600, 50)
    lift(600, 50)
    expect(sent).toEqual([{ kind: 'drag', id: 9, fx: 0.05, fy: 0.5, tx: 1, ty: 0 }])
  })

  it('keeps the page under the finger still: a touch that starts in a tile does not scroll the copy', () => {
    const { win, press, lift } = rig()
    expect(win.optionsOf('touchmove')).toMatchObject({ passive: false, capture: true })
    expect(win.fire('touchstart', { touches: [{ clientX: 170, clientY: 200 }] }).prevented).toBe(true)
    press(170, 200)
    expect(win.fire('touchmove', { touches: [{ clientX: 180, clientY: 200 }] }).prevented).toBe(true)
    lift(180, 200)
    expect(win.fire('touchstart', { touches: [{ clientX: 5, clientY: 5 }] }).prevented).toBe(false)
    expect(win.fire('touchmove', { touches: [{ clientX: 5, clientY: 9 }] }).prevented).toBe(false)
  })

  it('a cancelled press (the browser took it) sends nothing; another finger’s moves are not this drag’s', () => {
    const { sent, win, press, move, lift } = rig()
    press(35, 200)
    win.fire('pointercancel', { pointerId: 1 })
    lift(305, 200)
    press(35, 200, 1)
    move(305, 200, 2)
    lift(35, 200, 1)
    expect(sent).toEqual([{ kind: 'tap', id: 9, fx: 0.05, fy: 0.5 }])
  })
})

describe('the listeners', () => {
  it('go on the copy’s window in the capture phase, before the copy’s own document hears anything, and leave with dispose', () => {
    const { win, touch } = rig()
    expect(win.optionsOf('pointerdown')).toMatchObject({ capture: true })
    expect(win.count()).toBeGreaterThan(0)
    touch.dispose()
    expect(win.count()).toBe(0)
  })

  it('a new copy moves them to its window', () => {
    const { win, touch } = rig()
    const next = new FakeWindow()
    touch.attach(next as unknown as Window)
    expect(win.count()).toBe(0)
    expect(next.count()).toBeGreaterThan(0)
  })
})
