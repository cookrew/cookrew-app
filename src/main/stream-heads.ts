// THE CORPUS SEARCH NEEDS AFTER T4 (2026-12-11).
//
// ~/.cookrew/stream/<terminalId>.json is the one-stream reader's persisted
// state (stream-state.ts): the cursor plus one light row per checkpoint, whose
// `promptHead` is the prompt's first non-empty line, capped at 120 characters.
// It is written when a turn lands, for EVERY card the app holds — file cards
// included — so it is the only small cross-agent corpus that covers turns
// since the old ledger stopped being written (one-stream T4, 2026-09-07).
//
// WHY HEADS AND NOT THE TRANSCRIPTS. The boards search runs on a keystroke.
// The 577 states on the owner's Mac total ~6.5 MB; the harness transcripts
// they index total `~2 GB`. Reading a head gives a result row's words and the
// rail ordinal to jump to; anything deeper is what opening the row is for.
// REPLY BODIES ARE DELIBERATELY NOT INDEXED (owner ruling 2026-12-11: "正文
// 不做，太多了，提问就够了") — do not add them here.
//
// STAT-VALIDATED, NOT WRITE-THROUGH. atomic-file.ts writes the state with a
// temp+rename, so any rewrite is a new inode. Size, mtime and inode agreeing
// means the same bytes, and the same bytes mean the same heads. A search
// therefore stats every state (microseconds) and parses only the ones a turn
// actually moved since the previous search.
//
// A state that will not parse contributes NOTHING, never a guess: the
// transcript is authoritative and the next materialise repairs the state.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { defaultStreamStateDir, parseStreamState } from './stream-state'
import type { TurnHead } from '../shared/turn-search'

/** A plain terminal id, the same refusal streamStateFileFor makes. */
const FILE_NAME = /^([A-Za-z0-9][A-Za-z0-9_-]{0,127})\.json$/

interface CachedHeads {
  /** `size:mtimeMs:ino` of the state this was extracted from. */
  stamp: string
  heads: TurnHead[]
}

const cache = new Map<string, CachedHeads>()

function stampOf(file: string): string | null {
  try {
    const stat = statSync(file)
    return `${stat.size}:${stat.mtimeMs}:${stat.ino}`
  } catch {
    return null
  }
}

/**
 * Every checkpoint head the app has a stream state for. `dir` is injected only
 * so a test can point at a temporary store — the app always uses the default.
 */
export function streamHeads(dir: string = defaultStreamStateDir()): TurnHead[] {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }

  const heads: TurnHead[] = []
  const alive = new Set<string>()
  for (const name of names) {
    const match = FILE_NAME.exec(name)
    if (!match) continue
    const terminalId = match[1]
    const file = path.join(dir, name)
    alive.add(file)
    const stamp = stampOf(file)
    if (stamp === null) continue

    let held = cache.get(file)
    if (held === undefined || held.stamp !== stamp) {
      let rows: TurnHead[] = []
      try {
        const state = parseStreamState(readFileSync(file, 'utf8'))
        rows = state.index
          .filter((row) => row.rolledBack !== true && row.promptHead.trim() !== '')
          .map((row) => ({
            terminalId,
            turnIndex: row.ordinal,
            head: row.promptHead,
            endedAt: row.endedAt
          }))
      } catch {
        // Left as an empty list: the retry is the next turn that moves it.
      }
      held = { stamp, heads: rows }
      cache.set(file, held)
    }
    heads.push(...held.heads)
  }

  // A state deleted with its card must not keep answering from memory.
  for (const file of cache.keys()) if (!alive.has(file)) cache.delete(file)

  return heads
}

/** Test seam: forget every remembered state (mirrors forgetStreamStates). */
export function forgetStreamHeads(): void {
  cache.clear()
}
