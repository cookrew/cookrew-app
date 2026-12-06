// THE HIDDEN WINDOW THE LIVE VIEW IS ENCODED IN (main/cast-encoder-window.ts), with Electron faked.
//
// 2026-12-06, the installed app: the encoder window went away under the app (a build swap, or a renderer that
// died without its `closed` event) and every later check was answered by the same gone window. A window that
// reports itself destroyed gets a fresh one, once, on the next call.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const electron = vi.hoisted(() => ({ made: [] as { destroyed: boolean }[] }))

vi.mock('electron', () => {
  class BrowserWindow {
    readonly state = { destroyed: false }
    readonly webContents = {
      executeJavaScript: async (expression: string) => (expression === 'true' ? true : undefined),
      on: (_event: string, _listener: () => void) => undefined
    }
    constructor() {
      electron.made.push(this.state)
    }
    on(_event: string, _listener: () => void): this {
      return this
    }
    async loadFile(): Promise<void> {
      return undefined
    }
    isDestroyed(): boolean {
      return this.state.destroyed
    }
    destroy(): void {
      this.state.destroyed = true
    }
  }
  return {
    BrowserWindow,
    session: {
      fromPartition: () => ({ setPermissionRequestHandler: () => undefined, setPermissionCheckHandler: () => undefined })
    }
  }
})

const { ElectronEncoderWindow } = await import('../src/main/cast-encoder-window')

describe('the hidden encoder window', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'cookrew-encoder-window-'))
  afterEach(() => {
    electron.made.length = 0
    rmSync(root, { recursive: true, force: true })
  })

  it('opens once, and when it is gone without a `closed` event the next call opens a fresh one', async () => {
    const window = new ElectronEncoderWindow(path.join(root, 'cast-encoder.html'))
    const first = await window.page()
    expect(electron.made).toHaveLength(1)
    expect(await first.run<boolean>('true')).toBe(true)
    // Gone under the app, and no 'closed' was emitted: the cached window must not be handed out again.
    electron.made[0].destroyed = true
    const second = await window.page()
    expect(electron.made).toHaveLength(2)
    expect(await second.run<boolean>('true')).toBe(true)
    window.dispose()
  })
})
