// HERDR'S ANSWERS OVER ITS SOCKET (herdr-socket.ts): which commands are
// questions, what comes back for each, and what goes to the CLI instead:
// everything that changes something, and every question the socket left
// unanswered. A server of the test's own stands in for herdr.
import { mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseEnvelope, parsePaneListStrict, type AsyncCliRunner } from '../src/main/herdr-host-multiplexer'
import {
  createSocketHerdrRunner,
  questionFor,
  SOCKET_DISTRUST_MS,
  SOCKET_REQUESTS_AT_ONCE,
  SOCKET_UNREACHABLE_MS
} from '../src/main/herdr-socket'
import { herdrSocketPath } from '../src/main/herdr-session-claim'

interface Asked {
  id: string
  method: string
  params: Record<string, unknown>
}

type Reply = (asked: Asked, socket: net.Socket) => void

const answer = (asked: Asked, result: Record<string, unknown>): string => `${JSON.stringify({ id: asked.id, result })}\n`
const refusal = (asked: Asked, code: string, message: string): string => `${JSON.stringify({ id: asked.id, error: { code, message } })}\n`

const PANES = [
  { pane_id: 'w1:p1', label: 'cookrew_a', scroll: { offset_from_bottom: 0, max_offset_from_bottom: 12 } },
  { pane_id: 'w1:p2', label: null }
]

/** What herdr says to each question, unless a test says otherwise. */
const herdrSays: Reply = (asked, socket) => {
  if (asked.method === 'ping') socket.end(answer(asked, { type: 'pong', protocol: 22 }))
  else if (asked.method === 'pane.list') socket.end(answer(asked, { type: 'pane_list', panes: PANES }))
  else if (asked.method === 'pane.read') socket.end(answer(asked, { type: 'pane_read', read: { pane_id: asked.params.pane_id, text: 'row 1\nrow 2 ✓\n' } }))
  else if (asked.method === 'agent.get') socket.end(refusal(asked, 'agent_not_found', `agent target ${String(asked.params.target)} not found`))
  else socket.end(answer(asked, { type: 'other' }))
}

let stop: Array<() => void> = []

afterEach(() => {
  for (const end of stop) end()
  stop = []
})

/** A socket of the test's own that answers like herdr: one line in, one line out, then closed. */
async function fakeHerdr(reply: Reply = herdrSays): Promise<{ path: string; asked: Asked[]; open: () => number }> {
  const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-sock-'))
  const file = process.platform === 'win32' ? `\\\\.\\pipe\\cookrew-sock-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}` : path.join(dir, 'herdr.sock')
  const asked: Asked[] = []
  const sockets = new Set<net.Socket>()
  const server = net.createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => undefined)
    let buffer = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      buffer += chunk
      const at = buffer.indexOf('\n')
      if (at < 0) return
      const request = JSON.parse(buffer.slice(0, at)) as Asked
      buffer = ''
      asked.push(request)
      reply(request, socket)
    })
  })
  await new Promise<void>((listening) => server.listen(file, listening))
  stop.push(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { path: file, asked, open: () => sockets.size }
}

/** A CLI that records what it was given and answers with the test's words. */
function fakeCli(says: (args: string[]) => string = () => 'from the cli'): { run: AsyncCliRunner; calls: string[][] } {
  const calls: string[][] = []
  return {
    calls,
    run: async (args) => {
      calls.push(args)
      return says(args)
    }
  }
}

const questions = (asked: readonly Asked[]): string[] => asked.filter((a) => a.method !== 'ping').map((a) => a.method)

