import { describe, expect, it, vi } from 'vitest'
import { createShellFrameEncoder, shellFrameEncoderFor } from '../src/main/shell-image'

// Under the MyGo app cookrewd's nativeImage reads every picture as empty, so
// every remote screen said "the captured image could not be read". Its frames
// are fitted by the native app instead (native/core/shell/image.go).
describe('a frame fitted by the native app', () => {
  it('asks $shell:image with the bytes, the crop and the long side, and answers its JPEG', async () => {
    const ask = vi.fn(async () => ({ jpeg: new Uint8Array([0xff, 0xd8, 1, 2]), width: 10, height: 5 }))
    const encode = createShellFrameEncoder(ask)
    const out = await encode(Buffer.from([1, 2, 3]), { x: 0.25, y: 0, width: 0.5, height: 1 }, 1920)
    expect([...out]).toEqual([0xff, 0xd8, 1, 2])
    expect(ask).toHaveBeenCalledTimes(1)
    const [channel, args] = ask.mock.calls[0] as unknown as [string, [Record<string, unknown>]]
    expect(channel).toBe('$shell:image')
    expect(args[0]).toMatchObject({ op: 'jpeg', maxSide: 1920, crop: { x: 0.25, y: 0, width: 0.5, height: 1 } })
    expect(args[0].bytes).toBeInstanceOf(Uint8Array)
    expect([...(args[0].bytes as Uint8Array)]).toEqual([1, 2, 3])
  })

  it('sends no crop when the whole picture is wanted', async () => {
    const ask = vi.fn(async () => ({ jpeg: new Uint8Array([1]) }))
    await createShellFrameEncoder(ask)(Buffer.from([9]), null, 1280)
    const [, args] = ask.mock.calls[0] as unknown as [string, [Record<string, unknown>]]
    expect(args[0]).not.toHaveProperty('crop')
  })

  it('says the picture could not be read when the app answers nothing', async () => {
    const encode = createShellFrameEncoder(async () => ({ jpeg: new Uint8Array() }))
    await expect(encode(Buffer.from([1]), null, 100)).rejects.toThrow('the captured image could not be read')
  })

  it('is the encoder only under the native shell', () => {
    expect(shellFrameEncoderFor({})).toBeNull()
    expect(shellFrameEncoderFor({ nativeShell: false, shellAsk: () => undefined })).toBeNull()
    expect(shellFrameEncoderFor({ nativeShell: true, shellAsk: () => undefined })).toBeTypeOf('function')
  })
})
