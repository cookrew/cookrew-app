// THE CLOSED INPUT VOCABULARY, SPOKEN TO A PHONE.
//
// The cast hands every instance CDP literals — mouse pressed/moved/released,
// touch start/move/end, key down/up — in viewport points. A phone has no
// mouse: a press and release in one place is a tap, a press that travelled is
// a swipe, a wheel is a swipe, a key is a key name vphoned knows, and
// printable text is typed. Pure, so the mapping is tested without a VM.
import { describe, expect, it } from 'vitest'
import { xdotoolKey } from '../src/main/linux-input'
import { macKeyCode } from '../src/main/mac-bridge'
import { VphoneGestureMapper, vphoneKeyName } from '../src/main/vphone-input'

const mouse = (type: string, x: number, y: number, extra: Record<string, unknown> = {}) =>
  ({ method: 'Input.dispatchMouseEvent' as const, params: { type, x, y, ...extra } })
const touch = (type: string, points: Array<{ x: number; y: number }>) =>
  ({ method: 'Input.dispatchTouchEvent' as const, params: { type, touchPoints: points } })
const key = (type: string, k: string, text?: string) =>
  ({ method: 'Input.dispatchKeyEvent' as const, params: { type, key: k, ...(text ? { text } : {}) } })

describe('taps and swipes', () => {
  it('a press and release within the slop is a tap at the release point', () => {
    let now = 1000
    const m = new VphoneGestureMapper(() => now)
    expect(m.map(mouse('mousePressed', 100, 200))).toEqual([])
    now += 80
    expect(m.map(mouse('mouseReleased', 103, 198))).toEqual([{ method: 'input.tap', params: { x: 103, y: 198 } }])
  })

  it('a press that travelled is a swipe, timed by the gesture', () => {
    let now = 1000
    const m = new VphoneGestureMapper(() => now)
    m.map(mouse('mousePressed', 200, 600))
    now += 100
    m.map(mouse('mouseMoved', 200, 500))
    now += 150
    expect(m.map(mouse('mouseReleased', 200, 300))).toEqual([
      { method: 'input.swipe', params: { x1: 200, y1: 600, x2: 200, y2: 300, seconds: 0.25 } }
    ])
  })

  it('a swipe shorter than the floor still takes a readable time, and a long one is capped', () => {
    let now = 0
    const m = new VphoneGestureMapper(() => now)
    m.map(mouse('mousePressed', 0, 0))
    now += 5
    expect(m.map(mouse('mouseReleased', 0, 300))[0].params.seconds).toBe(0.1)
    m.map(mouse('mousePressed', 0, 0))
    now += 9000
    expect(m.map(mouse('mouseReleased', 0, 300))[0].params.seconds).toBe(2)
  })

  it('a release without a press is nothing, and a move without a press is nothing', () => {
    const m = new VphoneGestureMapper(() => 0)
    expect(m.map(mouse('mouseReleased', 1, 1))).toEqual([])
    expect(m.map(mouse('mouseMoved', 1, 1))).toEqual([])
  })

  it('touch start/move/end maps the same way, from the first point', () => {
    let now = 0
    const m = new VphoneGestureMapper(() => now)
    m.map(touch('touchStart', [{ x: 50, y: 900 }]))
    now += 200
    m.map(touch('touchMove', [{ x: 50, y: 400 }]))
    expect(m.map(touch('touchEnd', []))).toEqual([
      { method: 'input.swipe', params: { x1: 50, y1: 900, x2: 50, y2: 400, seconds: 0.2 } }
    ])
    m.map(touch('touchStart', [{ x: 10, y: 10 }]))
    expect(m.map(touch('touchEnd', []))).toEqual([{ method: 'input.tap', params: { x: 10, y: 10 } }])
  })

  it('a second finger is dropped: no pinch on the phone yet, and no half gesture either', () => {
    const m = new VphoneGestureMapper(() => 0)
    m.map(touch('touchStart', [{ x: 10, y: 10 }, { x: 50, y: 50 }]))
    expect(m.map(touch('touchEnd', []))).toEqual([])
  })

  it('a wheel is a swipe of its delta, scroll down meaning finger up, clamped to the screen', () => {
    const m = new VphoneGestureMapper(() => 0, { width: 430, height: 932 })
    expect(m.map(mouse('mouseWheel', 215, 466, { deltaY: 200 }))).toEqual([
      { method: 'input.swipe', params: { x1: 215, y1: 466, x2: 215, y2: 266, seconds: 0.2 } }
    ])
    expect(m.map(mouse('mouseWheel', 215, 900, { deltaY: -500 }))).toEqual([
      { method: 'input.swipe', params: { x1: 215, y1: 900, x2: 215, y2: 932, seconds: 0.2 } }
    ])
    expect(m.map(mouse('mouseWheel', 215, 466, { deltaY: 0 }))).toEqual([])
  })

  it('coordinates are rounded to whole points', () => {
    const m = new VphoneGestureMapper(() => 0)
    m.map(mouse('mousePressed', 10.4, 20.6))
    expect(m.map(mouse('mouseReleased', 10.4, 20.6))).toEqual([{ method: 'input.tap', params: { x: 10, y: 21 } }])
  })
})

