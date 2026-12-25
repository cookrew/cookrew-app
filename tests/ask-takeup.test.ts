import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ownTurnOf, takeUpAsks, type OwnTurn } from '../src/main/ask-takeup'
import { appendDispatchRecord, DispatchService, promptFingerprint, readDispatchRecords, type DispatchDeps, type DispatchRecord } from '../src/main/dispatch'
import type { TurnRecord } from '../src/shared/turn'

const MIN = 60_000
const T0 = 1_700_000_000_000
const ASK = '[from: Lead] build it,\n  then say so'
const turn = (over: Partial<TurnRecord> = {}): TurnRecord => ({ index: 3, uuid: 'u3', prompt: ASK, reply: 'Built.', startedAt: T0 + 400, endedAt: T0 + 2 * MIN, final: true, ...over })
const row = { promptHash: promptFingerprint(ASK), createdAt: T0 }

describe("ownTurnOf: the turn that took the ask in, off the agent's own file", () => {
  it('one that ended, with its end', () => {
    expect(ownTurnOf([turn({ index: 2, prompt: 'else' }), turn()], row, null)).toEqual({ prompt: ASK, final: { turnIndex: 3, uuid: 'u3', reply: 'Built.' } })
    expect(ownTurnOf([turn({ outcome: 'failed' })], row, null)?.final).toMatchObject({ outcome: 'failed' })
  })
  it('one still open', () => expect(ownTurnOf([turn({ final: undefined })], row, null)).toEqual({ prompt: ASK }))
  it('one that took it in while it ran', () => {
    const took = turn({ prompt: 'the work before', startedAt: T0 - 9 * MIN, absorbed: [{ words: ASK, at: T0 + 500 }] })
    expect(ownTurnOf([took], row, null)).toMatchObject({ prompt: ASK, final: { turnIndex: 3 } })
  })
  it.each<[string, TurnRecord[], number | null]>([
    ['nothing there', [turn({ prompt: 'else' })], null],
    ['the same words from before the ask', [turn({ startedAt: T0 - MIN })], null],
    ['words that differ by a space', [turn({ prompt: ASK.replace('  ', ' ') })], null],
    ['the same words sent twice', [turn(), turn({ index: 4, uuid: 'u4', startedAt: T0 + 5 * MIN })], null],
    // Closed by the next prompt alone, and the process that ran it is gone: it may have been cut off.
    ['an end that is only a guess', [turn(), turn({ index: 4, prompt: 'next', startedAt: T0 + 9 * MIN })], T0 + 8 * MIN]
  ])('null: %s', (_name, history, startedAt) => expect(ownTurnOf(history, row, startedAt)).toBeNull())
  it('one the next prompt followed, in one process, is done', () => {
    expect(ownTurnOf([turn(), turn({ index: 4, prompt: 'next', startedAt: T0 + 9 * MIN })], row, T0 - MIN)?.final).toMatchObject({ uuid: 'u3' })
  })
})

