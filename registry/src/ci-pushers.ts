import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

/**
 * WHOSE COMMIT IS IT. Every commit in the repository has one author, so GitHub
 * cannot tell this Mac's agents apart; the Mac can. The agent that made a commit
 * typed `git commit` with its subject, and its session's transcript has that call;
 * the workspace files say which card a session is. All of it is read here and
 * stays here: a card id is all that comes out, and it goes to the app, not the
 * network or a repository.
 *
 * Not found: a commit from another computer, or by an agent whose harness keeps
 * no Claude transcript. Nobody is guessed for those.
 */

export interface Transcript {
  /** The session's id: the file's name. */
  readonly session: string
  readonly file: string
}

type Json = Record<string, unknown>
const obj = (v: unknown): Json => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {})
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

/** Session transcripts written to since `since`: an older one cannot hold the commit. */
export function transcriptsSince(projects: string, since: number): Transcript[] {
  const dirs = readdirSync(projects, { withFileTypes: true }).filter((d) => d.isDirectory())
  return dirs.flatMap((d) =>
    readdirSync(path.join(projects, d.name))
      .filter((name) => name.endsWith('.jsonl'))
      .map((name) => ({ session: name.slice(0, -'.jsonl'.length), file: path.join(projects, d.name, name) }))
      .filter(({ file }) => statSync(file).mtimeMs >= since)
  )
}

/** The shell commands a transcript line runs; [] for any other line. */
function commandsIn(line: string): string[] {
  try {
    return list(obj(obj(JSON.parse(line)).message).content)
      .map(obj)
      .filter((block) => block.type === 'tool_use')
      .map((block) => obj(block.input).command)
      .filter((command): command is string => typeof command === 'string')
  } catch {
    return []
  }
}

/** Does this transcript commit with this subject? `pushed`: in a command that also pushes. */
export function commitsWith(text: Buffer, subject: string): { committed: boolean; pushed: boolean } {
  const said = Buffer.from(JSON.stringify(subject).slice(1, -1))
  let committed = false
  let pushed = false
  // Bytes, and only the lines that hold the subject parsed: a transcript can be larger than a string may be (512 MB).
  for (let at = text.indexOf(said); at >= 0; ) {
    const from = text.lastIndexOf(0x0a, at) + 1
    const end = text.indexOf(0x0a, at)
    const to = end < 0 ? text.length : end
    for (const command of commandsIn(text.toString('utf8', from, to))) {
      if (!command.includes(subject) || !/\bgit\b[^\n]*\bcommit\b/.test(command)) continue
      committed = true
      if (/\bpush\b/.test(command)) pushed = true
    }
    at = text.indexOf(said, to)
  }
  return { committed, pushed }
}

/** The one session that made the commit; null when none did, or it cannot be told which. */
export function sessionOf(subject: string, transcripts: readonly Transcript[], read = (file: string): Buffer => readFileSync(file)): string | null {
  const made = transcripts.flatMap((t) => {
    try {
      const found = commitsWith(read(t.file), subject)
      return found.committed ? [{ session: t.session, ...found }] : []
    } catch {
      return [] // gone since it was listed, or larger than can be read: that one file only
    }
  })
  if (made.length === 1) return made[0].session
  const pushed = made.filter((t) => t.pushed)
  return pushed.length === 1 ? pushed[0].session : null
}

/** Session id → card id, over every workspace on this Mac; a card's earlier sessions are its own too. */
export function cardsBySession(workspaces: string): Map<string, string> {
  const cards = new Map<string, string>()
  for (const dir of readdirSync(workspaces)) {
    let nodes: unknown[]
    try {
      nodes = list(obj(JSON.parse(readFileSync(path.join(workspaces, dir, 'workspace.json'), 'utf8'))).nodes)
    } catch {
      continue // no workspace, or one being written: the next sweep reads it
    }
    for (const node of nodes.map(obj)) {
      if (node.kind !== 'terminal' || typeof node.id !== 'string') continue
      for (const session of [...list(node.sessionLineage), node.claudeSessionId]) if (typeof session === 'string') cards.set(session, node.id)
    }
  }
  return cards
}
