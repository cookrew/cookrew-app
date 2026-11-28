// A MINIMAL WEBSOCKET CLIENT (RFC 6455) for Alma's /ws/threads. Two uses:
// stopping a running generation (`stop_generation`, the only stop there is),
// and HEARING the thread change: Alma broadcasts every thread's events on it
// ({type, data, timestamp}: message_added, thread_generating,
// generation_completed, …), which is how a turn the person starts in the Alma
// app wakes the host's sync at once instead of at its next idle poll.
//
// The socket must keep draining: Alma closes a client that falls too far
// behind (canSendTo, 0.4.1197). So every frame is read whole and handed on as
// text; a message larger than MAX_MESSAGE is cut to its head (an event names
// its thread near the start) rather than held. The host runs on the app's own
// Node (Electron-as-node 20), which has no global WebSocket.

import { createHash, randomBytes } from 'node:crypto'
import { connect } from 'node:net'

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_MESSAGE = 1 << 20

/** A masked client frame (every client frame is masked). */
function frame(opcode, payload) {
  const mask = randomBytes(4)
  const head = [0x80 | opcode]
  if (payload.length < 126) head.push(0x80 | payload.length)
  else if (payload.length < 65536) head.push(0x80 | 126, payload.length >> 8, payload.length & 0xff)
  else head.push(0x80 | 127, 0, 0, 0, 0, payload.length >>> 24, (payload.length >> 16) & 0xff, (payload.length >> 8) & 0xff, payload.length & 0xff)
  const masked = Buffer.from(payload)
  for (let i = 0; i < masked.length; i += 1) masked[i] ^= mask[i % 4]
  return Buffer.concat([Buffer.from(head), mask, masked])
}

/**
 * Reads server frames off a byte stream: `push(chunk)` returns nothing and
 * calls `onFrame(opcode, fin, payload)` for each whole frame.
 */
export function frameReader(onFrame) {
  let pending = Buffer.alloc(0)
  return (chunk) => {
    pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk])
    for (;;) {
      if (pending.length < 2) return
      const fin = (pending[0] & 0x80) !== 0
      const opcode = pending[0] & 0x0f
      const masked = (pending[1] & 0x80) !== 0
      const len7 = pending[1] & 0x7f
      const extra = len7 === 126 ? 2 : len7 === 127 ? 8 : 0
      const head = 2 + extra + (masked ? 4 : 0)
      if (pending.length < head) return
      const length = len7 === 126 ? pending.readUInt16BE(2) : len7 === 127 ? Number(pending.readBigUInt64BE(2)) : len7
      if (pending.length < head + length) return
      let payload = pending.subarray(head, head + length)
      if (masked) {
        const mask = pending.subarray(2 + extra, 2 + extra + 4)
        payload = Buffer.from(payload).map((byte, i) => byte ^ mask[i % 4])
      }
      pending = pending.subarray(head + length)
      onFrame(opcode, fin, payload)
    }
  }
}

/**
 * Open a WebSocket to `url` (`ws://host:port/path`). Resolves with
 * `{ send(value), close() }` once the handshake is accepted; rejects on any
 * failure, so a caller can say "the server refused" rather than hang.
 * `onMessage(text)` hears each text message; `onClose()` hears the socket go.
 */
export function connectWebSocket(url, { timeoutMs = 5000, onMessage, onClose } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const key = randomBytes(16).toString('base64')
    const socket = connect({ host: target.hostname, port: Number(target.port || 80) })
    let settled = false
    let closed = false
    let head = Buffer.alloc(0)
    const fail = (error) => {
      if (settled) return
      settled = true
      socket.destroy()
      reject(error)
    }
    const gone = () => {
      if (closed) return
      closed = true
      try { onClose?.() } catch { /* a listener's fault is not the socket's */ }
    }
    const timer = setTimeout(() => fail(new Error('the WebSocket handshake timed out')), timeoutMs)
    socket.on('error', fail)
    socket.once('connect', () => {
      socket.write(
        `GET ${target.pathname}${target.search} HTTP/1.1\r\n` +
          `Host: ${target.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
      )
    })
    socket.on('data', (chunk) => {
      head = Buffer.concat([head, chunk])
      const end = head.indexOf('\r\n\r\n')
      if (end < 0) return
      const response = head.subarray(0, end).toString('latin1')
      const rest = head.subarray(end + 4)
      if (!/^HTTP\/1\.1 101/.test(response)) return fail(new Error(`the WebSocket was refused: ${response.split('\r\n')[0]}`))
      const accept = /sec-websocket-accept:\s*(\S+)/i.exec(response)?.[1]
      const expected = createHash('sha1').update(key + GUID).digest('base64')
      if (accept !== expected) return fail(new Error('the WebSocket handshake did not verify'))
      clearTimeout(timer)
      settled = true
      // A message may arrive in fragments (opcode 0 continues it, FIN ends it).
      let parts = []
      let size = 0
      const deliver = (payload, fin) => {
        if (size < MAX_MESSAGE) {
          const room = MAX_MESSAGE - size
          parts.push(payload.length > room ? payload.subarray(0, room) : payload)
          size += Math.min(payload.length, room)
        }
        if (!fin) return
        const text = Buffer.concat(parts).toString('utf8')
        parts = []
        size = 0
        try { onMessage?.(text) } catch { /* a listener's fault is not the socket's */ }
      }
      const read = frameReader((opcode, fin, payload) => {
        if (opcode === 0x1 || opcode === 0x0) return deliver(payload, fin)
        if (opcode === 0x9) return void (socket.destroyed || socket.write(frame(0xa, payload)))
        if (opcode === 0x8) {
          if (!socket.destroyed) socket.end(frame(0x8, Buffer.alloc(0)))
          return gone()
        }
        // Binary and pong frames: read and dropped.
      })
      socket.removeAllListeners('data')
      socket.on('data', read)
      socket.removeAllListeners('error')
      socket.on('error', () => undefined)
      socket.on('close', gone)
      if (rest.length > 0) read(rest)
      resolve({
        send(value) {
          if (!socket.destroyed) socket.write(frame(0x1, Buffer.from(JSON.stringify(value), 'utf8')))
        },
        get open() {
          return !closed && !socket.destroyed
        },
        close() {
          if (socket.destroyed) return gone()
          // A close frame (opcode 8), then the socket goes.
          socket.write(frame(0x8, Buffer.alloc(0)))
          socket.end()
          gone()
        }
      })
    })
    socket.on('close', () => {
      if (!settled) fail(new Error('the WebSocket closed before the handshake'))
    })
  })
}
