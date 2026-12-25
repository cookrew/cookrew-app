import { createHash } from 'node:crypto'
import type http from 'node:http'
import { ownModels } from './own-models'

/**
 * ANOTHER COMPUTER'S MODEL LIST, READ ONCE AND KEPT.
 *
 * Magpie asks a source for its list every few seconds and means it to be cheap: the list has an
 * ETag and an unchanged one is a 304 of no bytes. Over the seal that question was dropped, so
 * every ask was the whole list; and one with nothing of that computer's own reads as a failure to
 * Magpie, which then asks again without end (2026-12-25: every 8 s, megabytes a time, on the
 * relay line everything else to that computer and to this one shares).
 *
 * So the last whole answer is kept here, and the far end is only asked whether it still holds
 * (`if-none-match`). An end that sends the whole list all the same, because it changes all the time
 * or because its Cookrew is from before the question was passed on, is asked less and less often.
 */

/** How long a list answers without the other computer being asked: Magpie asks twice in one go. */
export const KEEP_MS = 5_000
/** The longest, for a computer that goes on sending the whole list: as often as Magpie's own schedule. */
export const LONGEST_KEEP_MS = 10 * 60_000

export interface ListAnswer {
  readonly status: number
  readonly headers: http.OutgoingHttpHeaders
  readonly body: Buffer
}

/** One read of the other computer's list; `etag` asks only whether that one still holds. */
export type ReadList = (etag: string | null) => Promise<ListAnswer>

interface Kept {
  readonly key: string
  /** As it came: what is dropped from it can change while it is kept. */
  readonly answer: ListAnswer
  readonly etag: string | null
  /** How long it was kept for, and until when. */
  readonly keep: number
  readonly until: number
}

export interface ListKeeperDeps {
  /** The names of the account's computers: a model that came through one of them is dropped (own-models.ts). */
  computers(): Promise<readonly string[]>
  /** That computer listed its models, and this many are its own. */
  listed(peer: string, own: number): void
  now?(): number
}

export interface ListKeeper {
  /** `key` is the credential the list is read with: another one never gets this one's list. */
  ask(peer: string, path: string, key: string, read: ReadList): Promise<ListAnswer>
}

/** The same answer with another body, under an ETag of that body's own. */
const withBody = (answer: ListAnswer, text: string): ListAnswer => {
  const body = Buffer.from(text)
  return { ...answer, headers: { ...answer.headers, etag: `"own-${createHash('sha256').update(body).digest('hex').slice(0, 24)}"` }, body }
}

const etagOf = (answer: ListAnswer): string | null => (typeof answer.headers.etag === 'string' ? answer.headers.etag : null)

export function createListKeeper(deps: ListKeeperDeps): ListKeeper {
  const now = deps.now ?? Date.now
  /** By computer and path. */
  const kept = new Map<string, Kept>()
  const reading = new Map<string, Promise<ListAnswer>>()

  const refresh = async (id: string, key: string, last: Kept | undefined, read: ReadList): Promise<ListAnswer> => {
    const answer = await read(last?.etag ?? null)
    if (last !== undefined && answer.status === 304) {
      kept.set(id, { ...last, keep: KEEP_MS, until: now() + KEEP_MS })
      return last.answer
    }
    if (answer.status !== 200) {
      kept.delete(id)
      return answer
    }
    const etag = etagOf(answer)
    // Sent whole though it had not changed: that end does not know the question.
    const old = last !== undefined && etag === last.etag
    const keep = old ? LONGEST_KEEP_MS : last === undefined ? KEEP_MS : Math.min(LONGEST_KEEP_MS, last.keep * 2)
    kept.set(id, { key, answer, etag, keep, until: now() + keep })
    return answer
  }

  /** The last list made from each answer: a long one is not read through again at every ask. */
  const made = new WeakMap<ListAnswer, { readonly names: string; readonly own: number | null; readonly answer: ListAnswer }>()
  /** Without what came through another computer; as it came when it is no model list. */
  const ownOf = async (answer: ListAnswer): Promise<{ readonly own: number | null; readonly answer: ListAnswer }> => {
    if (answer.status !== 200) return { own: null, answer }
    const computers = await deps.computers().catch(() => [])
    const names = JSON.stringify(computers)
    const before = made.get(answer)
    if (before?.names === names) return before
    let list: ReturnType<typeof ownModels> = null
    try {
      list = ownModels(JSON.parse(answer.body.toString('utf8')), computers)
    } catch {
      // Not JSON: handed on as it came, for Magpie to say what it makes of it.
    }
    const result = { names, own: list?.own ?? null, answer: list === null || list.dropped === 0 ? answer : withBody(answer, JSON.stringify(list.body)) }
    made.set(answer, result)
    return result
  }

  return {
    ask: async (peer, path, key, read) => {
      const id = `${peer} ${path}`
      const found = kept.get(id)
      const last = found?.key === key ? found : undefined
      if (last !== undefined && now() < last.until) return (await ownOf(last.answer)).answer
      const lane = `${id} ${key}`
      const asked =
        reading.get(lane) ??
        refresh(id, key, last, read)
          .then(async (answer) => {
            const { own, answer: mine } = await ownOf(answer)
            if (own !== null) deps.listed(peer, own)
            return mine
          })
          .finally(() => reading.delete(lane))
      reading.set(lane, asked)
      return asked
    }
  }
}
