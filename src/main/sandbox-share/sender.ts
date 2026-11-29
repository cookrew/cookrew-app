import { createHash } from 'node:crypto'
import { SANDBOX_TASK_MAX } from '../../shared/sandbox'
import {
  parseShareDone,
  parseSharePatchWire,
  SHARE_PART_BYTES,
  SHARE_REVIEW_TEXT_MAX,
  whyOfAnswer,
  type ShareApplyAnswer,
  type ShareRecordView,
  type ShareReviewAnswer,
  type ShareStartAnswer
} from '../../shared/sandbox-share'
import type { RemoteMachineAnswer } from '../../shared/remote-machine-calls'
import { applySharePatch, inspectPatch, type ApplyInput } from './apply'
import { buildShareArchive, type ArchiveResult } from './archive'
import { sameShare, type ShareRecord, type ShareRecords } from './records'
import { mintShareId, shareSlug } from './slug'
import { repoPlace, workingTree } from './work-tree'

/**
 * SHARE INTO A SANDBOX, AND BRING ITS CHANGES BACK (owner's computer,
 * 2026-11-29). The archive (archive.ts) goes in SHARE_PART_BYTES parts over
 * the machine call (shared/remote-machine-calls.ts lets exactly these routes
 * through, each with its own size), then `done`. A sandbox that has the
 * workspace already answers 409: the parts stay there, and the owner's yes
 * sends `done` again with `replace`. Changes come back as a patch that is
 * checked here (apply.ts), shown, and applied only as reviewed: the bytes the
 * owner saw are the bytes applied, held here, never handed to the window.
 */

type Call = (deviceId: string, method: 'GET' | 'POST', route: string, body?: Record<string, unknown>) => Promise<RemoteMachineAnswer>

export interface ShareSenderDeps {
  workspace(id: string): { readonly id: string; readonly name: string; readonly dir: string } | null
  readonly call: Call
  readonly records: ShareRecords
  now(): number
  readonly build?: (dir: string) => Promise<ArchiveResult>
  readonly apply?: (input: ApplyInput) => Promise<ShareApplyAnswer>
  readonly mintId?: () => string
}

export interface ShareSender {
  start(workspaceId: unknown, deviceId: unknown, options?: unknown): Promise<ShareStartAnswer>
  review(workspaceId: unknown, deviceId: unknown): Promise<ShareReviewAnswer>
  apply(workspaceId: unknown, deviceId: unknown, reviewId: unknown): Promise<ShareApplyAnswer>
  list(workspaceId: unknown): readonly ShareRecordView[]
}

/** A share waiting on the owner's yes to replace; a review waiting on Apply. */
const PENDING_MS = 10 * 60_000
const REVIEW_MS = 30 * 60_000

const WS_ID = /^[A-Za-z0-9_-]{1,128}$/
const DEVICE_ID = /^[0-9a-f-]{36}$/i

interface Sent {
  readonly shareId: string
  readonly slug: string
  readonly parts: number
  readonly size: number
  readonly sha256: string
  readonly files: number
  readonly skipped: number
  readonly baseTree: string
  readonly prefix: string
  readonly at: number
}

interface Review {
  readonly reviewId: string
  readonly patch: Buffer
  readonly at: number
}

const NO_ANSWER_WHY = 'The sandbox did not answer. Check that it is running and online, then try again.'

function sayStatus(answer: RemoteMachineAnswer, fallback: string): string {
  if (answer.status === 0) return NO_ANSWER_WHY
  if (answer.status === 404 && !('body' in answer && answer.body && typeof answer.body === 'object' && 'why' in answer.body)) return 'That device does not take shares (it is not a sandbox, or its Cookrew is older).'
  return whyOfAnswer('body' in answer ? answer.body : null, fallback)
}

function optionsOf(raw: unknown): { task: string | null; replace: boolean } {
  const row = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const task = typeof row.task === 'string' && row.task.trim() !== '' ? row.task.trim().slice(0, SANDBOX_TASK_MAX) : null
  return { task, replace: row.replace === true }
}

