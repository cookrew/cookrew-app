// A turn as it opens: its words, and the shape of its steps.
//
// The chat shows a turn's steps folded, and three quarters of an opening were
// the words in that fold: a page of 20 turns was 77 KB at the median, 303 KB at
// p90 (255 conversations, 2026-12-27), read at 22 KB/s by a phone on the relay.
// A light block keeps every step's place (its tool, its `at`, a thought's
// `calls`), so the fold counts and cuts as it did, and leaves out what only an
// open fold shows: a call's arguments and result, a thought's text. The client
// reads the turn whole when its steps are shown (native/app/chat_steps.go).
//
// Asked for, never assumed: `light=1`. Without it a block is whole, as before.

import type { TraceBlock, TraceThought, TraceToolCall } from './trace-blocks'

/** A call without its words. */
export type LightCall = Pick<TraceToolCall, 'tool' | 'at'> & Partial<Pick<TraceToolCall, 'args'>>
/** A thought without its words. */
export type LightThought = Pick<TraceThought, 'at' | 'calls'> & Partial<Pick<TraceThought, 'text'>>

export type LightBlock<T extends TraceBlock = TraceBlock> = Omit<T, 'activity' | 'thoughts'> & {
  activity: LightCall[]
  thoughts?: LightThought[]
  /** The steps' words were left out. Absent on a turn that had none. */
  light?: true
  /** How many calls have a result: it moves when one lands, though the result is not here. */
  results?: number
}

/** How many of a block's calls have printed something. */
export const resultsOf = (block: Pick<TraceBlock, 'activity'>): number =>
  block.activity.reduce((n, call) => n + (call.result === '' ? 0 : 1), 0)

/**
 * The steps whose words a closed fold shows: a stretch of the turn with nothing
 * said after its last step names that step beside the count (chatfold.go ·
 * LatestStepLine). A stretch ends where you added words, and at the turn's end.
 */
function shownFolded(block: TraceBlock): { calls: Set<number>; thoughts: Set<number> } {
  const thoughts = block.thoughts ?? []
  const shown = { calls: new Set<number>(), thoughts: new Set<number>() }
  let from = { at: 0, calls: 0, thoughts: 0 }
  const end = { at: block.reply.length, calls: block.activity.length, thoughts: thoughts.length }
  for (const to of [...(block.added ?? []), end]) {
    const places = [
      ...block.activity.slice(from.calls, to.calls).map((call) => call.at ?? from.at),
      ...thoughts.slice(from.thoughts, to.thoughts).map((thought) => thought.at)
    ]
    const last = places.reduce((most, at) => Math.max(most, at), from.at)
    if (block.reply.slice(last, to.at).trim() === '') {
      if (to.calls > from.calls) shown.calls.add(to.calls - 1)
      if (to.thoughts > from.thoughts) shown.thoughts.add(to.thoughts - 1)
    }
    from = to
  }
  return shown
}

const firstLine = (text: string): string => text.split('\n').find((line) => line.trim() !== '')?.trim() ?? ''

/** The block without the words of its steps; one with no steps is itself. */
export function lightBlock<T extends TraceBlock>(block: T): T | LightBlock<T> {
  if (block.activity.length === 0 && (block.thoughts?.length ?? 0) === 0) return block
  const shown = shownFolded(block)
  return {
    ...block,
    light: true,
    results: resultsOf(block),
    activity: block.activity.map((call, i) => ({
      tool: call.tool,
      ...(call.at === undefined ? {} : { at: call.at }),
      ...(shown.calls.has(i) ? { args: call.args } : {})
    })),
    ...(block.thoughts === undefined
      ? {}
      : {
          thoughts: block.thoughts.map((thought, i) => ({
            at: thought.at,
            calls: thought.calls,
            ...(shown.thoughts.has(i) ? { text: firstLine(thought.text) } : {})
          }))
        })
  }
}
