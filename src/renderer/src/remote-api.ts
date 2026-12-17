import { readHandoffs } from '../../shared/browser-handoff'
import { readGuides } from '../../shared/guide'
import { inputRefused } from './prompt/input-refused'
import type { StrayPane } from '../../shared/stray-pane'
import type { LaunchFailure } from '../../shared/launch-failure'
import type { ImageBytes, ImageRef } from '../../shared/prompt-images'
import { ROUTE_HTTP_SCHEMA_VERSION, ROUTE_SCHEMA_PARAM, type CardRouteState, type RouteState } from '../../shared/route'
import { AuthError, authStore, type AuthScope } from './auth-gate'
import { ReconnectingStream, attachTerminalStream } from './live-stream'
import { recordLatency, setDesktopName, setPathLink, setRegistryOrigin } from './path-link'
import type { CompanionAccount } from '../../main/companion-account'
import type { AccountStatus } from '../../shared/account-v2'
import type { AgentTuning, AgentTuningState } from '../../shared/agent-tuning'
import type { SubagentInfo } from '../../shared/subagents'
import type { MonitorInfo } from '../../shared/monitors'
import type { BoardSnapshotLike, CookrewApi } from './api'
import type {
  LaneInfo,
  LandResult, CanvasNode, GitInfo, WorkspaceList, WorkspaceState } from '../../shared/model'
import type { SecretListing } from '../../shared/secret-slot'
import type { UiCommandEvent } from '../../shared/sous-ui'
import type { InboxRow } from '../../shared/inbox-rank'
import type { Alternate } from '../../shared/sous-decide'
import type { TerminalActivity, TurnRecord } from '../../shared/turn'
import type { VersionPinRecord } from '../../shared/version-pin'
import type { RenameOutcome } from '../../shared/rename-plan'
import type { FleetEvent } from '../../shared/fleet'
import type { UnlockAnswer, UnlockBegin } from '../../shared/remote-unlock'
import { UNLOCK_GRANT_EVENT, UNLOCK_GRANT_PATH, type GrantAsked, type GrantDone, type GrantList, type GrantRefusal, type GrantStatus } from '../../shared/unlock-grant'
import { apiPath } from './api-base'
import { machineScope, registerScopeState, scopeNeedsMachine, heldScope, machineLeft, relayRefusedSession } from './machine-scope'
import { USE_SOURCES_PATH, type UseSourceList, type UseSourceOpened, type UseSourceSettings } from '../../shared/use-sources'
import type { SetupLineNow, SetupLineRun, SetupStart } from '../../shared/setup-line'
import { parseRemoteState, type RemoteAccess, type RemoteAnswer } from '../../shared/remote-access'
import { planeFetch } from './plane-fetch'
import { RELAY_ANSWER_MS, joinInFlight } from './in-flight'
import { RELAY_FULL_WORDS, isRelayFull, waitOutRelayFull } from './relay-full'
import { planeHealth } from './plane-health'
import { registerPlaneStream } from './plane-streams'
import { openEventSource } from './rtc-plane'
import { memberRoom } from './room-scope-state'
import { createRawInputQueue } from './raw-input-queue'
import { relayAccountMachines, ZOOM_ACCOUNT_MAX_AGE_MS } from './relay-machines'
import { deviceSeat, seated, settleSeat, takeSeat } from './device-seat'
import { SEAT_GONE, type WorkspaceCheck, type WorkspaceRemovePlan } from '../../shared/workspace-door'
import type { SousCommandResult } from '../../main/sous-control'
import { mentionsAgent, ROOM_TEXT_MAX, type RoomMessage } from '../../shared/room'
import { parseRoomAction } from '../../shared/room-work'
import { chatErrorOf, chatMessagesOf, chatRoomOf, sentMessageOf, type ChatAnswer, type ChatRoomRead } from '../../shared/room-chat'
import type { WorkspaceMeta } from '../../shared/model'
import { fetchGauges } from './relay-gauges'
import { relayMachines, relayMachineWhy } from './relay-machine-call'
import { parseMachineGauges } from '../../shared/machine-gauges'
import { isStripeCheckoutUrl } from '../../shared/stripe-checkout'
import { SKIN_PATH } from '../../shared/skins'
import { decodeArtifactResponse, decodeFileResponse, type ArtifactFile, type ArtifactPayload } from './artifact/artifact-decode'
import { decodeFilesListing, decodeFilesRoots, type FilesRoots } from './artifact/files-data'
import type { Listing } from '../../main/file-server'

/**
 * CookrewApi over HTTP + Server-Sent-Events, used when the renderer bundle is
 * served to a phone browser by the mobile server (window.COOKREW_MOBILE marker).
 * Same UI, no Electron: IPC invokes become fetches, IPC pushes become SSE.
 *
 * Browser commands stay silent here on purpose. With C-2 enabled, the
 * node-owned headless runtime owns automation while desktop and phone render
 * and drive its shared stream. Flag-off phones retain the legacy /thumb view.
 */

/**
 * Pairing token (C1): the desktop's pairing URL carries `?token=`; auth-gate
 * lifts it into storage and strips it from the address bar. Mutating routes
 * require it as a bearer header; read-only GETs/SSE stay open.
 */
/**
 * A write the VIEW makes on its own — a resize on open, marking a turn seen —
 * as opposed to one the person made. On a read-only device (the TV wall) the
 * first kind is refused too, and must not raise the re-pair screen: nobody
 * asked to write, and a screen without a pointer cannot dismiss it. Measured
 * 2026-09-06 — Sous zoomed the TV into a terminal and the resize's 401 put
 * "Read-only device" over the whole wall.
 */
interface ParseOptions {
  passive?: boolean
  /** Abort the request (raw-input-queue.ts gives up on a hung keystroke). */
  signal?: AbortSignal
  /**
   * Is the machine this was asked of still the one in scope (machine-scope.ts
   * · heldScope, taken before the request). An answer's body is read after
   * its head, and another machine can be entered in between: what the body
   * says is then acted on for nobody.
   */
  sameMachine?: () => boolean
}

/** Turn a server answer into a value, or into the right kind of failure. */
/** The Mac ANSWERED, with a status that is not a success: not a transport failure. */
export class HttpStatusError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The refusal's own body, for a route that says more than a sentence. */
    readonly detail?: unknown
  ) {
    super(message)
    this.name = 'HttpStatusError'
  }
}

async function readHttpFailure(response: Response, sameMachine: () => boolean, passive?: boolean) {
  const detail: unknown = await response.json().catch(() => ({ error: String(response.status) }))
  // Check before reporting a refusal or settling a seat on the device.
  if (!sameMachine()) throw machineLeft()
  const body = detail as { error?: unknown; why?: unknown } | null
  const message = typeof body?.error === 'string' ? body.error : `HTTP ${response.status}`
  const httpError = new HttpStatusError(message, response.status, detail)
  if (relayRefusedSession(response.status, body?.error)) return { failure: httpError, body }
  if (response.status === 401) {
    const failure = new AuthError(message, /read-only/i.test(message) ? 'read-only' : 'none')
    if (!(passive && failure.scope === 'read-only')) authStore().report(failure)
    return { failure, body }
  }
  // The workspace this phone stood on is gone: back to following the desktop.
  if (response.status === 409 && message === SEAT_GONE && settleSeat({ workspaces: [] })) sharedEvents().reopen()
  return { failure: httpError, body }
}

async function parse<T>(response: Response, options: ParseOptions = {}): Promise<T> {
  const sameMachine = options.sameMachine ?? heldScope()
  if (!response.ok) throw (await readHttpFailure(response, sameMachine, options.passive)).failure
  const text = await response.text()
  if (!sameMachine()) throw machineLeft()
  return (text ? JSON.parse(text) : undefined) as T
}

/**
 * GETs IN FLIGHT, shared. Two components asking the same URL in the same tick
 * used to make two requests: App and EventToast both pulled /api/workspace at
 * boot (228 KB compressed, twice), App and WorkspaceSwitcher both listed the
 * workspaces. Over the relay each is an exchange. While a GET is unanswered a
 * second identical GET joins it — the answer both would have got — and the
 * entry is dropped the moment it settles, so nothing here ever serves a stale
 * body and a retry after a failure is a fresh request. Perf lane L7.
 */
const inFlightGets = new Map<string, Promise<unknown>>()

/**
 * How long a GET may be joined. A request that hangs — a dead relay holding
 * the socket — must not pin its key for the browser's whole socket timeout,
 * or the resync re-pull would join the hang instead of asking afresh.
 */
const SHARE_GET_MS = 10_000

/** Each attached terminal's stream name, from its hello (ptySeed). */
const seedStreamIds = new Map<string, string>()
/** Seeds asked for before the stream's hello named it: answered when it does. */
const seedStreamWaiters = new Map<string, Array<(id: string | null) => void>>()

/** The stream's name, waiting a little for a hello still on its way (a card opened straight into LIVE asks first). */
function seedStreamId(terminalId: string, waitMs = 5000): Promise<string | null> {
  const known = seedStreamIds.get(terminalId)
  if (known) return Promise.resolve(known)
  return new Promise((resolve) => {
    const list = seedStreamWaiters.get(terminalId) ?? []
    const timer = setTimeout(() => done(null), waitMs)
    const done = (id: string | null): void => {
      clearTimeout(timer)
      const rest = (seedStreamWaiters.get(terminalId) ?? []).filter((one) => one !== done)
      if (rest.length > 0) seedStreamWaiters.set(terminalId, rest)
      else seedStreamWaiters.delete(terminalId)
      resolve(id)
    }
    seedStreamWaiters.set(terminalId, [...list, done])
  })
}