describe('a right click (a computer)', () => {
  const computer = (): VphoneGestureMapper => new VphoneGestureMapper(() => 0, { width: 1512, height: 982 }, { liveDrag: true, clickRows: true, rightClick: true })
  const right = { button: 'right', clickCount: 1 }

  it("a mouse's right button is a right click where it was pressed; one that travelled, or lost its press, is nothing", () => {
    const m = computer()
    expect(m.mapLive(mouse('mousePressed', 40, 50, right))).toEqual([])
    expect(m.mapLive(mouse('mouseMoved', 42, 50, { button: 'right', buttons: 2 }))).toEqual([])
    expect(m.mapLive(mouse('mouseReleased', 42, 50, right))).toEqual([{ method: 'input.tap', params: { x: 40, y: 50, button: 'right' } }])
    expect(m.mapLive(mouse('mouseReleased', 42, 50, right))).toEqual([])
    m.mapLive(mouse('mousePressed', 40, 50, right))
    expect(m.mapLive(mouse('mouseReleased', 140, 50, right))).toEqual([])
    m.mapLive(mouse('mousePressed', 40, 50, { button: 'middle' }))
    expect(m.mapLive(mouse('mouseReleased', 40, 50, { button: 'middle' }))).toEqual([])
  })

  it("a finger held still, as it comes: the touch withdrawn, the right click, and nothing at the lift", () => {
    const m = computer()
    m.mapLive(touch('touchStart', [{ x: 40, y: 50 }]))
    expect(m.mapLive(touch('touchCancel', []))).toEqual([])
    m.mapLive(mouse('mousePressed', 40, 50, right))
    expect(m.mapLive(mouse('mouseReleased', 40, 50, right))).toEqual([{ method: 'input.tap', params: { x: 40, y: 50, button: 'right' } }])
    expect(m.mapLive(touch('touchEnd', []))).toEqual([])
  })

  it('a touch withdrawn in a drag lets the button go where it was', () => {
    const m = computer()
    m.mapLive(touch('touchStart', [{ x: 50, y: 50 }]))
    m.mapLive(touch('touchMove', [{ x: 50, y: 90 }]))
    expect(m.mapLive(touch('touchCancel', []))).toEqual([{ method: 'input.up', params: { x: 50, y: 90 } }])
    expect(m.dragging).toBe(false)
  })
})

describe('a row of clicks (a computer)', () => {
  const computer = (): VphoneGestureMapper => new VphoneGestureMapper(() => 0, { width: 1512, height: 982 }, { liveDrag: true, clickRows: true })
  const spot = (x: number, y: number) => [{ method: 'input.tap', params: { x, y } }]

  it("a mouse's count goes with its press, and its second press stays where it is", () => {
    const m = computer()
    const click = (x: number, count: number): unknown[] => [
      ...m.mapLive(mouse('mousePressed', x, 50, { button: 'left', clickCount: count })),
      ...m.mapLive(mouse('mouseReleased', x, 50, { button: 'left', clickCount: count }))
    ]
    expect(click(100, 1)).toEqual(spot(100, 50))
    expect(click(103, 2)).toEqual([{ method: 'input.tap', params: { x: 103, y: 50, count: 2 } }])
    m.mapLive(mouse('mousePressed', 103, 50, { button: 'left', clickCount: 2 }))
    expect(m.mapLive(mouse('mouseMoved', 160, 50, { button: 'left', buttons: 1 }))[0]).toEqual({ method: 'input.down', params: { x: 103, y: 50, count: 2 } })
  })

  it('a phone is not told it: its taps are its own', () => {
    const m = new VphoneGestureMapper(() => 0)
    m.map(mouse('mousePressed', 100, 50, { button: 'left', clickCount: 2 }))
    expect(m.map(mouse('mouseReleased', 100, 50, { button: 'left', clickCount: 2 }))).toEqual(spot(100, 50))
  })
})

