import { describe, expect, it, vi } from 'vitest'
import { CallsInFlight, type CallIdentity } from '../src/main/call-inflight'
import { makeCallRun, type CallRunDeps } from '../src/main/call-run'

/**
 * REVOKE STOPS CALLS ALREADY RUNNING (Velvet's ruling, owner-confirmed).
 *
 * The control someone reaches for in a panic, and the only question they are
 * asking is MAKE IT STOP NOW. So the copy on the button is the specification,
 * and the code meets it — a revoke that quietly let the current call finish
 * would be a string and a behaviour that disagree, which is the one outcome
 * ruled out.
 *
 * "Stop" is two separate promises, and they are worth separating because they
 * fail differently:
 *
 *   THE REPLY NEVER ARRIVES. Guaranteed, unconditionally, at the seam. Even if
 *   the agent's answer resolves a millisecond after the cut, a revoked caller
 *   does not receive it. This is the security property and it does not depend
 *   on anything downstream cooperating.
 *
 *   THE WORK ACTUALLY STOPS. The ask's own cancellation scope is fired, which
 *   already reaches every phase — native leg, typed fallback, the reply waits.
 *   Best-effort by nature: a model mid-token stops when its runner notices.
 *
 * The first is what makes revoke SAFE. The second is what makes it HONEST.
 */

const ID = (over: Partial<CallIdentity> = {}): CallIdentity => ({
  workspaceId: 'w1',
  sub: 'buyer-1',
  nodeId: 'node-1',
  ...over
})

describe('CallsInFlight · a call in flight can be found and cut', () => {
  it('still counts, because liveness fact 3 has not changed', () => {
    const flight = new CallsInFlight()
    const done = flight.enter(ID(), () => undefined)
    expect(flight.count('w1')).toBe(1)
    done()
    expect(flight.count('w1')).toBe(0)
    expect(flight.active()).toEqual([])
  })

  it('cuts only what matches, and says how many', () => {
    const flight = new CallsInFlight()
    const cut: string[] = []
    flight.enter(ID({ sub: 'buyer-1' }), () => cut.push('buyer-1'))
    flight.enter(ID({ sub: 'buyer-2' }), () => cut.push('buyer-2'))
    flight.enter(ID({ sub: 'buyer-1', workspaceId: 'w2' }), () => cut.push('other-workspace'))

    const n = flight.cancelWhere((id) => id.workspaceId === 'w1' && id.sub === 'buyer-1')

    expect(n).toBe(1)
    expect(cut).toEqual(['buyer-1'])
  })

  it('a cut call is not cut twice, and does not decrement someone else', () => {
    // The release is idempotent for the same reason it always was: a double
    // release would drain the workspace out from under a LATER call.
    const flight = new CallsInFlight()
    const cancel = vi.fn()
    const done = flight.enter(ID(), cancel)

    flight.cancelWhere(() => true)
    flight.cancelWhere(() => true)
    expect(cancel).toHaveBeenCalledTimes(1)

    done()
    done()
    expect(flight.count('w1')).toBe(0)
  })

  it('a cancel that throws does not strand the rest of the sweep', () => {
    const flight = new CallsInFlight()
    const second = vi.fn()
    flight.enter(ID({ sub: 'a' }), () => {
      throw new Error('the runner was already gone')
    })
    flight.enter(ID({ sub: 'b' }), second)

    expect(flight.cancelWhere(() => true)).toBe(2)
    expect(second).toHaveBeenCalledTimes(1)
  })
})

// ---------------------------------------------------------------------------

function runDeps(over: Partial<CallRunDeps> = {}): CallRunDeps {
  return {
    sessionOf: () => ({}),
    ready: () => Promise.resolve(),
    ask: () => Promise.resolve('an answer'),
    inFlight: () => () => undefined,
    wait: () => new Promise(() => undefined),
    ...over
  }
}

describe('call-run · a revoked call stops, and its reply never lands', () => {
  it('serves normally when nobody revokes', async () => {
    const run = makeCallRun(runDeps())
    const outcome = await run({ workspaceId: 'w1', forkId: 'f1', prompt: 'hello', sub: 's', nodeId: 'n' })
    expect(outcome).toMatchObject({ ok: true, text: 'an answer' })
  })

  it('THE REPLY NEVER ARRIVES — even when the agent answers after the cut', async () => {
    // The security property, stated as the race it actually is. The ask is
    // still resolving when the owner revokes; the caller must not get it.
    const flight = new CallsInFlight()
    let answer: (text: string) => void = () => undefined
    const run = makeCallRun(
      runDeps({
        inFlight: (identity, cancel) => flight.enter(identity, cancel),
        ask: () => new Promise<string>((resolve) => { answer = resolve })
      })
    )

    const pending = run({ workspaceId: 'w1', forkId: 'f1', prompt: 'hi', sub: 'buyer-1', nodeId: 'node-1' })
    await Promise.resolve()

    expect(flight.cancelWhere((id) => id.sub === 'buyer-1')).toBe(1)
    // The agent answers anyway, a beat too late.
    answer('the secret the owner did not mean to send')

    expect(await pending).toEqual({ ok: false, reason: 'revoked' })
  })

  it('THE WORK ACTUALLY STOPS — the ask is told to cancel, not just ignored', async () => {
    const flight = new CallsInFlight()
    const aborted = vi.fn()
    // Cut once the ask is genuinely underway, rather than after a fixed number
    // of microtask ticks — the first draft of this test cancelled before `ask`
    // had been reached and proved nothing about the signal at all.
    let started: () => void = () => undefined
    const asking = new Promise<void>((resolve) => { started = resolve })
    const run = makeCallRun(
      runDeps({
        inFlight: (identity, cancel) => flight.enter(identity, cancel),
        ask: (_session, _prompt, signal) => {
          signal?.addEventListener('abort', () => aborted())
          started()
          return new Promise(() => undefined)
        }
      })
    )

    const pending = run({ workspaceId: 'w1', forkId: 'f1', prompt: 'hi', sub: 'buyer-1', nodeId: 'node-1' })
    await asking
    flight.cancelWhere(() => true)

    expect(await pending).toEqual({ ok: false, reason: 'revoked' })
    expect(aborted).toHaveBeenCalledTimes(1)
  })

  it('a cut during the READY wait stops too — the cold-fork window is covered', async () => {
    // A call revoked while its fork is still booting has produced nothing and
    // is the easiest one to forget. It is also the longest window.
    const flight = new CallsInFlight()
    const run = makeCallRun(
      runDeps({
        inFlight: (identity, cancel) => flight.enter(identity, cancel),
        ready: () => new Promise(() => undefined)
      })
    )

    const pending = run({ workspaceId: 'w1', forkId: 'f1', prompt: 'hi', sub: 'buyer-1', nodeId: 'node-1' })
    await Promise.resolve()
    flight.cancelWhere(() => true)

    expect(await pending).toEqual({ ok: false, reason: 'revoked' })
  })

  it('releases the in-flight hold even when cut, so the workspace can drain', async () => {
    const flight = new CallsInFlight()
    const run = makeCallRun(
      runDeps({
        inFlight: (identity, cancel) => flight.enter(identity, cancel),
        ask: () => new Promise(() => undefined)
      })
    )

    const pending = run({ workspaceId: 'w1', forkId: 'f1', prompt: 'hi', sub: 'b', nodeId: 'n' })
    await Promise.resolve()
    flight.cancelWhere(() => true)
    await pending

    expect(flight.count('w1')).toBe(0)
  })
})

// ---------------------------------------------------------------------------

