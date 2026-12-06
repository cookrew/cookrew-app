// WHICH SHELL A TERMINAL RUNS. pty.ts took `process.env.SHELL ?? '/bin/zsh'`. An app
// started by the desktop (Finder, a .desktop file, a sandbox's start.sh) often has no
// SHELL at all; on a Mac /bin/zsh happens to exist, on Linux it does not, and every
// shell card in a Linux MyGo build died with "execvp(3) failed: No such file or
// directory" (12-07, strace in an E2B sandbox: execve("/bin/zsh", …) = ENOENT).
import { describe, expect, it } from 'vitest'
import { loginShell } from '../src/main/login-shell'

const only = (...present: string[]) => (p: string): boolean => present.includes(p)

describe('loginShell', () => {
  it('takes SHELL when it names a shell that exists', () => {
    expect(loginShell({ SHELL: '/usr/bin/fish' }, '/bin/bash', only('/usr/bin/fish', '/bin/bash'))).toBe('/usr/bin/fish')
  })

  it("falls back to the account's login shell when SHELL is unset, as a desktop-started app has it", () => {
    expect(loginShell({}, '/bin/bash', only('/bin/bash', '/bin/sh'))).toBe('/bin/bash')
  })

  it('never hands node-pty a shell that is not there', () => {
    expect(loginShell({ SHELL: '/bin/zsh' }, '/bin/zsh', only('/bin/bash', '/bin/sh'))).toBe('/bin/bash')
    expect(loginShell({ SHELL: 'zsh' }, null, only('/bin/zsh'))).toBe('/bin/zsh')
  })

  it('keeps the Mac default when nothing is named, and ends at /bin/sh', () => {
    expect(loginShell({}, null, only('/bin/zsh', '/bin/bash', '/bin/sh'))).toBe('/bin/zsh')
    expect(loginShell({}, null, only('/bin/sh'))).toBe('/bin/sh')
  })
})
