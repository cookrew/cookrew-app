// APPLYING THE WIRE TO THE PHONE'S REPLICA (replica/replica-apply.ts).
//
// The Mac sends a hello, a snapshot in chunks, then change batches numbered
// from 1 after that snapshot (main/replica/replica-session.ts); asked again, it
// sends the same from the hello. The phone mounts the snapshot and applies the
// batches strictly in order: a repeat is dropped, a gap asks for the gen again
// (rresync) and nothing after the gap is applied until the answer comes. A page
// the Mac says it cannot copy, or one too big to carry, goes back to the
// picture and says why.
import { describe, expect, it } from 'vitest'
import {
  REPLICA_QUEUE_MAX,
  REPLICA_SNAPSHOT_CHUNK,
  REPLICA_SNAPSHOT_MAX,
  snapshotChunks,
  type ReplicaHello,
  type ReplicaUp
} from '../src/shared/replica-wire'
import {
  REPLICA_RESYNC_MAX,
  createReplicaApply,
  parseRecorded,
  type RecordedEvent,
  type ReplicaPhase,
  type ReplicaSurface
} from '../src/renderer/src/replica/replica-apply'
import { LIVE_REPLAYER_CONFIG, LIVE_BASELINE, createRrwebSurface, withMeta, type ReplayerLike } from '../src/renderer/src/replica/replica-surface'

const META: RecordedEvent = { type: 4, timestamp: 1000, data: { href: 'x', width: 390, height: 844 } }
const FULL = { type: 2, timestamp: 1001, data: { node: { type: 0, id: 1, childNodes: [] }, initialOffset: { left: 0, top: 0 } } } as const satisfies RecordedEvent
const op = (n: number): RecordedEvent => ({ type: 3, timestamp: 2000 + n, data: { source: 3, id: 1, x: 0, y: n * 100 } })
const yOf = (event: RecordedEvent): number | undefined => (event.data as { y?: number } | undefined)?.y

const hello = (gen: number, extra: Partial<ReplicaHello> = {}): object => ({ t: 'rhello', v: 1, gen, title: 'Page', vw: 390, vh: 844, ...extra })
const snapshot = (gen: number, events: object[] = [META, FULL]): object[] => snapshotChunks(gen, JSON.stringify(events))
const mut = (gen: number, seq: number, ops: object[] = [op(seq)]): object => ({ t: 'rmut', gen, seq, ops: JSON.stringify(ops) })

interface Rig {
  readonly surface: ReplicaSurface & { readonly log: string[] }
  readonly sent: ReplicaUp[]
  readonly phases: ReplicaPhase[]
  readonly apply: ReturnType<typeof createReplicaApply>
  take(...messages: object[]): void
}

/** A surface that writes down what it was asked to draw, in order. */
function rig(failMount = false): Rig {
  const log: string[] = []
  const surface = {
    log,
    mount: (hi: ReplicaHello, events: readonly RecordedEvent[]) => {
      if (failMount) throw new Error('rebuild failed')
      log.push(`mount gen=${hi.gen} types=${events.map((event) => event.type).join(',')}`)
    },
    apply: (events: readonly RecordedEvent[]) => void log.push(`apply ${events.map(yOf).join(',')}`),
    close: () => void log.push('close')
  }
  const sent: ReplicaUp[] = []
  const phases: ReplicaPhase[] = []
  const apply = createReplicaApply({ surface, send: (msg) => sent.push(msg), onPhase: (phase) => phases.push(phase) })
  return { surface, sent, phases, apply, take: (...messages) => messages.forEach((message) => apply.take(message)) }
}

