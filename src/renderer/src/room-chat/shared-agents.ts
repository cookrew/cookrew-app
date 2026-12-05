import type { CookrewApi } from '../api'
import type { SharedAgent } from '../zoom/shared-sandbox'

/**
 * THE AGENTS A MEMBER MAY SEE ON A ROOM'S SANDBOX (its cards list, through the
 * member's pass), for its frame at the devices stop: the desktop's
 * (use-devices-rooms.tsx) and the console's (console/console-shared-rooms.ts)
 * read them the one way. Null when they could not be read.
 */
export async function agentsOf(api: Pick<CookrewApi, 'chatCards'>, deviceId: string): Promise<readonly SharedAgent[] | null> {
  const answer = await api.chatCards?.(deviceId).catch(() => null)
  if (!answer?.ok) return null
  return answer.value.cards.flatMap((card) => (card.kind === 'agent' ? [{ id: card.id, name: card.name, status: card.status }] : []))
}
