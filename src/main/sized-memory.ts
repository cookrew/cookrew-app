// A MEMORY BOUNDED BY NUMBER AND BY BYTES.
//
// For things read off the disk and kept beside what their file said of itself: a fold of a
// ledger, a parsed record. A bound by number alone is either too small for a fleet (64 folds for
// 245 agents asked in turn: every ask folded again, 2026-12-26) or says nothing of memory when
// one of the things is megabytes. So both: what was put in longest ago goes first, and a thing
// bigger than a quarter of the bytes is not kept at all, since it would push the rest out.

export interface SizedMemory<V> {
  get(key: string): V | undefined
  /** Keeps `value` under `key` as `bytes` bytes, in place of what was there. */
  put(key: string, value: V, bytes: number): void
  forget(key: string): void
  clear(): void
  /** How many things are held, and the bytes they were put in with. */
  held(): { count: number; bytes: number }
}

export function sizedMemory<V>(most: number, mostBytes: number): SizedMemory<V> {
  const things = new Map<string, { value: V; bytes: number }>()
  let total = 0

  const forget = (key: string): void => {
    const thing = things.get(key)
    if (thing === undefined) return
    things.delete(key)
    total -= thing.bytes
  }

  return {
    get: (key) => things.get(key)?.value,
    put(key, value, bytes) {
      forget(key)
      if (bytes > mostBytes / 4) return
      things.set(key, { value, bytes })
      total += bytes
      for (const oldest of things.keys()) {
        if (things.size <= most && total <= mostBytes) break
        forget(oldest)
      }
    },
    forget,
    clear() {
      things.clear()
      total = 0
    },
    held: () => ({ count: things.size, bytes: total })
  }
}
