import type { Duplex } from 'node:stream'
import type { ReplicaHello } from '../../shared/replica-wire'
import { decodeFrame, encodeControlFrame, encodeTextFrame, MAX_CLIENT_FRAME_BYTES, OPCODE, OVERSIZED_FRAME } from '../ws-frame'
/** Who speaks for a replica socket: the page replica's viewer, or a layout stream (layout/layout-session.ts). */
export interface ReplicaSocketViewer {
  handle(raw: unknown): void
  close(): void
}

/**
 * ONE REPLICA VIEWER'S WEBSOCKET (replica-route.ts): text frames out, the
 * phone's small JSON in, the same framing and the same hostile-size guard as
 * the live view's socket (browser-cast.ts · ClientConn).
 */

/** "Show the picture": this card has no page the replica can record. */
const PICTURE: ReplicaHello = { t: 'rhello', v: 1, gen: 0, title: '', vw: 0, vh: 0, picture: true }

export class ReplicaSocket {
  private inbound: Buffer = Buffer.alloc(0)
  private viewer: ReplicaSocketViewer | null = null
  private onLeave: (() => void) | null = null
  private ended = false

  constructor(
    private readonly socket: Duplex,
    readonly browserId: string,
    private readonly onClosed: () => void
  ) {
    socket.on('data', this.onData)
    socket.on('close', this.close)
    socket.on('error', this.close)
  }

  get closed(): boolean {
    return this.ended
  }

  /** From now on this viewer speaks for the socket; `leave` runs once when it closes. */
  serve(viewer: ReplicaSocketViewer, leave: () => void): void {
    if (this.ended) {
      viewer.close()
      leave()
      return
    }
    this.viewer = viewer
    this.onLeave = leave
  }

  send(text: string): void {
    if (this.ended) return
    try {
      this.socket.write(encodeTextFrame(text))
    } catch {
      this.close()
    }
  }

  writable(): number {
    return this.socket.writableLength
  }

  onceDrained(callback: () => void): void {
    this.socket.once('drain', callback)
  }

  picture(): void {
    this.send(JSON.stringify(PICTURE))
    this.close()
  }

  fail(message: string): void {
    this.send(JSON.stringify({ t: 'error', msg: message }))
    this.close()
  }

  close = (): void => {
    if (this.ended) return
    this.ended = true
    this.viewer?.close()
    this.viewer = null
    const leave = this.onLeave
    this.onLeave = null
    leave?.()
    try {
      this.socket.destroy()
    } catch {
      // Already gone.
    }
    this.onClosed()
  }

  private onData = (chunk: Buffer): void => {
    this.inbound = Buffer.concat([this.inbound, chunk])
    if (this.inbound.length > MAX_CLIENT_FRAME_BYTES + 16) return this.close()
    for (;;) {
      const frame = decodeFrame(this.inbound)
      if (frame === OVERSIZED_FRAME) return this.close()
      if (!frame) return
      this.inbound = frame.rest
      if (frame.opcode === OPCODE.close) return this.close()
      if (frame.opcode === OPCODE.ping) {
        this.socket.write(encodeControlFrame(OPCODE.pong, frame.payload))
        continue
      }
      if (frame.opcode !== OPCODE.text) continue
      let raw: unknown
      try {
        raw = JSON.parse(frame.payload.toString('utf8'))
      } catch {
        continue
      }
      this.viewer?.handle(raw)
    }
  }
}
