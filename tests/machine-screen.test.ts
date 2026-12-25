// ANOTHER MACHINE'S SCREEN ON A CARD HERE (machine-screen-device.ts). The far end is the real one: its
// picker, its desk, its card's instance, its viewer and its socket bridge over HTTP; only its screen and
// its hand are made up. The near end is a real card's instance over the new device.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CastViewer } from '../src/main/cast-viewer'
import { farOf, keyMessage, MachineScreenDevice } from '../src/main/machine-screen-device'
import { sseReader, type MachineCall } from '../src/main/machine-cast-line'
import { PixelInstance, type PixelDevice } from '../src/main/pixel-instance'
import { createRemoteDesk, remoteGate, type RemoteDesk } from '../src/main/remote-desk'
import { createSocketBridge, type SocketBridge } from '../src/main/socket-bridge'
import { createUseSourceService } from '../src/main/use-source-service'
import { servedUseRefusal, SERVED_USE_REFUSED, sourcesText } from '../src/main/use-commands'
import type { Gesture } from '../src/main/vphone-input'
import type { BrowserNodeData } from '../src/shared/model'
import { MAC_VIEWER, type ViewerWho } from '../src/shared/remote-access'
import { parseUseUrl, useUrl } from '../src/shared/use-url'
import { blockedSourceList, emptySourceList, readySourceList } from '../src/shared/use-sources'

const ID = '8ecc50fd-9068-8ef8-a3b8-a8c76fdea6f9'
const URL_THERE = `screen://main?machine=${ID}`
const MAC_THERE: ViewerWho = { key: 'device:mac', name: 'MacBook Pro', here: false }
const PHONE: ViewerWho = { key: 'device:p1', name: 'Pixel', here: false }
/** A JPEG's first bytes with its size in them (1600×900), then a mark. */
const picture = (mark: number): string => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 900 >> 8, 900 & 255, 1600 >> 8, 1600 & 255, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1, mark, 0xff, 0xd9]).toString('base64')

interface Far {
  desk: RemoteDesk
  card: PixelInstance
  gestures: Gesture[]
  frame: string
  fail: string | null
  wayland: boolean
  asleep: boolean
  wakes: number
  /** Its display does not light when woken. */
  stuck: boolean
  posts: string[]
  server: http.Server
  bridge: SocketBridge
}

