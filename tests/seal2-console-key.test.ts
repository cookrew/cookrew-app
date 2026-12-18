import { generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { acceptDeviceHandshake, deviceIdOf, startDeviceHandshake, type ConsoleKey, type DeviceSigner, type PeerSigner } from '../src/shared/seal2/handshake'
import { verifyDevice } from '../src/main/seal-device'
import { deviceIdFor, signWithDevice, mintDeviceKey, type AccountFile } from '../src/main/account-v2'

/** A console's key as the phone app holds it (console/device.go): P-256, signing r‖s. */
async function consoleSigner(): Promise<PeerSigner> {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const { x, y } = publicKey.export({ format: 'jwk' }) as { x: string; y: string }
  const jwk: ConsoleKey = { kty: 'EC', crv: 'P-256', x, y }
  return {
    deviceId: await deviceIdOf(jwk),
    jwk,
    sign: async (message) => sign('sha256', Buffer.from(message, 'utf8'), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')
  }
}

/** A desktop's (a sandbox's) Ed25519 signer, as account-v2.ts makes one. */
function desktopSigner(): DeviceSigner {
  const { privateKeyJwk, publicKeyJwk } = mintDeviceKey()
  const { kty, crv, x } = publicKeyJwk as { kty: 'OKP'; crv: 'Ed25519'; x: string }
  const deviceId = deviceIdFor({ kty, crv, x })
  const account = { privateKeyJwk, publicKeyJwk, deviceId } as unknown as AccountFile
  return { deviceId, jwk: { kty, crv, x }, sign: async (message) => signWithDevice(account, message) }
}

describe('a console dials a sandbox in device mode with its P-256 key', () => {
  it('opens a session both ends agree on, the console proven by its own key', async () => {
    const phone = await consoleSigner()
    const sandbox = desktopSigner()
    const started = await startDeviceHandshake({ self: phone, to: sandbox.deviceId, verify: verifyDevice })
    const accepted = await acceptDeviceHandshake(JSON.parse(JSON.stringify(started.hello)), { self: sandbox, verify: verifyDevice })
    expect(accepted?.peer.deviceId).toBe(phone.deviceId)
    const done = await started.finish(JSON.parse(JSON.stringify(accepted?.accept)))
    expect(done).not.toBeNull()
    expect(await accepted?.confirm(done!.finish)).toBe(true)
    expect(done!.session.id).toBe(accepted!.session.id)
  })

  it('refuses a console key under another id, and a signature of another key', async () => {
    const phone = await consoleSigner()
    const other = await consoleSigner()
    const sandbox = desktopSigner()
    const started = await startDeviceHandshake({ self: phone, to: sandbox.deviceId, verify: verifyDevice })
    const posing = { ...started.hello, from: other.deviceId }
    expect(await acceptDeviceHandshake(posing, { self: sandbox, verify: verifyDevice, keyOf: async () => phone.jwk as never })).toBeNull()

    const forged = await startDeviceHandshake({ self: { ...phone, sign: other.sign }, to: sandbox.deviceId, verify: verifyDevice })
    const accepted = await acceptDeviceHandshake(forged.hello, { self: sandbox, verify: verifyDevice })
    const done = await forged.finish(accepted?.accept)
    expect(await accepted?.confirm(done!.finish)).toBe(false)
  })

  it('reads no other curve', async () => {
    const phone = await consoleSigner()
    const sandbox = desktopSigner()
    const started = await startDeviceHandshake({ self: phone, to: sandbox.deviceId, verify: verifyDevice })
    const p384 = { ...started.hello, jwk: { ...(started.hello.jwk as ConsoleKey), crv: 'P-384' } }
    expect(await acceptDeviceHandshake(p384, { self: sandbox, verify: verifyDevice })).toBeNull()
  })
})
