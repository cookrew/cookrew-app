// ROOM COLLABORATION (owner, 2026-12-01): a Room is shared work, not chat —
// members `@agent` in the same agent's CHAT — but only once the OWNER turns it
// on, from the owner's own paired side, after an honest warning, and only on a
// Cookrew Cloud hosted sandbox the REGISTRY says is hosted (never the sandbox's
// own say-so). Default off; any doubt is off.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoomCollab, roomHostedVerdict, ROOM_COLLAB_ACK, ROOM_COLLAB_DEADLINE_MS, type HostedVerdict } from '../src/main/room/room-collab'
import { buildAgentPrompt, createRoomAgent, notRunText } from '../src/main/room/room-agent'
import { createRoomLog } from '../src/main/room/room-log'
import type { RoomAuthor, RoomMessage } from '../src/shared/room'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'room-collab-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const store = (hosted: () => Promise<HostedVerdict> = async () => 'verified', file = path.join(dir, 'collab.json')) => createRoomCollab({ file, hosted: () => hosted() })

describe('the owner’s consent, as the sandbox keeps it', () => {
  it('is off by default, and off when its file cannot be read', async () => {
    expect(await store().state()).toMatchObject({ consent: false, on: false })
    writeFileSync(path.join(dir, 'collab.json'), '{"on": tru')
    expect(await store().state()).toMatchObject({ consent: false, on: false })
    writeFileSync(path.join(dir, 'collab.json'), JSON.stringify({ on: 'yes', ack: ROOM_COLLAB_ACK }))
    expect(await store().state()).toMatchObject({ consent: false, on: false })
  })

  it('turns on only with the warning acknowledged, on a sandbox the registry says is hosted', async () => {
    const collab = store()
    expect(await collab.set(true, 'drej', undefined)).toMatchObject({ ok: false, status: 400 })
    expect(await collab.set(true, 'drej', 'room-collab/0')).toMatchObject({ ok: false, status: 400 })
    expect((await collab.state()).on).toBe(false)
    const on = await collab.set(true, 'drej', ROOM_COLLAB_ACK)
    expect(on).toMatchObject({ ok: true })
    expect(await collab.state()).toMatchObject({ consent: true, hosted: 'verified', on: true, by: 'drej' })
    // Kept on disk, private, as the owner's own words.
    expect(JSON.parse(readFileSync(path.join(dir, 'collab.json'), 'utf8'))).toMatchObject({ on: true, by: 'drej', ack: ROOM_COLLAB_ACK })
  })

  it('refuses to turn on where the registry does not say hosted, or cannot be asked; and is off there even with consent', async () => {
    for (const verdict of ['not_hosted', 'unknown'] as const) {
      expect(await store(async () => verdict).set(true, 'drej', ROOM_COLLAB_ACK), verdict).toMatchObject({ ok: false, status: 409 })
    }
    await store().set(true, 'drej', ROOM_COLLAB_ACK)
    expect(await store(async () => 'not_hosted').state()).toMatchObject({ consent: true, on: false })
    expect(await store(async () => { throw new Error('registry down') }).state()).toMatchObject({ consent: true, hosted: 'unknown', on: false })
  })

  it('a registry that hangs is unknown after the deadline: off, never on', async () => {
    vi.useFakeTimers()
    try {
      const collab = store()
      await collab.set(true, 'drej', ROOM_COLLAB_ACK)
      const hanging = store(() => new Promise(() => undefined))
      const read = hanging.state()
      await vi.advanceTimersByTimeAsync(ROOM_COLLAB_DEADLINE_MS)
      expect(await read).toMatchObject({ hosted: 'unknown', on: false })
    } finally {
      vi.useRealTimers()
    }
  })

  it('turns off at any time, whatever the registry says', async () => {
    await store().set(true, 'drej', ROOM_COLLAB_ACK)
    const down = store(async () => 'unknown')
    expect(await down.set(false, 'drej', undefined)).toMatchObject({ ok: true })
    expect(await store().state()).toMatchObject({ consent: false, on: false })
  })

  it('a consent that cannot be written is not on', async () => {
    const collab = store(async () => 'verified', path.join(dir, 'missing', 'deeper', '\u0000bad', 'collab.json'))
    expect(await collab.set(true, 'drej', ROOM_COLLAB_ACK)).toMatchObject({ ok: false, status: 503 })
    expect((await collab.state()).on).toBe(false)
  })
})

