import type { FleetAgent, FleetAttachment, FleetSnapshot, FleetWorkspace } from '../../shared/fleet'

/**
 * A FLEET IN TWO PARTS, FOR A VIEWER THAT HAS NONE YET.
 *
 * A viewer can ask for no agent's turns before it has the fleet, and an event of a stream is read when
 * all of it is there. On a machine with 257 agents, 247 of them offline, that event was 87 KB on the
 * line: 4 s of a slow one before the first page was asked for (measured 2026-12-27). A viewer that asks
 * for `parts=1` gets every agent, in order, in a first event of 25 KB, in which an agent that is offline
 * and whose last reply was read comes without its artifacts and words, and no workspace has its loose
 * artifacts. The next event, sent at once after it, is what was left out, in the same order. The app puts
 * the two together (native/app/fleet_parts.go) and has the fleet a viewer without `parts` is sent.
 */

/** What a resting agent's row leaves for the second part. All of these may be absent or null in a row. */
const LEFT = ['attachments', 'said', 'reply', 'task', 'status'] as const
type Left = Partial<Pick<FleetAgent, (typeof LEFT)[number]>>

export interface FleetRest {
  /** One a workspace, in the snapshot's order. */
  workspaces: { loose: FleetAttachment[]; agents: Left[] }[]
}

/** Under this many characters left out, two parts save no time: the fleet goes whole. */
export const PARTS_LEAST_CHARS = 16_000

/** Offline, its machine has read its ledger, and nothing in it waits for its person (slip_told.go · slipTold). */
const resting = (agent: FleetAgent): boolean =>
  agent.phase === 'offline' && agent.lastReply !== undefined && (agent.lastReply.seen === true || agent.lastReply.endedAt === undefined)

function leftOf(agent: FleetAgent): Left {
  if (!resting(agent)) return {}
  const said = LEFT.filter((key) => {
    const value = agent[key]
    return Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null
  })
  return Object.fromEntries(said.map((key) => [key, agent[key]])) as Left
}

function without(agent: FleetAgent, left: Left): FleetAgent {
  if (Object.keys(left).length === 0) return agent
  return Object.fromEntries(Object.entries(agent).filter(([key]) => !(key in left))) as unknown as FleetAgent
}

/** The snapshot's two parts, or null when it is as well sent whole. */
export function fleetParts(snapshot: FleetSnapshot): { first: FleetSnapshot; rest: FleetRest } | null {
  const rest = { workspaces: snapshot.workspaces.map((ws) => ({ loose: ws.loose, agents: ws.agents.map(leftOf) })) }
  if (JSON.stringify(rest).length < PARTS_LEAST_CHARS) return null
  const workspaces: FleetWorkspace[] = snapshot.workspaces.map((ws, at) => ({
    ...ws,
    loose: [],
    agents: ws.agents.map((agent, i) => without(agent, rest.workspaces[at].agents[i]))
  }))
  return { first: { ...snapshot, workspaces }, rest }
}