// Review 2026-12-02: the run restarts its silence bound only on what the applier accepts (replica-run.ts).
describe('what take says it did', () => {
  it('true for a hello, a chunk, a held or applied change; false for what it ignores and for a tile', () => {
    const r = rig()
    const [chunk] = snapshot(1)
    expect(r.apply.take(null)).toBe(false)
    expect(r.apply.take({ t: 'nope', gen: 1 })).toBe(false)
    expect(r.apply.take(mut(1, 1))).toBe(false)
    expect(r.apply.take(hello(1))).toBe(true)
    expect(r.apply.take(hello(0))).toBe(false)
    expect(r.apply.take({ t: 'rtile', gen: 1, id: 5, seq: 1, w: 10, h: 10, data: 'AA==' })).toBe(false)
    expect(r.apply.take(chunk)).toBe(true)
    expect(r.phases.map((p) => p.kind)).toEqual(['native'])
    expect(r.apply.take(chunk)).toBe(false)
    expect(r.apply.take(mut(1, 1))).toBe(true)
    expect(r.apply.take(mut(1, 1))).toBe(false)
    r.apply.end('closed')
    expect(r.apply.take(hello(2))).toBe(false)
  })
})

describe('mounting a snapshot', () => {
  it('waits for every chunk, then mounts the joined events once and is native', () => {
    const r = rig()
    const big = [META, { ...FULL, data: { ...FULL.data, pad: 'x'.repeat(REPLICA_SNAPSHOT_CHUNK * 2) } }]
    const chunks = snapshot(1, big)
    expect(chunks.length).toBe(3)
    r.take(hello(1), chunks[0], chunks[1])
    expect(r.surface.log).toEqual([])
    expect(r.apply.phase()).toEqual({ kind: 'loading' })
    r.take(chunks[2])
    expect(r.surface.log).toEqual(['mount gen=1 types=4,2'])
    expect(r.apply.phase()).toEqual({ kind: 'native', gen: 1, vw: 390, vh: 844, title: 'Page' })
    expect(r.apply.mountedGen()).toBe(1)
  })

  it('takes chunks out of order and ignores a chunk sent twice', () => {
    const r = rig()
    const chunks = snapshotChunks(1, JSON.stringify([META, { ...FULL, pad: 'y'.repeat(REPLICA_SNAPSHOT_CHUNK) }]))
    r.take(hello(1), chunks[1], chunks[1], chunks[0])
    expect(r.surface.log).toEqual(['mount gen=1 types=4,2'])
  })

  it('ignores a snapshot with no hello for its gen, and one of an older gen', () => {
    const r = rig()
    r.take(...snapshot(1))
    expect(r.surface.log).toEqual([])
    r.take(hello(2), ...snapshot(1))
    expect(r.surface.log).toEqual([])
  })

  it('a snapshot that is not a recording, or has no full snapshot in it, goes back to the picture', () => {
    for (const data of ['not json', '{"t":1}', JSON.stringify([META])]) {
      const r = rig()
      r.take(hello(1), ...snapshotChunks(1, data))
      expect(r.apply.phase(), data).toEqual({ kind: 'picture', reason: 'broken' })
    }
  })

  it('a rebuild that throws goes back to the picture', () => {
    const r = rig(true)
    r.take(hello(1), ...snapshot(1))
    expect(r.apply.phase()).toEqual({ kind: 'picture', reason: 'broken' })
  })
})

