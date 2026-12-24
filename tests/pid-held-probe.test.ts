// The panes' processes read off the main thread: one ps and one lsof, and the
// same answer the resolvers used to wait for.
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { harnessFor } from '../src/main/harness'
import { childrenFromPs, filesFromLsof, probeHeld } from '../src/main/pid-held-probe'

const PS = ['  10     1', ' 20    10', '  21    10', ' 30    20', '  99     1', ''].join('\n')
// With this platform's separator: the codex resolver looks for its own `sessions` folder by it.
const ROLLOUT = path.join(path.sep, 'u', '.codex', 'sessions', '2026', '12', '25', 'rollout-2026-12-25T01-00-00-0b6b1f1e-0000-4000-8000-000000000001.jsonl')
const LSOF = ['p10', 'fcwd', 'n/work', 'p20', 'f3', `n${ROLLOUT}`, 'f4', `n${ROLLOUT}`, 'p30', 'n/dev/null', ''].join('\n')

describe('the held-files probe', () => {
  it('reads the process tree and each process’s own files', () => {
    const children = childrenFromPs(PS)
    expect(children(10)).toEqual([20, 21])
    expect(children(30)).toEqual([])
    const files = filesFromLsof(LSOF)
    expect(files(10)).toEqual(['/work'])
    expect(files(20)).toEqual([ROLLOUT, ROLLOUT])
    expect(files(12345)).toEqual([])
  })

  it('asks lsof once, for the pane’s whole tree and nothing else', async () => {
    const asked: string[] = []
    const probe = await probeHeld(10, async (command, args) => {
      asked.push([command, ...args].join(' '))
      return command === 'ps' ? PS : LSOF
    })
    expect(asked).toEqual(['ps -axo pid=,ppid=', 'lsof -nP -Fpn -p 10,20,21,30'])
    const bind = harnessFor('codex')?.bind
    if (bind?.kind !== 'pid-held') throw new Error('codex is pid-held')
    expect(bind.resolveByPid(20, probe)).toBe(ROLLOUT)
    expect(bind.resolveByPid(10, probe)).toBeNull()
  })

  it('asks nothing without a process, and reads a failed tool as holding nothing', async () => {
    const none = async (): Promise<string> => {
      throw new Error('not asked')
    }
    expect(await probeHeld(null, none)).toBeNull()
    expect(await probeHeld(0, none)).toBeNull()
    const probe = await probeHeld(10, async () => '')
    expect(probe?.files(10)).toEqual([])
    expect(probe?.children(10)).toEqual([])
  })

  it('finds a file this very process holds, with the real tools', async () => {
    if (process.platform === 'win32') return
    const probe = await probeHeld(process.pid)
    expect((probe?.files(process.pid) ?? []).length).toBeGreaterThan(0)
  })
})
