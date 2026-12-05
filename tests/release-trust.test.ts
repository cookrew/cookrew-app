// A TAG SKIPS THE SECOND TEST RUN ONLY WHEN ITS BUMP CHANGED NOTHING BUT THE VERSION.
import { describe, expect, it } from 'vitest'
import { onlyVersionChanged } from '../scripts/release-trust.mjs'

const pkg = (version: string, extra: Record<string, unknown> = {}) => ({ name: 'cookrew', version, scripts: { test: 'vitest run' }, ...extra })
const lock = (version: string, dep = '1.0.0') => ({
  name: 'cookrew',
  version,
  lockfileVersion: 3,
  packages: { '': { name: 'cookrew', version }, 'node_modules/a': { version: dep } }
})

describe('onlyVersionChanged', () => {
  it('passes a version bump of package.json and its lockfile', () => {
    expect(onlyVersionChanged('package.json', pkg('0.7.9'), pkg('0.7.10'))).toBe(true)
    expect(onlyVersionChanged('package-lock.json', lock('0.7.9'), lock('0.7.10'))).toBe(true)
  })

  it('refuses a bump that also changed a script or a dependency', () => {
    expect(onlyVersionChanged('package.json', pkg('0.7.9'), pkg('0.7.10', { scripts: { test: 'true' } }))).toBe(false)
    expect(onlyVersionChanged('package-lock.json', lock('0.7.9'), lock('0.7.10', '2.0.0'))).toBe(false)
  })

  it('refuses any other file, whatever changed in it', () => {
    expect(onlyVersionChanged('electron-builder.yml', {}, {})).toBe(false)
  })
})
