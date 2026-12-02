import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import react from '@vitejs/plugin-react'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { connectPage, findChrome, launchChrome, serveBuild, type CdpPage } from '../scripts/perf-dom-probe.mjs'

const chrome = findChrome()
const picker = '[role="dialog"][aria-label="Remote desktop"]'
const unlock = '[role="dialog"][aria-label="Unlock this Mac"]'
const password = `${unlock} [aria-label="Mac password"]:enabled`
const screen = `${picker} .sp-tile`
const entireScreen = `${picker} [role="tab"]:last-child`
const stageTitle = '.cr-stage-view[data-why="item"] .zv-fv-who b'

async function waitFor(page: CdpPage, expression: string): Promise<void> {
  await expect.poll(() => page.evaluate<boolean>(`Boolean(${expression})`), { timeout: 12_000 }).toBe(true)
}

async function escape(page: CdpPage): Promise<void> {
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
}

async function click(page: CdpPage, selector: string): Promise<void> {
  const query = `document.querySelector(${JSON.stringify(selector)})`
  await waitFor(page, query)
  const point = await page.evaluate<{ x: number; y: number }>(`(() => {
    const box = ${query}.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  })()`)
  await page.send('Input.dispatchMouseEvent', { ...point, type: 'mousePressed', button: 'left', clickCount: 1 })
  await page.send('Input.dispatchMouseEvent', { ...point, type: 'mouseReleased', button: 'left', clickCount: 1 })
}

// Polled as long as waitFor polls (12 s, not expect.poll's 1 s): a loaded CI Mac can take
// over a second to draw the stage after the click (dev CI, 2026-12-03: null at 1 s, twice).
function selectedTitle(page: CdpPage): Promise<string | null> {
  return page.evaluate(`document.querySelector(${JSON.stringify(stageTitle)})?.textContent ?? null`)
}

describe.skipIf(!chrome)('remote desktop in the browser', () => {
  let out: string
  let served: Awaited<ReturnType<typeof serveBuild>>
  let browser: Awaited<ReturnType<typeof launchChrome>>

  beforeAll(async () => {
    out = mkdtempSync(path.join(tmpdir(), 'cookrew-remote-desktop-'))
    await build({ root: path.join(__dirname, 'support/fixtures/remote-desktop'), configFile: false, logLevel: 'error', plugins: [react()], build: { outDir: out } })
    served = await serveBuild(out, null, { remote: false })
    browser = await launchChrome({ width: 800, height: 870, chrome })
  }, 120_000)

  afterAll(async () => {
    await browser?.kill()
    served?.close()
    if (out) rmSync(out, { recursive: true, force: true })
  })

  async function openDesktop(page: CdpPage, query = ''): Promise<void> {
    await page.send('Page.navigate', { url: `http://127.0.0.1:${served.port}/index.html${query}` })
    await click(page, 'button[aria-label="Remote desktop"]')
  }

  it('lets the user choose a window when there is only one screen', async () => {
    const page = await connectPage(browser.port)
    try {
      await openDesktop(page)
      await click(page, `${picker} [role="tab"]:first-child`)
      await waitFor(page, `document.querySelector('${screen}')?.textContent.includes('Release notes')`)
      expect(await page.evaluate<number>('window.remoteDesktopPicks()')).toBe(0)
      await click(page, screen)
      await expect.poll(() => selectedTitle(page), { timeout: 12_000 }).toBe('Safari — Release notes')
    } finally {
      page.close()
    }
  }, 30_000)

  it('offers a phone-shaped screen only when advertised, and sends the chosen window and viewport', async () => {
    const page = await connectPage(browser.port)
    try {
      await openDesktop(page, '?phone-screen')
      await click(page, `${picker} [role="tab"]:last-child`)
      await waitFor(page, `document.querySelector('${picker} [aria-selected="true"]')?.textContent === 'Phone screen'`)
      expect(await page.evaluate<number>('window.remoteDesktopPicks()')).toBe(0)
      await click(page, screen)
      expect(await page.evaluate('window.remoteDesktopLastPick()')).toEqual({
        source: 'window:101',
        phoneScreen: await page.evaluate('({width: innerWidth, height: innerHeight, dpr: devicePixelRatio})')
      })
      await expect.poll(() => selectedTitle(page), { timeout: 12_000 }).toBe('Safari — Release notes')
    } finally {
      page.close()
    }
  }, 30_000)

  it('focuses the topmost password field, then opens the chosen screen after unlock', async () => {
    const page = await connectPage(browser.port)
    try {
      await openDesktop(page, '?locked')
      await waitFor(page, `document.querySelector('${password}')`)
      expect(await page.evaluate(`(() => {
        const input = document.querySelector('${password}');
        const { x, y, width, height } = input.getBoundingClientRect();
        return document.elementFromPoint(x + width / 2, y + height / 2) === input;
      })()`)).toBe(true)
      expect(await page.evaluate('document.activeElement?.getAttribute("aria-label")')).toBe('Mac password')
      await escape(page)
      await waitFor(page, `!document.querySelector('${unlock}') && document.querySelector('${picker}')`)
      await click(page, `${picker} .rp-primary`)
      await waitFor(page, `document.activeElement?.matches('${password}')`)
      await page.send('Input.insertText', { text: 'fixture-password' })
      await click(page, `${unlock} .rp-primary:enabled`)
      await waitFor(page, `!document.querySelector('${unlock}')`)
      await click(page, entireScreen)
      await waitFor(page, `document.querySelector('${screen}')?.textContent.includes('Main display')`)
      expect(await page.evaluate<number>('window.remoteDesktopPicks()')).toBe(0)
      await click(page, screen)
      await expect.poll(() => selectedTitle(page), { timeout: 12_000 }).toBe('Main display')
    } finally {
      page.close()
    }
  }, 30_000)

  it('keeps the unlock sheet and the picker up through Escape while the password is in flight', async () => {
    const page = await connectPage(browser.port)
    try {
      await openDesktop(page, '?locked&hold')
      await waitFor(page, `document.activeElement?.matches('${password}')`)
      await page.send('Input.insertText', { text: 'fixture-password' })
      await click(page, `${unlock} .rp-primary:enabled`)
      await waitFor(page, `document.querySelector('${unlock} .rp-primary:disabled')`)
      await escape(page)
      await escape(page)
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(await page.evaluate(`Boolean(document.querySelector('dialog:modal[aria-label="Unlock this Mac"]') && document.querySelector('${picker}'))`)).toBe(true)
      await page.evaluate('window.releaseUnlock()')
      await waitFor(page, `!document.querySelector('${unlock}')`)
      await click(page, entireScreen)
      await waitFor(page, `document.querySelector('${screen}')?.textContent.includes('Main display')`)
    } finally {
      page.close()
    }
  }, 30_000)
})
