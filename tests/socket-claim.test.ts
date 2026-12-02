import net from 'node:net'
import { existsSync, mkdtempSync, renameSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NO_APP_CLI_SOCKET } from './support/ipc-path'
import { claimSocket, probeSocket, type SocketClaim } from '../src/main/socket-claim'
import { startSocketServer } from '../src/main/socket-server'

// Every socket here lives in a fresh temp dir — never the real
// $TMPDIR/cookrew-runtime, which the running app serves the fleet from.
let dir = ''
let sock = ''
const servers: net.Server[] = []

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'scl-'))
  sock = path.join(dir, 'cookrew.sock')
})

afterEach(async () => {
  await Promise.all(servers.splice(0).map(closeServer))
  rmSync(dir, { recursive: true, force: true })
})

function closeServer(server: net.Server): Promise<void> {
  return new Promise((resolve) => (server.listening ? server.close(() => resolve()) : resolve()))
}

function track(server: net.Server): net.Server {
  servers.push(server)
  return server
}

/** A listener that answers on `at`, like the running app's socket. */
async function liveAt(at: string): Promise<net.Server> {
  const server = track(net.createServer((s) => s.end()))
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(at, () => resolve())
  })
  return server
}

/**
 * A live listener that ENDS UP at `at` without libuv knowing that name, so
 * closing it never unlinks `at` — the shape of another process's socket.
 */
async function foreignLiveAt(at: string): Promise<net.Server> {
  const staging = `${at}.foreign`
  const server = await liveAt(staging)
  renameSync(staging, at)
  return server
}

/** A socket file nobody listens on: what a crashed app leaves behind. */
async function staleAt(at: string): Promise<void> {
  const server = await foreignLiveAt(at)
  await closeServer(server)
}

function answers(at: string): Promise<boolean> {
  return new Promise((resolve) => {
    const client = net.connect(at)
    client.once('connect', () => {
      client.destroy()
      resolve(true)
    })
    client.once('error', () => resolve(false))
  })
}

// Run where the app serves a Unix-socket CLI (cli-transport.ts; today, not
// Windows): the claim is a Unix-socket probe plus a hard link of a staged
// path. Where there is none, cli-transport.test.ts says what happens instead.
describe.skipIf(NO_APP_CLI_SOCKET)('probeSocket', () => {
  it('says absent when nothing is at the path', async () => {
    expect((await probeSocket(sock)).state).toBe('absent')
  })

  it('says stale for a socket file nobody listens on', async () => {
    await staleAt(sock)
    expect(existsSync(sock)).toBe(true)
    expect((await probeSocket(sock)).state).toBe('stale')
  })

  it('says live when something answers', async () => {
    await foreignLiveAt(sock)
    expect((await probeSocket(sock)).state).toBe('live')
  })
})

describe.skipIf(NO_APP_CLI_SOCKET)('claimSocket — never steal a live socket', () => {
  it('leaves a live socket alone and does not take the path', async () => {
    await foreignLiveAt(sock)
    const before = statSync(sock).ino
    const mine = track(net.createServer())

    const claim = await claimSocket(mine, sock)

    expect(claim.owned).toBe(false)
    expect(mine.listening).toBe(false)
    expect(statSync(sock).ino).toBe(before)
    expect(await answers(sock)).toBe(true)
  })

  it('replaces a stale socket and serves at the path', async () => {
    await staleAt(sock)
    const mine = track(net.createServer((s) => s.end()))

    const claim = await claimSocket(mine, sock)

    expect(claim.owned).toBe(true)
    expect(await answers(sock)).toBe(true)
  })

  it('binds when the path is absent', async () => {
    const mine = track(net.createServer((s) => s.end()))
    const claim = await claimSocket(mine, sock)
    expect(claim.owned).toBe(true)
    expect(await answers(sock)).toBe(true)
  })
})

