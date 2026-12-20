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

/**
 * COOKREW GOES IN LAST (version manager, 2026-12-05): the image's layers are cached up
 * to the first step that changed, so with Cookrew copied early every release rebuilt
 * about ten. Read off the SDK's own description of the image, not the source text.
 */
describe('sandbox/template/build.mjs · deviceTemplate', () => {
  it('copies and unpacks Cookrew as its last two steps, as root, and nowhere before', async () => {
    const { deviceTemplate } = await import('../sandbox/template/build.mjs')
    const { Template } = await import('e2b')
    const { steps } = JSON.parse(await Template.toJSON(deviceTemplate('/nonexistent-ctx'), false)) as {
      steps: Array<{ type: string; args: string[] }>
    }
    const [copy, run] = steps.slice(-2)
    expect(copy.type).toBe('COPY')
    expect(copy.args.slice(0, 3)).toEqual(['cookrew.tgz', '/opt/', 'root'])
    expect(run.type).toBe('RUN')
    expect(run.args[1]).toBe('root')
    expect(run.args[0]).toContain('tar -xzf /opt/cookrew.tgz -C /opt/cookrew')
    expect(steps.slice(0, -2).some((step) => step.args.join(' ').includes('cookrew.tgz'))).toBe(false)
    // The SDK joins a step's commands with &&: a `; true` in them hides a failed unpack.
    expect(run.args[0]).not.toContain('; true')
    // The sandbox runs as its own user; only these two steps are root's.
    expect(steps.filter((step) => step.type === 'USER').at(-1)?.args).toEqual(['user'])
  })
})

/**
 * BROWSER CARDS NEED A CHROME (walked 2026-12-20): the template had none, and every
 * `cookrew browser …` in a sandbox answered nothing. It is installed where the app looks.
 */
describe('sandbox/template/build.mjs · Chrome', () => {
  it('installs a Chrome at a path the app probes, before Cookrew, and fails the build without it', async () => {
    const { CHROME_PATH, deviceTemplate } = await import('../sandbox/template/build.mjs')
    const { Template } = await import('e2b')
    const { steps } = JSON.parse(await Template.toJSON(deviceTemplate('/nonexistent-ctx'), false)) as {
      steps: Array<{ type: string; args: string[] }>
    }
    expect(readFileSync('src/main/headless-chrome.ts', 'utf8')).toContain(`'${CHROME_PATH}'`)
    const at = steps.findIndex((step) => step.type === 'RUN' && step.args[0].includes('google-chrome-stable_current_amd64.deb'))
    expect(at).toBeGreaterThan(-1)
    expect(at).toBeLessThan(steps.length - 2)
    expect(steps[at].args[0]).toContain(`test -x ${CHROME_PATH}`)
    expect(steps[at].args[0]).not.toContain('; true')
    expect(steps[at].args[1]).toBe('root')
  })
})

/**
 * THE TEMPLATE FOLLOWS THE RELEASES (2026-12-20): a host rebuilds it by itself, and a
 * release becomes the live template only after a test template of it passed the probe.
 */
describe('sandbox/host/template-follow.sh', () => {
  const follow = readFileSync('sandbox/host/template-follow.sh', 'utf8')

  it('builds and probes a test template before the live one, and probes that too', () => {
    const steps = ["build '--alias cookrew-device-test' test", 'probe cookrew-device-test test', "build '' live", 'probe cookrew-device live', 'template.version']
    const at = steps.map((step) => follow.lastIndexOf(step))
    expect(at.every((index) => index > -1)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
  })

  it('takes an archive only with the digest the release gives, and leaves a failed version alone', () => {
    expect(follow).toContain('does not match its digest')
    expect(follow).toMatch(/follow\.failed/)
    expect(follow).toContain('set -Eeuo pipefail')
  })
})

// A test template beside the live one (version manager, 2026-12-05): --alias names it.
describe('sandbox/template/build.mjs · --alias', () => {
  it('builds the template hosts start unless told another name, and refuses a name E2B would not take', async () => {
    const { LIVE_ALIAS, templateAlias } = await import('../sandbox/template/build.mjs')
    const { SANDBOX_TEMPLATE } = await import('../src/main/sandbox-host/vm-boot')
    expect(LIVE_ALIAS).toBe(SANDBOX_TEMPLATE)
    expect(templateAlias(undefined)).toBe(SANDBOX_TEMPLATE)
    expect(templateAlias('cookrew-device-mygo-test')).toBe('cookrew-device-mygo-test')
    for (const bad of ['', 'Cookrew-Device', '-x', 'a b', 'x/y', 'a'.repeat(64)]) expect(() => templateAlias(bad)).toThrow(/--alias/)
  })
})

