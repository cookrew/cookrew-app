/**
 * THE LAYOUT VIEW'S WEBGL 2 RENDERER (ported from the layout spike's viewer/gl.js).
 *
 * The list's entries become instanced quads (layout-instances.ts), kept per
 * entry object: a delta that leaves an entry alone reuses its instances, so
 * only what changed is laid out again. Scrolling changes only the per-group
 * offset uniforms (page, fixed at the list's own scroll, each sticky clamped,
 * and group 31 for the element a finger drags); a delta redraws a scissored
 * damage rect. One context for the whole session: a list of a new document
 * clears the textures it no longer needs, never the context.
 */
import type { LayoutList, LayoutOp } from '../../../shared/layout-list'
import { entryInstances, type Instance, type InstanceSources } from './layout-instances'
import { gradientPainter, imagePlacements, rgba } from './layout-paint'
import { createProgram, STRIDE } from './layout-shaders'
import { createAtlas, createTextSystem, type Atlas, type AtlasPage, type TextSystem } from './layout-text'

export interface Decoded {
  readonly src: TexImageSource
  readonly w: number
  readonly h: number
  /** An svg: rasterized at the size it is drawn, not uploaded as is. */
  readonly vector: boolean
}

export interface LayoutResources {
  readonly images: ReadonlyMap<number, Decoded | null>
  readonly svgs: ReadonlyMap<string, Decoded | null>
}

export interface RendererStats {
  instances: number
  batches: number
  reused: number
  textureBytes: number
  buildMs: number
}

export interface LayoutRenderer {
  readonly stats: RendererStats
  /** `newDocument`: the list is another gen's, whose image ids start over. */
  setList(list: LayoutList, resources: LayoutResources, newDocument?: boolean): void
  rebuild(): void
  /** Entries drawn shifted by dx (a finger's drag, predicted); null ends it. True when a rebuild is needed. */
  setPredicted(nids: ReadonlySet<number> | null, dx?: number): boolean
  /** The newest picture of an ROI node; true when the scene must be rebuilt (a new region, or it moved). */
  setVideoFrame(nid: number, frame: TexImageSource, rect: readonly number[]): boolean
  /** Draw at scrollY; damage is a viewport CSS rect to redraw alone. */
  draw(scrollY: number, damage?: readonly number[]): void
  /** Wait for the GPU (a 1-pixel read): tests and benchmarks only. */
  sync(): void
  /** The textures and buffers let go; the context itself stays with its canvas. */
  dispose(): void
}

interface Batch {
  tex: string | null
  start: number
  count: number
}

interface Texture {
  readonly tex: WebGLTexture
  readonly bytes: number
}

const MAX_SIDE = 4096

