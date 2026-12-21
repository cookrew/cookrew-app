import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import {
  foldThreads,
  type Anchor,
  type ArtifactKind,
  type ArtifactMeta,
  type ArtifactVersion,
  type AuthorKind,
  type Post,
  type Thread,
  type ThreadEvent
} from '../shared/artifact-book'
import { PRIVATE_DIR_MODE, writeFileAtomic } from './atomic-file'
import { storeBytes, storeFile, storedPathOf, type StoredFile } from './file-artifacts'

/**
 * THE ARTIFACT BOOK ON THIS MACHINE (shared/artifact-book.ts says what it holds):
 *
 *   ~/.cookrew/artifacts/<id>/meta.json       title, kind, workspace, card
 *   ~/.cookrew/artifacts/<id>/versions.jsonl  one line a version, appended only
 *   ~/.cookrew/artifacts/<id>/threads.jsonl   one line a feedback event, appended only
 *   ~/.cookrew/artifacts/idem.json            what an idempotency key already did (24 h)
 *
 * A version's bytes are the file store's (file-artifacts.ts), by sha256: the
 * book only says which bytes each version is. Publishing the bytes the newest
 * version already has makes no version; a key said again answers what it did
 * the first time; a publish on a base that is no longer the newest is refused.
 */

export type ArtifactErrorCode = 'not_found' | 'stale_base' | 'invalid' | 'busy' | 'refused'

export class ArtifactError extends Error {
  constructor(
    readonly code: ArtifactErrorCode,
    message: string,
    readonly detail: Readonly<Record<string, unknown>> = {}
  ) {
    super(message)
  }
}

export interface PublishInput {
  readonly artifactId?: string
  readonly title: string
  readonly kind: ArtifactKind
  /** The file's name in the store (an extension says how it is shown). */
  readonly name: string
  /** The bytes, or a file on this disk to copy (the caller checked it may be read). */
  readonly bytes?: Buffer
  readonly sourcePath?: string
  readonly by: string
  /** The publishing agent's card id. */
  readonly byId?: string
  readonly workspaceId: string
  readonly baseVersion?: number
  readonly note?: string
  /** Already scoped to its caller. */
  readonly idem?: string
}

export interface Published {
  readonly meta: ArtifactMeta
  readonly version: ArtifactVersion
  /** False: nothing new was made (the same bytes, or the same key again). */
  readonly created: boolean
  /** The version's file in the store. */
  readonly path: string
}

export interface ArtifactRecord {
  readonly meta: ArtifactMeta
  readonly versions: readonly ArtifactVersion[]
}

export interface PostInput {
  readonly body: string
  readonly author: string
  readonly authorKind: AuthorKind
  readonly idem?: string
}

export interface ArtifactBook {
  publish(input: PublishInput): Promise<Published>
  get(id: string): ArtifactRecord | null
  list(workspaceId?: string): ArtifactRecord[]
  /** The stored file of a version; null when there is no such version. */
  versionPath(id: string, n: number): string | null
  threads(id: string): Thread[]
  openThread(id: string, input: PostInput & { version: number; anchor: Anchor }): Thread
  reply(threadId: string, input: PostInput): { thread: Thread; post: Post }
  setStatus(threadId: string, status: 'resolve' | 'reopen', by: string): Thread
  setCard(id: string, cardId: string | null): void
  /** The artifact a card shows, if it shows one. */
  byCard(cardId: string): ArtifactRecord | null
}

export interface ArtifactBookDeps {
  readonly dir: string
  readonly fileStore: string
  readonly now?: () => number
  readonly token?: (bytes: number) => string
}

const IDEM_MS = 24 * 60 * 60 * 1000
const ID = /^a_[A-Za-z0-9]{6,32}$/
const THREAD = /^(a_[A-Za-z0-9]{6,32})\.t[A-Za-z0-9]{4,16}$/

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

/** `length` letters and digits, at random (the slight bias of a byte mod 62 does not matter for a name). */
const defaultToken = (length: number): string =>
  [...randomBytes(length)].map((b) => ALPHABET[b % ALPHABET.length]).join('')

type IdemEntry =
  | { readonly kind: 'publish'; readonly artifactId: string; readonly n: number; readonly at: number }
  | { readonly kind: 'post'; readonly threadId: string; readonly postId: string; readonly at: number }

function readJsonLines<T>(file: string): T[] {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const out: T[] = []
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue
    try {
      out.push(JSON.parse(line) as T)
    } catch {
      // A torn last line (a crash mid-append) is skipped; the lines before it stand.
    }
  }
  return out
}

