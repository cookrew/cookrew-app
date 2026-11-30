// ALMA AS A HOSTED AGENT (cli/cookrew-acp.mjs `alma`): Alma is a stateful
// server on this machine, not a TUI, so the host drives its HTTP API and draws
// the turn itself. Read off Alma 0.4.1024 on 2026-11-27 (a real thread on the
// owner's own :23001) and its bundled 0.4.1197 server on 2026-11-29:
//
//   POST /api/workspaces {path,name}            → a workspace for the folder
//   POST /api/threads {title,workspaceId,model} → 201 thread {id,model,reasoningEffort}
//   POST /api/threads/:id/send {text,model}     → 202 started, 200 {steered} into a running turn, 409 busy
//   GET  /api/threads/:id/run-status?reply=1&ignoreShells=1
//                                               → {state:running|done|error|stopped|idle, busy, endedAt?, error?, reply?}
//   GET  /api/threads/:id/messages?page=1&limit&offset → the active path, paged (unpaged: every stored row)
//   GET /api/handoff/tool-approvals             → [{requestId,title,message,threadId,…}]
//   POST /api/handoff/tool-approvals {requestId,response:{action:allow_once|deny}}
//   WS /ws/threads   {type:"stop_generation",data:{threadId}} — the only stop there is;
//                    and every thread's events, which wake the sync below
//
// THE CARD AND THE ALMA APP SHARE ONE THREAD. A person can talk to it in
// Alma's own window too, so the host FOLLOWS THE THREAD, not just its own
// prompts: one loop (single-flight, `pass`) reads the thread and writes each
// turn into Cookrew's transcript in Alma's order, whoever started it:
//
//   - the card's own send is BOUND to the user row it became (`bind`), never
//     drawn again as somebody else's turn;
//   - a turn started in the app is a turn of its own (`turnStart`), drawn live;
//   - on --resume, the turns the transcript lacks are written as history,
//     quietly, with Alma's own times; a turn the last host left open is taken
//     up where it stopped (`turnReopen`).
//
// A TURN ENDS ONLY ON EVIDENCE: Alma not busy AND (its last row's end reason,
// or a run outcome recorded after the turn began, or the card's own send seen
// busy and then quiet twice, or quiet for the settle time). Busy always wins,
// so a running turn is never written as ended. A turn superseded by a later
// prompt gets an `end` only if Alma ended it; otherwise the next prompt closes
// it (the next-user rule, stream-finality.ts), never a made-up outcome.
//
// The model is `providerId:model` (Alma's own ids; its Magpie provider serves
// the same groups Magpie's other agents get). A ROUTED card is handed the
// gateway's model and `--gateway <v1>` instead: the host runs the thread on
// the Alma provider whose base URL is that gateway (gatewayProvider), since
// the provider id is Alma's and only Alma knows it. Approval asks appear only
// when the person's settings say so; the host answers them like any menu.

import { connectWebSocket } from './ws.mjs'
import { alignTurns, drawTurn, hasGrowth, newCursor, rowId, rowsOf, sameText, stopOfReason, transcriptBlocks, turnsOf } from './alma-sync.mjs'

const POLL_MS = 400
const IDLE_MS = 1500
const SETTLE_MS = 3000
const UNANSWERED_MS = 15_000
const FAIL_MS = 30_000
/** Read the whole thread at least this often, even when nothing says it changed. */
const FULL_MS = 15_000
/**
 * The first read a resume waits for before the card is shown. A wedged Alma
 * answered a status call in tens of seconds (owner's card, 2026-11-28): the
 * sync may take as long as it needs, the card must still come up and say so.
 */
const FIRST_READ_MS = 2000
/** A turn's user row gone from the list this many reads in a row is gone (one read can blink). */
const MISSING_PASSES = 3
/** Alma's clock and ours: the same machine, a margin all the same. */
const SKEW_MS = 2000
const PAGE = 100
const MAX_PAGES = 200
const HELD_MS = 10_000
const RECONNECT_MS = 30_000

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/** A base URL as one spelling: every loopback name is this machine, and a trailing slash is no other address. */
export function gatewayKey(url) {
  try {
    const parsed = new URL(url)
    const host = LOOPBACK.has(parsed.hostname) ? 'loopback' : parsed.hostname
    const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80')
    return `${parsed.protocol}//${host}:${port}${parsed.pathname.replace(/\/+$/, '')}`
  } catch {
    return null
  }
}

