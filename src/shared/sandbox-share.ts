/**
 * A WORKSPACE SHARED INTO A SANDBOX DEVICE, AND ITS CHANGES BROUGHT BACK
 * (2026-11-29). The owner's computer packs the workspace's tracked files, sends
 * them to the sandbox in parts over the machine call (remote-machine-calls.ts),
 * and the sandbox's Cookrew unpacks them into a git snapshot with an agent on
 * it. Later the owner asks the sandbox for a patch against that snapshot,
 * reviews it and applies it at home.
 *
 *   POST api/share/<shareId>/part   { index, data }                one part, base64
 *   POST api/share/<shareId>/done   { parts, size, sha256, name, slug, task?, replace? }
 *   GET  api/share/<slug>/patch     { base, files, patch, encoding? }
 *
 * Everything a sandbox answers is UNTRUSTED: the parsers below check every
 * field, and the patch itself is checked again before git sees it
 * (main/sandbox-share/patch-check.ts).
 */

/** The packed workspace, gzipped: refused above this with a sentence. */
export const SHARE_ARCHIVE_MAX = 25 * 1024 * 1024
/** The files inside it, unpacked: a zip bomb stops here. */
export const SHARE_UNPACKED_MAX = 256 * 1024 * 1024
/** Files in one share. */
export const SHARE_FILES_MAX = 50_000
/** Raw bytes per part: its base64 is exactly a megabyte. */
export const SHARE_PART_BYTES = 768 * 1024
export const SHARE_PARTS_MAX = Math.ceil(SHARE_ARCHIVE_MAX / SHARE_PART_BYTES)
/** One part's JSON body: the megabyte of base64 and its index. */
export const SHARE_PART_BODY_MAX = 1024 * 1024 + 1024
/** The done body: a name, a slug, a first task. */
export const SHARE_DONE_BODY_MAX = 32 * 1024
/** The patch answer, as JSON: answered 413 above it. */
export const SHARE_PATCH_MAX = 5 * 1024 * 1024
/** What the owner's side reads of that answer before it stops reading. */
export const SHARE_PATCH_ANSWER_MAX = SHARE_PATCH_MAX + 64 * 1024
/** Files listed with a patch. */
export const SHARE_PATCH_FILES_MAX = 10_000

/** Where a sandbox keeps shared workspaces, one folder per slug. */
export const SHARE_ROOT = '/home/user/work'
/** The tag on the snapshot commit a patch is made against. */
export const SNAPSHOT_TAG = 'cookrew-snapshot'

/** 16 random bytes, base64url: minted by the owner's computer for one share. */
export const SHARE_ID_PATTERN = '[A-Za-z0-9_-]{22}'
/** The workspace's name made safe, and six hex of its id (main/sandbox-share/slug.ts). */
export const SHARE_SLUG_PATTERN = '[a-z0-9][a-z0-9-]{0,31}-[0-9a-f]{6}'
const SHARE_ID = new RegExp(`^${SHARE_ID_PATTERN}$`)
const SHARE_SLUG = new RegExp(`^${SHARE_SLUG_PATTERN}$`)

export const isShareId = (value: unknown): value is string => typeof value === 'string' && SHARE_ID.test(value)
export const isShareSlug = (value: unknown): value is string => typeof value === 'string' && SHARE_SLUG.test(value)

export type ShareFileStatus = 'A' | 'M' | 'D' | 'T'

/** One file a patch touches. Null counts are a binary file's. */
export interface ShareFile {
  readonly path: string
  readonly status: ShareFileStatus
  readonly adds: number | null
  readonly dels: number | null
}

/** The sandbox's patch answer. `encoding: 'base64'` when the bytes are not UTF-8. */
export interface SharePatchWire {
  readonly base: string
  readonly files: readonly ShareFile[]
  readonly patch: string
  readonly encoding?: 'base64'
}

/** The sandbox's answer to a finished share. */
export interface ShareDoneWire {
  readonly workspaceId: string
  readonly cardId: string | null
  readonly dir: string
  readonly base: string
}

