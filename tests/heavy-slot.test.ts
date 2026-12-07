// A WHOLE-SUITE RUN IS THE HEAVIEST THING AN AGENT DOES, AND THEY ALL DO IT.
//
// Measured 2026-11-05: four whole-suite vitest runs at once, nine workers each,
// on ten cores: load 135 with memory already recovered. A slot is a file named
// for its holder, so a run that dies frees its slot just by being dead.
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { fork } from 'node:child_process'
import { isWholeSuiteRun, liveSlots, sandboxCommand, sendSuiteToSandbox, slotCount, takeHeavySlot, testWorkers, TEST_NICE, WORKER_GUARD, yieldToAgents } from '../scripts/heavy-slot.mjs'

const fresh = () => mkdtempSync(path.join(tmpdir(), 'heavy-slot-'))
const NOW = 1_800_000_000_000

describe('isWholeSuiteRun', () => {
  it('a plain run queues, whatever flags it carries', () => {
    expect(isWholeSuiteRun(['run'])).toBe(true)
    expect(isWholeSuiteRun(['run', '--config', 'vitest.all.tmp.config.ts', '--reporter=dot'])).toBe(true)
    expect(isWholeSuiteRun(['run', '--reporter', 'dot'])).toBe(true)
  })

  it('naming the tests directory is still the whole suite', () => {
    expect(isWholeSuiteRun(['run', 'tests/'])).toBe(true)
    expect(isWholeSuiteRun(['run', 'tests'])).toBe(true)
  })

  it('a flag value is not a filter, so an --exclude cannot skip the queue', () => {
    expect(isWholeSuiteRun(['run', '--exclude', 'tests/x.test.ts'])).toBe(true)
  })

  it('any filter or name pattern is small enough to skip the queue', () => {
    expect(isWholeSuiteRun(['run', 'tests/agent-sleep.test.ts'])).toBe(false)
    expect(isWholeSuiteRun(['run', 'agent-sleep'])).toBe(false)
    expect(isWholeSuiteRun(['run', '-t', 'wakes'])).toBe(false)
    expect(isWholeSuiteRun(['run', '--testNamePattern=wakes'])).toBe(false)
  })

  it('a watch or ui session never holds a slot: it stays open for hours', () => {
    expect(isWholeSuiteRun(['watch'])).toBe(false)
    expect(isWholeSuiteRun(['dev'])).toBe(false)
    expect(isWholeSuiteRun(['run', '--ui'])).toBe(false)
    expect(isWholeSuiteRun(['--watch'])).toBe(false)
    expect(isWholeSuiteRun([], true)).toBe(false)
  })

  it('a bare vitest with no terminal is a run: that is an agent\'s Bash tool', () => {
    expect(isWholeSuiteRun([], false)).toBe(true)
  })
})

describe('slotCount', () => {
  it('defaults to two, takes a number, and 0 turns the gate off', () => {
    expect(slotCount(undefined)).toBe(2)
    expect(slotCount('3')).toBe(3)
    expect(slotCount('0')).toBe(0)
    expect(slotCount('garbage')).toBe(2)
  })
})

describe('liveSlots', () => {
  it('a slot whose holder is dead is free, and its file is swept', () => {
    const dir = fresh()
    writeFileSync(path.join(dir, `${NOW}-111`), '')
    writeFileSync(path.join(dir, `${NOW}-222`), '')
    expect(liveSlots(dir, { isAlive: (pid) => pid === 222, now: NOW })).toEqual([`${NOW}-222`])
    expect(readdirSync(dir)).toEqual([`${NOW}-222`])
  })

  it('a slot older than any real run is free: a recycled pid must not hold it forever', () => {
    const dir = fresh()
    writeFileSync(path.join(dir, `${NOW - 3 * 3_600_000}-111`), '')
    expect(liveSlots(dir, { isAlive: () => true, now: NOW })).toEqual([])
  })

  it('oldest first, so two racers agree who is in', () => {
    const dir = fresh()
    writeFileSync(path.join(dir, `${NOW + 5}-111`), '')
    writeFileSync(path.join(dir, `${NOW}-222`), '')
    expect(liveSlots(dir, { isAlive: () => true, now: NOW })).toEqual([`${NOW}-222`, `${NOW + 5}-111`])
  })
})

