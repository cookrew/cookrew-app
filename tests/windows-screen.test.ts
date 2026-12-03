// A PC'S WHOLE SCREEN UNDER THE MYGO APP (main/windows-screen.ts): the frames are the
// app's pictures of its displays; a gesture goes to the app with the display the last
// frame was of and that frame's size; the desk's gate comes first; one window and a
// region are refused in a sentence; the picker lists displays and says why no windows.
import { describe, expect, it, vi } from 'vitest'
import type { LinuxFrame } from '../src/main/linux-screen'
import { DeviceBlockedError, type RemoteGate } from '../src/main/pixel-instance'
import type { WindowsHand } from '../src/main/windows-input'
import { WINDOWS_NO_REGION, WINDOWS_NO_WINDOW, WINDOWS_NO_WINDOWS, WindowsScreenDevice, windowsSources } from '../src/main/windows-screen'
import type { RemoteState } from '../src/shared/remote-access'
import type { UseTarget } from '../src/shared/use-url'

const screen = (name: string, more: Partial<UseTarget> = {}): UseTarget => ({ kind: 'screen', name, detail: null, roi: null, ...more }) as UseTarget

// A display left of the primary, then the primary: the app lists them in its order.
const FRAMES = [
  { displayId: '65539', jpeg: Buffer.from('left'), width: 960, height: 540 },
  { displayId: '65537', jpeg: Buffer.from('primary'), width: 1280, height: 720 }
]

const LOCKED = {
  id: 'locked',
  platform: 'win32',
  build: { settingsName: 'Cookrew', startedFrom: null, sourceBuild: false, restart: 'self', agents: 'keep' },
  then: null,
  detail: null,
  lastSeenAt: null,
  until: null,
  waiting: false
} as RemoteState

const gate = (over: Partial<RemoteGate> = {}): RemoteGate =>
  ({
    blocked: async () => null,
    inputRefusal: () => null,
    agentRefusal: () => null,
    mayDrive: () => true,
    cardControl: () => ({}) as never,
    admit: () => null,
    enter: () => () => undefined,
    ...over
  }) as RemoteGate

function rig(target: UseTarget, over: { remote?: Partial<RemoteGate>; frames?: readonly LinuxFrame[]; refusal?: string | null } = {}) {
  const sent: Array<{ display: string; frame: { width: number; height: number }; method: string; late: string | null }> = []
  const hand: WindowsHand = {
    refusal: () => over.refusal ?? null,
    send: vi.fn(async (display, frame, gesture, stopped) => {
      sent.push({ display, frame: { ...frame }, method: gesture.method, late: stopped?.() ?? null })
    }),
    session: async () => ({ locked: false })
  }
  const frames = vi.fn(async () => over.frames ?? FRAMES)
  const device = new WindowsScreenDevice(target, { remote: gate(over.remote), frames, primaryDisplayId: () => '65537', hand })
  return { device, hand, sent, frames }
}