async function req<T>(route: string, method = 'GET', body?: unknown, parseOptions: ParseOptions = {}): Promise<T> {
  // Part of the key as well as the request: an answer for one workspace must
  // never be shared with a read made after the phone moved to another.
  const path = seated(route)
  if (method !== 'GET' || body !== undefined) {
    // A write may change what any GET in flight would answer; nobody asking
    // after it may be handed the answer from before it.
    inFlightGets.clear()
    return reqOnce<T>(path, method, body, parseOptions)
  }
  const shared = inFlightGets.get(path)
  if (shared) return shared as Promise<T>
  const forget = (): void => {
    if (inFlightGets.get(path) === own) inFlightGets.delete(path)
  }
  const own = reqOnce<T>(path, method, undefined, parseOptions).finally(forget)
  inFlightGets.set(path, own)
  setTimeout(forget, SHARE_GET_MS)
  return own
}

/**
 * One request as its caller sees it. A read waits out a full relay; a write
 * hears about it at once (relay-full.ts says why). So does a caller with its
 * own signal, which keeps its own deadline and its own retries.
 */
async function reqOnce<T>(path: string, method: string, body: unknown, parseOptions: ParseOptions): Promise<T> {
  // THE PATH NAMES ONE MACHINE AND THE TOKEN IS READ AT EACH TRY. A try made
  // after another machine was entered would send that machine's token to this
  // path's address, so there is none: the read ends where its machine did.
  const sameMachine = heldScope()
  const attempt = (): Promise<T> => (sameMachine() ? reqAttempt<T>(path, method, body, { ...parseOptions, sameMachine }) : Promise.reject(machineLeft()))
  try {
    return await (method === 'GET' && !parseOptions.signal ? waitOutRelayFull(attempt) : attempt())
  } catch (error) {
    throw isRelayFull(error) ? new HttpStatusError(RELAY_FULL_WORDS, 503) : error
  }
}

async function reqAttempt<T>(path: string, method: string, body: unknown, parseOptions: ParseOptions): Promise<T> {
  const options: RequestInit = { method, ...(parseOptions.signal ? { signal: parseOptions.signal } : {}) }
  const headers: Record<string, string> = {}
  const token = authStore().token()
  if (token) headers.authorization = `Bearer ${token}`
  if (body !== undefined) {
    headers['content-type'] = 'application/json'
    options.body = JSON.stringify(body)
  }
  if (Object.keys(headers).length > 0) options.headers = headers
  // The path badge's latency is the round trip of a request the companion was
  // making anyway. A synthetic ping would measure a path nobody is using.
  const started = Date.now()
  try {
    // planeFetch, not fetch: it supplies the credential mode the current data
    // plane needs (same-origin on a machine's own page, no cookie at all
    // cross-origin to the Mac) and reports the transport failures that are the
    // only evidence a direct plane has died.
    return parse<T>(await planeFetch(path, options), parseOptions)
  } finally {
    recordLatency(Date.now() - started)
  }
}

/** A refused ask is the card's to read out, with the state it names when it names one. */
const refusal = (error: unknown): RemoteAnswer => {
  const state = error instanceof HttpStatusError ? parseRemoteState((error.detail as { state?: unknown } | undefined)?.state) : null
  return { ok: false, error: error instanceof Error ? error.message : String(error), ...(state ? { state } : {}) }
}

/**
 * Send one attachment as RAW BYTES.
 *
 * It used to go as base64 inside JSON, which put 33% more bytes on a link
 * where bytes are the scarce thing, and made the desktop's main process build
 * a 27 MB string and JSON.parse it — the whole app stalled for the length of
 * every upload. A Blob goes out as-is and streams.
 */
async function upload(name: string, body: Blob): Promise<string> {
  const headers: Record<string, string> = { 'content-type': 'application/octet-stream' }
  const token = authStore().token()
  if (token) headers.authorization = `Bearer ${token}`
  const sameMachine = heldScope()
  const result = await parse<{ path: string }>(
    // Idempotent: the bytes land under a fresh name, so an upload the plane
    // dropped (a long one starves the direct link) goes again on the relay.
    await planeFetch(
      apiPath(`/api/attachments?name=${encodeURIComponent(name)}`),
      { method: 'POST', headers, body },
      { idempotent: true }
    ),
    { sameMachine }
  )
  return result.path
}

/**
 * One chunk of a reply in the Mac's local voice (POST /api/speak,
 * main/local-voice.ts): the text out, its audio back.
 */
const speaking = new Map<string, AbortController>()

async function speakAudio(text: string, lang?: 'zh' | 'en', requestId?: string): Promise<Blob> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  const token = authStore().token()
  if (token) headers.authorization = `Bearer ${token}`
  const controller = new AbortController()
  if (requestId) speaking.set(requestId, controller)
  const sameMachine = heldScope()
  try {
    const response = await planeFetch(apiPath('/api/speak'), { method: 'POST', headers, body: JSON.stringify({ text, ...(lang ? { lang } : {}) }), signal: controller.signal })
    if (!response.ok) await parse(response, { sameMachine })
    return await response.blob()
  } finally {
    if (requestId) speaking.delete(requestId)
  }
}

/** A chunk the phone no longer wants: hanging up stops the Mac making it (mobile-api). */
function speakCancel(requestId: string): void {
  speaking.get(requestId)?.abort()
}

/**
 * One recording from the phone's mic, for the Mac to hear (POST /api/listen,
 * main/hear-file.ts). Raw bytes, like an attachment; the answer is the words.
 */
async function hearRecording(audio: Blob, signal?: AbortSignal): Promise<{ text: string; alternates: Record<string, string> }> {
  const headers: Record<string, string> = { 'content-type': audio.type || 'audio/wav' }
  const token = authStore().token()
  if (token) headers.authorization = `Bearer ${token}`
  const sameMachine = heldScope()
  const heard = await parse<{ text?: string; alternates?: Record<string, string> }>(
    await planeFetch(apiPath('/api/listen'), { method: 'POST', headers, body: audio, ...(signal ? { signal } : {}) }),
    { sameMachine }
  )
  return { text: heard.text ?? '', alternates: heard.alternates ?? {} }
}

/**
 * A prompt's picture, as raw bytes (mobile-api · /api/image). A picture that
 * is not there, or not the phone's to see, is a 404: nothing to draw.
 */
async function readImage(ref: ImageRef): Promise<ImageBytes | null> {
  const query =
    'path' in ref
      ? `path=${encodeURIComponent(ref.path)}`
      : `file=${encodeURIComponent(ref.file)}&uuid=${encodeURIComponent(ref.uuid)}&i=${ref.i}`
  const url = 'path' in ref ? apiPath(`/api/image?${query}`) : apiPath(`/api/terminal/${encodeURIComponent(ref.terminalId)}/image?${query}`)
  const headers: Record<string, string> = {}
  const token = authStore().token()
  if (token) headers.authorization = `Bearer ${token}`
  const response = await planeFetch(url, { headers })
  if (!response.ok) return null
  return { mime: response.headers.get('content-type') ?? 'image/png', bytes: new Uint8Array(await response.arrayBuffer()) }
}

/**
 * AN ARTIFACT, FOR THIS DEVICE TO DRAW ITSELF (mobile-api · /api/artifact/<id>,
 * main/artifact-view.ts): a note's markdown, a page's address, a refusal, or a
 * file card's bytes, sent once over the plane already carrying the session.
 *
 * Its own fetch rather than req(): a file answer is bytes, not JSON. It still
 * goes the way every read does — apiPath for the machine and plane, the seat
 * (the route reads the seated workspace), the pairing token, planeFetch — and
 * a refusal goes through parse(), so a 401 reaches the re-pair screen and a
 * 404's own words reach the sheet. `fallbackName` is the card's name, for when
 * the route's name header cannot be read across origins.
 */
function fetchSeatedRead(path: string, init: Pick<RequestInit, 'signal'> = {}): Promise<Response> {
  const headers: Record<string, string> = {}
  const token = authStore().token()
  if (token) headers.authorization = `Bearer ${token}`
  return planeFetch(seated(path), { ...init, headers })
}

export async function artifactView(id: string, fallbackName?: string, signal?: AbortSignal): Promise<ArtifactPayload> {
  const sameMachine = heldScope()
  const response = await fetchSeatedRead(apiPath(`/api/artifact/${encodeURIComponent(id)}`), { signal })
  if (!response.ok) return parse<never>(response, { sameMachine })
  const view = await decodeArtifactResponse(response, fallbackName)
  // Bytes read after another machine was entered are that one's to ignore.
  if (!sameMachine()) throw machineLeft()
  return view
}

export type FilesRefusal = { readonly error: string; readonly why: string }

const FILES_UNREACHABLE = 'The computer did not answer for its files. It may need a newer Cookrew, or try again in a moment.'

