import { chmodSync, mkdirSync, promises as fs, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { PRIVATE_DIR_MODE } from './atomic-file'

/**
 * THE STATE FOLDER IS ITS OWNER'S ALONE. It holds what a person wrote: their workspaces and notes,
 * the agents' tasks, the log of what happened, the files they sent. Those were made with the
 * system's usual modes, which let every account of the computer read them.
 *
 * Its root is closed first, at each start and before anything is read or written: that alone shuts
 * all of it, whatever a file inside says. The files that hold a person's words are made private where
 * they are written, and those of an older version are narrowed after the start, for a copy or a move
 * of them that leaves the root behind.
 *
 * Only what others may do is taken away; a bit is never given. A failure is said and nothing more:
 * a folder on a disk with no modes, or one somebody else owns, is no reason not to start.
 *
 * Windows has no such modes (chmod there sets the read-only flag and nothing else): the profile
 * folder's own access list is what keeps other accounts out, and it is left as it is.
 */
const OTHERS = 0o077

type Say = (line: string) => void
const say: Say = (line) => console.error(line)
const why = (error: unknown): string => (error as NodeJS.ErrnoException)?.code ?? 'unknown'

/** Closes the state root, made if it is not there. A root that is the person's home itself is left alone: other things live there. */
export function closeStateRoot(root: string, platform: NodeJS.Platform = process.platform, log: Say = say): void {
  if (platform === 'win32' || path.resolve(root) === path.resolve(homedir())) return
  try {
    mkdirSync(root, { recursive: true, mode: PRIVATE_DIR_MODE })
    const mode = statSync(root).mode & 0o777
    if ((mode & OTHERS) !== 0) chmodSync(root, mode & ~OTHERS)
  } catch (error) {
    log(`[cookrew] the state folder could not be closed to other accounts (${why(error)})`)
  }
}

/** What older versions wrote open: workspaces with their notes (and the one-workspace layout before them), attachments, the agent registry, the event log. */
const KEPT = /^(workspaces|attachments|notes|registry\.json|workspace\.json(\.migrated)?|agents\.json|events(\.\d+)?\.jsonl)$/

/** Narrows what is already there. Answers how many it narrowed; a link is never followed. */
export async function narrowKeptState(root: string, platform: NodeJS.Platform = process.platform, log: Say = say): Promise<number> {
  if (platform === 'win32') return 0
  let narrowed = 0
  let refused: string | null = null
  const narrow = async (at: string): Promise<void> => {
    try {
      const facts = await fs.lstat(at)
      if (!facts.isFile() && !facts.isDirectory()) return
      const mode = facts.mode & 0o777
      if ((mode & OTHERS) !== 0) {
        await fs.chmod(at, mode & ~OTHERS)
        narrowed += 1
      }
      if (facts.isDirectory()) for (const name of await fs.readdir(at)) await narrow(path.join(at, name))
    } catch (error) {
      // Gone meanwhile is no failure: the stores go on writing and removing beside this.
      if (why(error) !== 'ENOENT') refused = why(error)
    }
  }
  try {
    for (const name of await fs.readdir(root)) if (KEPT.test(name)) await narrow(path.join(root, name))
  } catch (error) {
    refused = why(error)
  }
  if (refused !== null) log(`[cookrew] some kept files could not be closed to other accounts (${refused})`)
  return narrowed
}
