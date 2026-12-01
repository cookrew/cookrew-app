// ONE REPLICA RUN, THE FINGER'S SIDE (replica/replica-run.ts with replica-capture.ts).
//
// The run attaches the capture to each copy rrweb builds, with that copy's
// mirror; sends the intents on the replica socket as JSON, for the gen on
// screen; takes a typed-in field's own echo out of the Mac's batch before
// rrweb draws it; passes the read-only hint up; and leaves no listener behind
// when the copy falls back to the picture or the card closes.
import { afterEach, describe, expect, it } from 'vitest'
import { snapshotChunks, type ReplicaUp } from '../src/shared/replica-wire'
import type { RecordedEvent } from '../src/renderer/src/replica/replica-apply'
import { REPLICA_ACK_MS, type ReplicaHint } from '../src/renderer/src/replica/replica-acting'
import { startReplicaRun, type ReplicaRun, type ReplicaSocket } from '../src/renderer/src/replica/replica-run'
import type { ReplayerLike, ReplayerMaker } from '../src/renderer/src/replica/replica-surface'
import { FakeDocument, FakeElement, FakeMirror, fakeClock } from './support/replica-fake-doc'

const META = { type: 4, timestamp: 1, data: { href: '', width: 390, height: 700 } }
const FULL = { type: 2, timestamp: 1, data: { node: { type: 0, id: 1, childNodes: [] }, initialOffset: { left: 0, top: 0 } } }
const hello = (gen: number, extra: object = {}): object => ({ t: 'rhello', v: 1, gen, title: 'p', vw: 390, vh: 700, ...extra })
const inputEvent = (id: number, text: string): RecordedEvent => ({ type: 3, timestamp: 2, data: { source: 5, id, text, isChecked: false } })
const textEvent: RecordedEvent = { type: 3, timestamp: 2, data: { source: 0, texts: [{ id: 9, value: 'x' }], attributes: [], removes: [], adds: [] } }

const ticks = async (): Promise<void> => {
  for (let n = 0; n < 5; n += 1) await Promise.resolve()
}

class FrameDocument extends FakeDocument {
  readonly scrollingElement = { scrollLeft: 0, scrollTop: 0 }
}

