/**
 * MANY AT ONCE, OR ONE ALONE. `shared` tasks run side by side; an `exclusive`
 * task waits for the shared ones under way to finish, runs alone, and holds
 * back every shared task that arrives meanwhile. The sub-key manager runs
 * issuance shared and reconcile exclusive, so a key made during a reconcile
 * can never be taken for one the upstream lost.
 */

export interface Gate {
  shared<T>(task: () => Promise<T>): Promise<T>
  exclusive<T>(task: () => Promise<T>): Promise<T>
}

export function createGate(): Gate {
  let alone: Promise<void> = Promise.resolve()
  /** Exclusive tasks queued or running; read and changed only synchronously. */
  let pending = 0
  const running = new Set<Promise<unknown>>()

  return {
    shared: async (task) => {
      while (pending > 0) await alone
      // From the check to here nothing yields, so an exclusive task that starts later sees this one.
      const run = task()
      running.add(run)
      try {
        return await run
      } finally {
        running.delete(run)
      }
    },
    exclusive: async (task) => {
      pending += 1
      const prior = alone
      let release = (): void => undefined
      alone = new Promise<void>((resolve) => (release = resolve))
      try {
        await prior
        await Promise.allSettled([...running])
        return await task()
      } finally {
        pending -= 1
        release()
      }
    }
  }
}
