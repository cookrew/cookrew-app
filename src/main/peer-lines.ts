import { checkRtcBind } from '../shared/rtc-bind'
import type { PeerRoad } from './seal-peers'

/**
 * DIRECT LINES FOR THE SESSIONS BETWEEN TWO COMPUTERS. The app beside this daemon
 * is the wire and no more (native/core/console/peer_lines.go): it looks for a line,
 * makes the offer and holds the WebRTC link. The session, its keys, the owner's lock
 * and the pins stay here; what crosses to the app is the session's sealed records.
 *
 *   the knock     the app's offer goes to the other computer INSIDE the session, with
 *                 the key held for that machine, and is never sent another way
 *   the answer    is checked here to be that machine's (shared/rtc-bind.ts), as the
 *                 app checks it too; with none proven, no line of the app's is taken
 *   the line      is a road of the open session (seal-peers.ts · PeerRoad): when it
 *                 ends or fails, the session is on the relay again
 *
 * A LINE IS HELD ONLY WHILE THE SESSION IS USED (`use`: a window in that computer, a
 * request to its Magpie, a file over FTP) and for REST_MS after: a computer answers a few
 * lines at once, phones and computers together. The fleet's reads are no such use.
 *
 * With no app beside the daemon nothing here runs, and every session stays on the relay.
 *
 * On the port, daemon to app:              app to daemon:
 *   session {id, machine, public}            knock  {id, ask, kind, body}    kind: offer | report
 *   used    {id, used, public}               took   {id, line}
 *   over    {id}                             left   {id, line}
 *   knocked {id, ask, status, body}          head   {id, req, status}
 *   open    {id, line, req, method, path,    chunk  {id, req, data}
 *            headers, body}                  end    {id, req}
 *   cancel  {id, req}                        error  {id, req}
 *   drop    {id, line}
 */

/** Long enough to close a window and open it again; short enough not to keep one of the other computer's few places. */
export const REST_MS = 2 * 60_000
/** The most of an answer to a knock: an SDP and its binding are a few KB. */
export const LINE_ANSWER_MAX = 256 * 1024

const PATHS = { offer: 'api/rtc/offer', report: 'api/rtc/report' } as const

/** The app's end, as MessagePortMain has it. */
export interface LinePort {
  postMessage(message: unknown): void
  on(event: 'message', listener: (event: { data: unknown }) => void): unknown
  on(event: 'close', listener: () => void): unknown
  start(): void
  close(): void
}

export interface PeerLinesDeps {
  /** One POST inside the open session to that computer, with the key held for it; null when it could not be sent. */
  ask(machine: string, route: string, body: string): Promise<{ readonly status: number; readonly body: string } | null>
  /** Puts the open session on a road (seal-peers.ts · road). */
  road(machine: string, road: PeerRoad): Promise<boolean>
  /** May a line be looked for to that computer at all? */
  may(machine: string): boolean
  /** Is it listed at the node that gives STUN and TURN? */
  isPublic(machine: string): boolean
  readonly restMs?: number
  log?(line: string): void
}

export interface PeerLines {
  /** The app's port. One at a time: an earlier one is let go. */
  serve(port: LinePort): void
  /** A session to that computer opened; `ended` settles with it. */
  opened(machine: string, ended: Promise<void>): void
  /** The session to that computer is used from now until the answer is called. */
  use(machine: string): () => void
}

interface Call {
  answered(status: number): void
  chunk(data: Uint8Array): void
  end(): void
  fail(): void
}

interface Line {
  readonly number: number
  readonly calls: Map<number, Call>
  end(): void
}

interface Session {
  readonly id: number
  readonly machine: string
  /** The app was told of it. */
  told: boolean
  /** The last thing it was told. */
  used: boolean
  /** An answer to one of its knocks was proven to be that machine's. */
  proved: boolean
  line: Line | null
}

type Said = Record<string, unknown>

const NO_BODY = new Set([204, 205, 304])
const LOST = 'the direct line is gone'

