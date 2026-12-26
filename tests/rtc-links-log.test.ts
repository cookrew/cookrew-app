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
import { appendRtcLink, countCandidates, linkKind, RTC_LINKS_MAX_BYTES, type RtcLinkStep } from '../src/main/rtc-links-log'
import { createRtcHost, RTC_BRIDGE_LABEL, type RtcHostDeps } from '../src/main/rtc-peer'
import { sealProofHeaders, SEALED_V2_HEADER } from '../src/main/seal-proof'

type Step = RtcLinkStep & { readonly knock?: number }

const cleanup: Array<() => unknown> = []
afterEach(async () => {
  for (const run of cleanup.splice(0)) await run()
})

const until = async (what: () => boolean): Promise<void> => {
  for (const deadline = Date.now() + 8_000; !what() && Date.now() < deadline; ) await new Promise((r) => setTimeout(r, 20))
}

const hostWith = (deps: Partial<RtcHostDeps> = {}) => {
  const steps: Step[] = []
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

  it('names a link by its kind', () => {
    expect(['192.168.2.40', '100.68.81.64', 'direct:stun', 'turn:hkg-1', null].map(linkKind)).toEqual(['lan', 'tailnet', 'stun', 'turn', 'unknown'])
  })
})

describe('the steps of a knock', () => {
  it('answered, opened, ended', async () => {
    const { host, steps } = hostWith({ silentMs: 200 })
    const { phone, sdp } = await phoneOffer()
    await phone.setRemoteDescription({ type: 'answer', sdp: (await host.answer(sdp))! })
    await until(() => steps.length === 3)
    expect(steps).toMatchObject([
      { knock: 1, step: 'answered', stage: 'plain', ours: { loopback: 1 } },
      { knock: 1, step: 'opened', via: 'loopback' },
      { knock: 1, step: 'ended', why: 'silent', connection: 'connected' }
    ])
    expect(JSON.stringify(steps)).not.toMatch(/\d+\.\d+\.\d+\.\d+/)
  }, 15_000)

  it('answered and never opened says the state it was left in', async () => {
    const { host, steps } = hostWith({ ttlMs: 500 })
    const { sdp } = await phoneOffer()
    await host.answer(sdp, { stun: true })
    await until(() => steps.length === 2)
    expect(steps).toMatchObject([{ step: 'answered', stage: 'stun' }, { knock: 1, step: 'ended', why: 'never opened' }])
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

describe('a knock the route turns away', () => {
  it('is recorded when it came sealed or from the owner, and never for a stranger', async () => {
    const refused: string[] = []
    const deps = { pairingToken: 'the-key', turns: { list: () => [] }, rtc: { answer: async () => 'v=0', refused: (why: string) => void refused.push(why) } } as unknown as MobileApiDeps
    const server = http.createServer((req, res) => void handleMobileApi(req, res, new URL(req.url ?? '/', 'http://localhost'), deps))
    cleanup.push(() => new Promise((resolve) => server.close(resolve)))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/rtc/offer`
    const sealed = { ...sealProofHeaders(), [SEALED_V2_HEADER]: '1' }
    const key = { authorization: 'Bearer the-key' }
    const post = async (headers: Record<string, string>, body: unknown): Promise<number> =>
      (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', connection: 'close', ...headers }, body: JSON.stringify(body) })).status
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
