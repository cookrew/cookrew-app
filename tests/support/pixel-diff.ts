/**
 * A PIXEL DIFF OF TWO PNG SCREENSHOTS, RUN INSIDE CHROME (no native decoder needed).
 *
 * Ported from the Page Replica spike (scratchpad/replica-spike/browser-fns.mjs,
 * branch spike/page-replica). Three levels, as a percentage of all pixels:
 *
 *   exact    any channel differs at all;
 *   visible  a channel moved by more than 32/255;
 *   real     visible, and no pixel within 1 device px in the other image is
 *            within 32/255 (font antialiasing and 1 px shifts are not "real").
 *
 * Evaluate as `(${PIXEL_DIFF})(pngA, pngB)` with both as base64.
 */
export interface PixelDiff {
  readonly size: readonly [number, number, number, number]
  readonly exactPct: number
  readonly visiblePct: number
  readonly realPct: number
  readonly whiteAPct: number
  readonly whiteBPct: number
}

export const PIXEL_DIFF = `async (aB64, bB64) => {
  const load = async (b64) => {
    const bin = atob(b64); const u8 = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i)
    const bmp = await createImageBitmap(new Blob([u8], { type: 'image/png' }))
    const c = new OffscreenCanvas(bmp.width, bmp.height); const g = c.getContext('2d')
    g.drawImage(bmp, 0, 0)
    return { w: bmp.width, h: bmp.height, d: g.getImageData(0, 0, bmp.width, bmp.height).data }
  }
  const A = await load(aB64), B = await load(bB64)
  const w = Math.min(A.w, B.w), h = Math.min(A.h, B.h), T = 32
  const at = (img, x, y) => (y * img.w + x) * 4
  const delta = (p, i, q, j) => Math.max(Math.abs(p.d[i] - q.d[j]), Math.abs(p.d[i+1] - q.d[j+1]), Math.abs(p.d[i+2] - q.d[j+2]))
  const near = (p, q, x, y) => {
    const i = at(p, x, y)
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue
      if (delta(p, i, q, at(q, xx, yy)) <= T) return true
    }
    return false
  }
  const white = (img, i) => img.d[i] > 245 && img.d[i+1] > 245 && img.d[i+2] > 245
  let exact = 0, visible = 0, real = 0, whiteA = 0, whiteB = 0
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = at(A, x, y), j = at(B, x, y)
    if (white(A, i)) whiteA++
    if (white(B, j)) whiteB++
    const dd = delta(A, i, B, j)
    if (dd === 0) continue
    exact++
    if (dd <= T) continue
    visible++
    if (near(A, B, x, y) || near(B, A, x, y)) continue
    real++
  }
  const total = w * h
  return {
    size: [A.w, A.h, B.w, B.h], exactPct: 100 * exact / total, visiblePct: 100 * visible / total,
    realPct: 100 * real / total, whiteAPct: 100 * whiteA / total, whiteBPct: 100 * whiteB / total
  }
}`
