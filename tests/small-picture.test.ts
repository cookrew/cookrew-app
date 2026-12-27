// A conversation's picture as its row shows it: small when the app can make one, the picture
// itself in every other case, and never to anybody who may not read the picture.

import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleMobileApi, type MobileApiDeps } from '../src/main/mobile-api'
import { createPromptImageReader } from '../src/main/prompt-image'
import { createSmallPictures, SMALL_MAX_PIXELS } from '../src/main/small-picture'
import { pictureHead } from '../src/shared/picture-head'

/** A PNG's head over filler: the size is read, nothing decodes it. */
const png = (width: number, height: number, bytes = 60_000, fill = 7): Buffer => {
  const b = Buffer.alloc(bytes, fill)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b)
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b
}

const segment = (marker: number, body: Buffer): Buffer => {
  const head = Buffer.from([0xff, marker, 0, 0])
  head.writeUInt16BE(body.length + 2, 2)
  return Buffer.concat([head, body])
}

const exif = (orientation: number, little: boolean): Buffer => {
  const b = Buffer.alloc(6 + 8 + 2 + 12)
  b.write('Exif', 0)
  b.write(little ? 'II' : 'MM', 6)
  const u16 = (v: number, at: number) => (little ? b.writeUInt16LE(v, at) : b.writeUInt16BE(v, at))
  const u32 = (v: number, at: number) => (little ? b.writeUInt32LE(v, at) : b.writeUInt32BE(v, at))
  u16(42, 8)
  u32(8, 10)
  u16(1, 14)
  u16(0x0112, 16)
  u16(3, 18)
  u32(1, 20)
  u16(orientation, 24)
  return b
}

const jpeg = (width: number, height: number, ...before: Buffer[]): Buffer => {
  const frame = Buffer.alloc(9)
  frame[0] = 8
  frame.writeUInt16BE(height, 1)
  frame.writeUInt16BE(width, 3)
  return Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe0, Buffer.from('JFIF\0')), ...before, segment(0xc4, Buffer.alloc(20)), segment(0xc2, frame), Buffer.alloc(60_000, 1)])
}

const image = (bytes: Uint8Array, mime = 'image/png') => ({ mime, bytes })
const SMALL = Buffer.from('small jpeg')

describe('a picture’s head', () => {
  it('names its size, and a photo its camera held another way up', () => {
    expect(pictureHead(png(1600, 1000))).toEqual({ width: 1600, height: 1000, turned: false })
    expect(pictureHead(jpeg(4032, 3024))).toEqual({ width: 4032, height: 3024, turned: false })
    for (const little of [true, false]) {
      expect(pictureHead(jpeg(4032, 3024, segment(0xe1, exif(6, little))))?.turned).toBe(true)
      expect(pictureHead(jpeg(4032, 3024, segment(0xe1, exif(1, little))))?.turned).toBe(false)
    }
  })

  it('that is cut short, or is no head at all, is none', () => {
    const whole = jpeg(4032, 3024, segment(0xe1, exif(6, true)))
    // The frame that names the size ends at byte 76.
    for (let n = 0; n < 76; n++) expect(pictureHead(whole.subarray(0, n)), `${n} bytes`).toBeNull()
    for (const bytes of [Buffer.alloc(0), Buffer.from('GIF89a, and more of it than that'), png(0, 10), png(1600, 1000).subarray(0, 20), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0xff, 0xe0, 0, 0])]) {
      expect(pictureHead(bytes)).toBeNull()
    }
  })
})

describe('a small picture', () => {
  afterEach(() => vi.restoreAllMocks())

  it('is made once for the same bytes, wherever they are named', async () => {
    const encode = vi.fn(async () => SMALL)
    const small = createSmallPictures({ encode })
    expect(await small.small(image(png(1600, 1000)), 336)).toEqual({ mime: 'image/jpeg', bytes: SMALL })
    expect(await small.small(image(Buffer.from(png(1600, 1000))), 336)).toEqual({ mime: 'image/jpeg', bytes: SMALL })
    expect(encode).toHaveBeenCalledOnce()
    expect(encode.mock.calls[0].slice(1)).toEqual([null, 336, 75])
  })

  it('is not to be had for another size, a light picture, a turned photo, a huge or unread one, or with no app', async () => {
    const encode = vi.fn(async () => SMALL)
    const small = createSmallPictures({ encode })
    const side = Math.ceil(Math.sqrt(SMALL_MAX_PIXELS)) + 1
    const cases: [string, Uint8Array, number][] = [
      ['a size nobody draws', png(1600, 1000), 337],
      ['light', png(1600, 1000, 20_000), 336],
      ['small already', png(300, 200), 336],
      ['over the ceiling', png(side, side), 336],
      ['turned', jpeg(4032, 3024, segment(0xe1, exif(6, true))), 336],
      ['a format the app may not read', Buffer.alloc(60_000, 3), 336]
    ]
    for (const [why, bytes, asked] of cases) expect(await small.small(image(bytes), asked), why).toBeNull()
    expect(encode).not.toHaveBeenCalled()
    expect(await createSmallPictures({ encode: null }).small(image(png(1600, 1000)), 336)).toBeNull()
  })

  it('that fails, or is no lighter, is the whole one', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const failing = createSmallPictures({ encode: async () => { throw new Error('the captured image could not be read') } })
    expect(await failing.small(image(png(1600, 1000)), 336)).toBeNull()
    expect(said).toHaveBeenCalledOnce()
    expect(await createSmallPictures({ encode: async () => Buffer.alloc(70_000) }).small(image(png(1600, 1000)), 336)).toBeNull()
  })

  it('that comes late is the whole one now and is there for the next ask; two are made at a time', async () => {
    const finish: (() => void)[] = []
    const encode = vi.fn(() => new Promise<Buffer>((resolve) => finish.push(() => resolve(SMALL))))
    const small = createSmallPictures({ encode, waitMs: 20 })
    const asks = [1, 2, 3].map((fill) => small.small(image(png(1600, 1000, 60_000, fill)), 336))
    expect(await Promise.all(asks)).toEqual([null, null, null])
    expect(encode).toHaveBeenCalledTimes(2)
    finish[0]()
    await vi.waitFor(() => expect(encode).toHaveBeenCalledTimes(3))
    finish[1]()
    finish[2]()
    await vi.waitFor(async () => expect(await small.small(image(png(1600, 1000, 60_000, 3)), 336)).not.toBeNull())
    expect(encode).toHaveBeenCalledTimes(3)
  })

  it('goes, the least recently asked first, past the ceiling', async () => {
    const encode = vi.fn(async () => Buffer.alloc(40))
    const small = createSmallPictures({ encode, keptBytes: 100 })
    const ask = (fill: number) => small.small(image(png(1600, 1000, 60_000, fill)), 336)
    for (const fill of [1, 2, 1, 3, 1]) await ask(fill) // 2 is let go for 3
    expect(encode).toHaveBeenCalledTimes(3)
    await ask(2)
    expect(encode).toHaveBeenCalledTimes(4)
  })
})

