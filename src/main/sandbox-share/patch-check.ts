import { git, gitWords } from './git'
import { safeRelativePath } from './safe-path'

/**
 * A PATCH FROM A SANDBOX, CHECKED BEFORE IT IS APPLIED (owner's side,
 * 2026-11-29). The sandbox is not trusted, so the paths are read the way the
 * applying git will read them (`git apply --numstat -z`, which changes
 * nothing) and every one of them must be a plain path inside the workspace:
 * not absolute, no `..`, nothing under `.git`. Modes are read off the patch's
 * headers: a symbolic link or a submodule, made, changed or touched, is
 * refused outright. The file list the owner reviews is this one, not the one
 * the sandbox sent.
 */

export interface CheckedFile {
  readonly path: string
  readonly adds: number | null
  readonly dels: number | null
}

export type PatchCheck = { readonly ok: true; readonly files: readonly CheckedFile[]; /** Every path it touches, a rename's source too. */ readonly paths: readonly string[] } | { readonly ok: false; readonly why: string }

const PLAIN_MODES = new Set(['100644', '100755'])
const MODE_LINE = /^(?:old mode|new mode|new file mode|deleted file mode) ([0-7]+)$/
const INDEX_LINE = /^index [0-9a-f]+\.\.[0-9a-f]+ ([0-7]+)$/
const DIFF_LINE = /^diff --git (.*)$/

/** A link or submodule anywhere in the headers; null when every mode is a plain file's. */
export function modeProblem(patch: string): string | null {
  let file = 'a file'
  for (const line of patch.split('\n')) {
    const diff = DIFF_LINE.exec(line)
    if (diff) {
      file = (diff[1] ?? '').slice(0, 200)
      continue
    }
    const mode = MODE_LINE.exec(line)?.[1] ?? INDEX_LINE.exec(line)?.[1]
    if (mode !== undefined && !PLAIN_MODES.has(mode)) {
      const what = mode === '120000' ? 'a symbolic link' : mode === '160000' ? 'a submodule' : `mode ${mode}`
      return `The changes touch ${what} (${file}). Changes from a sandbox may only touch plain files.`
    }
  }
  return null
}

/** `--numstat -z` records: `adds\tdels\tpath\0`, or `adds\tdels\t\0from\0to\0` for a rename. */
export function numstatFiles(out: Buffer): { files: CheckedFile[]; paths: string[] } | null {
  const words = out.toString('utf8').split('\0')
  const files: CheckedFile[] = []
  const paths: string[] = []
  let i = 0
  while (i < words.length) {
    const word = words[i] ?? ''
    if (word === '' && i === words.length - 1) break
    const head = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(word)
    if (!head) return null
    const adds = head[1] === '-' ? null : Number(head[1])
    const dels = head[2] === '-' ? null : Number(head[2])
    if (head[3] !== '') {
      files.push({ path: head[3] as string, adds, dels })
      paths.push(head[3] as string)
      i += 1
      continue
    }
    const from = words[i + 1]
    const to = words[i + 2]
    if (from === undefined || to === undefined) return null
    files.push({ path: to, adds, dels })
    paths.push(from, to)
    i += 3
  }
  return { files, paths }
}

/** Every check, on the patch in `patchFile`, run in `cwd` (a folder that is no repository's). */
export async function checkPatch(patch: string, patchFile: string, cwd: string): Promise<PatchCheck> {
  if (patch.trim() === '') return { ok: false, why: 'The sandbox has no changes to bring back.' }
  // A sandbox makes git diffs only (patch-build.ts): anything else is not read at all.
  if (!patch.startsWith('diff --git ')) return { ok: false, why: 'The changes are not a git diff.' }
  const modes = modeProblem(patch)
  if (modes !== null) return { ok: false, why: modes }
  const stat = await git({ cwd, args: ['apply', '--numstat', '-z', patchFile] })
  if (stat.code !== 0) return { ok: false, why: `The changes are not a patch git can read: ${gitWords(stat)}` }
  const read = numstatFiles(stat.stdout)
  if (read === null) return { ok: false, why: 'The changes are not a patch git can read.' }
  if (read.files.length === 0) return { ok: false, why: 'The sandbox has no changes to bring back.' }
  const bad = read.paths.find((one) => safeRelativePath(one) !== one)
  if (bad !== undefined) return { ok: false, why: `The changes name a path outside the workspace or inside .git: ${bad.slice(0, 200)}` }
  return { ok: true, files: read.files, paths: [...new Set(read.paths)] }
}
