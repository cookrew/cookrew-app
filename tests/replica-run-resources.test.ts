// ONE REPLICA RUN FETCHES ITS REFS ON THE CARD'S OWN ROUTE, AND LETS THEM GO (replica/replica-run.ts · fetchResource).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { snapshotChunks } from '../src/shared/replica-wire'
import type { RecordedEvent } from '../src/renderer/src/replica/replica-apply'
import { startReplicaRun, type ReplicaRun } from '../src/renderer/src/replica/replica-run'
import type { ReplayerLike, ReplayerMaker } from '../src/renderer/src/replica/replica-surface'
import { FakeDocument, FakeMirror, fakeClock } from './support/replica-fake-doc'

const REF = 'abcdef01'
const FULL = { type: 2, timestamp: 1, data: { node: { type: 0, id: 1, childNodes: [{ type: 2, id: 2, tagName: 'img', attributes: { src: `cookrewref:${REF}` }, childNodes: [] }] } } }
const hello = { t: 'rhello', v: 1, gen: 1, title: 'p', vw: 390, vh: 700 }

const settle = async (): Promise<void> => {
  for (let n = 0; n < 5; n += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

function rig(fetchResource: (path: string, signal: AbortSignal) => Promise<Response>): { run: ReplicaRun; drawn: RecordedEvent[]; receive(message: object): void } {
  const drawn: RecordedEvent[] = []
  const make: ReplayerMaker = () =>
    ({
      iframe: { style: { setProperty: () => undefined }, contentDocument: new FakeDocument() } as unknown as HTMLIFrameElement,
      addEvent: (event) => void drawn.push(event),
      startLive: () => undefined,
      enableInteract: () => undefined,
      destroy: () => undefined,
      getMirror: () => new FakeMirror()
    }) satisfies ReplayerLike
  const socket = { readyState: 1, onmessage: null as ((event: { data: unknown }) => void) | null, onclose: null, onerror: null, send: () => undefined, close: () => undefined }
  const run = startReplicaRun({
    browserId: 'r1',
    container: {} as HTMLElement,
    openSocket: () => socket,
    loadReplayer: () => Promise.resolve(make),
    onPhase: () => undefined,
    onLineClosed: () => undefined,
    fetchResource,
    createHost: () => ({ frame: {} as HTMLIFrameElement, ready: Promise.resolve({ body: {} } as Document), dispose: () => undefined }),
    timing: { ...fakeClock().timing, frame: () => 0, cancelFrame: () => undefined }
  })
  return { run, drawn, receive: (message) => socket.onmessage?.({ data: JSON.stringify(message) }) }
}

let running: ReplicaRun | null = null
afterEach(() => {
  running?.stop()
  running = null
  vi.restoreAllMocks()
})

describe('a run’s pictures', () => {
  it('are asked on the card’s replica route for the gen on screen, and drawn as blob: URLs; stopping lets them go', async () => {
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:phone/hero')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    const fetchResource = vi.fn(async () => new Response(new Uint8Array([1, 2]), { headers: { 'content-type': 'image/png' } }))
    const made = rig(fetchResource)
    running = made.run
    await settle()
    for (const message of [hello, ...snapshotChunks(1, JSON.stringify([FULL]))]) made.receive(message)
    await settle()
    expect(fetchResource).toHaveBeenCalledWith(`/api/browser/r1/replica/res?gen=1&ref=${REF}`, expect.any(AbortSignal))
    expect(create).toHaveBeenCalledTimes(1)
    const text = JSON.stringify(made.drawn)
    expect(text).toContain('blob:phone/hero')
    expect(text).not.toContain('cookrewref:')
    made.run.stop()
    running = null
    expect(revoke).toHaveBeenCalledWith('blob:phone/hero')
  })

  it('a ref the Mac would not give leaves the copy drawn, with the ref where it was', async () => {
    const create = vi.spyOn(URL, 'createObjectURL')
    const made = rig(async () => new Response('no', { status: 404 }))
    running = made.run
    await settle()
    for (const message of [hello, ...snapshotChunks(1, JSON.stringify([FULL]))]) made.receive(message)
    await settle()
    expect(JSON.stringify(made.drawn)).toContain(`cookrewref:${REF}`)
    expect(create).not.toHaveBeenCalled()
  })
})
