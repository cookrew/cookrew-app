import type { WindowMemo } from '../src/main/use-window-memory'
// A REGION OF THIS MAC'S SCREEN (main/screen-device.ts): which window an
// address names, what screencapture is asked for, how a roi is cut, how a
// gesture lands in global points and never outside the region, and the two
// grants that refuse in words.
import { machineCopy } from '../src/shared/machine-words'
import { describe, expect, it, vi } from 'vitest'
import type { MacOp, MacScreens } from '../src/main/mac-bridge'
import { COMPUTER_PACE, DeviceBlockedError, DeviceGoneError, STREAM_PACE, type RemoteGate } from '../src/main/pixel-instance'
import { SCREEN_FRAME_MAX_SIDE, ScreenDevice, clipRoi, findWindow, focusInRegion, streamRetryMs, type ScreenDeps } from '../src/main/screen-device'
import { STREAM_UNAVAILABLE, type StreamAnswer, type StreamAsk } from '../src/main/shell-stream'
import type { RemoteState, RemoteStateId } from '../src/shared/remote-access'
import { parseUseUrl } from '../src/shared/use-url'

const screens: MacScreens = {
  displays: [
    { index: 1, id: 1, x: 0, y: 0, width: 1728, height: 1117 },
    { index: 2, id: 7, x: 1728, y: 0, width: 1920, height: 1080 }
  ],
  windows: [
    { id: 41, app: 'Simulator', title: 'iPhone 17 Pro', x: 100, y: 50, width: 400, height: 860 },
    { id: 42, app: 'Safari', title: 'Docs', x: 300, y: 80, width: 1200, height: 900 },
    { id: 43, app: 'Simulator', title: 'iPad Air', x: 600, y: 60, width: 900, height: 700 }
  ]
}

const blockedBy = (id: RemoteStateId): RemoteState => ({
  id, platform: 'darwin', then: null, detail: null, lastSeenAt: null, until: null, waiting: false,
  build: { settingsName: 'Electron', sourceBuild: true, restart: 'by-hand', agents: 'keep' }
})

const INPUT_OFF = 'Remote control of this Mac is off.'

/** The desk, as a card sees it: nothing in the way, and input allowed, unless a test says otherwise. */
function gate(over: Partial<RemoteGate> = {}): RemoteGate {
  return {
    blocked: async () => null,
    inputRefusal: () => null,
    agentRefusal: () => null,
    mayDrive: () => true,
    cardControl: () => ({ switchOn: true, until: null, heldBy: null, awake: false, machine: 'darwin' }),
    admit: () => null,
    enter: () => () => undefined,
    ...over
  }
}

function bed(url: string, over: Partial<ScreenDeps> = {}) {
  const captured: string[][] = []
  const ops: MacOp[] = []
  const crops: Array<unknown> = []
  let now = 0
  const deps: ScreenDeps = {
    list: async () => screens,
    windowAlive: async () => null,
    capture: async (args) => {
      captured.push([...args])
    },
    read: async () => Buffer.from('raw'),
    remove: async () => undefined,
    encode: (_jpeg, crop) => {
      crops.push(crop)
      return Buffer.from('jpeg')
    },
    remote: gate(),
    hand: () => ({ send: async (op: MacOp) => void ops.push(op) }) as never,
    now: () => now,
    tmp: '/tmp',
    ...over
  }
  const device = new ScreenDevice(parseUseUrl(url)!, deps)
  return { device, captured, ops, crops, tick: (ms: number) => (now += ms) }
}

describe('findWindow and clipRoi', () => {
  it('exact app first, title by fragment, front-most wins', () => {
    expect(findWindow(screens.windows, 'simulator', null)?.id).toBe(41)
    expect(findWindow(screens.windows, 'Simulator', 'ipad')?.id).toBe(43)
    expect(findWindow(screens.windows, 'Safar', null)?.id).toBe(42)
    expect(findWindow(screens.windows, 'Xcode', null)).toBeNull()
  })
  it('a roi is clipped to its area; one wholly outside is nothing', () => {
    expect(clipRoi({ width: 400, height: 860 }, null)).toEqual({ x: 0, y: 0, width: 400, height: 860 })
    expect(clipRoi({ width: 400, height: 860 }, { x: 300, y: 800, width: 500, height: 500 })).toEqual({ x: 300, y: 800, width: 100, height: 60 })
    expect(clipRoi({ width: 400, height: 860 }, { x: 395, y: 0, width: 100, height: 100 })).toBeNull()
  })
})

