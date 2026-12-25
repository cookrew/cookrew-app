// How the status feed (herdr-agent-status.ts) asks the herdr server Cookrew runs.

import type { StatusAsk } from './herdr-agent-status'
import { createDefaultAsyncRunner } from './herdr-host-multiplexer'
import { sanitizeAgentEnv } from './multiplexer'

/**
 * The backend's two ways to ask (the server's socket, else the CLI) on a line
 * of the feed's own, so its beat never waits its turn behind the backend's
 * questions. Each answer says whether it cost a child process: the feed keeps
 * its short beat for the ones that did not.
 */
export function createStatusAsk(session: string, configPath: string): StatusAsk {
  const env = sanitizeAgentEnv({ ...process.env, HERDR_SESSION: session, HERDR_CONFIG_PATH: configPath })
  // Counted, not marked on the call: the feed asks one question at a time.
  let children = 0
  const run = createDefaultAsyncRunner(session, env, () => {
    children += 1
  })
  return async (args, timeoutMs) => {
    const before = children
    const text = await run(args, timeoutMs)
    return { text, cheap: children === before }
  }
}
