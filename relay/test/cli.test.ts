import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { runCli, type CliIo } from '../src/cli'
import { EXIT_CONFIG } from '../src/config'
import { EXIT_SOFTWARE } from '../src/up'
import { RELAY_SESSION_HEADER } from '../../src/shared/machine-relay'
import { PHONE, makeSigner } from './support/pass-kit'
import { alive, fakeTurnserver } from './support/fake-turn'
import { makeTestTls, type TestTls } from './support/tls'
import { rawTestConfig } from './support/relay-config'
import { BUNDLE_NAME, RELAY_DIR, buildBundle, execBundle, freePort, listening, runBundle, startBundle } from './support/bundle'
import { ask, until } from './support/https'

/**
 * THE PROGRAM AN OPERATOR RUNS: relay/build.mjs's one file, and every command
 * it answers — run as a separate process, the way systemd runs it.
 */

const signer = makeSigner('cli-key')
const VERSION = (JSON.parse(readFileSync(path.join(RELAY_DIR, 'package.json'), 'utf8')) as { version: string }).version
let dir: string
let bundle: string
let tls: TestTls

const writeConfig = (name: string, raw: Record<string, unknown>): string => {
  const file = path.join(dir, name)
  writeFileSync(file, JSON.stringify(raw, null, 2))
  return file
}

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'relay-cli-'))
  bundle = buildBundle(path.join(dir, 'dist'))
  tls = makeTestTls(dir)
}, 60_000)

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('the bundle', () => {
  it('is one executable file that starts with a shebang and imports only node', () => {
    expect(path.basename(bundle)).toBe(BUNDLE_NAME)
    const text = readFileSync(bundle, 'utf8')
    expect(text.startsWith('#!/usr/bin/env node\n')).toBe(true)
    // The executable bit is POSIX: Windows keeps none (the relay runs on Linux; Windows only builds it).
    if (process.platform !== 'win32') expect(statSync(bundle).mode & 0o111).not.toBe(0)
    const imported = [...text.matchAll(/^import\s.*?from\s+["']([^"']+)["']/gm)].map((match) => match[1])
    expect(imported.length).toBeGreaterThan(0)
    expect(imported.filter((name) => !name.startsWith('node:'))).toEqual([])
  })

  // Windows runs no file by its shebang.
  it.skipIf(process.platform === 'win32')('says its version, from relay/package.json, run by its shebang', () => {
    const ran = execBundle(bundle, ['--version'])
    expect(ran.status).toBe(0)
    expect(ran.stdout.trim()).toBe(VERSION)
  })
})

describe('check-config', () => {
  it('passes a good config', () => {
    const file = writeConfig('good.json', rawTestConfig(dir, tls, [signer.jwk]))
    const ran = runBundle(bundle, ['check-config', '--config', file])
    expect(ran.stderr).toBe('')
    expect(ran.status).toBe(0)
    expect(ran.stdout).toMatch(/valid.*relay-test/)
  })

  it('fails a bad one with 78, naming every problem', () => {
    const file = writeConfig('bad.json', { ...rawTestConfig(dir, tls, [signer.jwk]), node: { name: 'x', id: 'Bad Id' }, limts: {} })
    const ran = runBundle(bundle, ['check-config', '--config', file])
    expect(ran.status).toBe(EXIT_CONFIG)
    expect(ran.stderr).toMatch(/node\.id/)
    expect(ran.stderr).toMatch(/did you mean "limits"/)
  })

  it('fails a missing file with 78, and reads the path from the environment too', () => {
    expect(runBundle(bundle, ['check-config', '--config', path.join(dir, 'none.json')]).status).toBe(EXIT_CONFIG)
    const good = writeConfig('env.json', rawTestConfig(dir, tls, [signer.jwk]))
    expect(runBundle(bundle, ['check-config'], { COOKREW_RELAY_CONFIG: good }).status).toBe(0)
    expect(runBundle(bundle, ['check-config'], { COOKREW_RELAY_CONFIG: good, COOKREW_RELAY_NODE_ID: 'NOPE' }).status).toBe(EXIT_CONFIG)
  })
})

