/**
 * ONE AT A TIME PER NAME: a task for a name waits for the one before it for
 * the same name to settle, and runs whatever that one's outcome was. Tasks
 * for different names run side by side.
 */

export type Serial = <T>(name: string, task: () => Promise<T>) => Promise<T>

export function createSerial(): Serial {
  const tails = new Map<string, Promise<void>>()
  return <T>(name: string, task: () => Promise<T>): Promise<T> => {
    const prior = tails.get(name) ?? Promise.resolve()
    const run = prior.then(task)
    const tail = run.then(
      () => undefined,
      () => undefined
    )
    tails.set(name, tail)
    void tail.then(() => {
      if (tails.get(name) === tail) tails.delete(name)
    })
    return run
  }
}
