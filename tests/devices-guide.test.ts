// YOUR COMPUTERS, ONE MODEL LOGIN (shared/devices-guide.ts): the lines that put
// an agent on each computer, chosen by that computer's own system, and the four
// steps of the guide in order.
import { describe, expect, it } from 'vitest'
import { harnessLines } from '../src/shared/devices-guide'
import { setupLineAllowed } from '../src/shared/route-lines'

describe('harnessLines', () => {
  it('gives Claude Code and Codex a line each that runs as it stands on a Mac and on Linux', () => {
    for (const [os, arch] of [['darwin', 'arm64'], ['linux', 'x64'], ['linux', 'arm64']] as const) {
      const lines = harnessLines(os, arch)
      expect(lines.map((l) => l.harness)).toEqual(['claude', 'codex'])
      for (const l of lines) {
        expect(l.line).not.toMatch(/sk-|key=|token/i)
        expect(l.line !== null && setupLineAllowed(l.line)).toBe(true)
      }
    }
  })

  it('says it has no line for a system it does not know, rather than guess', () => {
    expect(harnessLines('other', 'x64')).toEqual([])
    expect(harnessLines('win32', 'x64').every((l) => l.line === null)).toBe(true)
  })
})