/** Alma's enabled provider whose base URL is the gateway's, or null when it has none. */
export function gatewayProvider(providers, gateway) {
  const want = gatewayKey(gateway)
  if (want === null || !Array.isArray(providers)) return null
  return providers.find((p) => p && p.enabled !== false && typeof p.id === 'string' && typeof p.baseURL === 'string' && gatewayKey(p.baseURL) === want) ?? null
}

/** The last route switch the host wrote in this card's transcript (`{t:'route', from, to}`), or null. */
export function lastRoute(history) {
  const records = Array.isArray(history) ? history : []
  for (let i = records.length - 1; i >= 0; i -= 1) {
    if (records[i]?.t === 'route') return records[i]
  }
  return null
}

/** Node's word for "nothing listens there": the Alma app is closed (its server runs inside it). */
const NOT_LISTENING = new Set(['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENOTFOUND', 'EADDRNOTAVAIL'])

/**
 * Alma's server did not answer at all. Node says only "fetch failed" (owner's
 * card, 2026-11-30: the Alma app was closed and the card printed that, and
 * offered a NEW session as the only way on). The host says what it is and
 * lets the person open Alma and try again.
 */
export class AlmaUnreachable extends Error {
  constructor(baseUrl, cause) {
    // `localhost` tries ::1 and 127.0.0.1: an AggregateError, its code on it or on its first error.
    const code = cause?.cause?.code ?? cause?.cause?.errors?.[0]?.code ?? cause?.code
    const timedOut = cause?.name === 'TimeoutError'
    super(timedOut ? `Alma did not answer at ${baseUrl}` : NOT_LISTENING.has(code) ? `Alma is not running (nothing answers at ${baseUrl})` : `Alma could not be reached at ${baseUrl} (${code ?? cause?.message ?? 'no answer'})`)
    this.name = 'AlmaUnreachable'
    this.unreachable = true
    this.cause = cause
  }
}

/** The thread is not Alma's any more (deleted, or another Alma): trying again cannot bring it back. */
export class AlmaThreadGone extends Error {
  constructor(threadId) {
    super(`Alma has no thread ${threadId}`)
    this.name = 'AlmaThreadGone'
    this.gone = true
  }
}

export class AlmaApi {
  constructor(baseUrl) {
    this.baseUrl = baseUrl.replace(/\/+$/, '')
  }

  async request(path, { method = 'GET', body, timeoutMs = 20_000 } = {}) {
    let response
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs)
      })
    } catch (error) {
      throw new AlmaUnreachable(this.baseUrl, error)
    }
    const text = await response.text()
    let value = null
    try {
      value = text ? JSON.parse(text) : null
    } catch {
      value = text
    }
    return { status: response.status, body: value }
  }
}

export class AlmaBackend {
  constructor({ baseUrl, model, effort, gateway, cwd, events, pollMs = POLL_MS, idleMs = IDLE_MS, settleMs = SETTLE_MS, unansweredMs = UNANSWERED_MS, failMs = FAIL_MS }) {
    this.api = new AlmaApi(baseUrl)
    this.wantModel = model
    this.wantEffort = effort
    /** Set on a routed card: `model` is the gateway's id, run on Alma's provider for it (routedModel). */
    this.gateway = gateway
    this.cwd = cwd
    this.events = events
    this.timing = { pollMs, idleMs, settleMs, unansweredMs, failMs }
    this.threadId = null
    this.ws = null
    /** The host writes the end record of its own turns as this backend says them (events.turnEnd {own}). */
    this.recordsOwnEnd = true
    /** Alma turns the transcript holds and that are closed. */
    this.settled = new Set()
    /** The turn the transcript's last block is, while it is being followed. */
    this.current = null
    /** The card's own prompt in flight. */
    this.pending = null
    /** The host has written the card's own user record and nothing since. */
    this.ownBlockOpen = false
    /** The first read: 'baseline' (a new thread) or 'align' (a resume, with the transcript's blocks). */
    this.seeding = null
    this.imported = 0
    this.anchor = null
    this.lockTail = Promise.resolve()
    this.held = null
    this.closed = false
    this.timer = null
    this.timerDue = 0
    this.nudged = false
    this.lastPassAt = 0
    this.lastFullAt = 0
    this.lastSig = null
    this.lastBusy = false
    this.failSince = null
    this.failNoticed = false
    this.wsTriedAt = 0
    this.answered = new Set()
  }

