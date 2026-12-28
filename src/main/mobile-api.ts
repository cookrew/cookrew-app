import type { BrowserHandoff, HandBack } from "../shared/browser-handoff";
import { asksPackedOpening } from "./opening-snapshot";
import type { ArtifactDesk } from "./artifact-desk";
import type { NoteLine } from "./note-line";
import { handleNoteLine, NOTES_PATH } from "./note-line-routes";
import { ArtifactError } from "./artifact-book";
import { createActivityParts } from "./activity-parts";
import { activityOnWire, createActivityPace } from "./activity-wire";
import { createCardRoutePace, type CardRouteRow } from "./card-route-wire";
import type { SmallPictures } from "./small-picture";
import { namesAnotherComputer } from "../shared/prompt-images";
import { readCardSignin, writeCardSignin, type CardSigninDeps } from "./card-signin";
import type { Guide } from "../shared/guide";
import { forwardLoopback, loopbackPortAllowed, readLoopbackRequest, LOOPBACK_BODY_MAX } from "./loopback-forward";
import { OWN_PORTS } from "./mobile-ports";
import { activeForwardGate } from "./name-forward";
import { pipeLoopbackLive } from "./loopback-live";
import { HITL_BOOK_TYPES, parseHitlMarks, type BookRow, type HitlMark } from "../shared/hitl-book";
import { blockAsPaste, createEnterPacing } from "./enter-pacing";
import { answerMenuRequest, parseMenuRequest } from "./menu-answer";
import type http from "node:http";
import { parseSubagentStreamId, type SubagentInfo } from "../shared/subagents";
import type { MonitorInfo } from "../shared/monitors";
import type { TerminalSession } from "./terminal-session";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { appendPhoneBeacon } from "./phone-beacon-log";
import type { WorkspaceStore } from "./store";
import type { PtyManager } from "./pty";
import type { CloseOutcome } from "./terminal-close";
import type { StrayPane } from "../shared/stray-pane";
import type { LaunchFailure } from "../shared/launch-failure";
import { readRtcOfferBody } from "../shared/rtc-offer-body";
import type { TurnTracker } from "./turn-tracker";
import { migrationIdentityOf } from "./mark-migration";
import type { DispatchService } from "./dispatch";
import type { CableSignalBus } from "./cable-signal";
import type { CableSignal } from "../shared/cable-signal";
import type { UseSignalBus } from "./use-signal-bus";
import type { UseSignal } from "../shared/use-signal";
import type { EventLog, CookrewEvent, EventQuery } from "./event-log";
import { pageTurns, wireTurns, type TerminalActivity, type TurnRecord } from "../shared/turn";
import { cutPrompts } from "./turn-prompt-cut";
import type { VersionPinRecord } from "../shared/version-pin";
import type { AgentTuning, AgentTuningState } from "../shared/agent-tuning";
import { TRANSLATE_MAX_CHARS } from "../shared/translate";
import { translateBody } from "./sous-translate";
import { remoteSousHost } from "./sous-remote-config";
import type { AgentRegistry } from "./agent-registry";
import type { RenameOutcome } from "../shared/rename-plan";
import type { TraceReader } from "./trace";
import { ARTIFACT_MAX_BYTES, artifactRef, tooLarge } from "./artifact-view";
import { FILE_ANSWER_HEADERS, serveArtifactFile } from "./artifact-serve";
import { fileRoots, isRefusal, listFolder, readShared } from "./file-server";
import { parseSharedRoots, sharedRoots } from "../shared/shared-roots";
import {
  boardWindowMs,
  buildBoard,
  createBoardNotifier,
  type BoardSources,
} from "./board-index";

import type {
  AgentRole,
  CanvasNode,
  GitInfo,
  LaneInfo,
  LandResult,
  TeamForkSpec,
  TeamClipStatus,
  TeamCopyResult,
  TeamMeta,
  TerminalNodeData,
  WorkspaceList,
  WorkspaceMeta,
  WorkspaceState,
  RecoverResult,
  RestoreResult,
} from "../shared/model";
import { lightenCanvas } from "../shared/wire-canvas";
import { machineCopy } from "../shared/machine-words";
import { SEAT_GONE, type WorkspaceCheck, type WorkspaceRemovePlan } from "../shared/workspace-door";
import { readBytes, readJson, respondJson, respondJsonAnswer, respondJsonEchoing, startSse, pairingAuthorized, presentedToken } from "./mobile-http";
import { canvasAnswer, taggedCanvasAnswer } from "./canvas-json";
import { asksCanvasTag, holdsCanvas, tagged } from "./canvas-tag";
import { BODIES_PARAM, asksLightCanvas, lightTagged, noteBodies } from "./canvas-light";
import { asksCanvasChanges, canvasSeq, canvasTelling, type CanvasFrame } from "./canvas-changes";
import { cardCheckpoint, handleWatchClaim, handleWatchHello, handleWatchRekey, handleWatchRoutes, signedWatchToken, watchRouteAllowed, watchTokenAccepted, watchTokenAcceptedOn, watchWriteRefusal } from "./watch-routes";
import { handlePhoneInviteRoute } from "./phone-invite";
import { handlePhonePairRoutes, phonePairHost } from "./phone-pairing";
import { bridgeablePath, SOCKET_BRIDGE_MESSAGE_MAX, SOCKET_BRIDGE_PATH, SOCKET_BRIDGE_POST_MESSAGES, type SocketBridge } from "./socket-bridge";
import { contentTag, dynamicCompressionStats, sendTagged, validatorOf } from "./http-compress";
import type { SetupLines } from "./setup-line";
import type { StreamService } from "./stream-service";
import { handleStreamRoutes } from "./stream-routes";
import { handleStreamAdapters, turnHistoryOf } from "./stream-adapters";
import type { LoopHealthSnapshot } from "./loop-health";
import { profileLoop, profileMsOf } from "./loop-profile";
import { heapSites, stopHeapSites } from "./heap-sites";
import { ROUTE_ID_RE, type CardRouteState, type RouteState } from "../shared/route";
import { handleRouteHttp, mayReadRouteDiagnostics, routeCapable } from "./route/http";
import { handleOwnerRoutes, isOwnerRoute, type OwnerOps } from "./owner-routes";
import { routeHttpView } from "./route/http-view";
import { ownerSubmit } from "./ask";
import { fromTheMacsOwnPage, handleUseSourceRoutes, isUseSourceRoute } from "./use-source-routes";
import { handleUnlockGrantRoutes, isUnlockGrantRoute } from "./unlock-grant-routes";
import type { UnlockGrantDoor } from "./unlock-grant";
import { WATCH_SIGNED_HEADER } from "./watch-signed";
import { cameOverRelayLine, carriesSealProof, sealedDirectOf, sealedPeerOf, sealedV2Of } from "./seal-proof";
import { layoutLineRefused } from "./layout/layout-line";
import { DOOR_MARKER } from "../shared/remote-unlock";
import { UNLOCK_GRANT_EVENT } from "../shared/unlock-grant";
import type { ViewerWho } from "../shared/remote-access";
import type { SkinStore } from "./skin-store";
import { SKIN_PATH } from "../shared/skins";
import type { UseSourceService } from "./use-source-service";
import { BATCH_ID, createOnceByKey } from "./once-by-key";
import { MAX_ATTACHMENT_BYTES } from "./attachments";
import type { PromptImageReader } from "./prompt-image";
import type { ImageRef } from "../shared/prompt-images";
import type { SousDoor } from "./socket-server";
import { wallProjection, type InboxRow } from "../shared/inbox-rank";
import type { Surface as SousSurface } from "../shared/sous-intent";
import type { UiCommandEvent } from "../shared/sous-ui";
import { HEAR_MAX_BYTES, type Heard } from "./hear-file";
import type { RtcBind } from "../shared/rtc-bind";
import { readRtcReport, RTC_REPORT_BYTES_MAX, type RtcRefusal, type RtcViewerStep } from "./rtc-links-log";
import { SpeakError, type LocalVoice } from "./local-voice";
import type { EventEmitter } from "node:events";
import { SECRET_NAME_RULE, SECRET_NEEDS_VALUE, type SecretsStore } from "./secrets-store";
import { isSecretName } from "../shared/secret-slot";
import { RELAY_MARKER, isLoopbackPeer } from "./relay-base";
import { fromOwnerDoor } from "./owner-door";
import { RELAY_BODY_MAX } from "../shared/attachment-limit";
import { emit } from "./telemetry";
import { handleLooseRoute } from "./loose-route";
import type { LooseDoor } from "./loose-words";

/**
 * THE TRANSPORTS A SECRET VALUE MAY RIDE, each named for why:
 *
 *   TLS       the phone on the LAN or the tailnet, under a trusted name.
 *   relay     a request the canvas bridge carried in (RELAY_MARKER, which
 *             only the bridge on loopback may set — host-gate.ts). It is
 *             accepted BECAUSE the relay leg is TLS hop by hop — phone to
 *             cookrew.dev, cookrew.dev to this Mac's uplink — and not
 *             because it happens to arrive from 127.0.0.1.
 *   loopback  this Mac's own renderer and CLI.
 *
 * A plain-HTTP request from the LAN is none of these and is refused.
 */

/**
 * What a write of a card may carry (a note's words, a new agent's first prompt): what every
 * door carries, the relay's own cap. The default was a megabyte of text while the owner's
 * window sent the same card by a channel that took any length: a long note saved from the
 * desktop and was refused, as "Body too large", from a phone.
 */
const CANVAS_WRITE_MAX = RELAY_BODY_MAX;

/** Open terminal streams by the id their hello announced (POST …/seed). */
const seedStreams = new Map<string, { terminalId: string; send: (event: string, data: unknown) => void }>();

export const sealedTransport = (request: {
  socket: { encrypted?: boolean; remoteAddress?: string };
  headers?: Record<string, string | string[] | undefined>;
}): boolean => {
  if (request.socket.encrypted === true) return true;
  const loopback = isLoopbackPeer(request.socket.remoteAddress);
  if (request.headers?.[RELAY_MARKER] === "1") return loopback;
  return loopback;
};

/**
 * A request from another device, not this Mac talking to itself. The relay's
 * bridge arrives on loopback, so there the marker is what says a phone is on
 * the far end; off the loopback the marker proves nothing and the peer does.
 */
export const fromAnotherDevice = (request: {
  socket?: { remoteAddress?: string };
  headers?: Record<string, string | string[] | undefined>;
}): boolean => {
  const peer = request.socket?.remoteAddress;
  if (peer === undefined) return false;
  return !isLoopbackPeer(peer) || request.headers?.[RELAY_MARKER] === "1";
};

/**
 * Where the person who asks is, for what records who did a thing: at this machine's own
 * window (owner-door.ts: the same routes, asked through the owner link), on another device, or
 * on a page this machine served. One answer for every route, so an act done from the window
 * is the window's on the route as it was on its channel.
 */
export const askedFrom = (request: {
  socket?: { remoteAddress?: string } | null;
  headers?: Record<string, string | string[] | undefined>;
}): "desktop" | "phone" | "console" =>
  fromOwnerDoor(request) ? "desktop" : fromAnotherDevice(request as Parameters<typeof fromAnotherDevice>[0]) ? "phone" : "console";

/** A `secret.*` event with its details — the name — withheld. */
export const redactSecretDetails = <T extends { type: string; details?: string }>(event: T): T => {
  if (!event.type.startsWith("secret.")) return event;
  const { details: _details, ...rest } = event;
  return rest as T;
};

const SOUS_SURFACES: ReadonlySet<string> = new Set(["canvas", "zoom", "phone", "home", "cli"]);

/**
 * WHO is on the other end of a decision: the caller's own id when it sends
 * one (the phone's install), and no one when it does not. A caller-less
 * request is NOT bound to its socket address — a dual-stack phone roams
 * between v4 and v6 and between Wi-Fi and the tailnet mid-hold, and the
 * token it minted on one address must still commit from the next. Never the
 * token. The surface defaults to the phone's, the only network surface with a
 * box.
 */
function sousCaller(body: { surface?: string; callerId?: string }): { surface: SousSurface; callerId: string } | undefined {
  if (typeof body.callerId !== "string" || body.callerId.trim() === "") return undefined;
  const surface = SOUS_SURFACES.has(body.surface ?? "") ? (body.surface as SousSurface) : "phone";
  return { surface, callerId: body.callerId.trim().slice(0, 64) };
}
/** A spoken sentence; anything longer is a document and has other routes. */
const SOUS_MAX_TEXT = 2000;

/**
 * Workspace operations shared with the renderer IPC handlers — the mobile
 * HTTP API and ipcMain both delegate to the same functions in index.ts so
 * phone edits behave exactly like desktop edits.
 */
export interface MobileOps {
  /** The window picker's routes (use-source-routes.ts); absent answers 503. */
  useSources?: UseSourceService;
  /** Could this offline card start now? Null when nothing stands in its way. */
  checkLaunch: (id: string) => LaunchFailure | null;
  /**
   * The person's yes to Claude's trust question for a card's folder (the card's
   * Trust this folder button, from a phone, the console or another machine of
   * the account). Absent answers 501.
   */
  trustCardFolder?: (id: string) => { outcome: string; failure: LaunchFailure | null };
  /** Live panes no card reaches (orphan-reap.ts). */
  listStrayPanes: () => Promise<StrayPane[]>;
  endStrayPane: (session: string) => Promise<CloseOutcome>;
  addNode: (node: CanvasNode) => CanvasNode;
  updateNode: (
    id: string,
    patch: Partial<CanvasNode>,
  ) => CanvasNode | undefined;
  /**
   * The owner's rename by hand (main/agent-rename.ts · renameByHand): the
   * same path as `cookrew rename`. Checks its arguments.
   */
  renameNode: (id: string, name: unknown) => RenameOutcome;
  removeNode: (id: string) => CloseOutcome | Promise<CloseOutcome>;
  createTerminal: (opts: {
    name: string;
    preset: string;
    position?: { x: number; y: number };
    orch?: boolean;
    roleName?: string;
    prompt?: string;
    autoName?: boolean;
    /** A new agent's model and effort (shared/launch-tune); main checks it. */
    tune?: unknown;
  }) => CanvasNode;
  forkTerminal: (sourceId: string, turnIndex?: number) => TerminalNodeData;
  listWorkspaces: () => WorkspaceList;
  /** `stay`: make it without moving the desktop (every phone route asks this). */
  createWorkspace: (
    name: string,
    dir: string,
    team: string | undefined,
    options: { stay: boolean },
  ) => WorkspaceMeta | Promise<WorkspaceMeta>;
  /** What a new workspace would be told before it exists; makes nothing. */
  checkWorkspace: (name: string, dir: string) => WorkspaceCheck;
  switchWorkspace: (id: string) => WorkspaceMeta;
  renameWorkspace: (id: string, name: string) => WorkspaceList;
  /** Throws on an unknown workspace or anything but one short mark. */
  setWorkspaceIcon: (id: string, icon: unknown) => WorkspaceList;
  /** What removing it stops, deletes and leaves, said before it is done. */
  workspaceRemovePlan: (id: string) => Promise<WorkspaceRemovePlan>;
  /** Throws on an unknown workspace or a brief that fails shared/workspace-brief.ts. */
  setWorkspaceBrief: (id: string, brief: unknown) => WorkspaceList;
  /** Workspace v2: remove workspace + multi-dir + per-terminal cwd + git. */
  removeWorkspace: (
    id: string,
    options?: { worktree?: boolean },
  ) => Promise<WorkspaceList>;
  addWorkspaceDir: (id: string, dir: string) => WorkspaceList;
  removeWorkspaceDir: (id: string, dir: string) => WorkspaceList;
  setPrimaryDir: (id: string, dir: string) => WorkspaceList;
  /** Async: the respawn waits for the old session to actually be gone. */
  setTerminalCwd: (nodeId: string, dir: string) => Promise<CanvasNode>;
  gitInfo: (dir: string) => Promise<GitInfo>;
  /** The last known answer at once, refreshed behind it (git.ts · glance): what the canvas routes carry. Absent = gitInfo. */
  gitGlance?: (dir: string) => Promise<GitInfo>;
  /** Lanes (lanes.ts): worktree per agent, landing as a product action. */
  laneList: (dir: string) => Promise<LaneInfo[]>;
  laneOpen: (nodeId: string, name: string) => Promise<CanvasNode>;
  laneLand: (nodeId: string, opts: { close?: boolean; gate?: string[] | null }) => Promise<LandResult>;
  laneClose: (nodeId: string, force: boolean) => Promise<CanvasNode>;
  laneAuto: (nodeId: string, on: boolean) => CanvasNode;
  /** Team fork/save + roles (spec note team-fork-roles-v1). */
  /** `stay`: boot the fork where it stands; the desktop does not move for it. */
  teamFork: (spec: TeamForkSpec, options?: { stay: boolean }) => Promise<WorkspaceMeta>;
  teamSave: (name?: string, nodeIds?: string[]) => TeamMeta;
  teamClipSet: (nodeIds: string[], cut: boolean, worktree?: { name: string }) => TeamClipStatus;
  teamClipGet: () => TeamClipStatus | null;
  teamPaste: () => Promise<TeamCopyResult>;
  teamList: () => TeamMeta[];
  /**
   * A saved template imported as a session: one workspace, one orch terminal (once a channel
   * of the window's own). Remote asked POST /api/templates/import for it and no route ever
   * answered: an import worked from the machine's own window and nowhere else. Absent answers 501.
   */
  templateImport?: (team: string, position?: { x: number; y: number }) => Promise<WorkspaceMeta>;
  /** The teams this machine serves, and who is on them (the owner's Serving list and Sessions table). Absent, none. */
  servingList?: () => unknown[];
  servingSessions?: () => unknown[];
  roleSave: (input: { nodeId: string; name: string; rolePrompt: string }) => AgentRole;
  roleList: () => AgentRole[];
  roleDelete: (name: string) => boolean;
  /** Saved roles v2 (role-service.ts): the console's door to the same calls as the owner link. */
  roles?: {
    show: (nameOrId: string) => unknown;
    distill: (terminalId: string) => Promise<unknown>;
    saveDraft: (draft: unknown) => unknown;
    give: (nameOrId: string, terminalId: string) => Promise<unknown>;
    takeBack: (terminalId: string) => boolean;
  };
}

/** The caller's side of importing a served team; index.ts builds it once. */
export interface ServeOps {
  inspect(link: string): Promise<unknown>;
  browse(link: string): Promise<unknown>;
  /** `intent` is the sheet's BUY A SEAT press; absent is a plain import. */
  gate(link: string, intent?: "buy"): Promise<unknown>;
  checkout(link: string): Promise<unknown>;
  /** `shown` is the wallet terms the pressed surface displayed (serve-gate.ts settle). */
  settle(link: string, rail: "x402" | "stripe", session?: string, shown?: string): Promise<unknown>;
  import(
    link: string,
    position?: { x: number; y: number },
    paid?: { price: string; asset: string; rail: "x402" | "stripe" },
  ): Promise<unknown>;
}

/** What keeping a file artifact answers: its card, and whether that card was already there. */
export interface FileArtifactMade {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly hash: string;
  readonly existed: boolean;
}

/** What ownerBus carries, as the stream names each (MobileApiDeps.ownerBus). */
export const OWNER_TOLD = ["launch-live", "serving-moved"] as const;

