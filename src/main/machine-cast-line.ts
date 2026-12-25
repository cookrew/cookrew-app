import { randomUUID } from 'node:crypto'

/**
 * ONE CARD'S LIVE VIEW ON ANOTHER MACHINE OF THE ACCOUNT, read from here: the socket the console
 * reads it by (socket-bridge.ts, v2), an event stream down and numbered POSTs up, both on the sealed
 * road with the key this machine holds there. JPEG only: this end hands frames to viewers of its own.
 *
 * No resuming: a line that drops ends, and the card opens another (pixel-instance.ts retries).
 */

/** One call to that machine; null when there is no way or no key. */
export type MachineCall = (route: string, init: RequestInit) => Promise<Response | null>

export interface CastFrame {
  /** Base64 JPEG. */
  readonly jpeg: string
  readonly seq: number
  readonly revision: number
  /** Frame pixels per point of the screen. */
  readonly scale: number
  readonly width: number
  readonly height: number
}

export interface CastLineEvents {
  frame(frame: CastFrame): void
  /** Same picture, newer number: what a press must name. */
  same(seq: number, revision: number | null): void
  /** That machine's words about the card (`t: status`), or its reason for closing (`t: error`). */
  said(message: Record<string, unknown>): void
  closed(why: string): void
}

export interface CastLine {
  send(message: Record<string, unknown>): void
  /** The picture arrived: the next may come. */
  painted(seq: number): void
  close(): void
}

/** That machine beats every second (SOCKET_BRIDGE_BEAT_MS): this long without a word is a dead line. */
export const LINE_SILENT_MS = 12_000
const POST_MESSAGES = 64

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
const record = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null)

/** Events out of an event stream's text, whole ones only. */
export function sseReader(heard: (name: string, data: string) => void): (chunk: string) => void {
  let rest = ''
  return (chunk) => {
    const blocks = (rest + chunk).split(/\r?\n\r?\n/)
    rest = blocks.pop() ?? ''
    for (const block of blocks) {
      const lines = block.split(/\r?\n/)
      const field = (name: string): string[] => lines.flatMap((line) => (line.startsWith(`${name}:`) ? [line.slice(name.length + 1).replace(/^ /, '')] : []))
      const data = field('data')
      if (data.length > 0) heard(field('event').at(-1) ?? 'message', data.join('\n'))
    }
  }
}

export function frameOf(message: Record<string, unknown>): CastFrame | null {
  const meta = record(message.meta)
  const seq = num(message.seq)
  const revision = num(meta?.revision)
  const width = num(meta?.deviceWidth)
  const height = num(meta?.deviceHeight)
  const scale = num(meta?.displayScale)
  if (typeof message.data !== 'string' || seq === null || revision === null || !width || !height || !scale || scale <= 0) return null
  return { jpeg: message.data.replace(/^data:[^,]*,/, ''), seq, revision, scale, width, height }
}

export function openCastLine(call: MachineCall, card: string, on: CastLineEvents, silentMs = LINE_SILENT_MS): CastLine {
  const cut = new AbortController()
  let ended = false
  let id: string | null = null
  let nextSeq = 1
  let queue: string[] = []
  let painted = 0
  let paintedSent = 0
  let posting = false
  let quiet: ReturnType<typeof setTimeout> | undefined

  const end = (why: string): void => {
    if (ended) return
    ended = true
    clearTimeout(quiet)
    cut.abort()
    on.closed(why)
  }
  const alive = (): void => {
    clearTimeout(quiet)
    if (!ended) quiet = setTimeout(() => end('it stopped answering'), silentMs)
  }
  const post = (body: Record<string, unknown>): Promise<Response | null> =>
    call(`api/socket-bridge/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

  /** One POST at a time: what is said while it is out goes together in the next. */
  const pump = async (): Promise<void> => {
    if (posting || ended || id === null) return
    posting = true
    try {
      while (!ended && (queue.length > 0 || painted > paintedSent)) {
        const messages = queue.slice(0, POST_MESSAGES)
        queue = queue.slice(POST_MESSAGES)
        paintedSent = painted
        const body = { ...(messages.length > 0 ? { s: nextSeq } : {}), m: messages, a: paintedSent }
        nextSeq += messages.length
        const answer = await post(body)
        await answer?.body?.cancel().catch(() => undefined)
        if (answer === null || !answer.ok) return end('what was sent did not arrive')
      }
    } catch {
      end('what was sent did not arrive')
    } finally {
      posting = false
    }
  }

  const message = (text: unknown): void => {
    const said = record(typeof text === 'string' ? parsed(text) : text)
    if (said === null) return
    if (said.t === 'frame') {
      const frame = frameOf(said)
      if (frame) on.frame(frame)
    } else if (said.t === 'same') {
      const seq = num(said.seq)
      if (seq !== null) on.same(seq, num(said.revision))
    } else on.said(said)
  }
  const event = (name: string, data: string): void => {
    const value = parsed(data)
    if (name === 'id') {
      const hello = record(value)
      if (typeof hello?.id !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(hello.id)) return end('it answered with no session')
      id = hello.id
      void pump()
    } else if (name === 'c') {
      if (Array.isArray(value)) message(value[1])
    } else if (name === 'm' || name === 'f' || name === 'b') message(value)
  }

  const listen = async (): Promise<void> => {
    const path = `/api/browser/${encodeURIComponent(card)}/stream?w=1280&h=800`
    // The nonce keeps a cache on the way from answering an old stream.
    const answer = await call(`api/socket-bridge?path=${encodeURIComponent(path)}&v=2&n=${randomUUID()}`, { headers: { accept: 'text/event-stream' }, signal: cut.signal })
    if (answer === null) return end('there is no way to it right now')
    if (!answer.ok || !answer.body) return end(`it answered ${answer.status}`)
    const read = sseReader(event)
    const decoder = new TextDecoder()
    const reader = answer.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return end('it closed the view')
      alive()
      read(decoder.decode(value, { stream: true }))
    }
  }
  alive()
  void listen().catch(() => end('the line dropped'))

  return {
    send: (said) => {
      if (ended) return
      queue = [...queue, JSON.stringify(said)]
      void pump()
    },
    painted: (seq) => {
      if (seq <= painted) return
      painted = seq
      void pump()
    },
    close: () => {
      if (ended) return
      const session = id
      const leaving = session === null ? null : post({ m: [], end: true })
      void leaving?.then((answer) => answer?.body?.cancel()).catch(() => undefined)
      ended = true
      clearTimeout(quiet)
      cut.abort()
    }
  }
}