describe('ScreenDevice', () => {
  it('a window is captured by id; its roi is cut as a fraction of the window', async () => {
    const { device, captured, crops } = bed('window://Simulator/iPhone?roi=0,100,400,400')
    expect(await device.open()).toEqual({ width: 400, height: 400 })
    const frame = await device.capture()
    expect(captured[0].slice(0, 5)).toEqual(['-x', '-o', '-t', 'jpg', '-l41'])
    expect(crops[0]).toEqual({ x: 0, y: 100 / 860, width: 1, height: 400 / 860 })
    expect(frame.points).toEqual({ width: 400, height: 400 })
  })

  it('fits a frame to 1920 at the encoder’s quality, and larger and sharper when an H.264 viewer asks', async () => {
    const fits: Array<[number, number | undefined]> = []
    const { device } = bed('screen://2', {
      encode: (_jpeg, _crop, maxSide, quality) => {
        fits.push([maxSide, quality])
        return Buffer.from('jpeg')
      }
    })
    await device.open()
    await device.capture()
    await device.capture({ quality: 90, maxSide: 2560 })
    expect(fits).toEqual([
      [SCREEN_FRAME_MAX_SIDE, undefined],
      [2560, 90]
    ])
  })

  it('a display region is streamed by the app when it can be: newest frame, "same" reuses it, and the pace is the stream’s', async () => {
    const asks: StreamAsk[] = []
    let next: StreamAnswer = { same: false, seq: 1, jpeg: Buffer.from('one'), width: 1600, height: 1200 }
    const { device, captured } = bed('screen://2?roi=10,20,800,600', {
      stream: async (ask) => {
        asks.push(ask)
        return next
      }
    })
    await device.open()
    expect(device.pace).toEqual(COMPUTER_PACE)
    const first = await device.capture()
    expect(captured).toEqual([])
    expect(first.jpeg).toBe(Buffer.from('one').toString('base64'))
    expect(first.points).toEqual({ width: 800, height: 600 })
    expect(device.pace).toEqual(STREAM_PACE)
    expect(asks[0]).toMatchObject({ maxSide: SCREEN_FRAME_MAX_SIDE, quality: 70, since: 0 })
    expect(asks[0].rect).toMatchObject({ width: 800, height: 600 })
    next = { same: true, seq: 1 }
    expect((await device.capture()).jpeg).toBe(first.jpeg)
    expect(asks[1].since).toBe(1)
    // An H.264 viewer: a sharper, larger stream, which starts from nothing (its own seq).
    next = { same: false, seq: 1, jpeg: Buffer.from('sharp'), width: 2560, height: 1920 }
    expect((await device.capture({ quality: 90, maxSide: 2560 })).jpeg).toBe(Buffer.from('sharp').toString('base64'))
    expect(asks[2]).toMatchObject({ maxSide: 2560, quality: 90, since: 0 })
  })

  it('its small first picture is made of the size a viewer is given most, 360 on the long side', async () => {
    const asks: StreamAsk[] = []
    const fits: Array<[string, number, number | undefined]> = []
    const { device } = bed('screen://2', {
      stream: async (ask) => (asks.push(ask), { same: false, seq: 1, jpeg: Buffer.from('whole'), width: 1280, height: 720 }),
      encode: (jpeg, _crop, maxSide, quality) => (fits.push([jpeg.toString(), maxSide, quality]), Buffer.from('small'))
    })
    await device.open()
    const small = await device.preview()
    expect(small.jpeg).toBe(Buffer.from('small').toString('base64'))
    expect(small.points).toEqual({ width: 1920, height: 1080 })
    expect(asks).toMatchObject([{ maxSide: 1280 }])
    expect(fits).toEqual([['whole', 360, 35]])
  })

  it('a refused stream falls back to screencapture at once, says why once, and is asked again when the refusal may be over', async () => {
    let refuse: string | null = 'the screen is locked'
    let asked = 0
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { device, captured, tick } = bed('screen://2', {
      stream: async () => {
        asked += 1
        if (refuse) throw new Error(`${STREAM_UNAVAILABLE}${refuse}`)
        return { same: false, seq: 7, jpeg: Buffer.from('live'), width: 10, height: 10 }
      }
    })
    await device.open()
    await device.capture()
    expect(captured).toHaveLength(1) // the lock screen, by screencapture
    expect(device.pace).toEqual(COMPUTER_PACE)
    await device.capture()
    expect(asked).toBe(1) // left alone for a moment
    expect(captured).toHaveLength(2)
    refuse = null
    tick(streamRetryMs('the screen is locked'))
    expect((await device.capture()).jpeg).toBe(Buffer.from('live').toString('base64'))
    expect(captured).toHaveLength(2)
    expect(errors).toHaveBeenCalledTimes(1)
    errors.mockRestore()
    expect(streamRetryMs('ScreenCaptureKit needs macOS 12.3')).toBe(Number.POSITIVE_INFINITY)
    expect(streamRetryMs('no Screen Recording grant')).toBeGreaterThan(streamRetryMs('the screen is locked'))
  })

  it('a window keeps screencapture -l (it is seen under other windows), never the display stream', async () => {
    let asked = 0
    const { device, captured } = bed('window://Simulator/iPhone', {
      stream: async () => {
        asked += 1
        return { same: true, seq: 1 }
      }
    })
    await device.open()
    await device.capture()
    expect(asked).toBe(0)
    expect(captured[0]).toContain('-l41')
  })

  it('a display region is captured by global rectangle', async () => {
    const { device, captured, crops } = bed('screen://2?roi=10,20,800,600')
    await device.open()
    await device.capture()
    expect(captured[0].slice(0, 4)).toEqual(['-x', '-t', 'jpg', '-R1738,20,800,600'])
    expect(crops[0]).toBeNull()
  })

  it('a tap lands in global points; a drag that wanders off stops at the region edge', async () => {
    const { device, ops } = bed('window://Simulator/iPhone')
    await device.open()
    await device.perform({ method: 'input.tap', params: { x: 200, y: 430 } })
    await device.perform({ method: 'input.swipe', params: { x1: 10, y1: 10, x2: 5000, y2: -40, seconds: 0.3 } })
    await device.perform({ method: 'input.scroll', params: { x: 200, y: 200, dx: 0, dy: 120 } })
    await device.perform({ method: 'input.key', params: { name: 'return' } })
    await device.perform({ method: 'input.paste', params: { text: '你好' } })
    expect(ops).toEqual([
      { op: 'click', x: 300, y: 480 },
      { op: 'drag', x1: 110, y1: 60, x2: 499, y2: 50, ms: 300 },
      { op: 'scroll', x: 300, y: 250, dx: 0, dy: 120 },
      { op: 'key', code: 36 },
      { op: 'type', text: '你好' }
    ])
  })

  it('the count a viewer gave a press goes to the hand, a second or a third and nothing else; so does the right button', async () => {
    const { device, ops } = bed('window://Simulator/iPhone')
    await device.open()
    await device.perform({ method: 'input.tap', params: { x: 0, y: 0, count: 2 } })
    await device.perform({ method: 'input.tap', params: { x: 0, y: 0, count: 9 } })
    await device.perform({ method: 'input.tap', params: { x: 0, y: 0, button: 'right' } })
    await device.pointer({ method: 'input.down', params: { x: 0, y: 0, count: 3 } })
    expect(ops).toEqual([
      { op: 'click', x: 100, y: 50, count: 2 },
      { op: 'click', x: 100, y: 50 },
      { op: 'click', x: 100, y: 50, button: 'right' },
      { op: 'down', x: 100, y: 50, count: 3 }
    ])
  })

  it('a live drag: the press goes through the doors, moves and the release are placed in its region with no window list read', async () => {
    let lists = 0
    const { device, ops } = bed('window://Simulator/iPhone', {
      list: async () => {
        lists += 1
        return screens
      }
    })
    await device.open()
    const before = lists
    await device.pointer({ method: 'input.down', params: { x: 10, y: 10 } })
    expect(lists).toBe(before + 1)
    await device.pointer({ method: 'input.move', params: { x: 60, y: 40 } })
    await device.pointer({ method: 'input.move', params: { x: 5000, y: -40 } })
    await device.pointer({ method: 'input.up', params: { x: 200, y: 430 } })
    expect(lists).toBe(before + 1)
    expect(ops).toEqual([
      { op: 'down', x: 110, y: 60 },
      { op: 'move', x: 160, y: 90 },
      { op: 'move', x: 499, y: 50 },
      { op: 'up', x: 300, y: 480 }
    ])
    // Nothing is held now: a move or a release with no press does nothing.
    await device.pointer({ method: 'input.move', params: { x: 1, y: 1 } })
    await device.pointer({ method: 'input.up', params: { x: 1, y: 1 } })
    expect(ops).toHaveLength(4)
  })

  it('a live drag never leaves the button down: control taken away or the card closed lets go where the pointer was', async () => {
    let refusal: string | null = null
    const { device, ops } = bed('screen://main', { remote: gate({ inputRefusal: () => refusal }) })
    await device.open()
    await device.pointer({ method: 'input.down', params: { x: 10, y: 10 } })
    await device.pointer({ method: 'input.move', params: { x: 50, y: 50 } })
    refusal = INPUT_OFF
    await device.pointer({ method: 'input.move', params: { x: 90, y: 90 } })
    expect(ops.slice(-2)).toEqual([{ op: 'move', x: 50, y: 50 }, { op: 'up', x: 50, y: 50 }])
    await expect(device.pointer({ method: 'input.down', params: { x: 10, y: 10 } })).rejects.toThrow(INPUT_OFF)
    refusal = null
    await device.pointer({ method: 'input.down', params: { x: 20, y: 20 } })
    await device.close()
    expect(ops.slice(-2)).toEqual([{ op: 'down', x: 20, y: 20 }, { op: 'up', x: 20, y: 20 }])
  })

  it('looks the window up again once its lookup is a second old, so a moved window is clicked where it is now', async () => {
    let x = 100
    const { device, ops, tick } = bed('window://Simulator/iPhone', {
      list: async () => ({ ...screens, windows: [{ ...screens.windows[0], x }] })
    })
    await device.open()
    x = 700
    tick(1200)
    await device.perform({ method: 'input.tap', params: { x: 0, y: 0 } })
    expect(ops[0]).toEqual({ op: 'click', x: 700, y: 50 })
  })

  it('says what is missing: the window, Screen Recording, the input switch, Accessibility', async () => {
    await expect(bed('window://Xcode').device.open()).rejects.toThrow(/No 'Xcode' window is on screen/)
    await expect(bed('screen://3').device.open()).rejects.toThrow(machineCopy('Display 3 is not connected (this Mac has 2)', process.platform))
    await expect(bed('screen://main', { remote: gate({ blocked: async () => blockedBy('needs-screen-recording') }) }).device.open()).rejects.toBeInstanceOf(DeviceBlockedError)
    const off = bed('screen://main', { remote: gate({ inputRefusal: () => INPUT_OFF }) })
    expect(off.device.inputRefusal()).toBe(INPUT_OFF)
    await expect(off.device.perform({ method: 'input.tap', params: { x: 1, y: 1 } })).rejects.toThrow(INPUT_OFF)
    expect(off.ops).toEqual([])
  })

  it('a capture that fails is checked against the desk: a revoked grant says so, not the tool\u2019s own words', async () => {
    const asked: Array<boolean | undefined> = []
    let granted = true
    const { device } = bed('screen://main', {
      remote: gate({
        blocked: async (options) => {
          asked.push(options?.afterFailure)
          return granted ? null : blockedBy('needs-screen-recording')
        }
      }),
      capture: async () => {
        throw new Error('screencapture: could not create image from display')
      }
    })
    await device.open()
    await expect(device.capture()).rejects.toThrow('screencapture')
    expect(asked).toContain(true)
    granted = false
    await expect(device.capture()).rejects.toBeInstanceOf(DeviceBlockedError)
  })

  it('a locked Mac gives no frame and takes no capture at all', async () => {
    let locked = false
    const { device, captured } = bed('screen://main', { remote: gate({ blocked: async () => (locked ? blockedBy('locked') : null) }) })
    await device.open()
    await device.capture()
    const before = captured.length
    locked = true
    await expect(device.capture()).rejects.toBeInstanceOf(DeviceBlockedError)
    expect(captured).toHaveLength(before)
  })

  it('no gesture reaches the hand on a locked Mac, however it was allowed a moment ago', async () => {
    let locked = false
    const { device, ops } = bed('screen://main', { remote: gate({ blocked: async () => (locked ? blockedBy('locked') : null) }) })
    await device.open()
    locked = true
    await expect(device.perform({ method: 'input.type', params: { text: 'hunter2' } })).rejects.toBeInstanceOf(DeviceBlockedError)
    await expect(device.perform({ method: 'input.key', params: { name: 'return' } })).rejects.toBeInstanceOf(DeviceBlockedError)
    expect(ops).toEqual([])
  })

  it('a chord goes as a chord: Command held on the key', async () => {
    const { device, ops } = bed('screen://main')
    await device.open()
    await device.perform({ method: 'input.key', params: { name: 'c', mods: 'cmd' } })
    await device.perform({ method: 'input.key', params: { name: 'return' } })
    expect(ops).toEqual([{ op: 'key', code: 8, cmd: true }, { op: 'key', code: 36 }])
  })

  it('a window card refuses a click where another window covers it, and keys when it is not in front', async () => {
    // Safari (42) is listed in front of the iPad window (43): it covers part of it.
    const { device, ops } = bed('window://Simulator/iPad')
    await device.open()
    await expect(device.perform({ method: 'input.tap', params: { x: 100, y: 100 } })).rejects.toThrow(/covered there by 'Safari'/)
    await expect(device.perform({ method: 'input.type', params: { text: 'rm -rf' } })).rejects.toThrow(/not the front window, so keys would go to 'Simulator'/)
    // Its top strip (y 60–80) is above Safari's top edge: a click there goes through.
    await device.perform({ method: 'input.tap', params: { x: 850, y: 10 } })
    expect(ops).toEqual([{ op: 'click', x: 1450, y: 70 }])
  })

  it('the front window takes keys', async () => {
    const { device, ops } = bed('window://Simulator/iPhone')
    await device.open()
    await device.perform({ method: 'input.key', params: { name: 'return' } })
    expect(ops).toEqual([{ op: 'key', code: 36 }])
  })
})

