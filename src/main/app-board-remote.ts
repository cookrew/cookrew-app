import { createHash } from 'node:crypto'
import type http from 'node:http'
import type { Doc, Line, LogEntry, Result } from '../../note-site/board.mjs'
import type { NoteAgent } from '../../note-site/server.mjs'
import { APP_MACHINE_PREFIX, readAppClaims, type AppAccessClaims, type AppScope } from '../shared/app-access'

/**
 * THIS COMPUTER'S TODO SHEETS, FOR THE PERSON'S OWN COBOARD ON THE WEB (owner 2026-12-25:
 * 「单账号多设备下显示所有agents的任务，并支持跨设备调度」). cookrew.dev/app/note, signed in
 * (shared/app-access.ts), asks every computer of the account for its sheets and shows them as
 * one list; and hands a task to an agent on any of them. The registry's edge
 * (registry/src/apps-edge.ts) checks the app's token and carries each request here over the relay,
 * to `/api/apps/note/…`. This is the resource server, and checks everything again itself:
 *
 *   - the request came DOWN THE RELAY (the bridge's mark, on loopback): the edge is where a
 *     sign-in that ended stops the app, so nothing on the LAN may walk around it;
 *   - the token is signed by the registry's key, for this app, for THIS person, unexpired;
 *   - each route needs its scope.
 *
 *   GET  board[?known=<tag>]   every workspace's sheet and crew: {tag, name, workspaces}; {same: true}
 *                              when nothing changed since `known` (the page asks every few seconds)
 *   POST op        {doc, input, command}        one board command, as the person ("You: <command>")
 *   POST dispatch  {doc, agent, text?, line?}   hand a task to an agent here: a line on the sheet,
 *                                               given to it, and the words sent to it as a prompt
 *
 * What crosses is what the sheet already shows on this computer: one line per task, its result,
 * who holds it, and each agent's state and latest line of output. It is read when asked and kept
 * nowhere on the way.
 */

export const APP_ID = 'note'
/** Finished lines sent per sheet: the newest. The rest stay on the computer. */
export const DONE_KEPT = 30
export const LOG_KEPT = 30
export const TASK_TEXT_MAX = 4000
/** Tasks one connection may hand out in an hour: a page cannot flood the agents. */
export const DISPATCH_LIMIT = { most: 60, windowMs: 60 * 60 * 1000 } as const
const BODY_MAX = 32 * 1024

const ROUTE_SCOPE: Readonly<Record<string, AppScope>> = { board: 'board:read', op: 'board:write', dispatch: 'dispatch' }

export interface RemoteBoard {
  /** The workspace's id here. */
  readonly id: string
  /** Its sheet's name on this computer's Note host (/d/<doc>). */
  readonly doc: string
  readonly name: string
}

export interface RemoteSheet extends Doc {
  agentIds?: Record<string, string>
  agents?: NoteAgent[]
}

export interface AppBoardDeps {
  /** This computer's person (their handle), or null with no account. */
  readonly person: () => string | null
  /** The app's resource URL at the registry (app-access.ts · appResourceFor). */
  readonly resource: () => string
  /** Does the registry's key sign this token? */
  readonly signed: (token: string) => Promise<boolean>
  /** Did this request come down the relay (relay-base.ts: the bridge's mark, on loopback)? */
  readonly relayed: (request: http.IncomingMessage) => boolean
  /** What this computer is called. */
  readonly machineName: () => string
  /** The workspaces that have a sheet here (never one served for somebody else). */
  readonly boards: () => readonly RemoteBoard[]
  /** A sheet as its page shows it; null when this computer has none by that name. */
  readonly sheet: (doc: string) => RemoteSheet | null
  /** One command on a sheet; `owner` marks it the person's own (note-site/board.mjs). */
  readonly apply: (doc: string, op: { input: string; value: string; owner?: boolean }) => Result
  /**
   * Hands an agent its words without a terminal (dispatch.ts): the route's status and body. A busy
   * agent is not a refusal: the words wait their turn there (DispatchInput.queue).
   */
  readonly dispatch: (agentId: string, text: string) => Promise<{ status: number; body: Record<string, unknown> }>
  readonly now?: () => number
}

