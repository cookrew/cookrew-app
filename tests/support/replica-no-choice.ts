import { REPLICA_NO_CHOICE } from '../../src/shared/replica-sanitize'

/**
 * How many `selected` flags in sanitized replica JSON belong to a REAL option:
 * every `selected` key (plain, or escaped inside a JSON string) minus the copy's
 * own no-choice options (shared/replica-sanitize.ts · REPLICA_NO_CHOICE).
 */
export function realChoices(json: string): number {
  const flags = json.match(/\\?"selected\\?":/g)?.length ?? 0
  const placeholders = json.split(REPLICA_NO_CHOICE).length - 1
  return flags - placeholders
}
