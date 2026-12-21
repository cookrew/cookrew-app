// WHERE AN ARTIFACT CAME FROM (main/artifact-host.ts · artifactFrom): an outside harness or a room member's
// agent marks it foreign, and it stays so; the owner's own agents leave it as it is.
import { describe, expect, it } from 'vitest'
import { artifactFrom } from '../src/main/artifact-host'

describe('artifactFrom', () => {
  it('marks a remote connection and a member-made agent, and nobody else', () => {
    expect(artifactFrom({ via: 'remote' })).toBe('remote')
    expect(artifactFrom({ via: 'local', madeBy: 'mira' })).toBe('member')
    expect(artifactFrom({ via: 'local', madeBy: null })).toBeUndefined()
    expect(artifactFrom({})).toBeUndefined()
  })

  it('keeps a foreign mark when the owner\'s own agent publishes the next version', () => {
    expect(artifactFrom({ via: 'local' }, 'remote')).toBe('remote')
    expect(artifactFrom({ via: 'remote' }, 'member')).toBe('member')
  })
})
