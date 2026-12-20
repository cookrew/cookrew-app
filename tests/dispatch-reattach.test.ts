import { describe, expect, it } from 'vitest'
import { reattachDelivery } from '../src/main/dispatch-reattach'

/**
 * THE TYPED FALLBACK ATTACHES A TERMINAL NOTHING HOLDS (dispatch-reattach.ts).
 * Found on a cloud sandbox 2026-12-20: a dispatch to an agent whose terminal
 * nobody had opened failed at once with "could not deliver".
 */

interface Term { readonly id: string }

function rig(over: { held?: Term; woken?: Term | 'throws'; typed?: boolean } = {}) {
  const log: string[] = []
  const deliver = reattachDelivery<Term>({
    session: () => over.held,
    wake: async (agentId) => {
      log.push(`wake ${agentId}`)
      if (over.woken === 'throws') throw new Error('no pane')
      return over.woken
    },
    type: async (session, prompt, stillValid) => {
      if (!stillValid()) return false
      log.push(`type ${session.id}: ${prompt}`)
      return over.typed ?? true
    },
    attachedHere: (agentId) => void log.push(`attached ${agentId}`)
  })
  return { deliver, log }
}

describe('the typed fallback', () => {
  it('types into the terminal that is attached, and wakes nothing', async () => {
    const { deliver, log } = rig({ held: { id: 'held' } })
    expect(await deliver('a1', 'do it', () => true)).toBe(true)
    expect(log).toEqual(['type held: do it'])
  })

  it('with no terminal attached, attaches one and types into it', async () => {
    const { deliver, log } = rig({ woken: { id: 'woken' } })
    expect(await deliver('a1', 'do it', () => true)).toBe(true)
    expect(log).toEqual(['wake a1', 'type woken: do it', 'attached a1'])
  })

  it('says not delivered when the terminal cannot be had', async () => {
    expect(await rig({}).deliver('a1', 'do it', () => true)).toBe(false)
    const thrown = rig({ woken: 'throws' })
    expect(await thrown.deliver('a1', 'do it', () => true)).toBe(false)
    expect(thrown.log).toEqual(['wake a1'])
  })

  it('a delivery cancelled before the attach attaches nothing', async () => {
    const { deliver, log } = rig({ woken: { id: 'woken' } })
    expect(await deliver('a1', 'do it', () => false)).toBe(false)
    expect(log).toEqual([])
  })

  it('a delivery cancelled while the terminal attached types nothing', async () => {
    let valid = true
    const log: string[] = []
    const deliver = reattachDelivery<Term>({
      session: () => undefined,
      wake: async () => {
        valid = false
        return { id: 'woken' }
      },
      type: async (session) => {
        log.push(`type ${session.id}`)
        return true
      },
      attachedHere: () => void log.push('attached')
    })
    expect(await deliver('a1', 'do it', () => valid)).toBe(false)
    expect(log).toEqual(['attached'])
  })

  it('says so when the brief did not go in whole', async () => {
    expect(await rig({ held: { id: 'held' }, typed: false }).deliver('a1', 'do it', () => true)).toBe(false)
  })
})
