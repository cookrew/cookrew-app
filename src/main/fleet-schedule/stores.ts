import { existsSync, readFileSync } from 'node:fs'
import { writeFileAtomic } from '../atomic-file'
import { DEFAULT_POLICY, parsePolicy, type SchedulePolicy } from '../../shared/fleet-schedule'

/**
 * WHAT THE POOL KEEPS ON THIS MACHINE (shared/fleet-schedule.ts): the owner's policy, and the agents
 * this machine placed on other machines. Both in the Cookrew home, 0600, written whole.
 *
 * The policy is this machine's own: where ITS new agents go. Another machine of the account keeps
 * its own, so a laptop can send work out while a server keeps everything it is given.
 */

export const SCHEDULE_FILE = 'fleet-schedule.json'
export const PLACED_FILE = 'fleet-placed.json'
/** Placed agents remembered: the newest. An agent past this is still reached by its name on its machine. */
export const PLACED_MAX = 200

export interface PolicyStore {
  /** The saved policy; the default when there is none or it cannot be read. */
  read(): SchedulePolicy
  write(policy: SchedulePolicy): void
}

function readJson(file: string): unknown {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as unknown) : null
  } catch {
    return null
  }
}

export function createPolicyStore(file: string): PolicyStore {
  return {
    read: () => {
      const raw = readJson(file)
      return raw === null ? DEFAULT_POLICY : parsePolicy(raw)
    },
    write: (policy) => writeFileAtomic(file, `${JSON.stringify(parsePolicy(policy), null, 2)}\n`)
  }
}

/** An agent this machine made on another machine of the account. */
export interface PlacedAgent {
  /** Its card id there: what it is asked by, whatever it is renamed to. */
  readonly agentId: string
  readonly machineId: string
  readonly machineName: string
  /** The name its recruiter was told: that machine may have named it better since. */
  readonly name: string
  /** The card here that recruited it; null for a plain shell. */
  readonly by: string | null
  readonly at: number
}

export interface PlacedStore {
  list(): readonly PlacedAgent[]
  add(agent: PlacedAgent): void
}

const AGENT_ID = /^[A-Za-z0-9_-]{1,128}$/
const MACHINE_ID = /^[0-9a-f-]{36}$/i

function parsePlaced(raw: unknown): PlacedAgent[] {
  const rows = typeof raw === 'object' && raw !== null && Array.isArray((raw as { agents?: unknown }).agents) ? (raw as { agents: unknown[] }).agents : []
  return rows.flatMap((row) => {
    if (typeof row !== 'object' || row === null) return []
    const { agentId, machineId, machineName, name, by, at } = row as Record<string, unknown>
    if (typeof agentId !== 'string' || !AGENT_ID.test(agentId) || typeof machineId !== 'string' || !MACHINE_ID.test(machineId)) return []
    if (typeof machineName !== 'string' || typeof name !== 'string' || typeof at !== 'number') return []
    return [{ agentId, machineId: machineId.toLowerCase(), machineName: machineName.slice(0, 140), name: name.slice(0, 140), by: typeof by === 'string' ? by : null, at }]
  })
}

export function createPlacedStore(file: string): PlacedStore {
  const list = (): PlacedAgent[] => parsePlaced(readJson(file))
  return {
    list,
    add: (agent) => {
      const kept = [...list().filter((one) => !(one.agentId === agent.agentId && one.machineId === agent.machineId)), agent].slice(-PLACED_MAX)
      writeFileAtomic(file, `${JSON.stringify({ v: 1, agents: kept }, null, 2)}\n`)
    }
  }
}
