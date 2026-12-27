// WHAT BECAME OF EACH KNOCK FOR A DIRECT LINE (rtc-links-log.ts). From 12-21 to 12-27 every
// knock was refused for want of a key and nothing said so
// (postmortem/2026-12-25-a-phone-beside-its-computer-is-still-on-the-relay.md).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RTCPeerConnection } from 'werift'
import { handleMobileApi, type MobileApiDeps } from '../src/main/mobile-api'
import { appendRtcLink, countCandidates, countNear, linkKind, readRtcReport, RTC_LINKS_MAX_BYTES, RTC_REPORT_STEPS_MAX, type RtcLinkEntry, viewerEntry } from '../src/main/rtc-links-log'
import { createRtcHost, RTC_BRIDGE_LABEL, type RtcHostDeps } from '../src/main/rtc-peer'
import { sealProofHeaders, SEALED_V2_HEADER } from '../src/main/seal-proof'

const cleanup: Array<() => unknown> = []
afterEach(async () => {
  for (const run of cleanup.splice(0)) await run()
})

const until = async (what: () => boolean): Promise<void> => {
  for (const deadline = Date.now() + 8_000; !what() && Date.now() < deadline; ) await new Promise((r) => setTimeout(r, 20))
}

const hostWith = (deps: Partial<RtcHostDeps> = {}) => {
  const steps: RtcLinkEntry[] = []
  const host = createRtcHost({ hosts: () => ['127.0.0.1'], deviceId: () => 'mac-1', record: (step) => void steps.push(step), ...deps })
  cleanup.push(() => host.close())
  return { host, steps }
}

const phoneOffer = async () => {
  const phone = new RTCPeerConnection({ iceServers: [], iceAdditionalHostAddresses: ['127.0.0.1'], iceUseIpv6: false })
  cleanup.push(() => phone.close())
  phone.createDataChannel(RTC_BRIDGE_LABEL)
  await phone.setLocalDescription(await phone.createOffer())
  await new Promise((r) => setTimeout(r, 300))
  return { phone, sdp: phone.localDescription!.sdp }
}

describe('kinds, never addresses', () => {
  const line = (host: string, type: string): string => `a=candidate:1 1 udp 2130706431 ${host} 50000 typ ${type}`

  it('counts candidates by the network their address is on', () => {
    const hosts = ['192.168.2.40', '10.0.0.9', '100.68.81.64', '100.128.0.1', '8.8.4.4', '127.0.0.1', 'f0e1.local', 'fd7a::1', '169.254.1.1']
    const sdp = ['v=0', ...hosts.map((host) => line(host, 'host')), line('8.8.4.4', 'srflx'), line('8.8.4.4', 'relay'), 'a=end-of-candidates'].join('\r\n')
    expect(countCandidates(sdp)).toEqual({ lan: 2, tailnet: 1, public: 2, loopback: 1, name: 1, other: 2, srflx: 1, relay: 1 })
    expect(countCandidates('v=0')).toEqual({})
  })

  it('counts theirs that are on a network of ours, by its own mask', () => {
    const home = { address: '192.168.2.40', netmask: '255.255.255.0' }
    const office = { address: '10.20.129.7', netmask: '255.255.240.0' }
    const sdp = [...['192.168.2.77', '192.168.3.77', '10.20.143.9', '10.20.144.9', 'f0e1.local', 'fd7a::1'].map((host) => line(host, 'host')), line('192.168.2.78', 'srflx')].join('\r\n')
    expect(countNear(sdp, [home])).toBe(1)
    expect(countNear(sdp, [home, office])).toBe(2)
    // A tunnel's address is a network of one, and no mask is no network.
    expect(countNear(sdp, [{ address: '192.168.2.40', netmask: '255.255.255.255' }, { address: '192.168.2.40', netmask: '0.0.0.0' }])).toBe(0)
    expect(countNear(sdp, [])).toBe(0)
  })

  it('names a link by its kind', () => {
    expect(['192.168.2.40', '100.68.81.64', 'direct:stun', 'turn:hkg-1', null].map(linkKind)).toEqual(['lan', 'tailnet', 'stun', 'turn', 'unknown'])
  })
})

describe('the steps of a knock', () => {
  it('answered, opened, ended', async () => {
    const { host, steps } = hostWith({ silentMs: 200, networks: () => [{ address: '127.0.0.1', netmask: '255.0.0.0' }] })
    const { phone, sdp } = await phoneOffer()
    await phone.setRemoteDescription({ type: 'answer', sdp: (await host.answer(sdp))! })
    await until(() => steps.length === 3)
    expect(steps).toMatchObject([
      { knock: 1, step: 'answered', stage: 'plain', near: 1, ours: { loopback: 1 } },
      { knock: 1, step: 'opened', via: 'loopback' },
      { knock: 1, step: 'ended', why: 'silent', connection: 'connected' }
    ])
    expect(JSON.stringify(steps)).not.toMatch(/\d+\.\d+\.\d+\.\d+/)
  }, 15_000)

  it('answered and never opened says the state it was left in', async () => {
    // A network of this machine's that it offers no address on does not count.
    const { host, steps } = hostWith({ ttlMs: 500, networks: () => [{ address: '127.0.0.9', netmask: '255.0.0.0' }] })
    const { sdp } = await phoneOffer()
    await host.answer(sdp, { stun: true })
    await until(() => steps.length === 2)
    expect(steps).toMatchObject([{ step: 'answered', stage: 'stun', near: 0 }, { knock: 1, step: 'ended', why: 'never opened' }])
    expect((steps[1] as { connection: string }).connection).not.toBe('connected')
  }, 15_000)

  it('refused, with why, once', async () => {
    const none = hostWith({ hosts: () => [] })
    await none.host.answer('v=0', { turn: true })
    expect(none.steps).toEqual([{ knock: 1, step: 'refused', why: 'no address', stage: 'turn' }])
    const out = hostWith({ deviceId: () => null })
    await out.host.answer('v=0')
    expect(out.steps).toEqual([{ knock: 1, step: 'refused', why: 'no account', stage: 'plain' }])
    const bad = hostWith()
    await expect(bad.host.answer('not an sdp')).rejects.toThrow()
    expect(bad.steps).toEqual([{ knock: 1, step: 'refused', why: 'bad offer', stage: 'plain' }])
  })
})

