// A FIELD TURNS SECRET: THE PICTURE AT ONCE, THEN THE COPY AGAIN, MASKED (replica-run.ts, replica-apply.ts, replica-sequence.ts).
//
// Review 2026-12-02 (delivery blocker): the Mac answers a field turning secret
// (a show-password toggle, text -> password) with hello{picture}, and the phone
// took every picture hello as the end: it closed the line, so the fresh, masked
// snapshot the Mac sent next never reached it, and the card stayed the picture
// until reopened. Now the Mac marks that one `pending` (a fresh snapshot is
// coming): the phone takes the copy down at once (it held the field in the
// clear), keeps the line, shows the picture as it does while loading, and draws
// the next gen. Bounded: nothing within REPLICA_MOUNT_MS is the picture for good,
// line closed. A picture hello without `pending` is the end, as it always was.
import { describe, expect, it } from 'vitest'
import { readReplicaDown } from '../src/shared/replica-wire'
import { REPLICA_MOUNT_MS } from '../src/renderer/src/replica/replica-run'
import { REPLICA_START, stepReplica, type ReplicaSequence } from '../src/renderer/src/replica/replica-sequence'
import { runRig, ticks, type RunRig } from './support/replica-run-rig'
import { chunksOf, drawnDocs, drawnTexts, genFrom, hello, kinds, mut, sentOf } from './support/replica-run-messages'

const pending = (gen: number): object => ({ ...hello(gen), picture: true, pending: true })
const unsupported = (gen: number): object => ({ ...hello(gen), picture: true })

async function drawn(text = 'clear'): Promise<RunRig> {
  const r = runRig()
  await ticks()
  for (const message of genFrom(1, text)) r.receive(message)
  await ticks()
  return r
}

describe('the wire', () => {
  it('carries pending only on a picture hello', () => {
    expect(readReplicaDown(pending(3))).toMatchObject({ t: 'rhello', gen: 3, picture: true, pending: true })
    expect(readReplicaDown({ ...hello(3), pending: true })).not.toHaveProperty('pending')
    expect(readReplicaDown(unsupported(3))).not.toHaveProperty('pending')
  })

  it('the sequence ends on an unsupported page, and only waits on a pending one', () => {
    const mounted = genFrom(1).reduce<ReplicaSequence>((state, raw) => stepReplica(state, readReplicaDown(raw) as never).state, REPLICA_START)
    const ended = stepReplica(mounted, readReplicaDown(unsupported(1)) as never)
    expect(ended.state.ended).toBe('page')
    const waiting = stepReplica(mounted, readReplicaDown(pending(1)) as never)
    expect(waiting.state.ended).toBeNull()
    expect(waiting.state.mounted).toBe(false)
    expect(waiting.steps).toEqual([{ kind: 'clear' }])
  })
})

describe('a field turning secret, on the phone', () => {
  it('the copy is taken down at once and the picture shows; the line stays open; the next gen is drawn', async () => {
    const r = await drawn('typed-in-clear')
    r.receive(pending(1))
    await ticks()
    expect(kinds(r)).toEqual(['native 1', 'loading'])
    expect(r.socket().readyState).toBe(1)
    expect(r.closedLines).toEqual([])
    for (const message of genFrom(2, 'masked')) r.receive(message)
    await ticks()
    expect(kinds(r)).toEqual(['native 1', 'loading', 'native 2'])
    expect(drawnDocs(r)).toEqual(['typed-in-clear', 'masked'])
    // The Mac hears the new copy is drawn, so its tiles start again.
    expect(sentOf(r, 'rnative')).toEqual([{ t: 'rnative', gen: 1 }, { t: 'rnative', gen: 2 }])
  })

  it('while waiting, nothing of the old gen is drawn, and nothing is sent for it', async () => {
    const r = await drawn()
    r.receive(pending(1))
    await ticks()
    const sentBefore = r.socket().sent.length
    r.receive(mut(1, 1, 'old-gen-change'))
    for (const message of chunksOf(1, 'old-gen-snapshot')) r.receive(message)
    r.receive(mut(0, 1, 'older-still'))
    await ticks()
    expect(drawnTexts(r)).toEqual([])
    expect(drawnDocs(r)).toEqual(['clear'])
    expect(r.socket().sent.length).toBe(sentBefore)
    expect(kinds(r).at(-1)).toBe('loading')
  })

  it('no fresh snapshot within REPLICA_MOUNT_MS: the picture for good, line closed, nothing drawn after', async () => {
    const r = await drawn()
    r.receive(pending(1))
    await ticks()
    r.clock.advance(REPLICA_MOUNT_MS + 1)
    await ticks()
    expect(kinds(r)).toEqual(['native 1', 'loading', 'picture timeout'])
    expect(r.socket().readyState).toBe(3)
    for (const message of genFrom(2, 'too-late')) r.receive(message)
    await ticks()
    expect(drawnDocs(r)).toEqual(['clear'])
  })

  it('a hello that comes but whose snapshot never does is bounded the same way', async () => {
    const r = await drawn()
    r.receive(pending(1))
    r.receive(hello(2))
    await ticks()
    r.clock.advance(REPLICA_MOUNT_MS + 1)
    await ticks()
    expect(kinds(r).at(-1)).toBe('picture timeout')
  })

  it('a navigation racing the checkpoint: whichever gen comes next is drawn, an older one never', async () => {
    const r = await drawn()
    r.receive(pending(1))
    for (const message of genFrom(3, 'new-page')) r.receive(message)
    for (const message of genFrom(2, 'checkpoint-late')) r.receive(message)
    await ticks()
    expect(drawnDocs(r)).toEqual(['clear', 'new-page'])
    expect(kinds(r).at(-1)).toBe('native 3')
  })

  it('repeated toggles: each takes the copy down and the next gen comes back, with no loop of its own', async () => {
    const r = await drawn()
    for (let gen = 1; gen <= 20; gen += 1) {
      r.receive(pending(gen))
      for (const message of genFrom(gen + 1, `g${gen + 1}`)) r.receive(message)
    }
    await ticks()
    expect(kinds(r).at(-1)).toBe('native 21')
    expect(kinds(r).filter((k) => k.startsWith('picture'))).toEqual([])
    // The phone asks for nothing of its own: no resync, no reopen.
    expect(sentOf(r, 'rresync')).toEqual([])
    expect(r.sockets.length).toBe(1)
  })

  it('a page that cannot be copied stays the picture: line closed, later gens never drawn', async () => {
    const r = await drawn()
    r.receive(unsupported(1))
    await ticks()
    expect(kinds(r)).toEqual(['native 1', 'picture page'])
    expect(r.socket().readyState).toBe(3)
    for (const message of genFrom(2, 'after')) r.receive(message)
    await ticks()
    expect(drawnDocs(r)).toEqual(['clear'])
  })

  it('a pending picture before any copy was drawn just keeps loading, bounded', async () => {
    const r = runRig()
    await ticks()
    r.receive(pending(1))
    await ticks()
    expect(kinds(r)).toEqual([])
    for (const message of genFrom(2, 'first')) r.receive(message)
    await ticks()
    expect(kinds(r)).toEqual(['native 2'])
  })
})
