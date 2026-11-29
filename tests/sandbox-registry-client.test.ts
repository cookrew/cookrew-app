import { afterEach, describe, expect, it } from 'vitest'
import { Accounts, writeAccount } from '../src/main/account-v2'
import { parseAccountMachines } from '../src/shared/zoom-fleet'
import { fakeAccount, tempBase } from './support/idv2'

/**
 * THE APP'S TWO SANDBOX CALLS ON THE REGISTRY (main/account-v2.ts): a sandbox
 * join code, minted with no step-up, and a sandbox device taken off the account.
 * And the `sandbox` mark on a desktop row, kept for the devices view.
 */

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean()
})

function signedInMac(reply: { status: number; body?: unknown }) {
  const { base, clean } = tempBase()
  cleanups.push(clean)
  writeAccount(fakeAccount({ registry: 'https://registry.test' }), base)
  const asked: { url: string; method: string; body: string; auth: string | null }[] = []
  const accounts = new Accounts({
    base,
    origin: 'https://registry.test',
    deviceName: 'Solis-Core',
    fetch: async (input, init) => {
      asked.push({ url: String(input), method: init?.method ?? 'GET', body: String(init?.body ?? ''), auth: new Headers(init?.headers).get('authorization') })
      return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status, headers: { 'content-type': 'application/json' } })
    }
  })
  return { accounts, asked }
}

describe('mintSandboxJoinCode', () => {
  it('asks for a sandbox code under the session, with no password in the body', async () => {
    const { accounts, asked } = signedInMac({ status: 201, body: { code: 'ABCD-EFGH', url: 'https://cookrew.dev/join#ABCD-EFGH', qr: 'x', expiresAt: 99 } })
    expect(await accounts.mintSandboxJoinCode()).toEqual({ ok: true, value: { code: 'ABCD-EFGH', expiresAt: 99 } })
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({ url: 'https://registry.test/v2/me/join-codes', method: 'POST', auth: 'Bearer session-token' })
    expect(JSON.parse(asked[0].body)).toEqual({ purpose: 'sandbox' })
  })

  it('a machine that is not a proved one is refused, with the registry’s words', async () => {
    const { accounts } = signedInMac({ status: 403, body: { error: 'not_sandbox_host', message: 'Only a proved machine can start sandbox devices.' } })
    expect(await accounts.mintSandboxJoinCode()).toMatchObject({ ok: false, message: 'Only a proved machine can start sandbox devices.' })
  })

  it('an answer with no code is not a code', async () => {
    const { accounts } = signedInMac({ status: 201, body: { expiresAt: 99 } })
    expect(await accounts.mintSandboxJoinCode()).toEqual({ ok: false, reason: 'unknown' })
  })
})

describe('removeSandboxDevice', () => {
  it('deletes the sandbox device by id under the session', async () => {
    const { accounts, asked } = signedInMac({ status: 204 })
    expect(await accounts.removeSandboxDevice('dev/9')).toEqual({ ok: true, value: undefined })
    expect(asked[0]).toMatchObject({ url: 'https://registry.test/v2/me/sandboxes/dev%2F9', method: 'DELETE', auth: 'Bearer session-token' })
  })

  it('a refusal is a refusal', async () => {
    const { accounts } = signedInMac({ status: 403, body: { error: 'not_sandbox_host' } })
    expect((await accounts.removeSandboxDevice('dev-9')).ok).toBe(false)
  })
})

describe('a desktop row’s sandbox mark', () => {
  it('is kept when it is whole, and dropped when it is not', () => {
    const rows = parseAccountMachines(
      [
        { id: 'a', name: 'Sandbox 1', online: true, workspaces: [], sandbox: { by: 'host-1', at: 5 } },
        { id: 'b', name: 'Mac', online: true, workspaces: [] },
        { id: 'c', name: 'Odd', online: true, workspaces: [], sandbox: { by: 7 } }
      ],
      null
    )
    expect(rows?.map((row) => row.sandbox ?? null)).toEqual([{ by: 'host-1', at: 5 }, null, null])
  })
})
