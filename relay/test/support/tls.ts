import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { ecPair, issueLeaf, makeCa, type Ca } from '../../../tests/support/x509-forge'

/**
 * A CERTIFICATE FOR localhost, made per run: a one-off root and a leaf it
 * signed, written where a relay config can point at them. `issue` writes a new
 * leaf over the same files — what a renewal hook does before SIGHUP.
 */

export interface TestTls {
  readonly ca: string
  readonly certFile: string
  readonly keyFile: string
  /** Write a fresh leaf (new key, this serial) over the same two files. */
  readonly issue: (serial: number) => void
}

export function makeTestTls(dir: string): TestTls {
  const ca: Ca = makeCa('Cookrew Relay Test CA')
  const certFile = path.join(dir, 'fullchain.pem')
  const keyFile = path.join(dir, 'privkey.pem')
  const issue = (serial: number): void => {
    const pair = ecPair()
    const now = Date.now()
    const chain = issueLeaf({
      ca,
      spki: pair.publicKey.export({ type: 'spki', format: 'der' }) as Buffer,
      names: ['localhost'],
      serial,
      notBefore: new Date(now - 3_600_000),
      notAfter: new Date(now + 30 * 86_400_000)
    })
    writeFileSync(certFile, chain)
    writeFileSync(keyFile, pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, { mode: 0o600 })
  }
  issue(1)
  return { ca: ca.certificate, certFile, keyFile, issue }
}
