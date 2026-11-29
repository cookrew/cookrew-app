import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { git } from './git'

/**
 * WHERE A WORKSPACE SITS IN ITS GIT REPOSITORY, AND WHAT ITS TRACKED FILES
 * HOLD RIGHT NOW (2026-11-29). The hash of the working tree is taken through a
 * copy of the index (the owner's own index is never touched): `add -u` there
 * hashes every tracked file as it is on disk, uncommitted edits too, and
 * `write-tree` names the result. The blobs it writes are what a three-way
 * apply later merges against.
 */

export interface RepoPlace {
  /** The repository's top folder. */
  readonly top: string
  /** The workspace folder under it: '' at the top, else 'sub/dir/'. */
  readonly prefix: string
}

export const NOT_GIT = 'This folder is not a git repository. Make it one (git init, then add and commit your files) to share it into a sandbox.'

/** Null for a folder that is not inside a git work tree. */
export async function repoPlace(dir: string): Promise<RepoPlace | null> {
  const result = await git({ cwd: dir, args: ['rev-parse', '--is-inside-work-tree', '--show-toplevel', '--show-prefix'] })
  if (result.code !== 0) return null
  const [inside, top, prefix = ''] = result.stdout.toString('utf8').split('\n')
  if (inside !== 'true' || !top) return null
  return { top, prefix }
}

/** `work` with GIT_INDEX_FILE naming a copy of the index brought up to the working tree; the copy is gone after. */
export async function withWorkingIndex<T>(dir: string, work: (env: Record<string, string>) => Promise<T>): Promise<T | null> {
  const found = await git({ cwd: dir, args: ['rev-parse', '--git-path', 'index'] })
  if (found.code !== 0) return null
  const real = path.resolve(dir, found.stdout.toString('utf8').trim())
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'cookrew-share-'))
  try {
    const index = path.join(scratch, 'index')
    if (existsSync(real)) copyFileSync(real, index)
    const env = { GIT_INDEX_FILE: index }
    const added = await git({ cwd: dir, args: ['add', '-u', '--', '.'], env })
    if (added.code !== 0) return null
    return await work(env)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/** The tree the workspace's tracked files make on disk now; null when git cannot say. */
export async function workingTree(dir: string, place: RepoPlace): Promise<string | null> {
  const tree = await withWorkingIndex(dir, async (env) => {
    const prefix = place.prefix === '' ? [] : [`--prefix=${place.prefix}`]
    const written = await git({ cwd: dir, args: ['write-tree', ...prefix], env })
    return written.code === 0 ? written.stdout.toString('utf8').trim() : null
  })
  return tree && /^[0-9a-f]{40,64}$/.test(tree) ? tree : null
}
