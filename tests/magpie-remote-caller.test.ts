// WHO MAY USE THE FORWARDER (magpie-remote/caller.ts): the pid at the client end of a
// loopback connection, read from lsof or ss, and nothing when that cannot be read.
import { describe, expect, it } from 'vitest'
import { CallerUnread, callerIsMagpie, runWithin, parseLsofExe, parseLsofPids, parseSsPids } from '../src/main/magpie-remote/caller'

describe('caller pids', () => {
  it('reads lsof -Fp output', () => {
    expect(parseLsofPids('p123\nf7\np456\nf9\np123\n')).toEqual([123, 456])
    expect(parseLsofPids('')).toEqual([])
  })

  it('reads the owner of a socket whose local address is the client port, and nothing else', () => {
    const line = 'ESTAB 0 0 127.0.0.1:52344 127.0.0.1:3428 users:(("magpie",pid=4242,fd=12))'
    const other = 'ESTAB 0 0 127.0.0.1:3428 127.0.0.1:52344 users:(("cookrew",pid=1,fd=40))'
    expect(parseSsPids(`${line}\n${other}`, 52344)).toEqual([4242])
    expect(parseSsPids(other, 52344)).toEqual([])
  })

  it('refuses when there is no magpie to compare with', async () => {
    expect(await callerIsMagpie(1, null)).toBe(false)
    expect(await callerIsMagpie(1, '/no/such/magpie')).toBe(false)
  })
})

describe('the executable, as the kernel has it (never argv[0])', () => {
  it('reads the first text mapping of lsof -d txt -Fn', () => {
    expect(parseLsofExe('p53736\nftxt\nn/Applications/magpie.app/Contents/MacOS/magpie\nftxt\nn/usr/lib/dyld\n')).toBe('/Applications/magpie.app/Contents/MacOS/magpie')
    expect(parseLsofExe('p1\n')).toBeNull()
    expect(parseLsofExe('p1\nftxt\nnrelative\n')).toBeNull()
  })
})

describe.skipIf(process.platform === 'win32')('a tool that gives no answer is not an answer', () => {
  it('tells "ran out of time" and "would not start" from the tool\'s own exit code', async () => {
    await expect(runWithin(50)('/bin/sleep', ['5'])).rejects.toBeInstanceOf(CallerUnread)
    await expect(runWithin(1000)('/no/such/tool', [])).rejects.toBeInstanceOf(CallerUnread)
    expect(await runWithin(5000)('/bin/sh', ['-c', 'exit 1'])).toBeNull()
    expect(await runWithin(5000)('/bin/sh', ['-c', 'echo yes'])).toBe('yes\n')
  })

  it('looks a second time, with more time, before it gives up', async () => {
    const asked: string[] = []
    const slow = (name: string) => async (): Promise<string | null> => {
      asked.push(name)
      throw new CallerUnread(name)
    }
    await expect(callerIsMagpie(1, process.execPath, [slow('first'), slow('second')])).rejects.toThrow('second')
    expect(asked).toEqual(['first', 'second'])
    // Answered at the second look, that answer stands: no such connection, so not Magpie.
    expect(await callerIsMagpie(1, process.execPath, [slow('first'), async () => null])).toBe(false)
  })
})