type Row = Record<string, unknown>
const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/
const STATUSES: readonly ShareFileStatus[] = ['A', 'M', 'D', 'T']
const count = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null)
const idLine = (value: unknown): string | null => (typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null)

function fileOf(raw: unknown): ShareFile | null {
  if (!isRow(raw) || typeof raw.path !== 'string' || raw.path === '' || raw.path.length > 4096) return null
  if (!STATUSES.includes(raw.status as ShareFileStatus)) return null
  return { path: raw.path, status: raw.status as ShareFileStatus, adds: count(raw.adds), dels: count(raw.dels) }
}

/** A patch answer as a sandbox sent it, every field checked; null when it is not one. */
export function parseSharePatchWire(raw: unknown): SharePatchWire | null {
  if (!isRow(raw) || typeof raw.base !== 'string' || !SHA.test(raw.base)) return null
  if (typeof raw.patch !== 'string' || raw.patch.length > SHARE_PATCH_MAX) return null
  if (!Array.isArray(raw.files) || raw.files.length > SHARE_PATCH_FILES_MAX) return null
  const files = raw.files.map(fileOf)
  if (files.some((file) => file === null)) return null
  if (raw.encoding !== undefined && raw.encoding !== 'base64') return null
  return { base: raw.base, files: files as ShareFile[], patch: raw.patch, ...(raw.encoding === 'base64' ? { encoding: 'base64' as const } : {}) }
}

/** A done answer as a sandbox sent it; null when it is not one. */
export function parseShareDone(raw: unknown): ShareDoneWire | null {
  if (!isRow(raw)) return null
  const workspaceId = idLine(raw.workspaceId)
  const cardId = raw.cardId === null ? null : idLine(raw.cardId)
  if (!workspaceId || (raw.cardId !== null && !cardId)) return null
  // Shown to the owner, never used as a path here: absolute, short, one line.
  if (typeof raw.dir !== 'string' || !raw.dir.startsWith('/') || raw.dir.length > 400 || /[\u0000-\u001f]/.test(raw.dir)) return null
  if (typeof raw.base !== 'string' || !SHA.test(raw.base)) return null
  return { workspaceId, cardId, dir: raw.dir, base: raw.base }
}

/** A sandbox's refusal sentence, cut short; a fallback when it gave none. */
export function whyOfAnswer(raw: unknown, fallback: string): string {
  return isRow(raw) && typeof raw.why === 'string' && raw.why.trim() !== '' ? raw.why.trim().slice(0, 400) : fallback
}

// ---- what the owner's window is given (share:* IPC) ----

/** A workspace this computer shared into a sandbox device. */
export interface ShareRecordView {
  readonly deviceId: string
  readonly slug: string
  readonly dir: string
  readonly sharedAt: number
  readonly appliedAt: number | null
}

export type ShareStartAnswer =
  | { readonly ok: true; readonly dir: string; readonly workspaceId: string; readonly cardId: string | null; readonly files: number; readonly skipped: number }
  | { readonly ok: false; readonly why: string; readonly exists?: true }

/** The changes, as the review panel shows them: the file list is the owner's git's reading of the patch. */
export interface ShareReview {
  readonly reviewId: string
  readonly files: readonly { readonly path: string; readonly adds: number | null; readonly dels: number | null }[]
  /** The patch as text, for reading; cut at SHARE_REVIEW_TEXT_MAX. */
  readonly text: string
  readonly cut: boolean
  /** The owner's files changed since the share: applying needs a clean three-way merge. */
  readonly baseChanged: boolean
}

export type ShareReviewAnswer = ({ readonly ok: true } & ShareReview) | { readonly ok: false; readonly why: string; readonly empty?: true }

export type ShareApplyAnswer =
  | { readonly ok: true; readonly how: 'clean' | '3way'; readonly files: number }
  | { readonly ok: false; readonly why: string; readonly conflicts?: readonly string[] }

/** The most of a patch's text the review panel draws. */
export const SHARE_REVIEW_TEXT_MAX = 1024 * 1024
