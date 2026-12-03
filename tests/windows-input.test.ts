// A PC'S HAND UNDER THE MYGO APP (main/windows-input.ts): the gesture goes to the app
// as the vocabulary has it, with the display and the frame it is a ratio of; text in
// pieces Stop can cut; the app's refusals as the viewer's sentences; one gesture at a
// time; and no hand at all outside cookrewd under the native shell on Windows.
import { describe, expect, it, vi } from 'vitest'
import { createWindowsHand, typePieces, windowsHandFor } from '../src/main/windows-input'
import { WINDOWS_NO_HAND } from '../src/shared/remote-access'

const frame = { width: 1280, height: 720 }
const answered = () => vi.fn(async (_channel: string, _args: readonly unknown[]): Promise<unknown> => ({ ok: true }))
const textOf = (args: readonly unknown[]): string => String((args[0] as { gesture: { params: { text: string } } }).gesture.params.text)

describe("a PC's hand", () => {
  it('hands the app the gesture, the display and the frame its point is a ratio of', async () => {
    const ask = answered()
    const hand = createWindowsHand({ ask })
    await hand.send('65537', frame, { method: 'input.tap', params: { x: 10, y: 20 } })
    expect(ask).toHaveBeenCalledWith('$shell:input', [
      { op: 'gesture', display: '65537', frame: { width: 1280, height: 720 }, gesture: { method: 'input.tap', params: { x: 10, y: 20 } } }
    ])
    // The app is the hand: there is no tool or grant to be missing.
    expect(hand.refusal()).toBeNull()
  })

  it('types a long paste in pieces, and Stop cuts it between them', async () => {
    const asked: string[] = []
    const ask = vi.fn(async (_channel: string, args: readonly unknown[]) => {
      asked.push(textOf(args))
      return { ok: true }
    })
    const hand = createWindowsHand({ ask })
    const text = '字'.repeat(900)
    await hand.send('1', frame, { method: 'input.paste', params: { text } })
    expect(asked.map((piece) => Array.from(piece).length)).toEqual([400, 400, 100])
    expect(asked.join('')).toBe(text)
    asked.length = 0
    let looks = 0
    const stopped = (): string | null => (looks++ === 1 ? 'Stopped at the PC: someone there ended this session.' : null)
    await expect(hand.send('1', frame, { method: 'input.type', params: { text } }, stopped)).rejects.toThrow('Stopped at the PC')
    expect(asked).toHaveLength(1)
  })

  it('never ends a piece in half a character', () => {
    expect(typePieces(`${'a'.repeat(399)}😀b`)).toEqual([`${'a'.repeat(399)}😀`, 'b'])
    expect(typePieces('')).toEqual([])
  })

  it('refuses text too long to type before it asks anything', async () => {
    const ask = answered()
    await expect(createWindowsHand({ ask }).send('1', frame, { method: 'input.type', params: { text: 'x'.repeat(4001) } })).rejects.toThrow('at most 4000 go at once')
    expect(ask).not.toHaveBeenCalled()
  })

  it("says what the app said, and what an app that is not there means", async () => {
    const elevated = 'That window runs as administrator, so Windows does not let Cookrew click or type into it.'
    const refused = createWindowsHand({ ask: async () => Promise.reject(new Error(elevated)) })
    await expect(refused.send('1', frame, { method: 'input.key', params: { name: 'return' } })).rejects.toThrow(elevated)
    for (const gone of ['$shell:input: the app is not there to answer', 'the owner did not answer $shell:input within 10000 ms', '$shell:input: this owner answers no asks']) {
      const hand = createWindowsHand({ ask: async () => Promise.reject(new Error(gone)) })
      await expect(hand.send('1', frame, { method: 'input.tap', params: { x: 1, y: 1 } })).rejects.toThrow(WINDOWS_NO_HAND)
    }
  })

  it('does one gesture at a time across every card, and a refused one does not hold the next', async () => {
    const order: string[] = []
    let begin: () => void = () => undefined
    const begun = new Promise<void>((resolve) => {
      begin = resolve
    })
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const ask = vi.fn(async (_channel: string, args: readonly unknown[]) => {
      const method = (args[0] as { gesture: { method: string } }).gesture.method
      order.push(`start ${method}`)
      if (method === 'input.swipe') {
        begin()
        await held
        throw new Error('That window runs as administrator')
      }
      order.push(`end ${method}`)
      return { ok: true }
    })
    const hand = createWindowsHand({ ask })
    const swipe = hand.send('1', frame, { method: 'input.swipe', params: { x1: 0, y1: 0, x2: 9, y2: 9, seconds: 0.2 } })
    const tap = hand.send('1', frame, { method: 'input.tap', params: { x: 5, y: 5 } })
    await begun
    expect(order).toEqual(['start input.swipe'])
    release()
    await expect(swipe).rejects.toThrow('administrator')
    await tap
    expect(order).toEqual(['start input.swipe', 'start input.tap', 'end input.tap'])
  })

  it("asks the app whether the user's desktop is the one taking input", async () => {
    const ask = vi.fn(async () => ({ locked: true, desktop: 'Winlogon' }))
    await expect(createWindowsHand({ ask }).session()).resolves.toEqual({ locked: true })
    expect(ask).toHaveBeenCalledWith('$shell:input', [{ op: 'state' }])
    await expect(createWindowsHand({ ask: async () => ({ locked: false, desktop: 'Default' }) }).session()).resolves.toEqual({ locked: false })
  })
})

describe('who has a hand', () => {
  const shellApp = (over: Record<string, unknown> = {}) => ({ nativeShell: true, shellAsk: vi.fn(async () => ({ locked: false })), ...over })

  it('only cookrewd under the MyGo app, on Windows', async () => {
    expect(windowsHandFor('darwin', shellApp())).toBeNull()
    expect(windowsHandFor('linux', shellApp())).toBeNull()
    // Electron's own app has neither: the Electron build of Windows keeps having no remote desktop.
    expect(windowsHandFor('win32', {})).toBeNull()
    expect(windowsHandFor('win32', shellApp({ nativeShell: false }))).toBeNull()
    expect(windowsHandFor('win32', shellApp({ shellAsk: undefined }))).toBeNull()
    const app = shellApp()
    const hand = windowsHandFor('win32', app)
    expect(hand).not.toBeNull()
    await hand?.session()
    expect(app.shellAsk).toHaveBeenCalledWith('$shell:input', [{ op: 'state' }])
  })
})
