import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { EventLog, type CookrewEvent } from '../src/main/event-log'
import { parseEventQuery } from '../src/main/mobile-api'

const row = (entityId: string, type: string, timestamp: number): CookrewEvent => ({
  type,
  entityId,
  entityName: entityId,
  workspaceId: 'w',
  workspaceName: 'W',
  actor: 'agent',
  timestamp
})

describe('the newest row of each entity (the Shelf order)', () => {
  const log = new EventLog(path.join(mkdtempSync(path.join(tmpdir(), 'cookrew-latest-')), 'events.jsonl'))
  for (const e of [
    row('a', 'note.created', 1),
    row('b', 'browser.navigated', 2),
    row('a', 'hitl.read', 3),
    row('a', 'terminal.renamed', 4),
    row('b', 'browser.navigated', 5),
    row('c', 'note.updated', 6)
  ])
    log.append(e)
  const types = ['note.created', 'note.updated', 'browser.navigated', 'hitl.read']

  it('is one row a card, of any listed type, oldest first', () => {
    expect(log.query({ types, latestPerEntity: true }).map((e) => [e.entityId, e.timestamp])).toEqual([['a', 3], ['b', 5], ['c', 6]])
  })
  it('keeps the newest cards under a limit', () => {
    expect(log.query({ types, latestPerEntity: true, limit: 2 }).map((e) => e.entityId)).toEqual(['b', 'c'])
  })
  it('is asked for by name on the companion route', () => {
    expect(parseEventQuery(new URLSearchParams('types=a&latestPerEntity=true')).latestPerEntity).toBe(true)
    expect('latestPerEntity' in parseEventQuery(new URLSearchParams('types=a'))).toBe(false)
  })
})
