import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { SHARE_FILES_MAX, SHARE_UNPACKED_MAX, SNAPSHOT_TAG, isShareSlug } from '../../shared/sandbox-share'
import { BLOCK } from './tar-write'
import { git, gitWords } from './git'
import { insideRoot } from './safe-path'
import { readTar, type TarEntry } from './tar-read'

/**
 * A SHARED WORKSPACE, UNPACKED IN THE SANDBOX (2026-11-29). Gunzipped with a
 * ceiling, every tar entry checked (tar-read.ts) before anything is written,
 * written into a fresh staging folder with O_EXCL creates, then made a git
 * repository with one commit, `snapshot`, tagged SNAPSHOT_TAG: what a patch
 * is later made against. Only then does it take the slug's folder. A folder
 * already there is replaced only when asked (409 otherwise), and the old one
 * is removed after the new one is in place.
 */

export const SNAPSHOT_AUTHOR = { name: 'Cookrew', email: 'cookrew@localhost' } as const
/** The tar around the files: two blocks a file at most, and the end. */
const TAR_MAX = SHARE_UNPACKED_MAX + (SHARE_FILES_MAX * 2 + 2) * BLOCK

export type SnapshotResult = { readonly ok: true; readonly dir: string; readonly base: string } | { readonly ok: false; readonly status: number; readonly why: string }

export interface SnapshotInput {
  readonly root: string
  readonly slug: string
  /** The gzipped tar. */
  readonly archive: Buffer
  readonly replace: boolean
}

const no = (status: number, why: string): SnapshotResult => ({ ok: false, status, why })

export const ALREADY_SHARED = 'This workspace is in the sandbox already. Replace it? What the sandbox changed there and did not bring back is lost.'

function unpack(archive: Buffer): Buffer | null {
  try {
    return gunzipSync(archive, { maxOutputLength: TAR_MAX })
  } catch {
    return null
  }
}

function writeEntries(stage: string, entries: readonly TarEntry[]): void {
  for (const entry of entries) {
    const target = insideRoot(stage, entry.path)
    if (target === null) throw new Error('an entry left the folder')
    if (entry.kind === 'dir') {
      mkdirSync(target, { recursive: true })
      continue
    }
    mkdirSync(path.dirname(target), { recursive: true })
    // wx: never over anything already there, never through a link.
    writeFileSync(target, entry.data, { mode: entry.mode, flag: 'wx' })
  }
}

async function commitSnapshot(dir: string): Promise<string | null> {
  const as = ['-c', `user.name=${SNAPSHOT_AUTHOR.name}`, '-c', `user.email=${SNAPSHOT_AUTHOR.email}`, '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false']
  const env = {
    GIT_AUTHOR_NAME: SNAPSHOT_AUTHOR.name,
    GIT_AUTHOR_EMAIL: SNAPSHOT_AUTHOR.email,
    GIT_COMMITTER_NAME: SNAPSHOT_AUTHOR.name,
    GIT_COMMITTER_EMAIL: SNAPSHOT_AUTHOR.email
  }
  const steps: readonly (readonly string[])[] = [
    ['-c', 'init.defaultBranch=main', 'init', '-q'],
    // -f: the owner tracked these, ignored or not.
    ['add', '-A', '-f', '--', '.'],
    [...as, 'commit', '-q', '--no-verify', '--allow-empty', '-m', 'snapshot'],
    [...as, 'tag', '-f', SNAPSHOT_TAG]
  ]
  for (const args of steps) {
    const ran = await git({ cwd: dir, args, env })
    if (ran.code !== 0) {
      console.error(`[cookrew] share: git ${args.find((arg) => !arg.startsWith('-') && !arg.includes('=')) ?? ''} failed: ${gitWords(ran)}`)
      return null
    }
  }
  const head = await git({ cwd: dir, args: ['rev-parse', 'HEAD'] })
  const sha = head.stdout.toString('utf8').trim()
  return head.code === 0 && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null
}

const isEmptyDir = (dir: string): boolean => readdirSync(dir).length === 0

/** The staged folder into the slug's place; an old one there is moved aside first and removed after. */
function takePlace(stage: string, dir: string, tag: string): void {
  if (!existsSync(dir)) return renameSync(stage, dir)
  if (isEmptyDir(dir)) {
    rmSync(dir, { recursive: true, force: true })
    return renameSync(stage, dir)
  }
  const aside = path.join(path.dirname(dir), `.${path.basename(dir)}.old-${tag}`)
  renameSync(dir, aside)
  renameSync(stage, dir)
  rmSync(aside, { recursive: true, force: true })
}

export async function extractSnapshot(input: SnapshotInput): Promise<SnapshotResult> {
  if (!isShareSlug(input.slug)) return no(400, 'That share’s name is not one this sandbox takes.')
  const dir = path.join(input.root, input.slug)
  if (existsSync(dir) && !isEmptyDir(dir) && !input.replace) return no(409, ALREADY_SHARED)
  const tar = unpack(input.archive)
  if (tar === null) return no(400, 'The share could not be unpacked: it is damaged, or unpacks larger than a share may.')
  const read = readTar(tar)
  if (!read.ok) return no(400, read.why)
  mkdirSync(input.root, { recursive: true })
  const tag = randomBytes(6).toString('hex')
  const stage = path.join(input.root, `.${input.slug}.incoming-${tag}`)
  try {
    mkdirSync(stage)
    writeEntries(stage, read.entries)
    const base = await commitSnapshot(stage)
    if (base === null) return no(500, 'The sandbox could not make its snapshot of the files (git failed).')
    takePlace(stage, dir, tag)
    return { ok: true, dir, base }
  } catch (error) {
    console.error('[cookrew] share: the files could not be written:', error instanceof Error ? error.message : 'unknown')
    return no(500, 'The sandbox could not write the files.')
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
