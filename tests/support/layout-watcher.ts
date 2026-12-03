/**
 * A PLAIN WATCHER ON A CARD'S LAYOUT STREAM (real-Chrome suites): a WebSocket on
 * the real route that keeps every text frame the Mac sends, and folds lists
 * and deltas into the list a phone would hold. No phone code involved: what is
 * kept is exactly what travelled.
 */
import { gunzipSync } from 'node:zlib'
import { applyLayoutDelta, type LayoutList } from '../../src/shared/layout-list'
import { readLayoutDelta, readLayoutList } from '../../src/shared/layout-list-read'
import { readLayoutDown, type LayoutDown, type LayoutUpdate } from '../../src/shared/layout-wire'

export class LayoutWatcher {
  readonly wire: string[] = []
  readonly said: LayoutDown[] = []
  list: LayoutList | null = null
  closed = false
  private parts = new Map<string, LayoutUpdate[]>()
  private readonly socket: WebSocket

  constructor(origin: string, card: string, token = 'tok', view = { vw: 390, vh: 844, dpr: 3 }, gzip = false) {
    this.socket = new WebSocket(`ws://${origin.replace(/^http:\/\//, '')}/api/browser/${card}/replica?mode=layout&token=${token}${gzip ? '&enc=gzip' : ''}`)
    this.socket.addEventListener('open', () => this.socket.send(JSON.stringify({ t: 'lhi', ...view })))
    this.socket.addEventListener('close', () => void (this.closed = true))
    this.socket.addEventListener('message', (event) => this.take(String(event.data)))
  }

  send(message: unknown): void {
    this.socket.send(JSON.stringify(message))
  }

  close(): void {
    this.socket.close()
  }

  /** Every byte the Mac sent so far, joined. */
  all(): string {
    return this.wire.join('\n')
  }

  /** The text runs of the list as the phone holds it now. */
  texts(): string[] {
    return (this.list?.e ?? []).flatMap((e) => e.o.filter((op) => op[0] === 6).map((op) => String(op[5])))
  }

  picture(): string | null {
    const found = this.said.find((m) => m.t === 'lpicture')
    return found && found.t === 'lpicture' ? found.reason : null
  }

  private take(text: string): void {
    this.wire.push(text)
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      return
    }
    const message = readLayoutDown(raw)
    if (message === null) return
    this.said.push(message)
    // Gzip'd parts are opened too, so a search covers what they carry.
    if (message.t !== 'lupd') return
    const key = `${message.gen}/${message.seq}`
    const got = [...(this.parts.get(key) ?? []), message]
    this.parts.set(key, got)
    if (got.length < message.parts) return
    this.parts.delete(key)
    const data = got.sort((a, b) => a.part - b.part).map((p) => p.data).join('')
    const json = message.enc === 'gzip' ? gunzipSync(Buffer.from(data, 'base64')).toString('utf8') : data
    this.wire.push(json)
    if (message.kind === 'list') this.list = readLayoutList(JSON.parse(json))
    else if (this.list) {
      const delta = readLayoutDelta(JSON.parse(json))
      const applied = delta ? applyLayoutDelta(this.list, delta) : null
      this.list = applied ? applied.list : this.list
    }
  }
}
