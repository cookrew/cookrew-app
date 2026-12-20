/**
 * A real Chrome page as the encoder window's stand-in (cast-h264.integration.test.ts):
 * WebCodecs needs a page and a secure context, so the hidden Electron window is
 * replaced here by a second headless Chrome with background throttling off.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { EncoderPage } from '../../src/main/cast-encoder'
import { keychainOutOfReach } from '../../src/main/headless-chrome'

export async function encoderChrome(chrome: string, url: string): Promise<{ page: EncoderPage; close: () => void }> {
  const profile = mkdtempSync(path.join(tmpdir(), 'cookrew-encoder-'))
  const args = [
    '--headless=new',
    `--user-data-dir=${profile}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    // An encoder page must keep encoding while hidden: background throttling off.
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    // A HOME that is not the account's has no login keychain: without this, macOS asks for one (chrome-keychain.mjs).
    ...(keychainOutOfReach() ? ['--use-mock-keychain'] : []),
    url
  ]
  const proc: ChildProcess = spawn(chrome, args, { stdio: ['ignore', 'ignore', 'pipe'] })
  const wsUrl = await new Promise<string>((resolve, reject) => {
    let buf = ''
    proc.stderr?.on('data', (d) => {
      buf += String(d)
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/)
      if (m) resolve(m[1])
    })
    setTimeout(() => reject(new Error('the encoder Chrome did not start')), 15_000)
  })
  let target: { webSocketDebuggerUrl: string; url: string } | undefined
  for (let i = 0; i < 50 && !target?.url.startsWith(url); i++) {
    await new Promise((r) => setTimeout(r, 100))
    const list = (await (await fetch(`http://127.0.0.1:${new URL(wsUrl).port}/json/list`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[]
    target = list.find((t) => t.type === 'page')
  }
  const ws = new WebSocket((target as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl)
  await new Promise((r) => ws.addEventListener('open', r))
  let id = 0
  type Answer = { result?: { result?: { value?: unknown }; exceptionDetails?: unknown } }
  const waiting = new Map<number, (m: Answer) => void>()
  ws.addEventListener('message', ({ data }) => {
    const m = JSON.parse(String(data)) as { id?: number }
    if (m.id && waiting.has(m.id)) {
      waiting.get(m.id)?.(m as Answer)
      waiting.delete(m.id)
    }
  })
  const page: EncoderPage = {
    run: async <T,>(expression: string): Promise<T> => {
      const n = ++id
      const res = await new Promise<Answer>((r) => {
        waiting.set(n, r)
        ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
      })
      if (res.result?.exceptionDetails) throw new Error(JSON.stringify(res.result.exceptionDetails).slice(0, 300))
      return res.result?.result?.value as T
    }
  }
  return {
    page,
    close: () => {
      ws.close()
      proc.kill('SIGKILL')
      setTimeout(() => rmSync(profile, { recursive: true, force: true }), 300)
    }
  }
}
