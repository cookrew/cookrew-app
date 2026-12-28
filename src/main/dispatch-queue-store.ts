// MESSAGES WAITING IN LINE FOR A BUSY AGENT, KEPT ACROSS A RESTART (2026-12-25): the line lived in
// memory, the app updates itself several times a day, and each time what waited was gone without a
// word, though its sender had been told not to send it again.
//
// One private file a message, beside the dispatch ledger, only while it waits (or until its sender
// has heard that it never went). The name alone says when it joined, which message it is, for whom
// and from whom: a file that cannot be read still tells whose it was.

import path from 'node:path'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { cookrewHome } from './cookrew-home'

export interface KeptMessage {
  readonly id: string
  readonly agentId: string
  /** When it joined the line, in ms since the epoch. */
  readonly at: number
  readonly origin?: string
  /** Null: its file could not be read. */
  readonly body: KeptBody | null
}

export interface KeptBody {
  readonly text?: string
  readonly brief?: string
  readonly report?: boolean
  readonly consumer?: string
  /** It needed a check at its turn that only the run that took it could make; its words are not kept. */
  readonly checked?: boolean
  /** The person stopped its agent: it waits until they speak to it. */
  readonly held?: boolean
  /** It never went, for this reason, and its sender is still to be told. */
  readonly ended?: string
}

export interface QueueStore {
  /** Keep it, or replace what is kept of it. False when the disk would not. */
  put(message: KeptMessage & { readonly body: KeptBody }): boolean
  drop(id: string): void
  /** All that is kept, in the order it joined. */
  load(): KeptMessage[]
}

const NAME_RE = /^(\d+)-(\d+)\.([\w-]+)\.([\w-]+)\.([\w-]*)\.json$/

export function defaultQueueDir(): string {
  return path.join(cookrewHome(), 'dispatch-queue')
}

const bodyOf = (raw: string): KeptBody | null => {
  const parsed = JSON.parse(raw) as KeptBody | null
  if (typeof parsed !== 'object' || parsed === null) return null
  const known = typeof parsed.text === 'string' || typeof parsed.brief === 'string' || typeof parsed.ended === 'string' || parsed.checked === true
  return known ? parsed : null
}

export function createQueueStore(dir: string = defaultQueueDir()): QueueStore {
  /** id → its file's name. */
  const names = new Map<string, string>()
  let seq = 0

  return {
    put({ id, agentId, at, origin, body }) {
      const name = names.get(id) ?? `${at}-${String((seq += 1)).padStart(6, '0')}.${id}.${agentId}.${origin ?? ''}.json`
      // An id that is no plain word would name another file.
      if (!NAME_RE.test(name)) return false
      const file = path.join(dir, name)
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 })
        writeFileSync(`${file}.tmp`, JSON.stringify(body), { mode: 0o600 })
        chmodSync(`${file}.tmp`, 0o600)
        renameSync(`${file}.tmp`, file)
        names.set(id, name)
        return true
      } catch (error) {
        console.error('A waiting message could not be kept on disk:', error)
        return false
      }
    },
    drop(id) {
      const name = names.get(id)
      if (name === undefined) return
      names.delete(id)
      try {
        unlinkSync(path.join(dir, name))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('A message that left the line is still on disk:', error)
      }
    },
    load() {
      let files: string[]
      try {
        files = existsSync(dir) ? readdirSync(dir) : []
      } catch (error) {
        console.error('The waiting messages could not be listed:', error)
        return []
      }
      // A run that died between writing and naming a file left the words of a message nobody will ever ask for.
      for (const name of files.filter((one) => one.endsWith('.json.tmp'))) {
        try {
          unlinkSync(path.join(dir, name))
        } catch (error) {
          console.error('A half-written waiting message is still on disk:', error)
        }
      }
      const kept = files.flatMap((name) => {
        const parts = NAME_RE.exec(name)
        return parts ? [{ name, at: Number(parts[1]), seq: Number(parts[2]), id: parts[3], agentId: parts[4], origin: parts[5] }] : []
      })
      return kept
        .sort((a, b) => a.at - b.at || a.seq - b.seq)
        .map(({ name, id, agentId, at, origin }) => {
          names.set(id, name)
          let body: KeptBody | null = null
          try {
            body = bodyOf(readFileSync(path.join(dir, name), 'utf8'))
          } catch (error) {
            console.error(`Waiting message ${id} could not be read:`, error)
          }
          return { id, agentId, at, ...(origin ? { origin } : {}), body }
        })
    }
  }
}