describe('up', () => {
  it('serves, reloads its certificate on SIGHUP, answers --health, and stops cleanly on SIGTERM', async () => {
    const file = writeConfig(
      'up.json',
      rawTestConfig(dir, tls, [signer.jwk], { listen: { https: '127.0.0.1:0', http: null, health: '127.0.0.1:0' } })
    )
    const running = startBundle(bundle, ['up', '--config', file])
    try {
      const bound = await listening(running)
      const healthFile = writeConfig(
        'up-health.json',
        rawTestConfig(dir, tls, [signer.jwk], { listen: { https: '127.0.0.1:0', http: null, health: `127.0.0.1:${bound.health.port}` } })
      )
      expect((await ask('https', bound.https.port, '/v1/health', { ca: tls.ca })).body).toBe(JSON.stringify({ ok: true, version: VERSION }))
      expect(runBundle(bundle, ['--health', '--config', healthFile]).status).toBe(0)
      // Signals are POSIX: Windows has no SIGHUP, and its SIGTERM ends a process without letting it stop cleanly.
      if (process.platform === 'win32') return

      tls.issue(7)
      running.child.kill('SIGHUP')
      await until(() => /tls: reloaded/.test(running.output()), 'the reload')
      expect((await ask('https', bound.https.port, '/v1/health', { ca: tls.ca })).serial).toBe('07')

      running.child.kill('SIGTERM')
      expect(await running.exited).toBe(0)
      expect(running.output()).toMatch(/stopped/)
      expect(runBundle(bundle, ['--health', '--config', healthFile]).status).toBe(1)
    } finally {
      running.child.kill('SIGKILL')
    }
  }, 30_000)
})

