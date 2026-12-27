import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { ensureCert } from '../src/main/cert'
import type { AddressInfo } from 'node:net'
import {
  CLAIM_TTL_MS,
  FORWARD_COOKIE,
  cookiesWithoutOurs,
  createForwardGate,
  hostOnlySetCookie,
  landingPath,
  rewriteLocation,
  type ForwardGate,
  type ForwardGateDeps
} from '../src/main/name-forward'
import { forwardName, forwardTargetOf, splitForwardLabel } from '../src/shared/reach-names'

/**
 * B1 — the Mac's loopback ports under its own trusted names (name-forward.ts).
 * A real upstream on 127.0.0.1, a real gate server in front of it, real
 * requests with the Host a browser would send. TLS is simulated by `tlsName`
 * (the SNI the handshake would carry); the default that refuses plaintext is
 * pinned separately.
 */

const ID = 'abcd1234-aaaa-bbbb-cccc-000000000001'
const ZONE = 'd.cookrew.dev'
const VIA = `192-168-2-40.${ID}.${ZONE}`

interface Seen {
  method?: string
  url?: string
  headers: http.IncomingHttpHeaders
  body: string
}

let upstream: http.Server
let upstreamPort = 0
let last: Seen = { headers: {}, body: '' }
let clock = 1_800_000_000_000
let relayedFlag = false
let published = [VIA, `localhost`, '192.168.2.40']

beforeAll(async () => {
  upstream = http.createServer((request, response) => {
    let body = ''
    request.on('data', (chunk: Buffer) => (body += chunk.toString()))
    request.on('end', () => {
      last = { method: request.method, url: request.url, headers: request.headers, body }
      if (request.url === '/redirect') {
        response.writeHead(302, { location: `http://localhost:${upstreamPort}/landed?x=1` })
        response.end()
        return
      }
      if (request.url === '/stream') {
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write('data: one\n\n')
        setTimeout(() => response.end('data: two\n\n'), 150)
        return
      }
      response.writeHead(200, [
        'content-type',
        'text/plain',
        'set-cookie',
        'sid=1; Domain=cookrew.dev; Path=/; HttpOnly',
        'set-cookie',
        'pref=dark; Path=/',
        'set-cookie',
        `${FORWARD_COOKIE}=forged; Path=/`
      ])
      response.end(`hello ${request.url}`)
    })
  })
  upstream.on('upgrade', (request, socket) => {
    last = { method: request.method, url: request.url, headers: request.headers, body: '' }
    socket.write('HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\n\r\n')
    socket.on('data', (chunk: Buffer) => socket.write(Buffer.concat([Buffer.from('echo:'), chunk])))
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  upstreamPort = (upstream.address() as AddressInfo).port
})

afterAll(() => {
  upstream.close()
})

const hostOfHeader = (request: http.IncomingMessage): string =>
  String(request.headers.host ?? '').toLowerCase().replace(/:\d+$/, '')

function gateWith(over: Partial<ForwardGateDeps> = {}): ForwardGate {
  return createForwardGate({
    naming: () => ({ deviceId: ID, zone: ZONE }),
    published: () => published,
    ownPorts: () => [8639, 8643, 8621],
    tlsName: (request) => hostOfHeader(request),
    relayed: () => relayedFlag,
    now: () => clock,
    ...over
  })
}

/** A server that hands everything to the gate and answers 421 for what it does not take. */
async function front(gate: ForwardGate): Promise<{ port: number; close: () => void }> {
  const server = http.createServer((request, response) => {
    if (gate.request(request, response)) return
    response.writeHead(421)
    response.end('not mine')
  })
  server.on('upgrade', (request, socket, head) => {
    if (gate.upgrade(request, socket, head)) return
    socket.end('HTTP/1.1 421 Misdirected\r\n\r\n')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { port: (server.address() as AddressInfo).port, close: () => server.close() }
}

interface Answer {
  status: number
  headers: http.IncomingHttpHeaders
  body: string
}

function ask(port: number, host: string, path: string, headers: Record<string, string> = {}, method = 'GET', body?: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path, method, headers: { host, ...headers } }, (response) => {
      let text = ''
      response.on('data', (chunk: Buffer) => (text += chunk.toString()))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }))
    })
    request.on('error', reject)
    request.end(body)
  })
}

