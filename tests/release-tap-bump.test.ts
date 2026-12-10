// THE HOMEBREW CASK FOLLOWS THE RELEASE (.github/workflows/release.yml).
//
// cookrew/homebrew-tap bumps itself from a 15-minute schedule, but scheduled
// workflows fire hours late here: the cask sat at 0.8.37 while the app shipped
// 0.8.52, and `brew install --cask cookrew/tap/cookrew` installed a two-day-old
// build. So the release asks the tap itself, as the last thing it does: a
// dispatch starts at once, and the tap's workflow is a no-op when the cask
// already names the latest release.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const workflow = readFileSync(path.resolve(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8')
const jobs = workflow.slice(workflow.indexOf('\njobs:\n'))

const job = (name: string): string => {
  const from = jobs.indexOf(`\n  ${name}:\n`)
  if (from === -1) throw new Error(`no job ${name}`)
  const rest = jobs.slice(from + 1)
  const next = rest.slice(1).search(/\n  [a-z][a-z0-9-]*:\n/)
  return next === -1 ? rest : rest.slice(0, next + 1)
}

/** One step of a job, by the name it prints. */
const step = (jobText: string, name: string): string => {
  const at = jobText.indexOf(`      - name: ${name}\n`)
  if (at === -1) throw new Error(`no step ${name}`)
  const rest = jobText.slice(at)
  const next = rest.slice(1).search(/\n      - /)
  return next === -1 ? rest : rest.slice(0, next + 1)
}

describe('the release asks the Homebrew tap to follow it', () => {
  const publish = job('publish')

  it('finishes by dispatching the tap after the release is published, not before', () => {
    const commands = publish
    expect(commands.indexOf('gh release edit')).toBeGreaterThan(-1)
    expect(commands.indexOf('gh workflow run bump.yml')).toBeGreaterThan(commands.indexOf('gh release edit'))
  })

  it('starts the tap workflow with the owner token, on the tap’s main, where the schedule lives', () => {
    const bump = step(publish, 'Ask the Homebrew tap to follow this release')
    expect(bump).toContain('GH_TOKEN: ${{ secrets.TAP_TOKEN }}')
    expect(bump).toContain('gh workflow run bump.yml --repo cookrew/homebrew-tap --ref main')
  })

  it('says so and publishes anyway on a repository with no token, rather than failing the release', () => {
    const bump = step(publish, 'Ask the Homebrew tap to follow this release')
    expect(bump).toContain('if [ -z "$GH_TOKEN" ]')
    expect(bump).toContain('exit 0')
  })
})