function rig(): {
  run: ReplicaRun
  socket: ReplicaSocket & { sent: ReplicaUp[] }
  frames: FrameDocument[]
  drawn: RecordedEvent[]
  hints: (ReplicaHint | null)[]
  clock: ReturnType<typeof fakeClock>
  button: FakeElement
  field: FakeElement
  receive(message: object): void
} {
  const clock = fakeClock()
  const frames: FrameDocument[] = []
  const drawn: RecordedEvent[] = []
  const hints: (ReplicaHint | null)[] = []
  const mirror = new FakeMirror()
  const button = mirror.add(new FakeElement('button', { type: 'button' }), 40)
  const field = mirror.add(new FakeElement('input', { type: 'text' }), 20)
  const make: ReplayerMaker = () => {
    const doc = new FrameDocument()
    frames.push(doc)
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
  const socket = {
    readyState: 1,
    sent: [] as ReplicaUp[],
    onmessage: null as ((event: { data: unknown }) => void) | null,
    onclose: null as (() => void) | null,
    onerror: null as (() => void) | null,
    send(text: string) {
      socket.sent.push(JSON.parse(text) as ReplicaUp)
    },
    close() {
      socket.readyState = 3
    }
  }
  const run = startReplicaRun({
    browserId: 'r1',
    container: {} as HTMLElement,
    openSocket: () => socket,
    loadReplayer: () => Promise.resolve(make),
    onPhase: () => undefined,
    onLineClosed: () => undefined,
    onHint: (hint) => void hints.push(hint),
    createHost: () => ({ frame: {} as HTMLIFrameElement, ready: Promise.resolve({ body: {} } as Document), dispose: () => undefined }),
    timing: { ...clock.timing, frame: () => 0, cancelFrame: () => undefined }
  })
  return {
    run,
    socket,
    frames,
    drawn,
    hints,
    clock,
    button,
    field,
    receive: (message) => socket.onmessage?.({ data: JSON.stringify(message) })
  }
}

let r: ReturnType<typeof rig> | null = null
afterEach(() => {
  r?.run.stop()
  r = null
})

async function mounted(gen = 1): Promise<ReturnType<typeof rig>> {
  const made = r ?? rig()
  r = made
  await ticks()
  for (const message of [hello(gen), ...snapshotChunks(gen, JSON.stringify([META, FULL]))]) made.receive(message)
  await ticks()
  return made
}

describe('the finger on a mounted copy', () => {
  it('a tap goes on the replica socket as an rintent for the gen on screen', async () => {
    const m = await mounted(3)
    const doc = m.frames[0]
    doc.fire('pointerdown', m.button)
    doc.fire('click', m.button)
    expect(m.socket.sent.filter((one) => one.t === 'rintent')).toEqual([{ t: 'rintent', gen: 3, aid: 1, kind: 'tap', id: 40 }])
  })

  it("a typed-in field's own echo is taken out of the Mac's batch before rrweb draws it", async () => {
    const m = await mounted()
    const doc = m.frames[0]
    doc.fire('focusin', m.field)
    m.field.value = 'a'
    doc.fire('input', m.field)
    m.field.value = 'ab'
    doc.fire('input', m.field)
    const before = m.drawn.length
    m.receive({ t: 'rmut', gen: 1, seq: 1, ops: JSON.stringify([inputEvent(20, 'a'), textEvent]) })
    await ticks()
    expect(m.drawn.slice(before)).toEqual([textEvent])
    expect(m.socket.sent.flatMap((one) => (one.t === 'rintent' ? [`${one.kind} ${one.value ?? one.id}`] : []))).toEqual(['focus 20', 'input a'])
  })

  it('says read-only when a tap on a control is never answered', async () => {
    const m = await mounted()
    m.frames[0].fire('pointerdown', m.button)
    m.frames[0].fire('click', m.button)
    m.clock.advance(REPLICA_ACK_MS)
    expect(m.hints.at(-1)).toBe('readonly')
  })
})

describe('the Mac is told when a copy is drawn (rnative): its tiles start only then', () => {
  it('nothing is said before the copy is drawn; once it is, rnative for its gen, once', async () => {
    const m = rig()
    r = m
    await ticks()
    m.receive(hello(3))
    await ticks()
    expect(m.socket.sent.filter((one) => one.t === 'rnative')).toEqual([])
    for (const message of snapshotChunks(3, JSON.stringify([META, FULL]))) m.receive(message)
    await ticks()
    m.receive({ t: 'rmut', gen: 3, seq: 1, ops: JSON.stringify([textEvent]) })
    await ticks()
    expect(m.socket.sent.filter((one) => one.t === 'rnative')).toEqual([{ t: 'rnative', gen: 3 }])
  })

  it('each new gen drawn says so again, for that gen', async () => {
    const m = await mounted(3)
    for (const message of [hello(4), ...snapshotChunks(4, JSON.stringify([META, FULL]))]) m.receive(message)
    await ticks()
    expect(m.socket.sent.filter((one) => one.t === 'rnative')).toEqual([
      { t: 'rnative', gen: 3 },
      { t: 'rnative', gen: 4 }
    ])
  })
})

describe('the end of a copy', () => {
  it('back to the picture: no listener stays on the copy, nothing more is sent, the hint goes', async () => {
    const m = await mounted()
    m.frames[0].fire('pointerdown', m.button)
    m.frames[0].fire('click', m.button)
    m.clock.advance(REPLICA_ACK_MS)
    m.receive(hello(2, { picture: true }))
    await ticks()
    expect(m.frames[0].listenerCount()).toBe(0)
    expect(m.hints.at(-1)).toBeNull()
    const sent = m.socket.sent.length
    m.frames[0].fire('pointerdown', m.button)
    m.frames[0].fire('click', m.button)
    expect(m.socket.sent).toHaveLength(sent)
  })

  it('the card closing leaves no listener on the copy', async () => {
    const m = await mounted()
    m.run.stop()
    expect(m.frames[0].listenerCount()).toBe(0)
  })
})
