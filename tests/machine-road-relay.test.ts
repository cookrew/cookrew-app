import { createServer } from 'node:http'
import { describe, expect, it } from 'vitest'
import { createAccountPairDoor } from '../src/main/account-pair'
import { handleAccountPairRoutes } from '../src/main/account-pair-routes'
import { createAdmittedDeviceStore } from '../src/main/admitted-devices'
import { machineDeviceHttp } from '../src/main/machine-device-http'
import { createMachineGuestDoor } from '../src/main/machine-guest'
import { createMachineRoad } from '../src/main/machine-road'
import { respondJson } from '../src/main/mobile-http'
import { takeRelayDevice } from '../src/main/relay-device'
import { cameOverRelayLine, sealProofHeaders } from '../src/main/seal-proof'
import { createSealPeers } from '../src/main/seal-peers'
import { verifyV2Grant, type V2KeyMaterial } from '../src/main/v2-call-token'
import { GRANT_PATHS, PAIR_PATHS, pairTranscript, type PairAnswer, type PairChallenge } from '../src/shared/account-pair'
import { RELAY_SESSION_HEADER } from '../src/shared/machine-relay'
import { fakeAccount, tempBase } from './support/idv2'
import { isSealPath, loopbackDialer, routeSeal, startRelayWorld, verifyDevice } from './support/seal2-relay-world'

const FLEET = { workspaces: [{ id: 'work', name: 'Linux work' }] }
/** An answer as long as a machine's own are. */
const LONG = { turns: Array.from({ length: 2000 }, (_, n) => ({ terminalId: `terminal-${n}`, state: 'working', words: 'the same words again' })) }
const JSON_HEADERS = { 'content-type': 'application/json' }

describe('device pairing on the sealed relay', () => {
  it('pairs a new device and reads its workspace, while refusing plain requests and keys held by another device', async () => {
    const temp = tempBase()
    const admitted = createAdmittedDeviceStore({ base: temp.base })
    let pairDoor: ReturnType<typeof createAccountPairDoor> | undefined
    let forgotten = false
    const world = await startRelayWorld(
      (terminus) => createServer(async (request, response) => {
        const url = new URL(request.url ?? '/', `http://${request.headers.host}`)
        if (isSealPath(url.pathname)) return routeSeal(request, response, terminus())
        const bridged = takeRelayDevice(request)
        if (cameOverRelayLine(request)) return respondJson(response, 403, { error: 'sealed-only' })
        if (await handleAccountPairRoutes(request, response, url, pairDoor, bridged)) return
        if (url.pathname === '/api/activity') return respondJson(response, 200, LONG)
        respondJson(response, url.pathname === '/api/fleet' ? 200 : 404, FLEET)
      }),
      (port, mac, other) => {
        const admits = (id: string) => id === other.id
        const deps = { admits, forgotten: () => forgotten, admitted }
        return {
          codeFor: () => null,
          dial: loopbackDialer(port, undefined, sealProofHeaders()),
          device: { self: () => mac.signer, verify: verifyDevice, trusted: async (id) => admits(id), admits },
          deviceHttp: (id, method, route, headers) => machineDeviceHttp(deps, id, method, route, headers)
        }
      }
    )
    const caller = world.otherDesktop
    const relayFetch = world.capture(caller.session)
    const peers = createSealPeers({
      self: () => caller.signer,
      verify: verifyDevice,
      relayed: (id, route, init) => relayFetch(`${world.site.origin}/api/m/${id}/${route.replace(/^\//, '')}`, init),
      retryMs: 20
    })
    const road = createMachineRoad({ sealed: peers.fetch })
    const machine = world.macDevice.id
    const send = async (route: string, init?: RequestInit): Promise<Response> => {
      const sent = await road.relayed(machine, route, init)
      if (!sent.ok) throw new Error(sent.reason)
      return sent.response
    }
    const post = (route: string, body: unknown) => send(route, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) })
    try {
      const keys: V2KeyMaterial = await (await fetch(`${world.site.origin}/v2/keys`)).json()
      const account = fakeAccount({ username: 'owner', deviceId: machine })
      pairDoor = createAccountPairDoor({
        account: () => account,
        grants: async (grant) => verifyV2Grant(grant, keys, Date.now()),
        admitted,
        platform: 'linux'
      })
      const plain = await relayFetch(`${world.prefix()}/api/fleet`)
      expect(plain.status).toBe(403)
      await plain.json()
      const fromLine = world.lines.length
      const fromExchange = world.exchanges.length
      expect((await send('api/fleet')).status).toBe(401)
      expect((await send('api/fleet', { headers: { authorization: `Bearer ${admitted.admit({ deviceId: machine, via: 'machine' }).token}` } })).status).toBe(401)

      const grantResponse = await fetch(`${world.site.origin}${GRANT_PATHS.machine}`, {
        method: 'POST',
        headers: { ...JSON_HEADERS, authorization: `Bearer ${caller.session[RELAY_SESSION_HEADER]}` },
        body: JSON.stringify({ password: 'correct horse battery staple' })
      })
      expect(grantResponse.status).toBe(201)
      const { grant } = (await grantResponse.json()) as { grant: string }
      const asking = { device: { deviceId: caller.id, jwk: caller.jwk, name: 'Other Mac' }, grant }
      expect((await post(PAIR_PATHS.begin, { ...asking, grant: 'invalid-grant' })).status).toBe(401)
      const begin = await post(PAIR_PATHS.begin, asking)
      expect(begin.status).toBe(200)
      const { desktopId, nonce, challengeId } = (await begin.json()) as PairChallenge
      expect(desktopId).toBe(machine)
      const sig = await caller.signer.sign(pairTranscript({ desktopId, nonce, challengeId, deviceId: caller.id }))
      const finish = await post(PAIR_PATHS.offer, { ...asking, challengeId, sig })
      expect(finish.status).toBe(200)
      const paired = (await finish.json()) as PairAnswer
      if (!paired.ok) throw new Error('The machine refused pairing')
      const { token } = paired
      expect(admitted.deviceFor(token)).toBe(caller.id)

      const guest = createMachineGuestDoor({ relayed: road.relayed, keyOf: () => token, asset: async () => null, locked: () => false, refused: () => undefined })
      const request = (route = 'fleet') => new Request(`cookrew-machine://${machine}/api/m/${machine}/api/${route}`, { headers: { authorization: `Bearer ${token}` } })
      const answer = await guest.handle(request())
      expect(answer.status).toBe(200)
      expect(await answer.json()).toEqual(FLEET)
      // A long answer crosses the relay compressed, and is read as it was said.
      const crossed = () => world.exchanges.reduce((sum, exchange) => sum + exchange.answered.length, 0)
      const before = crossed()
      expect(await (await guest.handle(request('activity'))).json()).toEqual(LONG)
      expect(crossed() - before).toBeLessThan(JSON.stringify(LONG).length / 5)
      const relayView = world.relayCouldRead(fromLine, fromExchange)
      expect(relayView.includes(grant)).toBe(false)
      expect(relayView.includes(token)).toBe(false)
      expect(relayView.includes('/api/fleet')).toBe(false)

      forgotten = true
      admitted.forget(caller.id)
      expect((await guest.handle(request())).status).toBe(401)
      expect(await road.relayed(machine, PAIR_PATHS.begin, { method: 'POST' })).toEqual({ ok: false, reason: 'offline' })
    } finally {
      peers.close()
      await world.close()
      temp.clean()
    }
  }, 15_000)
})
