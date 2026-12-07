import type { Swarm, SwarmView } from './swarm.mjs'
export function swarmRules(options: { table: string; url: string; api: string | null; card: string; state: Swarm; hosted?: boolean; now?: number }): string
export function swarmRulesFromView(options: { table: string; url: string; api: string | null; card: string; view: SwarmView; hosted?: boolean }): string
