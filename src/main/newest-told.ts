/**
 * ONE TELLING AT A TIME, THE NEWEST WORDS LAST.
 *
 * For what is only told (a name another program shows, a mark on its side) and
 * that nobody waits for: the caller goes on at once, nothing is told inside its
 * turn, and tellings never run side by side. Asked again while one runs, the
 * newest words are told after it, once; words asked for in between are never
 * told, since newer ones took their place. A telling that fails is dropped: the
 * next words are still told.
 *
 * The promise answered resolves once nothing asked for so far is left to tell,
 * and never rejects.
 */
export function newestTold<T>(tell: (words: T) => Promise<void>): (words: T) => Promise<void> {
  let asked: { readonly words: T } | null = null
  let telling: Promise<void> | null = null

  const run = async (): Promise<void> => {
    // The caller holds this promise before anything is told, and before it is let go of below.
    await null
    try {
      for (let next = asked; next !== null; next = asked) {
        asked = null
        try {
          await tell(next.words)
        } catch {
          // Dropped: what is told here is nobody's control flow.
        }
      }
    } finally {
      // In the same turn as the last look at `asked`: words asked for after it start a telling of their own.
      telling = null
    }
  }

  return (words) => {
    asked = { words }
    telling ??= run()
    return telling
  }
}