export function createLayoutRenderer(canvas: HTMLCanvasElement, scale: number): LayoutRenderer {
  const context = canvas.getContext('webgl2', { premultipliedAlpha: true, antialias: false, alpha: false, preserveDrawingBuffer: true })
  if (!context) throw new Error('no WebGL 2')
  const gl: WebGL2RenderingContext = context
  const program = createProgram(gl)
  const vao = gl.createVertexArray()
  gl.bindVertexArray(vao)
  const buffer = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  for (let i = 0; i < 9; i += 1) {
    gl.enableVertexAttribArray(i)
    gl.vertexAttribDivisor(i, 1)
  }
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
  const white = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, white)
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]))

  const text: TextSystem = createTextSystem(scale)
  const atlas: Atlas = createAtlas(scale)
  const atlasTex = new Map<number, WebGLTexture>()
  const textures = new Map<string, Texture>()
  const stats: RendererStats = { instances: 0, batches: 0, reused: 0, textureBytes: 0, buildMs: 0 }
  let batches: Batch[] = []
  let list: LayoutList | null = null
  let resources: LayoutResources = { images: new Map(), svgs: new Map() }
  let cache = new WeakMap<object, Instance[]>()
  let atlasEpoch = 0
  const videos = new Map<number, { key: string; rect: readonly number[] }>()
  let predicted: { nids: ReadonlySet<number>; dx: number } | null = null

  const setParams = (mip: boolean): void => {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  }

  function makeTexture(key: string, source: TexImageSource, w: number, h: number, mip = false): string {
    if (textures.has(key)) return key
    const tex = gl.createTexture()
    if (!tex) throw new Error('WebGL made no texture')
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
    // Photos are usually drawn smaller than their pixels: mipmaps stand in for Chrome's high-quality downscale.
    if (mip) gl.generateMipmap(gl.TEXTURE_2D)
    setParams(mip)
    const bytes = Math.round(Math.max(1, w) * Math.max(1, h) * 4 * (mip ? 4 / 3 : 1))
    textures.set(key, { tex, bytes })
    stats.textureBytes += bytes
    return key
  }

  function raster(w: number, h: number, draw: (ctx: OffscreenCanvasRenderingContext2D, cw: number, ch: number) => void): OffscreenCanvas {
    const c = new OffscreenCanvas(Math.max(1, Math.min(MAX_SIDE, Math.ceil(w))), Math.max(1, Math.min(MAX_SIDE, Math.ceil(h))))
    const ctx = c.getContext('2d')
    if (ctx) draw(ctx, c.width, c.height)
    return c
  }

  function uploadAtlas(page: AtlasPage): void {
    let tex = atlasTex.get(page.id)
    if (!tex) {
      tex = gl.createTexture() ?? undefined
      if (!tex) return
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, page.canvas)
      setParams(false)
      atlasTex.set(page.id, tex)
      textures.set(`atlas${page.id}`, { tex, bytes: atlas.size * atlas.size * 4 })
    } else if (page.dirtyY1 > page.dirtyY0) {
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, page.dirtyY0)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, page.dirtyY0, atlas.size, page.dirtyY1 - page.dirtyY0, gl.RGBA, gl.UNSIGNED_BYTE, page.canvas)
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0)
    }
    page.dirtyY0 = atlas.size
    page.dirtyY1 = 0
  }

  const sources = (current: LayoutList): InstanceSources => ({
    scale,
    fit: true,
    fonts: current.fonts,
    text,
    atlas,
    gradient: (op: LayoutOp) => {
      const w = op[3] as number
      const h = op[4] as number
      const css = typeof op[5] === 'string' ? op[5] : ''
      const key = `g|${css}|${w}x${h}`
      if (textures.has(key)) return key
      const s = Math.min(scale, 1.5)
      const painter = gradientPainter(css, w, h)
      const c = raster(w * s, h * s, (ctx, cw, ch) => {
        if (!painter) {
          ctx.fillStyle = '#ccc'
          ctx.fillRect(0, 0, cw, ch)
          return
        }
        ctx.scale(cw / Math.max(w, 1e-6), ch / Math.max(h, 1e-6))
        ctx.fillStyle = painter(ctx, 0, 0)
        ctx.fillRect(0, 0, w, h)
      })
      return makeTexture(key, c, c.width, c.height)
    },
    image: (id, op) => {
      const im = resources.images.get(id)
      if (!im) return null
      if (!im.vector) return { key: makeTexture(`i|${id}`, im.src, im.w, im.h, true), w: im.w, h: im.h }
      const first = imagePlacements(op, im.w, im.h)[0]
      if (!first) return { key: makeTexture(`i|${id}`, im.src, im.w, im.h), w: im.w, h: im.h }
      const pw = Math.min(2048, (first.dw / first.sw) * im.w * scale)
      const ph = Math.min(2048, (first.dh / first.sh) * im.h * scale)
      const key = `i|${id}|${Math.round(pw)}x${Math.round(ph)}`
      if (!textures.has(key)) makeTexture(key, raster(pw, ph, (ctx, cw, ch) => ctx.drawImage(im.src as CanvasImageSource, 0, 0, cw, ch)), pw, ph)
      return { key, w: im.w, h: im.h }
    },
    svg: (markup, w, h) => {
      const im = resources.svgs.get(markup)
      if (!im) return null
      const key = `s|${markup.length}|${hash(markup)}|${w}x${h}`
      if (!textures.has(key)) makeTexture(key, raster(w * scale, h * scale, (ctx, cw, ch) => ctx.drawImage(im.src as CanvasImageSource, 0, 0, cw, ch)), w * scale, h * scale)
      return key
    },
    video: (nid) => videos.get(nid) ?? null
  })

  function build(): void {
    if (!list) return
    const t0 = performance.now()
    if (atlas.epoch() !== atlasEpoch) {
      atlasEpoch = atlas.epoch()
      cache = new WeakMap()
    }
    const src = sources(list)
    const chunks: Float32Array[] = []
    batches = []
    let current: Batch | null = null
    let reused = 0
    const emit = (tex: string | null, values: Float32Array): void => {
      if (!current || (tex !== null && current.tex !== null && current.tex !== tex)) {
        current = { tex, start: chunks.length, count: 0 }
        batches.push(current)
      }
      if (tex !== null && current.tex === null) current.tex = tex
      chunks.push(values)
      current.count += 1
    }
    for (const entry of list.e) {
      const moved = predicted !== null && predicted.nids.has(entry.n)
      const hit = moved ? undefined : cache.get(entry)
      if (hit) {
        for (const [tex, values] of hit) emit(tex, values)
        reused += 1
        continue
      }
      const group = moved ? 31 : Math.min(entry.g ?? 0, 31)
      const made = entryInstances(entry, group, src)
      if (!made.incomplete && !moved) cache.set(entry, made.instances)
      for (const [tex, values] of made.instances) emit(tex, values)
    }
    const data = new Float32Array(chunks.length * STRIDE)
    chunks.forEach((values, i) => data.set(values, i * STRIDE))
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW)
    for (const page of atlas.pages) uploadAtlas(page)
    stats.instances = chunks.length
    stats.batches = batches.length
    stats.reused = reused
    stats.buildMs = performance.now() - t0
  }

  function offsets(scrollY: number): Float32Array {
    const sy = Math.round(scrollY * scale) / scale
    const off = new Float32Array(64)
    off[1] = -sy
    off[3] = -(list?.sy ?? 0)
    if (predicted) {
      off[62] = predicted.dx
      off[63] = -sy
    }
    ;(list?.stick ?? []).forEach(([y0, h, top, limit], i) => {
      const g = 2 + i
      if (g > 30) return
      const shift = Math.max(0, Math.min(sy + top - y0, limit - (y0 + h)))
      off[g * 2 + 1] = -sy + shift
    })
    return off
  }

  function draw(scrollY: number, damage?: readonly number[]): void {
    if (!list) return
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.uniform2f(program.uView, canvas.width, canvas.height)
    gl.uniform1f(program.uScale, scale)
    gl.uniform2fv(program.uOff, offsets(scrollY))
    gl.uniform1i(program.uTex, 0)
    if (damage) {
      gl.enable(gl.SCISSOR_TEST)
      const [dx, dy, dw, dh] = damage.map((v) => v * scale)
      gl.scissor(Math.floor(dx), Math.floor(canvas.height - dy - dh), Math.ceil(dw) + 1, Math.ceil(dh) + 1)
    }
    const bg = rgba(list.bg || '#ffffff')
    gl.clearColor(bg[0], bg[1], bg[2], 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.activeTexture(gl.TEXTURE0)
    for (const b of batches) {
      const base = b.start * STRIDE * 4
      for (let i = 0; i < 9; i += 1) gl.vertexAttribPointer(i, 4, gl.FLOAT, false, STRIDE * 4, base + i * 16)
      gl.bindTexture(gl.TEXTURE_2D, b.tex ? textures.get(b.tex)?.tex ?? white : white)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, b.count)
    }
    if (damage) gl.disable(gl.SCISSOR_TEST)
  }

  /** A new document: image, svg and gradient textures of the last one go (bounded GPU memory). */
  function dropDocumentTextures(): void {
    for (const [key, value] of [...textures]) {
      if (key.startsWith('atlas')) continue
      gl.deleteTexture(value.tex)
      stats.textureBytes -= value.bytes
      textures.delete(key)
    }
    videos.clear()
    cache = new WeakMap()
  }

  return {
    stats,
    setList(next, res, newDocument = false) {
      // Image ids mean something only inside one gen: a new one must never draw the last one's pictures.
      if (newDocument) dropDocumentTextures()
      list = next
      resources = res
      build()
    },
    rebuild: build,
    setPredicted(nids, dx = 0) {
      if (nids && predicted && predicted.nids === nids) {
        predicted.dx = dx
        return false
      }
      predicted = nids ? { nids, dx } : null
      return true
    },
    setVideoFrame(nid, frame, rect) {
      let video = videos.get(nid)
      const fresh = !video
      if (!video) {
        const tex = gl.createTexture()
        if (!tex) return false
        gl.bindTexture(gl.TEXTURE_2D, tex)
        setParams(false)
        video = { key: `v|${nid}`, rect }
        videos.set(nid, video)
        textures.set(video.key, { tex, bytes: 0 })
      }
      const entry = textures.get(video.key)
      if (!entry) return false
      gl.bindTexture(gl.TEXTURE_2D, entry.tex)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame)
      const moved = video.rect.some((x, i) => Math.abs(x - (rect[i] ?? 0)) > 0.01)
      if (moved) videos.set(nid, { key: video.key, rect })
      return fresh || moved
    },
    draw,
    sync() {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
    },
    dispose() {
      for (const value of textures.values()) gl.deleteTexture(value.tex)
      textures.clear()
      atlasTex.clear()
      videos.clear()
      gl.deleteBuffer(buffer)
      gl.deleteVertexArray(vao)
      gl.deleteTexture(white)
      gl.deleteProgram(program.program)
      list = null
    }
  }
}

function hash(text: string): string {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return (h >>> 0).toString(36)
}
