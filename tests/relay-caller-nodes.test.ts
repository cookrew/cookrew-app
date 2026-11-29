import { describe, expect, it } from 'vitest'
import {
  DIRECTORY_FRESH_MS,
  DIRECTORY_RETRY_MS,
  DIRECTORY_STALE_MAX_MS,
  RELAY_NODES_PER_MACHINE_MAX,
  createRelayNodeDirectory,
  readRowRelayNodes
} from '../src/main/relay-caller-nodes'
import { manualTime, settle } from './support/relay-pass-line-kit'
import { NODE, ORIGIN, OTHER_NODE, OTHER_ORIGIN, TARGET, desktopRow } from './support/relay-caller-kit'

/**
 * WHERE ANOTHER MACHINE HOLDS ITS LINES: each row of GET /v2/me/desktops lists
 * `nodes: [{ id, origin }]` (absent on a registry that predates them).
 * Only exact https origins and node ids are believed; a machine with none is
 * reached through the registry relay as before.
 */

const HK = { id: NODE, origin: ORIGIN }
const TYO = { id: OTHER_NODE, origin: OTHER_ORIGIN }
const LOCAL = Date.parse('2026-11-29T03:00:00Z')

describe('readRowRelayNodes', () => {
  it('reads the nodes a row lists', () => {
    expect(readRowRelayNodes(desktopRow(TARGET, [HK, TYO]))).toEqual([HK, TYO])
  })

  it('is none for a row from a registry that predates them, or a list that is not one', () => {
    expect(readRowRelayNodes(desktopRow(TARGET))).toEqual([])
    expect(readRowRelayNodes(desktopRow(TARGET, 'hk-1'))).toEqual([])
    expect(readRowRelayNodes(null)).toEqual([])
  })

  it('reads the registry’s `nodes` field and no other name for it', () => {
    expect(readRowRelayNodes({ id: TARGET, nodes: [HK] })).toEqual([HK])
    expect(readRowRelayNodes({ id: TARGET, relayNodes: [HK] })).toEqual([])
  })

  it.each([
    ['plain http', { id: NODE, origin: 'http://edge-hk.example.net' }],
    ['a path', { id: NODE, origin: `${ORIGIN}/relay` }],
    ['a trailing slash', { id: NODE, origin: `${ORIGIN}/` }],
    ['capitals', { id: NODE, origin: 'https://Edge-HK.example.net' }],
    ['credentials', { id: NODE, origin: 'https://u:p@edge-hk.example.net' }],
    ['a default port spelled out', { id: NODE, origin: 'https://edge-hk.example.net:443' }],
    ['no origin', { id: NODE }],
    ['a node id that is not one', { id: 'HK 1', origin: ORIGIN }],
    ['no id', { origin: ORIGIN }]
  ])('drops an entry with %s', (_name, entry) => {
    expect(readRowRelayNodes(desktopRow(TARGET, [entry, TYO]))).toEqual([TYO])
  })

  it('keeps the first of a node listed twice, and reads only so many', () => {
    expect(readRowRelayNodes(desktopRow(TARGET, [HK, { id: NODE, origin: OTHER_ORIGIN }]))).toEqual([HK])
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `n-${i}`, origin: `https://n${i}.example.net` }))
    expect(readRowRelayNodes(desktopRow(TARGET, many))).toHaveLength(RELAY_NODES_PER_MACHINE_MAX)
  })
})

const directoryWorld = (answers: (() => unknown | null | Promise<unknown | null>)[], who: () => string | null = () => 'solis|dev') => {
  const time = manualTime(LOCAL)
  let asked = 0
  const directory = createRelayNodeDirectory({
    desktops: async () => {
      const next = answers[Math.min(asked, answers.length - 1)]
      asked += 1
      return next()
    },
    who,
    now: time.now
  })
  return { directory, time, asked: () => asked }
}