describe.skipIf(process.platform === 'win32')('up with TURN', () => {
  /**
   * A free port OUTSIDE coturn's relay range. The config refuses a TURN port
   * that falls inside minPort-maxPort, and on Linux freePort draws from the
   * ephemeral range, which overlaps 40 000-40 100: turn.tlsPort was 40005 on
   * CI (ubuntu, 12-05) and the relay exited 78 before it listened.
   */
  const turnPort = async (minPort: number, maxPort: number, except?: number): Promise<number> => {
    for (;;) {
      const port = await freePort()
      if ((port < minPort || port > maxPort) && port !== except) return port
    }
  }
  const turnConfig = async (name: string, binary: string, health = 0): Promise<string> => {
    const port = await turnPort(40_000, 40_100)
    return writeConfig(name, {
      ...rawTestConfig(dir, tls, [signer.jwk], { listen: { https: '127.0.0.1:0', http: null, health: `127.0.0.1:${health}` } }),
      turn: {
        enabled: true,
        binary,
        listenIp: '127.0.0.1',
        publicIp: '203.0.113.7',
        port,
        tlsPort: await turnPort(40_000, 40_100, port),
        minPort: 40_000,
        maxPort: 40_100
      }
    })
  }

  it('exits 70, naming where it looked, when there is no coturn — and --no-turn still runs', async () => {
    const file = await turnConfig('no-coturn.json', path.join(dir, 'no', 'turnserver'))
    const refused = runBundle(bundle, ['up', '--config', file])
    expect(refused.status).toBe(EXIT_SOFTWARE)
    expect(refused.stderr).toMatch(/no coturn.*no\/turnserver/)
    expect(refused.stderr).toMatch(/apt install coturn/)
    expect(runBundle(bundle, ['check-config', '--config', file]).status).toBe(EXIT_SOFTWARE)
    expect(runBundle(bundle, ['check-config', '--config', file, '--no-turn']).status).toBe(0)
    const without = startBundle(bundle, ['up', '--config', file, '--no-turn'])
    try {
      await listening(without)
      expect(without.output()).toMatch(/--no-turn/)
      without.child.kill('SIGTERM')
      expect(await without.exited).toBe(0)
    } finally {
      without.child.kill('SIGKILL')
    }
  }, 30_000)

  it('exits 70 for a coturn older than 4.6.0', async () => {
    const old = fakeTurnserver(dir, { mode: 'reply', version: "Coturn-4.5.2 'dan Eider'", name: 'old-turnserver' })
    const file = await turnConfig('old-coturn.json', old.binary)
    const refused = runBundle(bundle, ['up', '--config', file])
    expect(refused.status).toBe(EXIT_SOFTWARE)
    expect(refused.stderr).toMatch(/4\.5\.2.*4\.6\.0/)
    expect(old.events()).toEqual([])
  })

  it('runs coturn beside the relay: credentials for a caller, its state in /metrics, both stopped by SIGTERM', async () => {
    const fake = fakeTurnserver(dir, { mode: 'reply', name: 'good-turnserver' })
    // The health listener on port 0, its port read back from "listening": a port picked
    // first and bound later can be taken in between, and the relay then exits before it
    // listens (v0.7.2's release CI, 2026-12-03: "timed out waiting for the relay to listen").
    const file = await turnConfig('turn-up.json', fake.binary)
    const running = startBundle(bundle, ['up', '--config', file])
    try {
      const bound = await listening(running)
      await until(() => fake.events().some((event) => event.event === 'start'), 'coturn to start', 10_000)
      const pass = signer.mint({ role: 'caller', dev: PHONE, dn: 'A phone' })
      const answer = await ask('https', bound.https.port, '/v1/turn', { ca: tls.ca, headers: { [RELAY_SESSION_HEADER]: pass } })
      expect(answer.status).toBe(200)
      const turnPort = (JSON.parse(readFileSync(file, 'utf8')) as { turn: { port: number } }).turn.port
      expect(JSON.parse(answer.body)).toMatchObject({ ttlSeconds: 900, iceServers: [{ urls: expect.arrayContaining([`stun:localhost:${turnPort}`]) }] })
      expect((await ask('https', bound.https.port, '/v1/turn', { ca: tls.ca })).status).toBe(401)

      const secretFile = path.join(dir, 'turn-secret')
      expect(statSync(secretFile).mode & 0o777).toBe(0o600)
      const secret = readFileSync(secretFile, 'utf8').trim()
      const turnState = async (): Promise<string> =>
        (JSON.parse((await ask('http', bound.health.port, '/metrics')).body) as { turn: { state: string } }).turn.state
      const deadline = Date.now() + 10_000
      let state = await turnState()
      while (state !== 'running' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        state = await turnState()
      }
      expect(state).toBe('running')

      const pid = fake.events().find((event) => event.event === 'start')!.pid
      running.child.kill('SIGTERM')
      expect(await running.exited).toBe(0)
      expect(fake.events().map((event) => event.event)).toContain('sigterm')
      expect(alive(pid)).toBe(false)
      expect(running.output()).not.toContain(secret)
    } finally {
      running.child.kill('SIGKILL')
    }
  }, 40_000)

  it('never starts coturn under --no-turn, and has no /v1/turn', async () => {
    const fake = fakeTurnserver(dir, { mode: 'reply', name: 'unused-turnserver' })
    const file = await turnConfig('turn-off.json', fake.binary)
    const running = startBundle(bundle, ['up', '--config', file, '--no-turn'])
    try {
      const bound = await listening(running)
      const pass = signer.mint({ role: 'caller', dev: PHONE, dn: 'A phone' })
      expect((await ask('https', bound.https.port, '/v1/turn', { ca: tls.ca, headers: { [RELAY_SESSION_HEADER]: pass } })).status).toBe(404)
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(fake.events()).toEqual([])
      running.child.kill('SIGTERM')
      expect(await running.exited).toBe(0)
    } finally {
      running.child.kill('SIGKILL')
    }
  }, 30_000)
})

describe('arguments, in process', () => {
  const io = (): CliIo & { said: () => string } => {
    let said = ''
    return {
      env: {},
      out: (text) => void (said += `${text}\n`),
      err: (text) => void (said += `${text}\n`),
      onSignal: () => () => undefined,
      said: () => said
    }
  }

  it('prints usage for nothing, help, or a command it does not know', async () => {
    const none = io()
    expect(await runCli([], none)).toBe(64)
    expect(none.said()).toMatch(/usage: cookrew-relay/)
    expect(await runCli(['--help'], io())).toBe(0)
    expect(await runCli(['launch'], io())).toBe(64)
    expect(await runCli(['up', '--turbo'], io())).toBe(64)
    expect(await runCli(['--version', '--no-turn'], io())).toBe(64)
  })

  it('says the version and the licenses without a config', async () => {
    const out = io()
    expect(await runCli(['--version'], out)).toBe(0)
    expect(out.said().trim()).toMatch(/^\d+\.\d+\.\d+/)
    expect(await runCli(['--licenses'], io())).toBe(0)
  })

  it('reports a config it cannot health-check against as unhealthy, not as a crash', async () => {
    const out = io()
    expect(await runCli(['--health', '--config', path.join(dir, 'none.json')], out)).toBe(1)
    expect(out.said()).toMatch(/none\.json/)
  })
})