describe('GET /api/image?side=', () => {
  const cleanup: (() => void)[] = []
  afterEach(() => {
    for (const run of cleanup.splice(0)) run()
  })

  const world = async (encode: (() => Promise<Buffer>) | null) => {
    const base = mkdtempSync(path.join(tmpdir(), 'small-picture-'))
    const attachments = path.join(base, 'attachments')
    mkdirSync(attachments)
    const attached = path.join(attachments, 'shot.png')
    const elsewhere = path.join(base, 'on-the-desk.png')
    for (const file of [attached, elsewhere]) writeFileSync(file, png(1600, 1000))
    const deps = {
      pairingToken: 'pairing',
      promptImage: createPromptImageReader({ chainFiles: async () => [], attachmentsDir: attachments, thumbnail: async () => null }),
      smallPictures: createSmallPictures({ encode })
    } as unknown as MobileApiDeps
    const server = http.createServer((request, response) => {
      void handleMobileApi(request, response, new URL(request.url ?? '/', 'http://machine'), deps).then((handled) => {
        if (!handled) response.writeHead(418).end()
      })
    })
    cleanup.push(() => server.close())
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as net.AddressInfo
    const get = (file: string, more = '', headers: Record<string, string> = { authorization: 'Bearer pairing' }) =>
      fetch(`http://127.0.0.1:${port}/api/image?path=${encodeURIComponent(file)}${more}`, { headers })
    return { get, attached, elsewhere }
  }

  it('answers the small one under a tag of its own, and a held tag with nothing', async () => {
    const { get, attached } = await world(async () => SMALL)
    const small = await get(attached, '&side=336')
    expect(small.headers.get('content-type')).toBe('image/jpeg')
    expect(Buffer.from(await small.arrayBuffer())).toEqual(SMALL)
    const whole = await get(attached)
    expect(whole.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await whole.arrayBuffer())).toEqual(png(1600, 1000))
    const tag = small.headers.get('etag') ?? ''
    expect(tag).not.toBe('')
    expect(whole.headers.get('etag')).not.toBe(tag)
    const again = await get(attached, `&side=336&etag=${encodeURIComponent(tag)}`)
    expect([again.status, (await again.arrayBuffer()).byteLength]).toEqual([304, 0])
  })

  it('answers the whole one for any other size and where no app makes one, to be asked for again', async () => {
    const { get, attached } = await world(async () => SMALL)
    for (const side of ['1', '337', '-336', 'x', '']) {
      const answer = await get(attached, `&side=${side}`)
      expect((await answer.arrayBuffer()).byteLength, side).toBe(60_000)
    }
    const bare = await world(null)
    const answer = await bare.get(bare.attached, '&side=336')
    expect((await answer.arrayBuffer()).byteLength).toBe(60_000)
    expect(answer.headers.get('cache-control')).toBe('private, no-cache')
  })

  it('refuses the small one to whoever is refused the whole, and makes nothing for them', async () => {
    const encode = vi.fn(async () => SMALL)
    const { get, attached, elsewhere } = await world(encode)
    for (const [file, headers] of [[elsewhere, undefined], [attached, {}], [attached, { authorization: 'Bearer other' }]] as const) {
      const whole = await get(file, '', headers)
      const small = await get(file, '&side=336', headers)
      expect(whole.status).toBeGreaterThanOrEqual(400)
      expect([small.status, await small.text()]).toEqual([whole.status, await whole.text()])
    }
    expect(encode).not.toHaveBeenCalled()
  })
})
