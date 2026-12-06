/** The sheet's rules for agents, as plain text (rules.mjs; served at /d/<doc>/agents.txt). */
export function agentRules(input: {
  doc: string
  url: string
  api: string | null
  card: string
  state: Record<string, unknown>
}): string
