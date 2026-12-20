import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// The web pages' marks: resources/console-public, which scripts/console-wasm.mjs copies into the
// console and the Mac's own page (the React renderer's pages that also named them are gone).
const root = path.resolve(__dirname, '..')
const publicDir = path.join(root, 'resources/console-public')
const manifest = JSON.parse(readFileSync(path.join(publicDir, 'manifest.webmanifest'), 'utf8')) as {
  name: string; display: string; theme_color: string; background_color: string; start_url: string; scope: string
  icons: Array<{ src: string; sizes: string; purpose: string }>
}

/** Width, height and color type out of the PNG's IHDR. */
function pngInfo(file: string): { size: string; color: number } {
  const buf = readFileSync(file)
  expect(buf.subarray(1, 4).toString('ascii'), file).toBe('PNG')
  return { size: `${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`, color: buf[25] }
}

describe('Cookrew app marks', () => {
  it('the web build links the icons and the manifest it copies', () => {
    const build = readFileSync(path.join(root, 'scripts/console-wasm.mjs'), 'utf8')
    expect(build).toContain("'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'")
    expect(build).toContain('<link rel="manifest" href="/manifest.webmanifest" />')
  })

  it('preserves the original vector colors and shapes', () => {
    const svg = readFileSync(path.join(publicDir, 'favicon.svg'), 'utf8')
    for (const fill of ['#FFF9F1', '#786EF5', '#FF8564']) expect(svg).toContain(`fill="${fill}"`)
    expect(svg).toContain('aria-label="Cookrew"')
    expect(svg).not.toContain('<image')
    expect(readFileSync(path.join(root, 'native/resources/icon.png'))).toEqual(readFileSync(path.join(root, 'resources/icon.png')))
  })

  it('ships each requested size, with opaque tiles for the iOS, watch and maskable slots', () => {
    expect(pngInfo(path.join(publicDir, 'apple-touch-icon.png'))).toEqual({ size: '180x180', color: 2 })
    expect(pngInfo(path.join(root, 'watch/App/Assets.xcassets/AppIcon.appiconset/icon-1024.png'))).toEqual({ size: '1024x1024', color: 2 })
    expect(manifest.icons.find((icon) => icon.purpose === 'maskable')?.src).toBe('icon-maskable-512.png')
    expect(pngInfo(path.join(publicDir, 'icon-maskable-512.png'))).toEqual({ size: '512x512', color: 2 })
    for (const icon of manifest.icons) {
      const file = path.join(publicDir, icon.src)
      expect(existsSync(file), icon.src).toBe(true)
      expect(pngInfo(file).size).toBe(icon.sizes)
    }
    expect(readFileSync(path.join(root, 'resources/icon.icns')).subarray(0, 4).toString('ascii')).toBe('icns')
  })

  it('preserves the relative manifest addresses', () => {
    expect(manifest.name).toBe('Cookrew')
    expect(manifest.display).toBe('fullscreen')
    expect(manifest.theme_color).toBe('#FFF9F1')
    expect(manifest.background_color).toBe('#FFF9F1')
    const at = 'https://cookrew.dev/relay/@me/desktop/abc/manifest.webmanifest'
    for (const relative of [manifest.start_url, manifest.scope, ...manifest.icons.map((icon) => icon.src)]) {
      expect(new URL(relative, at).href).toMatch(/^https:\/\/cookrew\.dev\/relay\/@me\/desktop\/abc\//)
    }
  })
})