function respond(response: http.ServerResponse, status: number, body: unknown): void {
  const payload = Buffer.from(JSON.stringify(body), 'utf8')
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': String(payload.byteLength) })
  response.end(payload)
}

function readBody(request: http.IncomingMessage): Promise<Record<string, unknown> | null> {
  return new Promise((resolve) => {
    let size = 0
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => {
      size += chunk.byteLength
      if (size <= BODY_MAX) chunks.push(chunk)
    })
    request.on('end', () => {
      if (size > BODY_MAX) return resolve(null)
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        resolve(parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null)
      } catch {
        resolve(null)
      }
    })
    request.on('error', () => resolve(null))
  })
}

/** The claims of a request's token, checked; null for anything less. */
export async function appBoardClaims(deps: AppBoardDeps, request: http.IncomingMessage): Promise<AppAccessClaims | null> {
  if (!deps.relayed(request)) return null
  const token = /^Bearer ([A-Za-z0-9_.-]{20,4096})$/.exec(request.headers.authorization ?? '')?.[1]
  const handle = deps.person()
  if (!token || handle === null) return null
  const claims = readAppClaims(token, { aud: deps.resource(), sub: handle, now: (deps.now ?? Date.now)() })
  return claims !== null && claims.app === APP_ID && (await deps.signed(token)) ? claims : null
}

/** A sheet as it crosses: every unfinished line, the newest finished ones, the newest of its log. */
export function sheetForWeb(board: RemoteBoard, sheet: RemoteSheet): Record<string, unknown> {
  const lines: Line[] = Array.isArray(sheet.lines) ? sheet.lines : []
  const open = lines.filter((line) => line.status !== 'done')
  const done = lines.filter((line) => line.status === 'done')
  const log: LogEntry[] = Array.isArray(sheet.log) ? sheet.log.slice(0, LOG_KEPT) : []
  return {
    id: board.id, doc: board.doc, name: board.name, rev: sheet.rev,
    lines: [...open, ...done.slice(-DONE_KEPT)], doneCount: done.length,
    roster: sheet.roster ?? {}, log,
    agentIds: sheet.agentIds ?? {}, agents: sheet.agents ?? []
  }
}

/** Everything this computer shows the person's coboard, and the tag that names this exact answer. */
export function boardsForWeb(deps: Pick<AppBoardDeps, 'boards' | 'sheet' | 'machineName'>): { tag: string; body: Record<string, unknown> } {
  const workspaces = deps.boards().flatMap((board) => {
    const sheet = deps.sheet(board.doc)
    return sheet === null ? [] : [sheetForWeb(board, sheet)]
  })
  const body = { name: deps.machineName(), workspaces }
  return { tag: createHash('sha256').update(JSON.stringify(body)).digest('base64url').slice(0, 22), body }
}

/** What an agent is told with a task from another device: the task, and the line that is already its own. */
export function dispatchWords(text: string, line: string): string {
  return [
    'The owner sent you this task from coboard, on another device:',
    '',
    text,
    '',
    `It is line ${line} on the TODO board, already assigned to you: work on that line, do not add a new one, and mark it done with a one-line result when the work really is done.`
  ].join('\n')
}

