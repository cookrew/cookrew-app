// THE NATIVE FENCES RUN ON LINUX, WHERE A RUNNER ALWAYS COMES, AND HOLD NOTHING.
import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const file = readFileSync('.github/workflows/native-fences.yml', 'utf8')

/** What the workflow itself runs: each step's package and the names in its -run pattern. */
const FENCES = [...file.matchAll(/go test [^\n]*? \.\/(\S+) -run\s+'\^\(?([\w|]+)\)?(\$?)'/g)].map(([, pkg, names, end]) => ({ pkg: `native/${pkg}`, names: names.split('|'), whole: end === '$' }))

const go = (dir: string): string =>
  readdirSync(dir)
    .filter((f) => f.endsWith('_test.go'))
    .map((f) => readFileSync(dir + '/' + f, 'utf8'))
    .join('\n')

describe('native-fences.yml', () => {
  it('is a workflow of its own, on an Ubuntu runner, with no write and no release', () => {
    expect(file).toContain('  contents: read')
    expect(file).not.toContain('contents: write')
    expect(file).not.toContain('release.yml')
    expect(file).toContain('branches: [dev]')
    expect(file).toMatch(/fences:\n    runs-on: ubuntu-latest/)
  })

  // `go test -run` with a name that matches nothing runs nothing and is green.
  it('names tests that exist, each in the package its step runs', () => {
    expect(FENCES).toHaveLength(file.split('go test -count').length - 1)
    for (const { pkg, names, whole } of FENCES) {
      const text = go(pkg)
      for (const name of names) expect(new RegExp(`^func ${name}${whole ? '\\(' : ''}`, 'm').test(text), `${name} in ${pkg}`).toBe(true)
    }
  })
})
