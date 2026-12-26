// The live tail as what it gained.
//
// A viewer of a working agent was sent its newest turn whole at every change:
// the reply so far and every step, to add a line. Asked with `grow=1`, a viewer
// is sent the turn whole once, and then what the turn gained since the last
// frame THIS viewer was sent: the text its reply grew by, the steps and thoughts
// that came, the ones a result landed on, the fields that changed.
//
// Whole again whenever that is not the whole truth: another turn, a prompt or a
// reply that was rewritten, steps that went away, a new connection. Every frame
// says how much the viewer holds once it took it (`holds`); one that counts
// otherwise connects again and is sent the turn whole (native/core/source/
// tail_grown.go). `grow` is asked for, never assumed.

import type { TraceBlock } from './trace-blocks'
import type { LightBlock } from './stream-light'

type Block = (TraceBlock | LightBlock) & { id: string }

/** A step as it was sent, and as it is without its words: a light turn drops the
 *  words of the step it named while folded once another came after it. */
interface SentStep {
  full: string
  bare: string
}

/** What a viewer holds, as text: a block's arrays may be extended where they stand. */
export interface SentTurn {
  id: string
  reply: string
  activity: readonly SentStep[]
  thoughts: readonly SentStep[]
  /** Every other field, as JSON. */
  rest: ReadonlyMap<string, string>
}

export interface GrownFrame {
  id: string
  final: boolean
  total: number
  /** The text the reply gained. */
  reply?: string
  /** The steps that came, and the thoughts. */
  activity?: unknown[]
  thoughts?: unknown[]
  /** Steps sent before that are not what they were (a result landed), by place. */
  steps?: Record<string, unknown>
  /** Other fields that changed, and those that are gone. */
  set?: Record<string, unknown>
  unset?: string[]
  /** How much the viewer holds now: the reply in UTF-16 units, the steps, the thoughts. */
  holds: { reply: number; activity: number; thoughts: number }
}

const OWN = new Set(['id', 'reply', 'activity', 'thoughts'])
/** Another place or another prompt is another turn. */
const SAME = ['ordinal', 'prompt']

const stepOf = (step: object): SentStep => {
  const { args: _args, result: _result, text: _text, ...bare } = step as Record<string, unknown>
  return { full: JSON.stringify(step), bare: JSON.stringify(bare) }
}

/** The turn as a viewer sent it whole holds it. */
export function sentTurn(block: Block): SentTurn {
  return {
    id: block.id,
    reply: block.reply,
    activity: block.activity.map(stepOf),
    thoughts: (block.thoughts ?? []).map(stepOf),
    rest: new Map(
      Object.entries(block)
        .filter(([key, value]) => !OWN.has(key) && value !== undefined)
        .map(([key, value]) => [key, JSON.stringify(value)])
    )
  }
}

/** The steps now held and the places of those that changed, or null when some went away. */
function grownSteps(
  sent: readonly SentStep[],
  now: readonly SentStep[],
  light: boolean
): { held: SentStep[]; changed: number[] } | null {
  if (now.length < sent.length) return null
  const kept = sent.map((step, i) => (light && now[i].full === step.bare ? step : now[i]))
  return {
    held: [...kept, ...now.slice(sent.length)],
    changed: kept.flatMap((step, i) => (step.full === sent[i].full ? [] : [i]))
  }
}

const startsInsideAPair = (text: string): boolean => {
  const unit = text.charCodeAt(0)
  return unit >= 0xdc00 && unit <= 0xdfff
}

/** What the turn gained since `sent`, or null when it has to be sent whole. */
export function grownSince(
  sent: SentTurn,
  block: Block,
  tail: { final: boolean; total: number }
): { frame: GrownFrame; sent: SentTurn } | null {
  if (block.id !== sent.id || !block.reply.startsWith(sent.reply)) return null
  const now = sentTurn(block)
  if (SAME.some((key) => now.rest.get(key) !== sent.rest.get(key))) return null
  const said = block.reply.slice(sent.reply.length)
  if (startsInsideAPair(said)) return null
  const light = 'light' in block && block.light === true
  const activity = grownSteps(sent.activity, now.activity, light)
  const thoughts = grownSteps(sent.thoughts, now.thoughts, light)
  // A thought is written once: one that changed is not a turn that grew.
  if (activity === null || thoughts === null || thoughts.changed.length > 0) return null

  const came = (steps: readonly SentStep[], from: number): unknown[] => steps.slice(from).map((step) => JSON.parse(step.full))
  const set = [...now.rest].filter(([key, value]) => sent.rest.get(key) !== value)
  const unset = [...sent.rest.keys()].filter((key) => !now.rest.has(key))
  const newSteps = came(activity.held, sent.activity.length)
  const newThoughts = came(thoughts.held, sent.thoughts.length)
  return {
    sent: { ...now, activity: activity.held, thoughts: thoughts.held },
    frame: {
      id: block.id,
      final: tail.final,
      total: tail.total,
      ...(said === '' ? {} : { reply: said }),
      ...(newSteps.length === 0 ? {} : { activity: newSteps }),
      ...(newThoughts.length === 0 ? {} : { thoughts: newThoughts }),
      ...(activity.changed.length === 0
        ? {}
        : { steps: Object.fromEntries(activity.changed.map((i) => [i, JSON.parse(activity.held[i].full)])) }),
      ...(set.length === 0 ? {} : { set: Object.fromEntries(set.map(([key, value]) => [key, JSON.parse(value)])) }),
      ...(unset.length === 0 ? {} : { unset }),
      holds: { reply: block.reply.length, activity: activity.held.length, thoughts: thoughts.held.length }
    }
  }
}
