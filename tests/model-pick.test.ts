// ONE MODEL LIST (owner 2026-11-04): the live chip's MDL and RTE rows were one
// fact twice, and the new agent's chip had no route at all. Both read this.

import { describe, expect, it } from 'vitest'
import { keptEffort, parseModelPick } from '../src/shared/model-pick'

describe('a pick', () => {
  it('is a gateway id, direct with an alias, or an older bare alias', () => {
    expect(parseModelPick('claude/claude-opus-5-5')).toEqual({ route: 'claude/claude-opus-5-5' })
    expect(parseModelPick('direct:sonnet')).toEqual({ route: 'direct', alias: 'sonnet' })
    expect(parseModelPick('haiku')).toEqual({ alias: 'haiku' })
  })

  it('refuses anything a list would not offer', () => {
    for (const bad of ['direct:gpt', 'claude/opus; rm -rf', 'opus-ish', '', 'direct:']) expect(parseModelPick(bad)).toBeNull()
  })

})

describe('effort, across a model change', () => {
  it('keeps the effort where the new model takes it, else lets it go', () => {
    expect(keptEffort('high', ['low', 'high'])).toBe('high')
    expect(keptEffort('max', ['low', 'high'])).toBeNull()
    expect(keptEffort(null, ['low'])).toBeNull()
  })
})