describe('a live drag (a device with a real pointer)', () => {
  const live = (): VphoneGestureMapper => new VphoneGestureMapper(() => 0, { width: 1000, height: 800 }, { liveDrag: true })
  const held = { button: 'left', buttons: 1 }

  it('holds the button down where the press was once the pointer leaves the slop, follows it, and lets go at the release', () => {
    const m = live()
    expect(m.mapLive(mouse('mousePressed', 100, 100, { button: 'left' }))).toEqual([])
    expect(m.mapLive(mouse('mouseMoved', 104, 103, held))).toEqual([])
    expect(m.dragging).toBe(false)
    expect(m.mapLive(mouse('mouseMoved', 130.4, 100, held))).toEqual([
      { method: 'input.down', params: { x: 100, y: 100 } },
      { method: 'input.move', params: { x: 130, y: 100 } }
    ])
    expect(m.dragging).toBe(true)
    expect(m.mapLive(mouse('mouseMoved', 300, 220, held))).toEqual([{ method: 'input.move', params: { x: 300, y: 220 } }])
    expect(m.mapLive(mouse('mouseReleased', 310, 225, { button: 'left' }))).toEqual([{ method: 'input.up', params: { x: 310, y: 225 } }])
    expect(m.dragging).toBe(false)
    // The next press is a tap again.
    m.mapLive(mouse('mousePressed', 10, 10, { button: 'left' }))
    expect(m.mapLive(mouse('mouseReleased', 11, 10, { button: 'left' }))).toEqual([{ method: 'input.tap', params: { x: 11, y: 10 } }])
  })

  it('a hover starts nothing, even after a press whose release never came', () => {
    const m = live()
    m.mapLive(mouse('mousePressed', 100, 100, { button: 'left' }))
    expect(m.mapLive(mouse('mouseMoved', 400, 400))).toEqual([])
    expect(m.dragging).toBe(false)
  })

  it('a move with no button held ends a drag whose release was lost', () => {
    const m = live()
    m.mapLive(mouse('mousePressed', 100, 100, { button: 'left' }))
    m.mapLive(mouse('mouseMoved', 200, 100, held))
    expect(m.mapLive(mouse('mouseMoved', 260, 100))).toEqual([{ method: 'input.up', params: { x: 200, y: 100 } }])
    expect(m.cancel()).toEqual([])
  })

  it('a finger drags the same way; a second finger lets go', () => {
    const m = live()
    expect(m.mapLive(touch('touchStart', [{ x: 50, y: 50 }]))).toEqual([])
    expect(m.mapLive(touch('touchMove', [{ x: 50, y: 90 }]))).toEqual([
      { method: 'input.down', params: { x: 50, y: 50 } },
      { method: 'input.move', params: { x: 50, y: 90 } }
    ])
    expect(m.mapLive(touch('touchMove', [{ x: 50, y: 140 }]))).toEqual([{ method: 'input.move', params: { x: 50, y: 140 } }])
    expect(m.mapLive(touch('touchEnd', []))).toEqual([{ method: 'input.up', params: { x: 50, y: 140 } }])
    m.mapLive(touch('touchStart', [{ x: 50, y: 50 }]))
    m.mapLive(touch('touchMove', [{ x: 50, y: 90 }]))
    expect(m.mapLive(touch('touchStart', [{ x: 50, y: 90 }, { x: 200, y: 90 }]))).toEqual([{ method: 'input.up', params: { x: 50, y: 90 } }])
    expect(m.mapLive(touch('touchEnd', []))).toEqual([])
  })

  it("a phone's two-finger scroll, as it comes: the first finger's press is withdrawn, the wheels scroll, the lift clicks nothing", () => {
    const m = new VphoneGestureMapper(() => 0, { width: 1000, height: 800 }, { liveDrag: true, wheelAsScroll: true, clickRows: true })
    const two = [{ x: 50, y: 50 }, { x: 200, y: 50 }]
    expect(m.mapLive(touch('touchStart', [two[0]]))).toEqual([])
    expect(m.mapLive(touch('touchStart', two))).toEqual([])
    expect(m.mapLive(mouse('mouseWheel', 125, 50, { deltaX: 0, deltaY: 40 }))).toEqual([{ method: 'input.scroll', params: { x: 125, y: 50, dx: 0, dy: 40 } }])
    expect(m.mapLive(touch('touchEnd', []))).toEqual([])
    // A flick's wheels come after the lift.
    expect(m.mapLive(mouse('mouseWheel', 125, 50, { deltaX: 0, deltaY: 9 }))).toEqual([{ method: 'input.scroll', params: { x: 125, y: 50, dx: 0, dy: 9 } }])
  })

  it('a mapper not told to drag live says a swipe after the release, as a phone needs', () => {
    const m = new VphoneGestureMapper(() => 0)
    m.mapLive(mouse('mousePressed', 100, 100, { button: 'left' }))
    expect(m.mapLive(mouse('mouseMoved', 300, 100, held))).toEqual([])
    expect(m.mapLive(mouse('mouseReleased', 300, 100, { button: 'left' }))[0].method).toBe('input.swipe')
  })
})

