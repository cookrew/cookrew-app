import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'

/**
 * THE RELEASE BUILDS THE TWO STATIC SITES FROM ITS OWN TAG (.github/workflows/release.yml):
 * the console and cookrew.dev, after the release is published, since the site
 * names that release's builds. Two jobs on purpose: the one that runs this
 * repository's code and its dependencies holds no key to the host, and the one
 * that holds the key runs none of it.
 */

const workflow = readFileSync(path.resolve(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8')
const jobs = workflow.slice(workflow.indexOf('\njobs:\n'))
const job = (name: string): string => {
  const from = jobs.indexOf(`\n  ${name}:\n`)
  if (from === -1) throw new Error(`no job ${name}`)
  const rest = jobs.slice(from + 1)
  const next = rest.slice(1).search(/\n  [a-z][a-z0-9-]*:\n/)
  return next === -1 ? rest : rest.slice(0, next + 1)
}

interface Step {
  text: string
  name: string | null
  uses: string | null
  condition: string | null
  run: string
}

/** A job's steps, each with its own keys: its name, action, condition and the commands it runs. */
const stepsOf = (jobText: string): Step[] => {
  const from = jobText.indexOf('\n    steps:\n')
  if (from === -1) throw new Error('a job with no steps')
  return jobText
    .slice(from + '\n    steps:\n'.length)
    .split(/\n(?= {6}- )/)
    .filter((chunk) => chunk.startsWith('      - '))
    .map((chunk) => {
      // The first key shares its line with the dash: put it where the others are.
      const text = chunk.replace(/^ {6}- /, '        ')
      const key = (name: string): string | null => new RegExp(`^ {8}${name}: (.+)$`, 'm').exec(text)?.[1].trim() ?? null
      const block = /^ {8}run: \|\n((?:(?: {10}.*)?\n?)*)/m.exec(text)
      const run = block ? block[1].replace(/^ {10}/gm, '') : (key('run') ?? '')
      return { text, name: key('name'), uses: key('uses'), condition: key('if'), run }
    })
}

/**
 * A step's condition as GitHub reads it, for the one form a step of this file
 * takes: a repository variable compared with a literal. An unset variable is
 * the empty string, and strings compare without regard to case. Any other
 * condition is refused, so a new one cannot pass unread.
 */
const holds = (condition: string, vars: Record<string, string>): boolean => {
  const parts = /^vars\.([A-Z0-9_]+) (==|!=) '([^']*)'$/.exec(condition)
  if (!parts) throw new Error(`a condition this test does not read: ${condition}`)
  const [, name, op, literal] = parts
  const same = (vars[name] ?? '').toLowerCase() === literal.toLowerCase()
  return op === '==' ? same : !same
}

/** The steps that run, with the repository's variables as given. */
const stepsRun = (jobText: string, vars: Record<string, string>): Step[] =>
  stepsOf(jobText).filter((step) => step.condition === null || holds(step.condition, vars))

