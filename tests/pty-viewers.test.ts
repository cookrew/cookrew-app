import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { PtyViewers } from '../src/main/pty-viewers'

class Pane extends EventEmitter {
  constructor(private readonly screen: string) {
    super()
  }
  geometry(): object {
    return { cols: 100, rows: 30 }
  }
  replayFrame(): string {
    return this.screen
  }
}

class Sender extends EventEmitter {
  readonly sent: [string, unknown][] = []
  dead = false
  isDestroyed(): boolean {
    return this.dead
  }
  send(channel: string, ...args: unknown[]): void {
    this.sent.push([channel, args[0]])
  }
  data(): unknown[] {
    return this.sent.filter(([channel]) => channel === 'pty:data:t').map(([, value]) => value)
  }
}

function setup() {
  let pane: Pane | undefined = new Pane('first')
  const spawned = new EventEmitter()
  const deps = {
    session: () => pane,
    onSpawn: (id: string, listener: (next: Pane) => void) => {
      spawned.on(id, listener)
      return () => void spawned.removeListener(id, listener)
    },
    acquire: vi.fn(() => true),
    ensure: vi.fn(() => true),
    release: vi.fn(),
    subscribe: vi.fn(),
    unsubscribe: vi.fn()
  }
  return { deps, viewers: new PtyViewers<Pane>(deps), pane: () => pane as Pane, put: (next?: Pane) => void (pane = next), spawned }
}

describe('the window’s live views of terminals', () => {
  it('shows the size, the screen, then what the pane writes', () => {
    const { viewers, pane } = setup()
    const window = new Sender()
    expect(viewers.attach('t', window)).toBe(true)
    pane().emit('data', 'more')
    expect(window.sent).toEqual([
      ['pty:hello:t', { cols: 100, rows: 30 }],
      ['pty:data:t', 'first'],
      ['pty:data:t', 'more']
    ])
  })

  it('goes on with the new pane once a shell left with exit starts again', () => {
    const { viewers, pane, put, deps, spawned } = setup()
    const window = new Sender()
    viewers.attach('t', window)
    const old = pane()
    const next = new Pane('second')
    put(next)
    spawned.emit('t', next)
    next.emit('data', 'typed')
    old.emit('data', 'late')
    expect(window.data()).toEqual(['first', 'second', 'typed'])
    // The same view all along: one lease, one subscription.
    expect(deps.acquire).toHaveBeenCalledTimes(1)
    expect(deps.release).not.toHaveBeenCalled()
    viewers.detach('t', window)
    expect(deps.release).toHaveBeenCalledTimes(1)
    expect(next.listenerCount('data')).toBe(0)
    expect(spawned.listenerCount('t')).toBe(0)
  })

  it('draws nothing again for the pane already viewed', () => {
    const { viewers, pane, spawned } = setup()
    const window = new Sender()
    viewers.attach('t', window)
    spawned.emit('t', pane())
    expect(window.data()).toEqual(['first'])
  })

  it('replaces a viewer rather than doubling it, and lets a closed window go', () => {
    const { viewers, pane, deps } = setup()
    const first = new Sender()
    const second = new Sender()
    viewers.attach('t', first)
    viewers.attach('t', second)
    pane().emit('data', 'x')
    expect(first.data()).toEqual(['first'])
    expect(second.data()).toEqual(['first', 'x'])
    viewers.detach('t', first) // the old window's late goodbye
    expect(deps.release).not.toHaveBeenCalled()
    second.dead = true
    pane().emit('data', 'y')
    expect(deps.release).toHaveBeenCalledTimes(1)
    expect(deps.unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('takes no lease on a terminal with no pane', () => {
    const { viewers, put, deps } = setup()
    put(undefined)
    expect(viewers.attach('t', new Sender())).toBe(false)
    expect(deps.release).toHaveBeenCalledTimes(1)
  })
})