describe('which commands are questions', () => {
  it('carries the listings and the gets, in the shapes the daemon writes', () => {
    expect(questionFor(['pane', 'list'])).toEqual({ method: 'pane.list', params: {} })
    expect(questionFor(['agent', 'list'])).toEqual({ method: 'agent.list', params: {} })
    expect(questionFor(['tab', 'list'])).toEqual({ method: 'tab.list', params: {} })
    expect(questionFor(['workspace', 'list'])).toEqual({ method: 'workspace.list', params: {} })
    expect(questionFor(['agent', 'get', 'w2:p7'])).toEqual({ method: 'agent.get', params: { target: 'w2:p7' } })
    expect(questionFor(['tab', 'get', 'w2:t3'])).toEqual({ method: 'tab.get', params: { tab_id: 'w2:t3' } })
    expect(questionFor(['pane', 'process-info', '--pane', 'w2:p7'])).toEqual({ method: 'pane.process_info', params: { pane_id: 'w2:p7' } })
  })

  it('carries a pane read with its source named herdr\'s way, and its line count as a number', () => {
    expect(questionFor(['pane', 'read', 'w2:p7', '--source', 'recent'])).toMatchObject({ method: 'pane.read', params: { pane_id: 'w2:p7', source: 'recent' } })
    expect(questionFor(['pane', 'read', 'w2:p7', '--source', 'recent-unwrapped'])).toMatchObject({ params: { pane_id: 'w2:p7', source: 'recent_unwrapped' } })
    expect(questionFor(['pane', 'read', 'w2:p7', '--source', 'recent-unwrapped', '--lines', '40'])).toMatchObject({
      params: { pane_id: 'w2:p7', source: 'recent_unwrapped', lines: 40 }
    })
  })

  it('leaves to the CLI every command that changes something, and every spelling it was not compared in', () => {
    const notCarried: string[][] = [
      ['pane', 'close', 'w2:p7'],
      ['pane', 'rename', 'w2:p7', 'cookrew_a'],
      ['pane', 'send-text', 'w2:p7', 'words'],
      ['pane', 'send-keys', 'w2:p7', 'enter'],
      ['pane', 'split', '--direction', 'right', '--cwd', '/tmp'],
      ['pane', 'report-agent', 'w2:p7', '--source', 'cookrew'],
      ['agent', 'rename', 'w2:p7', '--clear'],
      ['agent', 'prompt', 'w2:p7', 'words'],
      ['tab', 'rename', 'w2:t3', 'label'],
      ['tab', 'close', 'w2:t3'],
      ['workspace', 'create', '--cwd', '/tmp'],
      ['server', 'stop'],
      ['server', 'reload-config'],
      ['session', 'list', '--json'],
      // Questions, in a spelling nobody compared with the CLI.
      ['pane', 'list', '--workspace', 'w1'],
      ['pane', 'process-info', 'w2:p7'],
      ['pane', 'read', 'w2:p7'],
      ['pane', 'read', 'w2:p7', '--source', 'everything'],
      ['pane', 'read', 'w2:p7', '--source', 'recent', '--lines', 'many'],
      ['pane', 'read', 'w2:p7', '--source', 'recent', '--format', 'ansi'],
      ['pane', 'read', '--source', 'recent', 'w2:p7'],
      ['agent', 'get', '--json'],
      ['agent', 'get'],
      []
    ]
    for (const args of notCarried) expect(questionFor(args), args.join(' ')).toBeNull()
  })
})

describe('where the session\'s server listens', () => {
  it('is herdr.sock in the session\'s directory, and an explicit socket path first', () => {
    expect(herdrSocketPath('cookrew', { HOME: '/home/me' })).toBe(path.join('/home/me', '.config', 'herdr', 'sessions', 'cookrew', 'herdr.sock'))
    expect(herdrSocketPath('cookrew', { HOME: '/home/me', XDG_CONFIG_HOME: '/cfg' })).toBe(path.join('/cfg', 'herdr', 'sessions', 'cookrew', 'herdr.sock'))
    expect(herdrSocketPath('cookrew', { HOME: '/home/me', HERDR_SOCKET_PATH: '/run/x.sock' })).toBe('/run/x.sock')
    expect(herdrSocketPath('cookrew', {})).toBeNull()
  })
})

