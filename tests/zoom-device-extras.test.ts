import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { fitScale, machinesAt } from '../src/renderer/src/zoom/zoom-layout'

/**
 * The devices stop with a way to make a device (DesktopDeviceCreation · useDesktopDeviceTiles): the orders on
 * their way and the new device's tile stand in the machines' row. ZoomView placed them and sized a screen's
 * words (agentK) over the row WITH them, while the painter (use-zoom-motion.ts) framed it with layoutOf(model)
 * and no extras — so past two machines the tiles stood off the screen's right edge and the screens' words grew
 * by the two fits' ratio. One layout for all three now.
 */
const src = (p: string): string => readFileSync(new URL(`../src/renderer/src/zoom/${p}`, import.meta.url), 'utf8')

describe('the devices stop frames the row it draws', () => {
  it('passes the extra tiles to the painter, which lays out with them', () => {
    expect(src('ZoomView.tsx')).toMatch(/useZoomMotion\(frame, collect, root, pan, extraDeviceCount\)/)
    expect(src('use-zoom-motion.ts')).toMatch(/layoutOf\(layoutModel, narrow, extras\)/)
  })

  it('a row framed with its extras holds every tile; framed without, the last stands off the right edge', () => {
    const frame = { w: 452, h: 290 }
    const w = 1180
    const h = 760
    const row = machinesAt(1 + 2, frame, false) // another machine, an order on its way, the new device's tile
    const rightOf = (box: { w: number; h: number; cx: number }): number => {
      const S = fitScale(box as never, w, h)
      const last = row.at[row.at.length - 1]
      return w / 2 + S * (last.x + frame.w / 2 - box.cx)
    }
    expect(rightOf(row.box)).toBeLessThanOrEqual(w + 0.5)
    expect(rightOf(machinesAt(1, frame, false).box)).toBeGreaterThan(w)
  })
})
