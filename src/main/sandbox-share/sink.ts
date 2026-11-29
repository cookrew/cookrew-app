import path from 'node:path'
import { SANDBOX_NAME_MAX, SANDBOX_TASK_MAX } from '../../shared/sandbox'
import { isShareSlug } from '../../shared/sandbox-share'
import { buildSharePatch } from './patch-build'
import { extractSnapshot } from './snapshot'
import type { ShareUploads } from './uploads'

/**
 * A SANDBOX DEVICE TAKES A SHARED WORKSPACE (sandbox side, 2026-11-29): the
 * parts into `uploads`, then at `done` the archive whole and checked, unpacked
 * into a git snapshot under `root` (snapshot.ts), a workspace on that folder
 * made the way the boot makes one (index.ts · createWorkspace, which trusts
 * the folder for Claude), and a Claude Code card with the first task. Later,
 * the patch of what changed (patch-build.ts). Every body is read field by
 * field: nothing the request names goes anywhere unchecked.
 */

export interface ShareReply {
  readonly status: number
  readonly body: unknown
}

export interface ShareSinkDeps {
  readonly root: string
  readonly uploads: ShareUploads
  workspaces(): readonly { readonly id: string; readonly name: string; readonly dir: string }[]
  createWorkspace(name: string, dir: string): { readonly id: string }
  cards(workspaceId: string): readonly { readonly id: string; readonly name: string }[]
  createCard(input: { preset: string; name: string; cwd: string; prompt?: string }): { readonly id: string }
  /** A share landed with its card: the room follows it (room/room-target.ts). Its failure fails nothing. */
  onShared?(shared: { readonly cardId: string; readonly dir: string }): void
}

export interface ShareSink {
  part(shareId: string, body: unknown): ShareReply
  done(shareId: string, body: unknown): Promise<ShareReply>
  patch(slug: string): Promise<ShareReply>
}

export const SHARE_AGENT = { preset: 'Claude Code', name: 'Claude' } as const

const reply = (status: number, body: unknown): ShareReply => ({ status, body })
const refuse = (status: number, why: string): ShareReply => reply(status, { ok: false, why })
type Row = Record<string, unknown>
const rowOf = (body: unknown): Row => (typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Row) : {})

interface DoneAsk {
  readonly parts: number
  readonly size: number
  readonly sha256: string
  readonly name: string
  readonly slug: string
  readonly task: string | null
  readonly replace: boolean
}

function doneAsk(body: unknown): DoneAsk | null {
  const row = rowOf(body)
  const name = typeof row.name === 'string' ? row.name.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, SANDBOX_NAME_MAX) : ''
  if (typeof row.parts !== 'number' || typeof row.size !== 'number' || typeof row.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(row.sha256)) return null
  if (name === '' || !isShareSlug(row.slug)) return null
  const task = typeof row.task === 'string' && row.task.trim() !== '' ? row.task.trim().slice(0, SANDBOX_TASK_MAX) : null
  return { parts: row.parts, size: row.size, sha256: row.sha256, name, slug: row.slug, task, replace: row.replace === true }
}

export function createShareSink(deps: ShareSinkDeps): ShareSink {
  let busy: ReadonlySet<string> = new Set()

  /** The workspace on that folder, or a new one; a name taken by another folder gets a suffix. */
  function workspaceFor(name: string, dir: string): string {
    const found = deps.workspaces().find((one) => one.dir === dir)
    if (found) return found.id
    const names = [name, `${name} (shared)`, `${name} (${path.basename(dir)})`]
    let last: unknown = null
    for (const one of names) {
      try {
        return deps.createWorkspace(one, dir).id
      } catch (error) {
        last = error
      }
    }
    throw last instanceof Error ? last : new Error('the workspace could not be made')
  }

  function cardFor(workspaceId: string, dir: string, task: string | null, fresh: boolean): string | null {
    const known = deps.cards(workspaceId).find((card) => card.name === SHARE_AGENT.name)
    if (known && !task && !fresh) return known.id
    return deps.createCard({ ...SHARE_AGENT, cwd: dir, ...(task ? { prompt: task } : {}) }).id
  }

  async function take(shareId: string, ask: DoneAsk): Promise<ShareReply> {
    const whole = deps.uploads.whole(shareId, ask)
    if (!whole.ok) return refuse(whole.status, whole.why)
    const made = await extractSnapshot({ root: deps.root, slug: ask.slug, archive: whole.value, replace: ask.replace })
    // A question (409) keeps the parts: the owner's yes comes as this same done, with `replace`.
    if (!made.ok) {
      if (made.status !== 409) deps.uploads.drop(shareId)
      return made.status === 409 ? reply(409, { ok: false, exists: true, why: made.why }) : refuse(made.status, made.why)
    }
    deps.uploads.drop(shareId)
    const fresh = !deps.workspaces().some((one) => one.dir === made.dir)
    try {
      const workspaceId = workspaceFor(ask.name, made.dir)
      const cardId = cardFor(workspaceId, made.dir, ask.task, fresh)
      if (cardId !== null) {
        try {
          deps.onShared?.({ cardId, dir: made.dir })
        } catch (error) {
          console.error('[cookrew] share: the room could not follow the shared workspace:', error instanceof Error ? error.message : 'unknown')
        }
      }
      return reply(201, { ok: true, workspaceId, cardId, dir: made.dir, base: made.base })
    } catch (error) {
      console.error('[cookrew] share: the workspace or its card could not be made:', error instanceof Error ? error.message : 'unknown')
      return refuse(500, 'The files are in the sandbox, but its workspace or agent could not be made.')
    }
  }

  return {
    part(shareId, body) {
      const row = rowOf(body)
      const put = deps.uploads.put(shareId, row.index, row.data)
      return put.ok ? reply(200, { ok: true }) : refuse(put.status, put.why)
    },

    async done(shareId, body) {
      const ask = doneAsk(body)
      if (ask === null) return refuse(400, 'That share’s request could not be read.')
      if (busy.has(ask.slug)) return refuse(409, 'This workspace is being unpacked in the sandbox already.')
      busy = new Set([...busy, ask.slug])
      try {
        return await take(shareId, ask)
      } finally {
        busy = new Set([...busy].filter((one) => one !== ask.slug))
      }
    },

    async patch(slug) {
      if (!isShareSlug(slug)) return refuse(400, 'That is not a shared workspace’s name.')
      const built = await buildSharePatch(path.join(deps.root, slug))
      return built.ok ? reply(200, { ok: true, ...built.answer }) : refuse(built.status, built.why)
    }
  }
}
