/**
 * A LEDGER WRITTEN BY SOMEONE ELSE (a repair tool, a second Cookrew on this data
 * folder), seen as it happens instead of at the reader's next whole walk
 * (TurnStore, LEDGER_RECHECK_MS). The folder says which file moved, the file's
 * name says whose it is, and that agent alone is looked at again.
 *
 * This process's own writes come back here too, and cost three stats that find
 * nothing new. A folder that cannot be watched, or a watch that dies, leaves
 * the periodic walk, which never stopped being the answer.
 */
import { watch, type FSWatcher } from 'node:fs'
import { noteLedgerWrite } from './ledger-writes'

/** `<id>.jsonl`, `<id>.json`, `<id>.log.jsonl`: an id holds no dot. Null for anything else, a write's `.tmp` included. */
export function ledgerIdOf(file: string): string | null {
  return /^([A-Za-z0-9_-]+)(?:\.log)?\.jsonl?$/.exec(file)?.[1] ?? null
}

/** Watch these folders; returns the stop. Never keeps the process alive. */
export function watchLedgers(dirs: readonly string[], note: (safeId: string) => void = noteLedgerWrite): () => void {
  const watchers = dirs.flatMap((dir): FSWatcher[] => {
    try {
      const watcher = watch(dir, { persistent: false }, (_event, file) => {
        const id = file === null ? null : ledgerIdOf(file)
        if (id !== null) note(id)
      })
      watcher.on('error', (error) => {
        console.error('A ledger folder is no longer watched:', error)
        watcher.close()
      })
      return [watcher]
    } catch {
      return [] // not there yet
    }
  })
  return () => watchers.forEach((watcher) => watcher.close())
}