  async workspace() {
    const list = rowsOf((await this.api.request('/api/workspaces')).body)
    const hit = list.find((w) => w.path === this.cwd)
    if (hit) return hit
    const name = this.cwd.split('/').filter(Boolean).at(-1) ?? 'workspace'
    const created = await this.api.request('/api/workspaces', { method: 'POST', body: { path: this.cwd, name } })
    if (created.status === 409 && created.body?.workspace) return created.body.workspace
    if (created.status !== 201) throw new Error(`Alma would not take this folder: ${created.body?.error ?? created.status}`)
    return created.body
  }

  /**
   * The thread's model on a routed card: the gateway's model on Alma's
   * provider for that gateway. With no such provider the card says so and
   * runs on the thread's own model — never a made-up provider id Alma would
   * refuse at the first send.
   */
  async routedModel() {
    const why = (detail) => {
      this.events.notice?.(`not routed: ${detail}; this card runs on the thread's own model (magpie alma <model> adds the Magpie provider)`)
      return undefined
    }
    try {
      const listed = await this.api.request('/api/providers')
      if (listed.status !== 200) return why(`Alma did not list its providers (${listed.status})`)
      const provider = gatewayProvider(rowsOf(listed.body), this.gateway)
      return provider ? `${provider.id}:${this.wantModel}` : why(`Alma has no provider at ${this.gateway}`)
    } catch (error) {
      // Alma down is not a route problem: the open fails and says so, no "not routed" line.
      if (error?.unreachable) throw error
      return why(`Alma did not list its providers (${error.message})`)
    }
  }

  /**
   * The thread onto the model this spawn asks for. Alma REMEMBERS a thread's
   * model, so a route the host set outlives the route: a card set back to
   * direct (or spawned while the gateway was down) would go on calling the
   * gateway. So the host writes each switch it makes (`route` {from, to}) and
   * a spawn with no model of its own undoes the last one — only while the
   * thread is still on the model the host put it on (a model picked in the
   * Alma app since is the person's, and stays).
   */
  async settleModel(thread, last) {
    const current = thread.model ?? null
    // The host put the thread on its current model (the last switch it wrote says so).
    const ours = last != null && last.to != null && last.to === current
    // The thread's own model: under a route the host set, the one it had before.
    // null is a real value — Alma's default (a thread opened with no model reads null).
    const own = ours ? (last.from ?? null) : current
    const routing = Boolean(this.gateway && this.wantModel)
    const target = this.wantModel ? this.wantModel : ours ? own : current
    if (target === current) return { thread, route: null }
    // Setting the model is a PATCH of its own: a thread remembers the one it opened on.
    const put = await this.api.request(`/api/threads/${this.threadId}`, { method: 'PUT', body: { model: target } })
    if (put.status !== 200) return { thread, route: null }
    if (routing) return { thread: put.body, route: { from: own, to: target } }
    if (!this.wantModel) this.events.notice?.(`back on the thread's own model (${target ?? "Alma's default"}): this card runs direct`)
    return { thread: put.body, route: ours ? { from: own, to: null } : null }
  }

