// A FAKE ALMA THREAD for the thread-sync tests (tests/alma-sync.test.ts,
// tests/alma-host.test.ts). Its shapes are the ones the installed Alma
// 0.4.1197 server builds (read off its bundled server.mjs, 2026-11-29; the
// real server is never contacted):
//
//   GET /api/threads/:id/messages?page=1&limit&offset → {messages, total, hasMore, nextOffset, scope:'active-path'}
//   GET /api/threads/:id/messages                     → every stored row, branches and subagents too
//   GET /api/threads/:id/run-status?reply=1           → {state: running|done|error|stopped|idle, busy, endedAt?, reply?, error?}
//   POST /api/threads/:id/send                        → 202 started, 409 busy; the user row is `metadata.automated`
//   WS /ws/threads                                     → {type, data, timestamp} for every thread, unmasked frames
//
// A row is {id, threadId, message:{id, role, parts}, metadata, parentToolCallId,
// createdAt, updatedAt}; a generation's last assistant row carries
// `metadata.turnEndReason` (the provider's raw finish reason).

import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { Socket } from 'node:net'

export interface FakeRow {
  id: string
  threadId: string
  message: { id: string; role: 'user' | 'assistant'; parts: Array<Record<string, unknown>> }
  metadata: Record<string, unknown>
  parentToolCallId: string | null
  createdAt: string
  updatedAt: string
  /** Not on the active path: another branch of the thread. */
  offPath?: boolean
}

export interface FakeOutcome {
  status: 'done' | 'error' | 'stopped'
  at: number
  error?: string
}

export interface FakeAlmaOptions {
  threadId?: string
  /** Answer the unpaged list only (an Alma before pages). */
  unpaged?: boolean
  /** What a send does after it is taken; the default answers `you said: <text>` after `replyMs`. */
  onSend?: (fake: FakeAlma, text: string) => void
  replyMs?: number
  /** A send while a generation runs is steered into it (200 {steered:true}), Alma's way, instead of a 409. */
  steer?: boolean
  /** Hold every run-status answer this long: a wedged Alma, whose card must still boot. */
  statusDelayMs?: number
  /** Listen on this port (0: any free one): an Alma that quit and came back is at the same address. */
  port?: number
}

export interface FakeAlma {
  url: string
  threadId: string
  rows: FakeRow[]
  busy: boolean
  outcome: FakeOutcome | null
  sends: Array<Record<string, unknown>>
  frames: string[]
  requests: string[]
  user: (text: string, extra?: Partial<FakeRow> & { at?: number }) => FakeRow
  assistant: (parts: Array<Record<string, unknown>> | string, extra?: { reason?: string; offPath?: boolean; parentToolCallId?: string; at?: number }) => FakeRow
  /** Ends the generation: not busy, an outcome recorded at `at`. */
  finish: (status?: FakeOutcome['status'], error?: string) => void
  push: (type: string, data: unknown) => void
  close: () => Promise<void>
}

/** A live row carries the wall clock; history passes its own `at` (see `ago`). */
const stamp = (at?: number): string => new Date(at ?? Date.now()).toISOString()
/** A time `ms` before now: rows of a thread's past. */
export const ago = (ms: number): number => Date.now() - ms

/** A server frame: FIN + text, never masked. */
function serverFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8')
  const head = payload.length < 126 ? Buffer.from([0x81, payload.length]) : payload.length < 65536 ? Buffer.from([0x81, 126, payload.length >> 8, payload.length & 0xff]) : Buffer.concat([Buffer.from([0x81, 127]), Buffer.from([0, 0, 0, 0]), Buffer.from([payload.length >>> 24, (payload.length >> 16) & 0xff, (payload.length >> 8) & 0xff, payload.length & 0xff])])
  return Buffer.concat([head, payload])
}