async function farEnd(): Promise<Far & { call: MachineCall; down: { is: boolean } }> {
  const far = { gestures: [] as Gesture[], frame: picture(1), fail: null as string | null, wayland: false, asleep: false, stuck: false, wakes: 0, posts: [] as string[] } as Far
  const cards: BrowserNodeData[] = []
  far.desk = createRemoteDesk({
    platform: 'linux',
    build: () => ({ settingsName: 'Cookrew', sourceBuild: false, restart: 'self', agents: 'keep' }),
    linuxRefusal: () => (far.wayland ? 'This Linux session runs Wayland' : null),
    screenAccess: () => 'granted',
    accessibility: () => true,
    session: async () => ({ locked: false, displayAsleep: far.asleep, grant: true }),
    wakeDisplay: async () => {
      far.wakes += 1
      far.asleep = far.stuck
    },
    settings: { read: () => ({ waiting: null, holdUntil: 0 }), write: () => undefined },
    servedWorkspace: () => false,
    workspaceOfCard: () => 'ws',
    cardName: () => 'Main display',
    record: () => undefined,
    keepAwake: { start: () => undefined, stop: () => undefined },
    host: () => undefined,
    refreshCards: () => far.card.refreshStatus(),
    dropViewers: () => undefined,
    openSettings: async () => undefined,
    relaunch: () => undefined
  })
  const device: PixelDevice = {
    target: parseUseUrl('screen://main')!,
    remote: remoteGate(far.desk, 'far-card'),
    inputRefusal: () => far.desk.inputRefusal(),
    open: async () => {
      if (far.fail) throw new Error(far.fail)
      return { width: 800, height: 450 }
    },
    capture: async () => {
      if (far.fail) throw new Error(far.fail)
      return { jpeg: far.frame, points: { width: 800, height: 450 } }
    },
    perform: async (gesture) => void far.gestures.push(gesture)
  }
  far.card = new PixelInstance({ url: 'screen://main', device })
  let clock = 0
  const sources = createUseSourceService({
    now: () => clock,
    provider: () => ({
      list: async () => (far.asleep ? blockedSourceList((await far.desk.blocked())!) : far.wayland ? emptySourceList('unavailable', 'This Linux session runs Wayland') : readySourceList({ windows: [], screens: [{ id: 'screen:main', kind: 'screen', title: 'Main display', app: null, address: 'screen://main', thumb: null, icon: null, width: 800, height: 450 }] })),
      openSettings: async () => undefined
    }),
    servedWorkspace: () => false,
    desk: far.desk,
    addCard: (_ws, card) => (cards.push({ ...card, id: 'far-card' }), cards[0]),
    findCard: () => (cards[0] ? { workspaceId: 'ws', node: cards[0] } : null),
    cardAt: () => cards[0] ?? null,
    readdress: async (node) => node
  })
  far.bridge = createSocketBridge({
    dial: (deps) => {
      const viewer = new CastViewer(
        {
          sendControl: (m) => deps.onMessage(JSON.stringify(m)),
          frameReady: () => true,
          sendFrame: (f) => deps.onMessage(JSON.stringify({ t: 'frame', seq: f.seq, data: f.base64, meta: f.meta })),
          onceReady: () => undefined,
          close: () => deps.onClose()
        },
        () => undefined,
        'far-card',
        MAC_THERE
      )
      setTimeout(() => {
        deps.onOpen()
        viewer.attach(far.card)
        void far.card.start()
      }, 0)
      return { send: (text) => viewer.handleMessage(JSON.parse(text)), close: () => viewer.close(), pause: () => undefined, resume: () => undefined }
    }
  })
  far.server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    let raw = ''
    req.on('data', (c) => (raw += String(c)))
    req.on('end', () => {
      const body = raw === '' ? {} : (JSON.parse(raw) as Record<string, unknown>)
      const json = (status: number, value: unknown): void => void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
      if (req.headers.authorization !== 'Bearer key') return json(401, { error: 'no' })
      if (url.pathname === '/api/use/sources/open') return void sources.open('ws', body, MAC_THERE).then((a) => (a.ok ? json(200, { ok: true, ...a.value }) : json(a.status, { error: a.error })))
      if (url.pathname === '/api/use/sources/control') return void sources.control('ws', body, MAC_THERE).then((a) => (a.ok ? json(200, { ok: true }) : json(a.status, { error: a.error })))
      if (url.pathname === '/api/use/sources/access') return void sources.access('ws', 'away').then((a) => (a.ok ? json(200, a.value) : json(a.status, { error: a.error })))
      if (url.pathname === '/api/use/sources/wake') return void sources.wake('ws', MAC_THERE).then((a) => ((clock += 2_200), a.ok ? json(200, { ok: true }) : json(a.status, { error: a.error })))
      if (url.pathname === '/api/use/sources') return void sources.list('ws', MAC_THERE).then((a) => (a.ok ? json(200, a.value) : json(a.status, { error: a.error })))
      if (url.pathname === '/api/socket-bridge') {
        if (!far.bridge.open(url.searchParams.get('path') ?? '', res, 'key', { v: Number(url.searchParams.get('v')) })) json(400, { error: 'no' })
        return
      }
      const id = /^\/api\/socket-bridge\/([0-9a-f-]{36})$/.exec(url.pathname)?.[1]
      far.posts.push(raw)
      if (id && far.bridge.post(id, body, 'key')) return void res.writeHead(204).end()
      json(404, { error: 'no' })
    })
  })
  await new Promise<void>((r) => far.server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(far.server.address() as AddressInfo).port}`
  const down = { is: false }
  const call: MachineCall = async (route, init) => (down.is ? null : fetch(`${base}/${route}`, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: 'Bearer key' } }))
  return Object.assign(far, { call, down })
}

let far: Awaited<ReturnType<typeof farEnd>>
let near: PixelInstance
let device: MachineScreenDevice

beforeEach(async () => {
  far = await farEnd()
  device = new MachineScreenDevice(parseUseUrl(URL_THERE)!, { call: far.call, name: () => 'Linux box', changed: () => near?.refreshStatus(), answerMs: 1500, offlineMs: 150, wait: async () => undefined })
  near = new PixelInstance({ url: URL_THERE, device })
})
afterEach(async () => {
  await near.stop()
  await far.card.stop()
  far.server.closeAllConnections()
  await new Promise((r) => far.server.close(r))
})

const watch = (): { frames: string[]; stop(): void } => {
  const frames: string[] = []
  const listener = (jpeg: string): void => void frames.push(jpeg)
  near.frameListeners.add(listener)
  near.registerViewportViewer('v')
  return { frames, stop: () => (near.frameListeners.delete(listener), near.unregisterViewportViewer('v')) }
}
const live = async (): Promise<void> => {
  await near.start()
  await vi.waitFor(() => expect(near.status.state).toBe('live'), { timeout: 3000 })
}
const click = (x: number, y: number, who: ViewerWho): void => {
  near.dispatchInput('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, who)
  near.dispatchInput('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, who)
}

describe('the address', () => {
  it('names a display or one window of another machine, and reads back as itself', () => {
    expect(parseUseUrl(URL_THERE)).toMatchObject({ kind: 'screen', use: 'computer', name: 'main', machine: ID })
    for (const url of [URL_THERE, `window://Safari?id=41&machine=${ID}`]) expect(useUrl(parseUseUrl(url)!)).toBe(url)
  })

  it('refuses a machine that is none, a region, and what only this machine can name', () => {
    for (const url of ['screen://main?machine=', 'screen://main?machine=../x', `screen://main?roi=0,0,100,100&machine=${ID}`, `window://Safari?machine=${ID}`, `adb://default?machine=${ID}`, `cam://0?machine=${ID}`]) expect(parseUseUrl(url), url).toBeNull()
  })

  it('is refused to a served session like any screen, and listed for an agent', () => {
    expect(servedUseRefusal(['create', URL_THERE], () => [])).toBe(SERVED_USE_REFUSED)
    expect(sourcesText(emptySourceList('unavailable', 'locked'), [{ id: ID, name: 'Linux box' }])).toContain(`${URL_THERE} Linux box`)
  })
})

