// ARTIFACT HANDOFFS (main/artifact-handoffs.ts and the handoff tools): kept on
// disk so a restart leaves them open and a wait can be taken up again; one per
// artifact; a deadline like a browser handoff's; listed with the browser ones.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createArtifactBook, type ArtifactBook } from '../src/main/artifact-book'
import {
  ARTIFACT_HANDOFF_DEFAULT_MS,
  ARTIFACT_HANDOFF_MAX_MS,
  createArtifactHandoffs,
  handoffDeadlineMs,
  HandoffBusyError,
  type ArtifactHandoff,
  type ArtifactHandoffs
} from '../src/main/artifact-handoffs'
import { runArtifactTool, toolError, type ArtifactCaller, type ArtifactHost } from '../src/main/artifact-tools'

let root: string
let clock: number
let timers: Array<{ at: number; fn: () => void; live: boolean }>
let events: string[]

const make = (): ArtifactHandoffs => createArtifactHandoffs({
  file: path.join(root, 'handoffs.json'),
  now: () => clock,
  setTimer: (fn, ms) => {
    const t = { at: clock + ms, fn, live: true }
    timers.push(t)
    return { cancel: () => { t.live = false } }
  },
  opened: (h) => events.push(`opened ${h.id}`),
  closed: (h) => events.push(`closed ${h.id} ${h.state}`)
})
const tick = (ms: number): void => {
  clock += ms
  for (const t of timers) if (t.live && t.at <= clock) { t.live = false; t.fn() }
}
const input = { artifactId: 'a_1', version: 2, cardId: 'card-1', cardName: 'Login copy', workspaceId: 'w1', agentId: 't-atlas', agentName: 'Atlas', reason: 'Look at the copy' }

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'artifact-handoffs-'))
  clock = 1_000
  timers = []
  events = []
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('the handoff book', () => {
  it('opens, is listed like a browser handoff, and ends returned when handed back', async () => {
    const book = make()
    const h = book.open(input)
    expect(h.expiresAt).toBe(1_000 + ARTIFACT_HANDOFF_DEFAULT_MS)
    expect(book.listed()).toEqual([expect.objectContaining({ cardId: 'card-1', agentName: 'Atlas', reason: 'Look at the copy', artifactId: 'a_1', version: 2 })])
    const waiting = book.wait(h.id)
    expect(book.finish('card-1', 'done', 'phone')).toBe(true)
    expect(await waiting).toMatchObject({ state: 'returned', by: 'phone' })
    expect(book.listed()).toEqual([])
    expect(book.finish('card-1', 'done', 'phone')).toBe(false)
    expect(events).toEqual([`opened ${h.id}`, `closed ${h.id} returned`])
  })

  it('survives a restart: still open, still listed, and a new wait ends when handed back', async () => {
    const h = make().open(input)
    const again = make()
    expect(again.get(h.id)?.state).toBe('pending')
    expect(again.listed()).toHaveLength(1)
    const waiting = again.wait(h.id)
    again.finish('card-1', 'declined', 'desktop')
    expect(await waiting).toMatchObject({ state: 'declined' })
    expect((JSON.parse(readFileSync(path.join(root, 'handoffs.json'), 'utf8')) as ArtifactHandoff[])[0].state).toBe('declined')
  })

  it('ends at its deadline, and one past its deadline ends as the app comes back', async () => {
    const book = make()
    const h = book.open({ ...input, timeoutMs: 60_000 })
    const waiting = book.wait(h.id)
    tick(60_000)
    expect(await waiting).toMatchObject({ state: 'timeout', by: 'clock' })

    const late = make().open({ ...input, artifactId: 'a_2', cardId: 'card-2', timeoutMs: 60_000 })
    clock += 120_000
    expect(make().get(late.id)?.state).toBe('timeout')
  })

  it('gives the same agent its open handoff again, and refuses another agent', () => {
    const book = make()
    const h = book.open(input)
    expect(book.open({ ...input, reason: 'again' }).id).toBe(h.id)
    expect(() => book.open({ ...input, agentId: 't-mira', agentName: 'Mira' })).toThrow(HandoffBusyError)
  })

  it('answers a wait as it stands when the caller leaves', async () => {
    const book = make()
    const h = book.open(input)
    const controller = new AbortController()
    const waiting = book.wait(h.id, controller.signal)
    controller.abort()
    expect(await waiting).toMatchObject({ state: 'pending' })
  })

  it('clamps a deadline to 30 s .. 60 min', () => {
    expect(handoffDeadlineMs(undefined)).toBe(ARTIFACT_HANDOFF_DEFAULT_MS)
    expect(handoffDeadlineMs(5)).toBe(30_000)
    expect(handoffDeadlineMs(99_999)).toBe(ARTIFACT_HANDOFF_MAX_MS)
  })
})

