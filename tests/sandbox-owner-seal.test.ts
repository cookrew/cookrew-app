import { describe, expect, it } from 'vitest'
import { createSandboxOwnerSeal } from '../src/main/sandbox-owner-seal'

const MAC = '53ab5b71-1430-891d-a7ce-2e3d6f3856bc'

function storeOf() {
  const live = new Set<string>()
  let minted = 0
  const admitted = {
    admitted: [] as string[],
    admit: ({ deviceId }: { deviceId: string }) => {
      admitted.admitted.push(deviceId)
      const token = `t${++minted}`
      live.add(token)
      return { device: { deviceId, admittedAt: 0, lastSeenAt: 0 }, token }
    },
    accepts: (token: string) => live.has(token),
    forget: (token: string) => live.delete(token)
  }
  return admitted
}

describe('a sandbox lets its own computers in sealed, with no pairing', () => {
  it('opens every route to a let-in peer, under one token of its own', () => {
    const store = storeOf()
    const seal = createSandboxOwnerSeal({ inSandbox: true, admits: (id) => id === MAC, admitted: store })
    expect(seal.http(MAC)).toBe(true)
    const token = seal.credential(MAC)
    expect(token).toBe('t1')
    expect(seal.credential(MAC)).toBe('t1')
    expect(store.admitted).toEqual([MAC])
  })

  it('admits it again once the token no longer opens this machine', () => {
    const store = storeOf()
    const seal = createSandboxOwnerSeal({ inSandbox: true, admits: () => true, admitted: store })
    store.forget(seal.credential(MAC) as string)
    expect(seal.credential(MAC)).toBe('t2')
  })

  it('opens nothing outside a sandbox, or to a peer not let in', () => {
    const store = storeOf()
    const desk = createSandboxOwnerSeal({ inSandbox: false, admits: () => true, admitted: store })
    expect(desk.http(MAC)).toBe(false)
    expect(desk.credential(MAC)).toBeNull()
    const stranger = createSandboxOwnerSeal({ inSandbox: true, admits: () => false, admitted: store })
    expect(stranger.credential(MAC)).toBeNull()
    expect(store.admitted).toEqual([])
  })

  it('says no when the device cannot be recorded', () => {
    const seal = createSandboxOwnerSeal({
      inSandbox: true,
      admits: () => true,
      admitted: {
        admit: () => {
          throw new Error('disk full')
        },
        accepts: () => false
      }
    })
    expect(seal.credential(MAC)).toBeNull()
  })
})