async function filesRead<T>(path: string, decode: (response: Response) => Promise<T>, signal?: AbortSignal): Promise<T | FilesRefusal> {
  const sameMachine = heldScope()
  const stillReading = (): boolean => !signal?.aborted && sameMachine()
  const response = await fetchSeatedRead(path, { signal })
  if (!response.ok) {
    const { failure, body } = await readHttpFailure(response, stillReading)
    // A refusal without a why (a relay error, an older computer without /api/files) gets plain words.
    return { error: failure.message, why: typeof body?.why === 'string' ? body.why : FILES_UNREACHABLE }
  }
  const value = await decode(response)
  if (!stillReading()) throw machineLeft()
  return value
}

export function filesRoots(signal?: AbortSignal): Promise<FilesRoots | FilesRefusal> {
  return filesRead(apiPath('/api/files/roots'), decodeFilesRoots, signal)
}

export function filesList(root: string, path: string, signal?: AbortSignal): Promise<Listing | FilesRefusal> {
  const query = new URLSearchParams({ root, path })
  return filesRead(apiPath(`/api/files/list?${query}`), decodeFilesListing, signal)
}

export function filesRaw(root: string, path: string, signal?: AbortSignal): Promise<ArtifactFile | FilesRefusal> {
  const query = new URLSearchParams({ root, path })
  const fallbackName = path.slice(path.lastIndexOf('/') + 1)
  return filesRead(apiPath(`/api/files/raw?${query}`), (response) => decodeFileResponse(response, 'x-cookrew-file', fallbackName), signal)
}

/**
 * How many uploads may be in flight together.
 *
 * Uploading one at a time cost a full round trip per file, and on a relayed
 * tailnet a round trip is 300 ms to 2.5 s — five screenshots meant five of
 * them end to end. A small bound overlaps that latency without letting a
 * dozen large files fight each other for a thin link.
 */
const UPLOAD_CONCURRENCY = 3

/** Map with bounded concurrency, preserving input order in the result. */
async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const at = next++
      results[at] = await run(items[at])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

/**
 * Fire-and-forget POST for streams of small events (keystrokes, resizes).
 * The rejection is still dropped here — there is no caller to hand it to —
 * but req() has already REPORTED an auth failure to the store by this point,
 * so the re-pair screen appears even though nothing awaits this promise. That
 * report is deduplicated, so a held-down key raises one screen, not hundreds.
 */
function post(path: string, body: unknown): void {
  void req(path, 'POST', body).catch(() => undefined)
}

/** The view's own housekeeping writes: refused quietly on a read-only device. */
function passivePost(path: string, body: unknown): void {
  void req(path, 'POST', body, { passive: true }).catch(() => undefined)
}

/**
 * Keystrokes for the terminal, ordered and coalesced (raw-input-queue.ts).
 * req() has already reported any auth failure to the store by the time the
 * queue swallows the rejection — same contract as post() above. A batch that
 * got no answer at all is sent again with its id; one the Mac answered,
 * whatever it said, is not.
 */
const rawInput = createRawInputQueue(
  (terminalId, data, signal, id) => req(apiPath(`/api/terminal/${terminalId}/raw`), 'POST', { data, id }, { signal }),
  // An answer from the Mac (any status, or a body that was not JSON) is not
  // sent again: only a batch that got no answer at all may not have been
  // typed. A 502-504 is the relay saying it could not reach the Mac.
  {
    retryable: (error) =>
      error instanceof HttpStatusError
        ? error.status >= 502 && error.status <= 504
        : !(error instanceof AuthError) && !(error instanceof SyntaxError),
    refused: (terminalId, data, error) => {
      // The refusal's own sentence, when the Mac named one: the box shows why
      // the keys came back instead of guessing at a task that may be over.
      if (error instanceof HttpStatusError && error.status === 409) {
        inputRefused.emit(terminalId, data, error.message === `HTTP ${error.status}` ? undefined : error.message)
      }
    }
  }
)

/**
 * Ask the server what the current credential is worth. Used to verify a
 * pasted token during re-pairing, and on boot so an unpaired phone says so
 * before the user discovers it by pressing something.
 */
export async function checkAuth(candidate?: string): Promise<AuthScope> {
  const token = candidate ?? authStore().token()
  const sameMachine = heldScope()
  const response = await planeFetch(apiPath('/api/auth/status'), {
    headers: token ? { authorization: `Bearer ${token}` } : undefined
  })
  if (!response.ok) throw new Error(`Auth check failed (HTTP ${response.status})`)
  const body = (await response.json()) as { scope?: AuthScope; required?: boolean }
  // What this machine made of the credential is no word on the next one's.
  if (!sameMachine()) throw machineLeft()
  // A server with no token configured authorizes everything; report that as
  // full access rather than as "none", which would strand the UI behind a
  // re-pair screen it can never satisfy.
  if (body.required === false) return 'pairing'
  return body.scope ?? 'none'
}

/**
 * One shared /api/events stream for workspace state, workspace list and
 * terminal activity — and the client's ONLY source of canvas updates, so it
 * heals itself. EventSource retries the failures it considers retryable and
 * gives up on the rest; a phone that loses this stream for good sits on
 * whatever it last drew, which after a reload is nothing at all.
 */
let events: ReconnectingStream | null = null
/** Takes the shared stream off the plane's list of streams to restart. */
let eventsOffPlane: (() => void) | null = null
/** Whether the shared stream has connected before. See `open` below. */
let streamOpenedOnce = false

/**
 * THE HITL BOOK, AS THE STREAM OPENED WITH IT (mobile-api.ts · GET /api/events
 * sends a `hitl-book` frame to a paired page): the bar's boot read of its
 * machine's book with no request of its own (perf budget, tests/perf/budgets.ts).
 * A machine that sends no such frame (an older one) is asked by GET after
 * BOOK_FRAME_MS. Forgotten when the stream is (another machine entered).
 */
type HitlBookAnswer = { cutoff: number; rows: unknown[] }
let bookFrame: HitlBookAnswer | null = null
let bookWaiters: Array<(book: HitlBookAnswer) => void> = []
const BOOK_FRAME_MS = 5000

const isBookAnswer = (v: unknown): v is HitlBookAnswer =>
  typeof v === 'object' && v !== null && typeof (v as HitlBookAnswer).cutoff === 'number' && Array.isArray((v as HitlBookAnswer).rows)

function tookBookFrame(book: unknown): void {
  if (!isBookAnswer(book)) return
  bookFrame = book
  const waiting = bookWaiters
  bookWaiters = []
  for (const resolve of waiting) resolve(book)
}

/** The book from the stream's opening frame, else (an older machine) from its own read. */
function hitlBookOf(read: () => Promise<HitlBookAnswer>): Promise<HitlBookAnswer> {
  if (bookFrame) return Promise.resolve(bookFrame)
  sharedEvents()
  return new Promise((resolve, reject) => {
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      bookWaiters = bookWaiters.filter((w) => w !== take)
      read().then(resolve, reject)
    }, BOOK_FRAME_MS)
    const take = (book: HitlBookAnswer): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(book)
    }
    bookWaiters = [...bookWaiters, take]
  })
}

/**
 * WHO WANTS TO KNOW THE STREAM IS BACK. A frame sent into a gap is lost, and
 * the stream reopens with the workspace but not with everything that only
 * ever comes as changes. `live` is the one sign of a gap that always arrives:
 * a browser redialling by itself never reports the stream down, so only the
 * very first clean connect is passed over, and the page's own pull covers it.
 */
const streamBackListeners = new Set<() => void>()
let streamConnectedOrFailed = false

function noteStreamState(state: 'live' | 'reconnecting' | 'failed'): void {
  const back = state === 'live' && streamConnectedOrFailed
  streamConnectedOrFailed = true
  if (back) for (const listener of streamBackListeners) listener()
}

function onStreamBack(listener: () => void): () => void {
  streamBackListeners.add(listener)
  return () => void streamBackListeners.delete(listener)
}

/** One per page load: what the companion spends to skip one snapshot. */
function bootNonce(): string {
  const random = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)
  return random.replace(/[^a-z0-9-]/gi, '').slice(0, 36)
}

/**
 * The route schema this client can read, in the URL (shared/route.ts ·
 * ROUTE_SCHEMA_PARAM). An old client never adds it, so a Mac on the new
 * server refuses it the route rather than handing it a projection whose
 * `withheld` and `remoteRisks` rows it cannot render.
 */
function routeSchemaPath(path: string): string {
  const at = path.indexOf('?')
  if (at < 0) return `${path}?${ROUTE_SCHEMA_PARAM}=${ROUTE_HTTP_SCHEMA_VERSION}`
  return `${path}&${ROUTE_SCHEMA_PARAM}=${ROUTE_HTTP_SCHEMA_VERSION}`
}