const MIRA: RoomAuthor = { username: 'mira', role: 'guest' }
const DREJ: RoomAuthor = { username: 'drej', role: 'owner' }
const msg = (id: number, author: RoomAuthor, text: string): RoomMessage => ({ id, at: id, author, text })

describe('the agent in a collaborative room', () => {
  it('reads the whole room’s conversation, each line signed by who said it', () => {
    const history = [msg(1, DREJ, 'we ship friday'), msg(2, MIRA, 'the login test is flaky'), msg(3, MIRA, '@agent fix the login test')]
    const shared = buildAgentPrompt(history, history[2], new Set(), { shared: true })
    expect(shared.split('\n').slice(1)).toEqual(['[@drej] we ship friday', '[@mira] the login test is flaky', '[@mira] @agent fix the login test'])
    // Not shared: the owner's lines only, as before.
    const solo = buildAgentPrompt([msg(1, DREJ, 'we ship friday'), msg(2, MIRA, 'noise'), msg(3, DREJ, '@agent go')], msg(3, DREJ, '@agent go'))
    expect(solo).not.toContain('mira')
  })

  it('a member’s @agent is queued, checked before it runs, and asked with the room shared and the member’s name', async () => {
    const log = createRoomLog()
    const asked: { prompt: string; asker: RoomAuthor; shared: boolean }[] = []
    const mayRun = vi.fn(async () => ({ ok: true as const, shared: true }))
    const agent = createRoomAgent({ log, ask: async (prompt, asker, options) => (asked.push({ prompt, asker, shared: options?.shared === true }), 'Fixed.'), mayRun })
    log.subscribe((m) => agent.heard(m))
    log.append(MIRA, '@agent fix the login test')
    await agent.idle()
    expect(mayRun).toHaveBeenCalledTimes(1)
    expect(asked).toEqual([{ prompt: expect.stringContaining('[@mira] @agent fix the login test') as unknown as string, asker: MIRA, shared: true }])
    expect(log.latest(1)[0]).toMatchObject({ author: { role: 'agent' }, text: 'Fixed.' })
  })

  it('without a gate, a member’s @agent never runs (fail closed)', async () => {
    const log = createRoomLog()
    const ask = vi.fn(async () => 'x')
    const agent = createRoomAgent({ log, ask })
    log.subscribe((m) => agent.heard(m))
    log.append(MIRA, '@agent do it')
    await agent.idle()
    expect(ask).not.toHaveBeenCalled()
  })

  it('a queued member task the gate refuses at its turn is not run, and the room is told why', async () => {
    const log = createRoomLog()
    let release: (reply: string) => void = () => undefined
    const ask = vi.fn((prompt: string) => (prompt.includes('first') ? new Promise<string>((resolve) => (release = resolve)) : Promise.resolve('ran')))
    let allowed = true
    const agent = createRoomAgent({ log, ask, mayRun: async () => (allowed ? { ok: true, shared: true } : { ok: false, why: 'collaboration_off' }) })
    log.subscribe((m) => agent.heard(m))
    log.append(MIRA, '@agent first')
    await new Promise((resolve) => setTimeout(resolve, 0))
    log.append(MIRA, '@agent second')
    // The owner turns collaboration off while the first runs: the second, already queued, must not run.
    allowed = false
    release('done')
    await agent.idle()
    expect(ask).toHaveBeenCalledTimes(1)
    expect(log.after(0).map((one) => one.text)).toContain(notRunText('collaboration_off', 'mira'))
  })
})

