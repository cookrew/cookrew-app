import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import dgram from 'node:dgram'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { MIN_COTURN, parseCoturnVersion, readCoturnVersion, resolveTurnBinary } from '../src/turn/binary'
import { bindingRequest, isBindingSuccess, probeStun } from '../src/turn/stun'
import { backoffDelay, createTurnSupervisor, type SupervisorTiming, type TurnSupervisor } from '../src/turn/supervisor'
import { alive, fakeTurnserver, type FakeOptions, type FakeTurn } from './support/fake-turn'
import { until } from './support/https'

/**
 * coturn, KEPT RUNNING BY THE RELAY: spawned with one config file, restarted
 * with a backoff when it dies (1, 2, 4 … 60 s, back to 1 s after a minute's
 * good run), asked a STUN binding every 30 s and marked failed after five
 * unanswered in a row — while the relay itself goes on serving. Stopped with
 * SIGTERM, then SIGKILL after 5 s. A coturn older than 4.6.0 is not run.
 *
 * Here coturn is fake-turnserver.mjs, and every interval is milliseconds.
 */

const posix = process.platform !== 'win32'
const SECRET = randomBytes(32).toString('hex')
const FAST: SupervisorTiming = {
  firstBackoffMs: 40,
  maxBackoffMs: 160,
  stableMs: 10_000,
  firstProbeMs: 30,
  probeEveryMs: 60,
  probeTimeoutMs: 40,
  failAfter: 5,
  killGraceMs: 300
}

let dir: string
let running: TurnSupervisor[] = []

const udpPort = (): Promise<number> =>
  new Promise((resolve) => {
    const socket = dgram.createSocket('udp4')
    socket.bind(0, '127.0.0.1', () => {
      const { port } = socket.address()
      socket.close(() => resolve(port))
    })
  })

interface Harness {
  readonly fake: FakeTurn
  readonly supervisor: TurnSupervisor
  readonly logs: string[]
  readonly configFile: string
}

let made = 0
async function harness(options: FakeOptions, timing: Partial<SupervisorTiming> = {}): Promise<Harness> {
  made += 1
  const own = path.join(dir, `h${made}`)
  mkdirSync(own)
  const fake = fakeTurnserver(own, options)
  const port = await udpPort()
  const configFile = path.join(own, 'run', 'turnserver.conf')
  const logs: string[] = []
  const supervisor = createTurnSupervisor({
    binary: fake.binary,
    version: '4.6.2',
    configFile,
    configText: `listening-port=${port}\nstatic-auth-secret=${SECRET}\n`,
    secrets: [SECRET],
    probe: { host: '127.0.0.1', port },
    log: (line) => void logs.push(line),
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
    timing: { ...FAST, ...timing }
  })
  running = [...running, supervisor]
  return { fake, supervisor, logs, configFile }
}

const starts = (fake: FakeTurn) => fake.events().filter((event) => event.event === 'start')

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'relay-turn-'))
})