export interface MobileApiDeps {
  store: WorkspaceStore;
  /**
   * The workspace this request is FOR — a resolved slug, or null at the
   * unslugged root where the focused session answers as it always has.
   */
  scope?: string | null;
  ptys: PtyManager;
  turns: TurnTracker;
  /** Capability-routed history for local terminals and placed crews. */
  turnHistory?: (terminalId: string) => Promise<TurnRecord[]>;
  /**
   * The LATEST checkpoint for a card, from a bounded tail read of the session
   * file — no PTY (trace-perf-architecture T1). Lets the phone canvas show an
   * idle agent's last turn without opening a mirror, matching the desktop card.
   * Optional so this module serves before it is wired.
   */
  latestCheckpoint?: (
    terminalId: string,
  ) => Promise<{ prompt: string; reply: string; title?: string } | null>;
  /**
   * Version pins (§10) — the rail's third marker class. Optional so this
   * module serves before it is wired; absent answers [], same as a terminal
   * that has never been exported.
   */
  listPins?: (terminalId: string) => readonly VersionPinRecord[];
  /**
   * The sealed slots (secrets-store.ts). Names and dates travel; values
   * travel in exactly one direction — INTO the store, on an owner-token PUT
   * from the note slot. Nothing on this API ever answers a value.
   */
  secrets?: SecretsStore;
  /**
   * The same store as the owner's own window writes it (owner-door.ts): a seal or a delete
   * made there is told as made at this Mac, as its channel told it.
   */
  secretsHere?: SecretsStore;
  /**
   * What only the machine's own window had, for every door of the owner's (owner-routes.ts):
   * null until the machine has started them.
   */
  ownerOps?: () => OwnerOps | null;
  /**
   * The Mac's WebRTC end (rtc-peer.ts): answers a phone's offer with
   * candidates on this Mac's published addresses. Owner token only — the
   * write gate above refuses a POST without pairing.
   */
  rtc?: {
    /** `turn`: the console's word that this knock is off the LAN (shared/rtc-offer-body.ts). */
    answer: (offerSdp: string, options?: { readonly turn?: boolean; readonly stun?: boolean }) => Promise<string | null>;
    /** What binds the answer to this Mac against the relay (shared/rtc-bind.ts). */
    bind?: (offerSdp: string, answerSdp: string) => RtcBind | null;
    /** A knock turned away here, for the record of direct lines (rtc-links-log.ts). */
    refused?: (why: RtcRefusal) => void;
    /** What a device saw of its own knocks, for the same record. */
    reported?: (steps: readonly RtcViewerStep[]) => void;
  };
  /** The browser card's socket over plain HTTP, for the relay (socket-bridge.ts). */
  socketBridge?: SocketBridge;
  /** The build this Mac serves (build-id.ts): sent on every stream, and again when it changes. */
  build?: { id: () => string; bus: EventEmitter };
  /**
   * The account's skin (skin-store.ts): GET /api/skin reads it, POST picks
   * one (the write gate asks for the pairing), and every stream hears it on
   * opening and again when it changes, whichever device picked it.
   */
  skin?: Pick<SkinStore, "get" | "choose" | "bus">;
  /**
   * Setting up unlock from a new device (unlock-grant.ts): its routes, who a
   * credential is, and `bus` emitting "changed" when the waiting list moves, so
   * a device that can approve hears of it on its stream.
   */
  unlockGrants?: { door: UnlockGrantDoor; who: (credential: string | null) => ViewerWho; bus: EventEmitter };
  /**
   * Cold-boot wait window for a stream open (acquireViewWhenReady). Omitted in
   * production (defaults ~2s in 50ms steps); tests shrink it for determinism.
   */
  viewReady?: { attempts?: number; stepMs?: number };
  /** Observability event log (query/count) — spec observability-event-log-spec. */
  events: EventLog;
  /**
   * The HITL book's machine half (hitl-marks.ts): the shared starting point,
   * and the owner's marks written to the log as rows.
   */
  hitl?: { cutoff: () => number; book: () => { cutoff: number; rows: BookRow[] }; mark: (marks: HitlMark[]) => number };
  /**
   * Browser handoffs (browser-handoff.ts): cards agents handed to the person.
   * The owner's alone: they name cards and end an agent's wait.
   */
  handoffs?: { list: () => BrowserHandoff[]; finish: (cardId: string, outcome: HandBack, by: string) => boolean; bus: EventEmitter };
  /** The phone app's line of notifications (note-line.ts): the owner's devices only. */
  noteLine?: NoteLine;
  /** The person's side of an artifact (artifact-desk.ts): its threads and "Ask to read". The owner's devices only. */
  artifactDesk?: ArtifactDesk;
  /** A card's real page on the owner's phone, signed in (card-signin.ts): owner only, never the plain relay line. */
  cardSignin?: CardSigninDeps;
  /** Guides an agent raised into the HITL box (guide-book.ts): the owner's, like handoffs. */
  guides?: { list: () => Guide[]; next: (id: string) => Guide | null; done: (id: string) => boolean; bus: EventEmitter };
  /** Durable agent roster cache (~/.cookrew/agents.json). */
  agents: AgentRegistry;
  /**
   * Sous's door for the phone and for voice-gateway (POST /api/sous/command),
   * and the bus its zoom/zoom-back commands ride to every /api/events
   * subscriber as `ui`. Optional so a test server without a voice has none.
   */
  sous?: SousDoor;
  uiBus?: EventEmitter;
  /**
   * The Mac's ear for a phone's recording (hear-file.ts): GET /api/listen says
   * whether this Mac has one and the language it hears in (a browser's own
   * ear uses it too), POST /api/listen hears the raw audio body.
   */
  hear?: { available: () => boolean; locale: () => string | null; recording: (bytes: Uint8Array) => Promise<Heard> };
  /**
   * The Mac's voice for the phone's spoken replies (local-voice.ts): GET
   * /api/speak says whether the local voice is installed, POST /api/speak
   * answers one chunk of text as audio.
   */
  speak?: LocalVoice;
  /** The HITL inbox (R3): a one-shot read, a hold while a stream is open, and the announcements. */
  inbox?: () => InboxRow[];
  inboxHold?: () => () => void;
  inboxBus?: { on: (event: "inbox", cb: (rows: InboxRow[]) => void) => void; removeListener: (event: "inbox", cb: (rows: InboxRow[]) => void) => void };
  /** HP: RETRY a Sous proposal from the ledger; DISMISS a row. Owner (pairing) scope only. */
  inboxAct?: (id: string) => Promise<{ ok: boolean; error?: string; dispatchId?: string }>;
  inboxDismiss?: (id: string) => boolean;
  /** Loose words (loose-words.ts): the chat page's pile, the phone's as the desktop's. Null until made. */
  loose?: () => LooseDoor | null;
  /** An agent's menu answered through this API: a sandbox's feed says who (room-loose.ts · L446). */
  menuAnswered?: (terminalId: string, label: unknown) => void;
  /** Late decision revisions (`sous:decision-updated`) for the phone's box, as SSE `sous` frames. */
  sousBus?: EventEmitter;
  /**
   * THE DIALS (shared/agent-tuning) — model and effort, read and turned.
   *
   * The phone gets BOTH halves, not just the readout. This surface is the
   * owner's own canvas reached from their own hand; the case where a card is
   * a line into somebody else's app is a different thing entirely and is
   * already refused by the rail itself (TerminalNodeData.servedSession).
   * Withholding the control here would mean the companion could show you an
   * agent burning max effort and not let you turn it down.
   *
   * Optional so a test server that wires no dials still serves everything
   * else; `tuningBus` carries the same change-gated announcement the desktop
   * renderer gets, so a phone never polls for it.
   */
  tuning?: {
    state: (terminalId: string) => AgentTuningState;
    fleet: () => Record<string, AgentTuning>;
    turn: (terminalId: string, knob: string, value: string) => { ok: boolean; reason?: string };
  };
  tuningBus?: EventEmitter;
  /**
   * Each card's subagents (subagent-sweep.ts): the lists as they stand, sent
   * as the event stream's opening frames, and the same change-gated rows the
   * desktop gets on `bus` ('subagents'), so a phone deals the same cards and
   * never asks.
   */
  subagents?: {
    list: () => Record<string, SubagentInfo[]>;
    bus: EventEmitter;
  };
  /** Each card's live monitors (Claude's Monitor tool), sent the same way as the subagents. */
  monitors?: {
    list: () => Record<string, MonitorInfo[]>;
    bus: EventEmitter;
  };
  /**
   * Folders this computer shares beyond its workspace's own (shared-roots.ts):
   * a device lists them and reads their files the way a NAS would. Read on
   * every request, so a folder added a minute ago is answerable now.
   */
  sharedFolders?: () => string[];
  /**
   * Save the owner's shared folders. Absent: this computer's list cannot be
   * changed from here, and a request to change it is refused rather than kept
   * in memory. Only the owner's own pairing may call it.
   */
  saveSharedFolders?: (roots: readonly string[]) => void;
  /**
   * Signals on the cables ("A asked B", "B answered A" — cable-signal.ts),
   * one small frame each, so the phone's harness lights the same way the
   * desktop's does. Optional: a test server without agents has none.
   */
  signalBus?: CableSignalBus;
  /** An agent acting on a card (use-signal-bus.ts): the cursor a phone viewer of that card draws. */
  useBus?: UseSignalBus;
  /** The Setup card's lines (setup-line.ts). */
  setupLines?: Pick<SetupLines, "start" | "now" | "current">;
  /**
   * The route program (shared/route.ts): the gateway state, the owner's one
   * default, each card's route. `routeBus` carries 'route' (the whole state,
   * at most once a second) and 'card-route' (one card) for the stream.
   */
  route?: {
    state: () => RouteState;
    /** One probe now: the owner's own window reads so (route/http.ts). */
    refresh?: () => Promise<RouteState>;
    /** Private configured origins, read at each restricted route projection; null = unreadable. */
    endpointInventory?: () => string[] | null;
    setDefault: (model: string | null) => RouteState;
    setSharedMcp: (on: boolean) => RouteState;
    cardState: (terminalId: string) => CardRouteState;
    setCardRoute: (terminalId: string, route: string) => Promise<CardRouteState | { error: string }>;
    health: () => { status: string; source: string | null; providers: number; live: number };
    /** Held while a stream is open, so the gateway's clock runs only while someone looks. */
    hold: () => () => void;
  };
  routeBus?: EventEmitter;
  /**
   * What the machine tells its owner as it happens, beyond its canvas: 'launch-live' (the
   * Magpie switches as they stand, when one moved) and 'serving-moved' (a served door another
   * machine took: {slug, team, by}). The machine's own window hears them on its link
   * (webContents.send); the owner's other devices hear them on the stream, by these names.
   */
  ownerBus?: EventEmitter;
  /**
   * 'changed' once the registry has taken a reach card that differs from the
   * last one it took (reach.ts · onChanged). The stream relays it as `reach`
   * so a phone on the relay plane knocks the WebRTC link open at once (this
   * Mac's link candidates moved) instead of after its knock gap; an older
   * console races the Mac's new names on it.
   */
  reachBus?: EventEmitter;
  /** Recover an inactive teammate as it was (agent-recover feature). */
  recoverAgent: (id: string) => RecoverResult;
  /** Endpoint restore: rewind an agent to a checkpoint (+ undo). The optional
   *  target names an EARLIER lineage segment the index is counted in. */
  restoreCheckpoint: (
    id: string,
    checkpointIndex: number,
    targetSessionId?: string,
  ) => Promise<RestoreResult>;
  undoRestore: (id: string) => Promise<RestoreResult>;
  /** Trace-sourced context reader (identity-keyed windows over agent files). */
  traces: Pick<TraceReader, 'index' | 'boundaryMarkers' | 'page'>;
  /**
   * THE ONE READER (one-stream T2, docs/site/one-stream-2026-09-07.html).
   *
   * Serves /stream, /stream/index, /stream/live and PUT /stream/marks, and —
   * behind COOKREW_STREAM_ADAPTERS, on by default in this release — answers
   * /turns, /latest and the three /trace routes off the same read. Optional
   * so this module serves before it is wired: absent means the three new
   * routes answer 503 (loud, not an invented empty history) and the five old
   * ones keep answering exactly as they did.
   */
  stream?: StreamService;
  /**
   * Activity Board data plane (cross-workspace task view). Optional so this
   * module compiles and serves before the collectors are wired in index.ts;
   * absent = /api/board answers 503 rather than pretending the board is empty.
   */
  board?: BoardSources;
  /**
   * The main thread's own pulse (loop-health.ts): event-loop delay, ELU and
   * per-loop tick durations. Read-only; absent = /api/health answers 503 so
   * a missing wire-up is loud rather than a fabricated all-clear.
   */
  health?: () => LoopHealthSnapshot;
  /**
   * The Mac's pictures of its canvases (workspace-shots.ts), for the phone's
   * screen wall. A picture of every workspace is a picture of every task the
   * owner has going, so it answers behind the /api GET gate like the board.
   * Absent = 503, so a missing wire-up is loud rather than a wall that quietly
   * says NO SNAPSHOT YET for everything.
   */
  workspaceShots?: () => Record<string, { src: string; at: number }>;
  /** Whether the terminals' herdr server predates this macOS login (terminal-session.ts). */
  terminalSession?: () => Promise<TerminalSession>;
  /**
   * RESTART TERMINALS: a terminal host in this login now, mid-turn agents or not (once a channel
   * of the window's own). The notice was said to every device and its one button worked at the
   * machine alone. The owner's devices only.
   */
  terminalRestart?: () => Promise<TerminalSession>;
  /**
   * Checkpoint search (turn-search.ts): the ledger and every agent's stream heads, scanned on the
   * machine, matches back with a capped snippet. Once a channel of the window's own; no route asked it, so
   * the board's search found words in agents' turns at the machine and names alone elsewhere.
   */
  searchTurns?: (query: string, limit: number) => unknown[] | Promise<unknown[]>;
  /**
   * Importing a served team FROM THE PHONE — the desktop's own operations,
   * reached over this API. Absent = the six /api/serve routes answer 503
   * rather than pretending; the phone bridge then reports the refusal.
   */
  serve?: ServeOps;
  /**
   * READ-ONLY scope token (persisted as ~/.cookrew/wall-token). Authorizes the
   * SAME routes as pairingToken but for GET only — there is no separate
   * read-only interface any more. Kept distinct from pairingToken because this
   * URL lives in a Home Assistant script on an always-on screen and must never
   * carry write authority. Field name matches MobileServerDeps.
   */
  wallToken?: string;
  /**
   * A room member's read of the room's canvas (mobile-server.ts ·
   * answerMemberView): the read-only scope, as the wall token's, for a caller
   * the room's door admitted; never the pairing, and always with `scope` set.
   */
  memberReader?: boolean;
  /** The device the relay's bridge named for this request (relay-device.ts); never one a body claims. */
  bridgedDeviceId?: string | null;
  /** The relay's name for that device, shown beside a phone's words (phone-pairing.ts). */
  bridgedDeviceName?: string | null;
  ops: MobileOps;
  presets: readonly { name: string; command: string }[];
  /**
   * Every preset a new agent can be made of, as it stands at each request: the harness presets
   * and the saved templates after them (a template is a terminal preset: placing it imports its
   * crew). The window's channel listed both and this route the harness presets alone, so a saved
   * template could be picked on the desktop and nowhere else. Absent, `presets`.
   */
  presetList?: () => readonly { name: string; command: string }[];
  /** Persist a phone-uploaded attachment; returns its absolute path. */
  saveAttachment: (name: string, data: Buffer) => string;
  /**
   * Keep bytes as a FILE ARTIFACT in a workspace (file-artifacts.ts): stored
   * by hash, a pinned card made (or the one holding them already answered).
   * Null workspace: the one this Mac has in front.
   */
  addFileArtifact?: (workspaceId: string | null, name: string, data: Buffer) => Promise<FileArtifactMade>;
  /** The account's other machines a file artifact can be sent to (ftp/ftp-door.ts). */
  ftpMachines?: () => Promise<readonly { readonly id: string; readonly name: string }[]>;
  /** Send a file artifact to one of them through the sealed FTP tunnel; answers what it kept. */
  ftpSend?: (cardId: string, machineId: string) => Promise<string>;
  /** A prompt's pictures (prompt-image.ts), read for a view once they come into view. */
  promptImage?: PromptImageReader;
  /** Its picture as a row shows it (small-picture.ts). Absent: every picture is sent whole. */
  smallPictures?: SmallPictures;
  /**
   * Pairing token required on every MUTATING route (C1) as
   * `Authorization: Bearer <token>` (or `?token=`). Undefined =
   * unauthenticated (loopback-only embedders, tests).
   */
  pairingToken?: string;
  /**
   * The RUNNING root token, read at each check. A server rotates it in place;
   * an already-open SSE stream must lose owner detail at that moment rather
   * than keep the snapshot it was opened with.
   */
  pairingTokenNow?: () => string | null;
  /** Does this bearer belong to a phone this Mac still admits? */
  companionToken?: (candidate: string) => boolean;
  /**
   * v3 (V3-21): THE decision about a presented credential, when the server
   * supplies one. It supersedes the pairingToken/companionToken comparison
   * below for the pairing scope, so that "the root token opens the admission
   * route and nothing else" is decided in companion-gate.ts and nowhere
   * here. Absent (an embedder, a test), the old comparison stands.
   */
  companionGate?: (presented: string | null) => boolean;
  /**
   * Attach-free dispatch engine (v4 §3). Optional so this module compiles and
   * serves before it is wired; absent = the two dispatch routes answer 503
   * rather than a silent 404 on a route the catalog advertises.
   */
  dispatch?: DispatchService;
  /**
   * Does this terminal carry an armed dispatch stamp (TurnTracker)? The HTTP
   * producers (/input, /ask) refuse 409 while one is armed — a second
   * producer typing into an agent mid-dispatch interleaves two principals'
   * work in one input box and poisons the prompt-identity correlation for
   * both. Absent = no serialization (embedders/tests without a tracker).
   */
  hasArmedDispatch?: (terminalId: string) => boolean;
  /**
   * Keys for an agent that is offline or still waking: true when they were
   * taken (its wake started, they are typed once it is up), false when the
   * running session takes them as usual (agent-wake.ts · hold).
   */
  holdInput?: (terminalId: string, data: string) => boolean;
  /** Acquire/release the local PTY mirror for a zoomed phone transcript. */
  acquireTerminalView?: (terminalId: string) => boolean;
  releaseTerminalView?: (terminalId: string) => void;
  /**
   * A4 subscriber facts: a live terminal stream is a watcher, so its open
   * must hold (and may start) the session-file observation, and its close
   * must hand the terminal back to the drain clock. Optional so this module
   * serves before the sync is wired.
   */
  subscribeTerminal?: (terminalId: string) => void;
  unsubscribeTerminal?: (terminalId: string) => void;
}

/** Base64 inflates ~4/3, so this admits attachments up to the 20MB save cap. */
const ATTACH_BODY_LIMIT = 30_000_000;

/** Raw uploads carry no inflation, so the byte cap is the save cap itself. */
const ATTACH_RAW_LIMIT = MAX_ATTACHMENT_BYTES;

/**
 * HTTP/SSE analogue of the renderer's IPC bridge, consumed by the desktop
 * renderer bundle running in a phone browser (remote-api.ts). Returns true
 * when the request was handled.
 */
/**
 * Boot the mirror and hold a viewer once its PTY is resident, tolerating the
 * cold-boot window. `acquireTerminalView` kicks off the on-demand boot; when a
 * cold agent's PTY is not registered on the same tick, poll for it (bounded)
 * rather than 404 immediately — the boot IS in flight, it just needs a beat.
 * Returns false only when the terminal truly cannot come up (no such node,
 * spawn failed) within the window, at which point the poll backstop / retry
 * owns recovery.
 */
export async function acquireViewWhenReady(
  deps: MobileApiDeps,
  ptys: { get: (id: string) => unknown },
  terminalId: string,
  opts: { attempts?: number; stepMs?: number } = {},
): Promise<boolean> {
  // No gating hook (embedders/tests): the terminal is whatever ptys says.
  if (!deps.acquireTerminalView) return true;
  if (deps.acquireTerminalView(terminalId)) return true;
  // Booted but not yet resident — wait (default ~2s in 50ms steps). The boot
  // was kicked off by the acquire above; poll for its PTY without re-booting.
  const attempts = opts.attempts ?? 40;
  const stepMs = opts.stepMs ?? 50;
  for (let i = 0; i < attempts; i++) {
    await new Promise((r) => setTimeout(r, stepMs));
    if (ptys.get(terminalId)) return deps.acquireTerminalView(terminalId);
  }
  return false;
}

/** How long a board read waits for the probe's in-flight pass. */
const PROBE_WARM_MS = 1500;