  /** `history`: the transcript's records so far (a resume), so the sync knows what it already holds. */
  async open({ resume, history } = {}) {
    const routed = Boolean(this.gateway && this.wantModel)
    if (routed) this.wantModel = await this.routedModel()
    let thread
    if (resume) {
      const found = await this.api.request(`/api/threads/${encodeURIComponent(resume)}`)
      if (found.status === 404) throw new AlmaThreadGone(resume)
      if (found.status !== 200 || !found.body?.id) throw new Error(`Alma did not open thread ${resume} (${found.status})`)
      thread = found.body
    } else {
      const space = await this.workspace()
      const title = `Cookrew · ${this.cwd.split('/').filter(Boolean).at(-1) ?? 'workspace'}`
      // A routed thread opens on Alma's own default first, and is moved to the
      // gateway after: what it opened on is what a direct spawn goes back to.
      const model = routed ? undefined : this.wantModel
      const created = await this.api.request('/api/threads', { method: 'POST', body: { title, workspaceId: space.id, ...(model ? { model } : {}) } })
      if (created.status !== 201) throw new Error(`Alma would not open a thread: ${created.body?.error ?? created.status}`)
      thread = created.body
    }
    this.threadId = thread.id
    const { thread: settled, route } = await this.settleModel(thread, lastRoute(history))
    thread = settled
    if (this.wantEffort) await this.api.request(`/api/threads/${this.threadId}`, { method: 'PUT', body: { reasoningEffort: this.wantEffort } })
    this.events.session?.({ id: this.threadId, resumed: Boolean(resume) })
    if (route) this.events.route?.(route)
    this.events.model?.({ model: thread.model ?? this.wantModel ?? '', effort: thread.reasoningEffort ?? '' })
    this.seeding = resume ? { mode: 'align', blocks: transcriptBlocks(history) } : { mode: 'baseline', blocks: [] }
    await this.connect({ quiet: false })
    // The read goes on in the background if Alma is slow; `beforeTurn` waits
    // for it (the lock) before the card's own prompt can be written.
    const reading = this.withLock(() => this.pass()).catch((error) => {
      this.events.notice?.(`the thread could not be read yet (${error.message}); still trying`)
    })
    await Promise.race([reading, new Promise((resolve) => setTimeout(resolve, FIRST_READ_MS).unref?.())])
    this.schedule(this.following() ? this.timing.pollMs : this.timing.idleMs)
    return { id: this.threadId, resumed: Boolean(resume) }
  }

  async connect({ quiet }) {
    this.wsTriedAt = Date.now()
    try {
      this.ws = await connectWebSocket(`${this.api.baseUrl.replace(/^http/, 'ws')}/ws/threads`, {
        onMessage: (text) => {
          if (this.threadId && text.includes(this.threadId)) this.wake()
        },
        onClose: () => {
          this.ws = null
        }
      })
    } catch (error) {
      // The socket stops a turn and hurries the sync; polling carries on without it.
      if (!quiet) this.events.notice?.(`stop is unavailable (${error.message})`)
    }
  }

  // ---- the single flight ----

  acquire() {
    const before = this.lockTail
    let release
    this.lockTail = new Promise((resolve) => (release = resolve))
    return before.then(() => {
      let done = false
      return () => {
        if (done) return
        done = true
        release()
      }
    })
  }

  async withLock(fn) {
    const release = await this.acquire()
    try {
      return await fn()
    } finally {
      release()
    }
  }

  following() {
    return Boolean(this.pending || (this.current && !this.current.ended) || this.lastBusy)
  }

