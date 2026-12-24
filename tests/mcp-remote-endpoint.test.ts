// A PERSON'S REMOTE MCP ENDPOINT (B7): the registry's authorization server (registry/src/mcp-oauth.ts),
// its edge (registry/src/mcp-edge.ts) and the person's machine (src/main/artifact-mcp-remote.ts).

import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createMcpOAuth } from '../registry/src/mcp-oauth'
import { handleMcpEdge, type McpEdgeDeps } from '../registry/src/mcp-edge'
import { MCP_EDGE_CALLER } from '../registry/src/v2-canvas-relay'
import { createArtifactBook } from '../src/main/artifact-book'
import { createArtifactHandoffs } from '../src/main/artifact-handoffs'
import { createConnectionWorkspaces, createRemoteQuota, handleRemoteMcp, REMOTE_LIMITS, toolsFor, type RemoteMcpDeps } from '../src/main/artifact-mcp-remote'
import type { ArtifactHost } from '../src/main/artifact-tools'
import { registryClaimsFor, registrySignatureHolds } from '../src/main/registry-token'
import { mcpResourceFor, readMcpClaims, type McpAccessClaims } from '../src/shared/mcp-access'

const ISSUER = 'https://auth.example'
const API = 'https://api.example'
const RESOURCE = mcpResourceFor(API, 'anna')
const REDIRECT = 'http://127.0.0.1:33418/callback'
const VERIFIER = 'v'.repeat(50)
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url')

let dir: string
let keys: { privateKey: KeyObject; publicKey: KeyObject }
let jwk: Record<string, unknown>
let clock: number
const signClaims = (claims: McpAccessClaims): string => {
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url')
  return `${body}.${sign(null, Buffer.from(body), keys.privateKey).toString('base64url')}`
}
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'mcp-remote-'))
  keys = generateKeyPairSync('ed25519')
  jwk = keys.publicKey.export({ format: 'jwk' }) as Record<string, unknown>
  clock = 1_800_000_000_000
})
const servers: ReturnType<typeof createMcpOAuth>[] = []
afterEach(async () => {
  // A registration is written off its request: a write still on its way would land in the folder being removed.
  await Promise.all(servers.splice(0).map((one) => one.saved()))
  rmSync(dir, { recursive: true, force: true })
})

let n = 0
function server(signedIn: string | null = 'anna') {
  const made = createMcpOAuth({
    issuer: ISSUER, apiOrigin: API, file: path.join(dir, 'clients.json'), sign: signClaims,
    signedIn: () => signedIn, now: () => clock, token: (bytes) => `t${++n}`.padEnd(Math.min(bytes, 30), 'x')
  })
  servers.push(made)
  return made
}

/** A client registered, consented to by anna, and its code exchanged: the access token. */
function connect(scope = 'artifact:publish handoff feedback:read'): string {
  const as = server()
  const client = as.register({ client_name: 'Acme Claude', redirect_uris: [REDIRECT] })
  if (!('body' in client)) throw new Error('not registered')
  const q = new URLSearchParams({ client_id: client.body.client_id, redirect_uri: REDIRECT, response_type: 'code', code_challenge: CHALLENGE, code_challenge_method: 'S256', resource: RESOURCE, scope, state: 's1' })
  const asked = as.authorize(q, 'anna')
  if (!('ticket' in asked)) throw new Error(JSON.stringify(asked))
  const back = as.decide(asked.ticket, 'anna', true)
  if (!('redirect' in back)) throw new Error('refused')
  const code = new URL(back.redirect).searchParams.get('code') ?? ''
  const out = as.exchange(new URLSearchParams({ grant_type: 'authorization_code', code, client_id: client.body.client_id, redirect_uri: REDIRECT, code_verifier: VERIFIER, resource: RESOURCE }))
  if (!('body' in out)) throw new Error(JSON.stringify(out))
  return out.body.access_token as string
}