describe('change batches', () => {
  it('are applied in seq order from 1 after the snapshot', () => {
    const r = rig()
    r.take(hello(1), ...snapshot(1), mut(1, 1), mut(1, 2), mut(1, 3))
    expect(r.surface.log).toEqual(['mount gen=1 types=4,2', 'apply 100', 'apply 200', 'apply 300'])
    expect(r.sent).toEqual([])
  })

  it('a batch sent twice is applied once', () => {
    const r = rig()
    r.take(hello(1), ...snapshot(1), mut(1, 1), mut(1, 1), mut(1, 2), mut(1, 1))
    expect(r.surface.log).toEqual(['mount gen=1 types=4,2', 'apply 100', 'apply 200'])
  })

  it('a snapshot chunk sent again after it was mounted changes nothing', () => {
    const r = rig()
    const chunks = snapshot(1)
    r.take(hello(1), ...chunks, mut(1, 1), chunks[0], mut(1, 2))
    expect(r.surface.log).toEqual(['mount gen=1 types=4,2', 'apply 100', 'apply 200'])
  })

  it('batches that arrive while the snapshot is still coming are held, then applied in order', () => {
    const r = rig()
    const chunks = snapshotChunks(1, JSON.stringify([META, { ...FULL, pad: 'z'.repeat(REPLICA_SNAPSHOT_CHUNK) }]))
    r.take(hello(1), chunks[0], mut(1, 1), mut(1, 2), chunks[1], mut(1, 3))
    expect(r.surface.log).toEqual(['mount gen=1 types=4,2', 'apply 100', 'apply 200', 'apply 300'])
  })

  it('batches before any snapshot of their gen began cannot be placed, and are dropped', () => {
    const r = rig()
    r.take(hello(1), mut(1, 1), ...snapshot(1), mut(1, 1))
    expect(r.surface.log).toEqual(['mount gen=1 types=4,2', 'apply 100'])
  })

  it('batches of another gen are never applied', () => {
    const r = rig()
    r.take(hello(2), ...snapshot(2), mut(1, 1), mut(3, 1), mut(2, 1))
    expect(r.surface.log).toEqual(['mount gen=2 types=4,2', 'apply 100'])
  })

  it('a batch that is not a recording, or carries a full snapshot, goes back to the picture', () => {
    for (const ops of ['nope', JSON.stringify([FULL])]) {
      const r = rig()
      r.take(hello(1), ...snapshot(1), { t: 'rmut', gen: 1, seq: 1, ops })
      expect(r.apply.phase(), ops).toEqual({ kind: 'picture', reason: 'broken' })
    }
  })
})

describe('a gap', () => {
  it('asks for the gen again with the last batch it has, and applies nothing stale', () => {
    const r = rig()
    r.take(hello(1), ...snapshot(1), mut(1, 1), mut(1, 3))
    expect(r.sent).toEqual([{ t: 'rresync', gen: 1, have: 1 }])
    // Still behind the gap: the old count's batches are ignored, even the one that was missing.
    r.take(mut(1, 4), mut(1, 2), mut(1, 5))
    expect(r.surface.log).toEqual(['mount gen=1 types=4,2', 'apply 100'])
    expect(r.sent).toHaveLength(1)
    // The replica stays on screen, behind by a little, while the gen comes again.
    expect(r.apply.phase().kind).toBe('native')
  })

  it('a gap before any batch says it has none', () => {
    const r = rig()
    r.take(hello(1), ...snapshot(1), mut(1, 2))
    expect(r.sent).toEqual([{ t: 'rresync', gen: 1, have: 0 }])
  })

  it('resumes from the answer (the same gen from its hello), counting from 1 again', () => {
    const r = rig()
    r.take(hello(1), ...snapshot(1), mut(1, 1), mut(1, 3))
    r.take(hello(1), ...snapshot(1), mut(1, 1), mut(1, 2), mut(1, 3))
    expect(r.surface.log).toEqual(['mount gen=1 types=4,2', 'apply 100', 'mount gen=1 types=4,2', 'apply 100', 'apply 200', 'apply 300'])
    expect(r.sent).toHaveLength(1)
  })

  it('a new gen hello ends the wait as well', () => {
    const r = rig()
    r.take(hello(1), ...snapshot(1), mut(1, 2))
    r.take(hello(2), ...snapshot(2), mut(2, 1))
    expect(r.surface.log).toEqual(['mount gen=1 types=4,2', 'mount gen=2 types=4,2', 'apply 100'])
  })

  it(`more than ${REPLICA_RESYNC_MAX} gaps in a row without a batch applied goes back to the picture`, () => {
    const r = rig()
    r.take(hello(1), ...snapshot(1))
    for (let round = 0; round <= REPLICA_RESYNC_MAX; round += 1) r.take(mut(1, 5), hello(1), ...snapshot(1))
    expect(r.sent).toHaveLength(REPLICA_RESYNC_MAX)
    expect(r.apply.phase()).toEqual({ kind: 'picture', reason: 'unsteady' })
  })

  it('a batch applied between gaps starts the count again', () => {
    const r = rig()
    r.take(hello(1), ...snapshot(1))
    for (let round = 0; round < REPLICA_RESYNC_MAX * 2; round += 1) r.take(mut(1, 5), hello(1), ...snapshot(1), mut(1, 1))
    expect(r.apply.phase().kind).toBe('native')
    expect(r.sent).toHaveLength(REPLICA_RESYNC_MAX * 2)
  })

  it('a new gen starts the count again too', () => {
    const r = rig()
    r.take(hello(1), ...snapshot(1))
    for (let gen = 1; gen <= REPLICA_RESYNC_MAX * 2; gen += 1) r.take(mut(gen, 5), hello(gen + 1), ...snapshot(gen + 1))
    expect(r.apply.phase().kind).toBe('native')
  })
})