  schedule(ms) {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.closed) return
    this.timerDue = Date.now() + ms
    this.timer = setTimeout(() => void this.tick(), ms)
    this.timer.unref?.()
  }

  async tick() {
    this.timer = null
    if (this.closed) return
    try {
      await this.withLock(() => this.pass())
      this.failSince = null
      this.failNoticed = false
    } catch (error) {
      this.passFailed(error)
    }
    if (this.closed) return
    if (!this.ws && Date.now() - this.wsTriedAt >= RECONNECT_MS) void this.connect({ quiet: true })
    this.schedule(this.following() || this.nudged ? this.timing.pollMs : this.timing.idleMs)
  }

  /** Something said the thread changed: read it soon, but never faster than the poll. */
  wake() {
    this.nudged = true
    if (!this.timer) return
    const due = Math.max(0, this.lastPassAt + this.timing.pollMs - Date.now())
    if (this.timerDue - Date.now() > due) this.schedule(due)
  }

  passFailed(error) {
    this.failSince = this.failSince ?? Date.now()
    if (this.pending && Date.now() - this.failSince >= this.timing.failMs) {
      const pending = this.pending
      this.pending = null
      this.ownBlockOpen = false
      pending.reject(error)
    }
    if (!this.failNoticed) {
      this.failNoticed = true
      this.events.notice?.(`Alma did not answer (${error.message}); still trying`)
    }
  }

  // ---- one read of the thread ----

  async runStatus() {
    const status = await this.api.request(`/api/threads/${this.threadId}/run-status?reply=1&ignoreShells=1`)
    if (status.status !== 200) throw new Error(`Alma did not say how the thread is (${status.status})`)
    return status.body ?? {}
  }

  /** The active path from the anchor on (the newest turn's user row), every page of it. */
  async activeRows() {
    const from = this.anchor
    const rows = []
    let offset = from?.offset ?? 0
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const answer = await this.api.request(`/api/threads/${this.threadId}/messages?page=1&limit=${PAGE}&offset=${offset}`)
      if (answer.status !== 200) throw new Error(`Alma did not list the thread (${answer.status})`)
      const body = answer.body
      // An Alma without pages answers every stored row: no anchor to keep.
      if (Array.isArray(body) || !Array.isArray(body?.messages)) {
        this.anchor = null
        return { rows: rowsOf(body), offset: 0, paged: false }
      }
      if (page === 0 && from && rowId(body.messages[0]) !== from.id) {
        // The path changed under the anchor (an edit, a rollback): read it all.
        this.anchor = null
        return this.activeRows()
      }
      rows.push(...body.messages)
      if (!body.hasMore || typeof body.nextOffset !== 'number') break
      offset = body.nextOffset
    }
    return { rows, offset: from?.offset ?? 0, paged: true }
  }

  async pass() {
    this.lastPassAt = Date.now()
    const status = await this.runStatus()
    const busy = status.state === 'running' || status.busy === true
    this.lastBusy = busy
    if (this.pending && busy) this.pending.sawBusy = true
    const sig = `${status.state}|${status.reply?.messageId ?? ''}|${status.endedAt ?? ''}|${busy}`
    const full = Date.now() - this.lastFullAt >= FULL_MS
    const need = this.seeding || this.pending || (this.current && !this.current.ended) || busy || this.nudged || sig !== this.lastSig || full
    this.lastSig = sig
    this.nudged = false
    if (!need) return
    if (full) this.anchor = null
    const read = await this.activeRows()
    if (!read.paged || !this.anchor) this.lastFullAt = Date.now()
    const turns = turnsOf(read.rows, read.offset)
    if (this.seeding) this.seed(turns)
    this.follow(turns, status, busy)
    this.settleUnbound(status, busy)
    if (read.paged) this.placeAnchor(turns)
    if (this.seeding) this.finishSeeding()
    if (this.pending) await this.approvals()
  }

  placeAnchor(turns) {
    const open = this.current && !this.current.ended ? turns.find((t) => t.id === this.current.id) : null
    const at = open ?? turns.at(-1)
    this.anchor = at ? { offset: at.offset, id: at.id } : this.anchor
  }

  seed(turns) {
    const { mode, blocks } = this.seeding
    if (mode === 'baseline') {
      for (const turn of turns) this.settled.add(turn.id)
      return
    }
    const matched = alignTurns(turns, blocks)
    const last = blocks.length - 1
    for (const turn of turns) {
      if (this.settled.has(turn.id) || this.current?.id === turn.id) continue
      const at = matched.get(turn.id)
      if (at === undefined) continue
      if (at === last && !blocks[at].ended && !this.current) {
        // The transcript's last turn never got its end: take it up where it stopped.
        this.current = this.follower(turn, { cursor: blocks[at].cursor, announce: true })
      } else this.settled.add(turn.id)
    }
  }

  finishSeeding() {
    this.seeding = null
    if (this.imported > 0) this.events.notice?.(`synced ${this.imported} turn${this.imported === 1 ? '' : 's'} from Alma`)
    this.imported = 0
  }

  follower(turn, { cursor = newCursor(), live = false, own = false, announce = false } = {}) {
    return { id: turn.id, cursor, live, own, announce, ended: false, quietPasses: 0, quietSince: null, missing: 0 }
  }

  /** The thread's turns into the transcript: the open one first, then each it lacks, in Alma's order. */
  follow(turns, status, busy) {
    const tail = turns.at(-1)
    const index = new Map(turns.map((turn, at) => [turn.id, at]))
    const followed = this.current
    if (followed) {
      const at = index.get(followed.id)
      if (at === undefined) {
        followed.missing += 1
        if (followed.missing >= MISSING_PASSES) this.closeCurrent(null)
      } else {
        followed.missing = 0
        const turn = turns[at]
        if (followed.announce) {
          followed.announce = false
          followed.live = busy && turn === tail
          this.events.turnReopen?.({ id: followed.id, live: followed.live })
        } else if (followed.ended && turn === tail && hasGrowth(turn, followed.cursor)) {
          // Alma went on with a turn it had ended (a background task's result): so does the card.
          this.settled.delete(followed.id)
          Object.assign(followed, { ended: false, quietPasses: 0, quietSince: null, live: !this.seeding })
          this.events.turnReopen?.({ id: followed.id, live: followed.live })
        }
        if (!followed.ended) this.advance(turn, turn === tail, status, busy)
      }
    }
    for (const [at, turn] of turns.entries()) {
      if (this.settled.has(turn.id) || turn.id === this.current?.id) continue
      const open = this.current && !this.current.ended ? this.current : null
      const openAt = open ? index.get(open.id) : undefined
      // Older than the turn being followed (a path rewritten behind it): after that one closes.
      if (openAt !== undefined && at < openAt) continue
      if (open) this.closeCurrent(openAt === undefined ? null : turns[openAt])
      this.openTurn(turn, turn === tail, busy)
      this.advance(turn, turn === tail, status, busy)
    }
  }

  advance(turn, isTail, status, busy) {
    const followed = this.current
    drawTurn(turn, followed.cursor, this.events, followed.live ? undefined : turn.lastAt ?? undefined)
    if (isTail) this.checkEnd(turn, status, busy)
    else this.closeCurrent(turn)
  }

  openTurn(turn, isTail, busy) {
    const pending = this.pending
    const mine = pending && !pending.bound && (sameText(turn.text, pending.text) || (turn.automated && (turn.startedAt ?? Infinity) >= pending.sentAt - SKEW_MS))
    if (mine) pending.bound = true
    if (mine && this.ownBlockOpen) {
      this.ownBlockOpen = false
      this.events.bind?.(turn.id)
      this.current = this.follower(turn, { live: true, own: true })
      return
    }
    // Any other turn (or the card's own, when something came between) gets a user record of its own.
    this.ownBlockOpen = false
    const live = !this.seeding || (isTail && busy)
    if (this.seeding) this.imported += 1
    this.events.turnStart?.({ id: turn.id, text: turn.text, ...(live ? {} : { at: turn.startedAt ?? undefined }), live, underPrompt: Boolean(pending) })
    this.current = this.follower(turn, { live, own: Boolean(mine) })
  }

  /** The followed turn is superseded (a later prompt) or gone: it ends only if Alma ended it. */
  closeCurrent(turn) {
    const followed = this.current
    this.current = null
    if (!followed) return
    this.settled.add(followed.id)
    if (followed.ended) return
    followed.ended = true
    const stop = turn ? stopOfReason(turn.endReason) : undefined
    // Ended before the next prompt's record is written, so the end lands on this turn.
    if (stop) return this.endTurn(followed, { stop, ...(followed.live ? {} : { at: turn.lastAt ?? undefined }) })
    const pending = this.pending
    // The card's own row left the thread (a rollback): its prompt is over, interrupted.
    if (!turn && pending && (followed.own || pending.bound)) return this.endTurn(followed, { stop: 'cancelled' })
    if (!turn && followed.live && !pending) this.events.turnLeave?.()
  }

  checkEnd(turn, status, busy) {
    const followed = this.current
    if (busy) {
      followed.quietPasses = 0
      followed.quietSince = null
      return
    }
    followed.quietPasses += 1
    followed.quietSince = followed.quietSince ?? Date.now()
    const pending = this.pending
    const ownTurn = Boolean(pending && (followed.own || pending.bound))
    const replyReason = status.reply && turn.ids.has(String(status.reply.messageId)) ? status.reply.turnEndReason : undefined
    const reason = turn.endReason ?? (typeof replyReason === 'string' ? replyReason : undefined)
    const fresh = this.outcomeFresh(status, turn, ownTurn)
    const wait = turn.rows.length > 0 ? this.timing.settleMs : this.timing.unansweredMs
    // History has no watching of ours behind it: its rows' own age is the quiet.
    const quietFor = this.seeding ? (turn.lastAt === null ? Infinity : Date.now() - turn.lastAt) : Date.now() - followed.quietSince
    const aged = quietFor >= wait
    if (reason === undefined && !aged) {
      if (!fresh && !(ownTurn && pending.sawBusy)) return
      // One more look: the newest row can blink out of Alma's list for a read.
      if (followed.quietPasses < 2) return
    }
    followed.ended = true
    this.settled.add(followed.id)
    this.endTurn(followed, { ...this.stopOf(status, reason, fresh, turn.rows.length > 0), ...(followed.live ? {} : { at: turn.lastAt ?? undefined }) })
  }

  outcomeFresh(status, turn, ownTurn) {
    const ended = typeof status.endedAt === 'string' ? Date.parse(status.endedAt) : NaN
    if (!Number.isFinite(ended)) return false
    if (turn.startedAt !== null) return ended >= turn.startedAt - SKEW_MS
    // The card's own send: Alma forgets the thread's last outcome when it takes one.
    return ownTurn
  }

  /** How a turn ended: Alma's fresh run outcome first, then the row's end reason, then its verdict on an unanswered prompt. */
  stopOf(status, reason, fresh, answered) {
    const error = typeof status.error === 'string' && status.error ? { error: status.error } : {}
    if (fresh && status.state === 'error') return { stop: 'error', ...error }
    if (fresh && status.state === 'stopped') return { stop: 'cancelled' }
    const byReason = stopOfReason(reason)
    if (byReason) return { stop: byReason }
    if (status.state === 'error' && !answered) return { stop: 'error', ...error }
    return { stop: 'end_turn' }
  }

  /** A turn from the Alma app is being followed live (the host's screen belongs to it). */
  liveTurnOpen() {
    return Boolean(this.current && !this.current.ended && this.current.live && !this.current.own)
  }

  endTurn(followed, end) {
    const pending = this.pending
    if (pending && (followed.own || pending.bound)) {
      this.events.turnEnd?.({ ...end, own: true })
      this.resolvePending(end)
      return
    }
    // The card's own user record is the transcript's last: an end now would land on it.
    if (this.ownBlockOpen) return
    this.events.turnEnd?.({ ...end, live: followed.live, underPrompt: Boolean(pending) })
  }

  /** The card's own send that never showed as a row of its own (steered, or not listed yet). */
  settleUnbound(status, busy) {
    const pending = this.pending
    if (!pending || pending.bound) return
    if (busy) {
      pending.quiet = 0
      return
    }
    pending.quiet += 1
    if (!(pending.sawBusy && pending.quiet >= 2) && Date.now() - pending.sentAt < this.timing.unansweredMs) return
    const fresh = typeof status.endedAt === 'string' && Date.parse(status.endedAt) >= pending.sentAt - SKEW_MS
    // Alma forgets the thread's last outcome when it takes a send, so an error now is this send's.
    const end = this.stopOf(status, typeof status.reply?.turnEndReason === 'string' ? status.reply.turnEndReason : undefined, fresh, false)
    this.events.turnEnd?.({ ...end, own: true })
    this.resolvePending(end)
  }

  resolvePending(end) {
    const pending = this.pending
    this.pending = null
    this.ownBlockOpen = false
    pending?.resolve({ stop: end.stop, ...(end.error ? { error: end.error } : {}) })
  }

  async approvals() {
    for (const ask of rowsOf((await this.api.request('/api/handoff/tool-approvals')).body)) {
      if (ask?.threadId && ask.threadId !== this.threadId) continue
      await this.answer(ask)
    }
  }

  // ---- the card's own turn ----

  /**
   * Before the host writes a prompt of its own: catch up with the thread, and
   * say whether the card may go (false: a turn from the app is live; the host
   * queues the prompt behind it). On true the sync is held until `prompt`, so
   * nothing is written between the host's user record and the send.
   */
  async beforeTurn() {
    const release = await this.acquire()
    try {
      await this.pass()
    } catch {
      // The send itself says what is wrong.
    }
    if (this.current && !this.current.ended && this.current.live) {
      release()
      return false
    }
    // A quiet turn left open (history Alma had not finished with) closes here: the card's prompt follows it.
    if (this.current && !this.current.ended) {
      this.settled.add(this.current.id)
      this.current.ended = true
    }
    this.held = release
    const timer = setTimeout(() => {
      if (this.held === release) {
        this.held = null
        release()
      }
    }, HELD_MS)
    timer.unref?.()
    return true
  }

  /** One turn of the card's own: send, then the sync follows it until Alma ends it. */
  async prompt(text) {
    const release = this.held ?? (await this.acquire())
    this.held = null
    const pending = { text, sentAt: Date.now(), bound: false, sawBusy: false, quiet: 0 }
    pending.promise = new Promise((resolve, reject) => {
      pending.resolve = resolve
      pending.reject = reject
    })
    try {
      this.pending = pending
      this.ownBlockOpen = true
      const sent = await this.api.request(`/api/threads/${this.threadId}/send`, { method: 'POST', body: { text, ...(this.wantModel ? { model: this.wantModel } : {}) } })
      if (sent.status === 409) throw new Error('Alma is busy with another turn on this thread')
      const steered = sent.status === 200 && sent.body?.steered === true
      if (sent.status !== 202 && !steered) throw new Error(`Alma would not take the prompt: ${sent.body?.error ?? sent.status}`)
    } catch (error) {
      if (this.pending === pending) {
        this.pending = null
        this.ownBlockOpen = false
      }
      release()
      throw error
    }
    release()
    this.wake()
    return pending.promise
  }

  async answer(ask) {
    // One request is answered once, even if a poll still lists it while the answer lands.
    if (this.answered.has(ask.requestId)) return
    this.answered.add(ask.requestId)
    const about = [ask.title, ask.message].filter((v) => typeof v === 'string' && v.trim()).join(': ')
    const options = [
      { id: 'allow_once', name: 'Allow once' },
      { id: 'allow_always', name: 'Always allow' },
      { id: 'deny', name: 'Deny' }
    ]
    this.events.permissionRecord?.({ about: about || 'Alma needs permission', options: options.map((o) => o.name) })
    let index = await this.events.permission({ about: about || 'Alma needs permission', options })
    if (index === null || index === undefined) index = options.length - 1
    const action = options[index]?.id ?? 'deny'
    await this.api.request('/api/handoff/tool-approvals', { method: 'POST', body: { requestId: ask.requestId, response: { action } } })
    this.events.answered(options[index]?.name ?? 'Denied')
  }

  /** Escape in a turn: Alma's only stop is the socket's. */
  async cancel() {
    if (!this.ws) await this.connect({ quiet: true })
    if (!this.ws) return false
    this.ws.send({ type: 'stop_generation', data: { threadId: this.threadId } })
    return true
  }

  close() {
    this.closed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.ws?.close()
    this.ws = null
    const pending = this.pending
    this.pending = null
    pending?.reject(new Error('the Alma session closed'))
  }
}