const sealed = { ...sealProofHeaders(), [SEALED_V2_HEADER]: '1' }
const key = { authorization: 'Bearer the-key' }
/** The machine's API with this WebRTC end: posts to one of its paths, the status back. */
const route = async (rtc: object, at: string): Promise<(headers: Record<string, string>, body: unknown) => Promise<number>> => {
  const deps = { pairingToken: 'the-key', turns: { list: () => [] }, rtc } as unknown as MobileApiDeps
  const server = http.createServer((req, res) => void handleMobileApi(req, res, new URL(req.url ?? '/', 'http://localhost'), deps))
  cleanup.push(() => new Promise((resolve) => server.close(resolve)))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${at}`
  return async (headers, body) => (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', connection: 'close', ...headers }, body: JSON.stringify(body) })).status
}

describe('a knock the route turns away', () => {
  it('is recorded when it came sealed or from the owner, and never for a stranger', async () => {
    const refused: string[] = []
    const post = await route({ answer: async () => 'v=0', refused: (why: string) => void refused.push(why) }, '/api/rtc/offer')
    // What every Go client did.
    expect(await post(sealed, { sdp: 'v=0' })).toBe(401)
    expect(await post(key, { sdp: 'v=0' })).toBe(403)
    expect(await post({ ...sealed, ...key }, {})).toBe(400)
    expect(refused).toEqual(['no key', 'not sealed', 'no offer'])
    expect(await post({}, { sdp: 'v=0' })).toBe(401)
    expect(await post({ ...sealed, ...key }, { sdp: 'v=0' })).toBe(200)
    expect(refused).toHaveLength(3)
  })
})

describe('what the device that knocked says', () => {
  const missed = { step: 'missed', ago: 3, stage: 'stun', why: 'ice', ms: 6200, ice: 'checking', connection: 'connecting' }
  const open = { step: 'open', ago: 0, via: 'lan', s: 60, rtt50: 4, rttMax: 31 }
  const ended = { step: 'ended', ago: 1, why: 'silent', via: 'tailnet', s: 900 }

  it('is known words and whole numbers, or refused whole', () => {
    expect(readRtcReport({ steps: [missed, open, ended] })).toEqual([missed, open, ended])
    const wrong: unknown[] = [
      { ...missed, why: '192.168.2.40' }, { ...ended, why: 'ice' }, { ...open, why: 'silent' }, { ...open, via: '192.168.2.40' }, { ...missed, note: 'x' },
      { ...missed, constructor: 'x' }, { ...missed, ms: 1.5 }, { ...missed, ms: '12' }, { ...missed, ago: -1 }, { step: 'missed' }, { ...missed, step: 'answered' }, { ...missed, ice: ['new'] }, null, 'missed', [missed]
    ]
    for (const step of wrong) expect(readRtcReport({ steps: [missed, step] }), JSON.stringify(step)).toBeNull()
    for (const body of [null, [], {}, { steps: [] }, { steps: 'x' }, { steps: Array.from({ length: RTC_REPORT_STEPS_MAX + 1 }, () => open) }]) expect(readRtcReport(body)).toBeNull()
  })

  it('is written at the time it happened', () => {
    expect(viewerEntry({ step: 'missed', ago: 3, why: 'ice' }, 10_000)).toEqual({ at: '1970-01-01T00:00:07.000Z', from: 'viewer', step: 'missed', why: 'ice' })
  })

  it('goes in at the offer\'s gate: the owner\'s key, inside a sealed session', async () => {
    const told: unknown[] = []
    const post = await route({ answer: async () => 'v=0', reported: (steps: unknown) => void told.push(steps) }, '/api/rtc/report')
    expect(await post(sealed, { steps: [open] })).toBe(401)
    expect(await post(key, { steps: [open] })).toBe(403)
    expect(await post({ ...sealed, ...key }, { steps: [{ ...open, via: '10.0.0.1' }] })).toBe(400)
    // Too long to be a report: cut off, or refused.
    expect(await post({ ...sealed, ...key }, { steps: [open], pad: 'x'.repeat(20_000) }).catch(() => 'cut off')).not.toBe(204)
    expect(told).toEqual([])
    expect(await post({ ...sealed, ...key }, { steps: [open] })).toBe(204)
    expect(told).toEqual([[open]])
  })
})

describe('the file', () => {
  it('takes a line a step, and starts again past its size', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rtc-links-'))
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
    const file = path.join(dir, 'logs', 'rtc-links.jsonl')
    appendRtcLink({ step: 'refused', why: 'no key' }, file)
    appendRtcLink({ knock: 2, step: 'opened', via: 'lan', ms: 40 }, file)
    const lines = readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    expect(lines).toMatchObject([{ step: 'refused', why: 'no key' }, { knock: 2, via: 'lan' }])
    expect(Date.parse(lines[0].at)).toBeGreaterThan(0)
    writeFileSync(file, 'x'.repeat(RTC_LINKS_MAX_BYTES + 1))
    appendRtcLink({ step: 'refused', why: 'no key' }, file)
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(1)
    expect(readFileSync(`${file}.1`, 'utf8')).toHaveLength(RTC_LINKS_MAX_BYTES + 1)
  })
})