describe('hosted, as only the registry may say it (roomHostedVerdict)', () => {
  const self = { username: 'drej', deviceId: 'sb-1' }
  const order = { orderId: 'ord-1', account: 'cookrew-cloud' }
  const row = (sandbox: Record<string, unknown> | undefined, id = 'sb-1') => ({ ok: true as const, value: [{ id, name: 'Sandbox', sandbox } as never] })
  const good = { by: 'h', at: 1, roomId: 'room-1', roomOwner: 'drej', roomState: 'open', hostedBy: { account: 'cookrew-cloud', orderId: 'ord-1' } }

  it('verified only for this device’s row, marked hosted for THIS order, its room this owner’s and open', () => {
    expect(roomHostedVerdict(row(good), self, order)).toBe('verified')
  })

  it('not hosted for any mismatch, never self-declared', () => {
    for (const [what, sandbox] of [
      ['no sandbox mark', undefined],
      ['no hosted mark (self-hosted)', { ...good, hostedBy: undefined }],
      ['another order', { ...good, hostedBy: { account: 'cookrew-cloud', orderId: 'ord-2' } }],
      ['another provider', { ...good, hostedBy: { account: 'someone', orderId: 'ord-1' } }],
      ['another owner’s room', { ...good, roomOwner: 'mira' }],
      ['an ended room', { ...good, roomState: 'ended' }],
      ['no room', { ...good, roomId: undefined }]
    ] as const) {
      expect(roomHostedVerdict(row(sandbox as Record<string, unknown> | undefined), self, order), what).toBe('not_hosted')
    }
  })

  it('unknown when it cannot say: signed out, the registry silent, this device not on the list, no room state', () => {
    expect(roomHostedVerdict(row(good), null, order)).toBe('unknown')
    expect(roomHostedVerdict({ ok: false, reason: 'offline' } as never, self, order)).toBe('unknown')
    expect(roomHostedVerdict(row(good, 'another-device'), self, order)).toBe('unknown')
    expect(roomHostedVerdict(row({ ...good, roomState: undefined }), self, order)).toBe('unknown')
  })
})

describe('what the owner and the members are told', () => {
  it('the owner sees every risk before the switch, which stays shut until they confirm on a verified sandbox', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { RoomCollabPanel } = await import('../src/renderer/src/room-chat/RoomCollabPanel')
    const { ROOM_CHAT_COPY } = await import('../src/shared/room-chat')
    const off = renderToStaticMarkup(<RoomCollabPanel api={{}} deviceId="sb-1" initial={{ consent: false, hosted: 'verified', on: false }} />)
    for (const line of ROOM_CHAT_COPY.collabWarning) expect(off).toContain(line.replace(/'/g, '&#x27;'))
    expect(off).toContain('any command')
    expect(off).toContain('credentials')
    expect(off).toContain('signed in')
    expect(off).toContain('credit')
    expect(off).toContain('end the sandbox')
    expect(off).toMatch(/<button[^>]*disabled=""[^>]*>TURN ON COLLABORATION<\/button>/)
    const elsewhere = renderToStaticMarkup(<RoomCollabPanel api={{}} deviceId="sb-1" initial={{ consent: false, hosted: 'not_hosted', on: false }} />)
    expect(elsewhere).toContain(ROOM_CHAT_COPY.collabNotHosted)
    expect(elsewhere).toMatch(/<button[^>]*disabled=""[^>]*>TURN ON COLLABORATION<\/button>/)
    const on = renderToStaticMarkup(<RoomCollabPanel api={{}} deviceId="sb-1" initial={{ consent: true, hosted: 'verified', on: true }} />)
    expect(on).toContain('TURN OFF')
    expect(on).toContain(ROOM_CHAT_COPY.collabRevoke)
  })

  it('members are told plainly when the agent works for everyone, and what is shared', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { MemberCanvas } = await import('../src/renderer/src/room-chat/MemberRoomView')
    const { ROOM_CHAT_COPY } = await import('../src/shared/room-chat')
    const html = renderToStaticMarkup(<MemberCanvas owner="anvztor" deviceId="sb-1" cards={[]} closed={false} collab api={{}} chat={null} />)
    expect(html).toContain(ROOM_CHAT_COPY.memberLedeCollab('anvztor').replace(/'/g, '&#x27;'))
    const plain = renderToStaticMarkup(<MemberCanvas owner="anvztor" deviceId="sb-1" cards={[]} closed={false} api={{}} chat={null} />)
    expect(plain).toContain('only @anvztor asks the agent')
  })
})