function readClientFrames(buf: Buffer): string[] {
  const out: string[] = []
  let at = 0
  while (at + 2 <= buf.length) {
    const opcode = buf[at] & 0x0f
    let len = buf[at + 1] & 0x7f
    let head = 2
    if (len === 126) { len = buf.readUInt16BE(at + 2); head = 4 }
    const mask = buf.subarray(at + head, at + head + 4)
    const payload = Buffer.from(buf.subarray(at + head + 4, at + head + 4 + len).map((b: number, i: number) => b ^ mask[i % 4]))
    if (opcode === 1) out.push(payload.toString('utf8'))
    at += head + 4 + len
  }
  return out
}

function runStatus(fake: FakeAlma): Record<string, unknown> {
  const main = fake.rows.filter((r) => !r.offPath && !r.parentToolCallId)
  const last = main.at(-1)
  const unanswered = last?.message.role === 'user'
  const replyRow = [...main].reverse().find((r) => r.message.role === 'assistant')
  const reply = !unanswered && replyRow ? { messageId: replyRow.id, text: '', ...(typeof replyRow.metadata.turnEndReason === 'string' ? { turnEndReason: replyRow.metadata.turnEndReason } : {}) } : null
  const reason = String(reply?.turnEndReason ?? '').toLowerCase()
  const fromReply = reply ? (reason === 'error' ? 'error' : ['abort', 'aborted', 'stopped', 'cancelled'].includes(reason) ? 'stopped' : 'done') : undefined
  const noReply = !fake.busy && unanswered && fake.outcome?.status !== 'stopped'
  const state = fake.busy ? 'running' : noReply && fake.outcome?.status !== 'error' ? 'error' : fake.outcome?.status ?? fromReply ?? 'idle'
  const error = !fake.busy && state === 'error' ? fake.outcome?.error ?? (noReply ? 'the last message got no reply' : undefined) : undefined
  return {
    id: fake.threadId,
    busy: fake.busy,
    reasons: fake.busy ? ['generating'] : [],
    state,
    ...(error ? { error } : {}),
    ...(fake.outcome ? { endedAt: new Date(fake.outcome.at).toISOString() } : {}),
    reply
  }
}