describe('the authorization server', () => {
  it('publishes its metadata and registers public clients with safe redirects only', () => {
    const as = server()
    expect(as.metadata()).toMatchObject({ issuer: ISSUER, code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'] })
    expect(as.register({ redirect_uris: ['http://evil.example/cb'] })).toMatchObject({ error: 'invalid_redirect_uri' })
    expect(as.register({ redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_basic' })).toMatchObject({ error: 'invalid_client_metadata' })
    expect(as.register({ redirect_uris: ['https://app.example/cb'] })).toMatchObject({ status: 201 })
  })

  it('needs PKCE S256, an exact registered redirect, and the signed-in person\'s own resource', () => {
    const as = server()
    const client = as.register({ redirect_uris: [REDIRECT] })
    if (!('body' in client)) throw new Error('not registered')
    const base = { client_id: client.body.client_id, redirect_uri: REDIRECT, response_type: 'code', code_challenge: CHALLENGE, code_challenge_method: 'S256', resource: RESOURCE }
    expect(as.authorize(new URLSearchParams({ ...base, redirect_uri: `${REDIRECT}x` }), 'anna')).toMatchObject({ error: 'invalid_request' })
    // Not yet allowed by this person: every error is said on this site, never sent to the client's redirect.
    expect(as.authorize(new URLSearchParams({ ...base, code_challenge_method: 'plain' }), 'anna')).toMatchObject({ status: 400, error: 'invalid_request' })
    expect(as.authorize(new URLSearchParams({ ...base, resource: mcpResourceFor(API, 'ben') }), 'anna')).toMatchObject({ status: 400, error: 'invalid_target' })
    expect(as.authorize(new URLSearchParams({ ...base, scope: 'admin' }), 'anna')).toMatchObject({ status: 400, error: 'invalid_scope' })
    // Once allowed, an error goes back to the client, as OAuth says.
    const asked = as.authorize(new URLSearchParams(base), 'anna')
    if (!('ticket' in asked)) throw new Error('no consent')
    as.decide(asked.ticket, 'anna', true)
    const later = as.authorize(new URLSearchParams({ ...base, scope: 'admin' }), 'anna')
    expect('redirect' in later && new URL(later.redirect).searchParams.get('error')).toBe('invalid_scope')
    expect(as.authorize(new URLSearchParams({ ...base, scope: 'admin' }), 'ben')).toMatchObject({ status: 400 })
  })

  it('mints a token for that one resource, once per code, and only with the right verifier', () => {
    const as = server()
    const client = as.register({ redirect_uris: [REDIRECT] })
    if (!('body' in client)) throw new Error('not registered')
    const q = new URLSearchParams({ client_id: client.body.client_id, redirect_uri: REDIRECT, response_type: 'code', code_challenge: CHALLENGE, code_challenge_method: 'S256', resource: RESOURCE })
    const asked = as.authorize(q, 'anna')
    if (!('ticket' in asked)) throw new Error('no consent')
    expect(as.decide(asked.ticket, 'ben', true)).toMatchObject({ error: 'invalid_request' })
    const back = as.decide(asked.ticket, 'anna', true)
    const code = 'redirect' in back ? new URL(back.redirect).searchParams.get('code') ?? '' : ''
    const form = { grant_type: 'authorization_code', code, client_id: client.body.client_id, redirect_uri: REDIRECT, resource: RESOURCE }
    expect(as.exchange(new URLSearchParams({ ...form, code_verifier: 'w'.repeat(50) }))).toMatchObject({ error: 'invalid_grant' })
    // That try spent the code: the right verifier is too late now.
    expect(as.exchange(new URLSearchParams({ ...form, code_verifier: VERIFIER }))).toMatchObject({ error: 'invalid_grant' })
    const token = connect()
    expect(registrySignatureHolds(token, jwk)).toBe(true)
    const claims = readMcpClaims(token, { aud: RESOURCE, sub: 'anna', now: clock })
    expect(claims).toMatchObject({ client: 'Acme Claude', scopes: ['artifact:publish', 'handoff', 'feedback:read'] })
    expect(readMcpClaims(token, { aud: mcpResourceFor(API, 'ben'), sub: 'ben', now: clock })).toBeNull()
    // A door's `call` check refuses it, signed by the same key or not.
    expect(registryClaimsFor(token, RESOURCE, clock)).toBeNull()
  })

  it('limits registrations per address, forgets unused ones after a day, and writes the file off the request', async () => {
    const as = server()
    for (let i = 0; i < 10; i++) expect(as.register({ redirect_uris: [REDIRECT] }, '10.0.0.1')).toMatchObject({ status: 201 })
    expect(as.register({ redirect_uris: [REDIRECT] }, '10.0.0.1')).toMatchObject({ status: 429, error: 'slow_down' })
    const other = as.register({ redirect_uris: [REDIRECT] }, '10.0.0.2')
    if (!('body' in other)) throw new Error('refused')
    await as.saved()
    expect(Object.keys(JSON.parse(readFileSync(path.join(dir, 'clients.json'), 'utf8')))).toHaveLength(11)
    clock += 25 * 60 * 60 * 1000
    expect(as.register({ redirect_uris: [REDIRECT] }, '10.0.0.3')).toMatchObject({ status: 201 })
    const gone = as.authorize(new URLSearchParams({ client_id: other.body.client_id, redirect_uri: REDIRECT }), 'anna')
    expect(gone).toMatchObject({ error: 'invalid_client' })
    await as.saved()
    expect(Object.keys(JSON.parse(readFileSync(path.join(dir, 'clients.json'), 'utf8')))).toHaveLength(1)
  })

  it('denies with access_denied when the person says no', () => {
    const as = server()
    const client = as.register({ redirect_uris: [REDIRECT] })
    if (!('body' in client)) throw new Error('not registered')
    const asked = as.authorize(new URLSearchParams({ client_id: client.body.client_id, redirect_uri: REDIRECT, response_type: 'code', code_challenge: CHALLENGE, code_challenge_method: 'S256', resource: RESOURCE, state: 'z' }), 'anna')
    if (!('ticket' in asked)) throw new Error('no consent')
    const back = as.decide(asked.ticket, 'anna', false)
    expect('redirect' in back && Object.fromEntries(new URL(back.redirect).searchParams)).toEqual({ error: 'access_denied', state: 'z' })
  })
})

describe('the edge on the API host', () => {
  function edgeCall(over: Partial<McpEdgeDeps>, url: string, headers: Record<string, string> = {}, method = 'POST') {
    const out: { status: number; headers: Record<string, string>; body: string; relayed?: { parts: string[]; url: string; caller: unknown; auth: string | undefined } } = { status: 0, headers: {}, body: '' }
    const request = { method, headers } as unknown as IncomingMessage
    const response = {
      writeHead: (status: number, h: Record<string, string>) => void Object.assign(out, { status, headers: h }),
      end: (b?: Buffer) => void (out.body = b?.toString() ?? '')
    } as unknown as ServerResponse
    const deps: McpEdgeDeps = {
      apiOrigin: API, issuer: ISSUER, now: () => clock,
      signedHere: (t) => registrySignatureHolds(t, jwk),
      machineOf: () => ({ id: 'dev-1', name: 'MacBook' }),
      relay: (req, _res, parts, target) => (out.relayed = { parts, url: target.toString(), caller: (req as never)[MCP_EDGE_CALLER], auth: req.headers.authorization }, true),
      ...over
    }
    const answered = handleMcpEdge(request, response, new URL(url, API), deps)
    return { answered, out }
  }

  it('serves the resource metadata naming the authorization server', () => {
    const { out } = edgeCall({}, '/.well-known/oauth-protected-resource/u/anna/mcp', {}, 'GET')
    expect(JSON.parse(out.body)).toMatchObject({ resource: RESOURCE, authorization_servers: [ISSUER], bearer_methods_supported: ['header'] })
  })

  it('answers no token 401 with where to find the metadata, and refuses another person\'s token', () => {
    const none = edgeCall({}, '/u/anna/mcp').out
    expect(none.status).toBe(401)
    expect(none.headers['www-authenticate']).toBe(`Bearer resource_metadata="${API}/.well-known/oauth-protected-resource/u/anna/mcp"`)
    const token = connect()
    const ben = edgeCall({}, '/u/ben/mcp', { authorization: `Bearer ${token}` }).out
    expect(ben.status).toBe(401)
    expect(ben.headers['www-authenticate']).toContain('error="invalid_token"')
  })

  it('says the person is offline, and otherwise carries the exchange to their computer\'s api/mcp', () => {
    const token = connect()
    const auth = { authorization: `Bearer ${token}` }
    const offline = edgeCall({ machineOf: () => null }, '/u/anna/mcp', auth).out
    expect(offline.status).toBe(503)
    expect(offline.headers['retry-after']).toBe('60')
    const { out } = edgeCall({}, '/u/anna/mcp', auth)
    expect(out.relayed?.parts).toEqual(['api', 'm', 'dev-1', 'api', 'mcp'])
    expect(out.relayed?.caller).toMatchObject({ account: 'anna', machines: ['dev-1'], device: { name: 'MCP: Acme Claude' } })
    expect(out.relayed?.auth).toBe(`Bearer ${token}`)
    expect(edgeCall({}, '/u/anna/mcp', auth, 'GET').out.status).toBe(405)
  })
})

describe('the endpoint on the person\'s computer', () => {
  let remote: http.Server
  let port: number
  let deps: RemoteMcpDeps
  beforeEach(async () => {
    const book = createArtifactBook({ dir: path.join(dir, 'a'), fileStore: path.join(dir, 'f'), now: () => clock })
    const handoffs = createArtifactHandoffs({ file: path.join(dir, 'h.json'), opened: () => {}, closed: () => {}, now: () => clock })
    const host: ArtifactHost = {
      book, handoffs, readable: () => { throw new Error('never a path') },
      show: (_c, record) => (book.setCard(record.meta.id, `card-${record.meta.id}`), { cardId: `card-${record.meta.id}`, cardName: record.meta.title }),
      person: () => 'anna', machine: () => 'MacBook'
    }
    deps = {
      host, person: () => 'anna', resource: (h) => mcpResourceFor(API, h), signed: async (t) => registrySignatureHolds(t, jwk),
      readFile: (f) => readFileSync(f), now: () => clock,
      workspaceFor: createConnectionWorkspaces({ file: path.join(dir, 'bound.json'), find: (id) => (id === 'ws-h' ? { id, name: 'Handoffs' } : null), handoffs: () => ({ id: 'ws-h', name: 'Handoffs' }) })
    }
    remote = http.createServer((req, res) => void handleRemoteMcp(req, res, deps))
    await new Promise<void>((r) => remote.listen(0, '127.0.0.1', r))
    port = (remote.address() as { port: number }).port
  })
  afterEach(() => remote.close())

  const rpc = async (token: string | null, method: string, params: Record<string, unknown> = {}) => {
    const got = await fetch(`http://127.0.0.1:${port}/api/mcp`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
    })
    return { status: got.status, body: got.status === 202 ? null : ((await got.json()) as Record<string, unknown>) }
  }
  const call = async (token: string, name: string, args: Record<string, unknown>) =>
    ((await rpc(token, 'tools/call', { name, arguments: args })).body?.result ?? {}) as { isError: boolean; structuredContent: Record<string, unknown> }

  it('refuses a missing, foreign or forged token', async () => {
    expect((await rpc(null, 'tools/list')).status).toBe(401)
    const other = connect()
    const forged = `${other.split('.')[0]}.${Buffer.from('x'.repeat(64)).toString('base64url')}`
    expect((await rpc(forged, 'tools/list')).status).toBe(401)
    deps = { ...deps, person: () => 'ben' }
    expect((await rpc(other, 'tools/list')).status).toBe(401)
  })

  it('lists and runs only what the connection was given, as itself, in its workspace', async () => {
    const token = connect('artifact:publish feedback:read')
    expect((await rpc(token, 'initialize', { protocolVersion: '2025-06-18' })).body).toMatchObject({ result: { protocolVersion: '2025-06-18', serverInfo: { name: 'cookrew' } } })
    const names = ((await rpc(token, 'tools/list')).body?.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name)
    expect(names).toContain('artifact_publish')
    expect(names).not.toContain('handoff')
    expect(names).toEqual(toolsFor(['artifact:publish', 'feedback:read']).map((t) => t.name))
    expect((await call(token, 'handoff', { artifact_id: 'a_x', ask: 'x' })).structuredContent).toMatchObject({ error: 'refused' })
    expect((await call(token, 'artifact_publish', { title: 'x', path: '/etc/hosts' })).structuredContent).toMatchObject({ error: 'refused' })
    const who = await call(token, 'whoami', {})
    expect(who.structuredContent).toMatchObject({ person: 'anna', caller: { agent: 'Acme Claude', via: 'remote' }, workspace: { name: 'Handoffs' } })
    const pub = await call(token, 'artifact_publish', { title: 'Quote', content: '<p>10</p>' })
    expect(pub).toMatchObject({ isError: false, structuredContent: { version: 1 } })
    expect((await rpc(token, 'notifications/initialized')).status).toBe(200)
  })

  it('keeps one connection out of another\'s artifacts and handoffs', async () => {
    const first = connect('artifact:publish handoff feedback:read')
    const id = (await call(first, 'artifact_publish', { title: 'Mine', content: '<p>a</p>' })).structuredContent.artifact_id
    const handed = await call(first, 'handoff', { artifact_id: id, ask: 'Look', wait: false })
    expect(handed.structuredContent).toMatchObject({ state: 'pending' })
    const second = connect('artifact:publish handoff feedback:read')
    expect((await call(second, 'artifact_read', { artifact_id: id })).structuredContent).toMatchObject({ error: 'not_found' })
    expect((await call(second, 'handoff_wait', { handoff_id: handed.structuredContent.handoff_id })).structuredContent).toMatchObject({ error: 'not_found' })
    expect((await call(second, 'artifact_list', {})).structuredContent).toEqual({ artifacts: [] })
  })
})

describe('a remote connection\'s limits and reads', () => {
  it('stops a connection past its hour\'s publishes, bytes or handoffs, and lets it go on the next hour', () => {
    const q = createRemoteQuota(() => clock)
    for (let i = 0; i < REMOTE_LIMITS.publishes; i++) expect(q.take('c1', 'artifact_publish', 10)).toBeNull()
    expect(q.take('c1', 'artifact_publish', 10)).toMatch(/30 times/)
    expect(q.take('c2', 'artifact_publish', REMOTE_LIMITS.bytes + 1)).toMatch(/32 MB/)
    for (let i = 0; i < REMOTE_LIMITS.handoffs; i++) expect(q.take('c3', 'handoff', 0)).toBeNull()
    expect(q.take('c3', 'handoff', 0)).toMatch(/wait for them/)
    expect(q.take('c3', 'feedback_list', 0)).toBeNull()
    clock += REMOTE_LIMITS.windowMs
    expect(q.take('c1', 'artifact_publish', 10)).toBeNull()
  })

  it('never tells a remote client a path on the person\'s computer', async () => {
    const { runArtifactTool } = await import('../src/main/artifact-tools')
    const book = createArtifactBook({ dir: path.join(dir, 'a2'), fileStore: path.join(dir, 'f2') })
    const host: ArtifactHost = { book, readable: () => '', show: () => ({ cardId: 'c', cardName: 'x' }), person: () => 'anna', machine: () => 'Mac' }
    const caller = { id: 'mcp:abcdefgh1', name: 'Acme', workspaceId: 'ws', workspaceName: 'Handoffs', harness: 'remote', via: 'remote' as const }
    const made = await book.publish({ title: 'Chart', kind: 'file', name: 'chart.png', bytes: Buffer.from('png'), by: 'Acme', byId: caller.id, workspaceId: 'ws' })
    const read = await runArtifactTool(host, caller, 'artifact_read', { artifact_id: made.meta.id }, { readFile: (f) => readFileSync(f), now: () => clock })
    expect(read).not.toHaveProperty('path')
    expect(JSON.stringify(read)).not.toContain(dir)
  })
})