describe('a card bound to one window', () => {
  const without = (id: number): MacScreens => ({ ...screens, windows: screens.windows.filter((w) => w.id !== id) })

  it('follows the id, whatever else carries the same name', async () => {
    const { device, captured } = bed('window://Simulator?id=43')
    expect(await device.open()).toEqual({ width: 900, height: 700 })
    await device.capture()
    expect(captured[0]).toContain('-l43')
  })

  describe('the app closed and came back', () => {
    const reopened = (windows: MacScreens['windows']): MacScreens => ({ ...screens, windows })
    const chat = { id: 9, pid: 200, app: 'WeChat', title: 'Weixin', x: 0, y: 0, width: 800, height: 600 }
    const held = (over: Partial<WindowMemo> = {}): WindowMemo => ({ from: 7, id: 7, title: 'Weixin', pid: 100, alone: true, ...over })
    const remembering = (memo: WindowMemo | null = held()) => {
      const store = { memo, read: () => store.memo, write: (next: WindowMemo) => void (store.memo = next) }
      return store
    }

    it('finds its window again: same app, same title, only one, and a new process', async () => {
      const { device, captured } = bed('window://WeChat?id=7', { list: async () => reopened([chat]), memory: remembering() })
      await expect(device.open()).resolves.toEqual({ width: 800, height: 600 })
      await device.capture()
      expect(captured[0]).toContain('-l9')
    })

    it('the same process means the app never went: a sibling of that title is not this window', async () => {
      const { device } = bed('window://WeChat?id=7', { list: async () => reopened([{ ...chat, pid: 100 }]), memory: remembering() })
      await expect(device.open()).rejects.toBeInstanceOf(DeviceGoneError)
    })

    it('a title it shared with a sibling never comes back: which of the two returned?', async () => {
      const { device } = bed('window://WeChat?id=7', { list: async () => reopened([chat]), memory: remembering(held({ alone: false })) })
      await expect(device.open()).rejects.toBeInstanceOf(DeviceGoneError)
    })

    it('learns that it shares its title', async () => {
      const memory = remembering(null)
      const { device } = bed('window://WeChat?id=7', { list: async () => reopened([{ ...chat, id: 7, pid: 100 }, { ...chat, id: 8, pid: 100 }]), memory })
      await device.open()
      expect(memory.memo?.alone).toBe(false)
    })

    it('an id handed to another window of the app, in another process, is not this window', async () => {
      const memory = remembering()
      const { device } = bed('window://WeChat?id=7', { list: async () => reopened([{ ...chat, id: 7, pid: 300, title: 'Boss' }]), memory })
      await expect(device.open()).rejects.toBeInstanceOf(DeviceGoneError)
      expect(memory.memo?.title).toBe('Weixin')
    })

    it('never takes another window of that app for it', async () => {
      const { device } = bed('window://WeChat?id=7', { list: async () => reopened([{ ...chat, title: 'Moments' }]), memory: remembering() })
      await expect(device.open()).rejects.toBeInstanceOf(DeviceGoneError)
    })

    it('never guesses between two of the same title', async () => {
      const { device } = bed('window://WeChat?id=7', { list: async () => reopened([chat, { ...chat, id: 10 }]), memory: remembering() })
      await expect(device.open()).rejects.toBeInstanceOf(DeviceGoneError)
    })

    it('never matches another app of that title, or with nothing remembered', async () => {
      const stranger = bed('window://WeChat?id=7', { list: async () => reopened([{ ...chat, app: 'Notes' }]), memory: remembering() })
      await expect(stranger.device.open()).rejects.toBeInstanceOf(DeviceGoneError)
      const blank = bed('window://WeChat?id=7', { list: async () => reopened([chat]), memory: remembering(null) })
      await expect(blank.device.open()).rejects.toBeInstanceOf(DeviceGoneError)
    })

    it('ignores what it remembers about a window this card no longer names', async () => {
      const { device } = bed('window://WeChat?id=7', { list: async () => reopened([chat]), memory: remembering(held({ from: 3 })) })
      await expect(device.open()).rejects.toBeInstanceOf(DeviceGoneError)
    })

    it('learns the window while it can see it, and keeps what it found across a restart', async () => {
      const memory = remembering(null)
      let windows: MacScreens['windows'] = [{ ...chat, id: 7, pid: 100 }]
      const first = bed('window://WeChat?id=7', { list: async () => reopened(windows), memory })
      await first.device.open()
      expect(memory.memo).toEqual(held())
      windows = [chat]
      first.tick(5000)
      await first.device.open()
      expect(memory.memo).toEqual({ from: 7, id: 9, title: 'Weixin', pid: 200, alone: true })
      const next = bed('window://WeChat?id=7', { list: async () => reopened(windows), memory })
      await expect(next.device.open()).resolves.toEqual({ width: 800, height: 600 })
    })

    it('a title macOS is hiding is not learned over the one it knew', async () => {
      const memory = remembering()
      const { device } = bed('window://WeChat?id=7', { list: async () => reopened([{ ...chat, id: 7, pid: 100, title: '' }]), memory })
      await device.open()
      expect(memory.memo?.title).toBe('Weixin')
    })

    it('with the app closed it says what to do next', async () => {
      const { device } = bed('window://WeChat?id=7', { list: async () => reopened([]), memory: remembering() })
      await expect(device.open()).rejects.toThrow(/open it again, then take a screenshot/)
    })

    it('ends anyone\'s control: what it was given over is not what this card shows now', async () => {
      const rebound = vi.fn()
      const { device } = bed('window://WeChat?id=7', { list: async () => reopened([chat]), memory: remembering(), rebound })
      await device.open()
      expect(rebound).toHaveBeenCalledTimes(1)
    })

    it('presses nothing into a window that came back until someone has looked: another chat may be open', async () => {
      let windows: MacScreens['windows'] = [{ ...chat, id: 7, pid: 100 }]
      const { device, ops, tick } = bed('window://WeChat?id=7', { list: async () => reopened(windows), memory: remembering() })
      await device.open()
      await device.capture()
      windows = [chat]
      tick(5000)
      await expect(device.perform({ method: 'input.tap', params: { x: 5, y: 5 } })).rejects.toThrow(/screenshot/)
      expect(ops).toEqual([])
      await device.capture()
      await device.perform({ method: 'input.tap', params: { x: 5, y: 5 } })
      expect(ops).toHaveLength(1)
    })

    it('a card by name that moved to another window takes no keys meant for the first', async () => {
      const alice = { ...chat, id: 1, title: 'Alice' }
      const boss = { ...chat, id: 2, title: 'Boss' }
      let windows = [alice, boss]
      const { device, ops, tick } = bed('window://WeChat', { list: async () => reopened(windows) })
      await device.open()
      const frame = await device.capture()
      expect(frame.subject).toBe(1)
      windows = [boss, alice]
      tick(5000)
      await expect(device.perform({ method: 'input.type', params: { text: 'hi' } })).rejects.toThrow(/screenshot/)
      expect(ops).toEqual([])
    })

    it('holds a hand to what the agent saw, even if a viewer\'s frame moved on since', async () => {
      const alice = { ...chat, id: 1, title: 'Alice' }
      const boss = { ...chat, id: 2, title: 'Boss' }
      let windows = [boss, alice]
      const { device, ops } = bed('window://WeChat', { list: async () => reopened(windows) })
      await device.open()
      await device.capture()
      await expect(device.perform({ method: 'input.type', params: { text: 'hi' } }, 1)).rejects.toThrow(/screenshot/)
      expect(ops).toEqual([])
      windows = [alice, boss]
    })

    it('can say what stands in the way without taking a frame', async () => {
      const { device, captured } = bed('window://WeChat?id=7', { list: async () => reopened([{ ...chat, id: 7, pid: 100 }]) })
      await expect(device.probe()).resolves.toBeUndefined()
      expect(captured).toEqual([])
      const gone = bed('window://WeChat?id=7', { list: async () => reopened([]) })
      await expect(gone.device.probe()).rejects.toBeInstanceOf(DeviceGoneError)
    })

    it('rest forgets where the window was, not which window it is', async () => {
      const lists: number[] = []
      const { device } = bed('window://WeChat?id=7', { list: async () => (lists.push(1), reopened([{ ...chat, id: 7, pid: 100 }])) })
      await device.open()
      device.rest()
      await device.capture()
      expect(lists.length).toBe(2)
    })
  })

  it('a closed window is gone, and never falls back to another window of that app', async () => {
    const { device, captured } = bed('window://Simulator?id=43', { list: async () => without(43), windowAlive: async () => null })
    const failure = await device.open().catch((e: unknown) => e)
    expect(failure).toBeInstanceOf(DeviceGoneError)
    expect((failure as DeviceGoneError).gone).toBe('window')
    expect((failure as Error).message).toMatch(/closed/)
    expect(captured).toEqual([])
  })

  it('an id another app now holds is gone too: an old address never shows a stranger', async () => {
    const { device } = bed('window://Safari?id=43')
    await expect(device.open()).rejects.toBeInstanceOf(DeviceGoneError)
    const offscreen = bed('window://Safari?id=99', { windowAlive: async () => ({ app: 'Messages' }) })
    await expect(offscreen.device.open()).rejects.toBeInstanceOf(DeviceGoneError)
  })

  it('minimised or on another Space is not closed: it says so and stays a plain offline', async () => {
    const { device } = bed('window://Simulator?id=43', { list: async () => without(43), windowAlive: async () => ({ app: 'Simulator' }) })
    const failure = await device.open().catch((e: unknown) => e)
    expect(failure).toBeInstanceOf(Error)
    expect(failure).not.toBeInstanceOf(DeviceGoneError)
    expect((failure as Error).message).toMatch(/minimised or on another Space/)
  })

  it('a failed lookup is not proof the window closed', async () => {
    const { device } = bed('window://Simulator?id=43', {
      list: async () => without(43),
      windowAlive: async () => {
        throw new Error('osascript timed out')
      }
    })
    const failure = await device.open().catch((e: unknown) => e)
    expect(failure).not.toBeInstanceOf(DeviceGoneError)
  })

  it('a window that closes between frames reports gone on that very frame, not a capture error', async () => {
    let open = true
    const { device, tick } = bed('window://Simulator?id=43', {
      list: async () => (open ? screens : without(43)),
      windowAlive: async () => null,
      capture: async () => {
        if (!open) throw new Error('screencapture: could not create image from window')
      }
    })
    await device.open()
    await device.capture()
    open = false
    tick(10)
    await expect(device.capture()).rejects.toBeInstanceOf(DeviceGoneError)
  })

  it('gating is unchanged: input stays off, and the desk refuses first', async () => {
    const { device } = bed('window://Simulator?id=43', { remote: gate({ inputRefusal: () => INPUT_OFF }) })
    expect(device.inputRefusal()).toBe(INPUT_OFF)
    await expect(device.perform({ method: 'input.tap', params: { x: 1, y: 1 } } as never)).rejects.toThrow(INPUT_OFF)
    const denied = bed('window://Simulator?id=43', { remote: gate({ blocked: async () => blockedBy('needs-screen-recording') }) })
    await expect(denied.device.open()).rejects.toBeInstanceOf(DeviceBlockedError)
  })
})