function sharedEvents(): ReconnectingStream {
  // openEventSource adds the credential in whichever way this plane allows.
  // Reads are gated now, so a tokenless stream is a 401 the client would retry
  // forever.
  if (!events) {
    const stream = new ReconnectingStream({
      // The URL is composed at every (re)connect, never captured — so this
      // stream lands on whichever plane is carrying the session at the moment
      // it reconnects.
      open: () => {
        // THE FIRST CONNECT SAYS IT IS BOOTING FROM THE PULL. The stream
        // used to open with a full workspace snapshot — the same document
        // loadWorkspace was fetching at that very moment, a second 228 KB
        // through the relay. `boot=<nonce>` asks the companion to skip that
        // one frame, and the companion spends the nonce on first sight: a
        // browser that reconnects BY ITSELF re-dials this same URL, and that
        // reconnect — like every one this stream makes without the nonce —
        // gets the snapshot, which is how a dropped stream heals (L7).
        const first = !streamOpenedOnce
        streamOpenedOnce = true
        return openEventSource(seated(apiPath(routeSchemaPath(first ? `/api/events?boot=${bootNonce()}` : '/api/events'))))
      },
      // The one place the companion learns its link is down. Without this the
      // badge would report the address bar forever, which is a memory rather
      // than a fact the moment the channel dies.
      onState: (state) => {
        setPathLink(state)
        noteStreamState(state)
      },
      // A direct plane that cannot deliver this stream within SWITCH_PROVE_MS
      // carries nothing a session needs (live-stream.ts): the link is asked
      // whether it is there, and the plane given up when it is not, while
      // the old stream keeps the session. A no-op on the relay.
      onSwitchFailed: () => planeHealth().suspect('a new stream delivered nothing')
    })
    events = stream
    // A live stream does not re-read its own URL, so a plane switch has to
    // push it. It lives as long as the machine is in scope: the unsubscribe
    // is kept for the day another machine is entered (leaveMachine).
    eventsOffPlane = registerPlaneStream({ restart: () => stream.restart(), revive: () => stream.revive() })
    // A workspace removed from under this phone: back to following the desktop.
    // A change of seat, not of path: the old stream must stop speaking (live-stream.ts · reopen).
    stream.on('workspaces', (e) => {
      if (settleSeat(parseOnce<WorkspaceList>(e))) stream.reopen()
    })
    stream.on('hitl-book', (e) => tookBookFrame(parseOnce<unknown>(e)))
  }
  return events
}

/**
 * One event, parsed ONCE, however many listeners want it.
 *
 * This used to be `cb(JSON.parse(e.data))` — inside the per-listener callback,
 * so the parse ran once PER SUBSCRIBER. Three components subscribe to
 * 'workspace' (App, EventToast, DirectoryManager) and that payload is 520 KB on
 * the owner's board, so every broadcast cost about 2 MB of JSON parsing and
 * left FOUR independent object graphs of the whole board alive at once —
 * measured on the phone, where the memory ceiling is real.
 *
 * The waste is worst where the need is smallest: EventToast parses half a
 * megabyte to read `s.name`, one string.
 *
 * A WeakMap keyed on the MessageEvent is what makes this safe. Every listener
 * for one event receives the SAME event object, so the first parse wins and the
 * rest are lookups; a different event is a different key, so nothing stale can
 * be served. Keeping it weak means the parsed board dies with the event rather
 * than being pinned by this cache — the opposite of the leak it would otherwise
 * introduce.
 *
 * Listeners still share one object instead of getting private copies. That was
 * already true of every IPC consumer on the desktop path, and these consumers
 * only read — a subscriber that mutated its payload was already broken.
 */
const parsedEvents = new WeakMap<MessageEvent, unknown>()

/** Exported for the test that pins "N listeners, one parse". */
export function parseOnce<T>(e: MessageEvent): T {
  const hit = parsedEvents.get(e)
  if (hit !== undefined) return hit as T
  const parsed = JSON.parse(e.data) as T
  parsedEvents.set(e, parsed)
  return parsed
}

const SOUS_CALLER_KEY = 'cookrew-sous-caller'

/** A stable id for this browser install, minted once. */
function sousCallerId(): string {
  try {
    const existing = localStorage.getItem(SOUS_CALLER_KEY)
    if (existing) return existing
    const minted = `phone-${Math.random().toString(36).slice(2, 10)}`
    localStorage.setItem(SOUS_CALLER_KEY, minted)
    return minted
  } catch {
    return 'phone'
  }
}

function subscribe<T>(event: string, cb: (data: T) => void): () => void {
  return sharedEvents().on(event, (e) => cb(parseOnce<T>(e)))
}

/**
 * Ask once at boot whether this device is still paired.
 *
 * Only a hard 'none' raises the screen. A read-only device is a legitimate,
 * fully usable state — the TV wall is one by design — so it stays quiet until
 * the user actually attempts a write and gets a 401 back.
 */
function checkAuthOnBoot(): void {
  void checkAuth()
    .then((scope) => {
      if (scope === 'none') {
        authStore().report(new AuthError('This device is not paired.', 'none'))
      }
    })
    .catch(() => undefined)
}

/**
 * Taps on a tile, as one switch. Nothing on screen moves until the Mac answers,
 * so a stalled Mac gets tapped again: six POSTs in six seconds on 2026-11-05,
 * each holding a relay exchange.
 */
const joinedSwitch = (): ((id: string) => Promise<WorkspaceList>) =>
  joinInFlight(async (id: string) => {
    const list = await req<WorkspaceList>(apiPath('/api/workspaces/switch'), 'POST', { id })
    // The Mac gave this phone a seat instead of moving its focus. The stream's
    // scope is fixed when it opens, so it re-dials; its first frames are the new
    // workspace, which is how the screen changes.
    return sitAt(list)
  }, RELAY_ANSWER_MS)
let switchTo = joinedSwitch()

/**
 * THE MACHINE IN SCOPE IS BEING LEFT (machine-scope.ts). Everything this
 * module holds is that machine's, and is let go of here, in the phase that
 * stops what talks:
 *
 *   THE EVENT STREAM IS CLOSED, NOT RESTARTED. A restart keeps the old stream
 *   until the new one delivers (live-stream.ts), which is right for a change
 *   of path and wrong for a change of machine: the old machine's events would
 *   go on arriving. Whoever listened on it is the old machine's view and is
 *   remounted for the next; the next reader opens a new stream.
 *
 *   KEYSTROKES NOT YET TYPED ARE DROPPED, never sent to the next machine.
 *
 *   Reads in flight are forgotten, so a read for the next machine never joins
 *   one for the last; a voice being fetched is stopped.
 */
function leaveMachine(): void {
  eventsOffPlane?.()
  eventsOffPlane = null
  events?.close()
  events = null
  streamOpenedOnce = false
  bookFrame = null
  streamConnectedOrFailed = false
  rawInput.drop()
  inFlightGets.clear()
  seedStreamIds.clear()
  for (const waiting of seedStreamWaiters.values()) for (const answer of waiting) answer(null)
  seedStreamWaiters.clear()
  for (const abort of speaking.values()) abort.abort()
  speaking.clear()
  switchTo = joinedSwitch()
}
registerScopeState('machine api', leaveMachine, 'stop')

/** Stand where the Mac's answer says: a workspace made here, or one Sous went to. */
function sitAt<T extends { seat?: string }>(answer: T): T {
  if (answer.seat) {
    takeSeat(answer.seat)
    sharedEvents().reopen()
  }
  return answer
}

/**
 * THE CANVAS OF THE WORKSPACE THIS PHONE IS ON WHEN THE ANSWER LANDS, not when
 * it was asked. A pull carries no name of its own, and over the relay it can
 * take seconds: a phone back from sleep pulls, the person taps another
 * workspace, the new seat's stream paints it, and then the old pull landed and
 * painted the workspace just left under the new one's id (11-13: two
 * "Playground" tiles where "Cookrew Dev" was). An answer for a seat already
 * left is dropped and the canvas asked for again under the seat now held.
 */
function pullWorkspace(): Promise<WorkspaceState> {
  const seat = deviceSeat()
  return req<WorkspaceState>(apiPath('/api/workspace')).then((state) => (deviceSeat() === seat ? state : pullWorkspace()))
}

/**
 * A SHARED CARD'S ROOM ON THIS MACHINE (shared/room-chat.ts): the page is the
 * machine's own (the console, or the desktop's guest view), entered with the
 * owner's pairing, so its api/room answers this page as the room's owner. 404
 * off a sandbox: no room, and the card is a card like any other.
 */
const roomFailure = (error: unknown): ChatAnswer<never> =>
  error instanceof HttpStatusError ? { ok: false, error: chatErrorOf(error.status, error.detail) } : { ok: false, error: 'offline' }

async function roomRead(from = 0): Promise<ChatAnswer<ChatRoomRead>> {
  try {
    const info = await req<unknown>(apiPath('/api/room'), 'GET', undefined, { passive: true })
    const room = chatRoomOf(info, { role: 'owner', roomId: null, deviceId: null })
    if (room === null) return { ok: false, error: 'no_room' }
    let messages: readonly RoomMessage[] = []
    let after = Number.isSafeInteger(from) && from > 0 ? from : 0
    for (let page = 0; page < 5; page++) {
      const got = chatMessagesOf(await req<unknown>(apiPath(`/api/room/messages?after=${after}`), 'GET', undefined, { passive: true })).filter((one) => one.id > after)
      messages = [...messages, ...got]
      if (got.length < 200) break
      after = got[got.length - 1].id
    }
    return { ok: true, value: { room, messages } }
  } catch (error) {
    return roomFailure(error)
  }
}

async function roomSay(text: string, wantsAgent: boolean): Promise<ChatAnswer<RoomMessage>> {
  if (typeof text !== 'string' || text.trim() === '' || text.length > ROOM_TEXT_MAX || mentionsAgent(text) !== wantsAgent) return { ok: false, error: 'bad_text' }
  return roomWrite({ text })
}

