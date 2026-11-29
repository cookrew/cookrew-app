/**
 * AN AGENT'S SUBAGENTS: the Task/Agent tool's children of a Claude session.
 *
 * Claude writes one pair per subagent under <session>/subagents/:
 * agent-<id>.meta.json (agentType, description, requestShape, and
 * `finished: true` once it has returned) and agent-<id>.jsonl, its own
 * transcript (isSidechain records, the main transcript's shape). The main
 * process reads them (src/main/subagents.ts) and pushes one list per card;
 * everything here is pure so the renderer and the phone share the rules.
 */

export type SubagentState = 'running' | 'done' | 'failed'

export interface SubagentInfo {
  /** Claude's agent id, the `<id>` of agent-<id>.jsonl. */
  readonly id: string
  /** agentType: 'Explore', 'tdd-guide', 'general-purpose', … */
  readonly type: string
  /** The one-line description its parent gave it. */
  readonly description: string
  /** Launched with run_in_background: its parent's turn ends while it runs. */
  readonly background: boolean
  readonly state: SubagentState
  /** Its first record's time, ms since the epoch. */
  readonly startedAt: number
  /** Its last record's time. */
  readonly lastAt: number
  /** The context its newest reply used, as Claude's own agents list counts it. */
  readonly tokens: number
  /** Its newest action in one line: a tool and its target, or the start of a reply. */
  readonly latest: string
  /**
   * Set when this child is a WORKFLOW RUN (Claude's Workflow tool, e.g.
   * /deep-research) rather than one subagent: its id is the run id, its type
   * the workflow's name, and its agents are listed here by phase.
   */
  readonly workflow?: WorkflowInfo
}

export interface WorkflowAgentInfo {
  /** Claude's agent id; its transcript is workflows/<runId>/agent-<id>.jsonl. */
  readonly id: string
  /** The label the script gave it: 'scope', 'fetch:alma.now', 'verify:plugin-row'. */
  readonly label: string
  readonly phase: string
  readonly state: SubagentState
  readonly tokens: number
  readonly latest: string
}

export interface WorkflowInfo {
  /** The phases the script declares, in order (may be empty). */
  readonly phases: readonly string[]
  /** The phase its newest agent belongs to. */
  readonly phase: string | null
  readonly agents: readonly WorkflowAgentInfo[]
}

/** A workflow agent's id inside a stream id: <runId>~<agentId>. */
export const WORKFLOW_AGENT_SEP = '~'

export const workflowAgentRef = (runId: string, agentId: string): string => `${runId}${WORKFLOW_AGENT_SEP}${agentId}`

/** The synthetic stream id that opens a subagent's transcript in the chat view. */
export const SUBAGENT_STREAM_SEP = '/sub/'

export const subagentStreamId = (terminalId: string, agentId: string): string => `${terminalId}${SUBAGENT_STREAM_SEP}${agentId}`

export function parseSubagentStreamId(streamId: string): { terminalId: string; agentId: string } | null {
  const at = streamId.lastIndexOf(SUBAGENT_STREAM_SEP)
  if (at <= 0) return null
  const agentId = streamId.slice(at + SUBAGENT_STREAM_SEP.length)
  return /^[A-Za-z0-9_-]+(~[A-Za-z0-9_-]+)?$/.test(agentId) ? { terminalId: streamId.slice(0, at), agentId } : null
}

export const runningCount = (subs: readonly { readonly state: SubagentState }[]): number =>
  subs.reduce((n, s) => (s.state === 'running' ? n + 1 : n), 0)

/** Two lists say the same thing: the push is skipped when nothing a reader sees has moved. */
export function sameSubagents(a: readonly SubagentInfo[], b: readonly SubagentInfo[]): boolean {
  return (
    a.length === b.length &&
    a.every((x, i) => {
      const y = b[i]
      return (
        x.id === y.id &&
        x.state === y.state &&
        x.tokens === y.tokens &&
        x.latest === y.latest &&
        x.lastAt === y.lastAt &&
        x.startedAt === y.startedAt &&
        x.type === y.type &&
        x.description === y.description &&
        JSON.stringify(x.workflow ?? null) === JSON.stringify(y.workflow ?? null)
      )
    })
  )
}