describe('a question is answered over the socket', () => {
  it('hands the envelope to its reader as it came, with no child process', async () => {
    const herdr = await fakeHerdr()
    const cli = fakeCli()
    const run = createSocketHerdrRunner({ socketPath: () => herdr.path, fallback: cli.run })
    const raw = await run(['pane', 'list'], 3000)
    expect(parsePaneListStrict(raw)).toEqual(PANES)
    expect(parseEnvelope(raw)?.type).toBe('pane_list')
    expect(cli.calls).toEqual([])
    expect(questions(herdr.asked)).toEqual(['pane.list'])
  })

  it('greets the server once, not before every question', async () => {
    const herdr = await fakeHerdr()
    const run = createSocketHerdrRunner({ socketPath: () => herdr.path, fallback: fakeCli().run })
    await run(['pane', 'list'], 3000)
    await run(['agent', 'list'], 3000)
    await run(['pane', 'list'], 3000)
    expect(herdr.asked.map((a) => a.method)).toEqual(['ping', 'pane.list', 'agent.list', 'pane.list'])
  })

  it('answers a pane read with the text alone, as the CLI prints it', async () => {
    const herdr = await fakeHerdr()
    const run = createSocketHerdrRunner({ socketPath: () => herdr.path, fallback: fakeCli().run })
    expect(await run(['pane', 'read', 'w1:p1', '--source', 'recent', '--lines', '2'], 5000)).toBe('row 1\nrow 2 ✓\n')
    expect(herdr.asked.at(-1)).toMatchObject({ method: 'pane.read', params: { pane_id: 'w1:p1', source: 'recent', lines: 2 } })
  })

  it('takes an answer that comes in pieces', async () => {
    const herdr = await fakeHerdr((asked, socket) => {
      if (asked.method === 'ping') return herdrSays(asked, socket)
      const whole = answer(asked, { type: 'pane_list', panes: PANES })
      socket.write(whole.slice(0, 20))
      setTimeout(() => socket.end(whole.slice(20)), 15)
    })
    const run = createSocketHerdrRunner({ socketPath: () => herdr.path, fallback: fakeCli().run })
    expect(parsePaneListStrict(await run(['pane', 'list'], 3000))).toEqual(PANES)
  })

  it('refuses in the CLI\'s words when herdr refuses, without asking the CLI too', async () => {
    const herdr = await fakeHerdr()
    const cli = fakeCli()
    const run = createSocketHerdrRunner({ socketPath: () => herdr.path, fallback: cli.run })
    const error = await run(['agent', 'get', 'w9:p9'], 3000).then(
      () => null,
      (e: Error & { code?: unknown; stderr?: unknown }) => e
    )
    expect(error?.message).toMatch(/^Command failed: herdr agent get w9:p9\n\{.*"code":"agent_not_found".*\}\n$/)
    expect(error?.code).toBe(1)
    expect(cli.calls).toEqual([])
  })

  it('tells who asked how each question went', async () => {
    const herdr = await fakeHerdr()
    const seen: string[] = []
    const run = createSocketHerdrRunner({ socketPath: () => herdr.path, fallback: fakeCli().run, observe: (args) => seen.push(args.join(' ')) })
    await run(['pane', 'list'], 3000)
    await run(['pane', 'close', 'w1:p1'], 3000)
    expect(seen).toEqual(['pane list'])
  })

  it('keeps at most a few questions before herdr at one time', async () => {
    // Asked and not yet answered: what herdr has before it.
    let unanswered = 0
    let most = 0
    const herdr = await fakeHerdr((asked, socket) => {
      if (asked.method === 'ping') return herdrSays(asked, socket)
      unanswered += 1
      most = Math.max(most, unanswered)
      setTimeout(() => {
        unanswered -= 1
        socket.end(answer(asked, { type: 'pane_list', panes: PANES }))
      }, 20)
    })
    const run = createSocketHerdrRunner({ socketPath: () => herdr.path, fallback: fakeCli().run })
    const all = await Promise.all(Array.from({ length: 14 }, () => run(['pane', 'list'], 3000)))
    expect(all.every((raw) => parsePaneListStrict(raw) !== null)).toBe(true)
    expect(most).toBe(SOCKET_REQUESTS_AT_ONCE)
    expect(questions(herdr.asked)).toHaveLength(14)
  })
})

