import { randomBytes } from 'node:crypto'
import dgram from 'node:dgram'
import { isIPv6 } from 'node:net'

/**
 * IS coturn ANSWERING? One STUN Binding request (RFC 5389 §6) over UDP, and
 * its success answer: the cheapest question a TURN server must answer, asked
 * without credentials. A live process that answers nothing is as down as a
 * dead one, and only a question tells the two apart.
 */

const BINDING_REQUEST = 0x0001
const BINDING_SUCCESS = 0x0101
export const STUN_MAGIC_COOKIE = 0x2112a442
const HEADER = 20

/** A Binding request with no attributes: type, length 0, magic cookie, transaction id. */
export function bindingRequest(txn: Buffer): Buffer {
  const message = Buffer.alloc(HEADER)
  message.writeUInt16BE(BINDING_REQUEST, 0)
  message.writeUInt16BE(0, 2)
  message.writeUInt32BE(STUN_MAGIC_COOKIE, 4)
  txn.copy(message, 8, 0, 12)
  return message
}

/** A Binding success answer to the request with this transaction id. */
export function isBindingSuccess(message: Buffer, txn: Buffer): boolean {
  return (
    message.length >= HEADER &&
    message.readUInt16BE(0) === BINDING_SUCCESS &&
    message.readUInt32BE(4) === STUN_MAGIC_COOKIE &&
    message.subarray(8, HEADER).equals(txn.subarray(0, 12))
  )
}

export type ProbeResult = { readonly ok: true; readonly rttMs: number } | { readonly ok: false; readonly error: string }

export interface ProbeTarget {
  readonly host: string
  readonly port: number
}

/** One question, answered or not within `timeoutMs`. Never throws. */
export function probeStun(target: ProbeTarget, timeoutMs: number): Promise<ProbeResult> {
  return new Promise((resolve) => {
    const txn = randomBytes(12)
    const socket = dgram.createSocket(isIPv6(target.host) ? 'udp6' : 'udp4')
    const began = performance.now()
    let settled = false
    const finish = (result: ProbeResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.close()
      resolve(result)
    }
    const timer = setTimeout(() => finish({ ok: false, error: `no answer in ${timeoutMs} ms` }), timeoutMs)
    // A connected socket hears the ICMP "port unreachable" as ECONNREFUSED: nothing is listening.
    socket.on('error', (error: NodeJS.ErrnoException) => finish({ ok: false, error: error.code ?? error.message }))
    socket.on('message', (message) => {
      if (isBindingSuccess(message, txn)) finish({ ok: true, rttMs: Math.round((performance.now() - began) * 10) / 10 })
    })
    socket.connect(target.port, target.host, () => {
      socket.send(bindingRequest(txn), (error) => {
        if (error) finish({ ok: false, error: (error as NodeJS.ErrnoException).code ?? error.message })
      })
    })
  })
}
