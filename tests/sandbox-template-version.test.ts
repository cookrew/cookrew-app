import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CLOUD_BOOT_TEMPLATE_VERSION, TEMPLATE_VERSION_FILE } from '../src/shared/sandbox'

/**
 * THE TEMPLATE SAYS ITS VERSION (security review M7): build.mjs writes
 * TEMPLATE_VERSION_FILE, at least the version cloud boot needs, so a host can
 * refuse to run an order in a template whose Cookrew does not know cloud boot.
 */

describe('sandbox/template/build.mjs', () => {
  const build = readFileSync('sandbox/template/build.mjs', 'utf8')

  it('writes its version, one that runs cloud boot, where the host reads it', () => {
    const version = Number(build.match(/export const TEMPLATE_VERSION = (\d+)/)?.[1])
    expect(version).toBeGreaterThanOrEqual(CLOUD_BOOT_TEMPLATE_VERSION)
    expect(build).toContain(`'${TEMPLATE_VERSION_FILE}'`)
  })
})
