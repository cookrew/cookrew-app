// Owner 12-07: "本质上是机器资源不够，把沙箱资源用起来". `npm run typecheck` (two tsc, 1.7-2.9 GB
// each) runs on the sandbox host when it is started on an agent's machine; CI, the host's own
// jobs and publish's local fallbacks run it here.
import { describe, expect, it } from 'vitest'
import { typecheckPlace } from '../scripts/typecheck.mjs'

describe('typecheckPlace', () => {
  const has = () => true
  it('goes to the sandbox host from an agent machine', () => {
    expect(typecheckPlace({}, { hasPublish: has })).toBe('remote')
  })
  it('stays here on CI, on the host itself, and when asked to', () => {
    expect(typecheckPlace({ CI: 'true' }, { hasPublish: has })).toBe('local')
    expect(typecheckPlace({ PUBLISH_REMOTE_JOB: '1' }, { hasPublish: has })).toBe('local')
    expect(typecheckPlace({ COOKREW_LOCAL_SUITE: '1' }, { hasPublish: has })).toBe('local')
  })
  it('stays here when there is nowhere to send it', () => {
    expect(typecheckPlace({}, { hasPublish: () => false })).toBe('local')
  })
})