describe('what the socket does not answer goes to the CLI', () => {
  it('runs the CLI for a command that changes something, with its arguments, bound and signal', async () => {
    const herdr = await fakeHerdr()
    const given: unknown[][] = []
    const signal = new AbortController().signal
    const run = createSocketHerdrRunner({
      socketPath: () => herdr.path,
      fallback: async (...call) => {
        given.push(call)
        return 'closed'
      }
    })
    expect(await run(['pane', 'close', 'w1:p1'], 5000, signal)).toBe('closed')
    expect(given).toEqual([[['pane', 'close', 'w1:p1'], 5000, signal]])
    expect(herdr.asked).toEqual([])
  })

  it('runs the CLI when nothing listens, and leaves the socket alone for a moment', async () => {
    let now = 1_000_000
    let connects = 0
    const cli = fakeCli()
    const missing = path.join(tmpdir(), `cookrew-no-such-${process.pid}`, 'herdr.sock')
    const run = createSocketHerdrRunner({
      socketPath: () => missing,
      fallback: cli.run,
      now: () => now,
      connect: (file) => {
        connects += 1
        return net.createConnection(file)
      }
    })
    expect(await run(['pane', 'list'], 3000)).toBe('from the cli')
    expect(await run(['pane', 'list'], 3000)).toBe('from the cli')
    expect(connects).toBe(1)
    now += SOCKET_UNREACHABLE_MS + 1
    expect(await run(['pane', 'list'], 3000)).toBe('from the cli')
    expect(connects).toBe(2)
    expect(cli.calls).toHaveLength(3)
  })

  it('goes back to the socket once a server listens again', async () => {
    let now = 1_000_000
    let file = path.join(tmpdir(), `cookrew-no-such-${process.pid}`, 'herdr.sock')
    const cli = fakeCli()
    const run = createSocketHerdrRunner({ socketPath: () => file, fallback: cli.run, now: () => now })
    expect(await run(['pane', 'list'], 3000)).toBe('from the cli')
    file = (await fakeHerdr()).path
    now += SOCKET_UNREACHABLE_MS + 1
    expect(parsePaneListStrict(await run(['pane', 'list'], 3000))).toEqual(PANES)
    expect(cli.calls).toHaveLength(1)
  })

  it('runs the CLI when the server hangs up before its answer', async () => {
    const herdr = await fakeHerdr((asked, socket) => (asked.method === 'ping' ? herdrSays(asked, socket) : socket.destroy()))
    const cli = fakeCli()
    const run = createSocketHerdrRunner({ socketPath: () => herdr.path, fallback: cli.run })
    expect(await run(['pane', 'list'], 3000)).toBe('from the cli')
    expect(cli.calls).toEqual([['pane', 'list']])
  })

  it('runs the CLI for an answer that is not an envelope, and distrusts the socket for a while', async () => {
    let now = 1_000_000
    const herdr = await fakeHerdr((asked, socket) => (asked.method === 'ping' ? herdrSays(asked, socket) : socket.end('not json at all\n')))
    const cli = fakeCli()
    const run = createSocketHerdrRunner({ socketPath: () => herdr.path, fallback: cli.run, now: () => now })
    expect(await run(['pane', 'read', 'w1:p1', '--source', 'recent'], 3000)).toBe('from the cli')
    const askedThen = herdr.asked.length
    expect(await run(['pane', 'list'], 3000)).toBe('from the cli')
    expect(herdr.asked.length).toBe(askedThen)
    now += SOCKET_DISTRUST_MS + 1
    await run(['pane', 'list'], 3000)
    expect(herdr.asked.length).toBeGreaterThan(askedThen)
  })

  it('runs the CLI, from then on, for a question this herdr does not take in this shape', async () => {
    const herdr = await fakeHerdr((asked, socket) => {
      if (asked.method === 'tab.list') socket.end(refusal(asked, 'invalid_request', 'invalid request: unknown variant `tab.list`'))
      else herdrSays(asked, socket)
    })
    const cli = fakeCli()
    const run = createSocketHerdrRunner({ socketPath: () => herdr.path, fallback: cli.run })
    expect(await run(['tab', 'list'], 3000)).toBe('from the cli')
    expect(await run(['tab', 'list'], 3000)).toBe('from the cli')
    expect(questions(herdr.asked)).toEqual(['tab.list'])
    // The other questions still go over the socket.
    expect(parsePaneListStrict(await run(['pane', 'list'], 3000))).toEqual(PANES)
    expect(cli.calls).toEqual([['tab', 'list'], ['tab', 'list']])
  })

  it('runs the CLI when what answers there is not herdr', async () => {
    const herdr = await fakeHerdr((asked, socket) => socket.end(answer(asked, { type: 'hello' })))
    const cli = fakeCli()
    const run = createSocketHerdrRunner({ socketPath: () => herdr.path, fallback: cli.run })
    expect(await run(['pane', 'list'], 3000)).toBe('from the cli')
    expect(await run(['pane', 'list'], 3000)).toBe('from the cli')
    expect(herdr.asked.map((a) => a.method)).toEqual(['ping'])
  })

  it('runs the CLI when there is no telling where the server listens', async () => {
    const cli = fakeCli()
    const run = createSocketHerdrRunner({ socketPath: () => null, fallback: cli.run })
    expect(await run(['pane', 'list'], 3000)).toBe('from the cli')
  })
})

