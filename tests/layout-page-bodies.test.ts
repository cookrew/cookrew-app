// One strict fetcher per card page, shared and counted (main/layout/page-bodies.ts): a phone leaving never
// disables the Network domain under the card or another phone; only the last reference does.
import { describe, expect, it } from 'vitest'
import { acquirePageBodies, pageBodiesRefs } from '../src/main/layout/page-bodies'
import type { ReplicaFetcher } from '../src/main/replica/replica-fetch'
import type { ReplicaCdp } from '../src/main/replica/replica-tap'

function rig() {
  const cdp: ReplicaCdp = { send: async () => undefined, on: () => undefined, off: () => undefined }
  const events: string[] = []
  let made = 0
  const start = async (): Promise<ReplicaFetcher> => {
    made += 1
    const n = made
    events.push(`enable ${n}`)
    return { fetch: async () => ({ kind: 'none' }), stop: async () => void events.push(`disable ${n}`) }
  }
  return { cdp, events, start, made: () => made }
}

describe('the page fetcher is shared', () => {
  it('the card and two phones share one; phones leaving never disable it; the last reference does', async () => {
    const r = rig()
    const card = await acquirePageBodies(r.cdp, r.start)
    const phoneA = await acquirePageBodies(r.cdp, r.start)
    const phoneB = await acquirePageBodies(r.cdp, r.start)
    expect(r.made()).toBe(1)
    expect(pageBodiesRefs(r.cdp)).toBe(3)
    await phoneA.stop()
    await phoneA.stop()
    await phoneB.stop()
    expect(r.events).toEqual(['enable 1'])
    await card.stop()
    expect(r.events).toEqual(['enable 1', 'disable 1'])
    expect(pageBodiesRefs(r.cdp)).toBe(0)
  })

  it('a new fetcher after the last one let go starts only after its disable went', async () => {
    const r = rig()
    const one = await acquirePageBodies(r.cdp, r.start)
    const stopping = one.stop()
    const two = acquirePageBodies(r.cdp, r.start)
    await stopping
    await two
    expect(r.events).toEqual(['enable 1', 'disable 1', 'enable 2'])
  })

  it('a reference let go fetches nothing more', async () => {
    const r = rig()
    const card = await acquirePageBodies(r.cdp, r.start)
    const phone = await acquirePageBodies(r.cdp, r.start)
    await phone.stop()
    expect(await phone.fetch('https://example.com/a.png')).toEqual({ kind: 'none' })
    await card.stop()
  })
})