export function createArtifactBook(deps: ArtifactBookDeps): ArtifactBook {
  const now = deps.now ?? Date.now
  const token = deps.token ?? defaultToken
  const chains = new Map<string, Promise<unknown>>()

  const dirOf = (id: string): string => {
    if (!ID.test(id)) throw new ArtifactError('not_found', `No artifact ${JSON.stringify(id)}.`)
    return path.join(deps.dir, id)
  }
  const metaFile = (id: string): string => path.join(dirOf(id), 'meta.json')
  const versionsFile = (id: string): string => path.join(dirOf(id), 'versions.jsonl')
  const threadsFile = (id: string): string => path.join(dirOf(id), 'threads.jsonl')
  const idemFile = path.join(deps.dir, 'idem.json')

  const readMeta = (id: string): ArtifactMeta | null => {
    try {
      const meta = JSON.parse(readFileSync(metaFile(id), 'utf8')) as ArtifactMeta
      return meta && meta.id === id ? meta : null
    } catch {
      return null
    }
  }
  const writeMeta = (meta: ArtifactMeta): void => {
    mkdirSync(dirOf(meta.id), { recursive: true, mode: PRIVATE_DIR_MODE })
    writeFileAtomic(metaFile(meta.id), JSON.stringify(meta, null, 2))
  }
  const readVersions = (id: string): ArtifactVersion[] =>
    readJsonLines<ArtifactVersion>(versionsFile(id)).filter((v, i) => v && v.n === i + 1 && typeof v.sha256 === 'string')
  const get = (id: string): ArtifactRecord | null => {
    if (!ID.test(id)) return null
    const meta = readMeta(id)
    return meta ? { meta, versions: readVersions(id) } : null
  }
  const must = (id: string): ArtifactRecord => {
    const record = get(id)
    if (!record) throw new ArtifactError('not_found', `No artifact ${JSON.stringify(id)}.`)
    return record
  }

  const readIdem = (): Record<string, IdemEntry> => {
    try {
      return JSON.parse(readFileSync(idemFile, 'utf8')) as Record<string, IdemEntry>
    } catch {
      return {}
    }
  }
  const remember = (key: string | undefined, entry: IdemEntry): void => {
    if (!key) return
    const cutoff = now() - IDEM_MS
    const kept = Object.fromEntries(Object.entries(readIdem()).filter(([, e]) => e.at >= cutoff))
    mkdirSync(deps.dir, { recursive: true, mode: PRIVATE_DIR_MODE })
    writeFileAtomic(idemFile, JSON.stringify({ ...kept, [key]: entry }))
  }
  const recalled = (key: string | undefined): IdemEntry | null => {
    if (!key) return null
    const entry = readIdem()[key]
    return entry && entry.at >= now() - IDEM_MS ? entry : null
  }

  /** One publish at a time per artifact (and one at a time for new ones), so a base is checked against the true newest. */
  const serial = <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const before = chains.get(key) ?? Promise.resolve()
    const run = before.then(fn, fn)
    const settled = run.then(() => undefined, () => undefined)
    chains.set(key, settled)
    void settled.then(() => { if (chains.get(key) === settled) chains.delete(key) })
    return run
  }

  const pathOf = (v: ArtifactVersion): string => storedPathOf(deps.fileStore, v.sha256, v.name)

  async function publishNow(input: PublishInput): Promise<Published> {
    const again = recalled(input.idem)
    if (again?.kind === 'publish') {
      const record = must(again.artifactId)
      const version = record.versions[again.n - 1]
      if (version) return { meta: record.meta, version, created: false, path: pathOf(version) }
    }
    const record = input.artifactId ? must(input.artifactId) : null
    if (record && record.meta.workspaceId !== input.workspaceId) {
      throw new ArtifactError('refused', 'That artifact belongs to another workspace.')
    }
    const head = record ? record.versions.length : 0
    if (record && input.baseVersion !== undefined && input.baseVersion !== head) {
      const since = foldThreads(readJsonLines<ThreadEvent>(threadsFile(record.meta.id)))
        .filter((t) => t.status === 'open' && t.version > input.baseVersion!).length
      throw new ArtifactError('stale_base', `Version ${head} is the newest, not ${input.baseVersion}: read it and its feedback, then publish with base_version ${head}.`, {
        head,
        by: record.versions[head - 1]?.by ?? null,
        open_threads_since: since
      })
    }
    let stored: StoredFile
    if (input.bytes) stored = await storeBytes(deps.fileStore, input.name, input.bytes)
    else if (input.sourcePath) stored = await storeFile(deps.fileStore, input.sourcePath, input.name)
    else throw new ArtifactError('invalid', 'Give content or a path to publish.')

    const newest = record?.versions[head - 1]
    if (record && newest && newest.sha256 === stored.facts.hash && newest.name === stored.facts.name) {
      remember(input.idem, { kind: 'publish', artifactId: record.meta.id, n: newest.n, at: now() })
      return { meta: record.meta, version: newest, created: false, path: pathOf(newest) }
    }
    const at = now()
    const meta: ArtifactMeta = record
      ? { ...record.meta, title: input.title }
      : { id: `a_${token(10)}`, title: input.title, kind: input.kind, workspaceId: input.workspaceId, cardId: null, createdBy: input.by, ...(input.byId ? { createdById: input.byId } : {}), createdAt: at }
    const version: ArtifactVersion = {
      n: head + 1,
      sha256: stored.facts.hash,
      name: stored.facts.name,
      mime: stored.facts.mime,
      size: stored.facts.size,
      by: input.by,
      at,
      ...(input.note ? { note: input.note } : {})
    }
    writeMeta(meta)
    appendFileSync(versionsFile(meta.id), JSON.stringify(version) + '\n', { mode: 0o600 })
    remember(input.idem, { kind: 'publish', artifactId: meta.id, n: version.n, at })
    return { meta, version, created: true, path: stored.path }
  }

  const appendEvent = (id: string, event: ThreadEvent): void => {
    appendFileSync(threadsFile(id), JSON.stringify(event) + '\n', { mode: 0o600 })
  }
  const threadsOf = (id: string): Thread[] => foldThreads(readJsonLines<ThreadEvent>(threadsFile(id)))
  const threadHome = (threadId: string): { id: string; thread: Thread } => {
    const match = THREAD.exec(threadId)
    const thread = match && get(match[1]) ? threadsOf(match[1]).find((t) => t.id === threadId) : undefined
    if (!match || !thread) throw new ArtifactError('not_found', `No feedback thread ${JSON.stringify(threadId)}.`)
    return { id: match[1], thread }
  }
  const postOf = (input: PostInput): Post => ({ id: `p${token(8)}`, author: input.author, authorKind: input.authorKind, body: input.body, at: now() })

  return {
    publish: (input) => serial(input.artifactId ?? '', () => publishNow(input)),
    get,
    list(workspaceId) {
      if (!existsSync(deps.dir)) return []
      return readdirSync(deps.dir)
        .filter((name) => ID.test(name))
        .map(get)
        .filter((r): r is ArtifactRecord => r !== null && (workspaceId === undefined || r.meta.workspaceId === workspaceId))
        .sort((a, b) => b.meta.createdAt - a.meta.createdAt)
    },
    versionPath(id, n) {
      const v = get(id)?.versions[n - 1]
      return v ? pathOf(v) : null
    },
    threads: (id) => (get(id) ? threadsOf(id) : []),
    openThread(id, input) {
      const record = must(id)
      if (input.version < 1 || input.version > record.versions.length) {
        throw new ArtifactError('invalid', `There is no version ${input.version} of this artifact.`)
      }
      const again = recalled(input.idem)
      if (again?.kind === 'post') {
        const held = threadsOf(id).find((t) => t.id === again.threadId)
        if (held) return held
      }
      const post = postOf(input)
      const threadId = `${id}.t${token(6)}`
      appendEvent(id, { t: 'open', id: threadId, version: input.version, anchor: input.anchor, post })
      remember(input.idem, { kind: 'post', threadId, postId: post.id, at: post.at })
      return threadHome(threadId).thread
    },
    reply(threadId, input) {
      const home = threadHome(threadId)
      const again = recalled(input.idem)
      if (again?.kind === 'post' && again.threadId === threadId) {
        const held = home.thread.posts.find((p) => p.id === again.postId)
        if (held) return { thread: home.thread, post: held }
      }
      const post = postOf(input)
      appendEvent(home.id, { t: 'post', thread: threadId, post })
      remember(input.idem, { kind: 'post', threadId, postId: post.id, at: post.at })
      return { thread: threadHome(threadId).thread, post }
    },
    setStatus(threadId, status, by) {
      const home = threadHome(threadId)
      const want = status === 'resolve' ? 'resolved' : 'open'
      if (home.thread.status === want) return home.thread
      appendEvent(home.id, { t: status, thread: threadId, by, at: now() })
      return threadHome(threadId).thread
    },
    setCard(id, cardId) {
      const record = must(id)
      if (record.meta.cardId !== cardId) writeMeta({ ...record.meta, cardId })
    },
    byCard(cardId) {
      if (!existsSync(deps.dir)) return null
      for (const name of readdirSync(deps.dir)) {
        if (!ID.test(name)) continue
        const meta = readMeta(name)
        if (meta?.cardId === cardId) return get(name)
      }
      return null
    }
  }
}
