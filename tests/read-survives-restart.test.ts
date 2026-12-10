// A READ SURVIVES A RESTART (owner 12-10: "我每次mark read你下次重启还出现，这是个bug").
// A read is written to the marks ledger (by checkpoint identity) and to the index-keyed
// annotations. A full save rebuilds the annotations from records and dropped reads the
// records did not carry: on 12-10, 1,737 of 3,606 reads were missing there, and an agent
// whose last reply had lost its read came back unread on every restart. Loading takes the
// read from the marks ledger when the annotation lost it.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { writeMark } from '../src/main/marks'
import { TurnStore } from '../src/main/turn-store'
import { TurnTracker } from '../src/main/turn-tracker'

const line = (index: number, over: Record<string, unknown> = {}): string =>
  JSON.stringify({ index, prompt: `ask ${index}`, reply: `said ${index}`, startedAt: index, endedAt: index + 1, final: true, ...over })

function bed(lines: string[]): { store: TurnStore; marksDir: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'read-restart-'))
  const dir = path.join(root, 'turns')
  mkdirSync(dir)
  writeFileSync(path.join(dir, 'a.jsonl'), lines.join('\n') + '\n')
  return { store: new TurnStore(dir), marksDir: path.join(root, 'marks') }
}

describe('a read survives a restart', () => {
  it('the last reply read in the marks ledger loads as read, though its annotation lost it', () => {
    const { store, marksDir } = bed([line(1, { uuid: 'u-1' }), line(2, { uuid: 'u-2' })])
    writeMark('a', { identity: 'u-2', seenAt: 1234 }, { dir: marksDir })
    expect(store.load('a').map((r) => r.seenAt)).toEqual([undefined, 1234])
  })

  it('and the tracker of a fresh boot rests it, instead of calling it a new reply', () => {
    const { store, marksDir } = bed([line(1, { uuid: 'u-1' })])
    writeMark('a', { identity: 'u-1', seenAt: 1234 }, { dir: marksDir })
    const tracker = new TurnTracker(async () => null, store)
    tracker.setHistorySource('a', 'file')
    tracker.replaceHistory('a', store.load('a'))
    expect(tracker.history('a')[0].seenAt).toBe(1234)
    tracker.disposeAll()
  })

  it('a record with no uuid is found by its derived identity', () => {
    const { store, marksDir } = bed([line(1)])
    writeMark('a', { identity: `claude-1-${'x'}`, seenAt: 5 }, { dir: marksDir })
    expect(store.load('a')[0].seenAt).toBeUndefined() // another checkpoint's identity
  })

  it('a reply nobody read stays unread', () => {
    const { store, marksDir } = bed([line(1, { uuid: 'u-1' })])
    writeMark('a', { identity: 'u-1', title: 'only a title' }, { dir: marksDir })
    expect(store.load('a')[0].seenAt).toBeUndefined()
  })
})