describe('createRelayNodeDirectory', () => {
  it('asks the registry on first use and answers by machine id, any case', async () => {
    const world = directoryWorld([() => [desktopRow(TARGET, [HK])]])
    expect(await world.directory.nodesFor(TARGET.toUpperCase())).toEqual([HK])
    expect(await world.directory.nodesFor('00000000-0000-4000-8000-000000000000')).toEqual([])
    expect(world.asked()).toBe(1)
  })

  it('asks once however many calls wait on the first answer', async () => {
    const world = directoryWorld([() => [desktopRow(TARGET, [HK])]])
    const all = await Promise.all([world.directory.nodesFor(TARGET), world.directory.nodesFor(TARGET), world.directory.nodesFor(TARGET)])
    expect(all).toEqual([[HK], [HK], [HK]])
    expect(world.asked()).toBe(1)
  })

  it('answers from what it holds while fresh, and refreshes in the background once stale', async () => {
    const world = directoryWorld([() => [desktopRow(TARGET, [HK])], () => [desktopRow(TARGET, [TYO])]])
    await world.directory.nodesFor(TARGET)
    world.time.advance(DIRECTORY_FRESH_MS - 1)
    expect(await world.directory.nodesFor(TARGET)).toEqual([HK])
    expect(world.asked()).toBe(1)
    world.time.advance(1)
    // The stale answer is served at once; the refresh lands for the next call.
    expect(await world.directory.nodesFor(TARGET)).toEqual([HK])
    await settle()
    expect(world.asked()).toBe(2)
    expect(await world.directory.nodesFor(TARGET)).toEqual([TYO])
  })

  it('is no nodes when the registry cannot be asked, and asks again only after a wait', async () => {
    const world = directoryWorld([() => null, () => [desktopRow(TARGET, [HK])]])
    expect(await world.directory.nodesFor(TARGET)).toEqual([])
    expect(await world.directory.nodesFor(TARGET)).toEqual([])
    await settle()
    expect(world.asked()).toBe(1)
    world.time.advance(DIRECTORY_RETRY_MS)
    await world.directory.nodesFor(TARGET)
    await settle()
    expect(world.asked()).toBe(2)
    expect(await world.directory.nodesFor(TARGET)).toEqual([HK])
  })

  it('treats an answer that is not a list, or a throw, as no answer', async () => {
    const world = directoryWorld([() => ({ desktops: [] }), () => Promise.reject(new Error('down'))])
    expect(await world.directory.nodesFor(TARGET)).toEqual([])
    world.time.advance(DIRECTORY_RETRY_MS)
    expect(await world.directory.nodesFor(TARGET)).toEqual([])
    await settle()
    expect(world.asked()).toBe(2)
  })

  it('keeps the last good answer through a failed refresh, but not forever', async () => {
    const world = directoryWorld([() => [desktopRow(TARGET, [HK])], () => null])
    await world.directory.nodesFor(TARGET)
    world.time.advance(DIRECTORY_FRESH_MS)
    expect(await world.directory.nodesFor(TARGET)).toEqual([HK])
    await settle()
    world.time.advance(DIRECTORY_STALE_MAX_MS)
    expect(await world.directory.nodesFor(TARGET)).toEqual([])
  })

  it('forgets everything under another sign-in, and holds nothing with none', async () => {
    let who: string | null = 'solis|dev'
    const world = directoryWorld([() => [desktopRow(TARGET, [HK])], () => [desktopRow(TARGET, [TYO])]], () => who)
    expect(await world.directory.nodesFor(TARGET)).toEqual([HK])
    who = null
    expect(await world.directory.nodesFor(TARGET)).toEqual([])
    who = 'other|dev'
    expect(await world.directory.nodesFor(TARGET)).toEqual([TYO])
    expect(world.asked()).toBe(2)
  })

  it('drops an answer that lands after the sign-in changed', async () => {
    let who: string | null = 'solis|dev'
    let release: (rows: unknown) => void = () => undefined
    const world = directoryWorld([() => new Promise((resolve) => (release = resolve)), () => []], () => who)
    const first = world.directory.nodesFor(TARGET)
    await settle()
    who = 'other|dev'
    release([desktopRow(TARGET, [HK])])
    expect(await first).toEqual([])
  })

  it('learns from a desktops answer fetched elsewhere, with no ask of its own', async () => {
    const world = directoryWorld([() => []])
    world.directory.learn([desktopRow(TARGET, [TYO])])
    expect(await world.directory.nodesFor(TARGET)).toEqual([TYO])
    expect(world.asked()).toBe(0)
  })
})