describe('takeHeavySlot', () => {
  const opts = (dir: string, over = {}) => ({
    dir, slots: 2, pid: 333, isAlive: () => true, maxWaitMs: 1000, pollMs: 10, now: () => NOW, sleep: async () => {}, ...over
  })

  it('takes a free slot at once', async () => {
    const dir = fresh()
    expect(await takeHeavySlot(opts(dir))).toEqual({ taken: true, waitedMs: 0 })
    expect(readdirSync(dir)).toEqual([`${NOW}-333`])
  })

  it('waits while the slots are full, and goes in when one frees', async () => {
    const dir = fresh()
    writeFileSync(path.join(dir, `${NOW - 2}-111`), '')
    writeFileSync(path.join(dir, `${NOW - 1}-222`), '')
    const alive = new Set([111, 222, 333])
    let waits = 0
    const out = await takeHeavySlot(opts(dir, {
      isAlive: (pid: number) => alive.has(pid),
      sleep: async () => { waits += 1; if (waits === 3) alive.delete(111) }
    }))
    expect(out.taken).toBe(true)
    expect(waits).toBe(3)
  })

  it('gives up waiting rather than failing the run: a slow suite beats no suite', async () => {
    const dir = fresh()
    writeFileSync(path.join(dir, `${NOW - 2}-111`), '')
    writeFileSync(path.join(dir, `${NOW - 1}-222`), '')
    let t = NOW
    const out = await takeHeavySlot(opts(dir, { now: () => t, sleep: async () => { t += 400 } }))
    expect(out.taken).toBe(false)
    // It runs anyway, so it stays counted: later arrivals must queue behind it.
    expect(readdirSync(dir).filter((f) => f.endsWith('-333'))).toHaveLength(1)
  })

  it('zero slots is the gate switched off', async () => {
    const dir = fresh()
    expect(await takeHeavySlot(opts(dir, { slots: 0 }))).toEqual({ taken: false, waitedMs: 0 })
    expect(readdirSync(dir)).toEqual([])
  })

  it('an unwritable directory never stops a test run', async () => {
    // Under a plain file: no OS can make a directory there. ('/dev/null/nope'
    // was that only on POSIX; Windows simply created C:\dev\null\nope.)
    const file = path.join(fresh(), 'a-file')
    writeFileSync(file, '')
    const out = await takeHeavySlot(opts(path.join(file, 'nope')))
    expect(out.taken).toBe(false)
  })
})

describe('testWorkers', () => {
  it('takes four on a machine with cores to spare, two once it is oversubscribed', () => {
    expect(testWorkers({}, { cores: 10, load: 3 })).toBe(4)
    expect(testWorkers({}, { cores: 10, load: 10 })).toBe(2)
    expect(testWorkers({}, { cores: 10, load: 172 })).toBe(2)
  })

  it('never asks for more than every core but one', () => {
    expect(testWorkers({}, { cores: 2, load: 0 })).toBe(1)
    expect(testWorkers({}, { cores: 1, load: 0 })).toBe(1)
  })

  // A CI runner is a machine of its own: no agent to yield to, and its load is
  // the run itself. Capping it by cores and load halved the macOS leg (3 cores,
  // 2 workers): CI went from ~10 to 13-33 minutes (2026-12-04).
  it('takes four on CI, whatever the runner has or its load says', () => {
    expect(testWorkers({ CI: 'true' }, { cores: 3, load: 9 })).toBe(4)
    expect(testWorkers({ CI: 'true' }, { cores: 4, load: 0 })).toBe(4)
  })

  it('COOKREW_TEST_WORKERS wins, and garbage is ignored', () => {
    expect(testWorkers({ CI: 'true', COOKREW_TEST_WORKERS: '2' }, { cores: 3, load: 0 })).toBe(2)
    expect(testWorkers({ COOKREW_TEST_WORKERS: '8' }, { cores: 10, load: 172 })).toBe(8)
    expect(testWorkers({ COOKREW_TEST_WORKERS: 'lots' }, { cores: 10, load: 0 })).toBe(4)
    expect(testWorkers({ COOKREW_TEST_WORKERS: '0' }, { cores: 10, load: 0 })).toBe(4)
  })
})

