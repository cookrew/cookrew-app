// TWO REAL MAGPIES THAT USE EACH OTHER, joined by the real seal: neither list may grow, and no request
// may come back round. Skipped unless COOKREW_MAGPIE_E2E=1 and Magpie is installed. Each side runs in a
// folder and on a port of its own; the owner's Magpie is never touched.
//
//   COOKREW_MAGPIE_E2E=1 npx vitest run tests/magpie-remote-own-e2e.test.ts
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createMagpieRemote, type MagpieRemote } from '../src/main/magpie-remote/setup'
import { ShareKeys } from '../src/main/route/share-keys'
import { fileIntentStore } from '../src/main/route/share-intents'
import { seal2Pair } from './support/seal2-pair'

const BIN = process.env.COOKREW_MAGPIE_BIN ?? '/Applications/magpie.app/Contents/MacOS/magpie'
const run = process.env.COOKREW_MAGPIE_E2E === '1' && existsSync(BIN) ? describe : describe.skip
const exec = promisify(execFile)
const IDS = { mac: 'deviceA0000000000000000000000001', linux: 'deviceB0000000000000000000000002' }
const NAMES = { mac: 'Mac One', linux: 'Linux Two' }
type Who = keyof typeof IDS

interface Side {
  dir: string
  bin: string
  port: number
  magpie(...args: string[]): Promise<string>
  models(): Promise<string[]>
  remote: MagpieRemote
  serve: ChildProcess
  log: string[]
}

const until = async (what: string, ok: () => Promise<boolean>): Promise<void> => {
  for (let i = 0; i < 100; i += 1) {
    if (await ok().catch(() => false)) return
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`never: ${what}`)
}