const cookieFrom = (answer: Answer): string => {
  const set = answer.headers['set-cookie']?.[0] ?? ''
  return set.split(';')[0]
}

async function claimed(port: number, host: string, fwdPort: number, gate: ForwardGate): Promise<string> {
  const minted = gate.mint(fwdPort, '/app?q=1')
  if ('error' in minted) throw new Error(minted.error)
  const answer = await ask(port, host, minted.claim)
  expect(answer.status).toBe(303)
  return cookieFrom(answer)
}

describe('names (reach-names mirror of dns-zone)', () => {
  it('spells and reads a port name, one label under the wildcard', () => {
    expect(forwardName(VIA, 5173)).toBe(`p5173--${VIA}`)
    expect(forwardName(`p5173--${VIA}`, 5174)).toBeNull()
    expect(forwardName(VIA, 80)).toBeNull()
    expect(forwardName('localhost', 5173)).toBeNull()
    expect(forwardTargetOf(`p5173--${VIA}`, ID, ZONE)).toEqual({ port: 5173, address: '192.168.2.40', host: `p5173--${VIA}`, via: VIA })
    expect(forwardTargetOf(`P5173--${VIA}.`, ID, ZONE)?.port).toBe(5173)
    expect(forwardTargetOf(VIA, ID, ZONE)).toBeNull()
    expect(forwardTargetOf(`p5173--${VIA.replace(ID, 'abcd1234-aaaa-bbbb-cccc-000000000002')}`, ID, ZONE)).toBeNull()
    expect(forwardTargetOf(`x.p5173--${VIA}`, ID, ZONE)).toBeNull()
    expect(forwardTargetOf(`p5173--${VIA}.attacker.example`, ID, ZONE)).toBeNull()
    expect(forwardTargetOf(`p5173----1.${ID}.${ZONE}`, ID, ZONE)?.address).toBe('0:0:0:0:0:0:0:1')
    expect(splitForwardLabel('p1023--1-2-3-4')).toBeNull()
  })
})

describe('the pieces', () => {
  it('lands only on a path of this origin', () => {
    expect(landingPath(undefined)).toBe('/')
    expect(landingPath('/a?b#c')).toBe('/a?b#c')
    for (const bad of ['//evil.example/', '/\\evil.example', 'https://evil.example/', '/a\r\nset-cookie: x', 7]) {
      expect(landingPath(bad), String(bad)).toBeNull()
    }
  })
  it('keeps the upstream cookies host-only and ours out of its hands', () => {
    expect(hostOnlySetCookie('sid=1; Domain=.cookrew.dev; Path=/')).toBe('sid=1; Path=/')
    expect(hostOnlySetCookie(`${FORWARD_COOKIE}=x; Path=/`)).toBeNull()
    expect(cookiesWithoutOurs(`a=1; ${FORWARD_COOKIE}=s; b=2`)).toBe('a=1; b=2')
    expect(cookiesWithoutOurs(`${FORWARD_COOKIE}=s`)).toBeNull()
  })
  it('puts the upstream’s own absolute redirects back on the port name', () => {
    const own = `https://p5173--${VIA}:8643`
    expect(rewriteLocation('http://localhost:5173/x', 5173, own)).toBe(`${own}/x`)
    expect(rewriteLocation('http://127.0.0.1:5173', 5173, own)).toBe(own)
    expect(rewriteLocation('http://localhost:51730/x', 5173, own)).toBe('http://localhost:51730/x')
    expect(rewriteLocation('https://accounts.example/', 5173, own)).toBe('https://accounts.example/')
  })
})

