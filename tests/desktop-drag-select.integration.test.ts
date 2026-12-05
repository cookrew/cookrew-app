import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createBrowserCastIpc, type CastPort } from '../src/main/browser-cast-ipc'
import { findChrome, HeadlessInstance } from '../src/main/headless-chrome'

/**
 * THE MYGO DESKTOP'S DRAG, AGAINST A REAL CHROME (owner 2026-12-05: text in a
 * browser card's page cannot be selected on the desktop).
 *
 * Opt-in (COOKREW_REAL_CHROME_TEST=1). The messages are the ones the native
 * page view makes (native/app/cast.go · pageView), in its order and at its
 * pace: a viewport OFFER (not a claim), a hover move before the press, moves
 * a frame apart while Chrome repaints the selection, each bound to the newest
 * frame the view painted, and a `painted` receipt for every frame.
 */

const chrome = findChrome()
const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && chrome !== null

const PAGE = `<!doctype html><meta name="viewport" content="width=device-width">
<body style="margin:0;font:20px sans-serif">
<p id="p" style="position:absolute;top:200px;left:10px;margin:0">Select this paragraph text by dragging across it</p>
<p id="q" style="position:absolute;top:300px;left:10px;margin:0">alpha bravo charlie delta</p>
</body>`

interface Frame {
  seq: number
  meta: { revision: number; displayScale: number }
}

describe.skipIf(!enabled)('the desktop page view drags and double-clicks, real Chromium', () => {
  const profileDir = mkdtempSync(path.join(tmpdir(), 'cookrew-desktop-drag-'))
  let server: http.Server
  let origin = ''

  beforeAll(async () => {
    server = http.createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(PAGE)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('test server has no TCP address')
    origin = `http://127.0.0.1:${address.port}`
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(profileDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  })

  it('selects what the desktop drags across and the word it double-clicks', async () => {
    const instance = new HeadlessInstance({
      executablePath: chrome as string,
      profileDir,
      width: 800,
      height: 600,
      tabs: [{ id: 'tab', url: `${origin}/`, title: '' }],
      activeTabId: 'tab'
    })
    const posted: Array<Record<string, unknown>> = []
    let onMessage: (event: { data: unknown }) => void = () => undefined
    // The native view: it paints each frame on its next build and says so.
    let viewRevision = 0
    let painted: Frame | null = null
    const port: CastPort = {
      postMessage: (message) => {
        const record = message as Record<string, unknown>
        posted.push(record)
        if (record.t === 'viewport-state' || record.t === 'ready') {
          const r = record.revision
          if (typeof r === 'number') viewRevision = r
        }
        if (record.t === 'frame') {
          setTimeout(() => {
            painted = record as unknown as Frame
            onMessage({ data: { t: 'painted', seq: record.seq } })
          }, 8)
        }
      },
      on: ((event: string, listener: (event: { data: unknown }) => void) => {
        if (event === 'message') onMessage = listener
      }) as CastPort['on'],
      start: () => undefined,
      close: () => undefined
    }
    const ipc = createBrowserCastIpc({ enabled: () => true, getInstance: () => Promise.resolve(instance) })
    /** castView.send: bound to the viewport's revision and the frame on screen; CSS px in, frame px out. */
    const send = (message: Record<string, unknown>): void => {
      const frame = painted
      if (!frame) throw new Error('no frame yet')
      const scaled = { ...message }
      for (const axis of ['x', 'y'] as const) {
        if (typeof scaled[axis] === 'number') scaled[axis] = (scaled[axis] as number) * frame.meta.displayScale
      }
      onMessage({ data: { ...scaled, revision: viewRevision, frameSeq: frame.seq } })
    }
    const evaluate = (expression: string): Promise<unknown> => instance.evaluate(expression)
    const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
    const selection = async (): Promise<string> => String(await evaluate('getSelection().toString()'))

    try {
      await instance.start()
      ipc.open('card', port)
      await waitFor(() => painted !== null)
      onMessage({ data: { t: 'viewport-offer', width: 800, height: 600, mobile: false } })
      await waitFor(() => painted !== null && painted.meta.revision === instance.viewportState.revision && viewRevision === painted.meta.revision)
      await waitFor(async () => Number(await evaluate('document.getElementById("p").getBoundingClientRect().width')) > 0)

      // A DRAG, as the window hands it over: hover, press, a move a frame, release.
      send({ t: 'move', x: 12, y: 211 })
      await pause(16)
      send({ t: 'down', x: 12, y: 211 })
      for (let x = 30; x <= 320; x += 20) {
        await pause(16)
        send({ t: 'move', x, y: 211, buttons: 1 })
      }
      await pause(16)
      send({ t: 'up', x: 320, y: 211 })
      await waitFor(async () => (await selection()).length > 0, 3000).catch(() => undefined)
      expect(await selection()).toMatch(/^Select this paragraph/)

      // A DOUBLE CLICK selects the word: the second press says it is the second.
      await pause(400)
      send({ t: 'down', x: 75, y: 311 })
      send({ t: 'up', x: 75, y: 311 })
      send({ t: 'down', x: 75, y: 311, count: 2 })
      send({ t: 'up', x: 75, y: 311, count: 2 })
      await waitFor(async () => (await selection()) === 'bravo', 3000).catch(() => undefined)
      expect(await selection()).toBe('bravo')
      // A shift-click's modifier is checked on the wire (native/app/cast_select_test.go ·
      // TestCastShiftClickExtends); where Chrome anchors the extension is Chrome's.
    } finally {
      ipc.shutdown()
      await instance.stop()
    }
  }, 60_000)
})

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!(await predicate())) {
    if (Date.now() >= deadline) throw new Error('timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}
