import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(__dirname, '..')
const publicDir = path.join(root, 'src/renderer/public')
const index = readFileSync(path.join(root, 'src/renderer/index.html'), 'utf8')
const consolePage = readFileSync(path.join(root, 'src/renderer/console.html'), 'utf8')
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

describe('gulpill app marks', () => {
  it.each([index, consolePage])('names the product and its web launcher assets', (page) => {
    expect(page).toContain('<title>gulpill 咕噜皮</title>')
    expect(page).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml" />')
    expect(page).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />')
    expect(page).toContain('<meta name="theme-color" content="#FFF9F1" />')
  })

  it('preserves the original vector colors and shapes across the renderers', () => {
    const svg = readFileSync(path.join(publicDir, 'favicon.svg'), 'utf8')
    for (const fill of ['#FFF9F1', '#786EF5', '#FF8564']) expect(svg).toContain(`fill="${fill}"`)
    expect(svg).toContain('aria-label="gulpill 咕噜皮"')
    expect(svg).not.toContain('<image')
    for (const name of ['symbol', 'horizontal', 'logo']) {
      expect(readFileSync(path.join(root, `native/app/brand/${name}.svg`)))
        .toEqual(readFileSync(path.join(root, `src/renderer/src/brand/${name}.svg`)))
    }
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

  it('preserves the relative manifest addresses and the existing session requirement', () => {
    expect(manifest.name).toBe('gulpill 咕噜皮')
    expect(manifest.display).toBe('fullscreen')
    expect(manifest.theme_color).toBe('#FFF9F1')
    expect(manifest.background_color).toBe('#FFF9F1')
    const at = 'https://cookrew.dev/relay/@me/desktop/abc/manifest.webmanifest'
    for (const relative of [manifest.start_url, manifest.scope, ...manifest.icons.map((icon) => icon.src)]) {
      expect(new URL(relative, at).href).toMatch(/^https:\/\/cookrew\.dev\/relay\/@me\/desktop\/abc\//)
    }
    expect(index).toContain('<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials" />')
  })
})