describe('keys', () => {
  it('acts on keyDown only, and names the keys the way vphoned does', () => {
    const m = new VphoneGestureMapper(() => 0)
    expect(m.map(key('keyDown', 'Enter'))).toEqual([{ method: 'input.key', params: { name: 'return' } }])
    expect(m.map(key('keyUp', 'Enter'))).toEqual([])
    expect(m.map(key('keyDown', 'Backspace'))).toEqual([{ method: 'input.key', params: { name: 'delete' } }])
    expect(m.map(key('keyDown', 'ArrowDown'))).toEqual([{ method: 'input.key', params: { name: 'down' } }])
  })

  it('types printable text, and ignores a key it has no name for', () => {
    const m = new VphoneGestureMapper(() => 0)
    expect(m.map(key('keyDown', 'a', 'a'))).toEqual([{ method: 'input.type', params: { text: 'a' } }])
    expect(m.map(key('keyDown', '你', '你'))).toEqual([{ method: 'input.paste', params: { text: '你' } }])
    expect(m.map(key('keyDown', 'F5'))).toEqual([])
    expect(vphoneKeyName('Escape')).toBe('escape')
    expect(vphoneKeyName('Tab')).toBe('tab')
    expect(vphoneKeyName('Meta')).toBeNull()
  })
})

describe('committed text and the other buttons (the desktop’s and the phone keyboard’s new words)', () => {
  it('Input.insertText types ASCII and pastes the rest — a phone keyboard’s word, an IME result, a paste', () => {
    const m = new VphoneGestureMapper(() => 0)
    expect(m.map({ method: 'Input.insertText', params: { text: 'hello world' } })).toEqual([
      { method: 'input.type', params: { text: 'hello world' } }
    ])
    expect(m.map({ method: 'Input.insertText', params: { text: '你好' } })).toEqual([
      { method: 'input.paste', params: { text: '你好' } }
    ])
    expect(m.map({ method: 'Input.insertText', params: { text: '' } })).toEqual([])
  })
  it('an uncommitted IME composition and a pinch have no screen gesture: nothing is sent', () => {
    const m = new VphoneGestureMapper(() => 0)
    expect(m.map({ method: 'Input.imeSetComposition', params: { text: 'ni', selectionStart: 2, selectionEnd: 2 } })).toEqual([])
    expect(m.map({ method: 'Input.synthesizePinchGesture', params: { x: 1, y: 1, scaleFactor: 2 } })).toEqual([])
  })
  it('a right or middle click is never a tap on the device', () => {
    const m = new VphoneGestureMapper(() => 0)
    expect(m.map(mouse('mousePressed', 10, 10, { button: 'right' }))).toEqual([])
    expect(m.map(mouse('mouseReleased', 10, 10, { button: 'right' }))).toEqual([])
    expect(m.map(mouse('mousePressed', 10, 10, { button: 'middle' }))).toEqual([])
    expect(m.map(mouse('mouseReleased', 10, 10, { button: 'middle' }))).toEqual([])
    expect(m.map(mouse('mousePressed', 10, 10, { button: 'left' }))).toEqual([])
    expect(m.map(mouse('mouseReleased', 10, 10, { button: 'left' }))).toEqual([{ method: 'input.tap', params: { x: 10, y: 10 } }])
  })
})

