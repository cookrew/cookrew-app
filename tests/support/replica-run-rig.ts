/**
 * ONE REPLICA RUN ON FAKES, WITH ITS CLOCKS IN THE TEST'S HAND (replica-run-line.test.ts):
 * a socket the test opens, fails and closes; a copy document whose scroll
 * position is real state (scrollTo moves it, a scroll event pokes the run);
 * animation frames and timers that run only when the test says.
 */
import type { ReplicaUp } from '../../src/shared/replica-wire'
import type { RecordedEvent, ReplicaPhase } from '../../src/renderer/src/replica/replica-apply'
import { startReplicaRun, type ReplicaRun, type ReplicaRunOptions, type ReplicaSocket } from '../../src/renderer/src/replica/replica-run'
import type { ReplayerLike, ReplayerMaker } from '../../src/renderer/src/replica/replica-surface'
import { FakeDocument, FakeElement, FakeMirror, fakeClock, type FakeClock } from './replica-fake-doc'

/** The recorded id of the copy's document (the snapshot's root). */
export const DOC_ID = 1

export class ScrollingDocument extends FakeDocument {
  readonly scrolls: { left: number; top: number; behavior?: string }[] = []
  readonly scrollingElement = {
    scrollLeft: 0,
    scrollTop: 0,
    scrollTo: (options: { left: number; top: number; behavior?: string }): void => {
      this.scrolls.push(options)
      this.scrollingElement.scrollLeft = options.left
      this.scrollingElement.scrollTop = options.top
    }
  }
  /** The finger moved the copy: its position, then its scroll event. */
  fingerTo(y: number): void {
    this.scrollingElement.scrollTop = y
    this.fire('scroll', new FakeElement('html'))
  }
  y(): number {
    return this.scrollingElement.scrollTop
  }
}

export interface TestSocket extends ReplicaSocket {
  readyState: number
  readonly sent: ReplicaUp[]
  /** The line fails (error, then close), as a refused or broken socket does. */
  fail(): void
  /** The far end closes the line. */
  drop(): void
}

export interface RunRig {
  readonly run: ReplicaRun
  readonly phases: ReplicaPhase[]
  readonly closedLines: boolean[]
  readonly sockets: TestSocket[]
  readonly docs: ScrollingDocument[]
  readonly drawn: RecordedEvent[]
  /** The path each replica socket was opened on. */
  readonly paths: string[]
  /** Each byte total the run reported (replica-traffic.ts), in order. */
  readonly bytes: number[]
  readonly clock: FakeClock
  socket(): TestSocket
  receive(message: object): void
  /** Run the animation frames asked for so far. */
  frame(): void
  /** Let the host and rrweb "load" (they wait until this when the rig is made with `held`). */
  ready(): void
}

function testSocket(): TestSocket {
  const socket: TestSocket = {
    readyState: 1,
    sent: [],
    onmessage: null,
    onclose: null,
    onerror: null,
    send(text: string) {
      socket.sent.push(JSON.parse(text) as ReplicaUp)
    },
    close() {
      socket.readyState = 3
    },
    fail() {
      socket.readyState = 3
      socket.onerror?.()
      socket.onclose?.()
    },
    drop() {
      socket.readyState = 3
      socket.onclose?.()
    }
  }
  return socket
}

/**
 * `held`: the host and rrweb wait for ready(); `unopenable`: opening the socket throws; `loadThrows`:
 * asking for rrweb throws at once; `opensLater`: the socket is still connecting (readyState 0) until the
 * test sets it open.
 */
export interface RunRigOptions extends Partial<Pick<ReplicaRunOptions, 'mountMs' | 'earlyLimits'>> {
  readonly held?: boolean
  readonly unopenable?: boolean
  readonly loadThrows?: boolean
  readonly opensLater?: boolean
  readonly dataLow?: boolean
}

export function runRig(options: RunRigOptions = {}): RunRig {
  const clock = fakeClock()
  const frames: (() => void)[] = []
  const phases: ReplicaPhase[] = []
  const closedLines: boolean[] = []
  const sockets: TestSocket[] = []
  const docs: ScrollingDocument[] = []
  const drawn: RecordedEvent[] = []
  const paths: string[] = []
  const bytes: number[] = []
  let release: () => void = () => undefined
  const gate = options.held ? new Promise<void>((resolve) => (release = resolve)) : Promise.resolve()
  const make: ReplayerMaker = () => {
    const doc = new ScrollingDocument()
    docs.push(doc)
    const mirror = new FakeMirror()
    mirror.add(doc as unknown as FakeElement, DOC_ID)
    const replayer: ReplayerLike = {
      iframe: { style: { setProperty: () => undefined }, contentDocument: doc } as unknown as HTMLIFrameElement,
      addEvent: (event) => void drawn.push(event),
      startLive: () => undefined,
      enableInteract: () => undefined,
      destroy: () => undefined,
      getMirror: () => mirror
    }
    return replayer
  }
  const run = startReplicaRun({
    browserId: 'r1',
    container: {} as HTMLElement,
    openSocket: (path) => {
      paths.push(path)
      if (options.unopenable) throw new Error('no socket for this path')
      const socket = testSocket()
      if (options.opensLater) socket.readyState = 0
      sockets.push(socket)
      return socket
    },
    loadReplayer: () => {
      if (options.loadThrows) throw new Error('no import() here')
      return gate.then(() => make)
    },
    onPhase: (phase) => void phases.push(phase),
    onLineClosed: (afterMount) => void closedLines.push(afterMount),
    onBytes: (total) => void bytes.push(total),
    createHost: () => ({ frame: {} as HTMLIFrameElement, ready: Promise.resolve({ body: {} } as Document), dispose: () => undefined }),
    timing: {
      ...clock.timing,
      frame: (runFrame) => {
        frames.push(runFrame)
        return frames.length
      },
      cancelFrame: () => undefined
    },
    ...(options.mountMs === undefined ? {} : { mountMs: options.mountMs }),
    ...(options.dataLow === undefined ? {} : { dataLow: options.dataLow }),
    ...(options.earlyLimits === undefined ? {} : { earlyLimits: options.earlyLimits })
  })
  return {
    run,
    phases,
    closedLines,
    sockets,
    docs,
    drawn,
    paths,
    bytes,
    clock,
    socket: () => {
      const last = sockets.at(-1)
      if (!last) throw new Error('no replica line was opened')
      return last
    },
    receive: (message) => sockets.at(-1)?.onmessage?.({ data: JSON.stringify(message) }),
    frame: () => {
      for (const due of frames.splice(0)) due()
    },
    ready: () => release()
  }
}

export const ticks = async (): Promise<void> => {
  for (let n = 0; n < 8; n += 1) await Promise.resolve()
}
