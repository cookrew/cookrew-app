// WHAT EACH HARNESS'S LAUNCH LINE GAINS AT SPAWN (harness-integration-contract
// rule 9): the per-process arguments Cookrew adds to the line a card boots,
// after resume and routing are decided. One entry per HarnessId, none hidden
// behind a name test in spawnTracked. Everything added here is rebuilt at
// every spawn, so each harness's stripSessionFlags removes it from a copy.

import type { HarnessId } from '../shared/harness-catalog'
import { agySessionLine } from './agy-bind'
import { codexInlineLine } from './codex-inline'
import { devinSessionLine } from './devin-bind'
import { harnessFor } from './harness'
import { withBoardPrompt, withClaudeRole } from './todo-board'

export interface LaunchContext {
  cwd: string
  terminalId: string
  /** The route's session settings (route-env.ts RouteEnv.settings), for a harness that reads them from its line. */
  settings?: Readonly<Record<string, unknown>>
  /** The TODO board's instructions (todo-board.ts), for a harness that takes a system prompt on its line. */
  boardPrompt?: string
  /**
   * The role a card was recruited with, in its session copy (role-service.ts ·
   * launchFor): the system prompt file (role + board), the folder Claude loads
   * as a plugin, and the one-line pointer to the role for a harness that only
   * takes text. Paths only: the role's text never rides the line.
   */
  role?: { systemFile: string; pluginDir: string; pointer: string }
}

type LaunchLine = (line: string, card: LaunchContext) => string

const AS_IS: LaunchLine = (line) => line

export const LAUNCH_LINE: Readonly<Record<HarnessId, LaunchLine>> = {
  // The TODO board's instructions as an appended system prompt (todo-board.ts);
  // a recruited role's as a file in its session copy, its skills as a plugin.
  claude: (line, card) =>
    card.role ? withClaudeRole(line, card.role) : card.boardPrompt ? withBoardPrompt('claude', line, card.boardPrompt) : line,
  // Inline, never on its own alternate screen (codex-inline.ts); the board's
  // instructions as developer_instructions, after a one-line pointer to a
  // recruited role's file. Codex's own skill folders are global and unused:
  // the role file names its skills by their path in the session copy.
  codex: (line, card) => {
    const inline = codexInlineLine(line)
    const prompt = [card.role?.pointer, card.boardPrompt].filter(Boolean).join('\n\n')
    return prompt ? withBoardPrompt('codex', inline, prompt) : inline
  },
  opencode: AS_IS,
  pi: AS_IS,
  // The card's folder trusted and inline rendering, for this session only,
  // with the route's custom model when the card is routed (agy-bind.ts).
  agy: (line, card) => agySessionLine(line, card.cwd, card.settings),
  // Its own config (files store, no Claude hooks), in-process, folder trust skipped (devin-bind.ts).
  devin: (line, card) => devinSessionLine(line, card.terminalId),
  // The host takes its card from COOKREW_TERMINAL_ID and the folder from the pane.
  dsh: AS_IS,
  alma: AS_IS
}

/** The line a card's process is started with, given the line resume and routing produced. */
export function harnessLaunchLine(line: string, card: LaunchContext): string {
  const harness = harnessFor(line)
  return harness ? LAUNCH_LINE[harness.id](line, card) : line
}