describe("a PC's screen card", () => {
  it('shows the primary display for main, and the nth for n', async () => {
    const main = rig(screen('main'))
    expect(await main.device.capture()).toEqual({ jpeg: Buffer.from('primary').toString('base64'), points: { width: 1280, height: 720 } })
    expect(main.device.title()).toBe('Main display')
    const first = rig(screen('1'))
    expect(await first.device.open()).toEqual({ width: 960, height: 540 })
    expect(first.device.title()).toBe('Display 1')
    await expect(rig(screen('3')).device.capture()).rejects.toThrow('Display 3 is not connected (this PC has 2)')
    const blank = rig(screen('main'), { frames: [{ displayId: '65537', jpeg: null, width: 0, height: 0 }] })
    await expect(blank.device.capture()).rejects.toThrow('gave no picture of display main')
  })

  it("sends a gesture to the display the viewer saw, in that frame's points", async () => {
    const r = rig(screen('1'))
    // No frame yet: one is taken first, so the point is a ratio of what is there.
    await r.device.perform({ method: 'input.tap', params: { x: 480, y: 270 } })
    expect(r.frames).toHaveBeenCalledTimes(1)
    expect(r.sent).toEqual([{ display: '65539', frame: { width: 960, height: 540 }, method: 'input.tap', late: null }])
    await r.device.capture()
    await r.device.perform({ method: 'input.key', params: { name: 'return' } })
    expect(r.frames).toHaveBeenCalledTimes(2)
    // The session ended: the next gesture looks again.
    r.device.rest()
    await r.device.perform({ method: 'input.tap', params: { x: 1, y: 1 } })
    expect(r.frames).toHaveBeenCalledTimes(3)
  })

  it('asks the desk first, and again before each piece of a gesture', async () => {
    const off = rig(screen('main'), { remote: { inputRefusal: () => 'Remote control of this PC is off.' } })
    expect(off.device.inputRefusal()).toBe('Remote control of this PC is off.')
    await expect(off.device.perform({ method: 'input.tap', params: { x: 1, y: 1 } })).rejects.toThrow('Remote control of this PC is off.')
    expect(off.sent).toEqual([])
    const noHand = rig(screen('main'), { refusal: 'The Cookrew app on this PC is not answering' })
    expect(noHand.device.inputRefusal()).toBe('The Cookrew app on this PC is not answering')
    // What the hand asks between pieces is the desk's word now: an agent's refusal too.
    const late = rig(screen('main'), { remote: { agentRefusal: () => 'Stopped at the PC' } })
    await late.device.perform({ method: 'input.type', params: { text: 'hi' } })
    expect(late.sent[0].late).toBe('Stopped at the PC')
  })

  it('takes no frame and drives nothing while the desk says the screen cannot be read', async () => {
    const r = rig(screen('main'), { remote: { blocked: async () => LOCKED } })
    await expect(r.device.capture()).rejects.toBeInstanceOf(DeviceBlockedError)
    await expect(r.device.perform({ method: 'input.tap', params: { x: 1, y: 1 } })).rejects.toBeInstanceOf(DeviceBlockedError)
    expect(r.frames).not.toHaveBeenCalled()
    expect(r.sent).toEqual([])
  })

  it('refuses one window and a region in a sentence', async () => {
    await expect(rig(screen('Notepad', { kind: 'window', windowId: 7 } as Partial<UseTarget>)).device.capture()).rejects.toThrow(WINDOWS_NO_WINDOW)
    await expect(rig(screen('main', { roi: { x: 0, y: 0, width: 10, height: 10 } } as Partial<UseTarget>)).device.capture()).rejects.toThrow(WINDOWS_NO_REGION)
  })
})

describe("a PC's picker", () => {
  const grabbed = [
    { id: 'screen:65539', name: 'Screen 65539', displayId: '65539', thumb: 'data:image/jpeg;base64,bGVmdA==', icon: null },
    { id: 'screen:65537', name: 'Screen 65537', displayId: '65537', thumb: 'data:image/jpeg;base64,cHJpbWFyeQ==', icon: null }
  ]

  it('lists the displays, main first, and says why there are no windows', async () => {
    const provider = windowsSources({ blocked: async () => null, grab: async () => grabbed, primaryDisplayId: () => '65537' })
    const list = await provider.list()
    expect(list.state).toBe('ready')
    expect(list.windows).toEqual([])
    expect(list.windowsNote).toBe(WINDOWS_NO_WINDOWS)
    expect(list.screens.map((s) => [s.title, s.address, s.thumb])).toEqual([
      ['Main display', 'screen://main', 'data:image/jpeg;base64,cHJpbWFyeQ=='],
      ['Display 1', 'screen://1', 'data:image/jpeg;base64,bGVmdA==']
    ])
    await expect(provider.openSettings('screen')).resolves.toBeUndefined()
  })

  it('says what stands in the way, and what went wrong', async () => {
    const blocked = await windowsSources({ blocked: async () => LOCKED, grab: async () => grabbed, primaryDisplayId: () => null }).list()
    expect(blocked.state).toBe('unavailable')
    expect(blocked.message).toContain('PC')
    const failed = await windowsSources({ blocked: async () => null, grab: async () => Promise.reject(new Error('the app did not answer')), primaryDisplayId: () => null }).list()
    expect(failed).toMatchObject({ state: 'unavailable', message: 'the app did not answer' })
  })
})
