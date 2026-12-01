// ONE REPLICA RUN FETCHES ITS REFS ON THE CARD'S OWN ROUTE, AND LETS THEM GO (replica/replica-run.ts · fetchResource).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { snapshotChunks } from '../src/shared/replica-wire'
import type { RecordedEvent } from '../src/renderer/src/replica/replica-apply'
import { startReplicaRun, type ReplicaRun } from '../src/renderer/src/replica/replica-run'
import type { ReplayerLike, ReplayerMaker } from '../src/renderer/src/replica/replica-surface'
import { REPLICA_PLACEHOLDER_IMAGE } from '../src/renderer/src/replica/replica-placeholder'
import { FakeDocument, FakeMirror, fakeClock } from './support/replica-fake-doc'

const REF = 'abcdef01'
const FULL = { type: 2, timestamp: 1, data: { node: { type: 0, id: 1, childNodes: [{ type: 2, id: 2, tagName: 'img', attributes: { src: `cookrewref:${REF}` }, childNodes: [] }] } } }
const hello = { t: 'rhello', v: 1, gen: 1, title: 'p', vw: 390, vh: 700 }

const settle = async (): Promise<void> => {
  for (let n = 0; n < 5; n += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

/** The copy's <img>, as rrweb would have built it: what a patch sets. */
class CopyImage {
  readonly nodeType = 1
  readonly isConnected = true
  private readonly attrs = new Map<string, string>()
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null
  }
}

function rig(fetchResource: (path: string, signal: AbortSignal) => Promise<Response>): {
  run: ReplicaRun
  drawn: RecordedEvent[]
  img: CopyImage
  receive(message: object): void
} {
  const drawn: RecordedEvent[] = []
  const img = new CopyImage()
  const mirror = Object.assign(new FakeMirror(), { getNode: (id: number) => (id === 2 ? (img as unknown as Node) : null) })
  const make: ReplayerMaker = () =>
    ({
      iframe: { style: { setProperty: () => undefined }, contentDocument: new FakeDocument() } as unknown as HTMLIFrameElement,
      addEvent: (event) => void drawn.push(event),
      startLive: () => undefined,
      enableInteract: () => undefined,
      destroy: () => undefined,
      getMirror: () => mirror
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
  return { run, drawn, img, receive: (message) => socket.onmessage?.({ data: JSON.stringify(message) }) }
}

let running: ReplicaRun | null = null
afterEach(() => {
  running?.stop()
  running = null
  vi.restoreAllMocks()
})

describe('a run’s pictures', () => {
  it('are asked on the card’s replica route for the gen on screen; the copy is drawn first, and the picture put in its node once it is a blob: URL; stopping lets them go', async () => {
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:phone/hero')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    let answer: (response: Response) => void = () => undefined
    const fetchResource = vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)))
    const made = rig(fetchResource)
    running = made.run
    await settle()
    for (const message of [hello, ...snapshotChunks(1, JSON.stringify([FULL]))]) made.receive(message)
    // Drawn with the placeholder before the bytes are even answered.
    expect(JSON.stringify(made.drawn)).toContain(REPLICA_PLACEHOLDER_IMAGE)
    expect(JSON.stringify(made.drawn)).not.toContain('cookrewref:')
    await settle()
    expect(fetchResource).toHaveBeenCalledWith(`/api/browser/r1/replica/res?gen=1&ref=${REF}`, expect.any(AbortSignal))
    answer(new Response(new Uint8Array([1, 2]), { headers: { 'content-type': 'image/png' } }))
    await settle()
    expect(create).toHaveBeenCalledTimes(1)
    expect(made.img.getAttribute('src')).toBe('blob:phone/hero')
    made.run.stop()
    running = null
    expect(revoke).toHaveBeenCalledWith('blob:phone/hero')
  })

  it('a ref the Mac would not give leaves the copy drawn, with its placeholder', async () => {
    const create = vi.spyOn(URL, 'createObjectURL')
    const made = rig(async () => new Response('no', { status: 404 }))
    running = made.run
    await settle()
    for (const message of [hello, ...snapshotChunks(1, JSON.stringify([FULL]))]) made.receive(message)
    await settle()
    expect(JSON.stringify(made.drawn)).toContain(REPLICA_PLACEHOLDER_IMAGE)
    expect(made.img.getAttribute('src')).toBeNull()
    expect(create).not.toHaveBeenCalled()
  })
})
