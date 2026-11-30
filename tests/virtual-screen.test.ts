// THE PHONE-SHAPED SCREEN (main/virtual-screen.ts): a virtual display the size
// of the phone that asked for it, held by one osascript process for as long as
// the session lasts — the display goes when the process does.
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { holdScript, phoneScreenSize, VirtualScreen } from '../src/main/virtual-screen'

/** A phone viewport, as the page reports it: CSS pixels and a device ratio. */
const phone = { width: 393, height: 852, dpr: 3 }

describe('phoneScreenSize', () => {
  it('asks the Mac for the phone’s own pixels, in the mode it can draw', () => {
    expect(phoneScreenSize(phone)).toEqual({ width: 1179, height: 2556, scale: 2 })
  })

  it('stays inside what the display server accepts, keeping the phone’s shape', () => {
    const giant = phoneScreenSize({ width: 3000, height: 5000, dpr: 4 })
    expect(Math.max(giant.width, giant.height)).toBeLessThanOrEqual(6016)
    expect(giant.width / giant.height).toBeCloseTo(3000 / 5000, 2)
  })

  it('a viewport that makes no sense gets the smallest sensible screen, never a crash', () => {
    for (const bad of [{ width: 0, height: 0, dpr: 1 }, { width: NaN, height: 10, dpr: 1 }, { width: -5, height: 900, dpr: 0 }]) {
      const size = phoneScreenSize(bad)
      expect(size.width).toBeGreaterThanOrEqual(320)
      expect(size.height).toBeGreaterThanOrEqual(568)
    }
  })
})

describe('holdScript', () => {
  const script = holdScript({ width: 1179, height: 2556, scale: 2 }, 'Cookrew Phone')

  it('declares the display with the phone’s size, and names it', () => {
    expect(script).toContain('initWithWidthHeightRefreshRate(1179, 2556, 60)')
    expect(script).toContain('maxPixelsWide = 1179')
    expect(script).toContain('maxPixelsHigh = 2556')
    expect(script).toContain('"Cookrew Phone"')
    expect(script).toContain('hiDPI = 2')
  })

  it('answers one line with the display it made, then holds it', () => {
    expect(script).toContain('JSON.stringify')
    expect(script).toMatch(/delay\(/) // stays alive: the display lives as long as this process
  })

  it('takes no value from outside: the numbers are the ones passed in', () => {
    const other = holdScript({ width: 720, height: 1560, scale: 2 }, 'Cookrew Phone')
    expect(other).not.toBe(script)
    expect(other).toContain('720, 1560')
  })
})

class Child extends EventEmitter {
  readonly kill = vi.fn((_signal?: string) => true)
  readonly stdout = new EventEmitter()
  readonly stderr = new EventEmitter()
  exitCode: number | null = null
  killed = false
}

const bed = () => {
  const children: Child[] = []
  const spawn = vi.fn(() => {
    const child = new Child()
    children.push(child)
    return child
  })
  return { children, spawn, screen: new VirtualScreen({ spawn } as never) }
}

describe('VirtualScreen', () => {
  it('starts one holder, and answers with the display it reported', async () => {
    const { spawn, children, screen } = bed()
    const started = screen.start({ width: 1179, height: 2556, scale: 2 })
    const child = children[0]
    child.stdout.emit('data', Buffer.from('{"id":7,"x":-1179,"y":0,"width":1179,"height":2556}\n'))
    await expect(started).resolves.toEqual({ id: 7, x: -1179, y: 0, width: 1179, height: 2556 })
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(screen.held()).toMatchObject({ id: 7 })
  })

  it('asks again for the same size no second display, and starts over for another', async () => {
    const { spawn, children, screen } = bed()
    const first = screen.start({ width: 1179, height: 2556, scale: 2 })
    children[0].stdout.emit('data', Buffer.from('{"id":7,"x":-1179,"y":0,"width":1179,"height":2556}\n'))
    await first
    const again = screen.start({ width: 1179, height: 2556, scale: 2 })
    await expect(again).resolves.toMatchObject({ id: 7 })
    expect(spawn).toHaveBeenCalledTimes(1)
    const other = screen.start({ width: 1080, height: 2400, scale: 2 })
    children[1].stdout.emit('data', Buffer.from('{"id":8,"x":-1080,"y":0,"width":1080,"height":2400}\n'))
    await expect(other).resolves.toMatchObject({ id: 8 })
    expect(children[0].kill).toHaveBeenCalled()
  })

  it('a holder that cannot make the display says so, and holds nothing', async () => {
    const { children, screen } = bed()
    const started = screen.start({ width: 1179, height: 2556, scale: 2 })
    children[0].stderr.emit('data', Buffer.from('no display server'))
    children[0].emit('exit', 1)
    await expect(started).resolves.toBeNull()
    expect(screen.held()).toBeNull()
  })

  it('stop ends the holder, which is what takes the display away', async () => {
    const { children, screen } = bed()
    const started = screen.start({ width: 1179, height: 2556, scale: 2 })
    children[0].stdout.emit('data', Buffer.from('{"id":7,"x":-1179,"y":0,"width":1179,"height":2556}\n'))
    await started
    screen.stop()
    expect(children[0].kill).toHaveBeenCalled()
    expect(screen.held()).toBeNull()
  })

  it('a holder that dies on its own leaves nothing held', async () => {
    const { children, screen } = bed()
    const started = screen.start({ width: 1179, height: 2556, scale: 2 })
    children[0].stdout.emit('data', Buffer.from('{"id":7,"x":-1179,"y":0,"width":1179,"height":2556}\n'))
    await started
    children[0].emit('exit', 0)
    expect(screen.held()).toBeNull()
  })
})
