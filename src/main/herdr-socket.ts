// HERDR'S ANSWERS OVER ITS SOCKET, WITHOUT A CHILD PROCESS.
//
// `herdr pane list` is a process: the CLI starts, opens the server's socket,
// writes one JSON line, prints the line that comes back, and exits. Starting
// it holds the thread that starts it (measured on a loaded Mac, 2026-12-25:
// 4-20 ms for a child that runs beside the main thread, 170 ms to a second for
// one that is waited for), and the daemon asks several times a second. Asked
// straight over the socket the same question costs a write and a read.
//
// One request per connection: herdr closes after its answer (only a
// subscription stays open, herdr-agent-status.ts). The answer is the CLI's
// envelope with the result's own `type` beside its fields; `pane read` alone
// prints the text and not the envelope.
//
// ONLY QUESTIONS GO THIS WAY. A question can be asked twice, so anything the
// socket leaves unanswered (no server, a dropped connection, an answer that
// is not one) is asked again through the CLI, whose words every caller
// already reads. A command that changes something stays with the CLI.
//
// The mapping was read off herdr's own schema (`herdr api schema`, protocol
// 22) and compared with the CLI's output command by command.
//
// THE QUESTION GOES IN WITH THE CONNECTION. herdr looks at a new connection
// once, as it takes it, and after that every 100 ms. Its CLI connects and
// writes in one go, so it never waits; a question written when the loop says
// 'connect' waited those 100 ms nearly every time (putAtConnect).

import { writeSync } from 'node:fs'
import net from 'node:net'
import type { AsyncCliRunner } from './herdr-host-multiplexer'

export interface HerdrQuestion {
  readonly method: string
  readonly params: Record<string, unknown>
  /** What the CLI prints for this answer, from the envelope's result; absent: the envelope itself. */
  readonly print?: (result: Record<string, unknown>) => string | null
}

const READ_SOURCES: Readonly<Record<string, string>> = {
  visible: 'visible',
  recent: 'recent',
  'recent-unwrapped': 'recent_unwrapped',
  detection: 'detection'
}

/** `pane read`'s answer as the CLI prints it: the text alone. */
function printRead(result: Record<string, unknown>): string | null {
  const read = result.read
  const text = read && typeof read === 'object' ? (read as { text?: unknown }).text : undefined
  return typeof text === 'string' ? text : null
}

/** `pane read <pane> --source <source> [--lines <n>]`, in exactly the shapes the daemon writes. */
function readQuestion(args: readonly string[]): HerdrQuestion | null {
  if (args.length !== 5 && args.length !== 7) return null
  const [, , pane, sourceFlag, source, linesFlag, lines] = args
  if (!pane || pane.startsWith('-') || sourceFlag !== '--source') return null
  const named = READ_SOURCES[source]
  if (named === undefined) return null
  if (args.length === 5) return { method: 'pane.read', params: { pane_id: pane, source: named }, print: printRead }
  if (linesFlag !== '--lines' || !/^\d{1,9}$/.test(lines)) return null
  return { method: 'pane.read', params: { pane_id: pane, source: named, lines: Number(lines) }, print: printRead }
}

/**
 * The socket request a CLI argv stands for, or null for an argv this file does
 * not carry: a command that changes something, or a spelling it was never
 * compared in. Null is always safe: the CLI runs it.
 */
export function questionFor(args: readonly string[]): HerdrQuestion | null {
  const [noun, verb, ...rest] = args
  const id = rest.length === 1 && rest[0].length > 0 && !rest[0].startsWith('-') ? rest[0] : null
  if (noun === 'pane') {
    if (verb === 'list' && rest.length === 0) return { method: 'pane.list', params: {} }
    if (verb === 'read') return readQuestion(args)
    if (verb === 'process-info' && rest.length === 2 && rest[0] === '--pane' && rest[1].length > 0 && !rest[1].startsWith('-')) {
      return { method: 'pane.process_info', params: { pane_id: rest[1] } }
    }
    return null
  }
  if (noun === 'agent') {
    if (verb === 'list' && rest.length === 0) return { method: 'agent.list', params: {} }
    if (verb === 'get' && id !== null) return { method: 'agent.get', params: { target: id } }
    return null
  }
  if (noun === 'tab') {
    if (verb === 'list' && rest.length === 0) return { method: 'tab.list', params: {} }
    if (verb === 'get' && id !== null) return { method: 'tab.get', params: { tab_id: id } }
    return null
  }
  if (noun === 'workspace' && verb === 'list' && rest.length === 0) return { method: 'workspace.list', params: {} }
  return null
}