describe('a window staged on a phone screen', () => {
  const tap = { method: 'input.tap', params: { x: 10, y: 10 } } as never

  it('an ordinary card neither shows nor drives it while it is reserved', async () => {
    const { device, captured, ops } = bed('window://Safari?id=42', { reserved: (id) => id === 42 })
    await expect(device.capture()).rejects.toThrow('phone screen')
    await expect(device.perform(tap)).rejects.toThrow('phone screen')
    expect(captured).toEqual([])
    expect(ops).toEqual([])
  })

  it('the phone card shows only the leased window, and stops sending input once the lease ends', async () => {
    let leased = true
    const { device, captured, ops } = bed('window://Simulator?id=41&phone=1', { phoneWindow: (w) => leased && w?.id === 41 })
    await device.capture()
    expect(captured).toHaveLength(1)
    await device.perform(tap)
    expect(ops).toHaveLength(1)
    leased = false
    await expect(device.perform(tap)).rejects.toThrow()
    await expect(device.capture()).rejects.toThrow()
    expect(ops).toHaveLength(1)
  })

  it('input refused after the last wait sends nothing', async () => {
    let refusal: string | null = null
    const remote = gate({ inputRefusal: () => refusal })
    const { device, ops } = bed('window://Simulator?id=41', {
      remote,
      list: async () => {
        refusal = 'Stopped at the Mac'
        return screens
      }
    })
    await expect(device.perform(tap)).rejects.toThrow('Stopped at the Mac')
    expect(ops).toEqual([])
  })
})