describe('chords, on a computer', () => {
  const mapper = (chords: boolean) => new VphoneGestureMapper(() => 0, { width: 100, height: 100 }, { chords })
  const key = (k: string, modifiers: number) => ({ method: 'Input.dispatchKeyEvent', params: { type: 'keyDown', key: k, modifiers } }) as never

  it('Ctrl from a phone and Command from a desktop are both Command on the Mac', () => {
    expect(mapper(true).map(key('c', 2))).toEqual([{ method: 'input.key', params: { name: 'c', mods: 'cmd' } }])
    expect(mapper(true).map(key('A', 4))).toEqual([{ method: 'input.key', params: { name: 'a', mods: 'cmd' } }])
  })

  const sent = (k: string, modifiers: number, more: Record<string, unknown> = {}): unknown =>
    mapper(true).map({ method: 'Input.dispatchKeyEvent', params: { type: 'keyDown', key: k, modifiers, ...more } })[0]?.params
  const [ALT, CTRL, META, SHIFT] = [1, 2, 4, 8]

  it('every modifier rides on a letter as the viewer held it', () => {
    expect(sent('z', META | SHIFT)).toEqual({ name: 'z', mods: 'shift+cmd' })
    expect(sent('4', META | SHIFT | ALT)).toEqual({ name: '4', mods: 'alt+shift+cmd' })
    expect(sent('f', META | CTRL)).toEqual({ name: 'f', mods: 'ctrl+cmd' })
    expect(sent('e', ALT)).toEqual({ name: 'e', mods: 'alt' })
    // A viewer's own shortcut key with Shift is still its shortcut key.
    expect(sent('z', CTRL | SHIFT)).toEqual({ name: 'z', mods: 'shift+cmd' })
  })

  it('a sign is a shortcut too, by the key it is on', () => {
    expect([',', '[', ']', '-', '=', '/', '.', ';', "'", '\\', '`'].map((k) => sent(k, META))).toEqual(
      [',', '[', ']', '-', '=', '/', '.', ';', "'", '\\', '`'].map((name) => ({ name, mods: 'cmd' }))
    )
    expect(sent('/', META | SHIFT)).toEqual({ name: '/', mods: 'shift+cmd' })
    // As a phone's keyboard says it: the sign, and no Shift.
    expect(sent('?', META)).toEqual({ name: '/', mods: 'shift+cmd' })
    expect(sent('+', CTRL)).toEqual({ name: '=', mods: 'shift+cmd' })
    expect(sent('{', CTRL, { control: true })).toEqual({ name: '[', mods: 'ctrl+shift' })
    for (const sign of [',', '[', ']', '-', '=', '/', '.', ';', "'", '\\', '`']) {
      expect(macKeyCode(sign), sign).not.toBeNull()
      expect(xdotoolKey(sign), sign).toMatch(/^[a-z]+$/)
    }
  })

  it('a sign with no modifier, or with Shift alone, is typed', () => {
    expect(sent(',', 0, { text: ',' })).toEqual({ text: ',' })
    expect(sent('?', SHIFT, { text: '?' })).toEqual({ text: '?' })
    expect(sent('é', META)).toBeUndefined()
  })

  it('Control is Control when the viewer says so', () => {
    expect(sent('c', CTRL, { control: true })).toEqual({ name: 'c', mods: 'ctrl' })
    expect(sent('a', CTRL | SHIFT, { control: true })).toEqual({ name: 'a', mods: 'ctrl+shift' })
  })

  it('Shift alone types the letter it makes', () => {
    expect(sent('A', SHIFT, { text: 'A' })).toEqual({ text: 'A' })
  })

  it('a named key keeps its modifiers, and a computer has five more', () => {
    expect(sent('ArrowLeft', ALT | SHIFT)).toEqual({ name: 'left', mods: 'alt+shift' })
    expect(sent('Tab', META)).toEqual({ name: 'tab', mods: 'cmd' })
    expect(sent('ArrowUp', CTRL)).toEqual({ name: 'up', mods: 'ctrl' })
    expect(['Home', 'End', 'PageUp', 'PageDown', 'Delete'].map((k) => sent(k, 0))).toEqual(
      ['home', 'end', 'pageup', 'pagedown', 'forwarddelete'].map((name) => ({ name }))
    )
    for (const name of ['home', 'end', 'pageup', 'pagedown', 'forwarddelete']) expect(macKeyCode(name)).not.toBeNull()
  })

  it('a phone stays a phone: no chords unless asked, and none of a computer\'s keys', () => {
    expect(mapper(false).map(key('c', 2))).toEqual([])
    expect(mapper(false).map(key('Home', 0))).toEqual([])
    expect(mapper(false).map(key('ArrowLeft', 8))).toEqual([{ method: 'input.key', params: { name: 'left' } }])
  })

  it('a named key with no modifier is still that key', () => {
    expect(mapper(true).map(key('Enter', 0))).toEqual([{ method: 'input.key', params: { name: 'return' } }])
  })
})
