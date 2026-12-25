// EACH COMPUTER SHARES ITS OWN MODELS ONLY. Two that use each other's Magpie handed each other's
// models back and forth, one name longer at every refresh, until the list no longer fitted Claude
// Code's settings (2026-12-25). The giving end holds its key to its own accounts (own-key.ts); the
// asking end drops what an older Cookrew still sends (own-models.ts) and hides a computer with
// nothing of its own (own-source.ts).
import { describe, expect, it } from 'vitest'
import { accountId, createOwnKey } from '../src/main/magpie-remote/own-key'
import { ownModels } from '../src/main/magpie-remote/own-models'
import { sourceListed, sourceTidied, type OwnSourceDeps } from '../src/main/magpie-remote/own-source'
import type { ProviderEntry, RemoteMagpie } from '../src/main/magpie-remote/remotes'
import { toQuotas } from '../src/main/route/catalog'
import { SEALED_PLACEHOLDER_KEY } from '../src/shared/remote-magpie'

const list = (...ids: string[]) => ({ object: 'list', data: ids.map((id) => ({ id })) })
const MAC = 'MacBook Pro · TenonWorkspace-4651'
const LINUX = 'Linux · Justor-Z370-AORUS-Ultra-Gaming'

describe('the asking end: a list without what came through another computer', () => {
  it('drops this computer’s own models coming back, however deep, and keeps that computer’s own', () => {
    const answer = ownModels(list('codex/gpt-6.2-sol', 'macbook-pro-tenonworkspace-4651/claude/claude-opus-5-6', 'macbook-pro-tenonworkspace-4651/linux-justor-z370-aorus-ultra-gaming/group/smart', 'macbook-pro-tenonworkspace-4651-2/auto/x'), [MAC, LINUX])
    expect(answer).toMatchObject({ own: 1, dropped: 3, body: { object: 'list', data: [{ id: 'codex/gpt-6.2-sol' }] } })
  })

  it('keeps a provider of its own whose name only looks alike, and a provider named as a computer is', () => {
    const ids = ['solis-relay/openai/gpt', 'solis/gpt-6', 'openrouter/anthropic/claude']
    expect(ownModels(list(...ids), ['Solis'])).toMatchObject({ own: 3, dropped: 0 })
  })

  it('says it is no list when it is none', () => {
    for (const body of [null, 'x', {}, { data: 'x' }]) expect(ownModels(body, [MAC])).toBeNull()
  })
})

describe('the giving end: a key held to this computer’s own accounts', () => {
  const PLACE = accountId(SEALED_PLACEHOLDER_KEY)
  const world = (providers: unknown[], accounts?: string[]) => {
    const w = { providers, accounts, quotas: false, ran: [] as string[][], refuse: false }
    const key = createOwnKey({
      readProviders: () => JSON.stringify({ providers: w.providers }),
      readKeys: () => JSON.stringify([{ id: 'other', accounts: ['x/y'] }, { id: 'k1', ...(w.accounts ? { accounts: w.accounts } : {}) }]),
      magpie: async (args) => {
        w.ran.push(args)
        if (w.refuse) return { ok: false, why: 'magpie said no' }
        if (args[1] === 'accounts') w.accounts = args.slice(3)
        if (args[1] === 'quotas') w.quotas = true
        return { ok: true }
      },
      log: () => undefined
    })
    return { w, key }
  }
  const own = { id: 'codex', key: 'sk-own' }
  const remote = (id: string, key: string = SEALED_PLACEHOLDER_KEY) => ({ id, preset: 'remote-magpie', key })

  it('names the account as Magpie does', () => expect(PLACE).toBe('ee6c3bc352'))

  it('keeps every Remote magpie out, once, and asks Magpie nothing after that', async () => {
    const { w, key } = world([own, remote('linux'), remote('byhand', 'sk-magpie-x')])
    expect(await key.held('k1')).toBe(true)
    expect(w.accounts).toEqual([`linux/!${PLACE}`, `byhand/!${accountId('sk-magpie-x')}`])
    expect(w.quotas).toBe(true)
    const ran = w.ran.length
    expect(await key.held('k1')).toBe(true)
    expect(w.ran).toHaveLength(ran)
  })

  it('keeps out a computer connected since, keeps what the owner set, and lets go of one that is gone', async () => {
    const { w, key } = world([own, remote('linux')], ['claude/!mine', `solis/!${PLACE}`])
    expect(await key.held('k1')).toBe(true)
    expect(w.accounts).toEqual(['claude/!mine', `linux/!${PLACE}`])
  })

  it('is not held when Magpie refuses, the key is unknown, or a source has no key to keep out', async () => {
    const refused = world([remote('linux')])
    refused.w.refuse = true
    expect(await refused.key.held('k1')).toBe(false)
    expect(await world([remote('linux')]).key.held('gone')).toBe(false)
    expect(await world([{ id: 'odd', preset: 'remote-magpie' }]).key.held('k1')).toBe(false)
  })

  it('leaves a key as it is where nothing came from another computer', async () => {
    const { w, key } = world([own])
    expect(await key.held('k1')).toBe(true)
    expect(w.ran).toEqual([])
  })
})