async function roomWrite(body: Record<string, unknown>): Promise<ChatAnswer<RoomMessage>> {
  try {
    const message = sentMessageOf(await req<unknown>(apiPath('/api/room/messages'), 'POST', body, { passive: true }))
    return message ? { ok: true, value: message } : { ok: false, error: 'failed' }
  } catch (error) {
    return roomFailure(error)
  }
}

export function createRemoteApi(): CookrewApi {
  // Asked of the machine in scope. On the console with none (its Devices
  // level) there is nobody to ask; the question is put when one is entered.
  if (!scopeNeedsMachine() || machineScope().machineId !== null) checkAuthOnBoot()
  return {
    getWorkspace: () => pullWorkspace(),
    onWorkspaceState: (cb) => subscribe<WorkspaceState>('workspace', cb),
    listWorkspaces: () => req<WorkspaceList>(apiPath('/api/workspaces')),
    createWorkspace: (name, dir, team) => req<WorkspaceMeta & { seat?: string }>(apiPath('/api/workspaces'), 'POST', { name, dir, team }).then(sitAt),
    checkWorkspace: (name, dir) => req<WorkspaceCheck>(apiPath('/api/workspaces/check'), 'POST', { name, dir }),
    templateImport: (team, position) =>
      req(apiPath('/api/templates/import'), 'POST', { team, position }),
    switchWorkspace: (id) => switchTo(id),
    renameWorkspace: (id, name) => req<WorkspaceList>(apiPath('/api/workspaces/rename'), 'POST', { id, name }),
    setWorkspaceBrief: (id, brief) => req<WorkspaceList>(apiPath('/api/workspaces/brief'), 'POST', { id, brief }),
    setWorkspaceIcon: (id, icon) => req<WorkspaceList>(apiPath('/api/workspaces/icon'), 'POST', { id, icon }),
    workspaceRemovePlan: (id) => req<WorkspaceRemovePlan>(apiPath(`/api/workspaces/${id}/plan`)),
    removeWorkspace: (id, options) =>
      req<WorkspaceList>(apiPath(`/api/workspaces/${id}${options?.worktree ? '?worktree=1' : ''}`), 'DELETE'),
    addWorkspaceDir: (id, dir) => req<WorkspaceList>(apiPath(`/api/workspaces/${id}/dirs`), 'POST', { path: dir }),
    removeWorkspaceDir: (id, dir) =>
      req<WorkspaceList>(apiPath(`/api/workspaces/${id}/dirs`), 'DELETE', { path: dir }),
    setPrimaryDir: (id, dir) =>
      req<WorkspaceList>(apiPath(`/api/workspaces/${id}/primary`), 'POST', { path: dir }),
    setTerminalCwd: (nodeId, dir) => req<CanvasNode>(apiPath(`/api/terminal/${nodeId}/cwd`), 'POST', { dir }),
    // No native picker on the phone — the UI collects a path via text input.
    pickDir: () => Promise.resolve(null),
    gitInfo: (dir) => req<GitInfo>(apiPath(`/api/git?dir=${encodeURIComponent(dir)}`), 'GET'),
    // Lanes: LAND from the phone is the desktop's own operation over HTTP.
    laneList: (dir) => req<LaneInfo[]>(apiPath(`/api/lanes?dir=${encodeURIComponent(dir)}`), 'GET'),
    laneOpen: (nodeId, name) => req<CanvasNode>(apiPath('/api/lanes/open'), 'POST', { nodeId, name }),
    laneLand: (nodeId, opts) => req<LandResult>(apiPath('/api/lanes/land'), 'POST', { nodeId, ...(opts ?? {}) }),
    laneClose: (nodeId, force) => req<CanvasNode>(apiPath('/api/lanes/close'), 'POST', { nodeId, force: force ?? false }),
    laneAuto: (nodeId, on) => req<CanvasNode>(apiPath('/api/lanes/auto'), 'POST', { nodeId, on }),
    onWorkspaceList: (cb) => subscribe<WorkspaceList>('workspaces', cb),

    addNode: (node) => req(apiPath('/api/nodes'), 'POST', node),
    updateNode: (id, patch) => req(apiPath(`/api/nodes/${id}`), 'POST', patch),
    // A refusal is a 400 carrying the outcome's words: answered as an outcome, as the IPC does.
    renameNode: (id, name) =>
      req<RenameOutcome>(apiPath(`/api/nodes/${encodeURIComponent(id)}/rename`), 'POST', { name }).catch(
        (error: unknown): RenameOutcome => ({ ok: false, error: error instanceof Error ? error.message : String(error) })
      ),
    removeNode: (id) => req(apiPath(`/api/nodes/${id}`), 'DELETE'),
    connectNodes: (a, b) => req(apiPath('/api/connections'), 'POST', { a, b }),
    swapCrew: (workspaceId, a, b) => req(apiPath(`/api/workspaces/${encodeURIComponent(workspaceId)}/crew-swap`), 'POST', { a, b }),
    disconnect: (connId) => req(apiPath(`/api/connections/${connId}`), 'DELETE'),
    listPresets: () => req(apiPath('/api/presets')),
    // The rail's third marker class travels to the phone now — same store the
    // desktop reads, over the scoped route, so the two rails cannot disagree.
    listPins: (terminalId) => req<VersionPinRecord[]>(apiPath(`/api/terminal/${terminalId}/pins`)),
    // apiPath, not a bare path: step 3 scopes the phone client's routes to the
    // workspace it is for, and a pin belongs to a transcript inside one.
    createTerminal: (opts) => req(apiPath('/api/terminals'), 'POST', opts),

    // The window picker, over the routes in main/use-source-routes.ts. A
    // refusal is the sheet's to read out, so a failed pick answers, not throws.
    useSources: () => req<UseSourceList>(apiPath(USE_SOURCES_PATH)),
    openUseSource: (pick) =>
      req<UseSourceOpened>(apiPath(`${USE_SOURCES_PATH}/open`), 'POST', pick).catch((error: unknown) => ({
        ok: false as const,
        error: error instanceof Error ? error.message : String(error)
      })),
    openScreenSettings: (pane) => req<UseSourceSettings>(apiPath(`${USE_SOURCES_PATH}/settings`), 'POST', pane ? { pane } : {}),
    // The remote desk. The machine switch and Stop are not here: they have no
    // route, because they are the Mac's alone.
    remoteAccess: () => req<RemoteAccess>(apiPath(`${USE_SOURCES_PATH}/access`)),
    remoteControl: (ask) => req<RemoteAnswer>(apiPath(`${USE_SOURCES_PATH}/control`), 'POST', ask).catch(refusal),
    remoteRestart: () => req<RemoteAnswer>(apiPath(`${USE_SOURCES_PATH}/restart`), 'POST', {}).catch(refusal),
    remoteUnlockBegin: () => req<UnlockBegin>(apiPath(`${USE_SOURCES_PATH}/unlock/begin`), 'POST', {}),
    remoteUnlock: (sealed) => req<UnlockAnswer>(apiPath(`${USE_SOURCES_PATH}/unlock`), 'POST', { sealed }),
    unlockGrantAsk: (commit) => req<GrantAsked | GrantRefusal>(apiPath(`${UNLOCK_GRANT_PATH}/ask`), 'POST', { commit }),
    unlockGrantReveal: (id, key, nonce) => req<GrantDone | GrantRefusal>(apiPath(`${UNLOCK_GRANT_PATH}/reveal`), 'POST', { id, key, nonce }),
    unlockGrantStatus: (id) => req<GrantStatus | GrantRefusal>(apiPath(`${UNLOCK_GRANT_PATH}/status?id=${encodeURIComponent(id)}`)),
    unlockGrantPending: () => req<GrantList | GrantRefusal>(apiPath(`${UNLOCK_GRANT_PATH}/pending`)),
    unlockGrantDecide: (id, allow) => req<GrantDone | GrantRefusal>(apiPath(`${UNLOCK_GRANT_PATH}/decide`), 'POST', { id, allow }),
    onUnlockGrants: (cb) => subscribe<{ waiting?: unknown }>(UNLOCK_GRANT_EVENT, (frame) => cb(typeof frame.waiting === 'number' ? frame.waiting : 0)),
    remoteWake: () => req<RemoteAnswer>(apiPath(`${USE_SOURCES_PATH}/wake`), 'POST', {}).catch(refusal),

    // Phones can't hand the desktop a local path — upload the bytes and let
    // the server persist them; the returned path is what gets pasted.
    // Concurrent, because the paths come back in order either way and the
    // round trips are the expensive part.
    attachFiles: (files) =>
      mapLimited(files, UPLOAD_CONCURRENCY, (file) => upload(file.name, file)),
    // Copy through a plain ArrayBuffer: a Uint8Array may be backed by a
    // SharedArrayBuffer, which Blob will not take.
    saveAttachmentBytes: (name, bytes) =>
      upload(name, new Blob([new Uint8Array(bytes).slice().buffer])),
    pickFiles: () => Promise.resolve([]),
    readImage,

    // Ordered and coalesced — see raw-input-queue.ts: one request in flight
    // per terminal, later bytes ride the next request as a single batch.
    // Parallel per-keystroke fetches could land REORDERED, and each paid its
    // own headers and round trip on the link where round trips are scarce.
    // A room's member never types into a terminal (room-scope.ts): their words are the room's ask.
    ptyInput: (terminalId, data) => {
      if (memberRoom() === null) rawInput(terminalId, data)
    },
    answerMenu: (terminalId: string, answer: unknown) => req(apiPath(`/api/terminal/${terminalId}/menu`), 'POST', answer),
    ptyJump: (terminalId, text) => post(apiPath(`/api/terminal/${terminalId}/jump`), { text }),
    // Same contract as the desktop's IPC call: never rejects, the failure
    // reason comes back as data so the reader is told what to fix.
    translateHost: () => req(apiPath('/api/translate/host')),
    translateCheckpoint: (text, language) =>
      req(apiPath('/api/translate'), 'POST', { text, language }),
    turnSeen: (terminalId) => passivePost(apiPath(`/api/terminal/${terminalId}/seen`), {}),
    // The HITL book (shared/hitl-book.ts): the machine's one starting point, and the owner's marks as its log rows.
    hitlCutoff: () => req<{ cutoff: number }>(apiPath('/api/hitl/cutoff')).then((r) => r.cutoff),
    hitlBook: () => hitlBookOf(() => req<{ cutoff: number; rows: unknown[] }>(apiPath('/api/hitl/book'))),
    hitlMarks: (marks) => req<{ written: number }>(apiPath('/api/hitl/marks'), 'POST', { marks }).then((r) => r.written),
    // Browser handoffs (shared/browser-handoff.ts): the list, live, and the hand-back.
    browserHandoffs: () => req<unknown>(apiPath('/api/browser/handoffs')).then(readHandoffs),
    onBrowserHandoffs: (cb) => subscribe<unknown>('handoffs', (frame) => cb(readHandoffs(frame))),
    handBack: (cardId, outcome) => req<{ ok: boolean }>(apiPath(`/api/browser/${encodeURIComponent(cardId)}/handback`), 'POST', { outcome }),
    cardSignin: (cardId) => req<{ url: string; cookies: unknown[] }>(apiPath(`/api/browser/${encodeURIComponent(cardId)}/signin`)),
    guides: () => req<unknown>(apiPath('/api/guides')).then(readGuides),
    onGuides: (cb) => subscribe<unknown>('guides', (frame) => cb(readGuides(frame))),
    guideAct: (id, act) => req<unknown>(apiPath(`/api/guides/${encodeURIComponent(id)}/${act}`), 'POST', {}).then(readGuides),
    loopbackFetch: (port, request) => req<{ status: number; headers: [string, string][]; body: string }>(apiPath(`/api/loopback/${port}`), 'POST', request),
    saveCardSignin: (cardId, cookies) => req<{ saved?: number; reason?: string }>(apiPath(`/api/browser/${encodeURIComponent(cardId)}/signin`), 'POST', { cookies }),
    ptyResize: (terminalId, cols, rows) =>
      passivePost(apiPath(`/api/terminal/${terminalId}/resize`), { cols, rows }),
    ptySeed: async (terminalId, nonce, lines) => {
      const stream = await seedStreamId(terminalId)
      if (!stream) return false
      try {
        return (await req<{ ok?: boolean }>(apiPath(`/api/terminal/${terminalId}/seed`), 'POST', { nonce, lines, stream })).ok === true
      } catch {
        return false
      }
    },
    ptyAttach: (terminalId, onData, onHello) => {
      // Healing, not hoping — see attachTerminalStream for why a bare
      // EventSource left the live pane black on the first open of an idle
      // card. iOS also reaps a backgrounded page's connections and leaves the
      // corpse in CONNECTING, which the backoff deliberately leaves alone —
      // so a foreground return revives the link the way the canvas stream's
      // resync does.
      const stream = attachTerminalStream(
        { open: () => openEventSource(apiPath(`/api/terminal/${terminalId}/stream`)) },
        onData,
        (hello) => {
          // The stream's name rides its hello: a seed is sent down it alone.
          const id = (hello as { stream?: unknown }).stream
          if (typeof id === 'string') {
            seedStreamIds.set(terminalId, id)
            for (const waiter of seedStreamWaiters.get(terminalId) ?? []) waiter(id)
          }
          onHello?.(hello)
        }
      )
      const onVisible = (): void => {
        if (document.visibilityState === 'visible') stream.revive()
      }
      document.addEventListener('visibilitychange', onVisible)
      const unregister = registerPlaneStream({ restart: () => stream.restart(), revive: () => stream.revive() })
      return () => {
        // A feed closed from a late timer can outlive its page (a test's torn-down jsdom).
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
        unregister()
        stream.close()
      }
    },

    listActivity: () => req<TerminalActivity[]>(apiPath('/api/activity')),
    onTerminalActivity: (cb) => subscribe<TerminalActivity>('activity', cb),

    // THE DIALS (shared/agent-tuning). The phone gets the readout AND the
    // control, because this surface is the owner's own canvas in their own
    // hand: a companion that showed you an agent burning max effort and would
    // not let you turn it down is a worse companion than one that showed
    // nothing. The genuinely-someone-else's-session case is separate and is
    // refused by the rail itself (TerminalNodeData.servedSession).
    //
    // One fleet-wide GET for every card's tag, then the same change-gated push
    // the desktop renderer gets — so nothing here polls.
    listTuning: () => req<Record<string, AgentTuning>>(apiPath('/api/tuning')),
    onTerminalSubagents: (cb) => subscribe<{ terminalId: string; subagents: SubagentInfo[] }>('subagents', cb),
    onSubagentsSnapshot: (cb) => subscribe<{ lists: Record<string, SubagentInfo[]> }>('subagents-all', (frame) => cb(frame.lists)),
    onTerminalMonitors: (cb) => subscribe<{ terminalId: string; monitors: MonitorInfo[] }>('monitors', cb),
    onMonitorsSnapshot: (cb) => subscribe<{ lists: Record<string, MonitorInfo[]> }>('monitors-all', (frame) => cb(frame.lists)),
    // Magpie routing over the companion's API (LEDGER endpoints).
    routeState: () => req<RouteState>(apiPath(routeSchemaPath('/api/route'))),
    setupLineStart: (ask) => req<SetupStart>(apiPath('/api/setup-line'), 'POST', ask),
    setupLineNow: (terminalId, runId) => req<SetupLineNow>(apiPath(`/api/setup-line?terminal=${encodeURIComponent(terminalId)}&run=${encodeURIComponent(runId)}`)),
    setupLineCurrent: (terminalId) => req<SetupLineRun | null>(apiPath(`/api/setup-line?terminal=${encodeURIComponent(terminalId)}`)),
    routeSetDefault: (model) => req<RouteState>(apiPath(routeSchemaPath('/api/route/default')), 'PUT', { model }),
    routeSetSharedMcp: (on) => req<RouteState>(apiPath(routeSchemaPath('/api/route/shared-mcp')), 'PUT', { on }),
    terminalRoute: (terminalId) => req<CardRouteState>(apiPath(`/api/terminal/${encodeURIComponent(terminalId)}/route`)),
    terminalRouteSet: (terminalId, route) => req<CardRouteState>(apiPath(`/api/terminal/${encodeURIComponent(terminalId)}/route`), 'PUT', { route }),
    onRoute: (cb) => subscribe<RouteState>('route', cb),
    onCardRoute: (cb) => subscribe<{ terminalId: string } & CardRouteState>('card-route', cb),
    onTerminalTuning: (cb) =>
      subscribe<{ terminalId: string; tuning: AgentTuning }>('tuning', cb),
    terminalTuning: (terminalId) =>
      req<AgentTuningState>(apiPath(`/api/terminal/${terminalId}/tuning`)),
    tuneTerminal: (terminalId, knob, value) =>
      req<{ ok: true } | { ok: false; reason: string }>(
        apiPath(`/api/terminal/${terminalId}/tune`),
        'POST',
        { knob, value }
      ),
    // Observability event log (observability-event-log-spec): the shared SSE
    // stream carries 'event'; queries/roster are plain GETs.
    onEvent: (cb) => subscribe('event', cb),
    onCableSignal: (cb) => subscribe('signal', cb),
    onUseSignal: (cb) => subscribe('use', cb),
    onReachChanged: (cb) => subscribe('reach', () => cb()),
    onBuild: (cb) => subscribe<{ id?: unknown }>('build', (data) => {
      if (typeof data.id === 'string') cb(data.id)
    }),
    // The account's skin, as the Mac holds it; a pick needs the pairing.
    skin: () => req<{ skin: string }>(apiPath(SKIN_PATH)).then((r) => r.skin),
    setSkin: (skin) => req<{ skin: string }>(apiPath(SKIN_PATH), 'POST', { skin }).then((r) => r.skin, () => null),
    onSkin: (cb) => subscribe<{ skin?: unknown }>('skin', (data) => {
      if (typeof data.skin === 'string') cb(data.skin)
    }),
    // The sealed slots: owner-token routes; the read-only wall token gets 401.
    secretPut: (name, value, served) =>
      req<SecretListing>(apiPath(`/api/secrets/${encodeURIComponent(name)}`), 'PUT', { value, served }),
    secretList: () => req<SecretListing[]>(apiPath('/api/secrets')),
    secretRemove: (name) =>
      req<{ removed: boolean }>(apiPath(`/api/secrets/${encodeURIComponent(name)}`), 'DELETE').then((r) => r.removed),
    queryEvents: async (query) => {
      const params = new URLSearchParams()
      const q = (query ?? {}) as Record<string, unknown>
      for (const key of ['workspaceId', 'type', 'since', 'until', 'limit', 'limitPerType']) {
        if (q[key] !== undefined) params.set(key, String(q[key]))
      }
      // A few exact types in one read (mobile-api.ts · parseEventQuery): comma-joined.
      if (Array.isArray(q.types) && q.types.length > 0) params.set('types', q.types.map(String).join(','))
      const result = await req<{ events: unknown[] }>(apiPath(`/api/events/query?${params}`))
      return result.events
    },
    countEvents: async (query) => {
      const params = new URLSearchParams()
      const q = (query ?? {}) as Record<string, unknown>
      for (const key of ['workspaceId', 'type', 'since', 'until']) {
        if (q[key] !== undefined) params.set(key, String(q[key]))
      }
      const result = await req<{ counts: Record<string, number> }>(apiPath(`/api/events/query?${params}`))
      return result.counts
    },
    listAgents: async () => {
      const result = await req<{ agents: unknown[] }>(apiPath('/api/agents'))
      return result.agents
    },
    launchCheck: async (id) => (await req<{ failure: LaunchFailure | null }>(apiPath(`/api/terminal/${id}/launch-check`))).failure,
    // The card's Trust this folder, answered on the machine this page is of (mobile-api.ts · /trust).
    trustCardFolder: (id) => req<{ outcome: string; failure: LaunchFailure | null }>(apiPath(`/api/terminal/${encodeURIComponent(id)}/trust`), 'POST', {}),
    listStrayPanes: async () => (await req<{ strays: StrayPane[] }>(apiPath('/api/strays'))).strays,
    endStrayPane: (session) => req(apiPath(`/api/strays/${session}/end`), 'POST'),
    onAgentChanged: (cb) => subscribe('agent', cb),
    // The changes above are all a page hears of the roster, so a stream that
    // dropped may have missed one: an agent woken while the phone slept stayed
    // OFFLINE over its own live spinner. A failed pull keeps the list it has;
    // the next return asks again.
    onAgentRegistry: (cb) =>
      onStreamBack(() => {
        void req<{ agents: unknown[] }>(apiPath('/api/agents')).then((result) => cb(result.agents), () => undefined)
      }),
    listBoard: (window?: string) =>
      req<BoardSnapshotLike>(
        apiPath(`/api/board${window ? `?window=${encodeURIComponent(window)}` : ''}`)
      ),
    // THE ZOOM NAVIGATOR'S DEVICES: the companion's fleet stream (unnamed
    // data frames, a snapshot first; EventSource reconnects onto a fresh
    // snapshot by itself, so only a stream it gave up on — a 401 — is a
    // refusal), and the account's desktops from cookrew.dev itself.
    subscribeZoomFleet: (cb, refused) => {
      // AHEALING stream, like the canvas's and the terminal's: a fleet feed
      // that dies without a reset (iOS reaping it, the Mac restarting) is
      // otherwise never reopened, and the fleet's workspace list freezes for
      // the life of the page.
      const stream = new ReconnectingStream({
        open: () => openEventSource(apiPath('/api/fleet/stream')),
        onState: (state) => {
          if (state === 'failed') refused?.()
        },
        backoffMs: [1000, 2000, 4000, 8000]
      })
      stream.on('message', (message) => {
        try {
          cb(JSON.parse(message.data) as FleetEvent)
        } catch (error) {
          console.error('Fleet stream sent a frame that is not JSON:', error)
        }
      })
      // The document it listened on, held: the zoom closes its feed from a timer, which
      // can fire after a test's window is torn down ("document is not defined", 0.8.25's verify).
      const doc = document
      const onVisible = (): void => {
        if (doc.visibilityState === 'visible') stream.revive()
      }
      doc.addEventListener('visibilitychange', onVisible)
      const unregister = registerPlaneStream({ restart: () => stream.restart(), revive: () => stream.revive() })
      return () => {
        doc.removeEventListener('visibilitychange', onVisible)
        unregister()
        stream.close()
      }
    },
    // The console's Devices list asks the registry every minute; the zoom takes that answer (relay-machines.ts).
    zoomFleetMachines: () => relayAccountMachines(machineScope(), undefined, { maxAgeMs: ZOOM_ACCOUNT_MAX_AGE_MS }),
    // Off `req`: a refused gauge must not reach the re-pair screen (relay-gauges.ts).
    machineGauges: () => fetchGauges(apiPath('/api/fleet/gauges'), authStore().token(), planeFetch),
    // EVERY MACHINE OF THE ACCOUNT, FROM HERE (relay-machine-call.ts): with this browser's own key for each,
    // entering a door with the account pass when it holds none. Not `req`: no machine's no is this page's re-pair.
    machineGaugesOf: async (machineId) => parseMachineGauges(await (await relayMachines()).gaugesOf(machineId)),
    machineFleetOf: async (machineId) => (await relayMachines()).fleetOf(machineId),
    callMachine: async (machineId, method, route, body) => (await relayMachines()).call(machineId, method, route, body),
    // A shared card's room: always this machine's own (the device id is the desktop window's word).
    chatRoom: (_deviceId, after) => roomRead(after),
    chatPost: (_deviceId, text) => roomSay(text, false),
    chatAction: (_deviceId, raw) => {
      const action = parseRoomAction(raw)
      return action === null ? Promise.resolve({ ok: false, error: 'bad_text' }) : roomWrite({ action })
    },
    chatSend: (_deviceId, text) => roomSay(text, true),
    machineWhy: (machineId) => relayMachineWhy(machineId),
    recoverAgent: (id) => req(apiPath(`/api/agents/${id}/recover`), 'POST'),
    restoreCheckpoint: (id, checkpointIndex, targetSessionId) =>
      req(apiPath(`/api/agents/${id}/restore`), 'POST', {
        checkpointIndex,
        ...(targetSessionId !== undefined ? { targetSessionId } : {})
      }),
    undoRestore: (id) => req(apiPath(`/api/agents/${id}/restore/undo`), 'POST'),
    listTurns: (terminalId) => req<TurnRecord[]>(apiPath(`/api/terminal/${terminalId}/turns`)),
    // Checkpoint search is desktop-only for now: the phone has no /api route
    // for it yet, and a silently-empty result would read as "no matches".
    searchTurns: undefined,
    listTraceIndex: (terminalId, request) => {
      const params = new URLSearchParams()
      if (request?.afterIndex !== undefined) params.set('afterIndex', String(request.afterIndex))
      const query = params.size > 0 ? `?${params}` : ''
      return req(apiPath(`/api/terminal/${terminalId}/trace/index${query}`))
    },
    listTraceMarkers: (terminalId) => req(apiPath(`/api/terminal/${terminalId}/trace/markers`)),
    // Trace-perf T1: the phone card's latest checkpoint, tail-read on the host.
    latestCheckpoint: (terminalId) =>
      req(apiPath(`/api/terminal/${terminalId}/latest`)),
    listTrace: async (terminalId, request) => {
      const params = new URLSearchParams()
      const r = (request ?? {}) as Record<string, unknown>
      for (const key of ['beforeIndex', 'afterIndex', 'aroundIndex', 'limit']) {
        if (r[key] !== undefined) params.set(key, String(r[key]))
      }
      return req(apiPath(`/api/terminal/${terminalId}/trace?${params}`))
    },
    listTurnsPage: async (terminalId, request) => {
      const params = new URLSearchParams()
      const r = (request ?? {}) as Record<string, unknown>
      for (const key of ['offset', 'limit', 'aroundIndex']) {
        if (r[key] !== undefined) params.set(key, String(r[key]))
      }
      // At least one param forces the paged shape server-side.
      if ([...params.keys()].length === 0) params.set('limit', '20')
      return req(apiPath(`/api/terminal/${terminalId}/turns?${params}`))
    },
    forkTerminal: (sourceId, turnIndex) =>
      req(apiPath(`/api/terminal/${sourceId}/fork`), 'POST', { turnIndex }),
    teamFork: (spec) => req<WorkspaceMeta & { seat?: string }>(apiPath('/api/team/fork'), 'POST', { spec }).then(sitAt),
    teamSave: (name, nodeIds) => req(apiPath('/api/team/save'), 'POST', { name, nodeIds }),
    teamClipSet: (nodeIds, cut, worktree) =>
      req(apiPath('/api/team/clip'), 'POST', { nodeIds, cut, worktree }),
    teamClipGet: () => req(apiPath('/api/team/clip')),
    teamPaste: () => req(apiPath('/api/team/paste'), 'POST', {}),
    teamList: () => req(apiPath('/api/teams')),
    roleList: () => req(apiPath('/api/roles')),
    saveRole: (input) => req(apiPath('/api/role/save'), 'POST', input),

    // No remote legacy webview bridge, thumbnail publisher, or desktop app chrome.
    // Headless capability is queried here; its phone stream is same-origin/tokenless.
    onBrowserCommand: () => () => undefined,
    browserResult: () => undefined,
    browserThumb: () => undefined,
    interactiveBrowserEnabled: async () => {
      const result = await req<{ interactive: boolean }>(apiPath('/api/browser/capabilities'))
      return result.interactive
    },
    browserStreamToken: () => Promise.resolve(null),
    watchCode: () => req(apiPath('/api/watch/code'), 'POST', {}),
    watchState: () => req(apiPath('/api/watch/pairing')),
    watchInvite: (current: string) => req(apiPath('/api/watch/invite'), 'POST', { current }),
    watchForget: () => req(apiPath('/api/watch/unpair'), 'POST', {}),
    /**
     * THE OWNER'S ACCOUNT, READ-ONLY, OVER HTTP.
     *
     * This surface had no `accountStatus` at all, so the companion's avatar
     * feature-detected to nothing and drew a dashed "?" forever. The phone is
     * an attached device of the same account (P6) and may see the same public
     * face the desktop shows; /api/account is that face and nothing else.
     *
     * The answer also seeds the path sheet — the desktop's name, so it stops
     * calling itself "This desktop", and the registry origin, so "Switch
     * desktop" points where this Mac's account actually lives.
     */
    accountStatus: async () => {
      const face = await req<CompanionAccount>(apiPath('/api/account'))
      setDesktopName(face.desktopName)
      setRegistryOrigin(face.registryOrigin)
      // The fields the phone has no business knowing are stated as their
      // "nothing to report" value rather than guessed at: the lock, the
      // request queue and the recovery codes are all the DESKTOP's business,
      // and a companion that claimed to know them would be inventing them.
      const status: AccountStatus = {
        username: face.username,
        displayName: face.displayName,
        avatar: face.avatar,
        locked: false,
        lockAfterMs: 0,
        requests: 0,
        // The offline lock is a DESKTOP fact: a phone holds no verifier and
        // has none to be missing, so there is nothing here that could be
        // pending.
        passwordPending: false,
        // The same: how the Mac unlocks is the Mac's own, and a phone has no lock.
        passwordless: false,
        unlockBy: 'password',
        lockWaits: null,
        fromTerminal: false,
        touchId: { available: false, on: false },
        // Which registry the DESKTOP is pointed at is the desktop's business
        // and the desktop's screen; a phone reading the companion cannot know
        // it and must not guess.
        registryMismatch: null,
        signInAgainBecause: null,
        envUsername: null,
        sessionExpired: false,
        workspacesReachable: true,
        recoveryCodesSavedAt: null,
        recoveryCodesLeft: 0,
        // A name from before passwords is the desktop's to migrate, not the phone's.
        legacy: null
      }
      return status
    },
    reconnect: () => sharedEvents().revive(),
    onBrowserOpenTab: () => () => undefined,
    onBrowserPhoneViewing: () => () => undefined,
    onCmdW: () => () => undefined,
    // Sous from the phone: the sentence goes over the API, the zoom comes
    // back on the shared events stream like everything else the canvas does.
    // This phone, not "a phone": the id keeps Sous's pending question ours.
    // focusedAgentId is deliberately not sent — a network door names agents
    // by name only (see SousCommandInput).
    sousCommand: (text, ctx) =>
      req<SousCommandResult>(apiPath('/api/sous/command'), 'POST', { text, surface: ctx.surface, callerId: sousCallerId(), ...(ctx.box ? { box: true } : {}) }).then(sitAt),
    onUiCommand: (cb) => subscribe<UiCommandEvent>('ui', cb),
    sousCommit: (token, choice, surface) =>
      req<SousCommandResult>(apiPath('/api/sous/commit'), 'POST', { token, surface: surface ?? 'phone', callerId: sousCallerId(), ...(choice?.target ? { target: choice.target } : {}), ...(choice?.ack ? { ack: choice.ack } : {}) }).then(sitAt),
    onSousDecisionUpdated: (cb) => subscribe<{ token: string; alternates: Alternate[] }>('sous', cb),
    sousCancel: (token, surface) => req<{ cancelled: boolean }>(apiPath('/api/sous/cancel'), 'POST', { token, surface: surface ?? 'phone', callerId: sousCallerId() }).then((out) => out.cancelled),
    inbox: () => req<{ rows: InboxRow[] }>(apiPath('/api/inbox')).then((out) => out.rows),
    onInbox: (cb) => subscribe<{ rows: InboxRow[] }>('inbox', (frame) => cb(frame.rows)),
    inboxAct: (id) => req<{ ok: boolean }>(apiPath(`/api/inbox/${encodeURIComponent(id)}/act`), 'POST', {}),
    inboxDismiss: (id) => req<{ ok: boolean }>(apiPath(`/api/inbox/${encodeURIComponent(id)}/dismiss`), 'POST', {}),
    // The phone hears through its own browser, or records for the Mac to hear
    // (prompt/use-dictation.ts); the Mac's live ear is the desktop's alone.
    hearAvailable: () =>
      req<{ available?: boolean }>(apiPath('/api/listen'))
        .then((out) => out.available === true)
        .catch(() => false),
    hearLocale: () =>
      req<{ locale?: string | null }>(apiPath('/api/listen'))
        .then((out) => out.locale ?? null)
        .catch(() => null),
    hearRecording,
    speakAvailable: () =>
      req<{ available?: boolean }>(apiPath('/api/speak'))
        .then((out) => out.available === true)
        .catch(() => false),
    speakAudio,
    speakCancel,
    listenAvailable: () => Promise.resolve(false),
    listenStart: () => Promise.resolve(false),
    listenStop: () => Promise.resolve(),
    onListenEvent: () => () => undefined,
    // No OS hands this surface a link: the phone and the demo are reached by
    // one, never launched by one.
    onDeepLink: () => () => undefined,

    // R30 serving. Owner-desktop surfaces: this transport cannot mount them,
    // and a stub that pretended to succeed would publish nothing while telling
    // the user it had. It refuses, visibly.
    servingServe: async () => ({ ok: false as const, reason: 'desktop-only' }),
    servingStop: async () => ({ ok: false }),
    servingPaymentStatus: async () => ({ x402: { ready: false }, stripe: { ready: false } }),
    servingSetPayTo: async () => ({ ok: false as const, reason: 'write-failed' as const }),
    servingSetStripeSecret: async () => ({ ok: false as const, reason: 'write-failed' as const }),
    servingList: async () => [],
    servingSessions: async () => [],
    servingEnd: async () => ({ stopped: 0 }),
    // IMPORTING A SERVED TEAM FROM THE PHONE. These used to refuse with
    // "desktop-only" on the reasoning that a phone has no terminal to place —
    // but the card is placed and spawned at the desktop this phone is a view
    // of, exactly as placing a preset from here already works. The desktop
    // does the work; the phone asks for it over the same API as everything
    // else. Every Bearer and key stays at the desktop.
    serveInspect: (link) => req(apiPath('/api/serve/inspect'), 'POST', { link }),
    serveBrowse: (link) => req(apiPath('/api/serve/browse'), 'POST', { link }),
    serveImport: (link, position, paid) =>
      req(apiPath('/api/serve/import'), 'POST', { link, position, paid }),
    serveGate: (link, intent) =>
      req(apiPath('/api/serve/gate'), 'POST', { link, ...(intent === 'buy' ? { intent } : {}) }),
    serveCheckout: async (link) => {
      const checkout = await req<
        | { ok: true; session: string; url: string; startedAt?: number; resumed?: boolean }
        | { ok: false; reason: string; detail?: string }
      >(apiPath('/api/serve/checkout'), 'POST', { link })
      if (!checkout.ok) return checkout
      // The address came from a door, by way of the desktop. Checked again
      // here, where it is opened: Stripe's hosted Checkout or nothing.
      if (!isStripeCheckoutUrl(checkout.url)) {
        return { ok: false, reason: 'unavailable', detail: 'the door returned an unusable checkout link' }
      }
      // The hosted page opens HERE, on the phone — the desktop must not raise
      // a browser on a machine the person is not sitting at.
      // The canonical form of what was just checked, not the string as it arrived.
      window.open(new URL(checkout.url).href, '_blank', 'noopener')
      return checkout
    },
    serveSettle: (link, rail, session, shown) =>
      req(apiPath('/api/serve/settle'), 'POST', { link, rail, session, ...(shown === undefined ? {} : { shown }) }),
    /**
     * THE PHONE READS THE MAC'S PICTURES, AND NEVER ASKS FOR ONE.
     *
     * The Mac keeps a picture of every workspace it has left, and the wall
     * draws those, stamped with their age. Fetched when the wall opens, never
     * held: they are the one big payload this surface asks for by choice.
     * (Reading was once stubbed to `{}` as "a fact about the Mac's own
     * compositor" — true, and the wrong conclusion: the phone is LOOKING at
     * the Mac, and the wall read NO SNAPSHOT YET for everything, forever.)
     *
     * CAPTURING stays refused. The Mac's window may be showing something else
     * entirely, so a capture triggered from here would put whatever is on that
     * screen into a workspace's snapshot.
     */
    snapWorkspace: async () => false,
    workspaceShots: () =>
      req<Record<string, { src: string; at: number }>>(apiPath('/api/workspaces/shots')).catch(
        () => ({})
      ),
    terminalSession: () =>
      req<{ stale: boolean; serverPid: number | null; serverStartedAt: number | null; loginAt: number | null }>(apiPath('/api/terminal-session')).catch(
        () => ({ stale: false, serverPid: null, serverStartedAt: null, loginAt: null })
      ),
    quitApp: () => undefined
  }
}