describe('back to the picture', () => {
  it('rhello{picture:true} closes the replica, says why, and nothing after it is drawn', () => {
    const r = rig()
    r.take(hello(1), ...snapshot(1), mut(1, 1), hello(2, { picture: true }), hello(3), ...snapshot(3), mut(3, 1))
    expect(r.surface.log).toEqual(['mount gen=1 types=4,2', 'apply 100', 'close'])
    expect(r.apply.phase()).toEqual({ kind: 'picture', reason: 'page' })
    expect(r.phases.at(-1)).toEqual({ kind: 'picture', reason: 'page' })
  })

  it('a hello that says picture before anything was drawn goes straight to the picture', () => {
    const r = rig()
    r.take(hello(1, { picture: true }))
    expect(r.apply.phase()).toEqual({ kind: 'picture', reason: 'page' })
  })

  it('a hello of an older gen is ignored, picture or not', () => {
    const r = rig()
    r.take(hello(5), ...snapshot(5), hello(4, { picture: true }))
    expect(r.apply.phase().kind).toBe('native')
  })

  it('a snapshot announced bigger than the wire allows is an overflow', () => {
    const r = rig()
    const parts = Math.ceil(REPLICA_SNAPSHOT_MAX / REPLICA_SNAPSHOT_CHUNK) + 1
    r.take(hello(1), { t: 'rsnap', gen: 1, part: 0, parts, data: '[' })
    expect(r.apply.phase()).toEqual({ kind: 'picture', reason: 'overflow' })
  })

  it(`more than ${REPLICA_QUEUE_MAX} batches held behind an unfinished snapshot is an overflow`, () => {
    const r = rig()
    const chunks = snapshotChunks(1, JSON.stringify([META, { ...FULL, pad: 'q'.repeat(REPLICA_SNAPSHOT_CHUNK) }]))
    r.take(hello(1), chunks[0])
    for (let seq = 1; seq <= REPLICA_QUEUE_MAX + 1; seq += 1) r.take(mut(1, seq))
    expect(r.apply.phase()).toEqual({ kind: 'picture', reason: 'overflow' })
    expect(r.surface.log).toEqual(['close'])
  })

  it('end() closes the surface once and keeps the first reason', () => {
    const r = rig()
    r.take(hello(1), ...snapshot(1))
    r.apply.end('closed')
    r.apply.end('overflow')
    expect(r.surface.log).toEqual(['mount gen=1 types=4,2', 'close'])
    expect(r.apply.phase()).toEqual({ kind: 'picture', reason: 'closed' })
    expect(r.apply.mountedGen()).toBeNull()
  })

  it('what is not a replica message is ignored', () => {
    const r = rig()
    r.take({ t: 'frame' } as object, 'text' as unknown as object, { t: 'rhello', v: 2, gen: 1, title: '', vw: 1, vh: 1 })
    expect(r.apply.phase()).toEqual({ kind: 'loading' })
    expect(r.phases).toEqual([])
  })
})

describe('parseRecorded', () => {
  it('keeps a list of recorded events; refuses anything else', () => {
    expect(parseRecorded(JSON.stringify([META, FULL]), 'snapshot')).toHaveLength(2)
    expect(parseRecorded(JSON.stringify([op(1)]), 'ops')).toHaveLength(1)
    expect(parseRecorded(JSON.stringify([{ type: 'x', timestamp: 1 }]), 'ops')).toBeNull()
    expect(parseRecorded(JSON.stringify([{ type: 3 }]), 'ops')).toBeNull()
    expect(parseRecorded(JSON.stringify([null]), 'ops')).toBeNull()
    expect(parseRecorded('{}', 'ops')).toBeNull()
  })
})

