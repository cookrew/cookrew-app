// THE PHONE'S LOOSE WORDS (owner 2026-12-18: 「统一desktop和mobile都为：发送消息到active看板」).
// The desktop reaches the pile by IPC (loose:*); a phone, through the Mac's API, by these:
//
//   GET    /api/loose?workspace=<id>             { loose, taken }
//   POST   /api/loose        { workspace, text, who }   the word, as kept
//   DELETE /api/loose/<id>?workspace=<id>
//   POST   /api/loose/take   { terminalId, words, who } { take, dispatchId, queued }
//
// Writes pass the API's pairing gate before they reach here (mobile-api.ts); a read
// is gated as the inbox's is: it carries what people said.

import type http from 'node:http'
import type { LooseDoor } from './loose-words'
import { readJson, respondJson } from './mobile-http'
import { RELAY_BODY_MAX } from '../shared/attachment-limit'

/**
 * What one of these requests may carry: what every door carries (the relay's own cap). It was
 * 64 KB while the owner's window sent the same words by a channel that took any length, so a
 * long prompt went from the desktop and was refused, as "Body too large", from a phone.
 */
const BODY_MAX = RELAY_BODY_MAX

export async function handleLooseRoute(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  method: string,
  path: string,
  url: URL,
  door: LooseDoor | null,
  canRead: boolean
): Promise<void> {
  if (!door) {
    respondJson(response, 503, { error: 'This desktop keeps no loose words' })
    return
  }
  const workspace = url.searchParams.get('workspace') ?? undefined
  try {
    if (method === 'GET' && path === '/api/loose') {
      if (!canRead) {
        respondJson(response, 401, { error: 'Unauthorized — loose words require a pairing token.' })
        return
      }
      respondJson(response, 200, door.list(workspace))
      return
    }
    if (method === 'POST' && path === '/api/loose') {
      const body = await readJson<{ workspace?: unknown; text?: unknown; who?: unknown }>(request, BODY_MAX)
      respondJson(response, 200, door.add(body.workspace ?? workspace, body.text, body.who))
      return
    }
    if (method === 'POST' && path === '/api/loose/take') {
      const body = await readJson<{ terminalId?: unknown; words?: unknown; who?: unknown }>(request, BODY_MAX)
      respondJson(response, 200, await door.take(body.terminalId, body.words, body.who))
      return
    }
    const drop = /^\/api\/loose\/(\d+)$/.exec(path)
    if (method === 'DELETE' && drop) {
      door.drop(workspace, Number(drop[1]))
      respondJson(response, 200, { ok: true })
      return
    }
    respondJson(response, 404, { error: 'No such loose words route' })
  } catch (error) {
    respondJson(response, 409, { error: error instanceof Error ? error.message : String(error) })
  }
}
