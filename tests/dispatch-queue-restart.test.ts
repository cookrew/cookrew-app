// The app updated itself while an ask waited in line for a busy agent: the ask was gone, `cookrew
// dispatch <id>` did not know it, and its asker, promised a message and told not to resend, heard
// nothing (2026-12-25). What waits is on disk, and the next run goes on with it or says why not.

import { mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DispatchService, type DispatchDeps, type DispatchRecord } from '../src/main/dispatch'
import { createQueueStore } from '../src/main/dispatch-queue-store'
import { ProducerLease } from '../src/main/producer-lease'

const NOW = 1_700_000_000_000
const flush = async (): Promise<void> => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r))
}
const leftovers: Array<() => void> = []
afterEach(async () => {
  for (const finish of leftovers.splice(0)) finish()
  await flush()
})

const freshDir = (): string => path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-queue-')), 'dispatch-queue')

/** One run of the app: its own engine and memory, the disk shared through `dir` and `ledger`. */
function run(dir: string, ledger: DispatchRecord[], over: Partial<DispatchDeps> = {}) {
  const prompted: string[] = []
  const owed: DispatchRecord[] = []
  const clock = { now: NOW }
  const service = new DispatchService({
    resolveAgent: (id) => (id === 'agent-1' ? { name: 'Version Man', workspaceId: 'ws-1' } : null),
    sessionNameFor: (id) => `cookrew_${id}`,
    sessionExists: () => true,
    capture: () => 'idle\n> ',
    promptAgent: (_id, prompt) => {
      prompted.push(prompt)
      return new Promise<string>((resolve) => leftovers.push(() => resolve('done')))
    },
    noteDispatch: () => true,
    beginWork: () => true,
    endWork: () => undefined,
    persist: (record) => ledger.push(record) > 0,
    loadRecords: () => [...ledger],
    owedReport: (record) => owed.push(record),
    lease: new ProducerLease(),
    now: () => clock.now,
    queueStore: createQueueStore(dir),
    ...over
  } as DispatchDeps)
  return { service, prompted, owed, clock }
}
const view = (service: DispatchService, id: string) => service.lookup(id).body as { state?: string; position?: number; error?: string }
const ask = (service: DispatchService, text: string, more: object = {}) =>
  service.dispatch('agent-1', { text, queue: true, origin: 'asker-1', report: true, ...more }).then((r) => String(r.body.dispatchId))

