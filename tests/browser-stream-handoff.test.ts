import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findChrome } from '../src/main/headless-chrome'
import { PHONE, launchBrowser, type Browser, type Tab } from './support/chrome-driver'

const enabled = process.env.COOKREW_REAL_CHROME_TEST === '1' && findChrome() !== null

describe.skipIf(!enabled)('browser live view route handoff in Chrome', () => {
  let server: Server
  let browser: Browser
  let url: string

  beforeAll(async () => {
    const bundle = await build({
      entryPoints: ['tests/support/browser-stream-handoff-fixture.tsx'],
      bundle: true, write: false, platform: 'browser', jsx: 'automatic', loader: { '.css': 'empty' }
    })
    server = createServer((request, response) => {
      if (request.url === '/probe.js') {
        response.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle.outputFiles[0].contents)
      } else {
        response.writeHead(200, { 'content-type': 'text/html' }).end(
          '<meta name="viewport" content="width=device-width, initial-scale=1"><style>.browser-frame{width:390px;height:700px}</style><main id="root"></main><script src="/probe.js"></script>'
        )
      }
    })
    await once(server.listen(0, '127.0.0.1'), 'listening')
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
    browser = await launchBrowser()
  }, 30_000)

  afterAll(async () => {
    try { await browser?.close() } finally { server?.close() }
  })

  async function liveView(tab: Tab): Promise<void> {
    await tab.goto(url)
    await tab.until('handoff.sockets.length === 1', 'the relay line dialed')
    await tab.evaluate('handoff.ready(0, 7); handoff.chunk(0, 40, 7)')
    await tab.until('handoff.pixel()[0] === 255 && handoff.shown()', 'the H.264 canvas is visible')
    await tab.until('handoff.state() === "live"', 'the H.264 picture is live')
  }

  it('keeps the H.264 picture while the direct JPEG is decoding, and dials without backoff', async () => {
    const tab = await browser.open(PHONE)
    try {
      await liveView(tab)
      await tab.evaluate('handoff.move()')
      await tab.until('handoff.sockets.length === 2', 'the STUN line dialed immediately', 1500)
      expect(await tab.evaluate('handoff.sockets[0].readyState')).toBe(3)
      await tab.evaluate('handoff.ready(1, 8); handoff.jpeg(1, 8)')
      await tab.until('handoff.jpegDecodes.length === 1', 'the direct JPEG is waiting for decode')
      expect(await tab.evaluate('handoff.shown()')).toBe(true)
      expect(await tab.evaluate('handoff.pixel()')).toEqual([255, 0, 0, 255])
      expect(await tab.evaluate('handoff.state()')).toBe('stalled')
      expect(await tab.evaluate('document.querySelector(".browser-frame").dataset.interactive')).toBe('false')
      await tab.evaluate('handoff.jpegDecodes.shift()()')
      await tab.until('handoff.pixel()[2] > 240 && handoff.shown()', 'the direct JPEG is visible')
      await tab.until('handoff.state() === "live"', 'the new picture is live')
      await tab.until('document.querySelector(".browser-frame").dataset.interactive === "true"', 'input resumes on the painted frame')
      await tab.evaluate('handoff.control(1, 9); handoff.jpeg(1, 9)')
      await tab.until('handoff.jpegDecodes.length === 1', 'the new revision is waiting for decode')
      expect(await tab.evaluate('document.querySelector(".browser-frame").dataset.interactive')).toBe('false')
      await tab.evaluate('handoff.jpegDecodes.shift()()')
      await tab.until('document.querySelector(".browser-frame").dataset.interactive === "true"', 'input resumes only after the new revision paints')
    } finally { await tab.close() }
  }, 30_000)

  it('keeps the old picture when a pending JPEG fails after the plane moved', async () => {
    const tab = await browser.open(PHONE)
    try {
      await liveView(tab)
      await tab.evaluate('handoff.move()')
      await tab.until('handoff.sockets.length === 2', 'the STUN line dialed', 1500)
      await tab.evaluate('handoff.ready(1, 8); handoff.jpeg(1, 8)')
      await tab.until('handoff.jpegDecodes.length === 1', 'the direct JPEG is waiting for decode')
      await tab.evaluate('handoff.sockets[1].close(); handoff.jpegDecodes.shift()()')
      await tab.until('handoff.sockets.length >= 3', 'the failed line is retried', 5000)
      expect(await tab.evaluate('handoff.pixel()')).toEqual([255, 0, 0, 255])
      expect(await tab.evaluate('handoff.shown()')).toBe(true)
    } finally { await tab.close() }
  }, 30_000)

  it('closes the old decoder and starts the new line at chunk 1', async () => {
    const tab = await browser.open(PHONE)
    try {
      await liveView(tab)
      await tab.evaluate('handoff.move()')
      await tab.until('handoff.sockets.length === 2', 'the STUN line dialed', 1500)
      await tab.evaluate('handoff.ready(1, 7); handoff.chunk(0, 41, 7, false); handoff.chunk(1, 1, 7)')
      await tab.until('handoff.pixel()[1] === 255 && handoff.shown()', 'the direct H.264 picture is visible')
      expect(await tab.evaluate('handoff.decoders.map(d => d.chunks)')).toEqual([[40], [1]])
      expect(await tab.evaluate('handoff.decoders[0].state')).toBe('closed')
      expect(await tab.evaluate('handoff.sockets.map(s => s.sent.filter(m => m.t === "vack").map(m => m.n))')).toEqual([[40], [1]])
    } finally { await tab.close() }
  }, 30_000)

  it('keeps the last picture through a new-line failure and retry', async () => {
    const tab = await browser.open(PHONE)
    try {
      await liveView(tab)
      await tab.evaluate('handoff.move()')
      await tab.until('handoff.sockets.length === 2', 'the STUN line dialed', 1500)
      await tab.evaluate('handoff.ready(1, 8); handoff.sockets[1].close()')
      await tab.until('handoff.sockets.length >= 3', 'the replacement is retried', 5000)
      await tab.evaluate('handoff.ready(2, 8); handoff.jpeg(2, 8)')
      await tab.until('handoff.jpegDecodes.length === 1', 'the retry JPEG is waiting for decode')
      expect(await tab.evaluate('handoff.shown()')).toBe(true)
      expect(await tab.evaluate('handoff.pixel()')).toEqual([255, 0, 0, 255])
      expect(await tab.evaluate('handoff.state()')).toBe('stalled')
      expect(await tab.evaluate('document.querySelector(".browser-frame").dataset.interactive')).toBe('false')
      await tab.evaluate('handoff.jpegDecodes.shift()()')
      await tab.until('handoff.pixel()[2] > 240 && handoff.shown()', 'the retry JPEG is visible')
    } finally { await tab.close() }
  }, 30_000)
})