describe.skipIf(NO_APP_CLI_SOCKET)('claimSocket — shutdown removes only what this process made', () => {
  it('release unlinks the path when it still holds our socket', async () => {
    const mine = track(net.createServer())
    const claim = await claimSocket(mine, sock)
    claim.release()
    expect(existsSync(sock)).toBe(false)
  })

  it('release leaves a socket another process put at the path', async () => {
    const mine = track(net.createServer())
    const claim = await claimSocket(mine, sock)
    await foreignLiveAt(sock)

    claim.release()

    expect(await answers(sock)).toBe(true)
  })

  it('closing our server never unlinks a socket another process put at the path', async () => {
    // libuv unlinks a Unix server's path on close (and on exit teardown).
    // Bound naively at the shared path, that close deletes whoever owns it now.
    const mine = track(net.createServer())
    await claimSocket(mine, sock)
    await foreignLiveAt(sock)

    await closeServer(mine)

    expect(await answers(sock)).toBe(true)
  })

  it('a release from an instance that never owned the path is a no-op', async () => {
    await foreignLiveAt(sock)
    const claim = await claimSocket(track(net.createServer()), sock)
    claim.release()
    expect(await answers(sock)).toBe(true)
  })
})

describe.skipIf(NO_APP_CLI_SOCKET)('startSocketServer — a second instance boots next to a live app (2026-09-18)', () => {
  it('keeps the live app reachable through the second instance boot AND exit', async () => {
    await foreignLiveAt(sock)
    const deps = { ptys: { socketPath: sock } } as unknown as Parameters<typeof startSocketServer>[0]

    const second = startSocketServer(deps)
    track(second.server)
    const claim = await second.claim

    expect(claim.owned).toBe(false)
    expect(await answers(sock)).toBe(true)

    claim.release()
    await closeServer(second.server)
    expect(await answers(sock)).toBe(true)
  })

  it('serves the CLI when the previous app left a stale socket', async () => {
    await staleAt(sock)
    const deps = { ptys: { socketPath: sock } } as unknown as Parameters<typeof startSocketServer>[0]

    const first = startSocketServer(deps)
    track(first.server)

    expect((await first.claim).owned).toBe(true)
    expect(await answers(sock)).toBe(true)
  })
})

/** Hold the event loop, as a heavy boot does right after the claim starts. */
function busyFor(ms: number): void {
  const until = Date.now() + ms
  while (Date.now() < until) {
    // Synchronous work: no timer, no I/O callback runs meanwhile.
  }
}

/**
 * The claim started the way the daemon's boot starts it: late in a turn of the
 * loop (here from setImmediate), which is then held past the probe's timeout.
 * That turn's timers come before the next turn's I/O, so the late timer runs
 * while the connect's answer still waits in the queue.
 */
function claimDuringABusyBoot(server: net.Server, at: string): Promise<SocketClaim> {
  return new Promise((resolve) => {
    setImmediate(() => {
      const pending = claimSocket(server, at, 50)
      busyFor(150)
      resolve(pending)
    })
  })
}

// The MyGo app's daemon boots with the claim in flight and the loop busy for
// longer than the probe's timeout (owner's Mac, 0.7.1 and 0.7.2, 2026-12-03:
// "it could not be probed (timeout)" with nothing at the path, so no `cookrew`
// command reached the app). A timer that fired late must not outrank the
// connect's answer that was already waiting, and nothing at the path needs no
// probe at all.
describe.skipIf(NO_APP_CLI_SOCKET)('claimSocket — a boot that holds the event loop', () => {
  it('binds an absent path', async () => {
    const mine = track(net.createServer((s) => s.end()))
    const claim = await claimDuringABusyBoot(mine, sock)
    expect(claim.reason).toBeUndefined()
    expect(claim.owned).toBe(true)
    expect(await answers(sock)).toBe(true)
  })

  it('replaces a stale socket', async () => {
    await staleAt(sock)
    const mine = track(net.createServer((s) => s.end()))
    const claim = await claimDuringABusyBoot(mine, sock)
    expect(claim.reason).toBeUndefined()
    expect(claim.owned).toBe(true)
    expect(await answers(sock)).toBe(true)
  })

  it('still sees a live socket as live, and leaves it alone', async () => {
    await foreignLiveAt(sock)
    const mine = track(net.createServer())
    const claim = await claimDuringABusyBoot(mine, sock)
    expect(claim.owned).toBe(false)
    expect(claim.reason).toBe('another Cookrew answers on it')
    expect(await answers(sock)).toBe(true)
  })
})