describe('the rrweb surface', () => {
  /** A Replayer that records how it was made and fed. */
  interface Made {
    readonly config: Record<string, unknown>
    readonly log: string[]
    readonly style: Map<string, string>
  }
  function fakeReplayer(): { make: (events: unknown[], config: Record<string, unknown>) => ReplayerLike; made: Made[] } {
    const made: Made[] = []
    const make = (_events: unknown[], config: Record<string, unknown>): ReplayerLike => {
      const log: string[] = []
      const style = new Map<string, string>()
      made.push({ config, log, style })
      return {
        iframe: { style: { setProperty: (name: string, value: string, priority: string) => void style.set(name, `${value} ${priority}`) }, contentWindow: null } as unknown as HTMLIFrameElement,
        addEvent: (event: unknown) => void log.push(`add ${(event as { type: number }).type}`),
        startLive: (baseline?: number) => void log.push(`live ${baseline}`),
        enableInteract: () => void log.push('interact'),
        destroy: () => void log.push('destroy'),
        // Each Replayer's own mirror: it answers which Replayer it belongs to.
        getMirror: () => ({ getId: () => made.findIndex((one) => one.log === log) + 1 })
      }
    }
    return { make, made }
  }

  it('is built for live mirroring, not session playback', () => {
    // pauseAnimation:false — live mode is never "playing", so rrweb would freeze every animation at frame 0 (spike fix 2).
    // useVirtualDom:false — every live event is applied as "sync"; with the virtual DOM on, sync mutations wait for a flush
    // that only playback sends, and the replica would freeze.
    expect(LIVE_REPLAYER_CONFIG).toMatchObject({
      liveMode: true,
      pauseAnimation: false,
      useVirtualDom: false,
      UNSAFE_replayCanvas: false,
      mouseTail: false,
      triggerFocus: false,
      showWarning: false,
      showDebug: false
    })
  })

  it('applies every event at once whatever the two clocks say', () => {
    // A baseline past any timestamp: the Mac's clock ahead of the phone's delays nothing, behind it drops nothing.
    expect(LIVE_BASELINE).toBe(Number.MAX_SAFE_INTEGER)
  })

  it('mounts a fresh Replayer per snapshot in the host body, pinned to the layout viewport, and feeds it in order', () => {
    const fake = fakeReplayer()
    const root = {} as HTMLElement
    const surface = createRrwebSurface({ root: () => root, make: fake.make })
    surface.mount({ t: 'rhello', v: 1, gen: 1, title: '', vw: 390, vh: 700 }, [META, FULL])
    surface.apply([op(1), op(2)])
    expect(fake.made).toHaveLength(1)
    expect(fake.made[0].config.root).toBe(root)
    expect(fake.made[0].log).toEqual([`live ${Number.MAX_SAFE_INTEGER}`, 'interact', 'add 4', 'add 2', 'add 3', 'add 3'])
    // The layout viewport the Mac reported, not the Meta event's innerWidth (spike fix 1).
    expect(fake.made[0].style.get('width')).toBe('390px important')
    expect(fake.made[0].style.get('height')).toBe('700px important')
    surface.mount({ t: 'rhello', v: 1, gen: 2, title: '', vw: 390, vh: 700 }, [META, FULL])
    expect(fake.made[0].log.at(-1)).toBe('destroy')
    expect(fake.made).toHaveLength(2)
    surface.close()
    expect(fake.made[1].log.at(-1)).toBe('destroy')
  })

  it("a snapshot the Mac sent without a Meta gets one from the hello (rrweb shows its frame only on a Meta)", () => {
    const fake = fakeReplayer()
    const surface = createRrwebSurface({ root: () => ({}) as HTMLElement, make: fake.make })
    surface.mount({ t: 'rhello', v: 1, gen: 1, title: '', vw: 412, vh: 900 }, [FULL])
    expect(fake.made[0].log.slice(2)).toEqual(['add 4', 'add 2'])
    expect(withMeta({ t: 'rhello', v: 1, gen: 1, title: '', vw: 412, vh: 900 }, [FULL])[0]).toEqual({
      type: 4,
      timestamp: FULL.timestamp,
      data: { href: '', width: 412, height: 900 }
    })
    expect(withMeta({ t: 'rhello', v: 1, gen: 1, title: '', vw: 1, vh: 1 }, [META, FULL])).toEqual([META, FULL])
  })

  it('says a copy is mounted only after rrweb rebuilt it (a rebuild reopens the document and drops its listeners)', async () => {
    const fake = fakeReplayer()
    const said: string[] = []
    const surface = createRrwebSurface({
      root: () => ({}) as HTMLElement,
      make: fake.make,
      onMounted: () => said.push('mounted'),
      onApplied: () => said.push('applied')
    })
    surface.mount({ t: 'rhello', v: 1, gen: 1, title: '', vw: 390, vh: 700 }, [META, FULL])
    expect(said).toEqual([])
    await Promise.resolve()
    expect(said).toEqual(['mounted', 'applied'])
    surface.apply([op(1)])
    await Promise.resolve()
    expect(said).toEqual(['mounted', 'applied', 'applied'])
    // A copy replaced before its turn came says nothing.
    surface.mount({ t: 'rhello', v: 1, gen: 2, title: '', vw: 390, vh: 700 }, [META, FULL])
    surface.close()
    await Promise.resolve()
    expect(said).toEqual(['mounted', 'applied', 'applied'])
  })

  it("hands the new copy's mirror (node -> recorded id) along with its frame, for the finger's intents", async () => {
    const fake = fakeReplayer()
    const mirrors: number[] = []
    const surface = createRrwebSurface({
      root: () => ({}) as HTMLElement,
      make: fake.make,
      onMounted: (_frame, mirror) => void mirrors.push(mirror.getId({} as Node))
    })
    surface.mount({ t: 'rhello', v: 1, gen: 1, title: '', vw: 390, vh: 700 }, [META, FULL])
    await Promise.resolve()
    surface.mount({ t: 'rhello', v: 1, gen: 2, title: '', vw: 390, vh: 700 }, [META, FULL])
    await Promise.resolve()
    expect(mirrors).toEqual([1, 2])
  })

  it('apply before any mount draws nothing', () => {
    const fake = fakeReplayer()
    const surface = createRrwebSurface({ root: () => ({}) as HTMLElement, make: fake.make })
    surface.apply([op(1)])
    expect(fake.made).toHaveLength(0)
  })
})

