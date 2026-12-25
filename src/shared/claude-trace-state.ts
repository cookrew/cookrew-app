// THE CLAUDE TRACE PARSER'S FOLD, AS PLAIN VALUES (main/kept-documents.ts).
//
// The parser reads a transcript as one forward fold (trace-blocks.ts ·
// createClaudeTraceAccumulator): what it has made so far and a handful of
// values the next record is judged by. Written down, that is everything
// another accumulator needs to go on from the same line, so a transcript read
// once need not be read from its first line again by the next daemon.
//
// Two of those values are the SAME OBJECTS as ones inside the open block: the
// tool calls still waiting for a result, and the slash command the next output
// record belongs to. They are written as the place they stand at, and found
// there again.

import type { CheckpointAssignerState } from './session-turns'
import type { TraceAddedPrompt, TraceBlock, TraceBoundaryMarker } from './trace-blocks'

/** Where the slash command the next output record belongs to stands: in the
 *  open block's `added`, or among the commands run before the first prompt. */
export interface ClaudeCommandPlace {
  in: 'added' | 'lead'
  at: number
}

export interface ClaudeTraceState {
  blocks: TraceBlock[]
  /** The line each block opened on, counted over every line fed. */
  blockLines: number[]
  markers: TraceBoundaryMarker[]
  assigner: CheckpointAssignerState
  /** tool_use id and the place of its call in the open block's activity. */
  pending: [string, number][]
  queue: string[]
  lead: TraceAddedPrompt[]
  lastCommand: ClaudeCommandPlace | null
  answered: boolean
  /** The number of the last line fed, from 0; -1 before the first. */
  at: number
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isCount = (value: unknown, from = 0): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= from

const optionalList = (value: unknown): boolean => value === undefined || Array.isArray(value)

/** A block as far as the parser reads into one it goes on with. */
function isBlock(value: unknown): value is TraceBlock {
  if (!isRecord(value)) return false
  return (
    typeof value.id === 'string' &&
    isCount(value.index, 1) &&
    typeof value.prompt === 'string' &&
    typeof value.reply === 'string' &&
    Array.isArray(value.activity) &&
    value.activity.every(isRecord) &&
    typeof value.startedAt === 'number' &&
    typeof value.endedAt === 'number' &&
    optionalList(value.thoughts) &&
    optionalList(value.added) &&
    optionalList(value.images)
  )
}

function isAssigner(value: unknown, blocks: number): value is CheckpointAssignerState {
  if (!isRecord(value)) return false
  const parent = value.currentParent
  return (
    // Every checkpoint opened a block, and nothing else did.
    value.count === blocks &&
    (parent === undefined || parent === null || typeof parent === 'string') &&
    (value.boundUuid === undefined || typeof value.boundUuid === 'string') &&
    (value.goal === null || typeof value.goal === 'string')
  )
}

function isPlace(value: unknown, open: TraceBlock | undefined, lead: readonly unknown[]): value is ClaudeCommandPlace | null {
  if (value === null) return true
  if (!isRecord(value) || !isCount(value.at)) return false
  if (value.in === 'added') return value.at < (open?.added?.length ?? 0)
  return value.in === 'lead' && value.at < lead.length
}

/**
 * A state read from a file, or null for anything the parser could not go on
 * from: the shape is looked at as far as the parser reaches into it, and the
 * places must be inside the lists they name. What the values say is not judged
 * here; a file made by other parsers is told apart before this is asked.
 */
export function claudeTraceStateOf(raw: unknown): ClaudeTraceState | null {
  if (!isRecord(raw)) return null
  const { blocks, blockLines, markers, pending, queue, lead } = raw
  if (!Array.isArray(blocks) || !blocks.every(isBlock)) return null
  if (!Array.isArray(blockLines) || blockLines.length !== blocks.length || !blockLines.every((line) => isCount(line))) return null
  if (!Array.isArray(markers) || !markers.every(isRecord)) return null
  if (!isAssigner(raw.assigner, blocks.length)) return null
  const open = blocks[blocks.length - 1]
  const calls = open?.activity.length ?? 0
  if (!Array.isArray(pending)) return null
  if (!pending.every((one) => Array.isArray(one) && one.length === 2 && typeof one[0] === 'string' && isCount(one[1]) && one[1] < calls)) return null
  if (!Array.isArray(queue) || !queue.every((words) => typeof words === 'string')) return null
  if (!Array.isArray(lead) || !lead.every(isRecord)) return null
  if (!isPlace(raw.lastCommand, open, lead)) return null
  if (typeof raw.answered !== 'boolean' || !isCount(raw.at, -1)) return null
  return raw as unknown as ClaudeTraceState
}
