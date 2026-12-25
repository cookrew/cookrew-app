/**
 * A BOOT WRITTEN ONCE, RUN TWO WAYS.
 *
 * Bringing an agent up in a herdr pane is a few dozen calls of herdr's CLI with
 * waits between them: find the pane or make it, tell a live agent from a husk,
 * type the boot line, watch that it took. Each call was a child process the
 * daemon WAITED for, and each wait a sleep of the whole main thread: 0.65-1 s
 * for a cold agent on a good day, 14 s when a slow shell ate the boot line, and
 * in that time no phone, no desktop and no other agent was answered.
 *
 * The rules of that boot were paid for one incident at a time (a boot line
 * typed into a live agent, twice; a husk taken for an agent), so they are not
 * written a second time for the background. They are written as STEPS: a
 * generator that yields what it wants done (run herdr, run a command, wait)
 * and is handed back the answer. One driver does each step as before and
 * waits; the other does it beside the main thread. The steps, their order and
 * every decision between them are the same code.
 */

export type Step =
  /** herdr's stdout; throws when herdr fails. */
  | { readonly kind: 'herdr'; readonly args: string[] }
  /** herdr, best effort: a failure is not an error. */
  | { readonly kind: 'quiet'; readonly args: string[] }
  /** Any other command's stdout (ps); throws when it fails. */
  | { readonly kind: 'run'; readonly file: string; readonly args: string[] }
  /** Did herdr exit 0? */
  | { readonly kind: 'probe'; readonly args: string[] }
  | { readonly kind: 'sleep'; readonly ms: number }
  /**
   * One boot at a time decides which pane is its own, between these two. Only
   * boots that run side by side need it; a driver that waits has no side.
   */
  | { readonly kind: 'enter' }
  | { readonly kind: 'leave' }

export type Steps<T> = Generator<Step, T, unknown>

export function* herdr(args: string[]): Steps<string> {
  return (yield { kind: 'herdr', args }) as string
}

export function* quiet(args: string[]): Steps<void> {
  yield { kind: 'quiet', args }
}

export function* run(file: string, args: string[]): Steps<string> {
  return (yield { kind: 'run', file, args }) as string
}

export function* probe(args: string[]): Steps<boolean> {
  return (yield { kind: 'probe', args }) as boolean
}

export function* sleep(ms: number): Steps<void> {
  yield { kind: 'sleep', ms }
}

export function* enter(): Steps<void> {
  yield { kind: 'enter' }
}

export function* leave(): Steps<void> {
  yield { kind: 'leave' }
}

/** Run the steps to their end, waiting for each. An error a step threw goes to the steps, which may catch it. */
export function runSteps<T>(steps: Steps<T>, perform: (step: Step) => unknown): T {
  let turn = steps.next()
  while (!turn.done) {
    let answer: unknown
    let threw = false
    try {
      answer = perform(turn.value)
    } catch (error) {
      threw = true
      answer = error
    }
    turn = threw ? steps.throw(answer) : steps.next(answer)
  }
  return turn.value
}

/** The steps were stopped between two of them: nothing more was done. */
export class StepsStopped extends Error {
  constructor() {
    super('stopped before its next step')
    this.name = 'StepsStopped'
  }
}

export interface AsyncStepOptions {
  /** Asked before every step: true ends the run there, with StepsStopped. */
  stop?: () => boolean
  /**
   * An error that is nobody's answer (the tool never came back): the run ends
   * with it, and the steps are not asked what it means. "No answer" must never
   * read as "no".
   */
  fatal?: (error: unknown) => boolean
}

/** Run the steps to their end, each one beside the main thread. */
export async function runStepsAsync<T>(
  steps: Steps<T>,
  perform: (step: Step) => Promise<unknown>,
  options: AsyncStepOptions = {}
): Promise<T> {
  let turn = steps.next()
  while (!turn.done) {
    if (options.stop?.() === true) {
      steps.return(undefined as never)
      throw new StepsStopped()
    }
    let answer: unknown
    let threw = false
    try {
      answer = await perform(turn.value)
    } catch (error) {
      if (options.fatal?.(error) === true) {
        steps.return(undefined as never)
        throw error
      }
      threw = true
      answer = error
    }
    turn = threw ? steps.throw(answer) : steps.next(answer)
  }
  return turn.value
}

/** The gaps of one settle loop: short first, doubling to a ceiling. */
export function pollGaps(min: number, max: number): () => number {
  let gap = min
  return () => {
    const now = gap
    gap = Math.min(gap * 2, max)
    return now
  }
}