describe('another computer as a source here', () => {
  const PEER = 'deviceB0000000000000000000000002'
  const world = (entry: Partial<ProviderEntry> = {}, remote: Partial<RemoteMagpie> = {}) => {
    const w = { entry: { id: 'linux', preset: 'remote-magpie', urls: [`http://127.0.0.1:3428/peer/${PEER}`], name: 'Remote magpie 2', ...entry } as ProviderEntry, quiet: remote.quiet === true, ran: [] as string[], changed: 0 }
    const deps: OwnSourceDeps = {
      store: { list: () => [{ peer: PEER, name: LINUX, providerId: 'linux', at: 'x', acked: true, ...remote, quiet: w.quiet }], markQuiet: (_p, quiet) => void (w.quiet = quiet) },
      entries: async () => [w.entry],
      magpie: async (args) => {
        w.ran.push(args.join(' '))
        if (args[1] === 'models') w.entry = { ...w.entry, hidden: args[3] === 'none' }
        return { ok: true }
      },
      changed: () => void (w.changed += 1),
      log: () => undefined
    }
    return { w, deps }
  }

  it('hides it while it has no model of its own, and shows it once it has', async () => {
    const { w, deps } = world()
    await sourceListed(PEER, 0, deps)
    await sourceListed(PEER, 0, deps)
    expect(w).toMatchObject({ quiet: true, changed: 1, ran: ['provider models linux none'] })
    await sourceListed(PEER, 4, deps)
    expect(w).toMatchObject({ quiet: false, changed: 2, ran: ['provider models linux none', 'provider models linux all'] })
  })

  it('never shows one the owner hid, nor touches a provider that is not Cookrew’s', async () => {
    const hidden = world({ hidden: true })
    await sourceListed(PEER, 0, hidden.deps)
    await sourceListed(PEER, 4, hidden.deps)
    expect(hidden.w.ran).toEqual([])
    const theirs = world({ urls: ['http://10.0.0.2:3425'] })
    await sourceListed(PEER, 0, theirs.deps)
    await sourceTidied(PEER, theirs.deps)
    expect(theirs.w.ran).toEqual([])
  })

  it('names it after the computer and caps its rest, never over the owner’s own', async () => {
    const { w, deps } = world()
    await sourceTidied(PEER, deps)
    expect(w.ran).toEqual([`provider set linux name=${LINUX}`, 'provider limit-rest-cap linux 5m'])
    const theirs = world({ name: 'Basement', restCapped: true })
    await sourceTidied(PEER, theirs.deps)
    expect(theirs.w.ran).toEqual([])
  })
})

describe('another computer in the allowances', () => {
  const failed = (path: string) => `remote magpie's address answered 404 Not Found for http://127.0.0.1:3428/peer/8ecc50fd-9068/v1/magpie/${path}, and 404 Not Found for GET /v1`
  it('is one row in plain words, with no address in it', () => {
    const rows = toQuotas({ data: [{ provider: 'linux', name: LINUX, kind: 'subscription', windows: [], error: failed('quotas/cards') }, { provider: 'linux/~keys', name: LINUX, kind: 'plan', user: 'cook…aled', windows: [], error: failed('limit') }, { provider: 'workbuddy-ai', kind: 'subscription', windows: [], error: 'InternalError' }] })
    expect(rows.map((q) => [q.provider, q.error])).toEqual([['linux', 'Update Cookrew on this computer to see its allowances here.'], ['workbuddy-ai', 'InternalError']])
  })

  it('keeps the limit of the key, where it has one', () => {
    const rows = toQuotas({ data: [{ provider: 'linux', windows: [] }, { provider: 'linux/~keys', kind: 'plan', windows: [{ name: '1 day', used: 40 }] }] })
    expect(rows).toHaveLength(2)
  })
})