describe('a row left open by the last run', () => {
  const life = (file: string, over: Partial<DispatchDeps> = {}) => {
    const clock = { now: T0 }
    const stamps: unknown[][] = []
    const told: DispatchRecord[] = []
    const service = new DispatchService({
      resolveAgent: (id) => (id.startsWith('agent') ? { name: 'Worker', workspaceId: 'ws' } : null),
      sessionNameFor: (id) => `s-${id}`,
      sessionExists: () => true,
      submitAgent: async () => 'submitted',
      capture: () => '',
      noteDispatch: (...args) => {
        stamps.push(args)
        return true
      },
      beginWork: () => 'native-file',
      endWork: () => undefined,
      agentStatus: () => 'idle',
      takesUpOpenRows: true,
      owedReport: (record) => void told.push(record),
      persist: (record) => appendDispatchRecord(file, record),
      loadRecords: () => readDispatchRecords(file),
      newId: () => 'ask-1',
      now: () => clock.now,
      ...over
    } as DispatchDeps)
    return { service, clock, stamps, told }
  }
  const ledger = (): string => path.join(mkdtempSync(path.join(tmpdir(), 'takeup-')), 'dispatches.jsonl')
  const asked = async (file: string, over: Partial<DispatchDeps> = {}): Promise<void> => {
    const { service } = life(file, over)
    await service.dispatch('agent-1', { text: ASK, origin: 'lead', report: true })
    await service.settled('ask-1')
    expect(service.interruptAll('app quit')).toEqual(over.takesUpOpenRows === false ? ['ask-1'] : [])
  }

  it('the answer that came while the app was down closes it, and its asker is told that', async () => {
    const file = ledger()
    await asked(file)
    const { service, told } = life(file)
    expect(service.heldOverRows().map((r) => r.id)).toEqual(['ask-1'])
    service.takeUp('ask-1', { prompt: ASK, final: { turnIndex: 3, uuid: 'u3', reply: 'Built.' } })
    expect(service.get('ask-1')).toMatchObject({ state: 'done', turnUuid: 'u3' })
    expect(told).toMatchObject([{ id: 'ask-1', state: 'done', reply: 'Built.', origin: 'lead' }])
    expect(service.hasOpenDispatch('agent-1')).toBe(false)
  })
  it('still running, it is watched on under its own stamp, and closes with its end', async () => {
    const file = ledger()
    await asked(file)
    const { service, stamps, clock } = life(file, { ownTurnMoving: () => true })
    clock.now += 30 * MIN
    service.takeUp('ask-1', { prompt: ASK })
    expect(stamps).toEqual([['agent-1', 'ask-1', ASK, T0]])
    clock.now += 30 * MIN
    expect(service.sweep()).toEqual([])
    service.completeTurn('ask-1', { turnIndex: 3, reply: 'Built.' })
    expect(service.get('ask-1')?.state).toBe('done')
  })
  it('not proven, it is stamped as before', async () => {
    const file = ledger()
    await asked(file)
    const { service, told } = life(file)
    service.takeUp('ask-1', null)
    expect(service.get('ask-1')).toMatchObject({ state: 'interrupted', error: 'interrupted: the app restarted while this dispatch was open' })
    expect(told).toHaveLength(1)
    service.takeUp('ask-1', { prompt: ASK, final: { turnIndex: 9 } })
    expect(service.get('ask-1')?.state).toBe('interrupted')
  })
  it('holds the agent while it is looked for, and is swept if nobody ever looks', async () => {
    const file = ledger()
    await asked(file)
    const { service, clock } = life(file)
    clock.now += 20 * MIN
    // Held from this start, however old the row is.
    const again = life(file, { now: () => clock.now }).service
    expect(again.sweep()).toEqual([])
    expect(await again.dispatch('agent-1', { text: 'more' })).toMatchObject({ status: 409 })
    clock.now += 6 * MIN
    expect(again.sweep()).toEqual(['ask-1'])
    expect(service.heldOverRows()).toHaveLength(1)
  })
  it("a third party's row, and one nobody takes up, are stamped at once", async () => {
    const file = ledger()
    const { service } = life(file)
    await service.dispatch('agent-1', { text: ASK, consumer: 'buyer' })
    await service.settled('ask-1')
    expect(service.interruptAll('app quit')).toEqual(['ask-1'])
    await asked(ledger(), { takesUpOpenRows: false })
  })
})

describe('takeUpAsks', () => {
  const held = { ...row, id: 'ask-1', agentId: 'agent-1' } as DispatchRecord
  const run = async (over: Partial<Parameters<typeof takeUpAsks>[0]>) => {
    const settled: [string, OwnTurn | null][] = []
    let reads = 0
    await takeUpAsks({ held: () => [held], watch: () => true, read: () => (reads += 1) > 3, history: () => [turn()], processStartedAt: () => null, moving: () => true, settle: (id, t) => void settled.push([id, t]), sleep: async () => undefined, ...over })
    return settled
  }
  it('waits for the file to be read, then settles by it', async () => expect(await run({})).toMatchObject([['ask-1', { final: { uuid: 'u3' } }]]))
  it.each<[string, Partial<Parameters<typeof takeUpAsks>[0]>]>([
    ['an agent with no file that proves an end', { watch: () => false }],
    ['a file never read', { read: () => false }],
    ['an open turn that no longer moves', { history: () => [turn({ final: undefined })], moving: () => false }],
    ['a read that throws', { history: () => { throw new Error('made up') } }]
  ])('proves nothing: %s', async (_name, over) => expect(await run(over)).toEqual([['ask-1', null]]))
})
