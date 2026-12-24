// `cookrew mcp` (cli/cookrew-mcp.mjs): MCP over stdio, each tool call one
// `artifact` request on the app's socket carrying the pane's identity.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

interface Seen { terminalId: string; cmd: string; args: string[] }

let dir: string
/** The app's socket: a file, or on Windows a named pipe, as in src/main/cli-transport.ts. */
let socketAt: string
let server: net.Server
let seen: Seen[]
let child: ChildProcessWithoutNullStreams | null = null

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'mcp-shim-'))
  socketAt = process.platform === 'win32' ? `\\\\.\\pipe\\${path.basename(dir)}` : path.join(dir, 's.sock')
  seen = []
  server = net.createServer((socket) => {
    let buffer = ''
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8')
      const newline = buffer.indexOf('\n')
      if (newline === -1) return
      const request = JSON.parse(buffer.slice(0, newline)) as Seen & { id: string }
      seen.push({ terminalId: request.terminalId, cmd: request.cmd, args: request.args })
      const output = request.args[0] === 'tools'
        ? JSON.stringify([{ name: 'whoami', description: 'w', inputSchema: { type: 'object' } }])
        : request.args[0] === 'artifact_read'
          ? JSON.stringify({ isError: true, result: { error: 'not_found', message: 'No artifact' } })
          : JSON.stringify({ isError: false, result: { person: 'owner', input: JSON.parse(request.args[1]) } })
      socket.end(JSON.stringify({ id: request.id, ok: true, output }) + '\n')
    })
  })
  await new Promise<void>((resolve) => server.listen(socketAt, resolve))
})

afterEach(async () => {
  child?.kill()
  child = null
  await new Promise<void>((resolve) => server.close(() => resolve()))
  rmSync(dir, { recursive: true, force: true })
})

function start(): { send: (m: unknown) => void; next: () => Promise<Record<string, unknown>> } {
  child = spawn(process.execPath, [path.join(__dirname, '..', 'cli', 'cookrew.mjs'), 'mcp'], {
    env: { ...process.env, COOKREW_SOCKET: socketAt, COOKREW_TERMINAL_ID: 'term-7', COOKREW_CLI_WAIT_MS: '0' }
  })
  const lines: string[] = []
  const waiting: Array<(line: string) => void> = []
  let buffer = ''
  child.stdout.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    for (let i = buffer.indexOf('\n'); i !== -1; i = buffer.indexOf('\n')) {
      const line = buffer.slice(0, i)
      buffer = buffer.slice(i + 1)
      const take = waiting.shift()
      if (take) take(line)
      else lines.push(line)
    }
  })
  return {
    send: (m) => child!.stdin.write(JSON.stringify(m) + '\n'),
    next: () => new Promise((resolve) => {
      const line = lines.shift()
      if (line !== undefined) resolve(JSON.parse(line))
      else waiting.push((l) => resolve(JSON.parse(l)))
    })
  }
}

describe('cookrew mcp', () => {
  it('initializes, lists the app\'s tools, and calls one as the pane', async () => {
    const mcp = start()
    mcp.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } })
    const init = await mcp.next()
    expect(init).toMatchObject({ id: 1, result: { protocolVersion: '2025-06-18', serverInfo: { name: 'cookrew' }, capabilities: { tools: {} } } })
    mcp.send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    mcp.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    expect(await mcp.next()).toMatchObject({ id: 2, result: { tools: [{ name: 'whoami' }] } })
    mcp.send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'whoami', arguments: { a: 1 } } })
    const called = await mcp.next()
    expect(called).toMatchObject({ id: 3, result: { isError: false, structuredContent: { person: 'owner', input: { a: 1 } } } })
    expect(seen.at(-1)).toEqual({ terminalId: 'term-7', cmd: 'artifact', args: ['whoami', '{"a":1}'] })
  }, 15_000)

  it('turns an app error into a tool error and an unknown method into a JSON-RPC error', async () => {
    const mcp = start()
    mcp.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'artifact_read', arguments: {} } })
    expect(await mcp.next()).toMatchObject({ id: 1, result: { isError: true, structuredContent: { error: 'not_found' } } })
    mcp.send({ jsonrpc: '2.0', id: 2, method: 'resources/list' })
    expect(await mcp.next()).toMatchObject({ id: 2, error: { code: -32601 } })
    mcp.send({ jsonrpc: '2.0', id: 3, method: 'initialize', params: { protocolVersion: '1999-01-01' } })
    expect(await mcp.next()).toMatchObject({ id: 3, result: { protocolVersion: '2025-06-18' } })
  }, 15_000)
})
