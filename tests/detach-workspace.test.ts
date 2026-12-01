import { describe, expect, it } from 'vitest'
import { PtyManager } from '../src/main/pty'
import { PtyOwnership } from '../src/main/pty-scope'

/**
 * A DRAINED WORKSPACE KEEPS ITS DIRECT SHELLS (pty.ts · detachWorkspace).
 *
 * detach() disposes a session only where its backend outlives it (usesTmux):
 * on the direct backend the mirror is the agent. detachWorkspace, which the
 * session drain calls 15 s after nobody looks at a workspace, disposed every
 * session, so on a direct machine those agents were killed. A PtyManager is
 * not constructed (its constructor takes the host claim), as in
 * direct-session-end.test.ts.
 */
function fakeSession(usesTmux: boolean) {
  const s = { usesTmux, disposed: false, dispose: () => (s.disposed = true) }
  return s
}

function bareManager(sessions: Map<string, unknown>, ownership: PtyOwnership): PtyManager {
  return Object.assign(Object.create(PtyManager.prototype) as PtyManager, { sessions, ownership })
}

describe('detachWorkspace', () => {
  it('disposes a multiplexed session and keeps a direct one running', () => {
    const tmux = fakeSession(true)
    const direct = fakeSession(false)
    const other = fakeSession(false)
    const sessions = new Map<string, unknown>([
      ['t-tmux', tmux],
      ['t-direct', direct],
      ['t-other', other]
    ])
    const own = new PtyOwnership()
    own.claim('t-tmux', 'ws-a')
    own.claim('t-direct', 'ws-a')
    own.claim('t-other', 'ws-b')
    const ptys = bareManager(sessions, own)

    expect(ptys.detachWorkspace('ws-a').sort()).toEqual(['t-direct', 't-tmux'])

    expect(tmux.disposed).toBe(true)
    expect(ptys.isLive('t-tmux')).toBe(false)
    // The direct shell is the agent: it stays, as detach() leaves it.
    expect(direct.disposed).toBe(false)
    expect(ptys.isLive('t-direct')).toBe(true)
    // Released from the workspace either way, as detach() releases it.
    expect(ptys.workspaceOfTerminal('t-direct')).toBeUndefined()
    // Another workspace is untouched.
    expect(other.disposed).toBe(false)
    expect(ptys.workspaceOfTerminal('t-other')).toBe('ws-b')
  })

  it('matches detach() for one terminal', () => {
    const direct = fakeSession(false)
    const own = new PtyOwnership()
    own.claim('t1', 'ws-a')
    const ptys = bareManager(new Map([['t1', direct]]), own)
    ptys.detach('t1')
    expect(direct.disposed).toBe(false)
    expect(ptys.isLive('t1')).toBe(true)
  })
})