describe('the card', () => {
  it('shows that machine’s screen, follows it, and lets it go when nobody looks', async () => {
    const seen = watch()
    await live()
    expect(near.status).toMatchObject({ state: 'live', use: 'computer' })
    expect(near.viewport).toMatchObject({ width: 800, height: 450 })
    expect(seen.frames.at(-1)).toBe(picture(1))
    far.frame = picture(2)
    await vi.waitFor(() => expect(seen.frames.at(-1)).toBe(picture(2)), { timeout: 4000 })
    expect(far.bridge.size()).toBe(1)
    seen.stop()
    await near.stop()
    await vi.waitFor(() => expect(far.bridge.size()).toBe(0))
  })

  it('is watched only until its viewer takes control, which that machine gives; its clicks land in points there', async () => {
    far.desk.setSwitch(true)
    watch()
    await live()
    await vi.waitFor(() => expect(near.statusFor(near.status, PHONE).control?.switchOn).toBe(true))
    click(100, 50, PHONE)
    await new Promise((r) => setTimeout(r, 50))
    expect(far.gestures).toEqual([])
    expect(await device.setControl(PHONE, true)).toEqual({ ok: true })
    expect(near.statusFor(near.status, PHONE)).toMatchObject({ input: true, control: { heldBy: null } })
    expect(near.statusFor(near.status, MAC_VIEWER)).toMatchObject({ input: false, control: { heldBy: 'Pixel' } })
    click(100, 50, PHONE)
    near.dispatchInput('Input.insertText', { text: '\u4f60\u597d' }, PHONE)
    near.dispatchInput('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter' }, PHONE)
    await vi.waitFor(() => expect(far.gestures.map((g) => g.method)).toEqual(['input.tap', 'input.paste', 'input.key']))
    expect(far.gestures[0].params).toMatchObject({ x: 100, y: 50 })
    expect(far.gestures[1].params).toMatchObject({ text: '\u4f60\u597d' })
    expect(await device.setControl(PHONE, false)).toEqual({ ok: true })
    await vi.waitFor(() => expect(near.statusFor(near.status, PHONE).input).toBe(false))
    expect(far.desk.mayDrive('far-card', MAC_THERE)).toBe(false)
  })

  it('is driven by an agent as that machine’s switch allows, and says so when it is off', async () => {
    expect(await near.look()).toBe(picture(1))
    await vi.waitFor(() => expect(near.status.input).toBe(false))
    await expect(near.act([{ method: 'input.tap', params: { x: 1, y: 1 } }])).rejects.toThrow('Remote control is off on Linux box')
    far.desk.setSwitch(true)
    await vi.waitFor(() => expect(near.status.input).toBe(true))
    await near.act([{ method: 'input.tap', params: { x: 30, y: 40 } }, { method: 'input.key', params: { name: 'c', mods: 'cmd' } }, { method: 'input.swipe', params: { x1: 10, y1: 10, x2: 200, y2: 100, seconds: 0.2 } }])
    await vi.waitFor(() => expect(far.gestures).toHaveLength(3))
    expect(far.gestures.map((g) => g.method)).toEqual(['input.tap', 'input.key', 'input.swipe'])
    expect(far.gestures[1].params).toMatchObject({ name: 'c', mods: 'cmd' })
    // Taken by an agent, it is nobody's here: the person it is handed to can take it at once.
    expect(near.statusFor(near.status, PHONE).control).toMatchObject({ switchOn: true, until: null, heldBy: null })
    expect(await device.setControl(PHONE, true)).toEqual({ ok: true })
  })

  it('stops taking input the moment that machine turns it off', async () => {
    far.desk.setSwitch(true)
    watch()
    await live()
    expect(await device.setControl(PHONE, true)).toEqual({ ok: true })
    far.desk.setSwitch(false)
    await vi.waitFor(() => expect(near.statusFor(near.status, PHONE).input).toBe(false))
    click(5, 5, PHONE)
    await new Promise((r) => setTimeout(r, 50))
    expect(far.gestures).toEqual([])
  })

  it('says why in that machine’s words: no way there, a screen that will not read; and comes back', async () => {
    far.down.is = true
    expect(await near.look()).toBeNull()
    expect(near.status.message).toContain('Linux box: it cannot be reached right now')
    far.down.is = false
    far.fail = 'The screen capturer gave no picture'
    expect(await near.look()).toBeNull()
    expect(near.status.message).toBe('Linux box: The screen capturer gave no picture')
    far.fail = null
    await vi.waitFor(async () => expect(await near.look()).toBe(picture(1)), { timeout: 5000 })
  })

  it('wakes a sleeping display when it is opened', async () => {
    far.asleep = true
    expect(await near.look()).toBe(picture(1))
    expect(far.wakes).toBe(1)
  })

  it('does not wake one that stays dark at every retry', async () => {
    far.stuck = true
    far.asleep = true
    const woken = vi.spyOn(far.desk, 'wake')
    for (let i = 0; i < 3; i += 1) expect(await near.look()).toBeNull()
    expect(near.status.message).toContain('Nothing can be seen until it wakes')
    expect(woken).toHaveBeenCalledTimes(1)
  })

  it('joins an attempt still under way on a slow line, never starting over', async () => {
    let opens = 0
    const slow: MachineCall = async (route, init) => {
      if (route === 'api/use/sources/open') {
        opens += 1
        await new Promise((r) => setTimeout(r, 300))
      }
      return far.call(route, init)
    }
    device = new MachineScreenDevice(parseUseUrl(URL_THERE)!, { call: slow, name: () => 'Linux box', changed: () => undefined, answerMs: 1500, offlineMs: 150, wait: async () => undefined })
    const first = device.open()
    await new Promise((r) => setTimeout(r, 100))
    expect(await Promise.all([first, device.open()])).toEqual([{ width: 800, height: 450 }, { width: 800, height: 450 }])
    expect(opens).toBe(1)
    expect(far.bridge.size()).toBe(1)
    await device.close()
    await vi.waitFor(() => expect(far.bridge.size()).toBe(0))
    // Closed while it was being opened: nothing is left open there.
    const late = device.open()
    await device.close()
    await expect(late).rejects.toThrow('the card was closed')
    expect(far.bridge.size()).toBe(0)
  })

  it('gives up on a machine that never answers, in words', async () => {
    const silent: MachineCall = (_route, init) => new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
    device = new MachineScreenDevice(parseUseUrl(URL_THERE)!, { call: silent, name: () => 'Linux box', changed: () => undefined, askMs: 40 })
    await expect(device.open()).rejects.toThrow('Linux box: it did not answer in time')
  })

  it('says a session that cannot be shared, as its picker does', async () => {
    far.wayland = true
    expect(await near.look()).toBeNull()
    expect(near.status).toMatchObject({ state: 'offline', message: 'Linux box: This Linux session runs Wayland' })
  })

  it('opens another line when one drops, and the viewer keeps the control it has there', async () => {
    far.desk.setSwitch(true)
    watch()
    await live()
    expect(await device.setControl(PHONE, true)).toEqual({ ok: true })
    far.server.closeAllConnections()
    await vi.waitFor(() => expect(near.status.state).toBe('offline'), { timeout: 3000 })
    await vi.waitFor(() => expect(near.status.state).toBe('live'), { timeout: 6000 })
    await vi.waitFor(() => expect(near.statusFor(near.status, PHONE).input).toBe(true))
  }, 15_000)
})

describe('the pieces', () => {
  it('reads events cut anywhere', () => {
    const heard: string[] = []
    const read = sseReader((name, data) => void heard.push(`${name}:${data}`))
    for (const c of 'event: id\ndata: {"id":"a"}\n\n: note\n\nevent: hb\r\ndata: {}\r\n\r\n') read(c)
    expect(heard).toEqual(['id:{"id":"a"}', 'hb:{}'])
  })

  it('never guesses a key or a permission', () => {
    expect(keyMessage('return', undefined)).toEqual({ t: 'key', key: 'Enter' })
    expect(() => keyMessage('f5', undefined)).toThrow()
    expect(() => keyMessage('s', 'cmd,shift')).toThrow()
    expect(farOf({})).toMatchObject({ input: false, switchOn: false, until: null })
  })
})