describe('a tile', () => {
  it('goes to the painter as it came, beside the copy, and never into its order', () => {
    const tiles: unknown[] = []
    const log: string[] = []
    const surface = { mount: () => void log.push('mount'), apply: () => void log.push('apply'), close: () => void log.push('close') }
    const sent: ReplicaUp[] = []
    const apply = createReplicaApply({ surface, send: (msg) => sent.push(msg), onTile: (tile) => tiles.push(tile) })
    const tile = { t: 'rtile', gen: 1, id: 9, seq: 1, w: 3, h: 2, data: '/9j/AAAA' }
    apply.take(tile)
    for (const message of [hello(1), ...snapshot(1)]) apply.take(message)
    apply.take({ ...tile, seq: 2 })
    apply.take(mut(1, 1))
    expect(tiles).toEqual([tile, { ...tile, seq: 2 }])
    expect(log).toEqual(['mount', 'apply'])
    expect(sent).toEqual([])
  })

  it('one the wire does not take is no tile at all', () => {
    const tiles: unknown[] = []
    const apply = createReplicaApply({ surface: { mount: () => undefined, apply: () => undefined, close: () => undefined }, send: () => undefined, onTile: (tile) => tiles.push(tile) })
    apply.take({ t: 'rtile', gen: 1, id: 9, seq: 1, w: 3, h: 2, data: 'not a jpeg' })
    expect(tiles).toEqual([])
  })
})
