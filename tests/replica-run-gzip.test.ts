// A RUN ASKS FOR GZIP ONLY WHEN IT CAN OPEN IT (replica/replica-run.ts, replica-line.ts).
//
// An old Mac ignores the ask and sends plain, which is drawn as always; an old
// phone never asks, so a new Mac sends it plain. A phone with no
// DecompressionStream does not ask either.
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { snapshotChunks } from '../src/shared/replica-wire'
import type { RecordedEvent } from '../src/renderer/src/replica/replica-apply'
import { startReplicaRun, type ReplicaRun, type ReplicaSocket } from '../src/renderer/src/replica/replica-run'
import type { ReplayerLike, ReplayerMaker } from '../src/renderer/src/replica/replica-surface'
import { FakeDocument, FakeMirror, fakeClock } from './support/replica-fake-doc'

const META = { type: 4, timestamp: 1, data: { href: '', width: 390, height: 700 } }
const FULL = { type: 2, timestamp: 1, data: { node: { type: 0, id: 1, childNodes: [] }, initialOffset: { left: 0, top: 0 } } }
const hello = { t: 'rhello', v: 1, gen: 1, title: 'p', vw: 390, vh: 700 }

class FrameDocument extends FakeDocument {
  readonly scrollingElement = { scrollLeft: 0, scrollTop: 0 }
}

const settle = async (): Promise<void> => {
  for (let n = 0; n < 20; n += 1) await new Promise((done) => setTimeout(done, 0))
}

let run: ReplicaRun | null = null
afterEach(() => {
  run?.stop()
  run = null
  vi.unstubAllGlobals()
})

function start() {
  const paths: string[] = []
  const drawn: RecordedEvent[] = []
  const clock = fakeClock()
  const make: ReplayerMaker = () => {
    const replayer: ReplayerLike = {
      iframe: { style: { setProperty: () => undefined }, contentDocument: new FrameDocument() } as unknown as HTMLIFrameElement,
      addEvent: (event) => void drawn.push(event),
      startLive: () => undefined,
      enableInteract: () => undefined,
      destroy: () => undefined,
      getMirror: () => new FakeMirror()
    }
    return replayer
  }
  const socket: ReplicaSocket = { readyState: 1, onmessage: null, onclose: null, onerror: null, send: () => undefined, close: () => undefined }
  const phases: string[] = []
  run = startReplicaRun({
    browserId: 'r 1',
    container: {} as HTMLElement,
    openSocket: (path) => {
      paths.push(path)
      return socket
    },
    loadReplayer: () => Promise.resolve(make),
    onPhase: (phase) => void phases.push(phase.kind),
    onLineClosed: () => undefined,
    createHost: () => ({ frame: {} as HTMLIFrameElement, ready: Promise.resolve({ body: {} } as Document), dispose: () => undefined }),
    timing: { ...clock.timing, frame: () => 0, cancelFrame: () => undefined }
  })
  return { paths, drawn, phases, receive: (message: object) => socket.onmessage?.({ data: JSON.stringify(message) }) }
}

describe('the replica socket a run opens', () => {
  it('asks for gzip when this browser can inflate it, and says it will tell when its copy is drawn', async () => {
    const r = start()
    await settle()
    expect(r.paths).toEqual(['/api/browser/r%201/replica?enc=gzip&native=1'])
  })

  it('asks for no encoding when it cannot (no DecompressionStream): the Mac sends it plain', async () => {
    vi.stubGlobal('DecompressionStream', undefined)
    const r = start()
    await settle()
    expect(r.paths).toEqual(['/api/browser/r%201/replica?native=1'])
  })

  it('a compressed snapshot off the line is drawn: the copy is native', async () => {
    const r = start()
    await settle()
    for (const message of [hello, ...snapshotChunks(1, gzipSync(JSON.stringify([META, FULL])).toString('base64'), 'gzip')]) r.receive(message)
    await settle()
    expect(r.phases).toEqual(['native'])
    expect(r.drawn.map((event) => event.type)).toContain(2)
  })
})
