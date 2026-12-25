import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { describe, expect, it } from 'vitest'
import {
  type FeedPane,
  HerdrStatusFeed,
  isSubscriptionStarted,
  panesFrom,
  parseStatusEvent,
  socketPathFor,
  type StatusSocket
} from '../src/main/herdr-agent-status'

/**
 * This feed replaces a scraped signal with a pushed one, so the tests that
 * matter most are about what it says when it does NOT know. A wrong "idle"
 * ends a turn early and mints a checkpoint from a half-finished reply.
 */

const EVENT = (paneId: string, status: string): string =>
  JSON.stringify({ event: 'pane.agent_status_changed', data: { pane_id: paneId, agent_status: status } })

/** A socket whose incoming data the test drives by hand. */
function fakeSocket(): StatusSocket & {
  emit: (s: string) => void
  written: string[]
  close: () => void
  fail: () => void
  ended: () => boolean
} {
  const handlers: Record<string, ((chunk: string) => void)[]> = {}
  const written: string[] = []
  let didEnd = false
  return {
    written,
    on(event: string, cb: (chunk: string) => void) {
      ;(handlers[event] ??= []).push(cb)
    },
    write(line: string) {
      written.push(line)
    },
    end() { didEnd = true },
    destroy() { didEnd = true },
    emit(chunk: string) {
      for (const cb of handlers.data ?? []) cb(chunk)
    },
    close() {
      for (const cb of handlers.close ?? []) cb('')
    },
    fail() {
      for (const cb of handlers.error ?? []) cb('')
    },
    ended() {
      return didEnd
    }
  } as never
}

function feedWith(
  panes: FeedPane[]
): { feed: HerdrStatusFeed; socket: ReturnType<typeof fakeSocket> } {
  const socket = fakeSocket()
  const feed = new HerdrStatusFeed({
    session: 'cookrew',
    configPath: '/c',
    listPanes: () => panes,
    resolveSocketPath: () => '/tmp/h.sock',
    connect: () => socket
  })
  feed.start()
  return { feed, socket }
}

/**
 * A herdr on a thread of its own, listening on a unix socket: it can read
 * while the test's thread is held. It keeps every byte it was sent, and sets
 * `reached` when a whole subscription line has come.
 */