/** The probe's pass, or the timer, whichever lands first. Never throws. */
async function probeWarmed(board: BoardSources): Promise<void> {
  if (!board.probeWarm) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, PROBE_WARM_MS);
    timer.unref?.();
  });
  try {
    await Promise.race([board.probeWarm().catch(() => undefined), bound]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** A /raw batch's outcome; null = no running terminal, and nothing to wake. */
type RawVerdict = Awaited<ReturnType<typeof ownerSubmit>> | null;
/** Keystroke batches already typed, by terminal and the phone's batch id. */
const rawInputOnce = createOnceByKey<RawVerdict>();

/**
 * Boot nonces already honoured, so a stream that reconnects on its own with
 * the same URL is answered with the snapshot it now needs. Forgotten by AGE
 * first — a small count would let the 257th page load un-spend the first
 * one's nonce while its stream is still alive, and a day is longer than any
 * stream a phone holds open — with a large ceiling under it so nobody can
 * make this grow without bound.
 */
const spentBootNonces = new Map<string, number>();
const BOOT_NONCE_TTL_MS = 24 * 60 * 60 * 1000;
/** And a ceiling under the TTL, so a caller minting nonces cannot grow this without bound. */
const BOOT_NONCES_MAX = 4096;

/** True the FIRST time this nonce is seen — the one connect that skips the snapshot. */
export function spendBootNonce(nonce: string | null, now = Date.now()): boolean {
  if (nonce === null || nonce.length === 0 || nonce.length > 64) return false;
  for (const [spent, at] of spentBootNonces) {
    if (now - at > BOOT_NONCE_TTL_MS) spentBootNonces.delete(spent);
  }
  if (spentBootNonces.has(nonce)) return false;
  spentBootNonces.set(nonce, now);
  while (spentBootNonces.size > BOOT_NONCES_MAX) {
    const oldest = spentBootNonces.keys().next().value;
    if (oldest === undefined) break;
    spentBootNonces.delete(oldest);
  }
  return true;
}

const paceEnter = createEnterPacing();

const DISPATCH_IN_FLIGHT = "agent has a dispatch in flight";

/** Answer `work`'s result, or a 400 in the words it refused with. */
async function respondRefusable(
  response: http.ServerResponse,
  work: () => unknown,
): Promise<void> {
  try {
    respondJson(response, 200, await work());
  } catch (error) {
    respondJson(response, 400, {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function dispatchInFlight(response: http.ServerResponse): true {
  respondJson(response, 409, { error: DISPATCH_IN_FLIGHT });
  return true;
}

/** A workspace a phone just made, with the seat that puts the phone on it. */
function seatOn(store: MobileApiDeps["store"], meta: WorkspaceMeta): WorkspaceMeta & { seat?: string } {
  return store.isMultiInstance ? { ...meta, seat: meta.id } : meta;
}

/** The workspace this request's device is on, when it says and it exists. */
function deviceSeat(url: URL, store: MobileApiDeps["store"]): string | null {
  const seat = url.searchParams.get("seat");
  if (!seat || !store.isMultiInstance) return null;
  return store.list().workspaces.some((w) => w.id === seat) ? seat : null;
}

/** The binding beside an answer (shared/rtc-bind.ts), or null: none to make, or making it failed. */
async function bindRtcAnswer(rtc: MobileApiDeps["rtc"], offerSdp: string, answerSdp: string): Promise<RtcBind | null> {
  try {
    return (await rtc?.bind?.(offerSdp, answerSdp)) ?? null;
  } catch {
    return null;
  }
}

/** Resolve a checkpoint from the same history a phone can actually display. */
const mobileTurnHistory = (
  deps: MobileApiDeps,
  terminalId: string,
  named?: (record: TurnRecord) => boolean,
): Promise<TurnRecord[]> => turnHistoryOf(deps, terminalId, named);

export async function handleMobileApi(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  url: URL,
  deps: MobileApiDeps,
): Promise<boolean> {
  const { store, ptys, turns, ops, presets } = deps;
  const method = request.method ?? "GET";
  const p = url.pathname;
  /**
   * THE DEVICE'S SEAT (ruling 11-04: switching is focus only). A phone names
   * the workspace it is on with `?seat=`, so choosing one moves that phone and
   * nothing else. Taken here, before the first await, so everything this
   * request reaches — the ops in index.ts and the routes mobile-server keeps
   * below this one — reads that workspace as focus. A seat that has gone is no
   * seat: the phone is answered for the desktop's workspace and heals itself.
   */
  const seat = deps.scope == null ? deviceSeat(url, store) : null;
  if (seat !== null) store.enterSeat(seat);
  /** It named a workspace that has gone. A read heals; a write must not land elsewhere. */
  const seatGone = deps.scope == null && seat === null && url.searchParams.has("seat") && store.isMultiInstance;
  /** Null at the root; a workspace id under a slug or a device's seat. */
  const scope = deps.scope ?? seat;
  /** The canvas this request answers for. */
  const scopedState = (): WorkspaceState =>
    scope === null ? store.focusedState : store.workspaceState(scope);
  /**
   * THE OWNER'S WINDOW IS THE MACHINE'S FOCUS (ruling 11-04: switching is focus only). Another
   * device takes a seat and moves nothing here: a workspace it makes, forks or chooses is its
   * own place, and the desktop never hears. The window at this machine (owner-door.ts) asks the
   * same routes and moves the machine, as its channels did: no seat is handed to it.
   */
  const ownerWindow = fromOwnerDoor(request);
  /** Made without moving the desktop: every device's, never the window's own. Asked at the route, not before the gate. */
  const stays = (): boolean => store.isMultiInstance && !ownerWindow;
  const placed = (meta: WorkspaceMeta): WorkspaceMeta & { seat?: string } => (ownerWindow ? meta : seatOn(store, meta));

  // C1 gate: every state-changing route requires the pairing token. This
  // choke point runs BEFORE any route match (and before the mobile server's
  // own POST routes, which delegate here first), so restore/undo/recover,
  // terminal input, workspace edits, and uploads are all covered. Read-only
  // GETs stay open: EventSource cannot set headers, and with the C2 wildcard
  // gone only same-origin pages can read them cross-site anyway.
  // Two SCOPES over one set of routes (there is no second, degraded API):
  //   pairing   → read + write
  //   read-only → GET only; any other method is refused even with a valid token
  // The global pairing token, OR this phone's own companion token. Both are
  // "pairing" scope: an admitted phone is a paired phone, and the per-device
  // credential exists so forgetting one device ends that device's access
  // rather than nobody's.
  // A watch on the home network signs its request instead of sending its token (watch-signed.ts). Taken only on a
  // direct road and for a watch's own routes; from here on it is a request that brought the token.
  if (request.headers[WATCH_SIGNED_HEADER] !== undefined && watchRouteAllowed(method, p) && !cameOverRelayLine(request) && request.headers[DOOR_MARKER] === undefined) {
    const token = await signedWatchToken(request).catch(() => null);
    if (token !== null) request.headers.authorization = `Bearer ${token}`;
  }
  const rootNow = (): string | null =>
    deps.pairingTokenNow ? deps.pairingTokenNow() : deps.pairingToken ?? null;
  const ownerPairingNow = (): boolean => {
    const root = rootNow();
    return !!root &&
      (deps.companionGate
        ? deps.companionGate(presentedToken(request, url))
        : pairingAuthorized(request, url, root, deps.companionToken));
  };
  const ownerPairing = ownerPairingNow();
  // A watch's token clears this gate for its own short list of routes and no
  // other (watch-routes.ts): past here it is what a pairing is for those routes.
  const watchCleared =
    !ownerPairing && watchRouteAllowed(method, p) && watchTokenAcceptedOn(presentedToken(request, url), cameOverRelayLine(request), request.headers[DOOR_MARKER] !== undefined);
  // The watch's own token, refused for the road it came on: said as "sealed only" (403), never as an unknown
  // token (401), which a watch takes for being forgotten and lets go of its pairing.
  if (!ownerPairing && !watchCleared && watchRouteAllowed(method, p) && watchTokenAccepted(presentedToken(request, url))) {
    respondJson(response, 403, { error: "sealed-only" });
    return true;
  }
  const hasPairing = ownerPairing || watchCleared;
  const hasReadOnly =
    (deps.memberReader === true && deps.scope != null) ||
    (!!deps.wallToken && pairingAuthorized(request, url, deps.wallToken));
  /** Cleared for a read: either scope. */
  const canRead = hasPairing || hasReadOnly;
  // The one place every pairing shows, whichever way it happened: the root
  // token on the LAN, a phone's own token, the relay. Free after the first.
  if (ownerPairing && fromAnotherDevice(request)) emit("phone_paired");

  // What the presented credential is worth. The phone asks BEFORE it acts, so
  // an unpaired device can say "you are unpaired" instead of letting every
  // write fail silently; it is also how a pasted token gets verified during
  // re-pairing. Deliberately open: it discloses whether the caller's OWN token
  // works, never the token itself, and the tokens are 192-bit secrets.
  if (method === "GET" && p === "/api/auth/status") {
    respondJson(response, 200, {
      scope: hasPairing ? "pairing" : hasReadOnly ? "read-only" : "none",
      // False only for an in-process embedder that constructed deps without a
      // token; on the 0.0.0.0 listener it is always true.
      required: !!deps.pairingToken,
      canWrite: !deps.pairingToken || hasPairing,
    });
    return true;
  }

  // Six digits for a watch's token: open, as this route must be, and bounded.
  if (await handleWatchClaim(request, response, method, p, deps.bridgedDeviceId ?? null)) return true;
  // A phone's claim on the code this Mac showed: open, as the watch's is, and answered only to the device the relay named.
  if (await handlePhonePairRoutes({ request, response, method, path: p, deviceId: deps.bridgedDeviceId ?? null, deviceName: deps.bridgedDeviceName ?? null, ...phonePairHost() })) return true;
  if (handleWatchHello(response, url, method, p, request.socket?.localAddress)) return true;
  if (handleWatchRekey(response, method, p, sealedPeerOf(request), presentedToken(request, url))) return true;
  const watchRefusal = watchCleared ? watchWriteRefusal(p) : null;
  if (watchRefusal) {
    respondJson(response, watchRefusal.status, { error: watchRefusal.error });
    return true;
  }

  if (method !== "GET" && deps.pairingToken && !hasPairing) {
    // Only one that came sealed is recorded: a stranger at the port cannot fill the file.
    if (p === "/api/rtc/offer" && sealedV2Of(request)) deps.rtc?.refused?.("no key");
    respondJson(response, 401, {
      error: hasReadOnly
        ? "Unauthorized — this token is read-only."
        : "Unauthorized — open the pairing URL shown on the desktop (it carries ?token=).",
    });
    return true;
  }

  // READS ARE CREDENTIALS TOO.
  //
  // The gate above challenged only WRITES, on the reasoning quoted there:
  // "EventSource cannot set headers, and with the C2 wildcard gone only
  // same-origin pages can read them cross-site anyway." Both halves are true
  // and neither defends this listener. Same-origin policy protects a VICTIM'S
  // BROWSER from a page it did not ask for; it does nothing about a direct
  // client, and curl has no origin. This process binds 0.0.0.0, so every GET
  // was answerable by anyone who could reach the port — no token, no pairing,
  // no browser.
  //
  // What that gave away, measured against the routes below rather than
  // imagined: the workspace roster INCLUDING every slug (the first half of an
  // exported agent's call address, and an inventory of what the owner is
  // working on), the full canvas, live pane content, agent transcripts, the
  // event log, the board, saved teams and roles, and git state for the owner's
  // directories. /api/board alone was gated — it had noticed the problem and
  // fixed its own instance of it.
  //
  // The EventSource constraint is REAL, and it is why this uses `canRead`
  // rather than a header check: pairingAuthorized already accepts `?token=`
  // for clients that cannot set headers, which is exactly what /api/board's
  // own gate relies on and what the two SSE routes now send.
  //
  // Scoped to /api/ deliberately. The renderer bundle and its assets are
  // served AROUND this delegation, and an unpaired phone has to be able to
  // load the app in order to be told it is unpaired — a gate that 401s the
  // JavaScript is a gate that removes the pairing screen.
  //
  // /api/auth/status is above this on purpose: it is how an unpaired device
  // learns it is unpaired, it discloses only whether the caller's OWN token
  // works, and it never echoes one back.
  if (method === "GET" && p.startsWith("/api/") && deps.pairingToken && !canRead) {
    respondJson(response, 401, {
      error:
        "Unauthorized — open the pairing URL shown on the desktop (it carries ?token=).",
    });
    return true;
  }

  // What only the machine's own window had (owner-routes.ts): the owner's on every door, and
  // what names an endpoint or carries a key inside a sealed session alone, as the route's diagnostics.
  if (isOwnerRoute(p)) {
    return handleOwnerRoutes(request, response, url, deps.ownerOps?.() ?? null, {
      owner: ownerPairing || ownerWindow,
      sealed: mayReadRouteDiagnostics(request, ownerPairingNow),
      here: ownerWindow,
    });
  }

  // Choosing another workspace is how a phone gets out of a seat that has gone.
  if (seatGone && method !== "GET" && p !== "/api/workspaces/switch") {
    respondJson(response, 409, { error: SEAT_GONE });
    return true;
  }

  // What is on the owner's screen: the pairing credential, reads included.
  // Setting up unlock: an admitted device's own credential, never a watch's.
  if (isUnlockGrantRoute(p)) {
    const grants = deps.unlockGrants;
    await handleUnlockGrantRoutes(request, response, p, url, {
      door: grants?.door,
      paired: ownerPairing,
      who: grants ? grants.who(presentedToken(request, url)) : { key: "root", name: "A paired device", here: false },
      inside: carriesSealProof(request) || fromTheMacsOwnPage(request),
    });
    return true;
  }

  if (isUseSourceRoute(p)) {
    await handleUseSourceRoutes(request, response, p, {
      service: ops?.useSources,
      workspaceId: scope ?? store.focusedId,
      paired: hasPairing,
      credential: presentedToken(request, url),
    });
    return true;
  }

  if (p === SKIN_PATH && (method === "GET" || method === "POST")) {
    if (!deps.skin) {
      respondJson(response, 404, { error: "This Mac keeps no skin" });
      return true;
    }
    if (method === "GET") {
      respondJson(response, 200, { skin: deps.skin.get() });
      return true;
    }
    const body = await readJson<{ skin?: unknown }>(request);
    const skin = deps.skin.choose(body.skin);
    respondJson(response, skin === null ? 400 : 200, skin === null ? { error: "Not a skin" } : { skin });
    return true;
  }

  // WHICH FOLDERS THIS COMPUTER SHARES is the owner's to change, and only from
  // the owner's own pairing: a wall or a companion seat reads the list, it does
  // not decide what its computer hands out.
  if (method === "PUT" && p === "/api/files/roots") {
    if (!ownerPairing) {
      respondJson(response, 401, { error: "Unauthorized — the owner's pairing is required." });
      return true;
    }
    const body = await readJson<{ roots?: unknown }>(request).catch(() => null);
    const wanted = parseSharedRoots(body);
    if (body === null || !Array.isArray(body.roots)) {
      respondJson(response, 400, { error: "roots must be a list of absolute paths." });
      return true;
    }
    if (typeof deps.saveSharedFolders !== "function") {
      respondJson(response, 501, { error: "This computer's shared folders cannot be changed from here." });
      return true;
    }
    try {
      deps.saveSharedFolders(wanted);
    } catch {
      respondJson(response, 500, { error: "The list could not be saved." });
      return true;
    }
    respondJson(response, 200, { roots: fileRoots(sharedRoots(scopedState().dirs ?? [scopedState().dir], wanted)) });
    return true;
  }

  // THIS COMPUTER'S SHARED FOLDERS, FOR A DEVICE TO BROWSE (main/file-server.ts).
  // The roots are this computer's to say: its workspace's own directories plus
  // the ones its owner shared. A device names one back and a path inside it.
  // Browsing a computer's shared folders is the OWNER's business: a wall screen
  // reads the canvas, it does not walk a disk. The owner's pairing only.
  if (method === "GET" && (p === "/api/files/roots" || p === "/api/files/list" || p === "/api/files/raw")) {
    if (!ownerPairing) {
      respondJson(response, 401, { error: "Unauthorized — the owner's pairing is required." });
      return true;
    }
    const roots = sharedRoots(scopedState().dirs ?? [scopedState().dir], deps.sharedFolders?.() ?? []);
    if (p === "/api/files/roots") {
      respondJson(response, 200, { roots: fileRoots(roots) });
      return true;
    }
    const root = url.searchParams.get("root") ?? "";
    const rel = url.searchParams.get("path") ?? "";
    if (p === "/api/files/list") {
      const listing = listFolder(roots, root, rel);
      if (isRefusal(listing)) {
        const status = listing.error === "missing" ? 404 : listing.error === "not-dir" ? 409 : listing.error === "outside" ? 403 : 500;
        respondJson(response, status, listing);
        return true;
      }
      respondJson(response, 200, listing);
      return true;
    }
    const read = await readShared(roots, root, rel);
    if (response.destroyed) return true;
    if (isRefusal(read)) {
      const status = read.error === "missing" ? 404 : read.error === "not-file" ? 409 : read.error === "outside" ? 403 : read.error === "too-large" ? 413 : 500;
      respondJson(response, status, read);
      return true;
    }
    response.writeHead(200, {
      ...FILE_ANSWER_HEADERS,
      "content-type": read.mime,
      "content-length": read.bytes.length,
      "cache-control": "no-store",
      etag: `"${read.hash}"`,
      "accept-ranges": "none",
      "x-cookrew-file": encodeURIComponent(read.name)
    });
    response.end(read.bytes);
    return true;
  }

  // AN ARTIFACT, FOR THIS DEVICE TO DRAW ITSELF (main/artifact-view.ts). A note
  // travels as markdown; a file card as its bytes, piped from disk with its
  // sha256 as the ETag: a 304 when the device holds them, a 206 for the rest of
  // a fetch that was cut. Looking at what an agent made must not need the
  // screen streamed here.
  const artifactMatch = p.match(/^\/api\/artifact\/([^/]+)$/);
  if (method === "GET" && artifactMatch) {
    if (!canRead) {
      respondJson(response, 401, { error: "Unauthorized — pairing required." });
      return true;
    }
    const ref = artifactRef(scopedState(), decodeURIComponent(artifactMatch[1]));
    if (ref === null) {
      respondJson(response, 404, { error: "No such card." });
      return true;
    }
    if (ref.kind === "file") {
      // A device that takes the bytes as they come (?stream=1, or a Range) is
      // not capped: nothing stands in memory here (artifact-serve.ts). One that
      // reads the answer whole keeps the cap it was built against.
      const streamed = url.searchParams.get("stream") === "1" || request.headers.range !== undefined;
      if (!streamed && ref.size > ARTIFACT_MAX_BYTES) {
        respondJson(response, 200, tooLarge(ref.name));
        return true;
      }
      await serveArtifactFile(request, response, ref);
      return true;
    }
    respondJson(response, 200, ref);
    return true;
  }

  if (method === "GET" && p === "/api/workspace") {
    // Embed git per terminal (node.git) and per workspace dir (dirsGit) so
    // phone cards show branch/dirty without a round-trip (Fresco GitChip).
    // The bytes are kept with the canvas (canvas-json.ts): an unchanged one is not made again.
    // The bodies a light canvas left out (canvas-light.ts): the same canvas, so the same gate and scope.
    const bodies = url.searchParams.get(BODIES_PARAM);
    if (bodies !== null) {
      respondJson(response, 200, { bodies: noteBodies(scopedState(), bodies) });
      return true;
    }
    const git = ops.gitGlance ?? ops.gitInfo;
    // One that lays changes (canvas-changes.ts) is told when this document was, beside which it is.
    const seq = asksCanvasChanges(url.searchParams) ? canvasSeq(scopedState()) : undefined;
    const answer = asksCanvasTag(url.searchParams)
      ? taggedCanvasAnswer(scopedState(), git, asksLightCanvas(url.searchParams), seq)
      : canvasAnswer(scopedState(), git);
    respondJsonAnswer(response, await answer);
    return true;
  }
  // The main process reading its own event loop. Behind the /api GET gate
  // above like every other read; the payload is timings and counts, never a
  // token or a path.
  if (method === "GET" && p === "/api/health") {
    if (!deps.health) {
      respondJson(response, 503, { error: "health not wired" });
      return true;
    }
    // The compressor's own ledger rides along: how often a poll was answered
    // from the cache or with a 304 is the number behind the API tails.
    respondJson(response, 200, {
      ...deps.health(),
      compression: dynamicCompressionStats(),
      // The summary (status, source, providers, live) follows the same client
      // rule as the panel: an old client gets no route data at all, so it is
      // not left showing a gateway it cannot reason about.
      ...(deps.route && routeCapable(url.search) ? { route: deps.route.health() } : {})
    });
    return true;
  }
  // Where the main thread's time went, by function (loop-profile.ts): a few
  // seconds of its own CPU profile, summed. For this Mac alone, one at a time.
  if (method === "GET" && p === "/api/health/profile") {
    if (fromAnotherDevice(request)) {
      respondJson(response, 403, { error: "the profile is read on this Mac only" });
      return true;
    }
    try {
      const profile = await profileLoop(profileMsOf(url.searchParams.get("ms")));
      if (profile === null) respondJson(response, 409, { error: "a profile is already running" });
      else respondJson(response, 200, profile);
    } catch (error) {
      console.error("Loop profile failed:", error);
      respondJson(response, 503, { error: "this process cannot profile itself" });
    }
    return true;
  }
  // What holds the heap, by the function that allocated it (heap-sites.ts): a
  // sample of what is alive, from the first ask on. For this Mac alone.
  if (method === "GET" && p === "/api/health/heap") {
    if (fromAnotherDevice(request)) {
      respondJson(response, 403, { error: "the heap is read on this Mac only" });
      return true;
    }
    try {
      const sites = url.searchParams.get("stop") === "1" ? await stopHeapSites() : await heapSites();
      respondJson(response, 200, sites ?? { error: "no sampling was running" });
    } catch (error) {
      console.error("Heap sites failed:", error);
      respondJson(response, 503, { error: "this process cannot sample its own heap" });
    }
    return true;
  }
  // A Setup line: the same door the desktop's is. The start is a POST, so it needs
  // pairing, and main types only an allowlisted line at the Setup card's prompt.
  if (p === "/api/setup-line" && deps.setupLines) {
    if (method === "POST") {
      respondJson(response, 200, await deps.setupLines.start(await readJson<unknown>(request)));
      return true;
    }
    if (method === "GET") {
      const terminalId = url.searchParams.get("terminal") ?? "";
      const runId = url.searchParams.get("run");
      respondJson(response, 200, runId === null ? deps.setupLines.current(terminalId) : await deps.setupLines.now(terminalId, runId));
      return true;
    }
  }
  // THE ROUTE. One fleet-wide read for the panel, one write for the owner's
  // default, one read and one write per card. The blanket gates above cover
  // them: GETs need `canRead`, the PUTs need pairing.
  const routeAction =
    method === "GET" && p === "/api/route" ? "read" :
    method === "PUT" && p === "/api/route/default" ? "default" :
    method === "PUT" && p === "/api/route/shared-mcp" ? "shared-mcp" : null;
  if (routeAction && deps.route) {
    await handleRouteHttp(request, response, deps.route, routeAction, ownerPairingNow, !!deps.pairingToken, url.search);
    return true;
  }
  const routeMatch = p.match(/^\/api\/terminal\/([^/]+)\/route$/);
  if (routeMatch && deps.route && (method === "GET" || method === "PUT")) {
    const terminalId = decodeURIComponent(routeMatch[1]);
    if (method === "GET") {
      respondJson(response, 200, deps.route.cardState(terminalId));
      return true;
    }
    const body = await readJson<{ route?: unknown }>(request);
    if (typeof body.route !== "string" || !ROUTE_ID_RE.test(body.route)) {
      respondJson(response, 400, { ok: false, reason: "route must be 'direct' or a model id" });
      return true;
    }
    const result = await deps.route.setCardRoute(terminalId, body.route);
    respondJson(response, "error" in result ? 404 : 200, result);
    return true;
  }
  if (method === "GET" && p === "/api/presets") {
    respondJson(response, 200, deps.presetList?.() ?? presets);
    return true;
  }
  if (method === "GET" && p === "/api/activity") {
    respondJson(response, 200, turns.list().map(activityOnWire));
    return true;
  }
  // ⋯ → Phone app from the web companion: the owner, a sealed line, the step-up (phone-invite.ts).
  if (
    await handlePhoneInviteRoute({
      request,
      response,
      method,
      path: p,
      owner: ownerPairing,
      sealed: () => sealedTransport(request),
    })
  ) {
    return true;
  }
  if (
    deps.board &&
    (await handleWatchRoutes({
      request,
      response,
      url,
      method,
      path: p,
      owner: ownerPairing,
      cleared: hasPairing,
      who: () => ops?.useSources?.whoIs(presentedToken(request, url)) ?? null,
      sealed: () => sealedTransport(request),
      here: fromOwnerDoor(request),
      board: async (wide?: boolean) => {
        const board = deps.board as BoardSources;
        await probeWarmed(board);
        return buildBoard(board, boardWindowMs(wide ? "7d" : null));
      },
      activities: () => turns.list(),
      checkpoint: (terminalId) => cardCheckpoint(terminalId, deps.stream, deps.latestCheckpoint),
      active: (() => {
        let closed: Set<string> | null = null;
        return (agentId: string): boolean => {
          closed ??= new Set(deps.agents.list().filter((entry) => !entry.active).map((entry) => entry.id));
          return !closed.has(agentId);
        };
      })(),
    }))
  ) {
    return true;
  }
  // THE DIALS. One fleet-wide read for every card's tag, one per-card read for
  // the zoomed rail, one write to turn a knob. The blanket gates above already
  // cover these: the GETs need `canRead`, the POST needs pairing.
  if (method === "GET" && p === "/api/tuning" && deps.tuning) {
    respondJson(response, 200, deps.tuning.fleet());
    return true;
  }
  const tuningMatch = p.match(/^\/api\/terminal\/([^/]+)\/tuning$/);
  if (tuningMatch && method === "GET" && deps.tuning) {
    respondJson(response, 200, deps.tuning.state(tuningMatch[1]));
    return true;
  }
  // THE SEALED SLOTS — owner token only, GET included: the read-only wall
  // token must not even learn the names. The write gate above already
  // refused a read-only PUT/DELETE; this refuses its GET too.
  // The answer contains LAN candidates. Only an authenticated v2 seal inner
  // request may reach the RTC host, including on loopback; the pairing gate
  // above remains required. A relay marker or caller-supplied header alone is
  // not proof of the terminus's per-process seal proof.
  if (method === "POST" && p === "/api/rtc/offer" && deps.rtc) {
    if (!ownerPairing || !sealedV2Of(request)) {
      deps.rtc.refused?.(ownerPairing ? "not sealed" : "no key");
      respondJson(response, 403, { error: "sealed session required" });
      return true;
    }
    // The stage (shared/rtc-offer-body.ts): `stun: true` is the first stage
    // off the LAN (the public address by the trusted node's STUN, nothing
    // allocated); `turn: true` the second, and only then may the answer hold
    // a TURN allocation at this Mac's relay node.
    const offer = readRtcOfferBody(await readJson<unknown>(request));
    if (offer === null) {
      deps.rtc.refused?.("no offer");
      respondJson(response, 400, { error: "sdp is required" });
      return true;
    }
    const body = offer;
    try {
      const sdp = await deps.rtc.answer(body.sdp, { turn: body.turn, stun: body.stun === true });
      if (sdp === null) {
        respondJson(response, 503, { error: "no direct link offered" });
        return true;
      }
      // `bind` ties the answer's fingerprint and the offer's, as received, to
      // this Mac's device key. Additive: a console that does not read it still
      // finds `sdp`, and one that does refuses an answer that has none.
      const bind = await bindRtcAnswer(deps.rtc, body.sdp, sdp);
      respondJson(response, 200, bind === null ? { sdp } : { sdp, bind });
    } catch {
      respondJson(response, 400, { error: "offer not accepted" });
    }
    return true;
  }
  // THE DEVICE'S OWN HALF OF THE RECORD OF DIRECT LINES (rtc-links-log.ts): the offer's
  // gate, and a body of known words and counts or none.
  if (method === "POST" && p === "/api/rtc/report" && deps.rtc?.reported) {
    if (!ownerPairing || !sealedV2Of(request)) {
      respondJson(response, 403, { error: "sealed session required" });
      return true;
    }
    const steps = readRtcReport(await readJson<unknown>(request, RTC_REPORT_BYTES_MAX).catch(() => null));
    if (steps === null) {
      respondJson(response, 400, { error: "that was not a report" });
      return true;
    }
    deps.rtc.reported(steps);
    respondJson(response, 204, {});
    return true;
  }
  // THE BROWSER CARD'S SOCKET OVER PLAIN HTTP (socket-bridge.ts): down as an
  // event stream, up as POSTs — the two things the relay carries.
  if (deps.socketBridge && p === SOCKET_BRIDGE_PATH && method === "GET") {
    // A card's layout stream is its text: never on the plain relay line (layout/layout-route.ts).
    const plainLine = cameOverRelayLine(request);
    const resuming = url.searchParams.get("resume");
    if (resuming !== null) {
      const after = Number(url.searchParams.get("after") ?? 0);
      if (!Number.isInteger(after) || after < 0 || !deps.socketBridge.resume(resuming, after, response, presentedToken(request, url), plainLine))
        respondJson(response, 404, { error: "no such bridged socket" });
      return true;
    }
    const target = url.searchParams.get("path") ?? "";
    if (layoutLineRefused(target, plainLine)) {
      respondJson(response, 403, { error: "the layout stream travels sealed or direct only" });
      return true;
    }
    const v = Number(url.searchParams.get("v") ?? 1);
    if (!deps.socketBridge.open(target, response, presentedToken(request, url), { v, plainLine, direct: sealedDirectOf(request) }))
      respondJson(response, bridgeablePath(target) ? 503 : 400, { error: "that socket cannot be bridged now" });
    return true;
  }
  const bridgePost = p.match(/^\/api\/socket-bridge\/([0-9a-f-]{36})$/);
  if (deps.socketBridge && bridgePost && method === "POST") {
    const body = await readJson<{ m?: unknown; s?: unknown; a?: unknown; v?: unknown; end?: unknown }>(request);
    const messages = Array.isArray(body.m) ? body.m : [];
    const start = Number.isInteger(body.s) && (body.s as number) > 0 ? (body.s as number) : undefined;
    const painted = Number.isInteger(body.a) && (body.a as number) >= 0 ? (body.a as number) : undefined;
    // The newest H.264 chunk the phone has (cast-video.ts), apart from the input queue.
    const decoded = Number.isInteger(body.v) && (body.v as number) > 0 && (body.v as number) < Number.MAX_SAFE_INTEGER ? (body.v as number) : undefined;
    const leaving = body.end === true;
    if (
      (messages.length === 0 && painted === undefined && decoded === undefined && !leaving) ||
      messages.length > SOCKET_BRIDGE_POST_MESSAGES ||
      !messages.every((m): m is string => typeof m === "string" && m.length <= SOCKET_BRIDGE_MESSAGE_MAX)
    ) {
      respondJson(response, 400, { error: "m must be a short list of strings" });
      return true;
    }
    // The layout stream's input is its text too: never taken from the plain relay line (socket-bridge.ts · post).
    if (!deps.socketBridge.post(bridgePost[1], { m: messages, s: start, a: painted, v: decoded, end: leaving }, presentedToken(request, url), cameOverRelayLine(request))) {
      respondJson(response, 404, { error: "no such bridged socket" });
      return true;
    }
    response.writeHead(204).end();
    return true;
  }
  const secretMatch = p.match(/^\/api\/secrets(?:\/([^/]+))?$/);
  // One store behind every door; what differs is who a seal or a delete is told as made by.
  const secrets = ownerWindow && deps.secretsHere ? deps.secretsHere : deps.secrets;
  if (secretMatch && secrets) {
    // No pairing token configured means no owner to answer to: refused, not open.
    if (!deps.pairingToken) {
      respondJson(response, 403, { error: "secrets need a paired companion" });
      return true;
    }
    if (!hasPairing) {
      respondJson(response, 401, { error: "Unauthorized — secrets are the owner's." });
      return true;
    }
    let name: string | null;
    try {
      name = secretMatch[1] === undefined ? null : decodeURIComponent(secretMatch[1]);
    } catch {
      respondJson(response, 400, { error: "not a secret name" });
      return true;
    }
    if (method === "GET" && name === null) {
      respondJson(response, 200, secrets.list());
      return true;
    }
    if (name !== null && !isSecretName(name)) {
      respondJson(response, 400, { error: SECRET_NAME_RULE });
      return true;
    }
    if (method === "PUT" && name !== null) {
      // THE VALUE CROSSES THE NETWORK HERE, once: over TLS, through the relay
      // (TLS hop by hop), or from this Mac itself — see sealedTransport. A
      // cleartext LAN PUT would hand the value to the Wi-Fi.
      if (!sealedTransport(request)) {
        respondJson(response, 403, { error: "seal from the desktop or over TLS" });
        return true;
      }
      const body = await readJson<{ value?: unknown; served?: unknown }>(request);
      if (typeof body.value !== "string" || body.value.length === 0) {
        respondJson(response, 400, { error: SECRET_NEEDS_VALUE });
        return true;
      }
      respondJson(response, 200, secrets.put(name, body.value, { served: body.served === true }));
      return true;
    }
    if (method === "DELETE" && name !== null) {
      respondJson(response, 200, { removed: secrets.remove(name) });
      return true;
    }
  }
  const tuneMatch = p.match(/^\/api\/terminal\/([^/]+)\/tune$/);
  if (tuneMatch && method === "POST" && deps.tuning) {
    const body = await readJson<{ knob?: string; value?: string }>(request);
    if (typeof body.knob !== "string" || typeof body.value !== "string") {
      respondJson(response, 400, { ok: false, reason: "knob and value are required" });
      return true;
    }
    // Every validation that matters lives in applyTuning — the knob name and
    // the value both end up inside a line typed into a live pane, and a second
    // copy of those checks here is a second thing to keep in step.
    respondJson(response, 200, deps.tuning.turn(tuneMatch[1], body.knob, body.value));
    return true;
  }
  // The phone's BLACK BOX (phone-beacon.ts): self-reported page vitals,
  // appended to a file because no Apple inspection channel works against
  // iOS 26.6 and the kernel autopsy gives a weight with no allocator. The
  // last line before a crash is the only profile of the dying page anyone
  // can take. Bounded body, fire-and-forget append, never throws.
  if (method === "POST" && p === "/api/beacon") {
    void readJson(request, 16 * 1024)
      .then((body) => {
        const line = `${new Date().toISOString()} ${JSON.stringify(body)}\n`;
        void appendPhoneBeacon(line);
        // A render crash on a phone (crash-report.ts): said in the dev log
        // too, where the desktop's own crashes already land.
        const report = body as { crash?: unknown; message?: unknown; component?: unknown };
        if (report && report.crash === true && typeof report.message === "string") {
          const where = typeof report.component === "string" ? report.component.split("\n").slice(0, 4).join(" ") : "";
          console.error(`[companion] render crash: ${report.message.slice(0, 300)} — ${where.slice(0, 400)}`);
        }
      })
      .catch(() => undefined);
    respondJson(response, 204, {});
    return true;
  }
  // Activity Board: the cross-workspace, task-first view. Strictly ADDITIVE —
  // /api/activity above still serves the canvas cards byte-for-byte.
  if (method === "GET" && p === "/api/board") {
    // The board turned "know a terminalId to fetch one agent" into "one GET
    // returns every workspace's task text" — a real exposure upgrade on an
    // 0.0.0.0 listener, so this read is gated even though other GETs are not.
    // EventSource cannot set headers, hence ?token= is accepted too.
    if (deps.pairingToken && !canRead) {
      respondJson(response, 401, {
        error: "Unauthorized — the board requires a pairing or read-only token.",
      });
      return true;
    }
    if (!deps.board) {
      respondJson(response, 503, { error: "board index not wired" });
      return true;
    }
    // The probe samples off the main thread now, so the first read after it
    // parked would otherwise paint the map from before the park. Wait for
    // the pass it just kicked — bounded, so a slow backend costs a moment,
    // never the request.
    await probeWarmed(deps.board);
    respondJson(
      response,
      200,
      buildBoard(deps.board, boardWindowMs(url.searchParams.get("window"))),
    );
    return true;
  }

  if (method === "GET" && p === "/api/workspaces") {
    respondJson(response, 200, ops.listWorkspaces());
    return true;
  }
  // The screen wall's pictures. Read when the wall opens, never streamed:
  // each is a JPEG of a whole canvas, and a phone looks at them for seconds.
  if (method === "GET" && p === "/api/workspaces/shots") {
    if (!deps.workspaceShots) {
      respondJson(response, 503, { error: "workspace shots not wired" });
      return true;
    }
    respondJson(response, 200, deps.workspaceShots());
    return true;
  }
  // Terminals from an earlier macOS login: the phone says so too (TerminalSessionNotice).
  if (method === "GET" && p === "/api/terminal-session") {
    if (!deps.terminalSession) {
      respondJson(response, 503, { error: "terminal session not wired" });
      return true;
    }
    respondJson(response, 200, await deps.terminalSession());
    return true;
  }
  if (method === "POST" && p === "/api/terminal-session/restart") {
    if (!ownerPairing) return respondJson(response, 403, { error: "owner-only" }), true;
    if (!deps.terminalRestart) {
      respondJson(response, 503, { error: "terminal session not wired" });
      return true;
    }
    respondJson(response, 200, await deps.terminalRestart());
    return true;
  }
  // The board's search in agents' turns (turn-search.ts): the owner's devices read what agents said.
  if (method === "GET" && p === "/api/turns/search") {
    if (!ownerPairing) return respondJson(response, 403, { error: "owner-only" }), true;
    if (!deps.searchTurns) {
      respondJson(response, 503, { error: "turn search not wired" });
      return true;
    }
    const asked = Number(url.searchParams.get("limit"));
    const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, 200) : 50;
    respondJson(response, 200, { turns: await deps.searchTurns(url.searchParams.get("q") ?? "", limit) });
    return true;
  }
  if (method === "POST" && p === "/api/workspaces") {
    const body = await readJson<{ name?: string; dir?: string; team?: string }>(
      request,
    );
    // Refused in the check's own sentence (workspace-door.ts); the phone shows it.
    await respondRefusable(response, async () =>
      placed(
        await ops.createWorkspace(body.name ?? "workspace", body.dir ?? "", body.team, {
          stay: stays(),
        }),
      ),
    );
    return true;
  }
  if (method === "POST" && p === "/api/workspaces/check") {
    const body = await readJson<{ name?: string; dir?: string }>(request);
    respondJson(
      response,
      200,
      ops.checkWorkspace(body.name ?? "", body.dir ?? ""),
    );
    return true;
  }
  if (method === "POST" && p === "/api/workspaces/switch") {
    const body = await readJson<{ id?: string }>(request);
    const id = body.id ?? "";
    // One workspace held at a time (the flag off): focus is all there is. And the window at
    // this machine moves the machine's focus whatever the flag: it is the screen the others follow.
    if (!store.isMultiInstance || ownerWindow) {
      await respondRefusable(response, () => {
        ops.switchWorkspace(id);
        return ops.listWorkspaces();
      });
      return true;
    }
    const list = ops.listWorkspaces();
    if (!list.workspaces.some((w) => w.id === id)) {
      respondJson(response, 404, { error: `Workspace '${id}' not found` });
      return true;
    }
    // Nothing moves here. The answer gives the phone its seat, and the phone
    // carries it from now on: the desktop never hears about this.
    respondJson(response, 200, { ...list, activeId: id, seat: id });
    return true;
  }
  if (method === "POST" && p === "/api/workspaces/rename") {
    const body = await readJson<{ id?: string; name?: string }>(request);
    await respondRefusable(response, () =>
      ops.renameWorkspace(body.id ?? "", body.name ?? ""),
    );
    return true;
  }
  if (method === "POST" && p === "/api/workspaces/icon") {
    const body = await readJson<{ id?: string; icon?: unknown }>(request);
    await respondRefusable(response, () =>
      ops.setWorkspaceIcon(body.id ?? "", body.icon),
    );
    return true;
  }
  if (method === "POST" && p === "/api/workspaces/brief") {
    const body = await readJson<{ id?: string; brief?: unknown }>(request);
    try {
      respondJson(
        response,
        200,
        ops.setWorkspaceBrief(body.id ?? "", body.brief),
      );
    } catch (error) {
      respondJson(response, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }
  // Workspace v2: remove + directory management + git (mobile = text input).
  const wsMatch = p.match(/^\/api\/workspaces\/([^/]+)$/);
  if (wsMatch && method === "DELETE") {
    const worktree = url.searchParams.get("worktree") === "1";
    await respondRefusable(response, () =>
      ops.removeWorkspace(wsMatch[1], { worktree }),
    );
    return true;
  }
  const wsPlanMatch = p.match(/^\/api\/workspaces\/([^/]+)\/plan$/);
  if (wsPlanMatch && method === "GET") {
    await respondRefusable(response, () =>
      ops.workspaceRemovePlan(wsPlanMatch[1]),
    );
    return true;
  }
  const wsDirMatch = p.match(/^\/api\/workspaces\/([^/]+)\/dirs$/);
  if (wsDirMatch && (method === "POST" || method === "DELETE")) {
    const body = await readJson<{ path?: string }>(request);
    try {
      const list =
        method === "POST"
          ? ops.addWorkspaceDir(wsDirMatch[1], body.path ?? "")
          : ops.removeWorkspaceDir(wsDirMatch[1], body.path ?? "");
      respondJson(response, 200, list);
    } catch (error) {
      respondJson(response, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }
  const wsPrimaryMatch = p.match(/^\/api\/workspaces\/([^/]+)\/primary$/);
  if (wsPrimaryMatch && method === "POST") {
    const body = await readJson<{ path?: string }>(request);
    try {
      respondJson(
        response,
        200,
        ops.setPrimaryDir(wsPrimaryMatch[1], body.path ?? ""),
      );
    } catch (error) {
      respondJson(response, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }
  if (method === "GET" && p === "/api/git") {
    const dir = url.searchParams.get("dir") ?? "";
    // A folder on another computer is never looked at: on Windows the look itself is a call to that host
    // (prompt-images.ts · namesAnotherComputer). A reader's token is enough to ask this.
    if (namesAnotherComputer(dir)) {
      respondJson(response, 400, { error: "No such folder" });
      return true;
    }
    respondJson(response, 200, await ops.gitInfo(dir));
    return true;
  }

  // ---- importing a served team, from the phone ----
  // Six verbs, one shape: POST with a JSON body, the link in it. Positions and
  // payment receipts are validated to their shape here; everything about the
  // door — the sign-in, the 402, the placement — is the same code the desktop
  // sheet drives, and it runs at the desktop. That includes WHICH WALK: the
  // gate verb is serveOps.gate, whose listed/unlisted decision (gateDoorFor)
  // enters a listed team as the account and an unlisted door with the key, so
  // the phone cannot be seated as a different person than the desktop.
  if (method === "POST" && p.startsWith("/api/serve/")) {
    const verb = p.slice("/api/serve/".length);
    if (!["inspect", "browse", "gate", "checkout", "settle", "import"].includes(verb)) {
      return false;
    }
    if (!deps.serve) {
      respondJson(response, 503, { ok: false, reason: "not-wired" });
      return true;
    }
    const body = await readJson<{
      link?: unknown;
      position?: unknown;
      paid?: unknown;
      rail?: unknown;
      session?: unknown;
      intent?: unknown;
      shown?: unknown;
    }>(request);
    if (typeof body.link !== "string" || body.link.length === 0 || body.link.length > 2048) {
      respondJson(response, 400, { ok: false, reason: "bad-address" });
      return true;
    }
    const link = body.link;
    const position = servePosition(body.position);
    const paid = servePaid(body.paid);
    const rail = body.rail === "x402" || body.rail === "stripe" ? body.rail : null;
    const session = typeof body.session === "string" ? body.session : undefined;
    let answer: unknown;
    if (verb === "inspect") answer = await deps.serve.inspect(link);
    else if (verb === "browse") answer = await deps.serve.browse(link);
    // BUY is the exact word or it is not said: an import is never quietly a purchase.
    else if (verb === "gate") answer = await deps.serve.gate(link, body.intent === "buy" ? "buy" : undefined);
    else if (verb === "checkout") answer = await deps.serve.checkout(link);
    else if (verb === "settle") {
      if (rail === null) {
        respondJson(response, 400, { ok: false, reason: "bad-rail" });
        return true;
      }
      // What the phone displayed for the wallet rail: bounded text, or not said.
      const shown =
        typeof body.shown === "string" && body.shown.length <= 512 ? body.shown : undefined;
      answer = await deps.serve.settle(link, rail, session, shown);
    } else answer = await deps.serve.import(link, position, paid);
    respondJson(response, 200, answer);
    return true;
  }

  if (method === "POST" && p === "/api/nodes") {
    const node = await readJson<CanvasNode>(request, CANVAS_WRITE_MAX);
    respondJson(response, 200, ops.addNode(node));
    return true;
  }
  // A rename from the phone's bar: the desktop's own path, its refusal (a
  // clash, an empty name) a 400 in the same words.
  const renameMatch = p.match(/^\/api\/nodes\/([^/]+)\/rename$/);
  if (renameMatch && method === "POST") {
    const body = await readJson<{ name?: unknown } | null>(request);
    const name = body !== null && typeof body === "object" ? body.name : undefined;
    const outcome = ops.renameNode(renameMatch[1], name);
    respondJson(response, outcome.ok ? 200 : 400, outcome);
    return true;
  }
  const nodeMatch = p.match(/^\/api\/nodes\/([^/]+)$/);
  if (nodeMatch && method === "POST") {
    const patch = await readJson<Partial<CanvasNode>>(request, CANVAS_WRITE_MAX);
    respondJson(response, 200, ops.updateNode(nodeMatch[1], patch));
    return true;
  }
  if (nodeMatch && method === "DELETE") {
    // 200 either way: a survivor keeps its card, and the event stream says why.
    respondJson(response, 200, await ops.removeNode(nodeMatch[1]));
    return true;
  }

  if (method === "POST" && p === "/api/connections") {
    const body = await readJson<{ a?: string; b?: string }>(request);
    // connectAcross VALIDATES both ids (this endpoint is unauthenticated and
    // defaulted missing fields to "", persisting an edge between two nodes
    // that do not exist).
    respondJson(response, 200, store.connectAcross(body.a ?? "", body.b ?? ""));
    return true;
  }
  // Two agents swap places in a workspace's crew (store.ts · swapCrew): the arrangement lives on
  // the machine, so the desktop, the console and a phone show one (owner, 2026-12-05).
  const swapMatch = p.match(/^\/api\/workspaces\/([^/]+)\/crew-swap$/);
  if (swapMatch && method === "POST") {
    const body = await readJson<{ a?: unknown; b?: unknown } | null>(request);
    const a = typeof body?.a === "string" ? body.a : "";
    const b = typeof body?.b === "string" ? body.b : "";
    const slots = store.swapCrew(decodeURIComponent(swapMatch[1]), a, b);
    if (slots === null) {
      respondJson(response, 400, { error: "Both must be agents of that workspace." });
    } else {
      respondJson(response, 200, { slots });
    }
    return true;
  }
  const connMatch = p.match(/^\/api\/connections\/([^/]+)$/);
  if (connMatch && method === "DELETE") {
    store.disconnect(connMatch[1]);
    respondJson(response, 200, { ok: true });
    return true;
  }

  if (method === "POST" && p === "/api/terminals") {
    const opts = await readJson<{
      name: string;
      preset: string;
      position?: { x: number; y: number };
      orch?: boolean;
      roleName?: string;
      prompt?: string;
      autoName?: boolean;
      tune?: unknown;
    }>(request, CANVAS_WRITE_MAX);
    try {
      respondJson(response, 200, ops.createTerminal(opts));
    } catch (error) {
      respondJson(response, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }

  // Team fork / save + roles (contract in note team-fork-roles-spec-v1).
  if (method === "POST" && p === "/api/team/fork") {
    const body = await readJson<{ spec?: TeamForkSpec }>(request);
    try {
      if (!body.spec) throw new Error("Missing spec");
      respondJson(response, 200, placed(await ops.teamFork(body.spec, { stay: stays() })));
    } catch (error) {
      respondJson(response, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }
  if (method === "POST" && p === "/api/team/save") {
    const body = await readJson<{ name?: string; nodeIds?: string[] }>(request);
    try {
      if (body.nodeIds !== undefined && !Array.isArray(body.nodeIds)) {
        throw new Error("nodeIds must be an array when present");
      }
      respondJson(response, 200, ops.teamSave(body.name, body.nodeIds));
    } catch (error) {
      respondJson(response, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }
  // A saved template imported as a session: one workspace, one
  // orch terminal. The same act for every door.
  if (method === "POST" && p === "/api/templates/import") {
    if (!ops.templateImport) {
      respondJson(response, 501, { error: "This machine imports no template here" });
      return true;
    }
    const body = await readJson<{ team?: unknown; position?: unknown }>(request);
    const importing = ops.templateImport;
    await respondRefusable(response, () => importing(typeof body.team === "string" ? body.team : "", servePosition(body.position)));
    return true;
  }
  // The teams this machine serves and who is on them: the owner's, on every door of the owner's.
  if (method === "GET" && (p === "/api/serving" || p === "/api/serving/sessions")) {
    if (!ownerPairing) return respondJson(response, 403, { error: "owner-only" }), true;
    respondJson(response, 200, (p === "/api/serving" ? ops.servingList?.() : ops.servingSessions?.()) ?? []);
    return true;
  }
  // SELECT-mode clipboard (copy/cut → paste), phone parity with the bar.
  if (method === "POST" && p === "/api/team/clip") {
    const body = await readJson<{
      nodeIds?: string[];
      cut?: boolean;
      worktree?: { name?: string };
    }>(request);
    try {
      if (!Array.isArray(body.nodeIds)) throw new Error("Missing nodeIds");
      const worktree =
        body.worktree && typeof body.worktree.name === "string"
          ? { name: body.worktree.name }
          : undefined;
      respondJson(response, 200, ops.teamClipSet(body.nodeIds, body.cut === true, worktree));
    } catch (error) {
      respondJson(response, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }
  if (method === "GET" && p === "/api/team/clip") {
    respondJson(response, 200, ops.teamClipGet());
    return true;
  }
  if (method === "POST" && p === "/api/team/paste") {
    try {
      respondJson(response, 200, await ops.teamPaste());
    } catch (error) {
      respondJson(response, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }
  if (method === "GET" && p === "/api/teams") {
    respondJson(response, 200, ops.teamList());
    return true;
  }
  if (method === "GET" && p === "/api/roles") {
    respondJson(response, 200, ops.roleList());
    return true;
  }
  if (method === "POST" && p === "/api/role/save") {
    const body = await readJson<{
      nodeId?: string;
      name?: string;
      rolePrompt?: string;
    }>(request);
    try {
      if (!body.nodeId || !body.name || !body.rolePrompt) {
        throw new Error("Missing nodeId/name/rolePrompt");
      }
      respondJson(
        response,
        200,
        ops.roleSave({
          nodeId: body.nodeId,
          name: body.name,
          rolePrompt: body.rolePrompt,
        }),
      );
    } catch (error) {
      respondJson(response, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }
  if (method === "POST" && p === "/api/role/delete") {
    const body = await readJson<{ name?: string }>(request);
    respondJson(response, 200, { deleted: ops.roleDelete(body.name ?? "") });
    return true;
  }
  // Saved roles v2: the same verbs as the owner link's role:* (index.ts).
  const roleVerb = method === "POST" ? /^\/api\/role\/(show|distill|save-draft|give|take-back)$/.exec(p) : null;
  if (roleVerb && ops.roles) {
    const roleOps = ops.roles;
    const body = await readJson<{ role?: string; terminalId?: string; draft?: unknown }>(request);
    try {
      const verb = roleVerb[1];
      const answer =
        verb === "show" ? roleOps.show(body.role ?? "")
        : verb === "distill" ? await roleOps.distill(body.terminalId ?? "")
        : verb === "save-draft" ? roleOps.saveDraft(body.draft)
        : verb === "give" ? await roleOps.give(body.role ?? "", body.terminalId ?? "")
        : { taken: roleOps.takeBack(body.terminalId ?? "") };
      respondJson(response, 200, answer);
    } catch (error) {
      respondJson(response, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }

  if (method === "POST" && p === "/api/attachments") {
    // TWO shapes, and the raw one is the fast path.
    //
    // Base64-in-JSON cost 33% more bytes over a link where bytes are the
    // scarce thing, and cost the MAIN process a 27 MB string concat plus a
    // JSON.parse of it — the app froze for the length of every upload. Raw
    // bytes with the name in the query have neither problem.
    //
    // The JSON shape stays for a phone still running a cached older bundle;
    // dropping it would break uploads until every device reloaded.
    const json = (request.headers["content-type"] ?? "").includes(
      "application/json",
    );
    try {
      const name = json ? undefined : url.searchParams.get("name");
      const data = json
        ? null
        : await readBytes(request, ATTACH_RAW_LIMIT);
      const body = json
        ? await readJson<{ name?: string; data?: string }>(
            request,
            ATTACH_BODY_LIMIT,
          )
        : null;
      const bytes =
        data ??
        (typeof body?.data === "string" && body.data.length > 0
          ? Buffer.from(body.data, "base64")
          : null);
      if (!bytes || bytes.length === 0) {
        respondJson(response, 400, { error: "Missing data" });
        return true;
      }
      respondJson(response, 200, {
        path: deps.saveAttachment(name || body?.name || "file", bytes),
      });
    } catch (error) {
      respondJson(response, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }

  // A FILE ARTIFACT, FROM THIS DEVICE (file-artifacts.ts): raw bytes, the name
  // in the query, as an attachment goes up — the same cap, the same C1 gate
  // above (a write: pairing scope only). Kept in the workspace this request
  // answers for (a slug, a seat), never in another.
  if (method === "POST" && p === "/api/artifacts/file") {
    if (!deps.addFileArtifact) {
      respondJson(response, 404, { error: "This Mac keeps no file artifacts." });
      return true;
    }
    try {
      const name = (url.searchParams.get("name") ?? "").trim();
      if (name === "") {
        respondJson(response, 400, { error: "Missing name" });
        return true;
      }
      const bytes = await readBytes(request, ATTACH_RAW_LIMIT);
      if (bytes.length === 0) {
        respondJson(response, 400, { error: "Missing data" });
        return true;
      }
      respondJson(response, 200, await deps.addFileArtifact(scope, name, bytes));
    } catch (error) {
      respondJson(response, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }

  // A FILE ARTIFACT TO ANOTHER MACHINE OF THE ACCOUNT (ftp/ftp-door.ts): the
  // machines it could go to, and the send itself — a write, so pairing scope
  // only (the C1 gate above). The bytes go from this Mac, sealed; never
  // through the device that asked.
  if (p === "/api/ftp/machines" && method === "GET" && deps.ftpMachines) {
    if (!canRead) {
      respondJson(response, 401, { error: "Unauthorized — pairing required." });
      return true;
    }
    try {
      respondJson(response, 200, { machines: await deps.ftpMachines() });
    } catch (error) {
      respondJson(response, 503, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }
  if (p === "/api/ftp/send" && method === "POST" && deps.ftpSend) {
    const body = (await readJson<{ card?: unknown; machine?: unknown }>(request).catch(() => null)) ?? {};
    if (typeof body.card !== "string" || typeof body.machine !== "string") {
      respondJson(response, 400, { error: "A card and a machine, please." });
      return true;
    }
    try {
      respondJson(response, 200, { said: await deps.ftpSend(body.card, body.machine) });
    } catch (error) {
      respondJson(response, 502, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  // A PROMPT'S PICTURES (prompt-image.ts), one at a time, as a view scrolls
  // to them. Below the GET gate like every read; the reader itself keeps a
  // path inside the attach store and an image block inside the card's own
  // session files.
  const imageMatch = p.match(/^\/api\/terminal\/([^/]+)\/image$/);
  if (method === "GET" && (p === "/api/image" || imageMatch)) {
    const q = url.searchParams;
    const ref: ImageRef | null = imageMatch
      ? /^[A-Za-z0-9-]{1,64}$/.test(q.get("uuid") ?? "") && /^\d{1,4}$/.test(q.get("i") ?? "") && q.get("file")
        ? { terminalId: decodeURIComponent(imageMatch[1]), file: q.get("file") as string, uuid: q.get("uuid") as string, i: Number(q.get("i")) }
        : null
      : isAbsolute(q.get("path") ?? "")
        ? { path: q.get("path") as string }
        : null;
    // The owner's own window is the owner at the owner's machine: any image file a prompt
    // names, as its channel read (prompt-image.ts). Every other device stays inside the attach store.
    const image = ref && deps.promptImage ? await deps.promptImage.read(ref, { trusted: ownerWindow }) : null;
    if (!image) {
      respondJson(response, 404, { error: "No such picture" });
      return true;
    }
    // As a row shows it, when asked (small-picture.ts): only once the caller was let read the whole.
    const side = Number(q.get("side") ?? "");
    const sent = (side > 0 ? await deps.smallPictures?.small(image, side) : null) ?? image;
    const bytes = Buffer.from(sent.bytes.buffer, sent.bytes.byteOffset, sent.bytes.length);
    const headers = {
      "content-type": sent.mime,
      // A picture at an address never changes: a pasted image is part of an
      // append-only record, an attachment is never overwritten (attachments.ts).
      // The whole one sent for a small one is asked for again: the small may be made by then.
      "cache-control": side > 0 && sent === image ? "private, no-cache" : "private, max-age=86400",
      "x-content-type-options": "nosniff",
    };
    sendTagged(response, headers, bytes, undefined, contentTag(bytes), validatorOf(request));
    return true;
  }

  // ---- ONE STREAM (T2) ----
  //
  // THE NEW ROUTES, beside the old ones rather than instead of them:
  // /stream/open (T2.5 — the rail's first page, the tail and the backwards
  // cursor in ONE read), /stream/index (the rail, paged), /stream (a window
  // of blocks by identity), /stream/live (the open tail over SSE) and PUT
  // /stream/marks (the only write). They sit below the auth gates above and
  // are covered by them — the GET gate reaches every new leaf by path, so
  // adding one never adds a hole — the C1 pairing gate covers the PUT,
  // because a second, differently-worded gate is how one ends up weaker.
  if (await handleStreamRoutes(request, response, url, deps)) return true;
  // The trace and latest adapters use that same reader, falling through to
  // the original routes when there is no local file stream or the flag is
  // off. The turns route below shares its reader with exact reply marks.
  if (await handleStreamAdapters(request, response, url, deps)) return true;

  const traceIndexMatch = p.match(/^\/api\/terminal\/([^/]+)\/trace\/index$/);
  if (traceIndexMatch && method === "GET") {
    const raw = url.searchParams.get("afterIndex");
    const parsed = raw === null ? undefined : Number(raw);
    respondJson(
      response,
      200,
      await deps.traces.index(traceIndexMatch[1], {
        afterIndex: parsed !== undefined && Number.isFinite(parsed) ? parsed : undefined,
      }),
    );
    return true;
  }

  // Boundary markers for the rail: ◆ compact (in-file) + ⇥ clear (lineage).
  const traceMarkersMatch = p.match(/^\/api\/terminal\/([^/]+)\/trace\/markers$/);
  if (traceMarkersMatch && method === "GET") {
    respondJson(response, 200, await deps.traces.boundaryMarkers(traceMarkersMatch[1]));
    return true;
  }

  const traceMatch = p.match(/^\/api\/terminal\/([^/]+)\/trace$/);
  if (traceMatch && method === "GET") {
    const num = (key: string): number | undefined => {
      const raw = url.searchParams.get(key);
      const parsed = raw === null ? NaN : Number(raw);
      return Number.isFinite(parsed) ? parsed : undefined;
    };
    respondJson(
      response,
      200,
      await deps.traces.page(traceMatch[1], {
        beforeIndex: num("beforeIndex"),
        afterIndex: num("afterIndex"),
        aroundIndex: num("aroundIndex"),
        limit: num("limit"),
      }),
    );
    return true;
  }

  // Version pins for the rail — the phone drew the rail without its third
  // marker class until this existed (remote-api.ts stubbed listPins to []).
  const pinsMatch = p.match(/^\/api\/terminal\/([^/]+)\/pins$/);
  if (pinsMatch && method === "GET") {
    respondJson(response, 200, deps.listPins ? deps.listPins(pinsMatch[1]) : []);
    return true;
  }

  const turnsMatch = p.match(/^\/api\/terminal\/([^/]+)\/turns$/);
  if (turnsMatch && method === "GET") {
    let id: string;
    try {
      id = decodeURIComponent(turnsMatch[1]);
    } catch {
      respondJson(response, 400, { error: "bad terminal" });
      return true;
    }
    // Context-view v2: any page param present → TurnPage window; bare call
    // keeps returning the legacy full array (lite client unaffected).
    const num = (key: string): number | undefined => {
      const raw = url.searchParams.get(key);
      const parsed = raw === null ? NaN : Number(raw);
      return Number.isFinite(parsed) ? parsed : undefined;
    };
    const request = {
      offset: num("offset"),
      limit: num("limit"),
      aroundIndex: num("aroundIndex"),
      beforeIndex: num("beforeIndex"),
    };
    const paged =
      request.offset !== undefined ||
      request.limit !== undefined ||
      request.aroundIndex !== undefined ||
      request.beforeIndex !== undefined;
    // On the wire without `inputs` (shared/turn.ts · wireTurns).
    const history = wireTurns(await mobileTurnHistory(deps, id));
    respondJson(
      response,
      200,
      paged
        ? cutPrompts(pageTurns(history, request), num("promptMax"))
        : history,
    );
    return true;
  }
  // Trace-perf T1: the latest checkpoint only, tail-read, no PTY. The phone
  // canvas asks this for a visible-but-unzoomed agent card.
  const latestMatch = p.match(/^\/api\/terminal\/([^/]+)\/latest$/);
  if (latestMatch && method === "GET") {
    const cp = deps.latestCheckpoint
      ? await deps.latestCheckpoint(latestMatch[1])
      : null;
    respondJson(response, 200, cp);
    return true;
  }
  // Workspace v2: repoint a terminal's cwd (respawns the pty).
  const cwdMatch = p.match(/^\/api\/terminal\/([^/]+)\/cwd$/);
  if (cwdMatch && method === "POST") {
    const body = await readJson<{ dir?: string }>(request);
    try {
      respondJson(
        response,
        200,
        await ops.setTerminalCwd(cwdMatch[1], body.dir ?? ""),
      );
    } catch (error) {
      respondJson(response, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }
  // Lanes: the same four operations the desktop menu calls, so LAND from the
  // phone is the same code path. Errors are the operation's own words.
  if (method === "GET" && p === "/api/lanes") {
    const dir = url.searchParams.get("dir") ?? "";
    // As /api/git: git is never started in a folder on another computer.
    if (namesAnotherComputer(dir)) {
      respondJson(response, 400, { error: "No such folder" });
      return true;
    }
    respondJson(response, 200, await ops.laneList(dir));
    return true;
  }
  const laneMatch = p.match(/^\/api\/lanes\/(open|land|close|auto)$/);
  if (laneMatch && method === "POST") {
    const body = await readJson<{ nodeId?: string; name?: string; close?: boolean; gate?: string[] | null; force?: boolean; on?: boolean }>(request);
    const nodeId = body.nodeId ?? "";
    try {
      const answer =
        laneMatch[1] === "open"
          ? await ops.laneOpen(nodeId, body.name ?? "")
          : laneMatch[1] === "land"
            ? await ops.laneLand(nodeId, { close: body.close, gate: body.gate })
            : laneMatch[1] === "close"
              ? await ops.laneClose(nodeId, body.force ?? false)
              : ops.laneAuto(nodeId, body.on ?? false);
      respondJson(response, 200, answer);
    } catch (error) {
      respondJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }
  // Translate a checkpoint body with Sous. The phone posts the text it is
  // already showing — same contract as the desktop's IPC handler, so a
  // translation on the phone is the same code path, not a second one.
  if (p === "/api/translate/host" && method === "GET") {
    respondJson(response, 200, remoteSousHost());
    return true;
  }
  if (p === "/api/translate" && method === "POST") {
    const body = await readJson<{ text?: string; language?: string }>(request);
    if (typeof body.text !== "string" || typeof body.language !== "string") {
      respondJson(response, 200, { ok: false, failure: "unusable-output" });
      return true;
    }
    if (body.text.length > TRANSLATE_MAX_CHARS) {
      respondJson(response, 200, { ok: false, failure: "too-long" });
      return true;
    }
    try {
      respondJson(response, 200, await translateBody(body.text, body.language));
    } catch (error) {
      console.error("mobile translate failed:", error);
      respondJson(response, 200, { ok: false, failure: "unreachable" });
    }
    return true;
  }
  // Acknowledge-on-view: the phone popout counts as viewing the result.
  const seenMatch = p.match(/^\/api\/terminal\/([^/]+)\/seen$/);
  if (seenMatch && method === "POST") {
    turns.seen(decodeURIComponent(seenMatch[1]));
    respondJson(response, 200, { ok: true });
    return true;
  }
  /**
   * AN EXACT REPLY MARKED READ (owner 12-11: every reinstall brought every Chat
   * reply back). A fresh app has no local read state, so the read must be in the
   * Mac's ledger, on the checkpoint it displayed — never whatever turn happens to
   * be current when the request arrives. A separate path on purpose: a Mac that
   * does not know it refuses before it writes anything (an older `/seen` would
   * have acknowledged its current reply and answered ok).
   */
  const replySeenMatch = p.match(/^\/api\/terminal\/([^/]+)\/reply-seen$/);
  if (replySeenMatch && method === "POST") {
    let id: string;
    try {
      id = decodeURIComponent(replySeenMatch[1]);
    } catch {
      respondJson(response, 400, { error: "bad terminal" });
      return true;
    }
    // Child transcripts are readable streams, not cards with their own read marks.
    if (parseSubagentStreamId(id) !== null) {
      respondJson(response, 404, { error: "not a terminal" });
      return true;
    }
    const body = await readJson<{ uuid?: unknown; index?: unknown; startedAt?: unknown }>(request, 4096).catch(() => null);
    const uuid = typeof body?.uuid === "string" && body.uuid !== "" ? body.uuid : undefined;
    const index = typeof body?.index === "number" && Number.isInteger(body.index) ? body.index : undefined;
    const startedAt = typeof body?.startedAt === "number" && Number.isFinite(body.startedAt) ? body.startedAt : undefined;
    if (body === null || (uuid === undefined && (index === undefined || startedAt === undefined))) {
      respondJson(response, 400, { error: "a reply is named by its uuid, or its index and start" });
      return true;
    }
    const named = (record: TurnRecord): boolean =>
      uuid !== undefined ? record.uuid === uuid : record.index === index && record.startedAt === startedAt;
    // The tracker mirror can miss a checkpoint entirely even after /turns has
    // shown it as final. Validate against the same projection as /turns, not
    // against the mirror that only persists the mark and updates live state.
    const [record] = await mobileTurnHistory(deps, id, named);
    // A turn cut off with its process has no end in its transcript and never gets one. Once its
    // agent rests, those words are all it will say, and its person can read them.
    const rests = (): boolean => {
      const phase = turns.list().find((activity) => activity.terminalId === id)?.phase;
      return phase === undefined || phase === "idle";
    };
    if (record === undefined || record.reply.trim() === "" || (record.final !== true && !rests())) {
      respondJson(response, 409, { error: "not a finished reply" });
      return true;
    }
    const seenAt = record.seenAt ?? Date.now();
    if (record.seenAt === undefined && !turns.markCheckpointSeen(id, migrationIdentityOf(record), seenAt)) {
      respondJson(response, 500, { error: "could not save the read mark" });
      return true;
    }
    respondJson(response, 200, {
      ok: true,
      checkpoint: { ...(record.uuid === undefined ? {} : { uuid: record.uuid }), index: record.index, startedAt: record.startedAt },
      seenAt,
    });
    return true;
  }
  // The HITL book (shared/hitl-book.ts): the starting point every surface shares, and the owner's marks.
  if (method === "GET" && p === "/api/hitl/cutoff" && deps.hitl) {
    respondJson(response, 200, { cutoff: deps.hitl.cutoff() });
    return true;
  }
  if (method === "GET" && p === "/api/hitl/book" && deps.hitl) {
    respondJson(response, 200, deps.hitl.book());
    return true;
  }
  // Browser handoffs: the list, and the person handing a card back to its agent.
  if (method === "GET" && p === "/api/browser/handoffs" && deps.handoffs) {
    if (!ownerPairing) return respondJson(response, 403, { error: "owner-only" }), true;
    respondJson(response, 200, deps.handoffs.list());
    return true;
  }
  if (method === "GET" && p === NOTES_PATH) {
    handleNoteLine(request, response, { line: deps.noteLine, owner: ownerPairing });
    return true;
  }
  const handbackMatch = p.match(/^\/api\/browser\/([^/]+)\/handback$/);
  if (handbackMatch && method === "POST" && deps.handoffs) {
    if (!ownerPairing) return respondJson(response, 403, { error: "owner-only" }), true;
    const body = await readJson<{ outcome?: unknown }>(request).catch(() => null);
    const outcome = body?.outcome;
    if (outcome !== "done" && outcome !== "declined") {
      respondJson(response, 400, { error: "outcome is done or declined" });
      return true;
    }
    let cardId: string;
    try { cardId = decodeURIComponent(handbackMatch[1]); } catch { respondJson(response, 400, { error: "bad card" }); return true; }
    respondJson(response, 200, { ok: deps.handoffs.finish(cardId, outcome, askedFrom(request)) });
    return true;
  }
  // AN ARTIFACT'S FEEDBACK, BY ITS CARD (artifact-desk.ts): the owner's devices read and write
  // threads, show a version, and ask the agent to read. A refusal is { error } in the view's words.
  const deskCard = p.match(/^\/api\/artifacts\/card\/([^/]+)(?:\/(threads|view|ask))?$/);
  const deskThread = p.match(/^\/api\/artifacts\/threads\/([^/]+)\/(posts|status)$/);
  if (deps.artifactDesk && (deskCard || deskThread)) {
    if (!ownerPairing) return respondJson(response, 403, { error: "owner-only" }), true;
    const desk = deps.artifactDesk;
    let id: string;
    try { id = decodeURIComponent((deskCard ?? deskThread)![1]); } catch { respondJson(response, 400, { error: "bad id" }); return true; }
    const by = askedFrom(request);
    try {
      if (deskCard && method === "GET" && !deskCard[2]) {
        const detail = desk.detail(id);
        return respondJson(response, detail ? 200 : 404, detail ?? { error: "That card shows no artifact." }), true;
      }
      if (method !== "POST") return respondJson(response, 405, { error: "method" }), true;
      const body = (await readJson<Record<string, unknown>>(request).catch(() => null)) ?? {};
      if (deskCard?.[2] === "threads") return respondJson(response, 200, desk.comment(id, body)), true;
      if (deskCard?.[2] === "view") return respondJson(response, 200, desk.view(id, body.version)), true;
      if (deskCard?.[2] === "ask") return respondJson(response, 200, await desk.askRead(id, by)), true;
      if (deskThread?.[2] === "posts") return respondJson(response, 200, desk.reply(id, body.body)), true;
      if (deskThread?.[2] === "status") return respondJson(response, 200, desk.resolve(id, body.resolve === true)), true;
      return respondJson(response, 404, { error: "not found" }), true;
    } catch (error) {
      if (error instanceof ArtifactError) return respondJson(response, error.code === "not_found" ? 404 : 400, { error: error.message }), true;
      throw error;
    }
  }
  // GUIDES: an agent's walk-through, walked in the HITL box (guide-book.ts).
  if (deps.guides && p === "/api/guides" && method === "GET") {
    if (!ownerPairing) return respondJson(response, 403, { error: "owner-only" }), true;
    respondJson(response, 200, { guides: deps.guides.list() });
    return true;
  }
  const guideAct = p.match(/^\/api\/guides\/([^/]+)\/(next|done)$/);
  if (guideAct && method === "POST" && deps.guides) {
    if (!ownerPairing) return respondJson(response, 403, { error: "owner-only" }), true;
    let id: string;
    try { id = decodeURIComponent(guideAct[1]); } catch { respondJson(response, 400, { error: "bad guide" }); return true; }
    const guide = guideAct[2] === "next" ? deps.guides.next(id) : (deps.guides.done(id) ? null : undefined);
    respondJson(response, 200, { guides: deps.guides.list(), guide });
    return true;
  }
  // This Mac's loopback pages, for the owner's phone app (loopback-forward.ts, mobile/loopback.go).
  // `/live` carries the page's answer as it comes (loopback-live.ts); the bare route answers it whole.
  const loopMatch = p.match(/^\/api\/loopback\/(\d{2,5})(\/live)?$/);
  if (loopMatch && method === "POST") {
    if (!ownerPairing) return respondJson(response, 403, { error: "owner-only" }), true;
    if (cameOverRelayLine(request)) return respondJson(response, 403, { error: "sealed-only" }), true;
    const port = Number(loopMatch[1]);
    // Never a port of the daemon's own: the phone's admission would walk in a second time, as a
    // request of this machine's. The port it came in on is named too (a daemon moved by its
    // environment, or a test's, answers on another).
    if (!loopbackPortAllowed(port, [request.socket.localPort ?? 0, ...OWN_PORTS])) return respondJson(response, 403, { error: "bad_port" }), true;
    const asked = readLoopbackRequest(await readJson<unknown>(request, Math.ceil(LOOPBACK_BODY_MAX * 1.4) + 64 * 1024).catch(() => null));
    if (!asked) return respondJson(response, 400, { error: "bad_request" }), true;
    if (loopMatch[2]) return pipeLoopbackLive(port, asked, response), true;
    const answer = await forwardLoopback(port, asked);
    respondJsonEchoing(response, "error" in answer ? answer.status : 200, answer);
    return true;
  }
  // B1: a one-time claim to open this Mac's loopback port in the owner's own
  // browser, under its trusted names (name-forward.ts). Same gate as above.
  const forwardMatch = p.match(/^\/api\/forward\/(\d{2,5})$/);
  if (forwardMatch && method === "POST") {
    if (!ownerPairing) return respondJson(response, 403, { error: "owner-only" }), true;
    if (cameOverRelayLine(request)) return respondJson(response, 403, { error: "sealed-only" }), true;
    const gate = activeForwardGate();
    if (!gate) return respondJson(response, 409, { error: "no_name" }), true;
    const body = await readJson<{ path?: unknown }>(request, 16 * 1024).catch(() => null);
    const minted = gate.mint(Number(forwardMatch[1]), body?.path as string | undefined);
    respondJson(response, "error" in minted ? minted.status : 200, minted);
    return true;
  }
  // A card's site cookies to the owner's phone app, and its sign-in back (card-signin.ts).
  const signinMatch = p.match(/^\/api\/browser\/([^/]+)\/signin$/);
  if (signinMatch && deps.cardSignin && (method === "GET" || method === "POST")) {
    if (!ownerPairing) return respondJson(response, 403, { error: "owner-only" }), true;
    if (cameOverRelayLine(request)) return respondJson(response, 403, { error: "sealed-only" }), true;
    let cardId: string;
    try { cardId = decodeURIComponent(signinMatch[1]); } catch { respondJson(response, 400, { error: "bad card" }); return true; }
    if (method === "GET") {
      const read = await readCardSignin(deps.cardSignin, cardId);
      respondJson(response, "reason" in read ? 404 : 200, read);
      return true;
    }
    const body = await readJson<{ cookies?: unknown; storage?: unknown }>(request).catch(() => null);
    const wrote = await writeCardSignin(deps.cardSignin, cardId, body?.cookies, body?.storage);
    respondJson(response, "reason" in wrote ? 400 : 200, wrote);
    return true;
  }
  if (method === "POST" && p === "/api/hitl/marks" && deps.hitl) {
    const marks = parseHitlMarks(await readJson<unknown>(request).catch(() => null));
    if (!marks) {
      respondJson(response, 400, { error: "Marks are a list of read or snooze marks" });
      return true;
    }
    respondJson(response, 200, { written: deps.hitl.mark(marks) });
    return true;
  }
  const forkMatch = p.match(/^\/api\/terminal\/([^/]+)\/fork$/);
  if (forkMatch && method === "POST") {
    const body = await readJson<{ turnIndex?: number }>(request);
    try {
      respondJson(
        response,
        200,
        ops.forkTerminal(forkMatch[1], body.turnIndex),
      );
    } catch (error) {
      respondJson(response, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }

  // Producer serialization, not a router: /input and /ask are ANSWERED by the
  // mobile server (this returns false so its handlers run), but the refusal
  // lives here with the API deps so every embedder gets it. While a dispatch
  // stamp is armed on a terminal, a second HTTP producer admitting a whole new
  // dispatch into it would interleave two principals' work in one input box AND
  // break the prompt-identity correlation that closes the dispatch — refuse 409
  // and let the dispatch close first.
  // Local canvas typing (IPC) and the phone's raw keys (/raw, below) are
  // deliberately NOT serialized this way: a person outranks the machinery. A
  // merely-armed dispatch does not block their words — the submit primitive
  // preempts it on Enter, exactly as the desktop keyboard does — and only a
  // delivery HOLDING the window refuses them, which the producer lease says.
  // /menu stays outside: a menu answer feeds the turn already running (a
  // dispatched turn waits on exactly that) and never enters the input box.
  const httpProducerMatch = p.match(/^\/api\/terminal\/([^/]+)\/(input|ask)$/);
  if (
    httpProducerMatch &&
    method === "POST" &&
    deps.hasArmedDispatch?.(httpProducerMatch[1]) === true
  ) {
    return dispatchInFlight(response);
  }

  // An answer to a waiting agent's menu: checked against its screen, so a
  // card with no mirror takes one too (menu-answer.ts).
  const menuMatch = p.match(/^\/api\/terminal\/([^/]+)\/menu$/);
  if (menuMatch && method === "POST") {
    const body = await readJson<unknown>(request);
    const parsed = parseMenuRequest(body);
    if (!parsed) {
      respondJson(response, 400, { error: "Not a menu answer" });
      return true;
    }
    const answered = await answerMenuRequest(menuMatch[1], parsed);
    if (answered.ok) deps.menuAnswered?.(menuMatch[1], (body as { label?: unknown }).label);
    respondJson(response, 200, answered);
    return true;
  }

  const ptyMatch = p.match(
    /^\/api\/terminal\/([^/]+)\/(raw|resize|stream|jump|seed)$/,
  );
  if (ptyMatch) {
    const terminalId = ptyMatch[1];
    const openingStream = method === "GET" && ptyMatch[2] === "stream";
    // Opening a stream BOOTS the mirror on demand (lazy attach), and a cold
    // agent's PTY is not resident on the same tick the boot is kicked off — so
    // an immediate 404 makes a just-opened viewer (the desktop popout, the
    // phone, the orch-mirror proxy) spam "retrying" through the whole boot
    // window. Wait briefly for residency instead. This is also what makes a
    // CROSS-WORKSPACE target work: the boot resolves the node across every
    // workspace, but that resolution + spawn takes a beat the first time.
    const acquired = openingStream
      ? await acquireViewWhenReady(deps, ptys, terminalId, deps.viewReady)
      : true;
    if (!acquired) {
      respondJson(response, 404, { error: "Terminal not running" });
      return true;
    }
    const session = ptys.get(terminalId);
    if (method === "POST" && ptyMatch[2] === "raw") {
      const body = await readJson<{ data?: string; id?: string }>(request);
      // These are a PERSON'S keys. The 2026-11-04 ruling let a phone interrupt
      // a dispatched turn only with Esc; the owner lifted that on 2026-12-06.
      // A merely-armed dispatch must not refuse their words — what is typed
      // while an agent works is read when it gets to it, and Enter settles the
      // stamp by preemption in the submit primitive below, the same path the
      // desktop's keyboard takes. Refusing here meant a phone could not even
      // say "stop" to an agent on a task it was given. A delivery HOLDING the
      // window still refuses mid-paste (the lease says so), and a refusal is an
      // answer the caller can act on.
      if (typeof body.data === "string") {
        const data = body.data;
        // /raw is a producer (Sol r7 P0-2): its bytes can be a prompt plus
        // Enter, so they go through THE submit primitive — classified,
        // leased across paste+CR when submit-capable, ordinarily guarded
        // when not. A refusal is a 409 the caller can act on, never a
        // silently dropped write followed by an ok:true.
        //
        // An agent that is offline (or still waking) takes the keys too:
        // the first wakes it, and they are typed once it is up. Answered at
        // once, so the phone's deadline never runs out on a boot.
        //
        // A batch the phone sent again after getting no answer carries the
        // same id, and is typed once (once-by-key.ts).
        const submit = async (): Promise<RawVerdict> => {
          await paceEnter(terminalId, data);
          const node = store?.nodeAcrossWorkspaces(terminalId)?.node;
          const agent = node?.kind === "terminal" && node.command.trim().length > 0;
          const keys = agent ? blockAsPaste(data) : data;
          if (deps.holdInput?.(terminalId, keys) === true) return { ok: true, submitted: false };
          return session ? ownerSubmit(session, keys, { keyboard: true, lineFeed: agent ? "newline" : "enter" }) : null;
        };
        const verdict =
          typeof body.id === "string" && BATCH_ID.test(body.id)
            ? await rawInputOnce(`${terminalId}:${body.id}`, submit)
            : await submit();
        if (verdict === null) {
          respondJson(response, 404, { error: "Terminal not running" });
          return true;
        }
        if (!verdict.ok) {
          respondJson(response, 409, { error: verdict.reason });
          return true;
        }
      } else if (!session) {
        respondJson(response, 404, { error: "Terminal not running" });
        return true;
      }
      respondJson(response, 200, { ok: true });
      return true;
    }
    if (!session) {
      if (openingStream) deps.releaseTerminalView?.(terminalId);
      respondJson(response, 404, { error: "Terminal not running" });
      return true;
    }
    if (method === "POST" && ptyMatch[2] === "resize") {
      const body = await readJson<{ cols?: number; rows?: number }>(request);
      if (body.cols && body.rows) session.resize(body.cols, body.rows);
      respondJson(response, 200, { ok: true });
      return true;
    }
    // History for ONE viewer's live terminal (PtySession.seedFrame): sent down
    // that viewer's own stream, named by the id its hello carried, so it lands
    // in order with the deltas and costs no other viewer a byte.
    if (method === "POST" && ptyMatch[2] === "seed") {
      const body = await readJson<{ nonce?: unknown; lines?: unknown; stream?: unknown }>(request, 4096);
      const nonce = typeof body.nonce === "string" && /^[A-Za-z0-9-]{1,64}$/.test(body.nonce) ? body.nonce : null;
      const target = typeof body.stream === "string" ? seedStreams.get(body.stream) : undefined;
      if (!nonce || !target || target.terminalId !== terminalId) {
        respondJson(response, 200, { ok: false });
        return true;
      }
      const frame = await session.seedFrame(Number(body.lines) || 0, nonce);
      if (frame === null) {
        respondJson(response, 200, { ok: false });
        return true;
      }
      target.send("data", frame);
      respondJson(response, 200, { ok: true });
      return true;
    }
    if (method === "POST" && ptyMatch[2] === "jump") {
      const body = await readJson<{ text?: string | null }>(request);
      if (typeof body.text === "string" && body.text.length > 0)
        session.jumpToText(body.text);
      else session.exitCopyMode();
      respondJson(response, 200, { ok: true });
      return true;
    }
    if (method === "GET" && ptyMatch[2] === "stream") {
      const send = startSse(response);
      // The viewer is a tracking fact from the first byte (A4).
      deps.subscribeTerminal?.(terminalId);
      // GEOMETRY FIRST, then the frame. The phone opens its xterm at its own
      // size (measured: 45x24 while the pane was still 100x30) and the resize
      // kick only arrives AFTER the first paint — so a frame applied before
      // the client knows the mirror's size gets re-wrapped, and herdr's
      // absolute-addressed deltas then land in the wrong cells. Announcing the
      // size first lets the client size its grid BEFORE any byte arrives.
      // The stream's own name, for a seed meant for this viewer alone.
      const streamId = randomUUID();
      seedStreams.set(streamId, { terminalId, send });
      const onData = (data: string): void => send("data", data);
      // Geometry changed: the server re-serialized at the new size. Applying
      // it verbatim is what keeps this viewer's addressing valid.
      // The NEW size before the new frame, as on attach: another viewer resized
      // the shared pane, and this one must not keep painting at the old size.
      const onReplay = (frame: string): void => {
        send("hello", { ...viewed.geometry(), stream: streamId, resized: true });
        send("data", frame);
      };
      const onExit = (): void => send("exit", {});
      let viewed = session;
      const leave = (): void => {
        viewed.removeListener("data", onData);
        viewed.removeListener("replay", onReplay);
        viewed.removeListener("exit", onExit);
      };
      const view = (next: typeof session): void => {
        viewed = next;
        send("hello", { ...next.geometry(), stream: streamId });
        // A faithful ANSI frame, not plain text — see PtySession.replayFrame.
        send("data", next.replayFrame());
        next.on("data", onData);
        next.on("replay", onReplay);
        next.on("exit", onExit);
      };
      view(session);
      // Left with `exit`, a shell starts again at the next key, in a new pane:
      // this viewer goes on there, as the desktop's does (pty-viewers.ts).
      const unfollow = ptys.onSpawn(terminalId, (next) => {
        leave();
        view(next);
      });
      // Keepalive is startSse's job — see mobile-http.ts. Writing to the
      // response here would land plaintext inside the gzip stream.
      request.on("close", () => {
        seedStreams.delete(streamId);
        unfollow();
        leave();
        // Abrupt closes included — unsubscribe is double-call safe.
        deps.unsubscribeTerminal?.(terminalId);
        deps.releaseTerminalView?.(terminalId);
      });
      return true;
    }
  }

  // The phone's mic, heard by the Mac (hear-file.ts). The body is the raw
  // recording; the answer is the words, never sent anywhere: the box lands them.
  if (p === "/api/listen" && method === "GET") {
    respondJson(response, 200, { available: deps.hear?.available() ?? false, locale: deps.hear?.locale() ?? null });
    return true;
  }
  if (p === "/api/listen" && method === "POST") {
    if (!deps.hear?.available()) {
      respondJson(response, 503, { error: `${machineCopy('This Mac', process.platform)} has no ear to hear with` });
      return true;
    }
    try {
      const bytes = await readBytes(request, HEAR_MAX_BYTES);
      respondJson(response, 200, await deps.hear.recording(bytes));
    } catch (error) {
      respondJson(response, 422, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }
  // The phone's spoken replies in the Mac's local voice (local-voice.ts).
  // POST, so the read-only wall token is refused; the body is one chunk of
  // text, the answer its audio.
  if (p === "/api/speak" && method === "GET") {
    deps.speak?.warm();
    respondJson(response, 200, { available: deps.speak?.available() ?? false });
    return true;
  }
  if (p === "/api/speak" && method === "POST") {
    if (!deps.speak) {
      respondJson(response, 503, { error: `${machineCopy('This Mac', process.platform)} has no voice to speak with` });
      return true;
    }
    // The phone stopped reading (or left): stop the upstream request with it.
    const hangup = new AbortController();
    response.on("close", () => {
      if (!response.writableFinished) hangup.abort();
    });
    try {
      const body = await readJson<{ text?: unknown; lang?: unknown }>(request);
      const spoken = await deps.speak.speak(body?.text as string, hangup.signal, body?.lang === "en" ? "en" : "zh");
      if (hangup.signal.aborted) return true;
      response.writeHead(200, { "content-type": spoken.type, "content-length": String(spoken.audio.byteLength), "cache-control": "no-store" });
      response.end(Buffer.from(spoken.audio));
    } catch (error) {
      if (hangup.signal.aborted) return true;
      const status = error instanceof SpeakError ? error.status : 400;
      respondJson(response, status, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }
  // Sous, spoken to from a phone or a speaker. POST, so the read-only wall
  // token is refused exactly as for every other mutating route; the sentence
  // is the whole request, the controller's answer is the whole response —
  // `spoken` is what the surface says back, `needs: 'prompt'` means Sous
  // asked a question and the next sentence from the same surface answers it.
  if (method === "POST" && p === "/api/sous/command") {
    if (!deps.sous) {
      respondJson(response, 503, { error: "Sous is not listening on this desktop" });
      return true;
    }
    const body = await readJson<{ text?: string; surface?: string; callerId?: string; box?: boolean }>(request);
    const text = (body.text ?? "").trim();
    if (!text) {
      respondJson(response, 400, { error: "Missing text" });
      return true;
    }
    if (text.length > SOUS_MAX_TEXT) {
      respondJson(response, 400, { error: `Text longer than ${SOUS_MAX_TEXT} characters is not a sentence` });
      return true;
    }
    // A wrong or missing surface is refused, not folded into the phone's
    // bucket: a gateway that forgot to say 'home' would otherwise share the
    // phone's pending question.
    if (!SOUS_SURFACES.has(body.surface ?? "")) {
      respondJson(response, 400, { error: `surface must be one of ${[...SOUS_SURFACES].join(", ")}` });
      return true;
    }
    // WHO is speaking: the caller's own id when it sends one (the speaker's
    // room, the phone's install), else the address it came from. Never the
    // token — one token is every phone. And no focusedAgentId from the body:
    // a network door may not name an agent by id, only by name.
    const callerId =
      typeof body.callerId === "string" && body.callerId.trim() !== ""
        ? body.callerId.trim().slice(0, 64)
        : (request.socket.remoteAddress ?? "unknown");
    // `box: true` is the phone's bar; voice-gateway and anything else keep the regex core.
    const result = await deps.sous.handle({ text, surface: body.surface as SousSurface, callerId, box: body.box === true });
    respondJson(response, 200, result);
    return true;
  }

  if (method === "GET" && p === "/api/inbox") {
    // Task text for every workspace, like the board: gated the same way.
    if (deps.pairingToken && !canRead) {
      respondJson(response, 401, { error: "Unauthorized — the inbox requires a pairing or read-only token." });
      return true;
    }
    // The WALL reads only kind, card and waited-for: no reasons, no question
    // text, no brief, no proposal (HP contract).
    const rows = deps.inbox?.() ?? [];
    respondJson(response, 200, { rows: hasPairing || !deps.pairingToken ? rows : wallProjection(rows) });
    return true;
  }

  if (method === "POST" && /^\/api\/inbox\/[^/]+\/(?:act|dismiss)$/.test(p)) {
    const [, , , id, verb] = p.split("/");
    if (verb === "act") {
      if (!deps.inboxAct) {
        respondJson(response, 503, { error: "this desktop cannot retry from the inbox" });
        return true;
      }
      const out = await deps.inboxAct(decodeURIComponent(id));
      respondJson(response, out.ok ? 200 : 409, out);
      return true;
    }
    if (!deps.inboxDismiss) {
      respondJson(response, 503, { error: "this desktop cannot dismiss inbox rows" });
      return true;
    }
    const dismissed = deps.inboxDismiss(decodeURIComponent(id));
    respondJson(response, dismissed ? 200 : 404, { ok: dismissed, dismissed });
    return true;
  }

  if (p === "/api/loose" || p.startsWith("/api/loose/")) {
    await handleLooseRoute(request, response, method, p, url, deps.loose?.() ?? null, !deps.pairingToken || canRead);
    return true;
  }

  if (method === "POST" && p === "/api/sous/commit") {
    if (!deps.sous?.commit) {
      respondJson(response, 503, { error: "Sous does not decide on this desktop" });
      return true;
    }
    const body = await readJson<{ token?: string; target?: string; surface?: string; callerId?: string; ack?: string }>(request);
    if (typeof body.token !== "string" || body.token.length === 0 || body.token.length > 64) {
      respondJson(response, 400, { error: "Missing token" });
      return true;
    }
    const choice = {
      ...(typeof body.target === "string" && body.target.length <= 128 ? { target: body.target } : {}),
      ...(body.ack === "send-anyway" ? { ack: "send-anyway" as const } : {}),
    };
    const result = await deps.sous.commit(body.token, choice, sousCaller(body));
    // A choice that was never shown is a bad request; another caller's token
    // is not theirs; a commit already landing is a conflict; a spent or stale
    // token is gone.
    const status =
      result.error === "bad-target" ? 400 : result.error === "not-yours" ? 403 : result.error === "in-flight" ? 409 : result.error === "expired" ? 410 : result.error === "needs-ack" ? 428 : 200;
    respondJson(response, status, result);
    return true;
  }

  if (method === "POST" && p === "/api/sous/cancel") {
    if (!deps.sous?.cancel) {
      respondJson(response, 503, { error: "Sous does not decide on this desktop" });
      return true;
    }
    const body = await readJson<{ token?: string; surface?: string; callerId?: string }>(request);
    if (typeof body.token !== "string" || body.token.length === 0 || body.token.length > 64) {
      respondJson(response, 400, { error: "Missing token" });
      return true;
    }
    respondJson(response, 200, { cancelled: deps.sous.cancel(body.token, sousCaller(body)) });
    return true;
  }

  if (method === "GET" && p === "/api/events") {
    const send = startSse(response);
    // ONE close listener for the whole stream. Every source below hands its
    // teardown here; eleven `request.on("close")` calls on one request were
    // what Node kept reporting as a MaxListeners leak.
    const teardown: Array<() => void> = [];
    const onClose = (off: () => void): void => void teardown.push(off);
    request.on("close", () => {
      for (const off of teardown) off();
    });
    // The opening workspace snapshot is skipped ONCE per boot: the client
    // says `?boot=<nonce>` (remote-api sharedEvents) because it is fetching
    // /api/workspace at this very moment, and the same document twice is the
    // largest thing a relayed boot carries. The nonce is spent on first
    // sight — EventSource re-dials the SAME URL when the browser reconnects
    // by itself, and that reconnect must get the snapshot, which is how a
    // dropped stream heals. The workspace LIST still opens every stream: a
    // kilobyte, and the switcher's source of truth (perf lane L7).
    // A client that keeps the canvas (canvas-tag.ts) says which one it holds
    // when it comes back, and is not sent that one again.
    // One that reads its notes' bodies apart (canvas-light.ts) is sent every document light.
    const sendsLight = asksLightCanvas(url.searchParams);
    const canvasOf = sendsLight
      ? lightTagged
      : asksCanvasTag(url.searchParams)
        ? tagged
        : (state: WorkspaceState): WorkspaceState => state;
    // One that lays changes (canvas-changes.ts) is told what changed, not the document again.
    const telling = asksCanvasChanges(url.searchParams) ? canvasTelling(url.searchParams) : null;
    const tellCanvas = (frame: CanvasFrame | null): void => {
      if (frame !== null) send(frame[0], frame[1]);
    };
    // The whole document alone, also to a client whose canvas this machine no longer knows; a patch goes as it is.
    const packOpening = deps.memberReader !== true && asksPackedOpening(request, url.searchParams);
    if (telling) {
      const opening = telling.opening(scopedState(), spendBootNonce(url.searchParams.get("boot")));
      if (opening?.[0] === "workspace") send.openingWorkspace(opening[1], packOpening);
      else tellCanvas(opening);
    } else if (!spendBootNonce(url.searchParams.get("boot")) && !holdsCanvas(url.searchParams, scopedState())) {
      send.openingWorkspace(canvasOf(scopedState()), packOpening);
    }
    send("workspaces", ops.listWorkspaces());
    // The HITL book is read where it is asked for (GET /api/hitl/book), never sent here: it rode
    // these opening frames for the React phone page, no client since has read it from the stream, and
    // it was 48 KB of every dial.
    // Guides ride the stream to the owner's own devices: the HITL box's walk-through.
    if (deps.guides && ownerPairing) {
      const guides = deps.guides;
      send("guides", { guides: guides.list() });
      const onGuides = (): void => send("guides", { guides: guides.list() });
      guides.bus.on("change", onGuides);
      onClose(() => guides.bus.removeListener("change", onGuides));
    }
    // Browser handoffs ride the stream to the owner's own devices: the bar's "needs you in the browser".
    if (deps.handoffs && ownerPairing) {
      const handoffs = deps.handoffs;
      send("handoffs", handoffs.list());
      const onHandoffs = (): void => send("handoffs", handoffs.list());
      handoffs.bus.on("change", onHandoffs);
      onClose(() => handoffs.bus.removeListener("change", onHandoffs));
    }
    // WHICH BUILD THIS IS: the page reloads itself when it changes (build-watch.ts).
    if (deps.build) {
      send("build", { id: deps.build.id() });
      const onBuild = (id: string): void => send("build", { id });
      deps.build.bus.on("build", onBuild);
      onClose(() => deps.build?.bus.removeListener("build", onBuild));
    }
    // THE ACCOUNT'S SKIN: worn from the first frame, and again whenever it is picked.
    if (deps.skin) {
      send("skin", { skin: deps.skin.get() });
      const onSkin = (skin: string): void => send("skin", { skin });
      deps.skin.bus.on("skin", onSkin);
      onClose(() => deps.skin?.bus.removeListener("skin", onSkin));
    }
    // HOW MANY DEVICES WAIT TO BE ALLOWED TO UNLOCK: a count and no more. Who they
    // are and their words are read inside the sealed session (unlock-grant-routes.ts).
    if (deps.unlockGrants && ownerPairing) {
      const grants = deps.unlockGrants;
      send(UNLOCK_GRANT_EVENT, { waiting: grants.door.waiting() });
      const onGrants = (): void => send(UNLOCK_GRANT_EVENT, { waiting: grants.door.waiting() });
      grants.bus.on("changed", onGrants);
      onClose(() => grants.bus.removeListener("changed", onGrants));
    }
    // Sous's zoom / zoom-back, so the phone and the TV follow the owner's
    // voice. A scoped stream only hears about its own canvas.
    const onUi = (event: UiCommandEvent): void => {
      if (scope === null || event.workspaceId === scope) send("ui", event);
    };
    deps.uiBus?.on("command", onUi);
    onClose(() => deps.uiBus?.removeListener("command", onUi));
    // Activities are keyed by terminal id across every workspace, so a scoped
    // stream filters them or it leaks other canvases' agents into this one.
    const inScopedCanvas = (terminalId: string): boolean =>
      scope === null || scopedState().nodes.some((node) => node.id === terminalId);
    // A card's dials changed. Already change-gated by the announcer, so this
    // is one small frame per actual change rather than one per tracker tick.
    const onTuning = (row: { terminalId: string; tuning: unknown }): void => {
      if (inScopedCanvas(row.terminalId)) send("tuning", row);
    };
    deps.tuningBus?.on("tuning", onTuning);
    onClose(() => deps.tuningBus?.removeListener("tuning", onTuning));
    // Each card's subagents: the opening frame is every list as it stands (so a
    // phone never asks for them, one round trip fewer at boot, and a stream
    // that comes back replaces what went stale while it was away), then each
    // change, change-gated by the sweep like the dials.
    const onSubagents = (row: { terminalId: string; subagents: unknown }): void => {
      if (inScopedCanvas(row.terminalId)) send("subagents", row);
    };
    if (deps.subagents) {
      const lists = Object.fromEntries(Object.entries(deps.subagents.list()).filter(([terminalId]) => inScopedCanvas(terminalId)));
      send("subagents-all", { lists });
    }
    // A card's live monitors: the same opening frame, then each change.
    const onMonitors = (row: { terminalId: string; monitors: unknown }): void => {
      if (inScopedCanvas(row.terminalId)) send("monitors", row);
    };
    if (deps.monitors) {
      const live = Object.fromEntries(Object.entries(deps.monitors.list()).filter(([terminalId]) => inScopedCanvas(terminalId)));
      send("monitors-all", { lists: live });
    }
    deps.monitors?.bus.on("monitors", onMonitors);
    onClose(() => deps.monitors?.bus.removeListener("monitors", onMonitors));
    deps.subagents?.bus.on("subagents", onSubagents);
    onClose(() => deps.subagents?.bus.removeListener("subagents", onSubagents));
    // The inbox rides the same stream, under the board's read gate; the
    // opening frame is the list as it stands, so a phone never polls for it.
    // The roster rides it too, one changed entry per frame, as /api/agents
    // serves it (agent-registry onChange). A page refetches the list only when
    // this stream comes back (remote-api onStreamBack): frames sent into the gap are lost.
    // Optional-called: a server embedding a bare roster (tests, older hosts) just has no frames.
    const offAgent = deps.agents?.onChange?.((entry) => send("agent", entry));
    if (offAgent) onClose(offAgent);
    if (deps.inbox && (!deps.pairingToken || canRead)) {
      // A read-only (wall) token sees the projection only (HP contract).
      const project = (rows: InboxRow[]): unknown => (hasPairing || !deps.pairingToken ? rows : wallProjection(rows));
      const onInbox = (rows: InboxRow[]): void => send("inbox", { rows: project(rows) });
      // The stream HOLDS the list open; the opening frame is built on demand.
      const release = deps.inboxHold?.() ?? null;
      send("inbox", { rows: project(deps.inbox()) });
      deps.inboxBus?.on("inbox", onInbox);
      onClose(() => {
        deps.inboxBus?.removeListener("inbox", onInbox);
        release?.();
      });
    }
    // A cable lit on this canvas. Either end on it is enough: the other end
    // may be a tab naming an agent elsewhere, and the tab is the lamp.
    if (hasPairing || !deps.pairingToken) {
      const onSous = (frame: unknown): void => send("sous", frame);
      deps.sousBus?.on("sous", onSous);
      onClose(() => deps.sousBus?.removeListener("sous", onSous));
    }
    const onSignal = (signal: CableSignal): void => {
      if (inScopedCanvas(signal.from) || inScopedCanvas(signal.to)) send("signal", signal);
    };
    const offSignal = deps.signalBus?.on(onSignal) ?? null;
    onClose(() => offSignal?.());
    const onUse = (signal: UseSignal): void => {
      if (inScopedCanvas(signal.agent) || inScopedCanvas(signal.card)) send("use", signal);
    };
    const offUse = deps.useBus?.on(onUse) ?? null;
    onClose(() => offUse?.());
    // The route: the whole state on change (debounced by the service), one
    // card's state when its decision or turn facts land. The stream holds the
    // gateway's clock open while it is, so a phone watching sees a probe.
    const onRoute = (state: RouteState): void => {
      try {
        send("route", routeHttpView(state, mayReadRouteDiagnostics(request, ownerPairingNow), deps.route?.endpointInventory));
      } catch {
        // One malformed producer snapshot must not take the stream, its
        // listeners, or the route bus down. The next state is sent normally.
        console.warn("[route] Dropped an SSE frame.");
      }
    };
    // A request that went the way of the last waits for the second (card-route-wire.ts).
    const routePace = createCardRoutePace((row) => {
      if (inScopedCanvas(row.terminalId)) send("card-route", row);
    });
    onClose(routePace.close);
    const onCardRoute = (row: CardRouteRow): void => {
      if (inScopedCanvas(row.terminalId)) routePace.push(row);
    };
    // Client-first: a stream from a client that does not name the route schema
    // gets no route frames at all (see shared/route.ts · ROUTE_SCHEMA_PARAM).
    // It keeps the card-routes it already knows how to read.
    const routeCapableHere = routeCapable(url.search);
    if (routeCapableHere) deps.routeBus?.on("route", onRoute);
    deps.routeBus?.on("card-route", onCardRoute);
    const releaseRoute = routeCapableHere ? deps.route?.hold() ?? null : null;
    onClose(() => {
      deps.routeBus?.removeListener("route", onRoute);
      deps.routeBus?.removeListener("card-route", onCardRoute);
      releaseRoute?.();
    });
    // What the machine tells its owner as it happens (deps.ownerBus): a Magpie switch that
    // moved, a served door another machine took. Its own window hears them on its link; the
    // owner's other devices hear them here, so a sheet or a notice that shows them follows
    // on every one. The owner's alone, as their routes are (owner-routes.ts).
    for (const told of OWNER_TOLD) {
      const onTold = (payload: unknown): void => {
        if (ownerPairingNow() || fromOwnerDoor(request)) send(told, payload);
      };
      deps.ownerBus?.on(told, onTold);
      onClose(() => deps.ownerBus?.removeListener(told, onTold));
    }
    // The Mac's addresses moved and the zone knows the new names: look now.
    const onReach = (): void => send("reach", { at: Date.now() });
    deps.reachBus?.on("changed", onReach);
    onClose(() => deps.reachBus?.removeListener("changed", onReach));
    // What only ticks waits for the second (stream-pace.ts).
    // One that waited is held to the scope again: its card may have left the workspace meanwhile.
    const tell = (to: (activity: TerminalActivity) => void) => (activity: TerminalActivity): void => {
      if (inScopedCanvas(activity.terminalId)) to(activityOnWire(activity));
    };
    // A client that keeps what it was sent is sent what changed since (activity-parts.ts).
    const tellActivity = url.searchParams.get("keep") === "1" ? createActivityParts(send) : (activity: TerminalActivity): void => send("activity", activity);
    const pace = createActivityPace(tell(tellActivity));
    onClose(pace.close);
    const onActivity = tell(pace.push);
    turns.list().forEach(onActivity);
    // THE focus-flip channel. Unscoped it stays exactly as it was — 'change'
    // means "the canvas on screen changed". Scoped, it listens to the tagged
    // per-workspace signal instead, so a desktop switching workspaces no
    // longer re-points a phone that arrived by slug, and a background
    // workspace's own edits still reach it (marketplace §11).
    /**
     * A SWITCH IS THE ONE CHANGE THAT REPLACES THE WHOLE CANVAS, and over the
     * relay it is the one the reader waits on: measured at 280 KB gzipped,
     * 82% of it note bodies that nothing draws until a note is zoomed to a
     * readable size. So a switch sends the canvas LIGHT first — what the
     * canvas is drawn from, about five times smaller — and WHOLE a beat
     * later. The client reconciles repeated workspace frames already, so the
     * second frame is a no-op but for the bodies it fills in.
     *
     * Every other change sends one frame exactly as before. Two-framing a
     * card drag would double the traffic of moving a card.
     */
    let switched = false;
    const onSwitch = (): void => void (switched = true);
    const onChange = (state: WorkspaceState): void => {
      const anotherCanvas = switched;
      switched = false;
      if (telling) {
        tellCanvas(telling.change(state, anotherCanvas));
        return;
      }
      // A client whose every document is light gets one frame: no whole one behind it.
      const wasSwitch = anotherCanvas && !sendsLight;
      const light = wasSwitch ? lightenCanvas(state) : null;
      if (light === null) {
        send("workspace", canvasOf(state));
        return;
      }
      send("workspace", light);
      // Next tick, not this one: the point is that the light frame reaches
      // the wire on its own. A subscriber that left in between is checked
      // for, because writing into a destroyed gzip stream throws.
      setImmediate(() => {
        if (response.writableEnded || response.destroyed) return;
        send("workspace", canvasOf(state));
      });
    };
    const onScopedChange = (payload: {
      workspaceId: string;
      state: WorkspaceState;
    }): void => {
      if (payload.workspaceId !== scope) return;
      if (telling) tellCanvas(telling.change(payload.state));
      else send("workspace", canvasOf(payload.state));
    };
    // The store speaks for the desktop; a seated stream hears its own seat as
    // active for as long as that workspace is there.
    const onWorkspaces = (list: WorkspaceList): void =>
      send(
        "workspaces",
        // A room member's roster is the room's workspace alone, every frame (mobile-server.ts · answerMemberView).
        deps.memberReader === true
          ? ops.listWorkspaces()
          : seat !== null && list.workspaces.some((w) => w.id === seat)
            ? { ...list, activeId: seat }
            : list,
      );
    // Observability stream: every store mutation, cross-workspace (toasts).
    const onOp = (event: CookrewEvent): void => send("event", event);
    // A secret's activity is no store op, so it reaches the owner's phone by its
    // own listener (main/secret-activity.ts). This stream also serves the wall
    // and a subscriber with no token: a name is the owner's, so only a paired
    // page hears it, and nobody else learns a secret was touched at all.
    // The owner's HITL marks (hitl-marks.ts) are no store op either: a paired
    // page folds them into its bar like the desktop does (shared/hitl-book.ts).
    const onSecret = (event: CookrewEvent): void => {
      if (event.type.startsWith("secret.") || HITL_BOOK_TYPES.includes(event.type)) send("event", event);
    };
    if (hasPairing || !deps.pairingToken) {
      // Optional-called: a server embedding a bare log (tests) just has no frames.
      deps.events?.on?.("event", onSecret);
      onClose(() => deps.events?.removeListener?.("event", onSecret));
    }
    // Activity Board stream. A SEPARATE listener on the same signals — the
    // 'activity' event above is left exactly as it was (canvas cards eat it).
    // Board recompute spans the whole fleet, so bursts coalesce instead of
    // pushing per tracker tick.
    // Same data as /api/board, so the same gate: an unauthenticated
    // subscriber still gets workspace/activity/event (existing behaviour,
    // untouched) but never the board stream.
    // The board stream is OPT-IN (?board=1): a stream that takes it is a
    // board CONSUMER, holds the probe open for its lifetime, and is pushed
    // on every change. Nothing renders the frame today, so the default
    // stream no longer carries a whole-fleet recompute per signal per phone.
    const wantsBoard = url.searchParams.get("board") === "1";
    const board = wantsBoard && (!deps.pairingToken || canRead) ? deps.board : undefined;
    const boardNotifier = board
      ? createBoardNotifier(() => send("board", buildBoard(board)))
      : null;
    const onBoardSignal = (): void => boardNotifier?.schedule();
    const releaseProbe = board?.probeSubscribe?.() ?? null;
    const offProbeChange = board?.probeOnChange?.(onBoardSignal) ?? null;
    if (board) {
      const sentProbe = board.probe?.();
      send("board", buildBoard(board));
      // A first frame before the probe's FIRST pass has landed carries no
      // L2 phases; when that pass lands the map object changes, and the
      // board is pushed again. Once any pass has completed probeWarm answers
      // at once with the same map, and nothing extra is pushed.
      void board.probeWarm?.().then((fresh) => {
        if (fresh !== sentProbe) onBoardSignal();
      }, () => undefined);
    }
    if (scope === null) {
      store.on("switch", onSwitch);
      store.on("change", onChange);
    } else store.on("workspace-change", onScopedChange);
    store.on("workspaces", onWorkspaces);
    turns.on("activity", onActivity);
    store.on("op", onOp);
    if (boardNotifier) {
      turns.on("activity", onBoardSignal);
      store.on("change", onBoardSignal);
      store.on("workspaces", onBoardSignal);
    }
    onClose(() => {
      // Symmetric with the attach above — an unremoved scoped listener is a
      // leak per disconnected phone, and phones disconnect constantly.
      if (scope === null) {
        store.removeListener("switch", onSwitch);
        store.removeListener("change", onChange);
      } else store.removeListener("workspace-change", onScopedChange);
      store.removeListener("workspaces", onWorkspaces);
      turns.removeListener("activity", onActivity);
      store.removeListener("op", onOp);
      if (boardNotifier) {
        boardNotifier.cancel();
        turns.removeListener("activity", onBoardSignal);
        store.removeListener("change", onBoardSignal);
        store.removeListener("workspaces", onBoardSignal);
      }
      offProbeChange?.();
      releaseProbe?.(); // the last board consumer leaving stops the probe
    });
    // The opening frames are out: a client that reads its notes' bodies behind them starts now.
    if (sendsLight) send("opened", {});
    return true;
  }

  // Observability queries (metrics/history panel) + global agent roster.
  if (method === "GET" && p === "/api/events/query") {
    const q = parseEventQuery(url.searchParams);
    // The wall (read-only token) sees that a secret was read, never which:
    // the names are the owner's.
    const events = deps.events.query(q);
    respondJson(response, 200, {
      events: hasPairing ? events : events.map(redactSecretDetails),
      // A typed read is the HITL bar's, which never shows counts: skip the walk.
      ...(q.types ? {} : { counts: deps.events.count(q) }),
    });
    return true;
  }
  if (method === "GET" && p === "/api/agents") {
    respondJson(response, 200, { agents: deps.agents.list() });
    return true;
  }
  const launchMatch = p.match(/^\/api\/terminal\/([^/]+)\/launch-check$/);
  if (launchMatch && method === "GET") {
    respondJson(response, 200, { failure: deps.ops.checkLaunch(launchMatch[1]) });
    return true;
  }
  // The card's Trust this folder, pressed away from this machine (owner 2026-11-29: every
  // device's card works as this one's). A POST: only the owner's pairing or an admitted
  // phone reaches it; never under a slug (a served caller), which is absent from NODE_ROUTES.
  const trustMatch = p.match(/^\/api\/terminal\/([^/]+)\/trust$/);
  if (trustMatch && method === "POST") {
    if (!deps.ops.trustCardFolder) {
      respondJson(response, 501, { error: "This build cannot answer Claude's trust question." });
      return true;
    }
    try {
      const { outcome, failure } = deps.ops.trustCardFolder(decodeURIComponent(trustMatch[1]));
      respondJson(response, 200, { outcome, failure });
    } catch (error) {
      respondJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }
  if (method === "GET" && p === "/api/strays") {
    respondJson(response, 200, { strays: await deps.ops.listStrayPanes() });
    return true;
  }
  const strayMatch = p.match(/^\/api\/strays\/([^/]+)\/end$/);
  if (strayMatch && method === "POST") {
    respondJson(response, 200, await deps.ops.endStrayPane(strayMatch[1]));
    return true;
  }
  // ENDPOINT RESTORE: rewind an agent in place to any checkpoint (+ undo).
  const restoreMatch = p.match(/^\/api\/agents\/([^/]+)\/restore$/);
  if (restoreMatch && method === "POST") {
    const body = await readJson<{ checkpointIndex?: number; targetSessionId?: string }>(request);
    const index = Number(body.checkpointIndex);
    if (!Number.isInteger(index) || index < 1) {
      respondJson(response, 400, { error: "checkpointIndex must be a positive integer" });
      return true;
    }
    // Lineage reach: the segment the index is counted in. Accepted here from
    // day one so a phone client sending it can never be silently rewound in
    // the WRONG segment by a server that dropped the field; the executor
    // validates the shape and refuses malformed ids.
    const target = typeof body.targetSessionId === "string" ? body.targetSessionId : undefined;
    try {
      respondJson(response, 200, await deps.restoreCheckpoint(restoreMatch[1], index, target));
    } catch (error) {
      respondJson(response, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }
  const undoRestoreMatch = p.match(/^\/api\/agents\/([^/]+)\/restore\/undo$/);
  if (undoRestoreMatch && method === "POST") {
    try {
      respondJson(response, 200, await deps.undoRestore(undoRestoreMatch[1]));
    } catch (error) {
      respondJson(response, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }
  // V4 §3: attach-free dispatch. The one route the protocol lacked — give an
  // agent work without a terminal open on it. 202 + a dispatch id; the answer
  // arrives at GET /api/dispatches/:id, correlated through the turn that
  // answered it. Absent dep = the engine is not wired, which is a 503 rather
  // than a silent 404 on a route the catalog advertises. Writing, so the C1
  // choke point above has already demanded the pairing token — the same
  // admission every other mutating route here gets, nothing extra.
  const dispatchMatch = p.match(/^\/api\/agents\/([^/]+)\/dispatch$/);
  if (dispatchMatch && method === "POST") {
    if (!deps.dispatch) {
      respondJson(response, 503, { error: "dispatch is not available" });
      return true;
    }
    const body = await readJson<{
      brief?: string;
      text?: string;
      idempotencyKey?: string;
    }>(request);
    // The consumer principal comes from the AUTH that admitted this request,
    // never from the body — a body field would let any admitted caller wear
    // any tenant's identity, and the principal scopes idempotency and record
    // visibility. Today the only write credential is the pairing token (the
    // C1 choke point already refused everything else), so every admitted
    // producer is the owner; S4 swaps this derivation for per-consumer
    // credentials, and inherits the seam — inject, never parse.
    const principal = "owner";
    const result = await deps.dispatch.dispatch(dispatchMatch[1], {
      brief: body.brief,
      text: body.text,
      idempotencyKey: body.idempotencyKey,
      consumer: principal,
    });
    respondJson(response, result.status, result.body);
    return true;
  }
  const dispatchGetMatch = p.match(/^\/api\/dispatches\/([^/]+)$/);
  if (dispatchGetMatch && method === "GET") {
    // The choke point fires on non-GET only, so without this the read would be
    // open on the 0.0.0.0 listener: any id, from anyone on the LAN, described
    // commissioned work at a named agent. Same exposure argument as
    // /api/board, but scoped to the PAIRING token: following a dispatch is
    // part of commissioning work, and the wall's read-only token covers the
    // curated projections, not this. 403 rather than 401 when the read-only
    // token is presented — the credential is known, its scope is not enough.
    if (deps.pairingToken && !hasPairing) {
      respondJson(response, hasReadOnly ? 403 : 401, {
        error: hasReadOnly
          ? "Forbidden — dispatches require the pairing token."
          : "Unauthorized — dispatches require the pairing token.",
      });
      return true;
    }
    if (!deps.dispatch) {
      respondJson(response, 503, { error: "dispatch is not available" });
      return true;
    }
    // Same derivation as the POST: the requester principal is what the auth
    // says, and the pairing token is the owner. lookup() 404s a foreign
    // principal's id — never 403 — so the read cannot confirm that somebody
    // else's dispatch exists.
    const result = deps.dispatch.lookup(dispatchGetMatch[1], "owner");
    respondJson(response, result.status, result.body);
    return true;
  }
  const recoverMatch = p.match(/^\/api\/agents\/([^/]+)\/recover$/);
  if (recoverMatch && method === "POST") {
    try {
      respondJson(response, 200, deps.recoverAgent(recoverMatch[1]));
    } catch (error) {
      respondJson(response, 400, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }

  return false;
}

/** ?workspaceId=&type=&since=&until=&limit= — all optional. */
/** How many types one query may name, and how long one type may be. */
const QUERY_TYPES_MAX = 32;
const QUERY_TYPE_LENGTH_MAX = 64;

export function parseEventQuery(params: URLSearchParams): EventQuery {
  const num = (key: string): number | undefined => {
    const raw = params.get(key);
    const parsed = raw === null ? NaN : Number(raw);
    return Number.isFinite(parsed) ? parsed : undefined;
  };
  return {
    workspaceId: params.get("workspaceId") ?? undefined,
    type: params.get("type") ?? undefined,
    // A few types at once (the HITL bar's boot read): one round trip, not one per type.
    types: typesOf(params.get("types")),
    since: num("since"),
    until: num("until"),
    limit: num("limit"),
    // The newest N of each listed type (the HITL bar's boot read): a positive count, else none.
    limitPerType: positiveCount(num("limitPerType")),
    // One row a card, its newest (the Shelf's order).
    ...(params.get("latestPerEntity") === "true" ? { latestPerEntity: true } : {}),
  };
}

function positiveCount(n: number | undefined): number | undefined {
  return n !== undefined && Number.isInteger(n) && n > 0 ? n : undefined;
}

function typesOf(raw: string | null): string[] | undefined {
  if (raw === null) return undefined;
  const types = raw
    .split(",")
    .map((one) => one.trim())
    .filter((one) => one.length > 0 && one.length <= QUERY_TYPE_LENGTH_MAX)
    .slice(0, QUERY_TYPES_MAX);
  return types.length > 0 ? types : undefined;
}

/** A canvas position off the wire, or nothing — never a NaN the canvas cannot place. */
function servePosition(value: unknown): { x: number; y: number } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const at = value as { x?: unknown; y?: unknown };
  return Number.isFinite(at.x) && Number.isFinite(at.y)
    ? { x: at.x as number, y: at.y as number }
    : undefined;
}

/** The receipt the gate sheet took, in its exact shape, or nothing. */
function servePaid(
  value: unknown,
): { price: string; asset: string; rail: "x402" | "stripe" } | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const paid = value as { price?: unknown; asset?: unknown; rail?: unknown };
  if (typeof paid.price !== "string" || typeof paid.asset !== "string") return undefined;
  if (paid.rail !== "x402" && paid.rail !== "stripe") return undefined;
  return { price: paid.price.slice(0, 32), asset: paid.asset.slice(0, 16), rail: paid.rail };
}