describe('the handoff tools', () => {
  let book: ArtifactBook
  let host: ArtifactHost
  const atlas: ArtifactCaller = { id: 't-atlas', name: 'Atlas', workspaceId: 'w1', workspaceName: 'Work', harness: 'claude' }
  const deps = { readFile: (f: string) => readFileSync(f), now: () => clock }

  beforeEach(() => {
    book = createArtifactBook({ dir: path.join(root, 'artifacts'), fileStore: path.join(root, 'files'), now: () => clock })
    host = {
      book,
      handoffs: make(),
      readable: (_c, f) => f,
      show: (_c, record) => ({ cardId: `card-${record.meta.id}`, cardName: record.meta.title }),
      person: () => 'owner',
      machine: () => 'Mac'
    }
  })

  it('waits for the person and says how many new threads they left', async () => {
    const one = await runArtifactTool(host, atlas, 'artifact_publish', { title: 'Copy', content: '<p>x</p>' }, deps)
    const id = one.artifact_id as string
    const asked = runArtifactTool(host, atlas, 'handoff', { artifact_id: id, ask: 'Read it' }, deps)
    await new Promise((resolve) => setTimeout(resolve, 0))
    clock += 10
    book.openThread(id, { version: 1, anchor: { kind: 'text', quote: 'x' }, body: 'Say y', author: 'owner', authorKind: 'person' })
    host.handoffs!.finish(`card-${id}`, 'done', 'phone')
    expect(await asked).toMatchObject({ state: 'returned', by: 'phone', version: 1, new_threads: 1, ask: 'Read it' })
  })

  it('answers pending without waiting, and handoff_wait takes the wait up', async () => {
    const one = await runArtifactTool(host, atlas, 'artifact_publish', { title: 'Copy', content: '<p>x</p>' }, deps)
    const pending = await runArtifactTool(host, atlas, 'handoff', { artifact_id: one.artifact_id, ask: 'Read it', wait: false }, deps)
    expect(pending).toMatchObject({ state: 'pending' })
    const waited = runArtifactTool(host, atlas, 'handoff_wait', { handoff_id: pending.handoff_id }, deps)
    host.handoffs!.finish(`card-${one.artifact_id}`, 'declined', 'desktop')
    expect(await waited).toMatchObject({ state: 'declined' })
  })

  it('refuses an empty ask, and another agent while one is open', async () => {
    const one = await runArtifactTool(host, atlas, 'artifact_publish', { title: 'Copy', content: '<p>x</p>' }, deps)
    await expect(runArtifactTool(host, atlas, 'handoff', { artifact_id: one.artifact_id, ask: ' ' }, deps)).rejects.toMatchObject({ code: 'invalid' })
    await runArtifactTool(host, atlas, 'handoff', { artifact_id: one.artifact_id, ask: 'Read', wait: false }, deps)
    const mira = { ...atlas, id: 't-mira', name: 'Mira' }
    const busy = await runArtifactTool(host, mira, 'handoff', { artifact_id: one.artifact_id, ask: 'Mine', wait: false }, deps).catch(toolError)
    expect(busy).toMatchObject({ error: 'busy', held_by: 'Atlas' })
  })
})
