/**
 * The state root (src/main/cookrew-home.ts): `~/.cookrew`, or COOKREW_HOME when the
 * instance that launched the daemon is not the app in use (the side copy sets its own).
 */
import { homedir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { cookrewHome } from '../src/main/cookrew-home'

describe('the state root', () => {
  it('is ~/.cookrew when nothing says otherwise — every build before COOKREW_HOME had it there', () => {
    expect(cookrewHome({})).toBe(path.join(homedir(), '.cookrew'))
  })

  it('is COOKREW_HOME when one is given, resolved', () => {
    expect(cookrewHome({ COOKREW_HOME: '/tmp/side/cookrew' })).toBe('/tmp/side/cookrew')
    expect(cookrewHome({ COOKREW_HOME: '/tmp/side/../side/cookrew' })).toBe('/tmp/side/cookrew')
  })

  it('ignores an empty one rather than resolving it to the working directory', () => {
    expect(cookrewHome({ COOKREW_HOME: '' })).toBe(path.join(homedir(), '.cookrew'))
  })
})
