// How the status feed asks herdr (herdr-status-ask.ts): over the server's
// socket, else by the CLI, and each answer says which. The feed keeps its
// short beat only for answers that cost no child process.
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { agentsFrom } from '../src/main/herdr-agent-status'
import { createStatusAsk } from '../src/main/herdr-status-ask'

const KEPT = ['HERDR_SOCKET_PATH', 'COOKREW_HERDR_SOCKET', 'PATH'] as const
const before = new Map<string, string | undefined>(KEPT.map((key) => [key, process.env[key]]))
let undo: Array<() => void> = []

afterEach(() => {
  for (const end of undo) end()
  undo = []
  for (const [key, value] of before) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

/** A folder of the test's own, short enough for a unix socket path. */
function folder(): string {
  const dir = mkdtempSync('/tmp/cookrew-ask-')
  undo.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A socket that answers like herdr: one line in, one line out, then closed. Its agents are in pane w1:p1. */
async function herdrSocket(dir: string): Promise<{ file: string; asked: string[] }> {
  const file = path.join(dir, 'herdr.sock')
  const asked: string[] = []
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8')
    socket.on('error', () => undefined)
    let buffer = ''
    socket.on('data', (chunk: string) => {
      buffer += chunk
      if (!buffer.includes('\n')) return
      const { id, method } = JSON.parse(buffer.slice(0, buffer.indexOf('\n'))) as { id: string; method: string }
      asked.push(method)
      const result =
        method === 'ping'
          ? { type: 'pong', protocol: 22 }
          : { type: 'agent_list', agents: [{ pane_id: 'w1:p1', agent_status: 'working', state_change_seq: 3 }] }
      socket.end(`${JSON.stringify({ id, result })}\n`)
    })
  })
  await new Promise<void>((listening) => server.listen(file, listening))
  undo.push(() => server.close())
  return { file, asked }
}

/** A `herdr` first on the PATH that prints a listing with its agent in pane cli:p9. */
function herdrCli(dir: string): void {
  const script = path.join(dir, 'herdr')
  writeFileSync(
    script,
    `#!/bin/sh\nprintf '%s\\n' '{"id":"cli:agent:list","result":{"type":"agent_list","agents":[{"pane_id":"cli:p9","agent_status":"idle","state_change_seq":1}]}}'\n`
  )
  chmodSync(script, 0o755)
  process.env.PATH = `${dir}${path.delimiter}${process.env.PATH ?? ''}`
}

/** Starting a child process takes seconds on a loaded machine: the tests that start one wait this long. */
const CHILD_MS = 20_000

// A unix socket and a shell script stand in for herdr here.
describe.skipIf(process.platform === 'win32')('createStatusAsk', { timeout: CHILD_MS + 5_000 }, () => {
  it('asks over the socket, and calls that answer cheap', async () => {
    const dir = folder()
    const herdr = await herdrSocket(dir)
    herdrCli(dir)
    process.env.HERDR_SOCKET_PATH = herdr.file
    delete process.env.COOKREW_HERDR_SOCKET
    const ask = createStatusAsk('cookrew-test', path.join(dir, 'none.toml'))

    const answer = await ask(['agent', 'list'], 2000)

    expect(answer.cheap).toBe(true)
    expect(agentsFrom(answer.text)).toEqual([{ paneId: 'w1:p1', status: 'working', seq: 3 }])
    expect(herdr.asked).toEqual(['ping', 'agent.list'])
  })

  it('asks the CLI when nothing listens on the socket, and says that it cost a child', async () => {
    const dir = folder()
    herdrCli(dir)
    process.env.HERDR_SOCKET_PATH = path.join(dir, 'nobody.sock')
    delete process.env.COOKREW_HERDR_SOCKET
    const ask = createStatusAsk('cookrew-test', path.join(dir, 'none.toml'))

    const answer = await ask(['agent', 'list'], CHILD_MS)

    expect(answer.cheap).toBe(false)
    expect(agentsFrom(answer.text)).toEqual([{ paneId: 'cli:p9', status: 'idle', seq: 1 }])
  })

  it('says of each answer how that one came', async () => {
    const dir = folder()
    const herdr = await herdrSocket(dir)
    herdrCli(dir)
    process.env.HERDR_SOCKET_PATH = herdr.file
    delete process.env.COOKREW_HERDR_SOCKET
    const ask = createStatusAsk('cookrew-test', path.join(dir, 'none.toml'))

    // `agent list --json` is a spelling the socket does not carry: the CLI's.
    expect((await ask(['agent', 'list', '--json'], CHILD_MS)).cheap).toBe(false)
    expect((await ask(['agent', 'list'], 2000)).cheap).toBe(true)
  })

  it('keeps every question with the CLI when the socket is switched off', async () => {
    const dir = folder()
    const herdr = await herdrSocket(dir)
    herdrCli(dir)
    process.env.HERDR_SOCKET_PATH = herdr.file
    process.env.COOKREW_HERDR_SOCKET = '0'
    const ask = createStatusAsk('cookrew-test', path.join(dir, 'none.toml'))

    const answer = await ask(['agent', 'list'], CHILD_MS)

    expect(answer.cheap).toBe(false)
    expect(agentsFrom(answer.text)).toEqual([{ paneId: 'cli:p9', status: 'idle', seq: 1 }])
    expect(herdr.asked).toEqual([])
  })

  it('rejects when herdr gives no answer either way', async () => {
    const dir = folder()
    // A PATH with no herdr on it, and nobody on the socket.
    process.env.PATH = dir
    process.env.HERDR_SOCKET_PATH = path.join(dir, 'nobody.sock')
    delete process.env.COOKREW_HERDR_SOCKET
    const ask = createStatusAsk('cookrew-test', path.join(dir, 'none.toml'))

    await expect(ask(['agent', 'list'], 2000)).rejects.toThrow()
  })
})
