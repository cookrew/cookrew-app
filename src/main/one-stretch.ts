// ASKED ONCE IN ONE STRETCH OF THE THREAD.
//
// A sweep over a workspace's cards asks the disk the same few things for every
// card: where a folder really is, whether it is a folder, whether `claude` is a
// program on the PATH. On the live daemon 170 cards asked for 131 ms in one
// hold of the thread, 85 ms of it resolving the same workspace folders once
// more for each card.
//
// inOneStretch(run) keeps every answer of a oncePerStretch asker until `run`
// returns. Only for a `run` that does not let go of the thread and changes
// nothing it asks about: nothing else in this process can have changed it in
// that stretch, and what another process does in it could as well have come a
// moment later. Outside one, every ask goes to the disk as it always did: a
// caller that makes a folder and then asks about it is told the truth.

/** The answers of the stretch in hand, by the asker that gave them. Null outside one. */
let stretch: Map<unknown, Map<string, unknown>> | null = null

/**
 * `ask`, answering once in a stretch for arguments with the same key, and every
 * time outside one. An ask that throws is kept by nobody and asked again.
 */
export function oncePerStretch<A extends readonly unknown[], T>(
  ask: (...args: A) => T,
  keyOf: (...args: A) => string
): (...args: A) => T {
  return (...args) => {
    if (stretch === null) return ask(...args)
    const answers = stretch.get(ask) ?? new Map<string, unknown>()
    if (!stretch.has(ask)) stretch.set(ask, answers)
    const key = keyOf(...args)
    // Only this asker's own answers are under its name, so each is a T.
    if (answers.has(key)) return answers.get(key) as T
    const answer = ask(...args)
    answers.set(key, answer)
    return answer
  }
}

/**
 * `run` as one stretch: what it asks through a oncePerStretch asker is asked
 * once. A stretch inside another is the outer one's, and ends with it. What
 * `run` starts and leaves for later asks for itself again.
 */
export function inOneStretch<T>(run: () => T): T {
  if (stretch !== null) return run()
  stretch = new Map()
  try {
    return run()
  } finally {
    stretch = null
  }
}
