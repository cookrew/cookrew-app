import { X509Certificate } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createSecureContext } from 'node:tls'

/**
 * THE CERTIFICATE AND KEY, READ AND PROVED TO BELONG TOGETHER before a server
 * is handed them — at start, and at every SIGHUP after a renewal. A pair that
 * does not load is an error here, so a reload that would have served nothing
 * keeps the pair it has instead.
 */

export interface TlsMaterial {
  readonly cert: Buffer
  readonly key: Buffer
  /** When the leaf stops being valid, ISO 8601; null when it cannot be read. */
  readonly notAfter: string | null
}

const notAfterOf = (cert: Buffer): string | null => {
  try {
    return new Date(new X509Certificate(cert).validTo).toISOString()
  } catch {
    return null
  }
}

export function readTls(files: { readonly cert: string; readonly key: string }): TlsMaterial {
  const read = (label: string, file: string): Buffer => {
    try {
      return readFileSync(file)
    } catch (error) {
      throw new Error(`tls.${label}: ${file} cannot be read (${(error as NodeJS.ErrnoException).code ?? 'unknown'})`)
    }
  }
  const cert = read('cert', files.cert)
  const key = read('key', files.key)
  try {
    // The same check a TLS server makes, made before the server sees the pair.
    createSecureContext({ cert, key })
  } catch (error) {
    throw new Error(`tls: the certificate and key do not load together (${(error as Error).message})`)
  }
  return { cert, key, notAfter: notAfterOf(cert) }
}