describe('silence and endings', () => {
  it('ends a question herdr never answers at its bound, as the CLI would, and asks the CLI nothing', async () => {
    const herdr = await fakeHerdr((asked, socket) => {
      if (asked.method === 'ping') herdrSays(asked, socket)
    })
    const cli = fakeCli()
    const run = createSocketHerdrRunner({ socketPath: () => herdr.path, fallback: cli.run })
    const error = await run(['pane', 'list'], 40).then(
      () => null,
      (e: Error & { killed?: boolean; signal?: string }) => e
    )
    expect(error?.killed).toBe(true)
    expect(error?.signal).toBe('SIGKILL')
    expect(cli.calls).toEqual([])
  })

  it('does not take a hold of the thread for silence', async () => {
    const herdr = await fakeHerdr()
    const cli = fakeCli()
    let holdMs = 0
    const run = createSocketHerdrRunner({
      socketPath: () => herdr.path,
      fallback: cli.run,
      connect: (file) => {
        const socket = net.createConnection(file)
        // The thread is held right after the question is put, before the loop turns to read anything.
        const ms = holdMs
        holdMs = 0
        if (ms > 0) {
          process.nextTick(() => {
            const until = Date.now() + ms
            while (Date.now() < until);
          })
        }
        return socket
      }
    })
    await run(['pane', 'list'], 1000)
    // Held for 200 ms, four times the question's bound: the answer comes as soon as the loop turns.
    holdMs = 200
    expect(parsePaneListStrict(await run(['pane', 'list'], 50))).toEqual(PANES)
    // And twice in a row: a held thread is no reason to distrust the socket.
    holdMs = 200
    await run(['pane', 'list'], 50)
    holdMs = 200
    await run(['pane', 'list'], 50)
    expect(cli.calls).toEqual([])
    expect(questions(herdr.asked)).toEqual(['pane.list', 'pane.list', 'pane.list', 'pane.list'])
  })

  it('still ends a question at its bound when the thread was held and no answer comes', async () => {
    const herdr = await fakeHerdr((asked, socket) => {
      if (asked.method === 'ping') herdrSays(asked, socket)
    })
    const cli = fakeCli()
    let holdMs = 0
    const run = createSocketHerdrRunner({
      socketPath: () => herdr.path,
      fallback: cli.run,
      connect: (file) => {
        const socket = net.createConnection(file)
        const ms = holdMs
        holdMs = 0
        if (ms > 0) {
          process.nextTick(() => {
            const until = Date.now() + ms
            while (Date.now() < until);
          })
        }
        return socket
      }
    })
    holdMs = 0
    const started = Date.now()
    const first = await run(['pane', 'list'], 60).then(
      () => null,
      (e: Error & { signal?: string }) => e
    )
    expect(first?.signal).toBe('SIGKILL')
    const unheld = Date.now() - started
    expect(unheld).toBeGreaterThanOrEqual(55)
    expect(unheld).toBeLessThan(400)
    expect(cli.calls).toEqual([])
  })

  it('leaves no timer behind a question that was answered', async () => {
    const herdr = await fakeHerdr()
    const run = createSocketHerdrRunner({ socketPath: () => herdr.path, fallback: fakeCli().run })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await run(['pane', 'list'], 5000)
      await run(['pane', 'read', 'w1:p1', '--source', 'visible'], 5000)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('distrusts a socket that stayed silent twice in a row', async () => {
    const herdr = await fakeHerdr((asked, socket) => {
      if (asked.method === 'ping') herdrSays(asked, socket)
    })
    const cli = fakeCli()
    const run = createSocketHerdrRunner({ socketPath: () => herdr.path, fallback: cli.run })
    await run(['pane', 'list'], 30).catch(() => undefined)
    await run(['pane', 'list'], 30).catch(() => undefined)
    expect(await run(['pane', 'list'], 30)).toBe('from the cli')
    expect(questions(herdr.asked)).toHaveLength(2)
  })

  it('asks nothing for a caller that already gave up', async () => {
    const herdr = await fakeHerdr()
    const cli = fakeCli()
    const run = createSocketHerdrRunner({ socketPath: () => herdr.path, fallback: cli.run })
    const gone = new AbortController()
    gone.abort()
    await expect(run(['pane', 'list'], 3000, gone.signal)).rejects.toThrow(/aborted before spawn/)
    expect(herdr.asked).toEqual([])
    expect(cli.calls).toEqual([])
  })

  it('lets go of the socket when its caller gives up mid-question', async () => {
    const herdr = await fakeHerdr((asked, socket) => {
      if (asked.method === 'ping') herdrSays(asked, socket)
    })
    const cli = fakeCli()
    const run = createSocketHerdrRunner({ socketPath: () => herdr.path, fallback: cli.run })
    const giveUp = new AbortController()
    const pending = run(['pane', 'list'], 5000, giveUp.signal)
    await new Promise((r) => setTimeout(r, 30))
    giveUp.abort()
    const error = await pending.then(
      () => null,
      (e: Error & { signal?: string }) => e
    )
    expect(error?.signal).toBe('SIGTERM')
    await new Promise((r) => setTimeout(r, 30))
    expect(herdr.open()).toBe(0)
    expect(cli.calls).toEqual([])
  })
})
