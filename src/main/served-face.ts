// DEPRECATED (owner, 2026-12-05): there are no served agents and nothing in use
// spawns one. This module stays only until the served code is removed; do not
// build on it. Name-reach (ask-reach.ts) no longer treats served callers apart.
import type { TeamSnapshot } from './teams'
import { HARNESSES_MAX } from '../shared/served-face-shape'

/**
 * The HARNESS NAMES behind a door: each terminal's preset, distinct, in
 * roster order. Names of products, never names of agents — the roster is the
 * owner's business. The empty preset is a bare shell and says nothing; a
 * 'Remote' card is someone else's team mirrored here, and its harness is
 * theirs to declare.
 */
export function harnessesOf(snapshot: TeamSnapshot): readonly string[] {
  const seen = new Set<string>()
  const names: string[] = []
  for (const node of snapshot.nodes) {
    if (node.kind !== 'terminal') continue
    const preset = node.preset
    if (preset.length === 0 || preset === 'Remote' || seen.has(preset)) continue
    seen.add(preset)
    names.push(preset)
  }
  return names.slice(0, HARNESSES_MAX)
}
