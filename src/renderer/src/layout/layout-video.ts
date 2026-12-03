/**
 * THE ROI STREAMS OF A LAYOUT VIEW: what the list cannot hold (a cross-origin
 * frame, a canvas, a video) arrives as H.264 per node (`rvideo`, annex B, key
 * frames carry their own parameter sets) and is decoded here with WebCodecs,
 * one decoder per node, tuned for latency. Only the newest decoded frame of a
 * node is kept; the view uploads it into the scene once per display frame
 * (layout-view.ts). A chain that breaks (a seq gap, a decoder error, a chunk
 * before any key) waits for the next key frame and asks the Mac for one, at
 * most every LAYOUT_KEY_ASK_MS per node.
 */
import { CAST_CODEC } from '../../../shared/cast-video'
import type { LayoutVideo } from '../../../shared/layout-wire'
import { fromBase64 } from '../replica/replica-inflate'

export const LAYOUT_KEY_ASK_MS = 500
/** Chunks a decoder may have queued before deltas are skipped to the next key. */
const QUEUE_MAX = 3

export interface RoiFrame {
  readonly frame: VideoFrame
  readonly rect: readonly number[]
  /** performance.now() when it came out of the decoder. */
  readonly decodedAt: number
  /** When its chunk arrived on the line. */
  readonly arrivedAt: number
}

export interface LayoutVideos {
  /** One chunk off the line. */
  take(chunk: LayoutVideo): void
  /** The newest decoded frame of every node that has one since the last call; the caller closes them. */
  drain(): Map<number, RoiFrame>
  /** A new gen: every decoder goes. */
  reset(gen: number): void
  close(): void
  readonly stats: { chunks: number; frames: number; errors: number; keyAsks: number }
}

interface NodeDecoder {
  readonly decoder: VideoDecoder
  configured: boolean
  lastSeq: number
  rect: readonly number[]
  pending: Map<number, number>
}

export interface LayoutVideoOptions {
  /** The decoder made something to draw. */
  readonly onFrame: () => void
  /** Ask the Mac for a key frame of node `id`. */
  readonly askKey: (id: number) => void
  readonly now?: () => number
}

export const canDecodeVideo = (): boolean => typeof VideoDecoder !== 'undefined' && typeof EncodedVideoChunk !== 'undefined'

export function createLayoutVideos(options: LayoutVideoOptions): LayoutVideos {
  const now = options.now ?? (() => performance.now())
  let gen = -1
  const nodes = new Map<number, NodeDecoder>()
  const newest = new Map<number, RoiFrame>()
  const askedAt = new Map<number, number>()
  const stats = { chunks: 0, frames: 0, errors: 0, keyAsks: 0 }

  const askKey = (id: number): void => {
    const last = askedAt.get(id) ?? Number.NEGATIVE_INFINITY
    if (now() - last < LAYOUT_KEY_ASK_MS) return
    askedAt.set(id, now())
    stats.keyAsks += 1
    options.askKey(id)
  }

  const closeNode = (id: number): void => {
    const node = nodes.get(id)
    nodes.delete(id)
    if (node && node.decoder.state !== 'closed') node.decoder.close()
    newest.get(id)?.frame.close()
    newest.delete(id)
  }

  function make(id: number, rect: readonly number[]): NodeDecoder {
    const node: NodeDecoder = {
      configured: false,
      lastSeq: 0,
      rect,
      pending: new Map(),
      decoder: new VideoDecoder({
        output: (frame) => {
          const arrivedAt = node.pending.get(frame.timestamp) ?? now()
          node.pending.delete(frame.timestamp)
          newest.get(id)?.frame.close()
          newest.set(id, { frame, rect: node.rect, decodedAt: now(), arrivedAt })
          stats.frames += 1
          options.onFrame()
        },
        error: () => {
          stats.errors += 1
          node.configured = false
          askKey(id)
        }
      })
    }
    nodes.set(id, node)
    return node
  }

  return {
    stats,
    take(chunk) {
      if (chunk.gen !== gen) return
      stats.chunks += 1
      let node = nodes.get(chunk.id)
      if (node && node.decoder.state === 'closed') {
        nodes.delete(chunk.id)
        node = undefined
      }
      node ??= make(chunk.id, chunk.rect)
      // A gap: what follows depends on a chunk that never came.
      if (node.configured && chunk.seq !== node.lastSeq + 1 && !chunk.key) {
        node.configured = false
        askKey(chunk.id)
      }
      if (chunk.seq <= node.lastSeq) return
      node.lastSeq = chunk.seq
      if (!node.configured) {
        if (!chunk.key) {
          askKey(chunk.id)
          return
        }
        try {
          node.decoder.configure({ codec: CAST_CODEC, optimizeForLatency: true })
          node.configured = true
        } catch {
          stats.errors += 1
          return
        }
      }
      if (node.decoder.decodeQueueSize > QUEUE_MAX && !chunk.key) {
        node.configured = false
        askKey(chunk.id)
        return
      }
      const bytes = fromBase64(chunk.data)
      if (bytes === null) return
      node.rect = chunk.rect
      const timestamp = chunk.seq * 1000
      node.pending.set(timestamp, now())
      if (node.pending.size > 32) node.pending.delete(node.pending.keys().next().value as number)
      try {
        node.decoder.decode(new EncodedVideoChunk({ type: chunk.key ? 'key' : 'delta', timestamp, data: bytes }))
      } catch {
        stats.errors += 1
        node.configured = false
        askKey(chunk.id)
      }
    },
    drain() {
      const out = new Map(newest)
      newest.clear()
      return out
    },
    reset(next) {
      gen = next
      for (const id of [...nodes.keys()]) closeNode(id)
      for (const one of newest.values()) one.frame.close()
      newest.clear()
      askedAt.clear()
    },
    close() {
      this.reset(-1)
    }
  }
}
