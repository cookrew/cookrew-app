import { describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import { desktopOpenCommand, openDesktop } from '../src/main/daemon/desktop-open'

vi.mock('node:child_process', async (load) => ({ ...(await load<typeof import('node:child_process')>()), spawn: vi.fn() }))

const AUTH = 'https://auth.cookrew.dev/auth/authorize?request=test&state=local'

describe('the daemon’s system browser launcher', () => {
  it('opens Linux sign-in with the desktop URL handler, passing one literal argument', async () => {
    const child = new EventEmitter()
    vi.mocked(spawn).mockReturnValue(child as ReturnType<typeof spawn>)
    const done = openDesktop('linux', 'external', AUTH)
    child.emit('exit', 0, null)
    await done
    expect(spawn).toHaveBeenLastCalledWith('/usr/bin/xdg-open', [AUTH], { stdio: 'ignore' })
  })

  it('rejects when the installed opener cannot handle a link', async () => {
    const child = new EventEmitter()
    vi.mocked(spawn).mockReturnValue(child as ReturnType<typeof spawn>)
    const done = openDesktop('linux', 'external', AUTH)
    child.emit('exit', 3, null)
    await expect(done).rejects.toThrow('xdg-open exited with 3')
  })

  it('keeps the macOS opener and shows the parent folder on Linux', () => {
    expect(desktopOpenCommand('darwin', 'external', AUTH)).toEqual(['/usr/bin/open', AUTH])
    expect(desktopOpenCommand('darwin', 'reveal', '/work/one two')).toEqual(['/usr/bin/open', '-R', '/work/one two'])
    expect(desktopOpenCommand('linux', 'reveal', '/work/one two')).toEqual(['/usr/bin/xdg-open', '/work'])
  })
})
