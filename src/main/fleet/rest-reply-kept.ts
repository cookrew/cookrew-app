// WHAT A MACHINE KNEW OF ITS AGENTS AT REST, KEPT BETWEEN STARTS.
//
// WHY (2026-12-26, one Mac, 252 agents, 244 of them offline). The cards are read off the build, from five seconds
// after a start (rest-reply.ts), so the first snapshot said nothing of any of them, and an app that started with
// its machine (every update does) asked every ledger as before: 298 asks in the first minute, the longest wait 1.7 s.
//
// WHAT IS KEPT. One small file: by terminal id, when the newest reply ended and whether it was read. No words and
// no paths. It is written whole, a moment after what is known changed, under a stamp of what made it: this file's
// format, the parsers a turn record is made by and the way an answer is put together (kept-turns.ts). A file under
// another stamp, one that cannot be read, an entry that is not what is written here: nothing is taken from them.
//
// WHAT IS TRUSTED, AND FOR HOW LONG. What was kept is said at once, in the first snapshot. Every card first seen
// offline is still read in its turn, a kept one too (rest-reply.ts · the sweep): what a ledger gained while its
// machine was down is said some seconds after the start, not at once. Marks are written by this machine alone, and
// a mark written is kept within REST_KEEP_DELAY_MS.

import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { writeFileAtomic } from '../atomic-file'
import { cookrewHome } from '../cookrew-home'
import { KEPT_TURNS_PARSERS, KEPT_TURNS_VERSION } from '../kept-turns'
import type { RestReply, RestReplyKeeper } from './rest-reply'

/** 1 (2026-12-26): { v, parsers, turns, rest: { <terminal id>: [endedAt | null, seen 0 | 1] } }. */
export const REST_KEPT_VERSION = 1
/** More cards than any machine holds: a file that names more is not one of these. */
export const REST_KEPT_MOST = 20_000
/** And it is not read at all past this size: an entry is some forty bytes. */
export const REST_KEPT_MAX_BYTES = 4 * 1024 * 1024

/** What a kept file was made by. */
export interface RestKeptStamp {
  readonly v: number
  /** The parsers a turn record is made by (kept-turns.ts · KEPT_TURNS_PARSERS). */
  readonly parsers: string
  /** How an answer is put together (kept-turns.ts · KEPT_TURNS_VERSION). */
  readonly turns: number
}

export const restKeptStamp = (): RestKeptStamp => ({ v: REST_KEPT_VERSION, parsers: KEPT_TURNS_PARSERS, turns: KEPT_TURNS_VERSION })

/** This instance's file, in its state root. */
export const restKeptFile = (home: string = cookrewHome()): string => path.join(home, 'fleet-rest.json')

/** A terminal id as every file named by one takes it (stream-state.ts · streamStateFileFor). */
const TERMINAL_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** One entry as it is written, [endedAt | null, seen 0 | 1]; null for anything else. */
function restOf(value: unknown): RestReply | null {
  if (!Array.isArray(value) || value.length !== 2) return null
  const [endedAt, seen] = value
  if (seen !== 0 && seen !== 1) return null
  // An agent that never answered has no reply to have been read.
  if (endedAt === null) return seen === 0 ? { endedAt: null, seen: false } : null
  if (typeof endedAt !== 'number' || !Number.isFinite(endedAt) || endedAt < 0) return null
  return { endedAt, seen: seen === 1 }
}

/** What a kept file says, when it was made under `stamp`; nothing from any other text. */
export function parseKeptRest(text: string, stamp: RestKeptStamp = restKeptStamp()): Map<string, RestReply> {
  const out = new Map<string, RestReply>()
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return out
  }
  if (!isRecord(raw) || raw.v !== stamp.v || raw.parsers !== stamp.parsers || raw.turns !== stamp.turns) return out
  if (!isRecord(raw.rest)) return out
  const entries = Object.entries(raw.rest)
  if (entries.length > REST_KEPT_MOST) return out
  for (const [id, value] of entries) {
    const rest = restOf(value)
    if (rest !== null && TERMINAL_ID.test(id)) out.set(id, rest)
  }
  return out
}

/** The file's text for what is known now. */
export function keptRestText(held: ReadonlyMap<string, RestReply>, stamp: RestKeptStamp = restKeptStamp()): string {
  const rest = Object.fromEntries([...held].map(([id, one]) => [id, [one.endedAt, one.seen ? 1 : 0]]))
  return JSON.stringify({ v: stamp.v, parsers: stamp.parsers, turns: stamp.turns, rest })
}

/**
 * The keeper of one file. A file that is not there, is too long or cannot be read keeps nothing: the cards are
 * read as on a first start. A write that fails throws, and the book says so (rest-reply.ts).
 */
export function restReplyKeeper(file: string, stamp: RestKeptStamp = restKeptStamp()): RestReplyKeeper {
  return {
    load: () => {
      try {
        if (statSync(file).size > REST_KEPT_MAX_BYTES) return new Map()
        return parseKeptRest(readFileSync(file, 'utf8'), stamp)
      } catch {
        return new Map()
      }
    },
    save: (held) => writeFileAtomic(file, keptRestText(held, stamp))
  }
}
