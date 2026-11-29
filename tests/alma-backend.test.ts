// Alma as a hosted agent (cli/host/alma.mjs) against a FAKE Alma: the REST
// shapes are the ones a real thread on the owner's app answered (2026-11-27).
// The unit tests never touch the real server.

import { createServer, type Server } from 'node:http'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { AlmaBackend, AlmaApi, gatewayKey, gatewayProvider, lastRoute } from '../cli/host/alma.mjs'

interface Fake {
  server: Server
  url: string
  state: {
    answers: Array<Record<string, unknown>>
    stops: string[]
    sends: Array<Record<string, unknown>>
    creates: Array<Record<string, unknown>>
    puts: Array<Record<string, unknown>>
    approvals: Array<Record<string, unknown>>
    polls: number
  }
}

/** A fake Alma: one thread, one turn that streams a thought, a tool and a reply, then asks nothing. */
async function fakeAlma({ askApproval = false, threadModel = 'p1:model-a', shape = null, endState = 'done', providers = [] }: { askApproval?: boolean; threadModel?: string; shape?: 'rebuild' | 'parts' | 'blink' | null; endState?: 'done' | 'error'; providers?: unknown[] | null } = {}): Promise<Fake> {
  const state: Fake['state'] = { answers: [], stops: [], sends: [], creates: [], puts: [], approvals: askApproval ? [{ requestId: 'tool-approval-1', title: 'Bash', message: 'rm x', threadId: 't-1' }] : [], polls: 0 }
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    const json = (value: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const parsed = body ? JSON.parse(body) : undefined
      if (req.method === 'GET' && url.pathname === '/api/workspaces') return json([{ id: 'w-1', path: process.cwd() }])
      // Alma's provider list (0.4.1197 shape, trimmed): null = it fails to list.
      if (req.method === 'GET' && url.pathname === '/api/providers') return providers === null ? json({ error: 'boom' }, 500) : json(providers)
      if (req.method === 'POST' && url.pathname === '/api/workspaces') return json({ id: 'w-2', path: parsed.path, name: parsed.name }, 201)
      if (req.method === 'POST' && url.pathname === '/api/threads') {
        state.creates.push(parsed)
        // Real Alma (0.4.1197): a thread opened with no model reads null — Alma's default.
        return json({ id: 't-1', title: parsed.title, workspaceId: parsed.workspaceId, model: parsed.model ?? null, reasoningEffort: 'medium' }, 201)
      }
      if (req.method === 'GET' && url.pathname === '/api/threads/t-1') return json({ id: 't-1', model: threadModel, reasoningEffort: 'medium' })
      if (req.method === 'GET' && url.pathname === '/api/threads/missing') return json({ error: 'Thread not found' }, 404)
      if (req.method === 'PUT' && url.pathname === '/api/threads/t-1') {
        state.puts.push(parsed)
        return json({ id: 't-1', model: 'model' in parsed ? parsed.model : threadModel, reasoningEffort: parsed.reasoningEffort ?? 'medium' })
      }
      if (req.method === 'POST' && url.pathname === '/api/threads/t-1/send') {
        state.sends.push(parsed)
        state.polls = 0
        return json({ ok: true, threadId: 't-1', started: true }, 202)
      }
      if (req.method === 'GET' && url.pathname === '/api/threads/t-1/run-status') {
        state.polls += 1
        const done = state.polls > (shape ? 6 : 2)
        if (done && endState === 'error') return json({ id: 't-1', state: 'error', busy: false, error: 'provider said no', endedAt: new Date().toISOString(), reply: null })
        return json({ id: 't-1', state: done ? 'done' : 'running', busy: !done, ...(done ? { reply: { messageId: 'a-1', text: 'all done', turnEndReason: state.stops.length > 0 ? 'aborted' : 'stop' } } : { reply: null }) })
      }
      // A thread has nothing in it until the card sends: the host follows the
      // thread from its open on, so a turn shown before any send would be the
      // thread's own past, not this prompt.
      if (req.method === 'GET' && url.pathname === '/api/threads/t-1/messages' && state.sends.length === 0) return json([])
      if (req.method === 'GET' && url.pathname === '/api/threads/t-1/messages' && shape === 'rebuild') {
        // Alma's own shape while it streams: a FRESH message id on every poll,
        // the whole text so far inside it (the bug: printed again each poll).
        const words = 'the full path as its tooltip'.split(' ').slice(0, Math.min(6, Math.max(1, state.polls)))
        return json([
          { message: { id: 'u-1', role: 'user', parts: [{ type: 'text', text: 'hi' }] } },
          { message: { id: `a-${state.polls}`, role: 'assistant', parts: [{ type: 'step-start' }, { type: 'text', text: words.join(' ') }] } }
        ])
      }
      if (req.method === 'GET' && url.pathname === '/api/threads/t-1/messages' && shape === 'blink') {
        // Alma's list is a VIEW of a turn being rebuilt and it flickers: the
        // newest message is there, gone for a poll, then back with the same text.
        // A cursor that follows it down reprints the tail on the way back up.
        const second = state.polls % 2 === 0
        return json([
          { message: { id: 'u-1', role: 'user', parts: [{ type: 'text', text: 'hi' }] } },
          { message: { id: 'a-1', role: 'assistant', parts: [{ type: 'text', text: 'the card model' }] } },
          ...(second ? [{ message: { id: 'a-2', role: 'assistant', parts: [{ type: 'text', text: ' and the card itself.' }] } }] : [])
        ])
      }
      if (req.method === 'GET' && url.pathname === '/api/threads/t-1/messages' && shape === 'parts') {
        // One message, a tool between two text parts — which is the shape a real
        // card showed: the first part's length rewound the second one's cursor, so
        // every poll re-sent 'nd the card itself.' (owner, 2026-11-28).
        const parts = [
          { type: 'step-start' },
          { type: 'text', text: 'the card model' },
          { type: 'tool-Bash', toolCallId: 'call-1', state: 'input-available', input: { command: 'ls' } },
          ...(state.polls > 1 ? [{ type: 'step-start' }, { type: 'text', text: 'and the card itself.' }] : [])
        ]
        return json([{ message: { id: 'u-1', role: 'user', parts: [{ type: 'text', text: 'hi' }] } }, { message: { id: 'a-1', role: 'assistant', parts } }])
      }
      if (req.method === 'GET' && url.pathname === '/api/threads/t-1/messages') {
        const growing = state.polls > 1
        const parts = [
          { type: 'step-start' },
          { type: 'reasoning', text: growing ? 'thinking hard' : 'thinking' },
          { type: 'tool-Bash', toolCallId: 'call-1', state: growing ? 'output-available' : 'input-available', input: { command: 'ls', description: 'List files' }, output: growing ? { stdout: 'a.txt\n', stderr: '' } : undefined },
          ...(state.polls > 2 ? [{ type: 'step-start' }, { type: 'text', text: 'all done', state: 'done' }] : [])
        ]
        return json([{ message: { id: 'u-1', role: 'user', parts: [{ type: 'text', text: 'hi' }] } }, { message: { id: 'a-1', role: 'assistant', parts } }])
      }
      if (url.pathname === '/api/handoff/tool-approvals') {
        if (req.method === 'GET') return json(state.approvals)
        state.answers.push(parsed)
        state.approvals = state.approvals.filter((ask) => ask.requestId !== parsed.requestId)
        return json({ ok: true })
      }
      return json({ error: `unexpected ${req.method} ${url.pathname}` }, 404)
    })
  })
  // The stop socket: the handshake the host's ws.mjs expects, then frames it drops.
  server.on('upgrade', (req, socket) => {
    const key = String(req.headers['sec-websocket-key'] ?? '')
    const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    socket.on('data', (buf) => {
      // A masked text frame: unmask and record the JSON the host sent.
      const len = buf[1] & 0x7f
      const mask = buf.subarray(2, 6)
      const payload = buf.subarray(6, 6 + len).map((byte: number, i: number) => byte ^ mask[i % 4])
      state.stops.push(Buffer.from(payload).toString('utf8'))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as { port: number }
  return { server, url: `http://127.0.0.1:${address.port}`, state }
}

let running: Fake | null = null
afterEach(() => {
  running?.server.close()
  running = null
})

function events() {
  const seen: string[] = []
  return {
    seen,
    events: {
      session: ({ id, resumed }: { id: string; resumed: boolean }) => seen.push(`session:${id}:${resumed}`),
      model: ({ model, effort }: { model: string; effort: string }) => seen.push(`model:${model}:${effort}`),
      text: (message: string, text: string) => seen.push(`text:${message}:${text}`),
      thought: (_m: string, text: string) => seen.push(`thought:${text}`),
      tool: (id: string, title: string, about: string) => seen.push(`tool:${id}:${title}:${about}`),
      toolDone: (id: string, status: string, output: string) => seen.push(`toolDone:${id}:${status}:${output.trim()}`),
      permissionRecord: () => seen.push('permission'),
      permission: async () => { seen.push('asked'); return 0 },
      answered: (name: string) => seen.push(`answered:${name}`),
      notice: (m: string) => seen.push(`notice:${m}`),
      route: (r: { from: string | null; to: string | null }) => seen.push(`route:${r.from}>${r.to}`)
    }
  }
}

/** Every reply fragment the host handed the screen, in order. */
const printedText = (seen: string[]): string[] => seen.filter((e) => e.startsWith('text:')).map((e) => e.slice(e.indexOf(':', 5) + 1))

describe('Alma as a hosted agent', () => {
  it('opens a thread in this folder, sends, streams parts and ends on the turn-end reason', async () => {
    running = await fakeAlma()
    const { seen, events: sink } = events()
    const backend = new AlmaBackend({ baseUrl: running.url, model: 'p1:model-a', cwd: process.cwd(), events: sink })
    const opened = await backend.open({})
    expect(opened).toEqual({ id: 't-1', resumed: false })
    expect(running.state.creates[0]).toMatchObject({ workspaceId: 'w-1', model: 'p1:model-a' })
    expect(seen).toContain('session:t-1:false')
    expect(seen).toContain('model:p1:model-a:medium')
    const { stop } = await backend.prompt('hi')
    expect(stop).toBe('end_turn')
    expect(running.state.sends[0]).toMatchObject({ text: 'hi', model: 'p1:model-a' })
    expect(seen.filter((e) => e.startsWith('thought:'))).toEqual(['thought:thinking', 'thought: hard'])
    expect(seen.filter((e) => e.startsWith('tool:'))).toEqual(['tool:call-1:Bash:List files'])
    expect(seen.filter((e) => e.startsWith('toolDone:'))).toEqual(['toolDone:call-1:completed:a.txt'])
    expect(seen.filter((e) => e.startsWith('text:'))).toEqual(['text:a-1:all done'])
    backend.close()
  })

  it('prints a reply Alma rebuilds under a new id on every poll once, not once per poll', async () => {
    running = await fakeAlma({ shape: 'rebuild' })
    const { seen, events: sink } = events()
    const backend = new AlmaBackend({ baseUrl: running.url, cwd: process.cwd(), events: sink })
    await backend.open({})
    await backend.prompt('hi')
    const said = printedText(seen).join('')
    expect(said).toBe('the full path as its tooltip')
    expect(said.match(/full path/g)).toHaveLength(1)
    backend.close()
  })

  it('a second text part does not re-send the first one’s tail', async () => {
    running = await fakeAlma({ shape: 'parts' })
    const { seen, events: sink } = events()
    const backend = new AlmaBackend({ baseUrl: running.url, cwd: process.cwd(), events: sink })
    await backend.open({})
    await backend.prompt('hi')
    const said = printedText(seen).join('')
    expect(said).toBe('the card modeland the card itself.')
    expect(said.match(/and the card itself/g)).toHaveLength(1)
    backend.close()
  })

  it('a message that blinks out of Alma’s list does not reprint its tail on the way back', async () => {
    running = await fakeAlma({ shape: 'blink' })
    const { seen, events: sink } = events()
    const backend = new AlmaBackend({ baseUrl: running.url, cwd: process.cwd(), events: sink })
    await backend.open({})
    await backend.prompt('hi')
    const said = printedText(seen).join('')
    expect(said).toBe('the card model and the card itself.')
    expect(said.match(/and the card itself/g)).toHaveLength(1)
    backend.close()
  })

  it('resumes a thread by id, and refuses one Alma does not have', async () => {
    running = await fakeAlma()
    const { seen, events: sink } = events()
    const backend = new AlmaBackend({ baseUrl: running.url, cwd: process.cwd(), events: sink })
    expect(await backend.open({ resume: 't-1' })).toEqual({ id: 't-1', resumed: true })
    expect(seen).toContain('session:t-1:true')
    expect(running.state.creates).toEqual([])
    const other = new AlmaBackend({ baseUrl: running.url, cwd: process.cwd(), events: sink })
    await expect(other.open({ resume: 'missing' })).rejects.toThrow(/no thread missing/)
    backend.close()
    other.close()
  })

  it('an approval is a menu answer, and the action goes back to Alma', async () => {
    running = await fakeAlma({ askApproval: true })
    const { seen, events: sink } = events()
    const backend = new AlmaBackend({ baseUrl: running.url, cwd: process.cwd(), events: sink })
    await backend.open({})
    await backend.prompt('hi')
    expect(seen).toContain('permission')
    expect(seen).toContain('asked')
    expect(seen).toContain('answered:Allow once')
    expect(running.state.answers).toEqual([{ requestId: 'tool-approval-1', response: { action: 'allow_once' } }])
    // Answered once: the request left Alma's list and is never asked again.
    expect(running.state.approvals).toHaveLength(0)
    expect(running.state.answers).toHaveLength(1)
    backend.close()
  })

  it("stopping sends stop_generation over Alma's socket, and the turn ends interrupted", async () => {
    running = await fakeAlma()
    const { events: sink } = events()
    const backend = new AlmaBackend({ baseUrl: running.url, cwd: process.cwd(), events: sink })
    await backend.open({})
    const turn = backend.prompt('hi')
    await new Promise((r) => setTimeout(r, 500))
    expect(await backend.cancel()).toBe(true)
    await new Promise((r) => setTimeout(r, 150))
    expect(running.state.stops.join('')).toContain('stop_generation')
    // Alma says `aborted`; the transcript speaks ACP, where a stop is `cancelled`
    // (hosted-trace.ts reads that as interrupted; `aborted` once read as done).
    expect((await turn).stop).toBe('cancelled')
    backend.close()
  })

  it('a turn Alma ends in error is an error stop with its words, never a done one', async () => {
    running = await fakeAlma({ endState: 'error' })
    const { events: sink } = events()
    const backend = new AlmaBackend({ baseUrl: running.url, cwd: process.cwd(), events: sink })
    await backend.open({})
    expect(await backend.prompt('hi')).toEqual({ stop: 'error', error: 'provider said no' })
    backend.close()
  })

  it("a thread remembers its model; a card's own model is set on the thread", async () => {
    running = await fakeAlma({ threadModel: 'p1:model-a' })
    const { events: sink } = events()
    const backend = new AlmaBackend({ baseUrl: running.url, model: 'p2:model-b', effort: 'high', cwd: process.cwd(), events: sink })
    await backend.open({ resume: 't-1' })
    expect(running.state.puts[0]).toMatchObject({ model: 'p2:model-b' })
    expect(running.state.puts[1]).toMatchObject({ reasoningEffort: 'high' })
    backend.close()
  })

  // A ROUTED card (route-env.ts alma): the gateway's model and --gateway; the
  // thread runs on the provider Alma keeps for that gateway (measured
  // 2026-11-29: `Magpie · …` at http://127.0.0.1:3425/v1).
  const PROVIDERS = [
    { id: 'p-own', name: 'OPC', enabled: true, baseURL: 'https://51kik.com/v1' },
    { id: 'p-off', name: 'Magpie (old)', enabled: false, baseURL: 'http://127.0.0.1:3425/v1' },
    { id: 'p-magpie', name: 'Magpie · OPC', enabled: true, baseURL: 'http://localhost:3425/v1/' }
  ]

  it("a routed card's thread runs on Alma's provider for the gateway", async () => {
    running = await fakeAlma({ providers: PROVIDERS })
    const { seen, events: sink } = events()
    const backend = new AlmaBackend({ baseUrl: running.url, model: 'group/smart', gateway: 'http://127.0.0.1:3425/v1', cwd: process.cwd(), events: sink })
    await backend.open({})
    // Opened on Alma's own default first, then moved: the switch is written down for a later direct spawn.
    expect(running.state.creates[0]).not.toHaveProperty('model')
    expect(running.state.puts[0]).toEqual({ model: 'p-magpie:group/smart' })
    expect(seen).toContain('route:null>p-magpie:group/smart')
    expect(seen).toContain('model:p-magpie:group/smart:medium')
    expect(seen.some((e) => e.startsWith('notice:'))).toBe(false)
    await backend.prompt('hi')
    expect(running.state.sends[0]).toMatchObject({ model: 'p-magpie:group/smart' })
    backend.close()
  })

  it('a routed card resumes its thread onto the gateway provider', async () => {
    running = await fakeAlma({ threadModel: 'p-own:DeepSeek', providers: PROVIDERS })
    const { events: sink } = events()
    const backend = new AlmaBackend({ baseUrl: running.url, model: 'auto/claude-opus-5-5', gateway: 'http://127.0.0.1:3425/v1', cwd: process.cwd(), events: sink })
    await backend.open({ resume: 't-1' })
    expect(running.state.puts[0]).toMatchObject({ model: 'p-magpie:auto/claude-opus-5-5' })
    backend.close()
  })

  it("a routed card's next route keeps the thread's own model as the one to go back to", async () => {
    running = await fakeAlma({ threadModel: 'p-magpie:group/smart', providers: PROVIDERS })
    const { seen, events: sink } = events()
    const backend = new AlmaBackend({ baseUrl: running.url, model: 'auto/claude-opus-5-5', gateway: 'http://127.0.0.1:3425/v1', cwd: process.cwd(), events: sink })
    await backend.open({ resume: 't-1', history: [{ t: 'route', from: 'p-own:DeepSeek', to: 'p-magpie:group/smart' }] })
    expect(running.state.puts[0]).toEqual({ model: 'p-magpie:auto/claude-opus-5-5' })
    expect(seen).toContain('route:p-own:DeepSeek>p-magpie:auto/claude-opus-5-5')
    backend.close()
  })

  it('a card set back to direct puts its thread back on the model it had before the route', async () => {
    running = await fakeAlma({ threadModel: 'p-magpie:group/smart', providers: null })
    const { seen, events: sink } = events()
    const backend = new AlmaBackend({ baseUrl: running.url, cwd: process.cwd(), events: sink })
    await backend.open({ resume: 't-1', history: [{ t: 'model', model: 'p-magpie:group/smart' }, { t: 'route', from: 'p-own:DeepSeek', to: 'p-magpie:group/smart' }] })
    expect(running.state.puts[0]).toEqual({ model: 'p-own:DeepSeek' })
    expect(seen).toContain('route:p-own:DeepSeek>null')
    expect(seen.find((e) => e.startsWith("notice:back on the thread's own model (p-own:DeepSeek)"))).toBeDefined()
    backend.close()
  })

  it("a thread that was on Alma's default goes back to it (model null)", async () => {
    running = await fakeAlma({ threadModel: 'p-magpie:group/smart' })
    const { seen, events: sink } = events()
    const backend = new AlmaBackend({ baseUrl: running.url, cwd: process.cwd(), events: sink })
    await backend.open({ resume: 't-1', history: [{ t: 'route', from: null, to: 'p-magpie:group/smart' }] })
    expect(running.state.puts[0]).toEqual({ model: null })
    expect(seen).toContain('route:null>null')
    expect(seen.find((e) => e.startsWith("notice:back on the thread's own model (Alma's default)"))).toBeDefined()
    backend.close()
  })

  it('a model picked in the Alma app since the route is the person’s, and a direct spawn leaves it', async () => {
    for (const history of [[{ t: 'route', from: 'p-own:DeepSeek', to: 'p-magpie:group/smart' }], [{ t: 'route', from: 'p-own:DeepSeek', to: null }], []]) {
      running = await fakeAlma({ threadModel: 'p-other:picked' })
      const { seen, events: sink } = events()
      const backend = new AlmaBackend({ baseUrl: running.url, cwd: process.cwd(), events: sink })
      await backend.open({ resume: 't-1', history })
      expect(running.state.puts).toEqual([])
      expect(seen.some((e) => e.startsWith('route:'))).toBe(false)
      backend.close()
      running.server.close()
      running = null
    }
    expect(lastRoute([{ t: 'route', from: 'a', to: 'b' }, { t: 'model' }, { t: 'route', from: 'a', to: null }])).toEqual({ t: 'route', from: 'a', to: null })
    expect(lastRoute(undefined)).toBeNull()
  })

  it('with no provider for the gateway the card says so and runs on the thread’s own model, never a made-up id', async () => {
    for (const providers of [[PROVIDERS[0], PROVIDERS[1]], null]) {
      running = await fakeAlma({ providers })
      const { seen, events: sink } = events()
      const backend = new AlmaBackend({ baseUrl: running.url, model: 'group/smart', gateway: 'http://127.0.0.1:3425/v1', cwd: process.cwd(), events: sink })
      await backend.open({})
      expect(running.state.creates[0]).not.toHaveProperty('model')
      expect(running.state.puts).toEqual([])
      expect(seen.find((e) => e.startsWith('notice:not routed:'))).toBeDefined()
      backend.close()
      running.server.close()
      running = null
    }
  })

  it('a card that is not routed never asks for the providers', async () => {
    running = await fakeAlma({ providers: null })
    const { seen, events: sink } = events()
    const backend = new AlmaBackend({ baseUrl: running.url, model: 'p1:model-a', cwd: process.cwd(), events: sink })
    await backend.open({})
    expect(running.state.creates[0]).toMatchObject({ model: 'p1:model-a' })
    expect(seen.some((e) => e.startsWith('notice:'))).toBe(false)
    backend.close()
  })

  it('the gateway matches by address: every loopback name, no trailing slash, the port kept', () => {
    expect(gatewayKey('http://localhost:3425/v1/')).toBe(gatewayKey('http://127.0.0.1:3425/v1'))
    expect(gatewayKey('http://[::1]:3425/v1')).toBe(gatewayKey('http://127.0.0.1:3425/v1'))
    expect(gatewayKey('http://127.0.0.1:3426/v1')).not.toBe(gatewayKey('http://127.0.0.1:3425/v1'))
    expect(gatewayKey('http://127.0.0.1:3425')).not.toBe(gatewayKey('http://127.0.0.1:3425/v1'))
    expect(gatewayKey('not a url')).toBeNull()
    expect(gatewayProvider(PROVIDERS, 'http://127.0.0.1:3425/v1')?.id).toBe('p-magpie')
    expect(gatewayProvider(PROVIDERS, 'http://127.0.0.1:9999/v1')).toBeNull()
    expect(gatewayProvider({ not: 'a list' }, 'http://127.0.0.1:3425/v1')).toBeNull()
  })

  it('an Alma that is not running says so, in the words a person can act on', async () => {
    const api = new AlmaApi('http://127.0.0.1:9')
    await expect(api.request('/api/health', { timeoutMs: 800 })).rejects.toThrow()
  })
})