export function createAppBoard(deps: AppBoardDeps): (request: http.IncomingMessage, response: http.ServerResponse, url: URL) => Promise<void> {
  const now = deps.now ?? Date.now
  const sent = new Map<string, { from: number; n: number }>()
  const mayDispatch = (cid: string): boolean => {
    const at = now()
    for (const [key, one] of sent) if (at - one.from >= DISPATCH_LIMIT.windowMs) sent.delete(key)
    const mine = sent.get(cid) ?? { from: at, n: 0 }
    if (mine.n >= DISPATCH_LIMIT.most) return false
    sent.set(cid, { from: mine.from, n: mine.n + 1 })
    return true
  }
  const boardOf = (doc: unknown): RemoteBoard | null => (typeof doc === 'string' ? (deps.boards().find((board) => board.doc === doc) ?? null) : null)

  return async (request, response, url) => {
    const method = (request.method ?? 'GET').toUpperCase()
    const route = url.pathname.slice(`${APP_MACHINE_PREFIX}/${APP_ID}/`.length)
    const needs = ROUTE_SCOPE[route]
    const claims = await appBoardClaims(deps, request)
    if (claims === null) return respond(response, 401, { error: 'invalid_token' })
    if (needs === undefined) return respond(response, 404, { error: 'not_found' })
    if (!claims.scopes.includes(needs)) return respond(response, 403, { error: 'scope', message: `This sign-in was not given ${needs}.` })

    if (route === 'board') {
      if (method !== 'GET') return respond(response, 405, { error: 'method_not_allowed' })
      const { tag, body } = boardsForWeb(deps)
      return respond(response, 200, url.searchParams.get('known') === tag ? { same: true, tag } : { tag, ...body })
    }

    if (method !== 'POST') return respond(response, 405, { error: 'method_not_allowed' })
    const body = await readBody(request)
    if (body === null) return respond(response, 400, { error: 'bad_request' })
    const board = boardOf(body.doc)
    if (board === null) return respond(response, 404, { error: 'no_sheet', message: 'This computer has no sheet by that name.' })

    if (route === 'op') {
      const input = typeof body.input === 'string' ? body.input : ''
      const command = typeof body.command === 'string' ? body.command.replace(/\s+/g, ' ').trim() : ''
      // The person's lines and nothing else: `join` is an agent's, and a name is never the page's to choose.
      if (!(input === 'new' || /^L\d{1,5}$/.test(input)) || !command || command.length > 400) return respond(response, 400, { error: 'bad_request' })
      const result = deps.apply(board.doc, { input, value: `You: ${command}`, owner: true })
      return respond(response, result.ok ? 200 : (result.code ?? 400), result)
    }

    // dispatch
    const agentId = typeof body.agent === 'string' ? body.agent : ''
    const sheet = deps.sheet(board.doc)
    const name = sheet === null ? undefined : Object.entries(sheet.agentIds ?? {}).find(([, id]) => id === agentId)?.[0]
    if (!agentId || sheet === null || name === undefined) return respond(response, 404, { error: 'no_agent', message: 'No agent by that id works in this workspace now.' })
    const given = typeof body.line === 'string' && /^L\d{1,5}$/.test(body.line) ? sheet.lines.find((line) => line.id === body.line) : undefined
    if (body.line !== undefined && given === undefined) return respond(response, 404, { error: 'no_line', message: 'No such line on that sheet.' })
    const text = (typeof body.text === 'string' ? body.text : '').trim() || given?.text || ''
    if (!text || text.length > TASK_TEXT_MAX) return respond(response, 400, { error: 'bad_request', message: 'A task is some words, at most 4000 characters.' })
    if (given !== undefined && (given.status === 'done' || (given.claim !== null && given.claim !== name))) {
      return respond(response, 409, { error: 'line_taken', message: given.status === 'done' ? `${given.id} is done.` : `${given.id} is held by ${given.claim}.` })
    }
    if (!mayDispatch(claims.cid)) return respond(response, 429, { error: 'slow_down', message: 'Sixty tasks were sent from this sign-in in the last hour. Wait a while.' })

    // The line first (the words name it), given to the agent only once its words are on their way.
    let line = given?.id ?? null
    if (line === null) {
      const added = deps.apply(board.doc, { input: 'new', value: `You: ${text}`, owner: true })
      if (!added.ok || !added.line) return respond(response, added.code ?? 409, { error: 'not_added', message: added.msg })
      line = added.line
    }
    const out = await deps.dispatch(agentId, dispatchWords(text, line))
    if (out.status >= 400) {
      return respond(response, out.status === 404 ? 404 : 409, { error: 'not_sent', line, message: typeof out.body.error === 'string' ? out.body.error : 'The agent could not be given the task; it stays on the sheet as a to-do.' })
    }
    const assigned = deps.apply(board.doc, { input: line, value: `You: assign ${name}`, owner: true })
    return respond(response, 202, { ok: true, line, assigned: assigned.ok, dispatch: out.body.id ?? out.body.dispatchId ?? null, queued: out.body.queued === true, agent: name })
  }
}