export function createPeerLines(deps: PeerLinesDeps): PeerLines {
  const log = deps.log ?? ((): void => undefined)
  const sessions = new Map<number, Session>()
  const uses = new Map<string, { count: number; rest: ReturnType<typeof setTimeout> | null }>()
  let port: LinePort | null = null
  let last = 0

  const say = (message: Said): void => port?.postMessage(message)

  /** Tells the app what it does not know of a session yet. */
  const update = (session: Session): void => {
    if (port === null) return
    const { id, machine } = session
    const used = uses.has(machine)
    if (session.told ? used === session.used : !used || !deps.may(machine)) return
    session.used = used
    if (session.told) say({ t: 'used', id, used, public: deps.isPublic(machine) })
    else say({ t: 'session', id, machine, public: deps.isPublic(machine) })
    session.told = true
  }
  const updateAll = (machine: string): void => {
    for (const session of sessions.values()) if (session.machine === machine) update(session)
  }

  const endLine = (session: Session): void => {
    const { line } = session
    session.line = null
    line?.end()
  }

  /** The offer inside the session, and its answer; the answer's proof is noted before the app has it. */
  const knock = async (session: Session, kind: unknown, body: unknown): Promise<Said> => {
    if ((kind !== 'offer' && kind !== 'report') || typeof body !== 'string') return { status: 0 }
    const answer = await deps.ask(session.machine, PATHS[kind], body).catch(() => null)
    if (answer === null || answer.body.length > LINE_ANSWER_MAX) return { status: 0 }
    if (kind === 'offer' && answer.status === 200) session.proved = await provedBy(session.machine, body, answer.body)
    return { status: answer.status, body: answer.body }
  }

  const provedBy = async (machineId: string, offer: string, answer: string): Promise<boolean> => {
    try {
      const { sdp: offerSdp } = JSON.parse(offer) as { sdp: string }
      const { sdp: answerSdp, bind } = JSON.parse(answer) as { sdp: string; bind?: unknown }
      const verdict = await checkRtcBind({ bind, offerSdp, answerSdp, machineId })
      if (!verdict.ok) log(`peer lines: an answer was not taken for that computer's: ${verdict.why}`)
      return verdict.ok
    } catch {
      return false
    }
  }

  const took = async (session: Session, number: number): Promise<void> => {
    endLine(session)
    if (!session.proved) return say({ t: 'drop', id: session.id, line: number })
    let over: () => void = () => undefined
    const ended = new Promise<void>((resolve) => (over = resolve))
    const calls = new Map<number, Call>()
    const line: Line = {
      number,
      calls,
      end() {
        // First, so that the session is off the line before what it asked there fails.
        over()
        for (const call of [...calls.values()]) call.fail()
        calls.clear()
      }
    }
    session.line = line
    await deps.road(session.machine, {
      ended,
      fetch: (path, init) => carry(session, line, path, init),
      close() {
        say({ t: 'drop', id: session.id, line: number })
        if (session.line === line) endLine(session)
      }
    })
  }

  /** One request of the session over the line. */
  const carry = (session: Session, line: Line, path: string, init: RequestInit): Promise<Response> =>
    new Promise((resolve, reject) => {
      if (session.line !== line || port === null) return reject(new Error(LOST))
      const { signal } = init
      if (signal?.aborted) return reject(signal.reason)
      const req = (last += 1)
      let body: ReadableStreamDefaultController<Uint8Array> | null = null
      const over = (): void => {
        line.calls.delete(req)
        signal?.removeEventListener('abort', cancel)
      }
      const failWith = (reason: unknown): void => {
        over()
        if (body === null) reject(reason)
        else body.error(reason)
      }
      const cancel = (): void => {
        if (!line.calls.has(req)) return
        say({ t: 'cancel', id: session.id, req })
        failWith(signal?.reason ?? new Error('cancelled'))
      }
      line.calls.set(req, {
        answered(status) {
          if (body !== null) return
          if (NO_BODY.has(status)) {
            resolve(new Response(null, { status }))
            return
          }
          const stream = new ReadableStream<Uint8Array>({ start: (controller) => void (body = controller), cancel })
          resolve(new Response(stream, { status }))
        },
        chunk: (data) => body?.enqueue(data),
        end() {
          over()
          body?.close()
        },
        fail: () => failWith(new Error(LOST))
      })
      signal?.addEventListener('abort', cancel, { once: true })
      say({ t: 'open', id: session.id, line: line.number, req, method: init.method ?? 'GET', path, headers: Object.fromEntries(new Headers(init.headers)), body: init.body instanceof Uint8Array ? init.body : null })
    })

  const heard = (message: Said): void => {
    const session = typeof message.id === 'number' ? sessions.get(message.id) : undefined
    if (message.t === 'knock') {
      const { id, ask } = message
      const answer = session === undefined ? Promise.resolve<Said>({ status: 0 }) : knock(session, message.kind, message.body)
      return void answer.then((said) => say({ t: 'knocked', id, ask, ...said }))
    }
    if (session === undefined) return
    if (message.t === 'took' && typeof message.line === 'number') return void took(session, message.line)
    if (message.t === 'left') {
      if (session.line?.number === message.line) endLine(session)
      return
    }
    const call = typeof message.req === 'number' ? session.line?.calls.get(message.req) : undefined
    if (call === undefined) return
    if (message.t === 'head' && typeof message.status === 'number') call.answered(message.status)
    else if (message.t === 'chunk' && message.data instanceof Uint8Array) call.chunk(message.data)
    else if (message.t === 'end') call.end()
    else if (message.t === 'error') call.fail()
  }

  return {
    serve(next) {
      const before = port
      port = null
      for (const session of sessions.values()) {
        endLine(session)
        session.told = false
      }
      before?.close()
      port = next
      next.on('message', ({ data }) => {
        if (port === next && typeof data === 'object' && data !== null) heard(data as Said)
      })
      next.on('close', () => {
        if (port !== next) return
        port = null
        for (const session of sessions.values()) endLine(session)
      })
      next.start()
      for (const session of sessions.values()) update(session)
    },
    opened(machine, ended) {
      const session: Session = { id: (last += 1), machine: machine.toLowerCase(), told: false, used: false, proved: false, line: null }
      sessions.set(session.id, session)
      update(session)
      const over = (): void => {
        sessions.delete(session.id)
        endLine(session)
        if (session.told) say({ t: 'over', id: session.id })
      }
      void ended.then(over, over)
    },
    use(machine) {
      const id = machine.toLowerCase()
      const held = uses.get(id) ?? { count: 0, rest: null }
      if (held.rest !== null) clearTimeout(held.rest)
      held.rest = null
      held.count += 1
      uses.set(id, held)
      updateAll(id)
      let over = false
      return () => {
        if (over) return
        over = true
        held.count -= 1
        if (held.count > 0) return
        held.rest = setTimeout(() => {
          uses.delete(id)
          updateAll(id)
        }, deps.restMs ?? REST_MS)
        held.rest.unref?.()
      }
    }
  }
}