afterEach(async () => {
  await Promise.all(running.map((supervisor) => supervisor.stop()))
  running = []
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('the restart backoff', () => {
  it('doubles from one second and holds at sixty', () => {
    const seconds = Array.from({ length: 9 }, (_, attempt) => backoffDelay(attempt, 1_000, 60_000) / 1000)
    expect(seconds).toEqual([1, 2, 4, 8, 16, 32, 60, 60, 60])
  })
})

describe('the STUN probe', () => {
  it('writes a binding request and knows its own answer', () => {
    const txn = randomBytes(12)
    const request = bindingRequest(txn)
    expect(request.length).toBe(20)
    expect(request.readUInt16BE(0)).toBe(0x0001)
    expect(request.readUInt32BE(4)).toBe(0x2112a442)
    const answer = Buffer.concat([Buffer.from([0x01, 0x01, 0x00, 0x00]), request.subarray(4)])
    expect(isBindingSuccess(answer, txn)).toBe(true)
    expect(isBindingSuccess(answer, randomBytes(12))).toBe(false)
    expect(isBindingSuccess(request, txn)).toBe(false)
    expect(isBindingSuccess(answer.subarray(0, 12), txn)).toBe(false)
  })

  it('is answered by a server that replies, and fails on one that does not', async () => {
    const server = dgram.createSocket('udp4')
    await new Promise<void>((resolve) => server.bind(0, '127.0.0.1', resolve))
    server.on('message', (message, from) => {
      server.send(Buffer.concat([Buffer.from([0x01, 0x01, 0x00, 0x00]), message.subarray(4, 20)]), from.port, from.address)
    })
    try {
      const ok = await probeStun({ host: '127.0.0.1', port: server.address().port }, 500)
      expect(ok.ok).toBe(true)
    } finally {
      server.close()
    }
    const nobody = await probeStun({ host: '127.0.0.1', port: await udpPort() }, 150)
    expect(nobody.ok).toBe(false)
  })
})

describe('finding coturn', () => {
  it('takes turn.binary, then the file beside the bundle, then $PATH', () => {
    const own = path.join(dir, 'find')
    const configured = path.join(own, 'opt', 'turnserver')
    const beside = path.join(own, 'bundle', 'turnserver')
    const onPath = path.join(own, 'bin', 'turnserver')
    for (const file of [configured, beside, onPath]) {
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, '#!/bin/sh\n')
      chmodSync(file, 0o755)
    }
    const pathEnv = [path.join(own, 'empty'), path.dirname(onPath)].join(path.delimiter)
    expect(resolveTurnBinary({ configured, bundleDir: path.dirname(beside), pathEnv })).toEqual({ ok: true, path: configured })
    expect(resolveTurnBinary({ configured: null, bundleDir: path.dirname(beside), pathEnv })).toEqual({ ok: true, path: beside })
    expect(resolveTurnBinary({ configured: null, bundleDir: path.join(own, 'nowhere'), pathEnv })).toEqual({ ok: true, path: onPath })
  })

  it('names every place it looked when there is none', () => {
    const own = path.join(dir, 'none')
    const found = resolveTurnBinary({ configured: null, bundleDir: own, pathEnv: path.join(own, 'bin') })
    expect(found).toEqual({ ok: false, tried: [path.join(own, 'turnserver'), path.join(own, 'bin', 'turnserver')] })
    const named = resolveTurnBinary({ configured: path.join(own, 'x'), bundleDir: own, pathEnv: '' })
    expect(named).toEqual({ ok: false, tried: [path.join(own, 'x')] })
  })

  it.skipIf(!posix)('does not take a file it cannot run', () => {
    const file = path.join(dir, 'not-executable')
    writeFileSync(file, '#!/bin/sh\n')
    chmodSync(file, 0o644)
    expect(resolveTurnBinary({ configured: file, bundleDir: null, pathEnv: '' }).ok).toBe(false)
  })
})

describe('the version gate', () => {
  it('reads coturn’s version however it is printed', () => {
    expect(parseCoturnVersion("Coturn-4.6.2 'Gorst'")).toEqual([4, 6, 2])
    expect(parseCoturnVersion('4.6.0\n')).toEqual([4, 6, 0])
    expect(parseCoturnVersion('turnserver: unknown option')).toBeNull()
    expect(MIN_COTURN).toEqual([4, 6, 0])
  })

  it.skipIf(!posix)('runs 4.6.0 and later, and refuses anything older or unreadable', () => {
    const at = (name: string, version: string): string => fakeTurnserver(dir, { mode: 'exit', version, name }).binary
    expect(readCoturnVersion(at('ok-460', '4.6.0'))).toEqual({ ok: true, version: '4.6.0' })
    expect(readCoturnVersion(at('ok-472', "Coturn-4.7.2 'Gorst'"))).toEqual({ ok: true, version: '4.7.2' })
    const old = readCoturnVersion(at('old', "Coturn-4.5.2 'dan Eider'"))
    expect(old.ok).toBe(false)
    expect(!old.ok && old.message).toMatch(/4\.5\.2.*4\.6\.0/)
    const odd = readCoturnVersion(at('odd', 'no version here'))
    expect(!odd.ok && odd.message).toMatch(/version/)
  })
})

describe.skipIf(!posix)('supervising', () => {
  it('starts coturn with nothing but -c <config>, written 0600, and the secret in no argument', async () => {
    const { fake, supervisor, configFile } = await harness({ mode: 'reply' })
    supervisor.start()
    await until(() => starts(fake).length === 1, 'coturn to start')
    const [start] = starts(fake)
    expect(start.args).toEqual(['-c', configFile])
    expect(start.configMode).toBe(0o600)
    expect(statSync(configFile).mode & 0o777).toBe(0o600)
    expect(JSON.stringify(start.args)).not.toContain(SECRET)
    // Nothing of the relay's own environment reaches it.
    expect(start.env?.filter((name) => name.startsWith('COOKREW'))).toEqual([])
  })

  it('is running once a binding is answered', async () => {
    const { supervisor } = await harness({ mode: 'reply' })
    supervisor.start()
    await until(() => supervisor.status().state === 'running', 'the first answered probe')
    const status = supervisor.status()
    expect(status.version).toBe('4.6.2')
    expect(status.probe.consecutiveFailures).toBe(0)
    expect(typeof status.probe.lastRttMs).toBe('number')
    expect(supervisor.available()).toBe(true)
  })

  it('restarts a coturn that dies, waiting longer each time', async () => {
    const { fake, supervisor, logs } = await harness({ mode: 'exit', code: 3 })
    supervisor.start()
    await until(() => starts(fake).length >= 5, 'five starts', 10_000)
    const waits = logs.flatMap((line) => /restarting in (\d+) ms/.exec(line)?.[1] ?? []).map(Number)
    expect(waits.slice(0, 4)).toEqual([40, 80, 160, 160])
    expect(supervisor.status().restarts).toBeGreaterThanOrEqual(4)
    expect(supervisor.status().lastExit).toMatchObject({ code: 3 })
  })

  it('waits the first step again after a run that lasted', async () => {
    const { fake, supervisor, logs } = await harness({ mode: 'exit', code: 1, after: 150 }, { stableMs: 100 })
    supervisor.start()
    await until(() => starts(fake).length >= 4, 'four starts', 10_000)
    const waits = logs.flatMap((line) => /restarting in (\d+) ms/.exec(line)?.[1] ?? []).map(Number)
    expect(waits.slice(0, 3)).toEqual([40, 40, 40])
  })

  it('marks coturn failed after five unanswered probes, and the relay is told so', async () => {
    const { supervisor, logs } = await harness({ mode: 'silent' })
    supervisor.start()
    await until(() => supervisor.status().state === 'failed', 'five failed probes', 5_000)
    expect(supervisor.status().probe.consecutiveFailures).toBeGreaterThanOrEqual(5)
    expect(supervisor.available()).toBe(false)
    expect(logs.join('\n')).toMatch(/turn: failed/)
  })

  it('marks a coturn that stops answering failed, though it is still running', async () => {
    const { supervisor } = await harness({ mode: 'reply', replies: 2 })
    supervisor.start()
    await until(() => supervisor.status().state === 'running', 'answered probes')
    await until(() => supervisor.status().state === 'failed', 'unanswered probes', 5_000)
    expect(supervisor.available()).toBe(false)
    expect(supervisor.status().restarts).toBe(0)
  })

  it('clears failed on the next answered probe', async () => {
    const { supervisor, logs } = await harness({ mode: 'reply', skip: 6 })
    supervisor.start()
    await until(() => supervisor.status().state === 'failed', 'five unanswered probes', 5_000)
    await until(() => supervisor.status().state === 'running', 'an answer after them', 5_000)
    expect(supervisor.available()).toBe(true)
    expect(supervisor.status().probe.consecutiveFailures).toBe(0)
    expect(logs.join('\n')).toMatch(/turn: answering again/)
  })

  it('stops coturn with SIGTERM and does not start it again', async () => {
    const { fake, supervisor } = await harness({ mode: 'reply' })
    supervisor.start()
    await until(() => supervisor.status().state === 'running', 'running')
    const pid = supervisor.status().pid!
    const began = Date.now()
    await supervisor.stop()
    expect(Date.now() - began).toBeLessThan(FAST.killGraceMs)
    expect(fake.events().map((event) => event.event)).toContain('sigterm')
    expect(alive(pid)).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(starts(fake)).toHaveLength(1)
    expect(supervisor.status().state).toBe('stopped')
  })

  it('kills a coturn that ignores SIGTERM once the grace is up', async () => {
    const { fake, supervisor } = await harness({ mode: 'hang' })
    supervisor.start()
    await until(() => starts(fake).length === 1, 'coturn to start')
    const pid = supervisor.status().pid!
    const began = Date.now()
    await supervisor.stop()
    expect(Date.now() - began).toBeGreaterThanOrEqual(FAST.killGraceMs - 20)
    expect(fake.events().map((event) => event.event)).toContain('sigterm-ignored')
    expect(alive(pid)).toBe(false)
    expect(supervisor.status().lastExit).toMatchObject({ signal: 'SIGKILL' })
  })

  it('asks coturn to take a renewed certificate with SIGUSR2', async () => {
    const { fake, supervisor } = await harness({ mode: 'reply' })
    supervisor.start()
    await until(() => supervisor.status().state === 'running', 'running')
    supervisor.reload()
    await until(() => fake.events().some((event) => event.event === 'sigusr2'), 'the reload signal')
  })

  it('never logs the secret, even when coturn prints it', async () => {
    const { supervisor, logs } = await harness({ mode: 'reply', leak: true })
    supervisor.start()
    await until(() => logs.some((line) => /static-auth-secret/.test(line)), 'coturn’s output')
    expect(logs.join('\n')).not.toContain(SECRET)
    expect(logs.join('\n')).toMatch(/static-auth-secret=\[redacted\]/)
    expect(logs.join('\n')).toMatch(/turn: 0: : INFO: Coturn Version/)
  })

  it('treats a binary that cannot be spawned as one that died', async () => {
    const logs: string[] = []
    const missing = createTurnSupervisor({
      binary: path.join(dir, 'gone', 'turnserver'),
      version: '4.6.2',
      configFile: path.join(dir, 'gone-run', 'turnserver.conf'),
      configText: 'listening-port=1\n',
      secrets: [],
      probe: { host: '127.0.0.1', port: await udpPort() },
      log: (line) => void logs.push(line),
      timing: FAST
    })
    running = [...running, missing]
    missing.start()
    await until(() => missing.status().restarts >= 2, 'restarts of a missing binary')
    expect(logs.join('\n')).toMatch(/cannot start.*ENOENT/)
  })
})