async function herdrOnItsOwnThread(): Promise<{ file: string; reached: Int32Array; received: () => Promise<string>; stop: () => Promise<void> }> {
  const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-feed-'))
  const file = path.join(dir, 'herdr.sock')
  const reached = new Int32Array(new SharedArrayBuffer(4))
  const worker = new Worker(
    `
    const { workerData, parentPort } = require('node:worker_threads')
    const reached = new Int32Array(workerData.reached)
    let text = ''
    parentPort.on('message', () => parentPort.postMessage({ text }))
    require('node:net')
      .createServer((socket) => {
        socket.setEncoding('utf8')
        socket.on('error', () => undefined)
        socket.on('data', (chunk) => {
          text += chunk
          if (Atomics.load(reached, 0) === 1 || !text.includes('\\n')) return
          if (JSON.parse(text.slice(0, text.indexOf('\\n'))).method !== 'events.subscribe') return
          Atomics.store(reached, 0, 1)
          Atomics.notify(reached, 0)
        })
      })
      .listen(workerData.path, () => parentPort.postMessage({ listening: true }))
    `,
    { eval: true, workerData: { path: file, reached: reached.buffer } }
  )
  const said = (): Promise<{ text?: string }> =>
    new Promise((heard, failed) => {
      worker.once('message', heard)
      worker.once('error', failed)
    })
  await said()
  return {
    file,
    reached,
    received: async () => {
      const answer = said()
      worker.postMessage('what came')
      return (await answer).text ?? ''
    },
    stop: async () => {
      await worker.terminate()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

describe('parseStatusEvent — and what counts as no answer', () => {
  it('reads a real transition', () => {
    expect(parseStatusEvent(EVENT('w1:p1', 'working'))).toEqual({
      paneId: 'w1:p1',
      status: 'working'
    })
  })

  it('treats `unknown` as a RETRACTION — parsed, never mapped to a state', () => {
    // Two wrong readings of `unknown`, each caught live. Mapping it to idle
    // would end turns on herdr's uncertainty. But DISCARDING it (the first
    // design) left the previous status in the cache — a stale `working` that
    // held every turn open for five hours (the frozen checkpoint rail). The
    // event parses as itself; the feed ERASES the cached entry on it.
    expect(parseStatusEvent(EVENT('w1:p1', 'unknown'))).toEqual({
      paneId: 'w1:p1',
      status: 'unknown'
    })
  })

  it('ignores other event types and malformed lines', () => {
    expect(parseStatusEvent(JSON.stringify({ event: 'pane.scroll_changed', data: {} }))).toBeNull()
    expect(parseStatusEvent('{"id":"sub","result":{"type":"subscription_started"}}')).toBeNull()
    expect(parseStatusEvent('not json')).toBeNull()
    expect(parseStatusEvent('')).toBeNull()
  })
})

describe('the feed reports by COOKREW session name, not pane id', () => {
  it('translates pane id through the label', () => {
    // Callers hold session names; pane ids are herdr's private addressing and
    // must not leak into turn-tracker.
    const { feed, socket } = feedWith([{ paneId: 'w1:p1', label: 'cookrew_abc' }])
    socket.emit(EVENT('w1:p1', 'working') + '\n')
    expect(feed.statusFor('cookrew_abc')).toBe('working')
  })

  it('is null for a session herdr has never reported on', () => {
    const { feed } = feedWith([{ paneId: 'w1:p1', label: 'cookrew_abc' }])
    expect(feed.statusFor('cookrew_other')).toBeNull()
  })

  it('ignores events for panes Cookrew does not own', () => {
    const { feed, socket } = feedWith([{ paneId: 'w1:p1', label: 'cookrew_abc' }])
    socket.emit(EVENT('w1:p99', 'working') + '\n')
    expect(feed.statusFor('cookrew_abc')).toBeNull()
  })

  it('keeps the LATEST status across transitions', () => {
    const { feed, socket } = feedWith([{ paneId: 'w1:p1', label: 'cookrew_abc' }])
    for (const s of ['working', 'blocked', 'idle']) socket.emit(EVENT('w1:p1', s) + '\n')
    expect(feed.statusFor('cookrew_abc')).toBe('idle')
  })
})

describe('line framing', () => {
  it('handles an event SPLIT across chunks', () => {
    // A real socket splits wherever it likes; a half-parsed line must not be
    // dropped or throw.
    const { feed, socket } = feedWith([{ paneId: 'w1:p1', label: 'cookrew_abc' }])
    const line = EVENT('w1:p1', 'blocked') + '\n'
    socket.emit(line.slice(0, 20))
    expect(feed.statusFor('cookrew_abc')).toBeNull()
    socket.emit(line.slice(20))
    expect(feed.statusFor('cookrew_abc')).toBe('blocked')
  })

  it('handles several events JOINED in one chunk', () => {
    const { feed, socket } = feedWith([
      { paneId: 'w1:p1', label: 'a' },
      { paneId: 'w1:p2', label: 'b' }
    ])
    socket.emit(EVENT('w1:p1', 'working') + '\n' + EVENT('w1:p2', 'idle') + '\n')
    expect(feed.statusFor('a')).toBe('working')
    expect(feed.statusFor('b')).toBe('idle')
  })
})

describe('subscription', () => {
  it('subscribes to EVERY pane on one connection', () => {
    // pane.agent_status_changed requires a pane_id — there is no "all panes"
    // form — but one connection carries many subscriptions (verified live
    // with 17).
    const { socket } = feedWith([
      { paneId: 'w1:p1', label: 'a' },
      { paneId: 'w1:p2', label: 'b' },
      { paneId: 'w1:p3', label: 'c' }
    ])
    const sent = JSON.parse(socket.written[0]) as {
      method: string
      params: { subscriptions: { type: string; pane_id: string }[] }
    }
    expect(sent.method).toBe('events.subscribe')
    expect(sent.params.subscriptions.map((s) => s.pane_id)).toEqual(['w1:p1', 'w1:p2', 'w1:p3'])
    expect(sent.params.subscriptions.every((s) => s.type === 'pane.agent_status_changed')).toBe(true)
  })

  it('does not connect when there are no panes yet', () => {
    const feed = new HerdrStatusFeed({
      session: 'cookrew',
      configPath: '/c',
      listPanes: () => [],
      resolveSocketPath: () => '/tmp/h.sock',
      connect: () => {
        throw new Error('should not connect')
      }
    })
    expect(() => feed.start()).not.toThrow()
    expect(feed.connected).toBe(false)
    feed.stop()
  })

  it('survives the socket dropping without throwing', () => {
    const { feed, socket } = feedWith([{ paneId: 'w1:p1', label: 'a' }])
    expect(() => socket.close()).not.toThrow()
    expect(feed.connected).toBe(false)
    feed.stop()
  })

  it('coalesces a terminal-spawn burst and keeps the socket when panes are unchanged', async () => {
    let connects = 0
    let lists = 0
    const feed = new HerdrStatusFeed({
      session: 'cookrew',
      configPath: '/c',
      listPanes: () => {
        lists += 1
        return [{ paneId: 'w1:p1', label: 'cookrew_abc' }]
      },
      resolveSocketPath: () => '/tmp/h.sock',
      connect: () => {
        connects += 1
        return fakeSocket()
      }
    })
    feed.start()
    const initialLists = lists
    const initialConnects = connects

    // Long-run fixture: opening/closing the same transcript ten thousand times
    // must still own one subscription, not ten thousand retired sockets.
    for (let i = 0; i < 10_000; i += 1) feed.refreshSoon()
    await Promise.resolve()

    expect(lists - initialLists).toBe(1)
    expect(connects - initialConnects).toBe(0)
    feed.stop()
  })

  it('replaces the subscription once when the pane set changes', () => {
    const sockets = [fakeSocket(), fakeSocket()]
    let panes: FeedPane[] = [{ paneId: 'w1:p1', label: 'a' }]
    let connects = 0
    const feed = new HerdrStatusFeed({
      session: 'cookrew',
      configPath: '/c',
      listPanes: () => panes,
      resolveSocketPath: () => '/tmp/h.sock',
      connect: () => sockets[connects++]
    })
    feed.start()
    panes = [...panes, { paneId: 'w1:p2', label: 'b' }]
    feed.refresh()

    expect(connects).toBe(2)
    expect(sockets[0].ended()).toBe(true)
    expect(feed.connected).toBe(true)
    feed.stop()
  })

  it('an old socket closing cannot orphan the replacement or reconnect again', async () => {
    const sockets = [fakeSocket(), fakeSocket(), fakeSocket()]
    let panes: FeedPane[] = [{ paneId: 'w1:p1', label: 'a' }]
    let connects = 0
    const feed = new HerdrStatusFeed({
      session: 'cookrew',
      configPath: '/c',
      listPanes: () => panes,
      resolveSocketPath: () => '/tmp/h.sock',
      connect: () => sockets[connects++],
      reconnectMs: 1
    })
    feed.start()
    panes = [...panes, { paneId: 'w1:p2', label: 'b' }]
    feed.refresh()
    expect(connects).toBe(2)

    // Real net.Socket.end() closes asynchronously. This is the exact race:
    // socket B is current before socket A reports close.
    sockets[0].close()
    expect(feed.connected).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(connects).toBe(2)
    expect(sockets[1].ended()).toBe(false)
    feed.stop()
  })

  it('drops late data from the retired subscription inventory', () => {
    const sockets = [fakeSocket(), fakeSocket()]
    let panes: FeedPane[] = [{ paneId: 'w1:p1', label: 'a', status: 'idle' }]
    let connects = 0
    const feed = new HerdrStatusFeed({
      session: 'cookrew',
      configPath: '/c',
      listPanes: () => panes,
      resolveSocketPath: () => '/tmp/h.sock',
      connect: () => sockets[connects++]
    })
    feed.start()
    panes = [{ paneId: 'w1:p2', label: 'b', status: 'idle' }]
    feed.refresh()

    sockets[0].emit(EVENT('w1:p1', 'working') + '\n')
    expect(feed.statusFor('a')).toBeNull()
    expect(feed.statusFor('b')).toBe('idle')
    feed.stop()
  })

  it('keeps exactly one live socket across a long run of delayed closes', () => {
    const sockets: ReturnType<typeof fakeSocket>[] = []
    let panes: FeedPane[] = [{ paneId: 'w1:p1', label: 'a' }]
    const feed = new HerdrStatusFeed({
      session: 'cookrew',
      configPath: '/c',
      listPanes: () => panes,
      resolveSocketPath: () => '/tmp/h.sock',
      connect: () => {
        const socket = fakeSocket()
        sockets.push(socket)
        return socket
      }
    })
    feed.start()

    for (let i = 0; i < 500; i += 1) {
      const retired = sockets[sockets.length - 1]
      panes = [{ paneId: i % 2 === 0 ? 'w1:p2' : 'w1:p1', label: 'a' }]
      feed.refresh()
      // Model the old kernel close notification arriving only after the next
      // subscription is installed.
      retired.close()
      expect(sockets.filter((socket) => !socket.ended())).toHaveLength(1)
      expect(feed.connected).toBe(true)
    }

    feed.stop()
    expect(sockets.filter((socket) => !socket.ended())).toHaveLength(0)
  })

  it('error followed by close schedules only one replacement', async () => {
    const sockets = [fakeSocket(), fakeSocket()]
    let connects = 0
    const feed = new HerdrStatusFeed({
      session: 'cookrew',
      configPath: '/c',
      listPanes: () => [{ paneId: 'w1:p1', label: 'a' }],
      resolveSocketPath: () => '/tmp/h.sock',
      connect: () => sockets[connects++],
      reconnectMs: 1
    })
    feed.start()
    sockets[0].fail()
    sockets[0].close()
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(connects).toBe(2)
    feed.stop()
  })
})

describe('socketPathFor', () => {
  const LIST = JSON.stringify({
    sessions: [
      { name: 'default', socket_path: '/home/u/.config/herdr/herdr.sock' },
      { name: 'cookrew', socket_path: '/home/u/.config/herdr/sessions/cookrew/herdr.sock' }
    ]
  })

  it('reads socket_path — NOT `socket`', () => {
    // The JSON field and the human-readable column header differ; reading
    // `socket` yields undefined and the feed silently never connects.
    expect(socketPathFor('cookrew', LIST)).toBe('/home/u/.config/herdr/sessions/cookrew/herdr.sock')
  })

  it('never falls back to the USER session when ours is absent', () => {
    // Connecting to the default session would subscribe Cookrew to the user's
    // own panes.
    expect(socketPathFor('cookrew', JSON.stringify({ sessions: [{ name: 'default', socket_path: '/x' }] }))).toBeNull()
  })

  it('is null for junk rather than throwing into startup', () => {
    expect(socketPathFor('cookrew', 'no server running')).toBeNull()
  })
})

describe('panesFrom', () => {
  it('keeps only LABELLED panes — unlabelled ones are not Cookrew terminals', () => {
    const raw = JSON.stringify({
      result: {
        panes: [
          { pane_id: 'w1:p1', label: 'cookrew_abc' },
          { pane_id: 'w1:p2', label: null },
          { pane_id: 'w1:p3' }
        ]
      }
    })
    expect(panesFrom(raw)).toEqual([{ paneId: 'w1:p1', label: 'cookrew_abc' }])
  })

  it('is [] when herdr is not running', () => {
    expect(panesFrom('{"error":{"code":"server_not_running"}}')).toEqual([])
    expect(panesFrom('garbage')).toEqual([])
  })
})

describe('seeding — the blind spot events alone leave', () => {
  it('knows a pane state BEFORE any event arrives', () => {
    // Found live: events fire only on CHANGE, so a freshly started Cookrew
    // held no status for any of 17 panes that were all sitting at idle. Every
    // one of them would have fallen back to scraping for the whole run.
    const socket = fakeSocket()
    const feed = new HerdrStatusFeed({
      session: 'cookrew',
      configPath: '/c',
      listPanes: () => [{ paneId: 'w1:p1', label: 'cookrew_abc', status: 'idle' }],
      resolveSocketPath: () => '/tmp/h.sock',
      connect: () => socket
    })
    feed.start()
    expect(feed.statusFor('cookrew_abc')).toBe('idle')
    feed.stop()
  })

  it('seeds from a snapshot taken AFTER the subscription is written (herdr 0.9.0)', () => {
    // herdr 0.9.0: "New lifecycle event subscriptions now start with live
    // events rather than replaying retained history. API clients should
    // subscribe before taking their initial snapshot to avoid missing
    // changes." A pane that turned `working` between the list and the
    // subscribe used to be covered by the replay; now only a second list,
    // taken once the subscription is on the wire, can see it.
    const socket = fakeSocket()
    const order: string[] = []
    let lists = 0
    const feed = new HerdrStatusFeed({
      session: 'cookrew',
      configPath: '/c',
      listPanes: () => {
        lists += 1
        order.push(`list${lists}`)
        return [{ paneId: 'w1:p1', label: 'a', status: lists === 1 ? 'idle' : 'working' }]
      },
      resolveSocketPath: () => '/tmp/h.sock',
      connect: () => ({
        ...socket,
        write(line: string) {
          order.push('subscribe')
          socket.write(line)
        }
      })
    })
    feed.start()
    expect(order).toEqual(['list1', 'subscribe', 'list2'])
    expect(feed.statusFor('a')).toBe('working')
    feed.stop()
  })

  // A named pipe has no descriptor to write to before the loop says it is connected.
  it.skipIf(process.platform === 'win32')('has the subscription with herdr, not in a queue of its own, when the snapshot is taken', async () => {
    // A net.Socket keeps a write until the loop says the connection stands,
    // and the snapshot is a synchronous child process: the loop does not turn
    // before it. Measured against herdr 0.9.5 (2026-12-26): the subscription
    // was taken some 95 ms AFTER the snapshot. Here a herdr on a thread of its
    // own says when the subscription reached it, and the snapshot waits to see.
    const herdr = await herdrOnItsOwnThread()
    try {
      let lists = 0
      let reachedAtSnapshot = false
      const feed = new HerdrStatusFeed({
        session: 'cookrew',
        configPath: '/c',
        listPanes: () => {
          lists += 1
          if (lists === 2) {
            // The snapshot: the thread is held, as it is for the child process, for as long as herdr needs to read.
            Atomics.wait(herdr.reached, 0, 0, 2000)
            reachedAtSnapshot = Atomics.load(herdr.reached, 0) === 1
          }
          return [{ paneId: 'w1:p1', label: 'a', status: 'idle' }]
        },
        resolveSocketPath: () => herdr.file
      })
      feed.start()
      expect(lists).toBe(2)
      expect(reachedAtSnapshot).toBe(true)
      // And once the loop has turned, herdr has that one line and nothing after it.
      await new Promise((turned) => setTimeout(turned, 40))
      const got = await herdr.received()
      feed.stop()
      expect(got.endsWith('\n')).toBe(true)
      expect(got.indexOf('\n')).toBe(got.length - 1)
      expect(JSON.parse(got)).toEqual({
        id: 'cookrew-status',
        method: 'events.subscribe',
        params: { subscriptions: [{ type: 'pane.agent_status_changed', pane_id: 'w1:p1' }] }
      })
    } finally {
      await herdr.stop()
    }
  })

  it.skipIf(process.platform === 'win32')('sends a subscription longer than the socket takes at once whole, and once', async () => {
    const herdr = await herdrOnItsOwnThread()
    try {
      // Some 500 KB of subscriptions: more than a unix socket holds unread on macOS (8 KB) and on Linux (~200 KB).
      const panes: FeedPane[] = Array.from({ length: 7000 }, (_, i) => ({ paneId: `w${i}:p${i}-a-long-pane-id`, label: `cookrew_${i}`, status: 'idle' }))
      const feed = new HerdrStatusFeed({ session: 'cookrew', configPath: '/c', listPanes: () => panes, resolveSocketPath: () => herdr.file })
      feed.start()
      let got = ''
      for (let i = 0; i < 100 && !got.endsWith('\n'); i++) {
        await new Promise((turned) => setTimeout(turned, 20))
        got = await herdr.received()
      }
      feed.stop()
      expect(got.length).toBeGreaterThan(400_000)
      expect(got.indexOf('\n')).toBe(got.length - 1)
      const asked = JSON.parse(got) as { params: { subscriptions: Array<{ pane_id: string }> } }
      expect(asked.params.subscriptions.map((sub) => sub.pane_id)).toEqual(panes.map((pane) => pane.paneId))
    } finally {
      await herdr.stop()
    }
  })

  it('knows the pane labels before the subscription can deliver anything', () => {
    // The labels have to be seeded BEFORE the subscribe write, or an event
    // arriving in that window names a pane the feed has never heard of and is
    // dropped as "not ours" — silently, with nothing announced to the boot
    // timer that is waiting for exactly that first observation.
    const socket = fakeSocket()
    const seen: string[] = []
    const feed = new HerdrStatusFeed({
      session: 'cookrew',
      configPath: '/c',
      listPanes: () => [{ paneId: 'w1:p1', label: 'a', status: 'idle' }],
      resolveSocketPath: () => '/tmp/h.sock',
      connect: () => ({
        ...socket,
        write(line: string) {
          socket.write(line)
          socket.emit(EVENT('w1:p1', 'blocked') + '\n')
        }
      })
    })
    feed.on('status', (o: { sessionName: string; status: string }) =>
      seen.push(`${o.sessionName}:${o.status}`)
    )
    feed.start()
    expect(seen).toContain('a:blocked')
    feed.stop()
  })

  it('announces each pane ONCE across the split seed', () => {
    // The seed runs on both sides of the subscribe — labels first, status
    // after — and `record` announces every known-state observation. Announcing
    // the same pane twice would fire terminal.booted's boot timer twice.
    const socket = fakeSocket()
    const seen: string[] = []
    const feed = new HerdrStatusFeed({
      session: 'cookrew',
      configPath: '/c',
      listPanes: () => [
        { paneId: 'w1:p1', label: 'a', status: 'idle' },
        { paneId: 'w1:p2', label: 'b', status: 'working' }
      ],
      resolveSocketPath: () => '/tmp/h.sock',
      connect: () => socket
    })
    feed.on('status', (o: { sessionName: string; status: string }) =>
      seen.push(`${o.sessionName}:${o.status}`)
    )
    feed.start()
    expect(seen).toEqual(['a:idle', 'b:working'])
    feed.stop()
  })

  it('keeps the first list’s states when the post-subscribe snapshot comes back empty', () => {
    // A listing that fails or races a server restart must not blank the cache:
    // the pre-subscribe list is the older answer, but it is an answer.
    const socket = fakeSocket()
    let lists = 0
    const feed = new HerdrStatusFeed({
      session: 'cookrew',
      configPath: '/c',
      listPanes: () => {
        lists += 1
        return lists === 1 ? [{ paneId: 'w1:p1', label: 'a', status: 'working' }] : []
      },
      resolveSocketPath: () => '/tmp/h.sock',
      connect: () => socket
    })
    feed.start()
    expect(feed.statusFor('a')).toBe('working')
    feed.stop()
  })

  it('lets a later event override the seed', () => {
    const socket = fakeSocket()
    const feed = new HerdrStatusFeed({
      session: 'cookrew',
      configPath: '/c',
      listPanes: () => [{ paneId: 'w1:p1', label: 'a', status: 'idle' }],
      resolveSocketPath: () => '/tmp/h.sock',
      connect: () => socket
    })
    feed.start()
    socket.emit(EVENT('w1:p1', 'working') + '\n')
    expect(feed.statusFor('a')).toBe('working')
    feed.stop()
  })

  it('does NOT seed from an unknown status', () => {
    const raw = JSON.stringify({
      result: { panes: [{ pane_id: 'w1:p1', label: 'a', agent_status: 'unknown' }] }
    })
    expect(panesFrom(raw)).toEqual([{ paneId: 'w1:p1', label: 'a' }])
  })

  it('carries a known status through panesFrom', () => {
    const raw = JSON.stringify({
      result: { panes: [{ pane_id: 'w1:p1', label: 'a', agent_status: 'blocked' }] }
    })
    expect(panesFrom(raw)).toEqual([{ paneId: 'w1:p1', label: 'a', status: 'blocked' }])
  })
})

/** herdr's answer to the feed's subscription, as herdr 0.9.5 writes it. */
const TAKEN = JSON.stringify({ id: 'cookrew-status', result: { type: 'subscription_started' } })

describe('herdr says the subscription is taken', () => {
  /** A feed that sees the next of `looks` each time it lists the panes (the last one from then on). */
  function feedSeeing(looks: FeedPane[][]): {
    feed: HerdrStatusFeed
    socket: ReturnType<typeof fakeSocket>
    listed: () => number
    said: string[]
    retracted: string[]
  } {
    const socket = fakeSocket()
    let listed = 0
    const feed = new HerdrStatusFeed({
      session: 'cookrew',
      configPath: '/c',
      listPanes: () => looks[Math.min(listed++, looks.length - 1)],
      resolveSocketPath: () => '/tmp/h.sock',
      connect: () => socket
    })
    const said: string[] = []
    const retracted: string[] = []
    feed.on('status', ({ sessionName, status }: { sessionName: string; status: string }) => said.push(`${sessionName} ${status}`))
    feed.on('retracted', ({ sessionName }: { sessionName: string }) => retracted.push(sessionName))
    feed.start()
    return { feed, socket, listed: () => listed, said, retracted }
  }
  const A = (status?: FeedPane['status']): FeedPane => ({ paneId: 'w1:p1', label: 'a', ...(status ? { status } : {}) })
  const B = (status?: FeedPane['status']): FeedPane => ({ paneId: 'w1:p2', label: 'b', ...(status ? { status } : {}) })

  it('knows the answer from a refusal, another id and an event', () => {
    expect(isSubscriptionStarted(TAKEN)).toBe(true)
    expect(isSubscriptionStarted(JSON.stringify({ id: 'cookrew-status', error: { code: 'invalid_params', message: 'no such pane' } }))).toBe(false)
    expect(isSubscriptionStarted(JSON.stringify({ id: 'cookrew-status', result: { type: 'pong' } }))).toBe(false)
    expect(isSubscriptionStarted(JSON.stringify({ id: 'cookrew:7', result: { type: 'subscription_started' } }))).toBe(false)
    // Another client's subscription that only names this one.
    expect(isSubscriptionStarted(JSON.stringify({ id: 'another', result: { type: 'subscription_started', beside: 'cookrew-status' } }))).toBe(false)
    expect(isSubscriptionStarted(EVENT('w1:p1', 'working'))).toBe(false)
    // An event that only carries the id's letters somewhere.
    expect(isSubscriptionStarted(EVENT('cookrew-status', 'working'))).toBe(false)
    expect(isSubscriptionStarted('cookrew-status, but not JSON')).toBe(false)
    expect(isSubscriptionStarted('null')).toBe(false)
  })

  it('looks once more, and records only what changed unheard', () => {
    // herdr took the subscription after the seed's snapshot: `a` finished in between, and no event said so.
    const { feed, socket, listed, said } = feedSeeing([[A('working'), B('idle')], [A('working'), B('idle')], [A('idle'), B('idle')]])
    expect(listed()).toBe(2)
    expect(feed.statusFor('a')).toBe('working')
    expect(said).toEqual(['a working', 'b idle'])
    socket.emit(TAKEN + '\n')
    expect(listed()).toBe(3)
    expect(feed.statusFor('a')).toBe('idle')
    expect(feed.statusFor('b')).toBe('idle')
    // `b` stands as it was seeded: it is not announced again.
    expect(said).toEqual(['a working', 'b idle', 'a idle'])
    feed.stop()
  })

  it('looks once, whatever comes after', () => {
    const { feed, socket, listed, said } = feedSeeing([[A('idle')], [A('idle')], [A('idle')]])
    socket.emit(TAKEN + '\n')
    socket.emit(EVENT('w1:p1', 'working') + '\n')
    socket.emit(EVENT('w1:p1', 'idle') + '\n')
    expect(listed()).toBe(3)
    expect(said).toEqual(['a idle', 'a working', 'a idle'])
    feed.stop()
  })

  it('looks after the events that came with the answer: they are older than what it sees', () => {
    // `a` started working and finished again before the answer was read. The events say so in their order, and
    // the look, taken after both, has the last word: idle. Looked at first, the events would have left `working`.
    const { feed, socket, listed, said } = feedSeeing([[A('idle'), B('idle')], [A('idle'), B('idle')], [A('idle'), B('blocked')]])
    socket.emit(TAKEN + '\n' + EVENT('w1:p1', 'working') + '\n' + EVENT('w1:p2', 'working') + '\n')
    expect(listed()).toBe(3)
    expect(feed.statusFor('a')).toBe('idle')
    expect(feed.statusFor('b')).toBe('blocked')
    expect(said).toEqual(['a idle', 'b idle', 'a working', 'b working', 'a idle', 'b blocked'])
    feed.stop()
  })

  it('takes the answer in pieces', () => {
    const { feed, socket, listed } = feedSeeing([[A('working')], [A('working')], [A('blocked')]])
    socket.emit(TAKEN.slice(0, 20))
    expect(listed()).toBe(2)
    socket.emit(TAKEN.slice(20) + '\n')
    expect(listed()).toBe(3)
    expect(feed.statusFor('a')).toBe('blocked')
    feed.stop()
  })

  it('withdraws a state herdr no longer stands behind', () => {
    // The retraction was the change nobody heard: a `working` left behind holds a turn open for good.
    const { feed, socket, said, retracted } = feedSeeing([[A('working'), B('idle')], [A('working'), B('idle')], [A(), B('idle')]])
    socket.emit(TAKEN + '\n')
    expect(feed.statusFor('a')).toBeNull()
    expect(feed.statusFor('b')).toBe('idle')
    expect(retracted).toEqual(['a'])
    expect(said).toEqual(['a working', 'b idle'])
    feed.stop()
  })

  it('withdraws nothing for a pane it held no state of', () => {
    const { feed, socket, retracted, said } = feedSeeing([[A(), B('idle')], [A(), B('idle')], [A(), B('idle')]])
    socket.emit(TAKEN + '\n')
    expect(feed.statusFor('a')).toBeNull()
    expect(retracted).toEqual([])
    expect(said).toEqual(['b idle'])
    feed.stop()
  })

  it('keeps what it holds when that look comes back empty', () => {
    const { feed, socket, listed, said, retracted } = feedSeeing([[A('working')], [A('working')], []])
    socket.emit(TAKEN + '\n')
    expect(listed()).toBe(3)
    expect(feed.statusFor('a')).toBe('working')
    expect(said).toEqual(['a working'])
    expect(retracted).toEqual([])
    feed.stop()
  })

  it('leaves a pane the subscription does not name to the next refresh', () => {
    const { feed, socket, said } = feedSeeing([[A('idle')], [A('idle')], [A('idle'), B('working')]])
    socket.emit(TAKEN + '\n')
    expect(feed.statusFor('b')).toBeNull()
    expect(said).toEqual(['a idle'])
    feed.stop()
  })

  it('does not look for a refusal, nor for the answer to a subscription it retired', () => {
    const sockets = [fakeSocket(), fakeSocket()]
    let panes: FeedPane[] = [A('idle')]
    let listed = 0
    let connects = 0
    const feed = new HerdrStatusFeed({
      session: 'cookrew',
      configPath: '/c',
      listPanes: () => {
        listed += 1
        return panes
      },
      resolveSocketPath: () => '/tmp/h.sock',
      connect: () => sockets[connects++]
    })
    feed.start()
    sockets[0].emit(JSON.stringify({ id: 'cookrew-status', error: { code: 'invalid_params', message: 'no such pane' } }) + '\n')
    expect(listed).toBe(2)
    panes = [A('idle'), B('idle')]
    feed.refresh()
    const before = listed
    sockets[0].emit(TAKEN + '\n')
    expect(listed).toBe(before)
    sockets[1].emit(TAKEN + '\n')
    expect(listed).toBe(before + 1)
    feed.stop()
  })
})

describe('staleness — the frozen checkpoint rail (2026-08-09)', () => {
  // The conductor's turn store stopped at the SECOND the herdr server died
  // and stayed frozen for five hours: the feed cached `working`, the socket
  // dropped, and nothing ever retracted it — so turn-tracker's poll returned
  // early on every tick and no turn could finalize. Two invariants close it.

  it('a dropped connection ERASES every cached status', () => {
    const { feed, socket } = feedWith([
      { paneId: 'w1:p1', label: 'cookrew_abc', status: 'working' }
    ])
    expect(feed.statusFor('cookrew_abc')).toBe('working')
    socket.close()
    // Null means "no signal": callers fall back to inference, which is
    // strictly better than a fact about a world that has moved on.
    expect(feed.statusFor('cookrew_abc')).toBeNull()
  })

  it('an `unknown` event ERASES the entry rather than skipping the update', () => {
    const { feed, socket } = feedWith([
      { paneId: 'w1:p1', label: 'cookrew_abc', status: 'working' }
    ])
    expect(feed.statusFor('cookrew_abc')).toBe('working')
    socket.emit(EVENT('w1:p1', 'unknown') + '\n')
    expect(feed.statusFor('cookrew_abc')).toBeNull()
  })
})

describe('a retraction is announced', () => {
  it("herdr's unknown emits 'retracted' with the session name, and statusFor answers null", () => {
    const { feed, socket } = feedWith([{ paneId: 'w1:p1', label: 'cookrew_a', status: 'working' }])
    const retracted: string[] = []
    feed.on('retracted', ({ sessionName }: { sessionName: string }) => retracted.push(sessionName))
    expect(feed.statusFor('cookrew_a')).toBe('working')
    socket.emit(EVENT('w1:p1', 'unknown') + '\n')
    expect(feed.statusFor('cookrew_a')).toBeNull()
    expect(retracted).toEqual(['cookrew_a'])
    feed.stop()
  })
})