/** Why the socket gave no answer of its own. */
export type SocketMiss =
  /** Nothing listens there (no server yet, or one that is restarting). */
  | 'unreachable'
  /** The connection ended before a whole line came. */
  | 'dropped'
  /** A line came that is not an envelope. */
  | 'garbled'

class Missed extends Error {
  constructor(readonly miss: SocketMiss) {
    super(`herdr socket: ${miss}`)
  }
}

interface Failure extends Error {
  code?: number | string | null
  killed?: boolean
  signal?: string | null
  stdout?: string
  stderr?: string
}

const failure = (message: string, fields: Partial<Failure>): Failure => Object.assign(new Error(message) as Failure, fields)

/**
 * Puts a question into its socket in the turn the connection was asked for,
 * and says how many bytes went in.
 *
 * The connection of a unix socket stands in the kernel when connect() returns,
 * before the loop says 'connect': a line written now is there for herdr's
 * first look at the connection. Written at 'connect' it is late whenever the
 * thread did anything in between, and herdr looks again only 100 ms later.
 * Measured against herdr 0.9.5 on 2026-12-26: with 3 ms of other work after
 * asking, every answer took 101-112 ms; written here, 0.3-3 ms. The daemon's
 * own questions took 103-115 ms at the median (/api/health, `socket:herdr`).
 *
 * 0 says nothing went in, and the caller writes at 'connect' as before: a
 * socket with no descriptor to write to (a named pipe on Windows, a socket
 * that is not connecting yet), or a write the kernel refused.
 */
export function putAtConnect(socket: net.Socket, line: Buffer): number {
  // A named pipe has no descriptor of this kind; never write to a number that might be another file's.
  if (process.platform === 'win32') return 0
  const fd = (socket as unknown as { _handle?: { fd?: unknown } | null })._handle?.fd
  if (typeof fd !== 'number' || !Number.isInteger(fd) || fd < 0) return 0
  try {
    return writeSync(fd, line)
  } catch {
    return 0
  }
}

/** The error a caller gets when the CLI itself exits on herdr's error envelope: the same words in the same places. */
function refused(args: readonly string[], line: string): Failure {
  return failure(`Command failed: herdr ${args.join(' ')}\n${line}\n`, { code: 1, killed: false, signal: null, stdout: '', stderr: `${line}\n` })
}

