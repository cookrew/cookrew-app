import { describe, expect, it } from 'vitest'
import {
  herdrServerLabel,
  herdrServerPlist,
  jobStateOf,
  startHerdrServerUnderLaunchd,
  startUnderLaunchd,
  type LaunchctlResult,
  type LaunchdDeps
} from '../src/main/herdr-server-launchd'

const SPEC = { file: '/bin/sh', args: ['-c', 'ulimit -n 4096 2>/dev/null || true; exec "$0" server', 'herdr'] }
const ENV = { HOME: '/Users/a', HERDR_SESSION: 'cookrew', PATH: '/usr/bin:/bin' }
const LABEL = herdrServerLabel('cookrew', ENV)

/** What `launchctl print` writes for a job, cut to the lines that matter. */
const printed = (state: string): LaunchctlResult => ({
  status: 0,
  stdout: `gui/501/${LABEL} = {\n\tactive count = 1\n\tstate = ${state}\n\tprogram = /bin/sh\n\tendpoints = {\n\t\t"x" = {\n\t\t\tstate = active\n\t\t}\n\t}\n}\n`
})
const ABSENT: LaunchctlResult = { status: 113, stdout: '' }
const OK: LaunchctlResult = { status: 0, stdout: '' }

function machine(answers: Record<string, LaunchctlResult>): { deps: LaunchdDeps; calls: string[]; files: Map<string, string> } {
  const calls: string[] = []
  const files = new Map<string, string>()
  const deps: LaunchdDeps = {
    uid: 501,
    dir: '/tmp/run',
    launchctl: (args) => {
      calls.push(args[0])
      return answers[args[0]] ?? OK
    },
    write: (file, body) => void files.set(file, body),
    remove: (file) => void files.delete(file)
  }
  return { deps, calls, files }
}

describe('the herdr server as its own launchd job', () => {
  it('names one job per session and per place the socket lives', () => {
    expect(LABEL).toMatch(/^dev\.cookrew\.herdr-server\.cookrew\.[0-9a-f]{8}$/)
    expect(herdrServerLabel('cookrew', { ...ENV, HOME: '/tmp/other' })).not.toBe(LABEL)
    expect(herdrServerLabel('a b/c', ENV)).toMatch(/^dev\.cookrew\.herdr-server\.a_b_c\./)
  })

  it('writes a run-once job with the whole environment, escaped', () => {
    const plist = herdrServerPlist(LABEL, SPEC, { ...ENV, ODD: 'a<b>&c', BELL: 'x\u0007y', GONE: undefined })
    expect(plist).toContain(`<key>Label</key><string>${LABEL}</string>`)
    expect(plist).toContain('<string>ulimit -n 4096 2&gt;/dev/null || true; exec "$0" server</string><string>herdr</string>')
    expect(plist).toContain('<key>ODD</key><string>a&lt;b&gt;&amp;c</string>')
    expect(plist).toContain('<key>HERDR_SESSION</key><string>cookrew</string>')
    expect(plist).not.toContain('BELL')
    expect(plist).not.toContain('GONE')
    expect(plist).toContain('<key>RunAtLoad</key><true/>')
    expect(plist).toContain('<key>AbandonProcessGroup</key><true/>')
    // launchd never restarts it: the supervisor decides when a server starts.
    expect(plist).not.toContain('KeepAlive')
  })

  it('reads the job state, not an endpoint state', () => {
    expect(jobStateOf(printed('running'))).toBe('running')
    expect(jobStateOf(printed('not running'))).toBe('stopped')
    expect(jobStateOf(ABSENT)).toBe('absent')
  })

  it('boots a job that is not there, and leaves no environment on disk', () => {
    const { deps, calls, files } = machine({ print: ABSENT })
    expect(startUnderLaunchd(LABEL, SPEC, ENV, deps)).toBe(true)
    expect(calls).toEqual(['print', 'bootstrap'])
    expect(files.size).toBe(0)
  })

  it('never touches a running job', () => {
    const { deps, calls } = machine({ print: printed('running') })
    expect(startUnderLaunchd(LABEL, SPEC, ENV, deps)).toBe(true)
    expect(calls).toEqual(['print'])
  })

  it('replaces a job that ran and ended', () => {
    const { deps, calls } = machine({ print: printed('not running') })
    expect(startUnderLaunchd(LABEL, SPEC, ENV, deps)).toBe(true)
    expect(calls).toEqual(['print', 'bootout', 'bootstrap'])
  })

  it('starts the loaded job when the replacement is refused', () => {
    const { deps, calls } = machine({ print: printed('not running'), bootstrap: { status: 5, stdout: '' } })
    expect(startUnderLaunchd(LABEL, SPEC, ENV, deps)).toBe(true)
    expect(calls).toEqual(['print', 'bootout', 'bootstrap', 'kickstart'])
  })

  it('says no when launchd does not take it, so the direct start runs', () => {
    const { deps, files } = machine({ print: ABSENT, bootstrap: { status: 5, stdout: '' } })
    expect(startUnderLaunchd(LABEL, SPEC, ENV, deps)).toBe(false)
    expect(files.size).toBe(0)
    const broken = machine({ print: ABSENT })
    expect(startUnderLaunchd(LABEL, SPEC, ENV, { ...broken.deps, write: () => { throw new Error('read-only') } })).toBe(false)
  })

  it('is macOS only, and never registers a job from a test run', () => {
    expect(startHerdrServerUnderLaunchd('cookrew', SPEC, ENV, 'linux', false)).toBe(false)
    expect(startHerdrServerUnderLaunchd('cookrew', SPEC, ENV, 'darwin', true)).toBe(false)
  })
})