describe('yieldToAgents', () => {
  const priority = (start: number) => {
    const seen: number[] = []
    return { seen, get: () => start, set: (value: number) => void seen.push(value) }
  }

  it('drops a normal-priority run to TEST_NICE', () => {
    const p = priority(0)
    expect(yieldToAgents({}, p)).toBe(true)
    expect(p.seen).toEqual([TEST_NICE])
  })

  it('never raises a run someone already lowered further', () => {
    const p = priority(15)
    expect(yieldToAgents({}, p)).toBe(false)
    expect(p.seen).toEqual([])
  })

  it('is off on CI and with COOKREW_TEST_NICE=0', () => {
    for (const env of [{ CI: '1' }, { COOKREW_TEST_NICE: '0' }]) {
      const p = priority(0)
      expect(yieldToAgents(env, p)).toBe(false)
      expect(p.seen).toEqual([])
    }
  })

  it('a priority it cannot set never stops a test run', () => {
    const set = () => {
      throw new Error('EACCES')
    }
    expect(yieldToAgents({}, { get: () => 0, set })).toBe(false)
  })
})

describe('WORKER_GUARD', () => {
  it('caps a fork at 2 GB of heap', () => {
    expect(WORKER_GUARD.execArgv).toEqual(['--max-old-space-size=2048'])
  })

  // Measured 2026-11-16: three forks of a killed run, 30+ minutes, 4.4 GB each.
  it('its setupFile kills a fork when its run goes away, even with process.exit stubbed the way vitest does', async () => {
    const dir = fresh()
    const worker = path.join(dir, 'worker.mjs')
    writeFileSync(
      worker,
      `process.exit = () => { throw new Error('process.exit unexpectedly called') }\nprocess.on('uncaughtException', () => {})\nawait import(${JSON.stringify(WORKER_GUARD.setupFiles[0])})\nprocess.send('ready')\nsetTimeout(() => {}, 30000)\n`
    )
    const child = fork(worker, [])
    await new Promise((resolve) => child.once('message', resolve))
    child.disconnect()
    const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
      child.once('exit', (code, signal) => resolve({ code, signal }))
    )
    // POSIX reports the signal; Windows terminates with exit code 1 and no signal.
    if (process.platform === 'win32') expect(exit).toEqual({ code: 1, signal: null })
    else expect(exit.signal).toBe('SIGKILL')
  })
})

// Owner 12-07: "本质上是机器资源不够，把沙箱资源用起来". A whole suite on an agent's machine goes to the
// sandbox host (`publish remote`); focused runs, CI, the host's own jobs and publish's fallbacks stay put.
describe('sendSuiteToSandbox', () => {
  const has = () => true
  it('sends a whole suite away when publish remote is installed', () => {
    expect(sendSuiteToSandbox(['run'], {}, { hasPublish: has })).toBe(true)
    expect(sendSuiteToSandbox(['run', 'tests'], {}, { hasPublish: has })).toBe(true)
  })
  it('keeps focused runs here', () => {
    expect(sendSuiteToSandbox(['run', 'tests/heavy-slot.test.ts'], {}, { hasPublish: has })).toBe(false)
    expect(sendSuiteToSandbox(['run', '-t', 'slot'], {}, { hasPublish: has })).toBe(false)
  })
  it('keeps CI, the sandbox host and an explicit local run', () => {
    expect(sendSuiteToSandbox(['run'], { CI: 'true' }, { hasPublish: has })).toBe(false)
    expect(sendSuiteToSandbox(['run'], { PUBLISH_REMOTE_JOB: '1' }, { hasPublish: has })).toBe(false)
    expect(sendSuiteToSandbox(['run'], { COOKREW_LOCAL_SUITE: '1' }, { hasPublish: has })).toBe(false)
  })
  it('runs here when there is nowhere to send it', () => {
    expect(sendSuiteToSandbox(['run'], {}, { hasPublish: () => false })).toBe(false)
  })
  it('names the command that runs it on the sandbox host', () => {
    expect(sandboxCommand(['run', 'tests'])).toBe("~/.agents/skills/publish/bin/publish remote -- npx vitest run tests")
    expect(sandboxCommand([])).toBe('~/.agents/skills/publish/bin/publish remote -- npx vitest run')
  })
})