describe('a message waiting in line when the app restarts', () => {
  it('is there in the next run, in its place, and goes in once the panes are back', async () => {
    const dir = freshDir()
    const ledger: DispatchRecord[] = []
    const before = run(dir, ledger)
    await ask(before.service, 'first')
    const second = await ask(before.service, 'second\n  as written')
    const third = await ask(before.service, 'third')
    await flush()
    before.service.interruptAll('app quit')
    await flush()
    // The slot it waited for is given back at the quit: nothing goes into an app that is ending.
    expect(before.prompted).toEqual(['first'])

    const after = run(dir, ledger)
    expect(view(after.service, second)).toMatchObject({ state: 'queued', position: 1 })
    expect(view(after.service, third)).toMatchObject({ state: 'queued', position: 2 })
    await after.service.drainQueued()
    await flush()
    expect(after.prompted).toEqual([])
    after.service.openQueue()
    await flush()
    expect(after.prompted).toEqual(['second\n  as written'])
    expect(view(after.service, second).state).not.toBe('queued')
    expect(after.owed.map((r) => r.id)).not.toContain(second)

    // Gone in, it has left the disk: a third run does not send it again.
    const again = run(dir, ledger)
    again.service.openQueue()
    await flush()
    expect(again.prompted).not.toContain('second\n  as written')
  })

  it.each([true, false])('stays in line when the quit begins while its agent is being woken (woken: %s)', async (woke) => {
    const dir = freshDir()
    const ledger: DispatchRecord[] = []
    let asleep = false
    let answer: (woken: boolean) => void = () => undefined
    const before = run(dir, ledger, { sessionExists: () => !asleep, wake: () => new Promise<boolean>((resolve) => (answer = resolve)) })
    const first = await ask(before.service, 'first')
    const second = await ask(before.service, 'second')
    await flush()
    asleep = true
    before.service.completeTurn(first, { turnIndex: 1, reply: 'ok' })
    await flush()
    before.service.interruptAll('app quit')
    answer(woke)
    await flush()
    expect(before.prompted).toEqual(['first'])
    expect(view(run(dir, ledger).service, second)).toMatchObject({ state: 'queued', position: 1 })
  })

  // The person pressed Stop, read "stopped", and the next ask in line went in the same moment (2026-12-25).
  it("waits for the person's word once they stopped the agent, over a restart too", async () => {
    const dir = freshDir()
    const ledger: DispatchRecord[] = []
    let byPerson = false
    const held: Array<[string, number]> = []
    const before = run(dir, ledger, { submitAgent: async () => 'submitted', personStopped: () => byPerson, lineHeld: (id, n) => held.push([id, n]) })
    const first = await ask(before.service, 'first')
    const second = await ask(before.service, 'second')
    await before.service.settled(first)
    byPerson = true
    before.service.completeTurn(first, { turnIndex: 1, outcome: 'interrupted' })
    await before.service.drainQueued()
    await flush()
    expect(view(before.service, second)).toMatchObject({ state: 'queued', position: 1, held: true })
    expect(held).toEqual([['agent-1', 1]])
    // A new ask of another agent waits as well, and is told why.
    const third = await before.service.dispatch('agent-1', { text: 'third', queue: true, origin: 'asker-1' })
    expect(third.body).toMatchObject({ queued: true, position: 2, held: true })
    before.service.interruptAll('app quit')

    const after = run(dir, ledger)
    after.service.openQueue()
    await flush()
    expect(after.prompted).toEqual([])
    expect(view(after.service, second)).toMatchObject({ state: 'queued', held: true })
    after.service.letLineGo('agent-1')
    await after.service.drainQueued()
    await flush()
    expect(after.prompted).toEqual(['second'])
    // Let go is let go: the next run holds nothing back.
    expect(createQueueStore(dir).load().map((one) => one.body?.held)).toEqual([undefined])
  })

  it("lets the person's own message in ahead of what they held back, and ends an hour's wait with its reason", async () => {
    const world = run(freshDir(), [], { submitAgent: async () => 'submitted', personStopped: () => true })
    const typed: string[] = []
    ;(world.service as unknown as { deps: DispatchDeps }).deps.submitAgent = async (_name, prompt) => (typed.push(prompt), 'submitted')
    const first = await ask(world.service, 'first')
    const second = await ask(world.service, 'second')
    await world.service.settled(first)
    world.service.completeTurn(first, { turnIndex: 1, outcome: 'interrupted' })
    await flush()
    const said = await world.service.dispatch('agent-1', { text: 'do this instead', queue: true })
    expect(said.body.queued).toBeUndefined()
    await flush()
    expect(typed).toEqual(['first', 'do this instead'])
    // Stopped again, and left alone for an hour.
    world.service.completeTurn(String(said.body.dispatchId), { turnIndex: 2, outcome: 'interrupted' })
    world.clock.now = NOW + 61 * 60_000
    await world.service.drainQueued()
    expect(world.owed.find((r) => r.id === second)).toMatchObject({ state: 'failed', error: 'its person stopped the agent and has not spoken to it for an hour' })
  })

  it('goes on after a turn that nobody stopped', async () => {
    const typed: string[] = []
    const { service } = run(freshDir(), [], { submitAgent: async (_name, prompt) => (typed.push(prompt), 'submitted'), personStopped: () => false })
    const first = await ask(service, 'first')
    await ask(service, 'second')
    await service.settled(first)
    service.completeTurn(first, { turnIndex: 1, outcome: 'interrupted' })
    await flush()
    expect(typed).toEqual(['first', 'second'])
  })

  it('keeps its hour from when it joined, and its asker is told', async () => {
    const dir = freshDir()
    const ledger: DispatchRecord[] = []
    const before = run(dir, ledger)
    await ask(before.service, 'first')
    const id = await ask(before.service, 'second')
    before.service.interruptAll('app quit')
    const after = run(dir, ledger)
    after.clock.now = NOW + 61 * 60_000
    after.service.openQueue()
    await flush()
    expect(after.prompted).toEqual([])
    expect(after.owed.find((r) => r.id === id)).toMatchObject({ state: 'failed', origin: 'asker-1', error: 'waited more than an hour for the agent to be free' })

    // Not told yet when the app went down again: told in the run after, and only until it was.
    const later = run(dir, ledger)
    later.service.openQueue()
    expect(later.owed.map((r) => r.id)).toContain(id)
    later.service.reportTold(id)
    expect(readdirSync(dir)).toEqual([])
  })

  it('ends with words when its agent is gone', async () => {
    const dir = freshDir()
    const ledger: DispatchRecord[] = []
    const before = run(dir, ledger)
    await ask(before.service, 'first')
    const id = await ask(before.service, 'second')
    before.service.interruptAll('app quit')
    const after = run(dir, ledger, { resolveAgent: () => null })
    after.service.openQueue()
    await flush()
    expect(after.owed.find((r) => r.id === id)).toMatchObject({ state: 'failed', origin: 'asker-1', error: 'no such agent' })
    expect(view(after.service, id)).toMatchObject({ state: 'failed', error: 'no such agent' })
  })

  it('ends with words when its file cannot be read, and the others go on', async () => {
    const dir = freshDir()
    const ledger: DispatchRecord[] = []
    const before = run(dir, ledger)
    await ask(before.service, 'first')
    const torn = await ask(before.service, 'second', { report: false })
    await ask(before.service, 'third')
    before.service.interruptAll('app quit')
    writeFileSync(path.join(dir, readdirSync(dir).find((name) => name.includes(torn))!), '{"text":"sec')
    const after = run(dir, ledger)
    expect(view(after.service, torn).error).toMatch(/could not be read/)
    expect(after.owed.map((r) => r.id)).not.toContain(torn)
    after.service.openQueue()
    await flush()
    expect(after.owed.find((r) => r.id === torn)).toMatchObject({ state: 'failed', origin: 'asker-1', agentName: 'Version Man' })
    expect(after.prompted).toEqual(['third'])
  })

  it("never goes in without the check it needed at its turn, and its words are not kept", async () => {
    const dir = freshDir()
    const ledger: DispatchRecord[] = []
    const before = run(dir, ledger)
    await ask(before.service, 'first')
    const id = await ask(before.service, 'member words', { origin: undefined, report: false, mayRun: async () => null })
    before.service.interruptAll('app quit')
    expect(createQueueStore(dir).load().find((one) => one.id === id)?.body).toEqual({ checked: true })
    const after = run(dir, ledger)
    after.service.openQueue()
    await flush()
    expect(after.prompted).toEqual([])
    expect(view(after.service, id)).toMatchObject({ state: 'failed' })
  })

  it('says so when the disk takes no file, and still goes in when the agent is free', async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-queue-')), 'a-file')
    writeFileSync(file, '')
    const { service } = run(path.join(file, 'dispatch-queue'), [])
    await ask(service, 'first')
    const queued = await service.dispatch('agent-1', { text: 'second', queue: true })
    expect(queued.body).toMatchObject({ queued: true, memoryOnly: true })
    expect(view(service, String(queued.body.dispatchId))).toMatchObject({ state: 'queued' })
    expect((await run(freshDir(), []).service.dispatch('agent-1', { text: 'x', queue: true })).body).not.toHaveProperty('memoryOnly')
  })

  it('leaves no words behind of a message whose writing was cut short', async () => {
    const dir = freshDir()
    const { service } = run(dir, [])
    await ask(service, 'first')
    await ask(service, 'second')
    writeFileSync(path.join(dir, `${NOW}-000009.cut.agent-1..json.tmp`), '{"text":"never na')
    expect(createQueueStore(dir).load()).toHaveLength(1)
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('is private on disk', async () => {
    const dir = freshDir()
    const { service } = run(dir, [])
    await ask(service, 'first')
    await ask(service, 'second')
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    expect(readdirSync(dir).map((name) => statSync(path.join(dir, name)).mode & 0o777)).toEqual([0o600])
  })
})