describe('the gate', () => {
  it('takes nothing that is not a port name of this Mac, over TLS, on a published address', async () => {
    published = [VIA, 'localhost']
    relayedFlag = false
    const gate = gateWith()
    const server = await front(gate)
    try {
      expect((await ask(server.port, VIA, '/')).status).toBe(421)
      expect((await ask(server.port, 'localhost', '/')).status).toBe(421)
      // An address this Mac is not publishing (left the Wi-Fi).
      expect((await ask(server.port, `p${upstreamPort}--192-168-2-41.${ID}.${ZONE}`, '/')).status).toBe(421)
      // Another Mac's name.
      expect((await ask(server.port, `p${upstreamPort}--${VIA.replace('0001', '0002')}`, '/')).status).toBe(421)
      // Down the relay bridge: never.
      relayedFlag = true
      expect((await ask(server.port, `p${upstreamPort}--${VIA}`, '/')).status).toBe(421)
      relayedFlag = false
    } finally {
      server.close()
    }
    // Plaintext, or a handshake for another name: not taken.
    for (const tlsName of [() => null, () => VIA]) {
      const other = await front(gateWith({ tlsName }))
      try {
        expect((await ask(other.port, `p${upstreamPort}--${VIA}`, '/')).status).toBe(421)
      } finally {
        other.close()
      }
    }
    // With no account (no name), nothing at all.
    const none = await front(gateWith({ naming: () => null }))
    try {
      expect((await ask(none.port, `p${upstreamPort}--${VIA}`, '/')).status).toBe(421)
    } finally {
      none.close()
    }
  })

  it('the default refuses a request that did not arrive over TLS', async () => {
    const server = await front(gateWith({ tlsName: undefined }))
    try {
      expect((await ask(server.port, `p${upstreamPort}--${VIA}`, '/')).status).toBe(421)
    } finally {
      server.close()
    }
  })

  it('needs a claim: no cookie is a 403 that echoes nothing', async () => {
    published = [VIA]
    const gate = gateWith()
    const server = await front(gate)
    try {
      const answer = await ask(server.port, `p${upstreamPort}--${VIA}`, '/secret?x=<script>')
      expect(answer.status).toBe(403)
      expect(answer.body).not.toContain('<script>')
      expect(last.url).not.toBe('/secret?x=<script>')
    } finally {
      server.close()
    }
  })

  it('mints only for ports it forwards, only with a name', () => {
    published = [VIA, 'localhost', '192.168.2.40']
    const gate = gateWith()
    expect(gate.mint(8643)).toMatchObject({ error: 'bad_port' })
    expect(gate.mint(80)).toMatchObject({ error: 'bad_port' })
    expect(gate.mint(5173, '//evil.example')).toMatchObject({ error: 'bad_path' })
    const minted = gate.mint(5173, '/')
    expect(minted).toMatchObject({ names: [`p5173--${VIA}`] })
    published = ['localhost', '192.168.2.40']
    expect(gateWith().mint(5173)).toMatchObject({ error: 'no_name' })
    expect(gateWith({ naming: () => null }).mint(5173)).toMatchObject({ error: 'no_name' })
  })

  it('spends a claim once, sets a host-only cookie and lands on the path without the ticket', async () => {
    published = [VIA]
    const gate = gateWith()
    const server = await front(gate)
    const host = `p${upstreamPort}--${VIA}`
    try {
      const minted = gate.mint(upstreamPort, '/app?q=1')
      if ('error' in minted) throw new Error(minted.error)
      const first = await ask(server.port, host, minted.claim)
      expect(first.status).toBe(303)
      expect(first.headers.location).toBe('/app?q=1')
      const set = first.headers['set-cookie']?.[0] ?? ''
      expect(set.startsWith(`${FORWARD_COOKIE}=`)).toBe(true)
      for (const attribute of ['Secure', 'HttpOnly', 'SameSite=Lax', 'Path=/']) expect(set).toContain(attribute)
      expect(set.toLowerCase()).not.toContain('domain=')
      // Once.
      expect((await ask(server.port, host, minted.claim)).status).toBe(403)
      // A forged or tampered ticket.
      expect((await ask(server.port, host, `${minted.claim}x`)).status).toBe(403)
      // A ticket for another port.
      const other = gate.mint(upstreamPort + 1 > 65535 ? upstreamPort - 1 : upstreamPort + 1)
      if ('error' in other) throw new Error(other.error)
      expect((await ask(server.port, host, other.claim)).status).toBe(403)
      // Expired.
      const late = gate.mint(upstreamPort)
      if ('error' in late) throw new Error(late.error)
      clock += CLAIM_TTL_MS + 1
      expect((await ask(server.port, host, late.claim)).status).toBe(403)
    } finally {
      server.close()
    }
  })

  it('forwards with the cookie: localhost Host, our cookie stripped, own Origin made local, Domain dropped', async () => {
    published = [VIA]
    const gate = gateWith()
    const server = await front(gate)
    const host = `p${upstreamPort}--${VIA}`
    const own = `https://${host}:${server.port}`
    try {
      const cookie = await claimed(server.port, `${host}:${server.port}`, upstreamPort, gate)
      const answer = await ask(server.port, `${host}:${server.port}`, '/page', {
        cookie: `theirs=1; ${cookie}`,
        origin: own,
        referer: `${own}/from`,
        'x-forwarded-for': '6.6.6.6'
      })
      expect(answer.status).toBe(200)
      expect(answer.body).toBe('hello /page')
      expect(last.headers.host).toBe(`localhost:${upstreamPort}`)
      expect(last.headers.cookie).toBe('theirs=1')
      expect(last.headers.origin).toBe(`http://localhost:${upstreamPort}`)
      expect(last.headers.referer).toBe(`http://localhost:${upstreamPort}/from`)
      expect(last.headers['x-forwarded-for']).toBeUndefined()
      expect(answer.headers['set-cookie']).toEqual(['sid=1; Path=/; HttpOnly', 'pref=dark; Path=/'])
      // Redirects to the upstream's own origin come back on the port name.
      const moved = await ask(server.port, `${host}:${server.port}`, '/redirect', { cookie })
      expect(moved.headers.location).toBe(`${own}/landed?x=1`)
      // The cookie is the name's own: another port's name does not take it.
      const sibling = `p${upstreamPort === 65535 ? 65534 : upstreamPort + 1}--${VIA}`
      expect((await ask(server.port, sibling, '/page', { cookie })).status).toBe(403)
    } finally {
      server.close()
    }
  })

  it('refuses a state change from another origin, takes one from its own', async () => {
    published = [VIA]
    const gate = gateWith()
    const server = await front(gate)
    const host = `p${upstreamPort}--${VIA}`
    try {
      const cookie = await claimed(server.port, host, upstreamPort, gate)
      const sibling = `https://p9999--${VIA}`
      expect((await ask(server.port, host, '/save', { cookie, origin: sibling }, 'POST', 'x')).status).toBe(403)
      expect((await ask(server.port, host, '/save', { cookie, origin: 'https://console.cookrew.dev' }, 'POST', 'x')).status).toBe(403)
      expect((await ask(server.port, host, '/save', { cookie, 'sec-fetch-site': 'same-site' }, 'POST', 'x')).status).toBe(403)
      const ok = await ask(server.port, host, '/save', { cookie, origin: `https://${host}` }, 'POST', 'payload')
      expect(ok.status).toBe(200)
      expect(last.method).toBe('POST')
      expect(last.body).toBe('payload')
      // A link from elsewhere is a top-level navigation and is let through…
      const link = { cookie, 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }
      expect((await ask(server.port, host, '/page', link)).status).toBe(200)
      expect((await ask(server.port, host, '/page', { ...link, 'sec-fetch-site': 'cross-site' })).status).toBe(200)
      // …a sibling page fetching, embedding or framing this one is not.
      expect((await ask(server.port, host, '/page', { ...link, 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' })).status).toBe(403)
      expect((await ask(server.port, host, '/page', { ...link, 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' })).status).toBe(403)
      expect((await ask(server.port, host, '/page', { ...link, 'sec-fetch-dest': 'iframe' })).status).toBe(403)
      // Its own subresources are same-origin and untouched.
      expect((await ask(server.port, host, '/page', { cookie, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'script' })).status).toBe(200)
    } finally {
      server.close()
    }
  })

  it('streams: the first event arrives before the answer ends', async () => {
    published = [VIA]
    const gate = gateWith()
    const server = await front(gate)
    const host = `p${upstreamPort}--${VIA}`
    try {
      const cookie = await claimed(server.port, host, upstreamPort, gate)
      const firstAt = await new Promise<{ first: number; end: number }>((resolve, reject) => {
        const started = Date.now()
        let first = -1
        const request = http.request({ host: '127.0.0.1', port: server.port, path: '/stream', headers: { host, cookie } }, (response) => {
          response.on('data', () => {
            if (first < 0) first = Date.now() - started
          })
          response.on('end', () => resolve({ first, end: Date.now() - started }))
        })
        request.on('error', reject)
        request.end()
      })
      expect(firstAt.first).toBeLessThan(firstAt.end)
      expect(firstAt.end - firstAt.first).toBeGreaterThanOrEqual(100)
    } finally {
      server.close()
    }
  })

  it('a local server that answers a status nobody can write loses that answer alone', async () => {
    // Node reads `099` off the wire and refuses to write it: thrown inside the answer's callback, where nobody
    // would catch it, it ended the daemon.
    published = [VIA]
    const upstream = net.createServer((socket) => {
      socket.once('data', () => socket.end('HTTP/1.1 099 x\r\ncontent-length: 0\r\n\r\n'))
    })
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    const port = (upstream.address() as AddressInfo).port
    const gate = gateWith()
    const server = await front(gate)
    const host = `p${port}--${VIA}`
    try {
      const cookie = await claimed(server.port, host, port, gate)
      await expect(ask(server.port, host, '/', { cookie })).rejects.toThrow()
      expect((await ask(server.port, 'other.example', '/')).status).toBe(421)
    } finally {
      server.close()
      upstream.close()
    }
  })

  it('says so when nothing is listening', async () => {
    published = [VIA]
    const probe = net.createServer()
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
    const dead = (probe.address() as AddressInfo).port
    probe.close()
    const gate = gateWith({ dial: (_, done) => done(new Error('ECONNREFUSED')) })
    const server = await front(gate)
    const host = `p${dead}--${VIA}`
    try {
      const cookie = await claimed(server.port, host, dead, gate)
      const answer = await ask(server.port, host, '/', { cookie })
      expect(answer.status).toBe(502)
    } finally {
      server.close()
    }
  })

  it('carries a WebSocket (HMR) with the cookie and its own origin, and nothing else', async () => {
    published = [VIA]
    const gate = gateWith()
    const server = await front(gate)
    const host = `p${upstreamPort}--${VIA}`
    const upgrade = (headers: Record<string, string>): Promise<string> =>
      new Promise((resolve) => {
        const socket = net.connect(server.port, '127.0.0.1', () => {
          const lines = [`GET /hmr?token=abc HTTP/1.1`, `host: ${host}`, 'connection: Upgrade', 'upgrade: websocket', 'sec-websocket-version: 13', 'sec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==']
          for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`)
          socket.write(`${lines.join('\r\n')}\r\n\r\n`)
        })
        let seen = ''
        socket.on('data', (chunk: Buffer) => {
          seen += chunk.toString()
          if (seen.includes('101 Switching') && !seen.includes('echo:')) socket.write('ping')
          if (seen.includes('echo:ping')) {
            socket.destroy()
            resolve(seen)
          }
        })
        socket.on('close', () => resolve(seen))
      })
    try {
      const cookie = await claimed(server.port, host, upstreamPort, gate)
      const through = await upgrade({ cookie, origin: `https://${host}` })
      expect(through).toContain('101 Switching')
      expect(through).toContain('echo:ping')
      expect(last.url).toBe('/hmr?token=abc')
      expect(last.headers.host).toBe(`localhost:${upstreamPort}`)
      expect(last.headers.origin).toBe(`http://localhost:${upstreamPort}`)
      expect(last.headers.cookie).toBeUndefined()
      expect(last.headers.upgrade).toBe('websocket')
      expect(await upgrade({ origin: `https://${host}` })).toContain('403')
      expect(await upgrade({ cookie, origin: `https://p9999--${VIA}` })).toContain('403')
      expect(await upgrade({ cookie })).toContain('101 Switching')
    } finally {
      server.close()
    }
  })

  it('over real TLS: the default reads SNI, and a Host that disagrees with it is not taken', async () => {
    published = [VIA]
    const dir = mkdtempSync(path.join(tmpdir(), 'cookrew-fwd-'))
    const cert = ensureCert({ ips: ['127.0.0.1'], dnsNames: ['localhost'] }, dir)
    if (cert === null) throw new Error('no openssl')
    const gate = gateWith({ tlsName: undefined })
    const server = https.createServer({ key: cert.key, cert: cert.cert }, (request, response) => {
      if (gate.request(request, response)) return
      response.writeHead(421)
      response.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const host = `p${upstreamPort}--${VIA}`
    const tlsAsk = (servername: string, hostHeader: string, path: string, cookie = ''): Promise<Answer> =>
      new Promise((resolve, reject) => {
        const request = https.request(
          { host: '127.0.0.1', port, path, servername, rejectUnauthorized: false, headers: { host: hostHeader, ...(cookie ? { cookie } : {}) } },
          (response) => {
            let text = ''
            response.on('data', (chunk: Buffer) => (text += chunk.toString()))
            response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }))
          }
        )
        request.on('error', reject)
        request.end()
      })
    try {
      const minted = gate.mint(upstreamPort, '/tls')
      if ('error' in minted) throw new Error(minted.error)
      const claim = await tlsAsk(host, `${host}:${port}`, minted.claim)
      expect(claim.status).toBe(303)
      const cookie = cookieFrom(claim)
      expect((await tlsAsk(host, `${host}:${port}`, '/tls', cookie)).body).toBe('hello /tls')
      // Fronted: the handshake named the companion, the Host names a port.
      expect((await tlsAsk(VIA, `${host}:${port}`, '/tls', cookie)).status).toBe(421)
    } finally {
      server.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('falls back to ::1 for a server that bound localhost as IPv6 only', async () => {
    const six = http.createServer((_, response) => response.end('six'))
    const bound = await new Promise<boolean>((resolve) => {
      six.once('error', () => resolve(false))
      six.listen(0, '::1', () => resolve(true))
    })
    if (!bound) return // no IPv6 loopback on this machine
    const port = (six.address() as AddressInfo).port
    // Make sure 127.0.0.1 on that port is NOT taken, or the test proves nothing.
    const v4Free = await new Promise<boolean>((resolve) => {
      const s = net.connect(port, '127.0.0.1')
      s.once('connect', () => {
        s.destroy()
        resolve(false)
      })
      s.once('error', () => resolve(true))
    })
    published = [VIA]
    const gate = gateWith()
    const server = await front(gate)
    const host = `p${port}--${VIA}`
    try {
      const cookie = await claimed(server.port, host, port, gate)
      const answer = await ask(server.port, host, '/', { cookie })
      expect(answer.body).toBe('six')
      expect(v4Free).toBe(true)
    } finally {
      server.close()
      six.close()
    }
  })
})
