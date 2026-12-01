// A share poster leaving the app (main/poster-ipc.ts): only a real PNG with a
// plain file name crosses the bridge, and each action goes where it says.
import { describe, expect, it, vi } from 'vitest'
import { POSTER_CHANNEL, posterHandler, registerPosterIpc, safePosterName, type PosterDeps } from '../src/main/poster-ipc'
import { posterActions } from '../src/renderer/src/share/poster-deliver'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])

function deps(over: Partial<PosterDeps> = {}): PosterDeps & { written: [string, Buffer][] } {
  const written: [string, Buffer][] = []
  return {
    platform: 'darwin',
    copyPng: vi.fn(() => true),
    pickSavePath: vi.fn(async (name: string) => `/Users/ann/Downloads/${name}`),
    writeFile: vi.fn(async (path: string, data: Buffer) => {
      written.push([path, data])
    }),
    scratchPath: vi.fn(async (name: string) => `/tmp/cookrew-share/${name}`),
    shareFile: vi.fn(),
    display: (path: string) => path.replace('/Users/ann', '~'),
    written,
    ...over
  }
}

describe('poster:image', () => {
  it('refuses an unknown action and anything that is not a PNG', async () => {
    const handle = posterHandler(deps())
    expect(await handle('print', PNG, 'a.png')).toEqual({ ok: false, reason: 'bad_action' })
    expect(await handle('copy', 'not bytes', 'a.png')).toEqual({ ok: false, reason: 'bad_image' })
    expect(await handle('copy', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]), 'a.png')).toEqual({ ok: false, reason: 'bad_image' })
  })

  it('copy puts the PNG on the clipboard', async () => {
    const d = deps()
    expect(await posterHandler(d)('copy', PNG, 'a.png')).toEqual({ ok: true })
    expect(d.copyPng).toHaveBeenCalledWith(Buffer.from(PNG))
  })

  it('copy says so when the bytes decode to no picture', async () => {
    const d = deps({ copyPng: () => false })
    expect(await posterHandler(d)('copy', PNG, 'a.png')).toEqual({ ok: false, reason: 'bad_image' })
  })

  it('save writes where the person picked, and says it with ~', async () => {
    const d = deps()
    expect(await posterHandler(d)('save', PNG, 'cookrew-alma-T3.png')).toEqual({ ok: true, path: '~/Downloads/cookrew-alma-T3.png' })
    expect(d.written[0][0]).toBe('/Users/ann/Downloads/cookrew-alma-T3.png')
  })

  it('a cancelled save writes nothing', async () => {
    const d = deps({ pickSavePath: async () => null })
    expect(await posterHandler(d)('save', PNG, 'a.png')).toEqual({ ok: false, reason: 'cancelled' })
    expect(d.written).toHaveLength(0)
  })

  it('share writes a scratch file and opens the macOS menu on it', async () => {
    const d = deps()
    expect(await posterHandler(d)('share', PNG, 'a.png')).toEqual({ ok: true })
    expect(d.shareFile).toHaveBeenCalledWith('/tmp/cookrew-share/a.png')
  })

  it('share is refused where there is no system share menu', async () => {
    const d = deps({ platform: 'linux' })
    expect(await posterHandler(d)('share', PNG, 'a.png')).toEqual({ ok: false, reason: 'unsupported' })
    expect(d.shareFile).not.toHaveBeenCalled()
  })

  it('a failing write is a reason, never a throw across the bridge', async () => {
    const d = deps({ writeFile: async () => Promise.reject(new Error('disk full')) })
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await posterHandler(d)('save', PNG, 'a.png')).toEqual({ ok: false, reason: 'failed' })
    spy.mockRestore()
  })

  it('registers one channel', () => {
    const register = vi.fn()
    registerPosterIpc(register, deps())
    expect(register).toHaveBeenCalledTimes(1)
    expect(register.mock.calls[0][0]).toBe(POSTER_CHANNEL)
  })
})

describe('safePosterName', () => {
  it('keeps a plain name and forces .png', () => {
    expect(safePosterName('cookrew-alma-T3.png')).toBe('cookrew-alma-T3.png')
    expect(safePosterName('picture')).toBe('picture.png')
  })
  it('drops folders, hidden-file dots and odd characters', () => {
    expect(safePosterName('../../.ssh/authorized_keys')).toBe('authorized_keys.png')
    expect(safePosterName('..\\evil.png')).toBe('evil.png')
    expect(safePosterName('.hidden')).toBe('hidden.png')
    expect(safePosterName('a b;c.png')).toBe('a-b-c.png')
    expect(safePosterName(42)).toBe('cookrew-share.png')
  })
})

describe('posterActions', () => {
  it('a Mac copies first, then shares, then saves', () => {
    expect(posterActions({ bridge: true, mac: true, webShare: false, webClipboard: true })).toEqual(['copy', 'share', 'save'])
  })
  it('a PC with no share menu copies and saves', () => {
    expect(posterActions({ bridge: true, mac: false, webShare: true, webClipboard: true })).toEqual(['copy', 'save'])
  })
  it('a phone shares first: the share sheet is how it reaches WeChat', () => {
    expect(posterActions({ bridge: false, mac: false, webShare: true, webClipboard: true })).toEqual(['share', 'copy', 'save'])
  })
  it('a browser with nothing else can still save', () => {
    expect(posterActions({ bridge: false, mac: false, webShare: false, webClipboard: false })).toEqual(['save'])
  })
})
