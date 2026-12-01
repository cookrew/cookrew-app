// THE POSTER'S DOM, DRAWN INTO A PNG.
//
// No screenshot API reaches every surface this runs on (the Mac app, a phone's
// browser), and a library that does this is one more runtime dependency for
// a job the browser already knows: an SVG image may hold HTML in a
// <foreignObject>, and a canvas may draw that image. The poster is built for it
// (SharePoster.tsx): its stylesheet is inside it and its one picture is a data
// URL, so the serialized copy needs nothing from the page around it.

import { posterScale } from './poster-model'

export interface PosterImage {
  blob: Blob
  /** Pixels, after the scale. */
  width: number
  height: number
  scale: number
}

export class PosterTooLongError extends Error {
  constructor() {
    super('Too long for one picture. Leave a few turns out.')
    this.name = 'PosterTooLongError'
  }
}

/** The SVG that holds the poster: its own size, the serialized DOM inside. Exported for its test. */
export function posterSvg(xhtml: string, width: number, height: number): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<foreignObject x="0" y="0" width="${width}" height="${height}">${xhtml}</foreignObject></svg>`
  )
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.decoding = 'sync'
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('The picture could not be drawn.'))
    image.src = src
  })
}

function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The picture could not be encoded.'))), 'image/png')
  })
}

const nextFrame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()))

/**
 * Draw a laid-out poster node into a PNG. The node must be in the document
 * and laid out (not display:none): its size is read from layout, which an
 * ancestor's transform (the sheet's shrunk preview) does not change.
 */
export async function rasterizePoster(node: HTMLElement): Promise<PosterImage> {
  const width = Math.ceil(node.offsetWidth)
  const height = Math.ceil(node.offsetHeight)
  const scale = posterScale(width, height)
  if (scale === null) throw new PosterTooLongError()
  const xhtml = new XMLSerializer().serializeToString(node)
  const svg = posterSvg(xhtml, width, height)
  const image = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('This device has no canvas to draw the picture on.')
  // Safari may paint an SVG's inner pictures on the SECOND draw only; drawing
  // twice a frame apart costs nothing anywhere else.
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  await nextFrame()
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  const blob = await canvasBlob(canvas)
  return { blob, width: canvas.width, height: canvas.height, scale }
}
