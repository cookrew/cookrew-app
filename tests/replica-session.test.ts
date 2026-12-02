// ONE CARD'S PAGE REPLICA ON THE MAC (main/replica/replica-session.ts): documents, snapshot, changes, bounds.
import { gunzipSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { ReplicaSession } from '../src/main/replica/replica-session'
import {
  joinSnapshot,
  readReplicaDown,
  REPLICA_HISTORY_MAX,
  REPLICA_MUTATION_MAX,
  REPLICA_SNAPSHOT_CHUNK,
  REPLICA_SNAPSHOT_MAX,
  type ReplicaDown,
  type ReplicaMutations,
  type ReplicaSnapshot
} from '../src/shared/replica-wire'

const hello = (title = 'Report', vw = 390, vh = 844): string => JSON.stringify({ k: 'hello', title, vw, vh, doc: 'doc-1', rec: 'rec-1', store: 'new' })
const ev = (e: unknown): string => JSON.stringify({ k: 'ev', e })
const meta = { type: 4, data: { href: '', width: 390, height: 844 }, timestamp: 1 }

let nextId = 10
const el = (tagName: string, attributes: Record<string, string> = {}, childNodes: unknown[] = []): Record<string, unknown> => ({
  type: 2,
  tagName,
  attributes,
  childNodes,
  id: nextId++
})
const full = (body: unknown[] = []): Record<string, unknown> => ({
  type: 2,
  data: { node: { type: 0, id: 1, childNodes: [el('html', {}, [el('body', {}, body)])] }, initialOffset: { top: 0, left: 0 } },
  timestamp: 2
})
const change = (n: number): Record<string, unknown> => ({
  type: 3,
  data: { source: 0, adds: [], removes: [], texts: [{ id: 3, value: `line ${n}` }], attributes: [] },
  timestamp: 3 + n
})

/** A session whose flush timer is run by hand, and everything it said. */
function harness(): { session: ReplicaSession; said: ReplicaDown[]; checkpoint: ReturnType<typeof vi.fn>; tick: () => void } {
  const checkpoint = vi.fn()
  let pending: (() => void) | null = null
  const session = new ReplicaSession({
    checkpoint,
    schedule: (run) => {
      pending = run
      return () => {
        pending = null
      }
    }
  })
  const said: ReplicaDown[] = []
  session.subscribe((message) => said.push(message))
  const tick = (): void => {
    const run = pending
    pending = null
    run?.()
  }
  return { session, said, checkpoint, tick }
}

const of = <T extends ReplicaDown['t']>(said: readonly ReplicaDown[], t: T): Extract<ReplicaDown, { t: T }>[] =>
  said.filter((message): message is Extract<ReplicaDown, { t: T }> => message.t === t)

const snapshotOf = (said: readonly ReplicaDown[], gen: number): unknown =>
  JSON.parse(joinSnapshot(of(said, 'rsnap') as ReplicaSnapshot[], gen) ?? 'null')

const opsOf = (said: readonly ReplicaDown[]): unknown[] => (of(said, 'rmut') as ReplicaMutations[]).flatMap((m) => JSON.parse(m.ops))

describe('a document on the card', () => {
  it('says hello with its title and layout viewport, then its snapshot in chunks the wire accepts', () => {
    const { session, said } = harness()
    session.accept(hello('Sandbox report', 390, 844))
    session.accept(ev(meta))
    session.accept(ev(full([el('h1')])))
    expect(said[0]).toEqual({ t: 'rhello', v: 1, gen: 1, title: 'Sandbox report', vw: 390, vh: 844 })
    expect(said.every((message) => readReplicaDown(message) !== null)).toBe(true)
    const snapshot = snapshotOf(said, 1) as { type: number }[]
    expect(snapshot.map((event) => event.type)).toEqual([4, 2])
    expect(session.gen).toBe(1)
  })

  it('queues only the changes after the snapshot, one batch per flush, numbered from 1', () => {
    const { session, said, tick } = harness()
    session.accept(hello())
    session.accept(ev(change(0)))
    session.accept(ev(meta))
    session.accept(ev(full()))
    session.accept(ev(change(1)))
    session.accept(ev(change(2)))
    expect(of(said, 'rmut')).toHaveLength(0)
    tick()
    const batches = of(said, 'rmut')
    expect(batches).toHaveLength(1)
    expect(batches[0]).toMatchObject({ gen: 1, seq: 1 })
    expect(opsOf(said)).toEqual([change(1), change(2)])
    session.accept(ev(change(3)))
    tick()
    expect(of(said, 'rmut').map((m) => m.seq)).toEqual([1, 2])
  })

  it('splits a big snapshot into chunks that join back to the same events', () => {
    const { session, said } = harness()
    const text = 'x'.repeat(REPLICA_SNAPSHOT_CHUNK * 2)
    session.accept(hello())
    session.accept(ev(meta))
    session.accept(ev(full([{ type: 3, textContent: text, id: 99 }])))
    const chunks = of(said, 'rsnap')
    expect(chunks.length).toBeGreaterThanOrEqual(3)
    expect(chunks.every((chunk) => chunk.data.length <= REPLICA_SNAPSHOT_CHUNK)).toBe(true)
    expect(JSON.stringify(snapshotOf(said, 1))).toContain(text)
  })

  it('a new top-level document is the next gen: fresh hello, ops cleared, nothing of the old page replayed', () => {
    const { session, said, tick } = harness()
    session.accept(hello('One'))
    session.accept(ev(meta))
    session.accept(ev(full()))
    session.accept(ev(change(1)))
    tick()
    session.accept(hello('Two'))
    expect(session.gen).toBe(2)
    expect(session.replay()).toEqual([{ t: 'rhello', v: 1, gen: 2, title: 'Two', vw: 390, vh: 844 }])
    session.accept(ev(meta))
    session.accept(ev(full()))
    session.accept(ev(change(5)))
    tick()
    const two = of(said, 'rmut').filter((m) => m.gen === 2)
    expect(two.map((m) => m.seq)).toEqual([1])
  })

  it('drops changes still waiting for the flush when the next document starts', () => {
    const { session, said, tick } = harness()
    session.accept(hello())
    session.accept(ev(meta))
    session.accept(ev(full()))
    session.accept(ev(change(1)))
    session.accept(hello('Next'))
    tick()
    expect(of(said, 'rmut')).toHaveLength(0)
  })
})

describe('a phone that asks again', () => {
  it('gets the latest gen from its start: hello, every chunk, every change in order', () => {
    const { session, said, tick } = harness()
    session.accept(hello('Old'))
    session.accept(ev(meta))
    session.accept(ev(full()))
    session.accept(hello('Now'))
    session.accept(ev(meta))
    session.accept(ev(full([el('p')])))
    session.accept(ev(change(1)))
    tick()
    session.accept(ev(change(2)))
    tick()
    const replay = session.replay()
    expect(replay[0]).toMatchObject({ t: 'rhello', gen: 2, title: 'Now' })
    expect(replay.filter((m) => m.t !== 'rhello').every((m) => m.gen === 2)).toBe(true)
    expect(JSON.stringify(snapshotOf(replay, 2))).toEqual(JSON.stringify(snapshotOf(said.filter((m) => m.gen === 2), 2)))
    expect(of(replay, 'rmut').map((m) => m.seq)).toEqual([1, 2])
    expect(opsOf(replay)).toEqual([change(1), change(2)])
  })

  it('before any document has been seen, has nothing to replay', () => {
    expect(harness().session.replay()).toEqual([])
  })
})

describe('bounds: past any of them the page is shown as a picture', () => {
  const pictured = (said: readonly ReplicaDown[]): boolean => of(said, 'rhello').some((m) => m.picture === true)

  it('a snapshot over REPLICA_SNAPSHOT_MAX', () => {
    const { session, said } = harness()
    session.accept(hello())
    session.accept(ev(meta))
    session.accept(ev(full([{ type: 3, textContent: 'y'.repeat(REPLICA_SNAPSHOT_MAX), id: 99 }])))
    expect(pictured(said)).toBe(true)
    expect(of(said, 'rsnap')).toHaveLength(0)
    expect(session.replay()).toEqual([{ t: 'rhello', v: 1, gen: 1, title: 'Report', vw: 390, vh: 844, picture: true }])
  })

  it('the recorder saying the page was too big to send', () => {
    const { session, said } = harness()
    session.accept(hello())
    session.accept(JSON.stringify({ k: 'over' }))
    expect(pictured(said)).toBe(true)
  })

  it('one change over REPLICA_MUTATION_MAX', () => {
    const { session, said, tick } = harness()
    session.accept(hello())
    session.accept(ev(meta))
    session.accept(ev(full()))
    session.accept(ev({ type: 3, data: { source: 0, adds: [], removes: [], attributes: [], texts: [{ id: 3, value: 'z'.repeat(REPLICA_MUTATION_MAX) }] } }))
    tick()
    expect(pictured(said)).toBe(true)
    expect(of(said, 'rmut')).toHaveLength(0)
  })

  it('stays a picture for the rest of that document, and the next document tries again', () => {
    const { session, said, tick } = harness()
    session.accept(hello())
    session.accept(JSON.stringify({ k: 'over' }))
    session.accept(ev(meta))
    session.accept(ev(full()))
    session.accept(ev(change(1)))
    tick()
    expect(of(said, 'rsnap')).toHaveLength(0)
    expect(of(said, 'rmut')).toHaveLength(0)
    session.accept(hello('Lighter'))
    session.accept(ev(meta))
    session.accept(ev(full()))
    expect(session.picture).toBe(false)
    expect(of(said, 'rsnap').some((chunk) => chunk.gen === 2)).toBe(true)
  })

  it('many changes in one flush go as several batches, each within the wire limit, numbered in order', () => {
    const { session, said, tick } = harness()
    session.accept(hello())
    session.accept(ev(meta))
    session.accept(ev(full()))
    const big = (n: number): Record<string, unknown> => ({
      type: 3,
      data: { source: 0, adds: [], removes: [], attributes: [], texts: [{ id: n, value: 'w'.repeat(REPLICA_MUTATION_MAX / 3) }] }
    })
    for (let n = 0; n < 7; n += 1) session.accept(ev(big(n)))
    tick()
    const batches = of(said, 'rmut')
    expect(batches.length).toBeGreaterThan(1)
    expect(batches.every((m) => readReplicaDown(m) !== null)).toBe(true)
    expect(batches.map((m) => m.seq)).toEqual(batches.map((_, i) => i + 1))
    expect(opsOf(said)).toHaveLength(7)
    expect(pictured(said)).toBe(false)
  })

  it('a full history asks the recorder for a fresh checkpoint once; one that never comes ends in a picture', () => {
    const { session, said, checkpoint, tick } = harness()
    session.accept(hello())
    session.accept(ev(meta))
    session.accept(ev(full()))
    for (let n = 0; n < REPLICA_HISTORY_MAX; n += 1) {
      session.accept(ev(change(n)))
      tick()
    }
    expect(checkpoint).toHaveBeenCalledTimes(1)
    expect(pictured(said)).toBe(false)
    for (let n = 0; n < REPLICA_HISTORY_MAX; n += 1) {
      session.accept(ev(change(n)))
      tick()
    }
    expect(checkpoint).toHaveBeenCalledTimes(1)
    expect(pictured(said)).toBe(true)
  })

  it('the checkpoint, when it comes, is a new gen whose history starts empty', () => {
    const { session, checkpoint, tick } = harness()
    session.accept(hello())
    session.accept(ev(meta))
    session.accept(ev(full()))
    for (let n = 0; n < REPLICA_HISTORY_MAX; n += 1) {
      session.accept(ev(change(n)))
      tick()
    }
    expect(checkpoint).toHaveBeenCalledTimes(1)
    session.accept(hello())
    session.accept(ev(meta))
    session.accept(ev(full()))
    expect(session.gen).toBe(2)
    expect(session.replay().filter((m) => m.t === 'rmut')).toHaveLength(0)
  })
})

describe('secrets in what was recorded', () => {
  const password = (value: string): Record<string, unknown> => ({ type: 2, tagName: 'input', attributes: { type: 'password', value }, childNodes: [], id: 50 })

  it('the snapshot leaves with a password masked to its length and a hidden input empty', () => {
    const { session, said } = harness()
    session.accept(hello())
    session.accept(ev(meta))
    session.accept(ev(full([password('hunter22'), { type: 2, tagName: 'input', attributes: { type: 'hidden', value: 'csrf-9f2' }, childNodes: [], id: 51 }])))
    const text = JSON.stringify(snapshotOf(said, 1))
    expect(text).not.toContain('hunter22')
    expect(text).not.toContain('csrf-9f2')
    expect(text).toContain('••••••••')
  })

  it('typing into a password field from the snapshot leaves as a mask', () => {
    const { session, said, tick } = harness()
    session.accept(hello())
    session.accept(ev(meta))
    session.accept(ev(full([password('')])))
    session.accept(ev({ type: 3, data: { source: 5, id: 50, text: 'secret!', isChecked: false } }))
    tick()
    expect(JSON.stringify(of(said, 'rmut'))).not.toContain('secret!')
  })

  it('a field added later, or one turned into a password later, is masked too', () => {
    const { session, said, tick } = harness()
    session.accept(hello())
    session.accept(ev(meta))
    session.accept(ev(full([{ type: 2, tagName: 'input', attributes: { type: 'text' }, childNodes: [], id: 60 }])))
    session.accept(
      ev({ type: 3, data: { source: 0, adds: [{ parentId: 1, nextId: null, node: { type: 2, tagName: 'input', attributes: { type: 'password' }, childNodes: [], id: 61 } }], removes: [], texts: [], attributes: [] } })
    )
    session.accept(ev({ type: 3, data: { source: 5, id: 61, text: 'added-secret', isChecked: false } }))
    session.accept(ev({ type: 3, data: { source: 0, adds: [], removes: [], texts: [], attributes: [{ id: 60, attributes: { type: 'password' } }] } }))
    session.accept(ev({ type: 3, data: { source: 5, id: 60, text: 'turned-secret', isChecked: false } }))
    tick()
    const text = JSON.stringify(of(said, 'rmut'))
    expect(text).not.toContain('added-secret')
    expect(text).not.toContain('turned-secret')
  })
})

describe('a phone that asked for gzip, beside one that did not', () => {
  /** The JSON a gzip message stands for: what a plain phone gets for the same thing. */
  const unpack = (text: string): string => gunzipSync(Buffer.from(text, 'base64')).toString('utf8')
  const bigBody = (): unknown[] => Array.from({ length: 400 }, (_, n) => el('p', { class: 'row' }, [{ type: 3, textContent: `row ${n} of the report`, id: 5000 + n }]))
  const bigChange = (n: number): Record<string, unknown> => ({
    type: 3,
    data: { source: 0, adds: [], removes: [], attributes: [], texts: Array.from({ length: 60 }, (_, i) => ({ id: 3 + i, value: `line ${n} cell ${i}` })) },
    timestamp: 3 + n
  })

  function both() {
    const h = harness()
    const zipped: ReplicaDown[] = []
    h.session.subscribe((message) => zipped.push(message), 'gzip')
    return { ...h, zipped }
  }

  it('the gzip phone gets the snapshot compressed, in fewer chunks; the plain phone gets it as before; both are the same JSON', () => {
    const { session, said, zipped } = both()
    session.accept(hello())
    session.accept(ev(meta))
    session.accept(ev(full(bigBody())))
    const plain = of(said, 'rsnap')
    const gz = of(zipped, 'rsnap')
    expect(plain.every((chunk) => !('enc' in chunk))).toBe(true)
    expect(gz.length).toBeGreaterThan(0)
    expect(gz.every((chunk) => chunk.enc === 'gzip' && readReplicaDown(chunk) !== null)).toBe(true)
    expect(gz.length).toBeLessThanOrEqual(plain.length)
    expect(unpack(joinSnapshot(gz, 1) ?? '')).toBe(joinSnapshot(plain, 1))
    expect(of(zipped, 'rhello')).toEqual(of(said, 'rhello'))
  })

  it('a big batch goes compressed to the gzip phone, a tiny one plain, both in the one count', () => {
    const { session, said, zipped, tick } = both()
    session.accept(hello())
    session.accept(ev(meta))
    session.accept(ev(full()))
    for (let n = 0; n < 10; n += 1) session.accept(ev(bigChange(n)))
    tick()
    session.accept(ev(change(1)))
    tick()
    const [big, tiny] = of(zipped, 'rmut')
    expect(big).toMatchObject({ seq: 1, enc: 'gzip' })
    expect(tiny).toEqual(of(said, 'rmut')[1])
    expect(tiny && 'enc' in tiny).toBe(false)
    expect(unpack(big?.ops ?? '')).toBe(of(said, 'rmut')[0]?.ops)
    expect(of(said, 'rmut').every((batch) => !('enc' in batch))).toBe(true)
  })

  it('asking again gets the gen in the encoding asked for: compressed for gzip, plain for the rest', () => {
    const { session, tick } = both()
    session.accept(hello())
    session.accept(ev(meta))
    session.accept(ev(full(bigBody())))
    for (let n = 0; n < 10; n += 1) session.accept(ev(bigChange(n)))
    tick()
    const plain = session.replay()
    const gz = session.replay('gzip')
    expect(gz[0]).toEqual(plain[0])
    expect(of(gz, 'rsnap').every((chunk) => chunk.enc === 'gzip')).toBe(true)
    expect(of(plain, 'rsnap').every((chunk) => !('enc' in chunk))).toBe(true)
    expect(unpack(joinSnapshot(of(gz, 'rsnap'), 1) ?? '')).toBe(joinSnapshot(of(plain, 'rsnap'), 1))
    expect(of(gz, 'rmut').map((batch) => unpack(batch.ops))).toEqual(of(plain, 'rmut').map((batch) => batch.ops))
    // Compressed once, however many times it is asked for.
    expect(session.replay('gzip')[1]).toBe(gz[1])
  })

  it('the bounds are the JSON’s, not the compressed text’s: an over-size snapshot is the picture for every phone', () => {
    const { session, said, zipped } = both()
    session.accept(hello())
    session.accept(ev(meta))
    session.accept(ev(full([{ type: 3, textContent: 'y'.repeat(REPLICA_SNAPSHOT_MAX), id: 99 }])))
    expect(of(zipped, 'rsnap')).toHaveLength(0)
    expect(of(zipped, 'rhello').at(-1)).toMatchObject({ picture: true })
    expect(of(said, 'rhello').at(-1)).toMatchObject({ picture: true })
  })
})

describe('what the recorder says is read strictly', () => {
  it('ignores what is not one of its messages, and bounds what is', () => {
    const { session, said } = harness()
    session.accept('not json')
    session.accept(JSON.stringify({ k: 'nonsense' }))
    session.accept(JSON.stringify(['hello']))
    session.accept(ev(meta))
    expect(said).toHaveLength(0)
    session.accept(JSON.stringify({ k: 'hello', title: 't'.repeat(2000), vw: 1e9, vh: -4, doc: 'doc-1', rec: 'rec-1', store: 'new' }))
    const first = of(said, 'rhello')[0]
    expect(first.title).toHaveLength(512)
    expect(readReplicaDown(first)).not.toBeNull()
  })
})

describe('the resource tunnel: no site URL in what the session sends', () => {
  const salted = (salt: string) => {
    let pending: (() => void) | null = null
    const session = new ReplicaSession({
      checkpoint: vi.fn(),
      salt,
      schedule: (run) => {
        pending = run
        return () => {
          pending = null
        }
      }
    })
    const said: ReplicaDown[] = []
    session.subscribe((message) => said.push(message))
    return { session, said, tick: () => pending?.() }
  }
  const refsOf = (text: string): string[] => [...text.matchAll(/cookrewref:([0-9a-f]{8})/g)].map((match) => match[1] as string)
  const snapshotText = (said: readonly ReplicaDown[], gen: number): string => joinSnapshot(of(said, 'rsnap') as ReplicaSnapshot[], gen) ?? ''

  it('a snapshot names its pictures by ref, and the session knows each ref’s URL for that gen only', () => {
    const { session, said } = salted('salt-a')
    session.accept(hello())
    session.accept(ev(meta))
    session.accept(ev(full([el('img', { src: 'https://cdn.example/hero.png' }), el('a', { href: 'https://site.example/logout' })])))
    const data = snapshotText(said, 1)
    expect(data).not.toContain('cdn.example')
    expect(data).not.toContain('site.example')
    const [ref] = refsOf(data)
    expect(session.urlFor(1, ref as string)).toBe('https://cdn.example/hero.png')
    expect(session.urlFor(2, ref as string)).toBeNull()
    expect(session.urlFor(1, 'deadbeef')).toBeNull()
  })

  it('a change that adds a picture names it by ref too, before it is queued', () => {
    const { session, said, tick } = salted('salt-a')
    session.accept(hello())
    session.accept(ev(full()))
    session.accept(
      ev({ type: 3, data: { source: 0, adds: [{ parentId: 1, nextId: null, node: el('img', { src: '/late.png' }) }], removes: [], texts: [], attributes: [] }, timestamp: 9 })
    )
    tick()
    const ops = of(said, 'rmut')[0]?.ops ?? ''
    expect(ops).not.toContain('/late.png')
    const [ref] = refsOf(ops)
    expect(session.urlFor(1, ref as string)).toBe('/late.png')
  })

  it('a new gen forgets the last gen’s refs; another card’s salt makes other refs', () => {
    const { session, said } = salted('salt-a')
    session.accept(hello())
    session.accept(ev(full([el('img', { src: 'https://cdn.example/hero.png' })])))
    const first = refsOf(snapshotText(said, 1))[0] as string
    session.accept(hello())
    expect(session.urlFor(1, first)).toBeNull()
    expect(session.urlFor(2, first)).toBeNull()

    const other = salted('salt-b')
    other.session.accept(hello())
    other.session.accept(ev(full([el('img', { src: 'https://cdn.example/hero.png' })])))
    expect(refsOf(snapshotText(other.said, 1))[0]).not.toBe(first)
  })

  it('a gen that became the picture serves no ref', () => {
    const { session, said } = salted('salt-a')
    session.accept(hello())
    session.accept(ev(full([el('img', { src: 'https://cdn.example/hero.png' })])))
    const ref = refsOf(snapshotText(said, 1))[0] as string
    session.accept(JSON.stringify({ k: 'over' }))
    expect(session.urlFor(1, ref)).toBeNull()
  })
})
