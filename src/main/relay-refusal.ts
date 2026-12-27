import { boundedJson } from '../shared/bounded-read'
import { RELAY_UNAUTHENTICATED } from '../shared/machine-relay'

/** The most a 401 says: one sentence. */
const REFUSAL_MAX = 64 * 1024

/**
 * Is this 401 the relay's, about the account's own session? A machine's own is a sentence about its key.
 * Read from a copy: whoever gets the answer still gets all of it.
 */
export async function refusedSession(answer: Response): Promise<boolean> {
  if (answer.status !== 401) return false
  const said = (await boundedJson(answer.clone(), REFUSAL_MAX)) as { error?: unknown } | null
  return said?.error === RELAY_UNAUTHENTICATED
}