// T4: a tap on a Mac's text field raises a phone's keyboard. The focus comes
// from the app (shell-focus.ts) in global points; the card reports it in its
// own region's points, as a page reports its fields.
describe('the Mac focus as the card’s field', () => {
  const field = (x: number, y: number, width: number, height: number, mode: 'text' | 'search' = 'text') => ({ editable: true, mode, rect: { x, y, width, height } })

  it('maps a field into the region, clips it, and drops one the card does not show', () => {
    const region = { x: 300, y: 80, width: 1200, height: 900 }
    expect(focusInRegion(field(400, 100, 200, 30, 'search'), region)).toEqual({
      focus: { editable: true, rect: [100, 20, 200, 30], mode: 'search' },
      fields: [{ rect: [100, 20, 200, 30], mode: 'search' }]
    })
    // Half under the region's right edge: what the card shows of it.
    expect(focusInRegion(field(1400, 100, 200, 30), region).focus.rect).toEqual([1100, 20, 100, 30])
    // In another window, off the card: keys would go where the viewer cannot see.
    expect(focusInRegion(field(10, 10, 100, 20), region)).toEqual({ focus: { editable: false, rect: null, mode: 'text' }, fields: [] })
    // A field the system gave no frame for is still the focus.
    expect(focusInRegion({ editable: true, mode: 'text', rect: null }, region)).toEqual({ focus: { editable: true, rect: null, mode: 'text' }, fields: [] })
    expect(focusInRegion({ editable: false, mode: 'text', rect: { x: 400, y: 100, width: 10, height: 10 } }, region).focus.editable).toBe(false)
    expect(focusInRegion(null, region).focus.editable).toBe(false)
  })

  it('a window card reports the focus in the window’s points; a card with no reader has none', async () => {
    const { device } = bed('window://Safari', { focus: async () => field(400, 100, 200, 30) })
    expect(await device.focusedField?.()).toEqual({
      focus: { editable: true, rect: [100, 20, 200, 30], mode: 'text' },
      fields: [{ rect: [100, 20, 200, 30], mode: 'text' }]
    })
    expect(bed('screen://main').device.focusedField).toBeUndefined()
  })

  it('says nothing while the screen cannot be read: the lock screen’s field is not the phone’s', async () => {
    const reads: number[] = []
    const { device } = bed('screen://main', {
      remote: gate({ blocked: async () => blockedBy('locked') }),
      focus: async () => {
        reads.push(1)
        return field(10, 10, 100, 20)
      }
    })
    expect(await device.focusedField?.()).toBeNull()
    expect(reads).toEqual([])
  })
})