/** herdr's answer to a request of ours that it took: our id, then the result. */
const ANSWERED = /^\{"id":"cookrew:\d+","result":\{/

/** Error codes that say the request itself was not understood: the mapping, not the question, is wrong. */
const NOT_UNDERSTOOD = /^(invalid_request|invalid_params|invalid_json|parse_error|unknown_method|method_not_found|unsupported|protocol)/i

export interface HerdrSocketOptions {
  /** Where the session's server listens (herdr-session-claim.ts · herdrSessionDir); null: there is no telling. */
  readonly socketPath: () => string | null
  /** The CLI: every command this file does not carry, and every question the socket left unanswered. */
  readonly fallback: AsyncCliRunner
  /** Injectable for tests. */
  readonly connect?: (path: string) => net.Socket
  readonly putAtConnect?: (socket: net.Socket, line: Buffer) => number
  readonly now?: () => number
  /** Told each question the socket answered and how long the answer took, for the health readout. */
  readonly observe?: (args: readonly string[], ms: number) => void
}

/** Requests on the socket at one time: herdr answers them one after another, and its attach clients share the socket. */
export const SOCKET_REQUESTS_AT_ONCE = 4
/** How long an unreachable socket is left alone (a server restarting is back within this). */
export const SOCKET_UNREACHABLE_MS = 2_000
/** How long a socket that stopped answering, or answers what is not understood, is left alone. */
export const SOCKET_DISTRUST_MS = 30_000
/** Unanswered questions in a row before the socket is distrusted. */
const SILENCES_BEFORE_DISTRUST = 2
const PING_MS = 1_000
/** How many slices a question's bound is counted in, and the shortest of them. */
const WAIT_SLICES = 10
const MIN_SLICE_MS = 10

/**
 * An AsyncCliRunner that asks herdr's socket what it can and runs the CLI for
 * the rest. Same arguments, same resolved text for every reader that parses
 * the envelope, same rejections.
 */
export function createSocketHerdrRunner(options: HerdrSocketOptions): AsyncCliRunner {
  const connect = options.connect ?? ((path: string) => net.createConnection(path))
  const put = options.putAtConnect ?? putAtConnect
  const now = options.now ?? Date.now
  /** Epoch ms before which the socket is not tried. */
  let restUntil = 0
  /** A server that answered `ping` on this path: asked once, and again after every rest. */
  let greeted: string | null = null
  let greeting: Promise<boolean> | null = null
  let silences = 0
  const unsupported = new Set<string>()
  let inFlight = 0
  const waiting: Array<() => void> = []
  let asked = 0

  const slot = async (): Promise<void> => {
    if (inFlight < SOCKET_REQUESTS_AT_ONCE) {
      inFlight += 1
      return
    }
    await new Promise<void>((go) => waiting.push(go))
  }
  const release = (): void => {
    const next = waiting.shift()
    if (next) next()
    else inFlight -= 1
  }

  /** One line there, one line back. Rejects with Missed when the socket gave no answer of its own. */
  const exchange = (path: string, method: string, params: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<string> =>
    new Promise((resolve, reject) => {
      const chunks: Buffer[] = []
      let over = false
      asked += 1
      const line = Buffer.from(`${JSON.stringify({ id: `cookrew:${asked}`, method, params })}\n`)
      const socket = connect(path)
      // Nothing stands between the two: herdr's first look comes tens of microseconds after the connect, and the
      // question has to be there (putAtConnect). The line is made before the connection for that reason.
      const sent = put(socket, line)
      const end = (settle: () => void): void => {
        if (over) return
        over = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        socket.destroy()
        settle()
      }
      const onAbort = (): void => end(() => reject(failure(`herdr ${method} aborted`, { killed: true, signal: 'SIGTERM', code: null })))
      // The bound is counted in slices, not on the clock. A timer runs before
      // the socket is read in a turn of the loop: after a hold of the thread
      // longer than the bound, one timer for the whole of it finds the answer
      // missing while it waits to be read, and the socket is distrusted for a
      // hold of the daemon's own. (Seen beside holds of 1.4 and 2.9 s in the
      // first 80 s after a restart, 2026-12-25: 414 of 660 questions went to
      // a child process.) A slice the thread was held through counts as one
      // slice, however long the hold.
      const slice = Math.max(MIN_SLICE_MS, Math.ceil(timeoutMs / WAIT_SLICES))
      let left = timeoutMs
      let timer: NodeJS.Timeout | undefined
      const wait = (): void => {
        const ms = Math.min(slice, left)
        timer = setTimeout(() => {
          left -= ms
          if (left > 0) wait()
          else end(() => reject(failure(`herdr ${method} did not answer within ${timeoutMs} ms`, { killed: true, signal: 'SIGKILL', code: null })))
        }, ms)
        timer.unref?.()
      }
      wait()
      signal?.addEventListener('abort', onAbort, { once: true })
      // A question must never hold the app open.
      socket.unref?.()
      // A line that went in was taken by a connection that stood.
      let connected = sent > 0
      socket.on('connect', () => {
        connected = true
        if (sent < line.length) socket.write(sent > 0 ? line.subarray(sent) : line)
      })
      socket.on('data', (chunk: Buffer) => {
        const at = chunk.indexOf(0x0a)
        if (at < 0) {
          chunks.push(chunk)
          return
        }
        chunks.push(chunk.subarray(0, at))
        end(() => resolve(Buffer.concat(chunks).toString('utf8')))
      })
      // An error before the connection stood: nothing to ask there (no socket file, nobody listening).
      socket.on('error', () => end(() => reject(new Missed(connected ? 'dropped' : 'unreachable'))))
      socket.on('close', () => end(() => reject(new Missed('dropped'))))
    })

  const envelopeOf = (line: string): { result?: unknown; error?: unknown } | null => {
    try {
      const msg: unknown = JSON.parse(line)
      return msg !== null && typeof msg === 'object' && !Array.isArray(msg) ? (msg as { result?: unknown; error?: unknown }) : null
    } catch {
      return null
    }
  }

  const rest = (ms: number): void => {
    greeted = null
    restUntil = now() + ms
  }

  /** Is a herdr server answering on this path? Asked before the first question and after every rest. */
  const greet = (path: string): Promise<boolean> => {
    if (greeted === path) return Promise.resolve(true)
    greeting ??= exchange(path, 'ping', {}, PING_MS)
      .then((line) => {
        const result = envelopeOf(line)?.result
        const pong = result !== null && typeof result === 'object' && (result as { type?: unknown }).type === 'pong'
        if (pong) greeted = path
        // Something answers there and it is not herdr's greeting: not a socket to ask.
        else rest(SOCKET_DISTRUST_MS)
        return pong
      })
      .catch((error: unknown) => {
        rest(error instanceof Missed && error.miss === 'unreachable' ? SOCKET_UNREACHABLE_MS : SOCKET_DISTRUST_MS)
        return false
      })
      .finally(() => {
        greeting = null
      })
    return greeting
  }

  /** The socket's own answer, or null for "ask the CLI". Throws what the CLI would have thrown. */
  const ask = async (args: string[], question: HerdrQuestion, timeoutMs: number, signal?: AbortSignal): Promise<string | null> => {
    const path = options.socketPath()
    if (path === null || now() < restUntil || unsupported.has(question.method)) return null
    if (!(await greet(path))) return null
    await slot()
    let line: string
    try {
      // Checked with the slot in hand: an abort while this question waited its turn asks nothing.
      if (signal?.aborted) throw new Error('aborted before spawn — no child was started')
      line = await exchange(path, question.method, question.params, timeoutMs, signal)
      silences = 0
    } catch (error) {
      if (error instanceof Missed) {
        rest(error.miss === 'unreachable' ? SOCKET_UNREACHABLE_MS : 0)
        return null
      }
      // Silence: the CLI would have waited as long and said no more. Twice in a row, the socket rests.
      if ((error as Failure).signal === 'SIGKILL' && ++silences >= SILENCES_BEFORE_DISTRUST) {
        silences = 0
        rest(SOCKET_DISTRUST_MS)
      }
      throw error
    } finally {
      release()
    }
    // The envelope goes to its reader as it came: whoever asked parses it, once.
    if (!question.print && ANSWERED.test(line.slice(0, 64))) return line
    const envelope = envelopeOf(line)
    if (envelope === null) {
      rest(SOCKET_DISTRUST_MS)
      return null
    }
    if (envelope.error !== undefined && envelope.error !== null) {
      const code = (envelope.error as { code?: unknown }).code
      if (typeof code !== 'string' || NOT_UNDERSTOOD.test(code)) {
        // This herdr does not take the question in this shape: its CLI does.
        unsupported.add(question.method)
        return null
      }
      throw refused(args, line)
    }
    const result = envelope.result
    if (result === null || typeof result !== 'object' || Array.isArray(result)) {
      rest(SOCKET_DISTRUST_MS)
      return null
    }
    if (!question.print) return line
    const printed = question.print(result as Record<string, unknown>)
    if (printed === null) unsupported.add(question.method)
    return printed
  }

  return async (args, timeoutMs, signal) => {
    if (signal?.aborted) throw new Error('aborted before spawn — no child was started')
    const question = questionFor(args)
    if (question !== null) {
      const started = now()
      const answer = await ask(args, question, timeoutMs, signal)
      if (answer !== null) {
        options.observe?.(args, now() - started)
        return answer
      }
    }
    return options.fallback(args, timeoutMs, signal)
  }
}