export function createShareSender(deps: ShareSenderDeps): ShareSender {
  const build = deps.build ?? buildShareArchive
  const applyPatch = deps.apply ?? applySharePatch
  const mint = deps.mintId ?? mintShareId
  let busy: ReadonlySet<string> = new Set()
  let pending: ReadonlyMap<string, Sent> = new Map()
  let reviews: ReadonlyMap<string, Review> = new Map()
  const keyOf = (workspaceId: string, deviceId: string): string => `${workspaceId}\n${deviceId.toLowerCase()}`
  const recordOf = (workspaceId: string, deviceId: string): ShareRecord | undefined => deps.records.list().find((one) => sameShare(one, { workspaceId, deviceId }))

  async function upload(deviceId: string, slug: string, bytes: Buffer, meta: Omit<Sent, 'shareId' | 'slug' | 'parts' | 'size' | 'sha256' | 'at'>): Promise<Sent | string> {
    const shareId = mint()
    const parts = Math.ceil(bytes.length / SHARE_PART_BYTES)
    for (let index = 0; index < parts; index += 1) {
      const data = bytes.subarray(index * SHARE_PART_BYTES, (index + 1) * SHARE_PART_BYTES).toString('base64')
      const answer = await deps.call(deviceId, 'POST', `api/share/${shareId}/part`, { index, data })
      if (answer.status !== 200) return sayStatus(answer, 'The sandbox would not take the files.')
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    return { shareId, slug, parts, size: bytes.length, sha256, ...meta, at: deps.now() }
  }

  async function finish(workspace: { id: string; name: string }, deviceId: string, sent: Sent, task: string | null, replace: boolean): Promise<ShareStartAnswer | 'gone'> {
    const body = { parts: sent.parts, size: sent.size, sha256: sent.sha256, name: workspace.name.slice(0, 60), slug: sent.slug, ...(task ? { task } : {}), ...(replace ? { replace: true } : {}) }
    const answer = await deps.call(deviceId, 'POST', `api/share/${sent.shareId}/done`, body)
    const key = keyOf(workspace.id, deviceId)
    if (answer.status === 410) return 'gone'
    if (answer.status === 409) {
      pending = new Map([...pending, [key, sent]])
      return { ok: false, exists: true, why: sayStatus(answer, 'This workspace is in the sandbox already. Replace it?') }
    }
    pending = new Map([...pending].filter(([one]) => one !== key))
    const done = answer.status === 201 && 'body' in answer ? parseShareDone(answer.body) : null
    if (done === null) return { ok: false, why: answer.status === 201 ? 'The sandbox’s answer could not be read.' : sayStatus(answer, 'The sandbox could not take the workspace.') }
    deps.records.put({ workspaceId: workspace.id, deviceId, slug: sent.slug, dir: done.dir, baseTree: sent.baseTree, prefix: sent.prefix, sharedAt: deps.now(), appliedAt: null })
    return { ok: true, dir: done.dir, workspaceId: done.workspaceId, cardId: done.cardId, files: sent.files, skipped: sent.skipped }
  }

  async function share(workspace: { id: string; name: string; dir: string }, deviceId: string, task: string | null, replace: boolean): Promise<ShareStartAnswer> {
    const key = keyOf(workspace.id, deviceId)
    const held = pending.get(key)
    if (replace && held && deps.now() - held.at < PENDING_MS) {
      const again = await finish(workspace, deviceId, held, task, true)
      if (again !== 'gone') return again
    }
    const built = await build(workspace.dir)
    if (!built.ok) return built
    const { archive } = built
    const sent = await upload(deviceId, shareSlug(workspace.name, workspace.id), archive.bytes, { files: archive.files, skipped: archive.skipped.length, baseTree: archive.baseTree, prefix: archive.prefix })
    if (typeof sent === 'string') return { ok: false, why: sent }
    const done = await finish(workspace, deviceId, sent, task, replace)
    return done === 'gone' ? { ok: false, why: 'The sandbox lost the files before they were whole. Share again.' } : done
  }

  return {
    async start(workspaceId, deviceId, options) {
      if (typeof workspaceId !== 'string' || !WS_ID.test(workspaceId) || typeof deviceId !== 'string' || !DEVICE_ID.test(deviceId)) return { ok: false, why: 'That is not a workspace and a sandbox device.' }
      const workspace = deps.workspace(workspaceId)
      if (workspace === null) return { ok: false, why: 'That workspace is gone.' }
      const key = keyOf(workspaceId, deviceId)
      if (busy.has(key)) return { ok: false, why: 'This workspace is being shared into that sandbox already.' }
      busy = new Set([...busy, key])
      try {
        const { task, replace } = optionsOf(options)
        return await share(workspace, deviceId, task, replace)
      } catch (error) {
        console.error('[cookrew] share: could not share into the sandbox:', error instanceof Error ? error.message : 'unknown')
        return { ok: false, why: 'The share failed. Try again.' }
      } finally {
        busy = new Set([...busy].filter((one) => one !== key))
      }
    },

    async review(workspaceId, deviceId) {
      if (typeof workspaceId !== 'string' || typeof deviceId !== 'string' || !DEVICE_ID.test(deviceId)) return { ok: false, why: 'That is not a workspace and a sandbox device.' }
      const workspace = deps.workspace(workspaceId)
      const record = recordOf(workspaceId, deviceId)
      if (!workspace || !record) return { ok: false, why: 'This workspace was not shared into that sandbox from this computer.' }
      const answer = await deps.call(deviceId, 'GET', `api/share/${record.slug}/patch`)
      if (answer.status !== 200) return { ok: false, why: sayStatus(answer, 'The sandbox could not say what it changed.') }
      const wire = 'body' in answer ? parseSharePatchWire(answer.body) : null
      if (wire === null) return { ok: false, why: 'The sandbox’s answer could not be read.' }
      const patch = Buffer.from(wire.patch, wire.encoding === 'base64' ? 'base64' : 'utf8')
      if (patch.length === 0) return { ok: false, empty: true, why: 'The sandbox has no changes to bring back.' }
      const checked = await inspectPatch(patch)
      if (!checked.ok) return { ok: false, why: checked.why }
      const place = await repoPlace(workspace.dir)
      const now = place ? await workingTree(workspace.dir, place) : null
      const reviewId = mint()
      reviews = new Map([...reviews, [keyOf(workspaceId, deviceId), { reviewId, patch, at: deps.now() }]])
      const text = patch.subarray(0, SHARE_REVIEW_TEXT_MAX).toString('utf8')
      return { ok: true, reviewId, files: checked.files, text, cut: patch.length > SHARE_REVIEW_TEXT_MAX, baseChanged: now !== record.baseTree || place?.prefix !== record.prefix }
    },

    async apply(workspaceId, deviceId, reviewId) {
      if (typeof workspaceId !== 'string' || typeof deviceId !== 'string') return { ok: false, why: 'That is not a workspace and a sandbox device.' }
      const key = keyOf(workspaceId, deviceId)
      const review = reviews.get(key)
      const workspace = deps.workspace(workspaceId)
      const record = recordOf(workspaceId, deviceId)
      if (!review || review.reviewId !== reviewId || deps.now() - review.at > REVIEW_MS) return { ok: false, why: 'That review is gone. Look at the changes again, then apply.' }
      if (!workspace || !record) return { ok: false, why: 'This workspace was not shared into that sandbox from this computer.' }
      const result = await applyPatch({ dir: workspace.dir, baseTree: record.baseTree, prefix: record.prefix, patch: review.patch })
      if (result.ok) {
        reviews = new Map([...reviews].filter(([one]) => one !== key))
        deps.records.put({ ...record, appliedAt: deps.now() })
      }
      return result
    },

    list(workspaceId) {
      if (typeof workspaceId !== 'string') return []
      return deps.records
        .list()
        .filter((one) => one.workspaceId === workspaceId)
        .map((one) => ({ deviceId: one.deviceId, slug: one.slug, dir: one.dir, sharedAt: one.sharedAt, appliedAt: one.appliedAt }))
    }
  }
}