describe('the job that builds them', () => {
  const web = job('web')

  it('runs after the release is published, on a tag, and may only read the repository', () => {
    expect(web).toMatch(/\n    needs: publish\n/)
    expect(web).toContain("startsWith(github.ref, 'refs/tags/')")
    expect(web).toMatch(/\n    permissions:\n      contents: read\n/)
  })

  it('installs without running any package’s install script: nothing here needs the app’s native parts', () => {
    expect(web).toContain('npm ci --ignore-scripts')
  })

  // WHICH CONSOLE (0.7.4): the React one, as 0.7.1 built it, unless repository variable
  // COOKREW_CONSOLE_ENGINE is wasm. Read as GitHub runs the job: the steps whose
  // conditions hold, and the commands they run, in order.
  const react = 'COOKREW_CONSOLE_VERSION="${GITHUB_REF_NAME#v}" npm run console:build'
  const mygo = 'go tool mygo build -platform web'
  const pack = 'COOKREW_CONSOLE_VERSION="${GITHUB_REF_NAME#v}" node scripts/console-wasm.mjs native/build/web out/console'

  it('builds the React console under the tag’s version by default, and holds it to the size gate', () => {
    const settings: Record<string, string>[] = [{}, { COOKREW_CONSOLE_ENGINE: '' }, { COOKREW_CONSOLE_ENGINE: 'react' }, { COOKREW_CONSOLE_ENGINE: 'wasm2' }]
    for (const vars of settings) {
      const ran = stepsRun(web, vars)
      const commands = ran.map((step) => step.run).join('\n')
      expect(commands, JSON.stringify(vars)).toContain(react)
      expect(commands.indexOf(react)).toBeLessThan(commands.indexOf('npm run console:size'))
      expect(commands).not.toContain(mygo)
      expect(commands).not.toContain('console-wasm.mjs')
      expect(ran.some((step) => step.uses?.startsWith('actions/setup-go'))).toBe(false)
    }
  })

  it('builds the Wasm console instead when COOKREW_CONSOLE_ENGINE is wasm', () => {
    for (const engine of ['wasm', 'WASM']) {
      // GitHub compares strings without regard to case.
      const ran = stepsRun(web, { COOKREW_CONSOLE_ENGINE: engine })
      const commands = ran.map((step) => step.run).join('\n')
      expect(commands).not.toContain('npm run console:build')
      expect(ran.find((step) => step.uses?.startsWith('actions/setup-go'))?.text).toContain('go-version-file: native/go.mod')
      expect(commands.indexOf(mygo)).toBeGreaterThan(-1)
      expect(commands.indexOf(mygo)).toBeLessThan(commands.indexOf(pack))
      expect(commands.indexOf(pack)).toBeLessThan(commands.indexOf('npm run console:size'))
      expect(commands).toContain('ls out/console/assets/wasm/*.wasm')
    }
  })

  it('builds exactly one console, whatever the variable says', () => {
    for (const engine of [undefined, '', 'wasm', 'Wasm', 'react', ' wasm']) {
      const vars: Record<string, string> = engine === undefined ? {} : { COOKREW_CONSOLE_ENGINE: engine }
      const builds = stepsRun(web, vars).filter((step) => step.name?.startsWith('Build the console'))
      expect(builds, String(engine)).toHaveLength(1)
    }
  })

  it('either way hands the host the same directory, checked the same: no file over 25 MiB, page, policy, worker, the tag’s version', () => {
    const settings: Record<string, string>[] = [{}, { COOKREW_CONSOLE_ENGINE: 'wasm' }]
    for (const vars of settings) {
      const ran = stepsRun(web, vars)
      const commands = ran.map((step) => step.run).join('\n')
      const built = commands.indexOf('npm run console:size')
      for (const check of [
        'test -z "$(find out/console -type f -size +25M)"',
        'test -f out/console/index.html && test -f out/console/_headers && test -f out/console/sw.js',
        'test "$(node -p "require(\'./out/console/version.json\').version")" = "${GITHUB_REF_NAME#v}"'
      ]) {
        expect(commands.indexOf(check), check).toBeGreaterThan(built)
      }
      const upload = ran.find((step) => step.uses?.startsWith('actions/upload-artifact') && step.text.includes('name: web-console'))
      expect(upload?.text).toContain('path: out/console')
      expect(commands).toContain('npm run site:build')
    }
  })

  it('builds the site for this very release, and stops if its Mac build cannot be read', () => {
    expect(web).toContain('COOKREW_SITE_RELEASE: ${{ github.ref_name }}')
    expect(web).toMatch(/COOKREW_SITE_REQUIRE_RELEASE: ['"]?1['"]?/)
    expect(web).toContain('npm run site:build')
  })

  it('hands both on as artifacts and holds no key to the host', () => {
    expect(web).toContain('out/console')
    expect(web).toContain('out/site')
    expect(web.match(/overwrite: true/g)).toHaveLength(2)
    expect(web).not.toMatch(/CLOUDFLARE/)
  })
})

describe('the job that uploads them', () => {
  const deploy = job('web-deploy')

  it('waits for the build, and runs only when the owner has switched it on, for a release that is not a prerelease', () => {
    expect(deploy).toMatch(/\n    needs: web\n/)
    expect(deploy).toContain("vars.COOKREW_PAGES_DEPLOY == 'true'")
    expect(deploy).toContain("!contains(github.ref_name, '-')")
  })

  it('is the only place the host’s key is named, and it runs none of this repository’s code with it', () => {
    expect(deploy).toContain('CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}')
    expect(workflow.match(/CLOUDFLARE_API_TOKEN/g)?.length).toBe(2)
    expect(deploy).not.toContain('actions/checkout')
    expect(deploy).not.toMatch(/npm (ci|install|run)/)
    expect(deploy).toMatch(/\n    permissions: \{\}\n/)
  })

  it('takes the key from an environment of its own, uses one exact version of the host’s tool, and uploads one release at a time', () => {
    // The environment is where the owner restricts the key to release tags.
    expect(deploy).toMatch(/\n    environment: web-release\n/)
    expect(deploy).toMatch(/\n    concurrency:\n      group: web-release\n      cancel-in-progress: false\n/)
    const tools = [...deploy.matchAll(/npx --yes (wrangler@\S+)/g)].map(([, tool]) => tool)
    expect(tools).toHaveLength(2)
    for (const tool of tools) expect(tool).toMatch(/^wrangler@\d+\.\d+\.\d+$/)
  })

  // 2026-11-30: v0.6.94's slower run uploaded after v0.6.95's, and the console went back to 0.6.94.
  it('never puts an older release over a newer one: it reads what the console serves first', () => {
    expect(deploy).toContain('/version.json')
    expect(deploy).toContain('sort -V')
    expect(deploy.indexOf('/version.json')).toBeLessThan(deploy.indexOf('pages deploy console'))
    expect(deploy).toMatch(/exit 0/)
  })

  it('uploads files only: a directory holding code the host would run is refused', () => {
    for (const name of ['_worker.js', '_routes.json', 'functions']) expect(deploy).toContain(`test ! -e "$dir/${name}"`)
  })

  it('uploads each directory to its own project, as the production branch', () => {
    expect(deploy).toMatch(/pages deploy console --project-name="\$CONSOLE_PROJECT" --branch=main/)
    expect(deploy).toMatch(/pages deploy site --project-name="\$SITE_PROJECT" --branch=main/)
    // The console first: the site's "Open console" must never point at a console that is not there yet.
    expect(deploy.indexOf('pages deploy console')).toBeLessThan(deploy.indexOf('pages deploy site'))
  })
})