export async function startFakeAlma(options: FakeAlmaOptions = {}): Promise<FakeAlma> {
  const threadId = options.threadId ?? 't-1'
  const sockets = new Set<Socket>()
  let rowSeq = 0
  const fake: FakeAlma = {
    url: '',
    threadId,
    rows: [],
    busy: false,
    outcome: null,
    sends: [],
    frames: [],
    requests: [],
    user(text, { at: when, ...extra } = {}) {
      rowSeq += 1
      const id = extra.id ?? `u-${rowSeq}`
      const at = stamp(when)
      const row: FakeRow = { id, threadId, message: { id, role: 'user', parts: [{ type: 'text', text }] }, metadata: {}, parentToolCallId: null, createdAt: at, updatedAt: at, ...extra }
      fake.rows.push(row)
      fake.push('message_added', row)
      return row
    },
    assistant(parts, extra = {}) {
      rowSeq += 1
      const id = `a-${rowSeq}`
      const at = stamp(extra.at)
      const list = typeof parts === 'string' ? [{ type: 'step-start' }, { type: 'text', text: parts }] : parts
      const row: FakeRow = { id, threadId, message: { id, role: 'assistant', parts: list }, metadata: extra.reason ? { turnEndReason: extra.reason } : {}, parentToolCallId: extra.parentToolCallId ?? null, createdAt: at, updatedAt: at, ...(extra.offPath ? { offPath: true } : {}) }
      fake.rows.push(row)
      fake.push('message_added', row)
      return row
    },
    finish(status = 'done', error) {
      fake.busy = false
      fake.outcome = { status, at: Date.now(), ...(error ? { error } : {}) }
      fake.push('thread_generating', { id: threadId, isGenerating: false })
      fake.push(status === 'done' ? 'generation_completed' : status === 'error' ? 'generation_error' : 'generation_stopped', { threadId })
    },
    push(type, data) {
      const frame = serverFrame(JSON.stringify({ type, data, timestamp: new Date().toISOString() }))
      for (const socket of sockets) if (!socket.destroyed) socket.write(frame)
    },
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }

  const reply = options.onSend ?? ((f: FakeAlma, text: string) => {
    setTimeout(() => {
      f.assistant(`you said: ${text}`, { reason: 'stop' })
      f.finish('done')
    }, options.replyMs ?? 250)
  })

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    fake.requests.push(`${req.method} ${url.pathname}${url.search}`)
    const json = (value: unknown, status = 200): void => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const parsed = body ? JSON.parse(body) : undefined
      const base = `/api/threads/${threadId}`
      if (req.method === 'GET' && url.pathname === '/api/workspaces') return json([])
      if (req.method === 'POST' && url.pathname === '/api/workspaces') return json({ id: 'w-1', path: parsed.path, name: parsed.name }, 201)
      if (req.method === 'POST' && url.pathname === '/api/threads') return json({ id: threadId, model: 'p1:model-a', reasoningEffort: 'medium' }, 201)
      if (req.method === 'GET' && url.pathname === base) return json({ id: threadId, model: 'p1:model-a', reasoningEffort: 'medium' })
      if (req.method === 'PUT' && url.pathname === base) return json({ id: threadId, model: parsed.model ?? 'p1:model-a', reasoningEffort: parsed.reasoningEffort ?? 'medium' })
      if (req.method === 'GET' && url.pathname.startsWith('/api/threads/') && url.pathname.split('/').length === 4) return json({ error: 'Thread not found' }, 404)
      if (req.method === 'GET' && url.pathname === `${base}/messages`) {
        if (url.searchParams.get('page') !== '1' || options.unpaged) return json(fake.rows.map(({ offPath: _off, ...row }) => row))
        const path = fake.rows.filter((r) => !r.offPath && !r.parentToolCallId).map(({ offPath: _off, ...row }) => row)
        const offset = Number(url.searchParams.get('offset') ?? 0)
        const limit = Number(url.searchParams.get('limit') ?? 20)
        const end = Math.min(path.length, offset + limit)
        return json({ messages: path.slice(offset, end), total: path.length, scope: 'active-path', missingMessageIds: [], offset, limit, hasMore: end < path.length, nextOffset: end < path.length ? end : null })
      }
      if (req.method === 'GET' && url.pathname === `${base}/run-status`) {
        if (options.statusDelayMs) {
          const delay = options.statusDelayMs
          setTimeout(() => json(runStatus(fake)), delay).unref?.()
          return
        }
        return json(runStatus(fake))
      }
      if (req.method === 'POST' && url.pathname === `${base}/send`) {
        if (fake.busy && options.steer) {
          fake.sends.push(parsed)
          fake.user(String(parsed.text), { metadata: { automated: true } })
          return json({ ok: true, threadId, steered: true }, 200)
        }
        if (fake.busy) return json({ error: 'Thread is busy' }, 409)
        fake.sends.push(parsed)
        fake.busy = true
        fake.outcome = null
        fake.user(String(parsed.text), { metadata: { automated: true } })
        fake.push('thread_generating', { id: threadId, isGenerating: true })
        reply(fake, String(parsed.text))
        return json({ ok: true, threadId, started: true }, 202)
      }
      if (url.pathname === '/api/handoff/tool-approvals') return json(req.method === 'GET' ? [] : { ok: true })
      return json({ error: `unexpected ${req.method} ${url.pathname}` }, 404)
    })
  })
  server.on('upgrade', (req, socket: Socket) => {
    const key = String(req.headers['sec-websocket-key'] ?? '')
    const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    sockets.add(socket)
    socket.on('data', (buf: Buffer) => fake.frames.push(...readClientFrames(buf)))
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve))
  fake.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return fake
}

/** A Cookrew transcript record list, the way the host writes one. */
export function transcriptOf(records: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return records.map((r, i) => ({ at: 1_000 + i, ...r }))
}