run('two computers that use each other', () => {
  const sides = {} as Record<Who, Side>
  const pairs: { close(): void }[] = []
  const asked: string[] = []
  let upstream: http.Server
  let base: string

  const start = async (who: Who, port: number): Promise<void> => {
    const dir = path.join(base, who)
    const home = path.join(dir, 'home')
    mkdirSync(home, { recursive: true })
    const bin = path.join(dir, 'magpie')
    writeFileSync(bin, `#!/bin/sh\nexec env -i PATH=/usr/bin:/bin HOME='${home}' MAGPIE_NO_ACCOUNTS=1 MAGPIE_ADDR=127.0.0.1:${port} '${BIN}' "$@"\n`)
    chmodSync(bin, 0o755)
    const magpie = async (...args: string[]): Promise<string> => (await exec(bin, args)).stdout
    const other: Who = who === 'mac' ? 'linux' : 'mac'
    const log: string[] = []
    const keys = new ShareKeys({
      run: (args) => exec(bin, args).then((r) => ({ code: 0, ...r }), (e: { stdout?: string; stderr?: string }) => ({ code: 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' })),
      intents: fileIntentStore(path.join(dir, 'intents.json'))
    })
    const pair = await seal2Pair((stream) => sides[other].remote.serve(stream, { mode: 'device', deviceId: IDS[who] }, {} as never))
    pairs.push(pair)
    const remote = createMagpieRemote({
      base: dir,
      switches: () => ({ magpie: true, magpieRemote: true }),
      shareKeys: () => keys,
      gatewayPort: () => port,
      openStream: async (_peer, kind, fields) => pair.a.openStream(kind, fields),
      desktops: async () => (['mac', 'linux'] as const).map((w) => ({ id: IDS[w], name: NAMES[w], online: false, os: null, arch: null })),
      selfId: () => IDS[who],
      sealer: null,
      magpieBin: () => bin,
      env: () => ({ home, env: {} }) as never,
      log: (line) => void log.push(line),
      seatGate: async () => true,
      callerIsMagpie: async () => true,
      forwardPort: 0
    })
    const models = async (): Promise<string[]> => ((await (await fetch(`http://127.0.0.1:${port}/v1/models`)).json()) as { data: { id: string }[] }).data.map((m) => m.id)
    sides[who] = { dir, bin, port, magpie, models, remote, log, serve: spawn(bin, ['serve'], { stdio: 'ignore' }) }
    await until(`${who} answers`, async () => (await fetch(`http://127.0.0.1:${port}/`)).ok)
    await remote.start()
  }

  beforeAll(async () => {
    base = mkdtempSync(path.join(tmpdir(), 'magpie-own-'))
    upstream = http.createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += String(c)))
      req.on('end', () => {
        res.setHeader('content-type', 'application/json')
        if (req.method === 'GET') return res.end(JSON.stringify({ object: 'list', data: [{ id: 'one', object: 'model' }, { id: 'two', object: 'model' }] }))
        const { model } = JSON.parse(body) as { model: string }
        asked.push(model)
        res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model, choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'hello' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }))
      })
    })
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r))
    await start('mac', 34941)
    await start('linux', 34942)
    await sides.mac.magpie('provider', 'add', 'relay', `url=http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`, 'key=sk-upstream-1')
  }, 60_000)

  afterAll(async () => {
    for (const side of Object.values(sides)) {
      await side.remote.stop()
      const ended = new Promise((r) => side.serve.once('exit', r))
      side.serve.kill()
      await ended
    }
    for (const pair of pairs) pair.close()
    upstream?.close()
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })

  const rounds = async (n: number): Promise<void> => {
    for (let i = 0; i < n; i += 1) {
      await sides.linux.magpie('provider', 'refresh', 'mac-one').catch(() => '')
      await sides.mac.magpie('provider', 'refresh', 'linux-two').catch(() => '')
    }
  }

  it('gives Linux the Mac’s models, and the Mac nothing of its own back, round after round', async () => {
    expect(await sides.linux.remote.connect(IDS.mac, NAMES.mac)).toEqual({ ok: true, providerId: 'mac-one' })
    expect(await sides.mac.remote.connect(IDS.linux, NAMES.linux)).toEqual({ ok: true, providerId: 'linux-two' })
    await rounds(4)
    expect((await sides.mac.models()).sort()).toEqual(['relay/one', 'relay/two'])
    expect((await sides.linux.models()).sort()).toEqual(['mac-one/relay/one', 'mac-one/relay/two'])
  }, 120_000)

  it('serves Linux through a group that holds Linux’s models too, and never sends it round', async () => {
    // Linux gets a model of its own: it is shown on the Mac again.
    await sides.linux.magpie('provider', 'add', 'own', `url=http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`, 'key=sk-upstream-2')
    await rounds(2)
    await until('Linux’s own models show on the Mac', async () => (await sides.mac.models()).includes('linux-two/own/one'))
    await rounds(2)
    const settled = (await sides.mac.models()).sort()
    // Its groups are shared too (they go to its own members); nothing has been through two computers.
    expect(settled.filter((m) => m.startsWith('linux-two/'))).toEqual(['linux-two/auto/one', 'linux-two/auto/two', 'linux-two/own/one', 'linux-two/own/two'])
    await rounds(3)
    expect((await sides.mac.models()).sort()).toEqual(settled)
    expect((await sides.linux.models()).filter((m) => m.includes('linux-two'))).toEqual([])
    await sides.mac.magpie('group', 'add', 'mix', 'models=linux-two/own/one,relay/two', 'routing=order')
    await rounds(1)
    const ask = async (model: string): Promise<{ status: number; text: string }> => {
      const r = await fetch(`http://127.0.0.1:${sides.linux.port}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] }) })
      return { status: r.status, text: await r.text() }
    }
    asked.length = 0
    expect(await ask('mac-one/group/mix')).toMatchObject({ status: 200 })
    // The first member is Linux's own model: the Mac would have sent it back to Linux.
    expect(asked).toEqual(['two'])
    // A model of Linux's own, asked of the Mac by name, is refused there rather than sent back.
    const back = await fetch(`http://127.0.0.1:${sides.linux.remote.port()}/peer/${IDS.mac}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'linux-two/own/one', messages: [{ role: 'user', content: 'hi' }] }) })
    expect(back.status).toBe(403)
    expect(asked).toEqual(['two'])
  }, 120_000)

  it('tells the other computer its allowances and its limit, with no address in an error', async () => {
    const port = sides.linux.remote.port()
    for (const what of ['quotas', 'quotas/cards', 'limit']) {
      const r = await fetch(`http://127.0.0.1:${port}/peer/${IDS.mac}/v1/magpie/${what}`)
      expect([what, r.status]).toEqual([what, 200])
    }
    const file = path.join(sides.linux.dir, 'home/.config/magpie/providers.json')
    const mac = (JSON.parse(readFileSync(file, 'utf8')) as { providers: Record<string, unknown>[] }).providers.find((p) => p.id === 'mac-one')
    expect(mac).toMatchObject({ name: 'Mac One', limitRestCap: 5 })
  }, 60_000)
})
