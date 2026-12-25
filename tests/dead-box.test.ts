// Solis, 2026-11-09: a recruit's brief was delivered, claude exited 1 before any
// transcript witnessed it, and every later `cookrew ask` was refused with "input
// box holds an unconfirmed dispatch delivery — awaiting the transcript witness (or
// restart the terminal)". The pane was gone, so was its input box, and the CLI has
// no restart. A pane the multiplexer positively says is gone takes its box facts
// with it, the way a proven kill does.
import { describe, expect, it, vi } from 'vitest'
import { ProducerLease } from '../src/main/producer-lease'
import { forgetBoxOfOldProcess, forgetDeadBox, type SpawnedPane } from '../src/main/dead-box'

function residue(): ProducerLease {
  const lease = new ProducerLease()
  lease.noteDispatchBytesEntering('t1', 'fix the login redirect')
  expect(lease.hasDispatchResidue('t1')).toBe(true)
  return lease
}

describe('forgetDeadBox', () => {
  it('clears an unconfirmed delivery when the pane is positively gone', () => {
    const lease = residue()
    expect(forgetDeadBox(lease, 't1', () => false)).toBe(true)
    expect(lease.hasDispatchResidue('t1')).toBe(false)
    expect(lease.isContaminated('t1')).toBe(false)
    // The ask that was refused before can take the box now.
    expect(lease.acquire('t1', { kind: 'owner', askId: 'a1' })).toBe('acquired')
  })

  it('clears a stranded paste too: the box it sat in is gone', () => {
    const lease = new ProducerLease()
    lease.markContaminated('t1')
    expect(forgetDeadBox(lease, 't1', () => false)).toBe(true)
    expect(lease.isContaminated('t1')).toBe(false)
  })

  it('keeps every fact when the pane is there, or nobody can say', () => {
    for (const presence of [true, null]) {
      const lease = residue()
      expect(forgetDeadBox(lease, 't1', () => presence)).toBe(false)
      expect(lease.hasDispatchResidue('t1')).toBe(true)
    }
  })

  it('asks the multiplexer nothing for a clean box', () => {
    const presence = vi.fn(() => false)
    expect(forgetDeadBox(new ProducerLease(), 't1', presence)).toBe(false)
    expect(presence).not.toHaveBeenCalled()
  })
})

// A mark that a person's draft may be in the box outlived the agent's process: slept and woken, or
// booted again after the server came back, the agent got no message until the mark was an hour in
// the way of each (2026-12-25).
describe('forgetBoxOfOldProcess', () => {
  const pane = (reattached: boolean, up = true): SpawnedPane => ({ whenPaneKnown: (tell) => tell(reattached), whenAttached: async () => up })
  const marked = (): ProducerLease => {
    const lease = new ProducerLease()
    lease.markOwnerEditing('t1')
    return lease
  }
  const facts = (bootedAt: number | null, typed = false) => ({ since: 100, bootedAt: () => bootedAt, typed: () => typed })
  const settle = () => new Promise((resolve) => setImmediate(resolve))

  it('drops the draft mark for a pane just made, and for one booted again in place', async () => {
    const made = marked()
    forgetBoxOfOldProcess(made, 't1', pane(false), facts(null))
    expect(made.isOwnerEditing('t1')).toBe(false)
    const booted = marked()
    forgetBoxOfOldProcess(booted, 't1', pane(true), facts(150))
    await settle()
    expect(booted.isOwnerEditing('t1')).toBe(false)
  })

  it('keeps it over an agent that only got its mirror back, and over keys typed for the new one', async () => {
    for (const [known, seen] of [[pane(true), facts(null)], [pane(true), facts(50)], [pane(true, false), facts(150)], [pane(false), facts(null, true)]] as const) {
      const lease = marked()
      forgetBoxOfOldProcess(lease, 't1', known, seen)
      await settle()
      expect(lease.isOwnerEditing('t1')).toBe(true)
    }
  })
})
