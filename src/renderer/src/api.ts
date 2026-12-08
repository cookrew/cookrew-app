import type { HarnessId } from "../../shared/harness-catalog";
import type { HitlMark } from '../../shared/hitl-book'
import type { BrowserHandoff, HandBack } from '../../shared/browser-handoff'
import type { Guide } from '../../shared/guide'
import type { AgentPageRow } from "../../shared/agents-page"
import type { LaunchSaveResult, LaunchStatus, LaunchValues, LiveValues } from '../../shared/launch-settings'
import type { MenuAct } from '../../shared/wait-choice'
import type { FirstRunStage, FirstTask } from '../../shared/first-run'
import type { AccessSimpleAnswer, AccessState, EndpointField, EndpointInput } from '../../shared/agent-access'
import type { PreflightRow } from '../../shared/preflight'
import type { SetupLineAsk, SetupLineNow, SetupLineRun, SetupStart } from '../../shared/setup-line'
import type { UseSourceList, UseSourceOpened, UseSourcePick, UseSourceSettings } from '../../shared/use-sources'
import type { RemoteAccess, RemoteAnswer, RemoteHostView } from '../../shared/remote-access'
import type { StrayPane } from '../../shared/stray-pane'
import type { LaunchFailure } from '../../shared/launch-failure'
import type { TelemetryStatus } from '../../shared/funnel-events'
import type { OpenBrowserStream } from './stream-line'
import type { WatchCode, WatchInvite, WatchState } from './watch-code'
import type { PhoneInvite, PhonePendingResult } from '../../shared/join-code'
import type { ImageBytes, ImageRef } from '../../shared/prompt-images'
import type { DeepLink } from '../../shared/deep-link'
import type { AnsweredRow, QueueRow, RowAction } from '../../shared/account-requests'
import type { CardRoute, CardRouteState, RouteState } from '../../shared/route';
import type { ShareIssueAnswer, ShareListAnswer, ShareResolveAnswer, ShareRevokeAnswer } from '../../shared/share-devices';
import type { MagpieRemoteList } from '../../shared/remote-magpie';
import type { SandboxAnswer, SandboxRow } from '../../shared/sandbox';
import type { RoomInvite, RoomInvitePreview } from '../../shared/room-invites'
import type { RoomView } from '../../shared/rooms'
import type { RoomsWire } from '../../shared/rooms-answer'
import type { ModelUsage, ProviderOffer as CloudProviderOffer, SandboxOrder } from '../../shared/cloud';
import type { CloudAnswer, CloudModelsStatus } from '../../shared/cloud-words';
import type { ChatAnswer, ChatRoomRead, CollabNow, RoomRow } from '../../shared/room-chat';
import type { MemberBrowse, MemberCards, MemberGrants, MemberNote, MemberThumb } from '../../shared/room-cards';
import type { RoomMessage } from '../../shared/room';
import type { ShareApplyAnswer, ShareRecordView, ShareReviewAnswer, ShareStartAnswer } from '../../shared/sandbox-share';
import type { AgentTuning, AgentTuningState, TuneKnob } from '../../shared/agent-tuning'
import type { SubagentInfo } from '../../shared/subagents'
import type { MonitorInfo } from '../../shared/monitors'
import type { LaunchOffer, LaunchTune } from '../../shared/launch-tune'
import type { TranslateResult } from '../../shared/translate'
import type { WorkspaceCheck, WorkspaceRemovePlan } from '../../shared/workspace-door'
import type { RenameOutcome } from '../../shared/rename-plan'
import type { Surface as SousSurface } from '../../shared/sous-intent'
import type { SousCommandResult } from '../../main/sous-control'
import type { InboxRow } from '../../shared/inbox-rank'
import type { Alternate } from '../../shared/sous-decide'
import type { ListenEvent } from '../../main/listen'
import type { UiCommandEvent } from '../../shared/sous-ui'
import type {
  LaneInfo,
  LandResult,
  AgentRole,
  CanvasNode,
  Connection,
  GitInfo,
  TeamForkSpec,
  TeamClipStatus,
  TeamCopyResult,
  TeamMeta,
  WorkspaceList,
  WorkspaceMeta,
  WorkspaceState,
  RecoverResult,
  RestoreResult,
} from "../../shared/model";
import type { SecretListing } from "../../shared/secret-slot";
import type { TerminalActivity, TurnRecord } from "../../shared/turn";
import type { TurnMatch } from "../../shared/turn-search";
import type { TraceBoundaryMarker } from "../../shared/trace-blocks";
import type { DoorTranscriptState } from "../../shared/door-transcript-state";
import type { BoardRow, BoardSummary } from "../../shared/board";
import type { VersionPinRecord } from "../../shared/version-pin";
import type { FleetEvent } from "../../shared/fleet";
import type { UnlockAnswer as MacUnlockAnswer, UnlockBegin } from "../../shared/remote-unlock";
import type { GrantAsked, GrantDone, GrantList, GrantRefusal, GrantStatus } from "../../shared/unlock-grant";
import type { AccountMachines } from "../../shared/zoom-fleet";
import type { RemoteMachineAnswer } from "../../shared/remote-machine-calls";
import type { MachineBlock } from "./relay-machine-call";
import type { ServedPaymentRail } from "../../shared/served-payment-rails";
import type { ServeTransport } from "../../shared/serve-transport";
import type {
  PaymentConfigReply,
  ServedPaymentStatus,
} from "../../shared/served-payment-config";
import type {
  AccountDevice,
  AccountProfile,
  AccountRefusal,
  AccountResult,
  AccountStatus,
  AdmittedPhone,
  ApprovalAsked,
  PairingHandout,
  ProviderSignInAnswer,
  SignInAnswer,
  UsernameCheck,
} from "../../shared/account-v2";
import type { ProviderId, ProviderOffer } from "../../shared/oauth";
import type {
  ApprovalDecision,
  ApprovalRequest,
  FactorsView,
  PasskeySummary,
  TotpEnrolment,
} from "../../shared/account-approvals";
import type {
  SeatFace,
  SeatsSurface,
  ServedCallersRow,
} from "../../shared/seats";

/**
 * What `accountUnlock` answers. The lock's own outcome, plus whether the
 * password it was given also bought a fresh session — see account-ipc.ts,
 * where the fold is argued.
 */
export type UnlockAnswer =
  | { ok: true; sessionRenewed?: boolean }
  | { ok: false; reason: "wrong"; triesLeft: number }
  | { ok: false; reason: "paused"; pausedForMs: number }
  | { ok: false; reason: "no-account" }
  /**
   * v3 (D8): the first lock of a Mac that joined by a code. There is no local
   * verifier yet, so cookrew.dev is asked — and this arm is what comes back
   * when the answer was not about the password at all (a dead socket, a rate
   * limit). It carries the registry's refusal; the lock screen says it.
   */
  | { ok: false; reason: "unproven"; refusal: AccountRefusal; message?: string };


/**
 * GET /api/board's payload, mirrored here rather than imported from main —
 * the renderer must not reach into src/main. Structurally identical to
 * BoardSnapshot in main/board-index.ts.
 */
export interface BoardSnapshotLike {
  rows: BoardRow[];
  summary: BoardSummary;
  activeWorkspaceId: string;
}

/** A served door's public face, as the import sheet previews it. */
/** One team in an owner's list. `link` is what Import takes, built by main. */
export interface BrowsedTeam {
  title: string;
  door: string;
  agents: number;
  access: 'account' | 'paid';
  priceUsd?: string;
  live: boolean;
  link: string;
}

export interface ServeFacePreview {
  name: string;
  serviceId: string;
  slug: string;
  door: string;
  access: 'account' | 'paid';
  priceUsd?: string;
  version: number;
  agents: number;
  /** Which rails this door takes money on. Empty means it cannot sell today. */
  paymentRails: readonly ('x402' | 'stripe')[];
}

/** One way a door will take money, with the terms it quoted for that rail. */
export type ServeRail =
  | {
      rail: 'x402';
      price: string;
      asset: string;
      chain: string;
      payTo: string;
      expiry: number;
      /**
       * Every signed field of this quote, as main keyed it (shared/x402-terms.ts).
       * The sheet sends it back with the PAY press: the wallet signs only the
       * terms the surface that was pressed actually displayed.
       */
      shown: string;
    }
  | { rail: 'stripe'; price: string; asset: 'USD'; chain: 'Stripe'; expiry: number };

/** What a door is saying, in the gate sheet's vocabulary. */
export type ServePhase =
  /** No account on this Mac: a listed door cannot be asked until there is one. */
  | { kind: 'identify' }
  | { kind: 'open' }
  | { kind: 'pay'; rails: ServeRail[] }
  | { kind: 'denied'; reason: string; retryable: boolean }
  | { kind: 'gone' }
  | { kind: 'error'; status: number };

export interface CookrewApi {
  getWorkspace: () => Promise<WorkspaceState>;
  onWorkspaceState: (cb: (state: WorkspaceState) => void) => () => void;
  translateHost: () => Promise<string | null>;
  translateCheckpoint: (text: string, language: string) => Promise<TranslateResult>;
  listWorkspaces: () => Promise<WorkspaceList>;
  /** team: create pre-populated from a saved team template (FEATURE 1). */
  createWorkspace: (
    name: string,
    dir: string,
    team?: string,
  ) => Promise<WorkspaceMeta>;
  /**
   * Import a template as a SESSION: one workspace, one orch terminal that
   * reaches the served crew over HTTP. Replaces "paste the whole team" — a
   * caller enters through the orchestrator. `target` omitted = local import
   * (the orch points at this app's own listener).
   */
  templateImport: (
    team: string,
    position?: { x: number; y: number },
  ) => Promise<WorkspaceMeta>;
  /**
   * R30 share-on-save. `serve` publishes the saved team under a derived slug
   * and answers the address to hand out; the owner-only surface, never HTTP.
   */
  servingServe: (input: {
    templateId: string;
    access: 'account' | 'paid';
    priceUsd?: string;
    /** The face's words — see shared/served-face-shape.ts for the bounds. */
    summary?: string;
    tags?: readonly string[];
  }) => Promise<
    | { ok: true; serviceId: string; slug: string; address: string }
    | { ok: false; reason: string }
  >;
  servingStop: (serviceId: string) => Promise<{ ok: boolean }>;
  servingPaymentStatus: () => Promise<ServedPaymentStatus>;
  servingSetPayTo: (payTo: string) => Promise<PaymentConfigReply>;
  servingSetStripeSecret: (secret: string) => Promise<PaymentConfigReply>;
  servingList: () => Promise<
    readonly {
      serviceId: string;
      templateId: string;
      slug: string;
      access: 'account' | 'paid';
      priceUsd?: string;
      address: string;
      /** How far that address carries — see shared/serve-transport. */
      transport: ServeTransport;
      paymentRails: readonly ServedPaymentRail[];
    }[]
  >;
  /**
   * D14 · the doors this Mac lost to another of the account's (V3-18). Asked
   * for on mount and pushed on every move, so a window that was shut when it
   * happened still finds the sentence waiting.
   */
  servingMoved?: () => Promise<readonly { slug: string; team: string; by: string; at: number }[]>;
  onServingMoved?: (
    listener: (door: { slug: string; team: string; by: string }) => void,
  ) => () => void;
  /** TAKE IT BACK — dial the same door again, superseding whoever holds it. */
  servingTakeBack?: (
    slug: string,
  ) => Promise<{ ok: true; address: string; name: string } | { ok: false; reason: string }>;
  /** Let the sentence go without taking the door back. */
  servingMovedClear?: (slug: string) => Promise<{ ok: boolean }>;
  servingSessions: () => Promise<
    readonly {
      sessionId: string;
      serviceId: string;
      caller: string;
      workspaceName: string;
      version: number;
    }[]
  >;
  servingEnd: (sessionId: string) => Promise<{ stopped: number }>;
  /** Read a served door's public face — free, commits nothing. */
  serveInspect: (
    link: string,
  ) => Promise<
    | { ok: true; target: { origin: string; slug: string }; face: ServeFacePreview }
    | { ok: false; reason: string }
  >;
  /**
   * Browse an OWNER — the teams one account is serving.
   *
   * The sheet takes a team's address, which assumes you already have one. A
   * person is handed a name at least as often, and this is the path from one
   * to the other without copying a second address out of a web page by hand.
   */
  serveBrowse: (
    link: string,
  ) => Promise<
    | { ok: true; handle: string; teams: BrowsedTeam[] }
    | { ok: false; reason: string }
  >;
  /** Import: place ONE orch interface card for the served team. */
  serveImport: (
    link: string,
    position?: { x: number; y: number },
    /** What was paid at the gate, so the card can say so and the close
     *  prompt can quote it back. Absent on a free door. */
    paid?: { price: string; asset: string; rail: 'x402' | 'stripe' },
    // `node` is narrowed to what the canvas needs to go and FRAME it: the
    // card is placed at coordinates unrelated to where the person is looking,
    // and a placement they cannot see reads as a failure.
  ) => Promise<
    | {
        ok: true;
        node: { id: string; position: { x: number; y: number }; size?: { width: number; height: number } };
      }
    | { ok: false; reason: string }
  >;
  /**
   * Ask the door what it wants. The Bearer stays in main. `door` says which
   * walk main took: `install` (a listed team, entered as the account — the
   * team, its owner and this Mac's account come with it) or `direct` (an
   * unlisted door, this Mac's own key).
   *
   * `intent: 'buy'` is the seat step's BUY A SEAT press, and only that: the
   * listed walk is taken with a token that carries no seat, so the door
   * answers with its price and rails (the `pay` phase) instead of `no_seat`.
   * Nothing is charged by asking.
   */
  serveGate: (
    link: string,
    intent?: 'buy',
  ) => Promise<
    | {
        ok: true;
        door: 'install' | 'direct';
        phase: ServePhase;
        wallet: { address: string } | null;
        /** The published `@owner/team`, on the install walk. */
        team?: string;
        /** The owner's handle, no `@`, on the install walk. */
        owner?: string;
        /** The username this Mac is signed in as, when known. */
        account?: string | null;
        seat?: string | null;
        /**
         * A card payment started earlier for this door is STILL OPEN: unpaid
         * and still payable. The sheet resumes that one (main hands back the
         * same page for it) and never starts another beside it.
         */
        card?: { session: string; url: string; startedAt: number; price: string };
        /** A card payment started earlier had landed: the phase is `open`, and this is its receipt. */
        settled?: { price: string; asset: string; rail: 'x402' | 'stripe' };
      }
    | {
        ok: false;
        reason: string;
        detail?: string;
        /** A card payment stands even though the door could not be asked: the sheet keeps to it. */
        card?: { session: string; url: string; startedAt: number; price: string };
      }
  >;
  /**
   * Start a card payment: opens hosted Checkout in the real browser. While a
   * payment for this door is already in flight, main hands back THAT session
   * (`resumed`) instead of making a new one. `startedAt` is main's clock for
   * when the door handed the session out.
   */
  serveCheckout: (
    link: string,
  ) => Promise<
    | { ok: true; session: string; url: string; startedAt?: number; resumed?: boolean }
    | { ok: false; reason: string; detail?: string }
  >;
  /**
   * Present a payment on one rail and be admitted. For the wallet rail,
   * `shown` is the key of the terms THIS surface displayed (ServeRail.shown):
   * main signs only if the door's quote at the press is still exactly that.
   */
  serveSettle: (
    link: string,
    rail: 'x402' | 'stripe',
    session?: string,
    shown?: string,
  ) => Promise<
    | {
        ok: true;
        phase: ServePhase;
        /** Card rail: whether main still holds a payment in flight for this door after this answer. */
        standing?: boolean;
      }
    | {
        ok: false;
        reason: string;
        detail?: string;
        /** Wallet rail refused because this card payment is in flight (`card-in-flight`). */
        card?: { session: string; url: string; startedAt: number; price: string };
      }
  >;
  switchWorkspace: (id: string) => Promise<WorkspaceList>;
  /** Photograph the canvas as it is now (the screen wall). */
  snapWorkspace: (rect: { x: number; y: number; width: number; height: number }) => Promise<boolean>;
  /** Every workspace's picture, as data URLs, read on demand. */
  workspaceShots: () => Promise<Record<string, { src: string; at: number }>>;
  /** Whether the terminals' herdr server predates this macOS login (main/terminal-session.ts). */
  terminalSession?: () => Promise<{ stale: boolean; serverPid: number | null; serverStartedAt: number | null; loginAt: number | null }>;
  renameWorkspace: (id: string, name: string) => Promise<WorkspaceList>;
  /** The owner's one-line brief (shared/workspace-brief.ts); '' clears it. Rejects an invalid one. */
  setWorkspaceBrief: (id: string, brief: string) => Promise<WorkspaceList>;
  /** The workspace's mark; rejects anything but one short mark. */
  setWorkspaceIcon: (id: string, icon: string) => Promise<WorkspaceList>;
  /** What a new workspace would be told before it exists; makes nothing. */
  checkWorkspace: (name: string, dir: string) => Promise<WorkspaceCheck>;
  /** What removing it stops, deletes and leaves, said before it is done. */
  workspaceRemovePlan: (id: string) => Promise<WorkspaceRemovePlan>;
  /** Workspace v2: remove workspace, multi-directory, per-terminal cwd, git. */
  removeWorkspace: (id: string, options?: { worktree?: boolean }) => Promise<WorkspaceList>;
  addWorkspaceDir: (id: string, dir: string) => Promise<WorkspaceList>;
  removeWorkspaceDir: (id: string, dir: string) => Promise<WorkspaceList>;
  setPrimaryDir: (id: string, dir: string) => Promise<WorkspaceList>;
  setTerminalCwd: (nodeId: string, dir: string) => Promise<CanvasNode>;
  /** Native directory picker (desktop only; null elsewhere/cancelled). */
  pickDir: () => Promise<string | null>;
  /** Git state of a directory; null when unavailable (demo). */
  gitInfo: (dir: string) => Promise<GitInfo | null>;
  /**
   * LANES (main/lanes.ts): every worktree of the repo `dir` is in; cut a lane
   * for an agent and move it there; LAND it (base into the lane, gate, then
   * fast-forward the shared tree); drop it; and the AUTO-LAND switch. The
   * demo answers an empty list and refuses the rest.
   */
  laneList: (dir: string) => Promise<LaneInfo[]>;
  laneOpen: (nodeId: string, name: string) => Promise<CanvasNode>;
  laneLand: (nodeId: string, opts?: { close?: boolean; gate?: string[] | null }) => Promise<LandResult>;
  laneClose: (nodeId: string, force?: boolean) => Promise<CanvasNode>;
  laneAuto: (nodeId: string, on: boolean) => Promise<CanvasNode>;
  onWorkspaceList: (cb: (list: WorkspaceList) => void) => () => void;
  addNode: (node: CanvasNode) => Promise<CanvasNode>;
  updateNode: (
    id: string,
    patch: Partial<CanvasNode>,
  ) => Promise<CanvasNode | undefined>;
  /**
   * The owner's rename by hand (main/agent-rename.ts · renameByHand): the
   * same path as `cookrew rename`. Answers a refusal (a clash, an empty
   * name) as an outcome, never a throw; the name it pins is never Sous's.
   */
  renameNode: (id: string, name: string) => Promise<RenameOutcome>;
  removeNode: (id: string) => Promise<void>;
  connectNodes: (a: string, b: string) => Promise<Connection>;
  /** Two agents swap places in a workspace's crew, on the machine (POST /api/workspaces/<id>/crew-swap); absent from an older surface. */
  swapCrew?: (workspaceId: string, a: string, b: string) => Promise<{ slots: Record<string, string> }>;
  disconnect: (connId: string) => Promise<void>;
  /** `launch`: what a new agent of the preset can start on (main/launch-offers.ts); absent from an older main. */
  listPresets: () => Promise<{ name: string; command: string; launch?: LaunchOffer | null }[]>;
  /**
   * Version pins for a terminal (§10) — the rail's third marker class. Asked
   * per terminal because a pin belongs to a transcript, not to a workspace.
   */
  listPins: (terminalId: string) => Promise<VersionPinRecord[]>;
  /**
   * The window picker (use/SourcePicker.tsx): this machine's windows and
   * displays, a pick that makes or re-points a card, and the page of a missing
   * grant. A phone reaches the same service over /api/use/sources.
   */
  useSources?: () => Promise<UseSourceList>;
  /** A screen card's session ended: its picture goes too. */
  onUseRested?: (cb: (card: string) => void) => () => void;
  openUseSource?: (pick: UseSourcePick) => Promise<UseSourceOpened>;
  /** The grant's page on the Mac. From a phone this opens it there, for later. */
  openScreenSettings?: (pane?: 'screen' | 'accessibility') => Promise<UseSourceSettings>;
  remoteAccess?: () => Promise<RemoteAccess | { ok: false; error: string }>;
  remoteControl?: (ask: { card: string; on: boolean; endSession?: true }) => Promise<RemoteAnswer>;
  remoteRestart?: () => Promise<RemoteAnswer>;
  remoteWake?: () => Promise<RemoteAnswer>;
  /** A phone's way to a locked Mac (use/unlock-flow.ts). The desktop has neither. */
  remoteUnlockBegin?: () => Promise<UnlockBegin>;
  remoteUnlock?: (sealed: string) => Promise<MacUnlockAnswer>;
  /** Setting up unlock from this device (use/unlock-grant-flow.ts). The desktop has none: it is the Mac. */
  unlockGrantAsk?: (commit: string) => Promise<GrantAsked | GrantRefusal>;
  unlockGrantReveal?: (id: string, key: string, nonce: string) => Promise<GrantDone | GrantRefusal>;
  unlockGrantStatus?: (id: string) => Promise<GrantStatus | GrantRefusal>;
  /** Only answered on a page the Mac served itself; a relayed page asks inside its sealed session. */
  unlockGrantPending?: () => Promise<GrantList | GrantRefusal>;
  unlockGrantDecide?: (id: string, allow: boolean) => Promise<GrantDone | GrantRefusal>;
  /** How many devices wait to be allowed to unlock this Mac. */
  onUnlockGrants?: (cb: (waiting: number) => void) => () => void;
  /** The machine switch. The Mac's own window only: there is no route, so a phone has no such method. */
  setRemoteSwitch?: (on: boolean) => Promise<RemoteAnswer>;
  stopRemote?: () => Promise<RemoteAnswer>;
  remoteHost?: () => Promise<RemoteHostView>;
  onRemoteHost?: (cb: (view: RemoteHostView) => void) => () => void;
  createTerminal: (opts: {
    name: string;
    preset: string;
    position: { x: number; y: number };
    orch: boolean;
    /** Boot from a saved role (rolePrompt injected once the TUI is quiet). */
    roleName?: string;
    /** Its first prompt, submitted once the TUI is quiet. */
    prompt?: string;
    /** `name` is a stand-in read off `prompt`: Sous names the card once it answers. */
    autoName?: boolean;
    /** A person's first task: held until the composer is drawn, never typed blind (main/first-task.ts). */
    patient?: boolean;
    /** The model and effort it starts on, as launch flags (shared/launch-tune). */
    tune?: LaunchTune;
  }) => Promise<CanvasNode>;
  /**
   * Resolve dropped/picked File objects to absolute paths on the machine
   * running the agents: the Electron bridge reads the local path, the remote
   * (phone) api uploads the bytes first. Callers paste the returned paths.
   */
  attachFiles: (files: File[]) => Promise<string[]>;
  saveAttachmentBytes: (name: string, bytes: Uint8Array) => Promise<string>;
  /** A prompt's picture (shared/prompt-images.ts), or null when there is none to show. */
  readImage: (ref: ImageRef) => Promise<ImageBytes | null>;
  /** Native multi-file picker (desktop only; returns [] elsewhere). */
  pickFiles: () => Promise<string[]>;
  ptyInput: (terminalId: string, data: string) => void;
  /** An answer to a waiting agent's menu, checked against its screen (main/menu-answer.ts). */
  answerMenu: (terminalId: string, answer: { menu: string; brief?: string; act: MenuAct }) => Promise<{ ok: true } | { ok: false; reason: 'moved' | 'refused' }>;
  /**
   * THE DIALS (shared/agent-tuning): what the agent's last reply ran at, and
   * turning one.
   *
   * BOTH REAL TRANSPORTS CARRY THESE — the Electron bridge over IPC and the
   * remote (phone) api over /api/tuning + /api/terminal/:id/tune. Optional on
   * the type only so the demo api and any bridge older than this feature go
   * without: the rail and the tag then draw nothing instead of throwing. It is
   * NOT a statement that the phone should not have them. The phone is the
   * owner's own canvas in their own hand; a card that is a line into someone
   * ELSE's session is a different thing and the rail refuses that separately.
   */
  terminalTuning?: (terminalId: string) => Promise<AgentTuningState>;
  /**
   * The whole fleet's dials in one call — the per-card tag is drawn for the
   * roster too, which spans workspaces that are not loaded. Ids with nothing
   * recorded are simply absent, so a card draws no tag rather than a blank.
   */
  listTuning?: () => Promise<Record<string, AgentTuning>>;
  /**
   * Every card's subagents this turn (src/shared/subagents.ts), then the same
   * change-gated rows on each change; an empty list means a card's are gone.
   * Optional: a bridge without them draws every agent as it always did.
   */
  listSubagents?: () => Promise<Record<string, SubagentInfo[]>>;
  onTerminalSubagents?: (cb: (row: { terminalId: string; subagents: SubagentInfo[] }) => void) => () => void;
  /** Every card's lists at once (a phone's stream opening, or coming back): they replace what is held. */
  onSubagentsSnapshot?: (cb: (lists: Record<string, SubagentInfo[]>) => void) => () => void;
  /**
   * Every card's LIVE monitors (Claude's Monitor tool: Claude's own records,
   * subagents.ts · mainSignalsOf), then the same change-gated rows. A card with
   * one is watching, not resting. Optional: a bridge without them draws none.
   */
  listMonitors?: () => Promise<Record<string, MonitorInfo[]>>;
  onTerminalMonitors?: (cb: (row: { terminalId: string; monitors: MonitorInfo[] }) => void) => () => void;
  /** Every card's live monitors at once (a phone's stream opening, or coming back): they replace what is held. */
  onMonitorsSnapshot?: (cb: (lists: Record<string, MonitorInfo[]>) => void) => () => void;
  onTerminalTuning?: (
    cb: (row: { terminalId: string; tuning: AgentTuning }) => void
  ) => () => void;
  tuneTerminal?: (
    terminalId: string,
    knob: TuneKnob,
    value: string
  ) => Promise<{ ok: true } | { ok: false; reason: string }>;
  ptyResize: (terminalId: string, cols: number, rows: number) => void;
  /** Scroll the terminal view to a past ask's line; null returns to live. */
  ptyJump: (terminalId: string, text: string | null) => void;
  /** Acknowledge-on-view: user is looking at this terminal's result. */
  turnSeen: (terminalId: string) => void;
  /**
   * The HITL book's starting point on this machine (main/hitl-marks.ts): changes
   * at or before it are not news. Set once, the first time any surface asks.
   * Optional: an older machine has none (zoom/bar-seen.ts falls back).
   */
  hitlCutoff?: () => Promise<number>;
  /**
   * This machine's HITL book, folded and compacted (shared/hitl-book.ts ·
   * compactBook): its starting point and the owner's marks as rows. Optional:
   * an older machine has none (zoom/bar-seen.ts asks hitlCutoff then).
   */
  hitlBook?: () => Promise<{ cutoff: number; rows: unknown[] }>;
  /**
   * The owner's marks on the bar's faces (shared/hitl-book.ts: a look, a wait
   * dismissed, a face put off), written to this machine's log. Returns how many.
   */
  hitlMarks?: (marks: HitlMark[]) => Promise<number>;
  /**
   * Browser cards agents handed to the person (cookrew browser handoff): the
   * HITL bar's "needs you in the browser", and the card's hand-back bar.
   * Optional: an older machine has none, and then there are none.
   */
  browserHandoffs?: () => Promise<BrowserHandoff[]>;
  onBrowserHandoffs?: (cb: (list: BrowserHandoff[]) => void) => () => void;
  /** The person hands the card back to the agent: done, or declined. */
  handBack?: (cardId: string, outcome: HandBack) => Promise<{ ok: boolean }>;
  /** A card's address and that one site's cookies, for the phone app's native page (card-signin.ts). */
  cardSignin?: (cardId: string) => Promise<{ url: string; cookies: unknown[] }>;
  /** What the site held when the phone app's page closed: back to the card and the owner's sign-ins. */
  saveCardSignin?: (cardId: string, cookies: unknown[]) => Promise<{ saved?: number; reason?: string }>;
  /** Guides an agent raised into the HITL box (guide-book.ts): walk-throughs, one step at a time. */
  guides?: () => Promise<Guide[]>;
  onGuides?: (cb: (list: Guide[]) => void) => () => void;
  /** The person moved on or finished a guide; the answer is the list after it. */
  guideAct?: (id: string, act: 'next' | 'done') => Promise<Guide[]>;
  /** One request to the Mac's own 127.0.0.1:<port>, for the phone app (loopback-forward.ts); bodies in base64. */
  loopbackFetch?: (port: number, request: { method: string; path: string; headers: [string, string][]; body?: string }) => Promise<{ status: number; headers: [string, string][]; body: string }>;
  /**
   * Stream a terminal's output. `onHello` (optional) fires once PER ATTACH,
   * before that attach's first byte, with the mirror's geometry: the replay
   * frame's wrapping is baked in at those columns, and herdr's deltas address
   * the cursor absolutely against them, so a viewer must adopt that size
   * before applying anything. Transports that cannot report it simply never
   * call it.
   *
   * Per attach, not per call: a self-healing transport reconnects under a
   * live viewer and says hello again, and callers READ that repeat — it is
   * how the overlay knows to force a repaint of a mirror that may have been
   * rebuilt while the link was down. A transport that reconnects silently
   * would leave that viewer looking at an empty screen.
   */
  ptyAttach: (
    terminalId: string,
    onData: (data: string) => void,
    onHello?: (geometry: { cols: number; rows: number }) => void
  ) => () => void;
  /**
   * Ask for this viewer's live terminal to be re-sent WITH the pane's history
   * (PtySession.seedFrame), so it scrolls locally. Arrives on the attach's own
   * data stream, ending in the seed marker for `nonce`. False: no history
   * here (the backend cannot read it, or the stream is not attached).
   */
  ptySeed?: (terminalId: string, nonce: string, lines: number) => Promise<boolean>;
  listActivity: () => Promise<TerminalActivity[]>;
  onTerminalActivity: (cb: (activity: TerminalActivity) => void) => () => void;
  /**
   * Observability event log (observability-event-log-spec): global mutation
   * stream, filtered history/count queries, and the durable agent roster.
   * Optional — the demo api lacks them; consumers feature-detect (EventToast).
   */
  onEvent?: (cb: (event: unknown) => void) => () => void;
  /** Desktop notifications on or off (main/notifier.ts); absent off the desktop. */
  getNotifications?: () => Promise<boolean>;
  setNotifications?: (on: boolean) => Promise<boolean>;
  /** A notification was clicked: open its agent or artifact, in its workspace (zoom/note-open.ts reads the target). */
  onHitlOpen?: (cb: (target: unknown) => void) => () => void;
  /** Another machine's card needs the owner: said as a desktop notification (zoom/remote-notes.ts). */
  notifyRemote?: (notice: unknown) => void;
  /** It no longer does (answered, read, seen, gone): its notification comes down. */
  settleRemote?: (key: string, kind: 'agent' | 'item') => void;
  /**
   * The route program (shared/route.ts): is the Magpie gateway here, what it
   * serves, where each turn went; and one card's route. Optional and
   * feature-detected like the dials: a bridge without it draws no panel.
   */
  routeState?: () => Promise<RouteState>;
  /** The Agents page (AgentsSheet.tsx). Optional: an older main has none. */
  agentsPage?: () => Promise<AgentPageRow[]>;
  /** Open Magpie's own page for a harness (where its model is kept). */
  agentOpenMagpie?: (id: string) => Promise<{ ok: boolean; error?: string }>;
  routeSetDefault?: (model: string | null) => Promise<RouteState>;
  routeSetSharedMcp?: (on: boolean) => Promise<RouteState>;
  /** Owner-only: this computer's Magpie shared with the owner's other devices (main/route/share-keys.ts). */
  routeShareList?: () => Promise<ShareListAnswer | { ok: false; reason: string }>;
  routeShareIssue?: (input: { device: string; dailyUsd: number }) => Promise<ShareIssueAnswer | { ok: false; reason: string }>;
  routeShareRevoke?: (id: string) => Promise<ShareRevokeAnswer | { ok: false; reason: string }>;
  /** Revoke every key of a name a failed issue left behind, then check no add of it still runs (share-keys.ts). */
  routeShareResolve?: (name: string) => Promise<ShareResolveAnswer | { ok: false; reason: string }>;
  /** Clear a left-behind name once main allows it. */
  routeShareClear?: (name: string) => Promise<ShareRevokeAnswer | { ok: false; reason: string }>;
  /** The owner copied the key: main forgets its copy. */
  routeShareDone?: (id: string) => Promise<{ ok: true } | { ok: false; reason: string }>;
  /** The account's other desktops and which of their Magpies this computer uses (main/magpie-remote/setup.ts). */
  magpieRemoteList?: () => Promise<MagpieRemoteList | { ok: false; reason: string }>;
  /** Ask that desktop for a key over the seal and add its Magpie here. */
  magpieRemoteConnect?: (peer: string, name: string) => Promise<{ ok: true; providerId: string } | { ok: false; why: string } | { ok: false; reason: string }>;
  magpieRemoteDisconnect?: (peer: string) => Promise<{ ok: true } | { ok: false; why: string } | { ok: false; reason: string }>;
  /** This computer's sandbox devices (main/sandbox-host): null where it makes none. Optional — feature-detect. */
  sandboxList?: () => Promise<SandboxAnswer<SandboxRow[]> | null | { ok: false; reason: string }>;
  /** A new sandbox device here: a name and a first task, both optional. */
  sandboxCreate?: (input: { name?: string; firstTask?: string }) => Promise<SandboxAnswer<{ sandboxId: string; name: string }> | { ok: false; reason: string }>;
  sandboxDestroy?: (sandboxId: string) => Promise<SandboxAnswer<{ removedDevice: boolean }> | { ok: false; reason: string }>;
  /**
   * A room's invite links (shared/room-invites.ts · main/room-invites-ipc.ts), as whoever is signed in
   * here. The owner makes and takes back a link; any account looks one up and accepts it. A refusal keeps
   * the registry's code (`not_owner`, `invite_expired`, `room_ended`…); `reason: 'not_owner'` is the
   * sender guard (not the owner's window). Optional — feature-detect.
   */
  roomInvitesNew?: (roomId: string) => Promise<RoomsWire<RoomInvite> | { ok: false; reason: string }>;
  roomInvitesRevoke?: (roomId: string, token: string) => Promise<RoomsWire<true> | { ok: false; reason: string }>;
  roomInviteLookup?: (token: string) => Promise<RoomsWire<RoomInvitePreview> | { ok: false; reason: string }>;
  roomInviteAccept?: (token: string) => Promise<RoomsWire<RoomView> | { ok: false; reason: string }>;
  /** Cookrew Cloud models on this device (main/cloud/models.ts): on or off, never on by itself. Optional — feature-detect. */
  cloudModelsStatus?: () => Promise<CloudModelsStatus | { ok: false; reason: string }>;
  cloudModelsEnable?: () => Promise<CloudAnswer<CloudModelsStatus> | { ok: false; reason: string }>;
  cloudModelsDisable?: () => Promise<CloudAnswer<CloudModelsStatus> | { ok: false; reason: string }>;
  /** What the user's own allowance spent today, from the gateway. */
  cloudModelsUsage?: () => Promise<CloudAnswer<ModelUsage> | { ok: false; reason: string }>;
  /** Cloud sandboxes for this user (main/cloud/sandboxes.ts). Optional — feature-detect. */
  cloudSandboxProviders?: () => Promise<CloudAnswer<CloudProviderOffer[]> | { ok: false; reason: string }>;
  cloudSandboxOrder?: (input: { provider: string; name?: string; firstTask?: string }) => Promise<CloudAnswer<SandboxOrder> | { ok: false; reason: string }>;
  cloudSandboxOrders?: () => Promise<CloudAnswer<SandboxOrder[]> | { ok: false; reason: string }>;
  cloudSandboxEnd?: (id: string) => Promise<CloudAnswer<SandboxOrder | null> | { ok: false; reason: string }>;
  /** A workspace shared into a sandbox device of the account (main/sandbox-share). Optional — feature-detect. */
  shareStart?: (workspaceId: string, deviceId: string, options: { task?: string; replace?: boolean }) => Promise<ShareStartAnswer | { ok: false; reason: string }>;
  /** The sandbox devices this computer shared that workspace into. */
  shareList?: (workspaceId: string) => Promise<readonly ShareRecordView[] | { ok: false; reason: string }>;
  /** That sandbox's changes, checked, for review: applied only by its review id. */
  sharePatch?: (workspaceId: string, deviceId: string) => Promise<ShareReviewAnswer | { ok: false; reason: string }>;
  shareApply?: (workspaceId: string, deviceId: string, reviewId: string) => Promise<ShareApplyAnswer | { ok: false; reason: string }>;
  /**
   * A SHARED CARD'S ROOM (shared/room-chat.ts). `deviceId` names the sandbox; on
   * that machine's own page (the console's, or the desktop's guest view) it is
   * null: the room is the machine's in scope. Optional — feature-detect.
   */
  /** Every room this account is in, its own and others', each with its role (the devices stop's card rows and Shared with you). */
  chatRooms?: () => Promise<ChatAnswer<readonly RoomRow[]>>;
  chatRoom?: (deviceId: string | null, after?: number) => Promise<ChatAnswer<ChatRoomRead>>;
  /** A chat line, no `@agent`: everyone in the room sees it. */
  chatPost?: (deviceId: string | null, text: string) => Promise<ChatAnswer<RoomMessage>>;
  /** An ask (`@agent`): the room's agent answers it as a turn of the card. */
  chatSend?: (deviceId: string | null, text: string) => Promise<ChatAnswer<RoomMessage>>;
  /** New messages after `after` pushed as onChatEvent; null stops. */
  chatWatch?: (deviceId: string, after: number | null) => Promise<boolean>;
  onChatEvent?: (cb: (event: unknown) => void) => () => void;
  /** The owner's member list for the sandbox's room: the members it holds after. */
  chatShare?: (deviceId: string, usernames: readonly string[]) => Promise<ChatAnswer<readonly string[]>>;
  /** A member leaves the room. */
  chatLeave?: (deviceId: string) => Promise<ChatAnswer<true>>;
  /** Room collaboration, the owner's switch: read it (no `on`), or turn it on (with the warning's `ack`) or off. */
  chatCollab?: (deviceId: string, on?: boolean, ack?: string) => Promise<ChatAnswer<CollabNow>>;
  /** A room's cards as its member may use them (shared/room-cards.ts): the agent, notes, and plain-web browsers. */
  chatCards?: (deviceId: string) => Promise<ChatAnswer<MemberCards>>;
  /** A browser card's picture; null while there is none. */
  chatCardThumb?: (deviceId: string, cardId: string) => Promise<ChatAnswer<MemberThumb | null>>;
  chatCardNote?: (deviceId: string, cardId: string) => Promise<ChatAnswer<MemberNote>>;
  /** A note's words, written whole; the writer is recorded as its author. */
  chatCardWriteNote?: (deviceId: string, cardId: string, content: string) => Promise<ChatAnswer<MemberNote>>;
  /** A new note in the room's workspace. */
  chatCardNewNote?: (deviceId: string, content: string) => Promise<ChatAnswer<MemberNote>>;
  /** One action on a browser card this member may operate (its creator's, or granted). */
  chatCardBrowse?: (deviceId: string, cardId: string, action: MemberBrowse) => Promise<ChatAnswer<true>>;
  /** The owner's: let one member use a browser card (on), or stop (off). */
  chatCardGrant?: (deviceId: string, cardId: string, username: string, on: boolean) => Promise<ChatAnswer<MemberGrants>>;
  terminalRoute?: (terminalId: string) => Promise<CardRouteState>;
  terminalRouteSet?: (terminalId: string, route: CardRoute) => Promise<CardRouteState | { error: string }>;
  onRoute?: (cb: (state: RouteState) => void) => () => void;
  onCardRoute?: (cb: (row: { terminalId: string } & CardRouteState) => void) => () => void;
  /**
   * Signals on the cables: one agent asked another, or answered — one frame
   * per moment (shared/cable-signal.ts). Optional and feature-detected: the
   * harness lights nothing on a bridge without it.
   */
  onCableSignal?: (cb: (signal: unknown) => void) => () => void;
  /**
   * An agent acted on a card — the cursor over its screen (shared/use-signal.ts).
   * Optional and feature-detected, like the cable signals.
   */
  onUseSignal?: (cb: (signal: unknown) => void) => () => void;
  /**
   * The Mac's addresses moved and the registry has taken the new card. The
   * companion's plane switcher races the Mac's names at once on it
   * (path/companion.ts). Optional: the demo has no Mac to move.
   */
  onReachChanged?: (cb: () => void) => () => void;
  /** The build the Mac serves (main/build-id.ts); the companion reloads when it changes. */
  onBuild?: (cb: (id: string) => void) => () => void;
  /**
   * The account's skin (shared/skins.ts, main/skin-store.ts): what this Mac
   * holds, a pick (null when it was refused), and every change, whichever
   * device or Mac on the account made it. Optional: the demo has no account.
   */
  skin?: () => Promise<string>;
  setSkin?: (skin: string) => Promise<string | null>;
  onSkin?: (cb: (skin: string) => void) => () => void;
  /**
   * The sealed slots (R4, shared/secret-slot.ts): a note line `🔒 <name>` is
   * a slot; SEAL puts the value in ~/.cookrew/secrets/ and nothing in the
   * note. The listing carries names and dates, never values. Optional: an
   * older bridge draws the slot with no store behind it.
   */
  secretPut?: (name: string, value: string, served: boolean) => Promise<SecretListing>;
  secretList?: () => Promise<SecretListing[]>;
  secretRemove?: (name: string) => Promise<boolean>;
  queryEvents?: (query?: unknown) => Promise<unknown[]>;
  countEvents?: (query?: unknown) => Promise<Record<string, number>>;
  listAgents?: () => Promise<unknown[]>;
  /** Could this offline card start now? Null when nothing stands in its way. */
  launchCheck?: (id: string) => Promise<LaunchFailure | null>;
  /** The person's yes to Claude's trust question for this card's folder: whether it was written, and what still stops the card. */
  trustCardFolder?: (id: string) => Promise<{ outcome: string; failure: LaunchFailure | null }>;
  /** Live panes no card reaches; absent on an older bridge. */
  listStrayPanes?: () => Promise<StrayPane[]>;
  endStrayPane?: (session: string) => Promise<{ ok: boolean; error?: string }>;
  /** One changed registry entry (spawn, respawn, exit) as it happens. Optional, feature-detected. */
  onAgentChanged?: (cb: (entry: unknown) => void) => () => void;
  /** The whole roster again, when the changes above may have been missed. Optional, feature-detected. */
  onAgentRegistry?: (cb: (list: unknown[]) => void) => () => void;
  /**
   * Activity Board snapshot (cross-workspace task view). Optional and
   * feature-detected like listAgents — an older bridge shows the roster
   * instead of a fabricated empty board.
   */
  listBoard?: (window?: string) => Promise<BoardSnapshotLike>;
  /**
   * A board that stays open: hold the probe and be pushed on every change.
   * Returns the release; the last release stops the probe. Optional —
   * feature-detect, and fall back to listBoard.
   */
  subscribeBoard?: (cb: (board: BoardSnapshotLike) => void) => () => void;
  /** This desktop's name for the header's device step; null when it has none. Optional — the phone names its desktop from the path. */
  machineName?: () => Promise<string | null>;
  /** The usage-data switch (TelemetryRow.tsx). Optional: it belongs to this machine, so the phone has none. */
  telemetryStatus?: () => Promise<TelemetryStatus | null>;
  setTelemetry?: (on: boolean) => Promise<TelemetryStatus | null>;
  /** Launch settings (LaunchSettingsSheet.tsx). Optional: they belong to this machine. */
  launchSettings?: () => Promise<LaunchStatus | null>;
  saveLaunchSettings?: (choices: Partial<LaunchValues>) => Promise<LaunchSaveResult>;
  /** The Magpie switches, live: read and set without a restart (main/launch-settings.ts · live). */
  launchLive?: () => Promise<LiveValues | null>;
  setLaunchLive?: (values: Partial<LiveValues>) => Promise<LaunchSaveResult>;
  onLaunchLive?: (cb: (values: LiveValues) => void) => () => void;
  /** Owner-only: start Magpie's own settings page on loopback; the sign-in link to open in a card. */
  /**
   * Signs a card in to Magpie's page in main and answers with the bare address only. Offered: the ids of
   * the cards named "Magpie"; main reuses one it signed before (`fresh: false`) or names a new one.
   */
  magpieWebOpen?: (offered: string[]) => Promise<{ ok: true; url: string; port: number; cardId: string; fresh: boolean } | { ok: false; why: string }>;
  /** Magpie's page for the app's own Magpie sheet (routing/MagpieSheet.tsx): main signs the sheet's session in. Desktop only. */
  magpieSheetOpen?: () => Promise<{ ok: true; url: string } | { ok: false; why: string }>;
  updateStatus?: () => Promise<unknown>;
  setUpdateCheck?: (on: boolean) => Promise<unknown>;
  restartToUpdate?: () => Promise<unknown>;
  onUpdateStatus?: (cb: (status: unknown) => void) => () => void;
  /**
   * THE ZOOM NAVIGATOR'S DEVICES (zoom/use-zoom-fleet.ts): this desktop's
   * fleet feed — every workspace with its agents and their wired notes and
   * browsers (shared/fleet.ts FleetEvent): a snapshot first, then deltas.
   * `refused` says the desktop would not open it (its fleet service is not
   * up yet, or this client may not read it); the caller asks again. Returns
   * the release. Optional — feature-detect; without it the navigator names
   * this desktop's workspaces from listWorkspaces.
   */
  subscribeZoomFleet?: (cb: (event: FleetEvent) => void, refused?: () => void) => () => void;
  /**
   * The signed-in account's desktops as the registry lists them: names,
   * presence, kind, workspace names — never addresses (shared/zoom-fleet.ts).
   * Optional — feature-detect.
   */
  zoomFleetMachines?: () => Promise<AccountMachines>;
  /**
   * This desktop's machine gauges, read on demand (shared/machine-gauges.ts);
   * null, or anything that is not a reading, is "no reading". The caller's
   * asking IS what keeps the sampler running: stop asking and it stops.
   * Optional — feature-detect.
   */
  machineGauges?: () => Promise<unknown>;
  /**
   * Another desktop of the account, asked through the relay; a surface that
   * holds no credential for it has no such call. Optional — feature-detect.
   */
  machineGaugesOf?: (machineId: string) => Promise<unknown>;
  /** Another machine's fleet snapshot (/api/fleet), read with the key this desktop holds for it; null without one. */
  machineFleetOf?: (machineId: string) => Promise<unknown>;
  /**
   * One call on another machine of the account, from this one's zoom view
   * (shared/remote-machine-calls.ts says which): its status and JSON, or a
   * picture as base64; status 0 when nothing answered. Optional — feature-detect.
   */
  callMachine?: (
    machineId: string,
    method: "GET" | "POST",
    route: string,
    body?: Record<string, unknown>,
  ) => Promise<RemoteMachineAnswer>;
  /**
   * What stood in the way of reading another machine from this page, once
   * asked (relay-machine-call.ts); null when nothing did, or this surface
   * cannot say. Optional — feature-detect.
   */
  machineWhy?: (machineId: string) => MachineBlock | null;
  /** Is this machine trusted by the account's others; null where it cannot say. */
  machineTrust?: () => Promise<{ trusted: boolean } | null>;
  /** This machine's one proof to the account's others: signed in again on auth.cookrew.dev, as itself, second step and all. */
  proveMachine?: () => Promise<boolean>;
  /**
   * Recover an inactive teammate as it was (agent-recover feature): re-add
   * the node bound to its session and resume. Optional — feature-detect.
   */
  recoverAgent?: (id: string) => Promise<RecoverResult>;
  /**
   * ENDPOINT RESTORE: rewind this agent in place to one of its checkpoints.
   * `targetSessionId` names an EARLIER lineage segment when the index is
   * counted in one (each segment numbers its own T1..Tn); absent = current.
   *
   * @deprecated ⟲ REWIND was retired from the checkpoint rail by the owner on 2026-11-03; the earlier-sessions panel
   * (LineagePanel) is the last caller. Do not add new ones.
   */
  restoreCheckpoint?: (
    id: string,
    checkpointIndex: number,
    targetSessionId?: string
  ) => Promise<RestoreResult>;
  /**
   * Undo the last endpoint restore (rebind to the pre-restore session).
   *
   * @deprecated goes with restoreCheckpoint — rewind was retired from the checkpoint rail by the owner on 2026-11-03.
   */
  undoRestore?: (id: string) => Promise<RestoreResult>;
  /**
   * ONE STREAM (design: docs/site/one-stream-2026-09-07.html, T3). The rail,
   * the drawer, the pager and the card preview all read these — see
   * stream/use-stream.ts, which is the only consumer. Optional because the
   * companion answers them over HTTP instead and the demo answers neither;
   * a surface with no stream says so rather than rendering an empty rail,
   * which is the "this agent has no history" confusion this design removes.
   *
   * Typed as `unknown` payloads on purpose: the wire shapes are declared once
   * in stream/stream-types.ts, and re-declaring them here would be a second
   * copy of a contract to keep in step.
   */
  streamOpen?: (terminalId: string) => Promise<unknown>;
  streamIndex?: (terminalId: string, request?: unknown) => Promise<unknown>;
  streamBlocks?: (terminalId: string, request?: unknown) => Promise<unknown>;
  streamTail?: (terminalId: string) => Promise<unknown>;
  streamMarks?: (terminalId: string) => Promise<unknown>;
  /** The ONLY write in this design: one mark against one checkpoint identity. */
  streamMark?: (terminalId: string, patch: unknown) => Promise<unknown>;
  /**
   * @deprecated One stream, T3 — the rail and the drawer no longer read this.
   * Kept for one release for the surfaces that still page a stored ledger
   * (TurnPager, TeamTurnChooser, CardMenu's checkpoint picker and the fork
   * affordance probe). T4 narrows the store; this goes with it.
   */
  listTurns: (terminalId: string) => Promise<TurnRecord[]>;
  /**
   * Checkpoint search across EVERY agent's turn ledger, run in main. Returns
   * matches with a capped snippet — never turn bodies. Optional: feature-detect,
   * older bridges lack it.
   */
  searchTurns?: (query: string, limit?: number) => Promise<TurnMatch[]>;
  /**
   * Context-view v2 transcript windows: paged turns with FULL prompt+reply
   * bodies. Optional — demo lacks it; the transcript feature-detects.
   * blockIndex of turns[i] = response.offset + i (see the contract note).
   */
  /** @deprecated One stream, T3 — replaced by the stream reads above. */
  listTurnsPage?: (
    terminalId: string,
    request?: {
      offset?: number;
      limit?: number;
      aroundIndex?: number;
      beforeIndex?: number;
    },
  ) => Promise<{ turns: TurnRecord[]; total: number; offset: number }>;
  /**
   * Trace-sourced context (trace-sourced-context-final): identity-keyed
   * TraceBlock windows read directly from the agent's own session file
   * (Claude/Pi jsonl or Codex rollout). Optional — feature-detect.
   */
  /** @deprecated One stream, T3 — replaced by the stream reads above. */
  listTrace?: (
    terminalId: string,
    request?: {
      beforeIndex?: number;
      afterIndex?: number;
      aroundIndex?: number;
      limit?: number;
    },
  ) => Promise<{
    blocks: unknown[];
    total: number;
    source: HarnessId | null;
  }>;
  /**
   * Cheap identity+title listing of the FULL trace (unified-scroll item 3): one
   * lightweight entry per traced checkpoint (identity + a short title/prompt
   * snippet), so the checkpoint timeline can span every traced checkpoint —
   * including identities below the capped record store (e.g. T1..T7 when the
   * record store starts at T8). Optional — feature-detected via
   * hasTraceIndexApi(); the timeline falls back to records alone when absent.
   */
  /** @deprecated One stream, T3 — replaced by the stream reads above. */
  listTraceIndex?: (
    terminalId: string,
    request?: { afterIndex?: number },
  ) => Promise<{ index: number; title: string }[]>;
  /**
   * Boundary markers for the checkpoint rail: ◆ compact (in-file) and ⇥ clear
   * (lineage segment boundary). Optional — feature-detect; the rail simply
   * renders no markers when absent.
   */
  /** @deprecated One stream, T3 — replaced by the stream reads above. */
  listTraceMarkers?: (
    terminalId: string,
  ) => Promise<TraceBoundaryMarker[]>;
  /**
   * EARLIER lineage segments of this agent's session chain (the checkpoints
   * an auto-compact rotation or /clear moved out of the current file), oldest
   * first, each in its own T1..Tn space. Optional — feature-detect; the
   * boundary expander hides when absent.
   */
  listLineageSegments?: (
    terminalId: string,
  ) => Promise<{ sessionId: string; count: number; entries: { index: number; title: string; id?: string }[] }[]>;
  /**
   * What the record behind a REMOTE card is doing (remote-card parity P10):
   * null for a local card, a named state for an imported one so the rail can
   * say why it is empty or stale instead of just being so. Optional: an older
   * main or the phone bridge has no remote cards.
   */
  traceStatus?: (terminalId: string) => Promise<DoorTranscriptState | null>;
  /**
   * The LATEST checkpoint for a card, from a bounded tail read of the session
   * file — no PTY, O(tail) (trace-perf-architecture T1). Lets a visible-but-
   * unzoomed agent card show its last turn without spawning a mirror. Optional
   * — feature-detect; the card falls back to "Ready" when absent.
   */
  /** @deprecated One stream, T3 — replaced by the stream reads above. */
  latestCheckpoint?: (
    terminalId: string,
  ) => Promise<{ prompt: string; reply: string; title?: string } | null>;
  /**
   * Trace-perf T4 push: subscribe a card's session-file watch and listen for
   * the change nudge, so the checkpoint refreshes the instant the file grows
   * instead of on the poll. Electron-only; the phone card feature-detects and
   * stays on the poll. `onLatestChanged` returns an unsubscribe.
   */
  watchLatest?: (terminalId: string) => Promise<void>;
  unwatchLatest?: (terminalId: string) => Promise<void>;
  onLatestChanged?: (cb: (terminalId: string) => void) => () => void;
  /**
   * Fork a NEW agent card from a past turn; omit turnIndex for the latest.
   *
   * @deprecated FORK was retired from the checkpoint rail by the owner on 2026-11-03; the card menu and the canvas turn pager are
   * the last UI callers. The CLI `cookrew fork` runs main-side and is not
   * affected.
   */
  forkTerminal: (sourceId: string, turnIndex?: number) => Promise<CanvasNode>;
  /** Fork a team into a NEW workspace per the spec (switches to it). */
  teamFork: (spec: TeamForkSpec) => Promise<WorkspaceMeta>;
  /**
   * Snapshot the live canvas + turn histories to ~/.cookrew/teams. With
   * nodeIds: only that selection and the cables between (Figma model).
   */
  teamSave: (name?: string, nodeIds?: string[]) => Promise<TeamMeta>;
  /**
   * SELECT-mode clipboard: stage a copy/cut of the picked nodes, inspect
   * what's staged, paste into the ACTIVE workspace (a cut removes the
   * sources after a successful paste). Optional — demo mode lacks them.
   */
  teamClipSet?: (
    nodeIds: string[],
    cut: boolean,
    worktree?: { name: string },
  ) => Promise<TeamClipStatus>;
  teamClipGet?: () => Promise<TeamClipStatus | null>;
  teamPaste?: () => Promise<TeamCopyResult>;
  teamList: () => Promise<TeamMeta[]>;
  roleList: () => Promise<AgentRole[]>;
  /**
   * Save a role written by hand (prompt only; refused on a secret). Saved
   * roles v2 are distilled by the daemon (role:distill, role-service.ts).
   * Optional — demo mode lacks it.
   */
  saveRole?: (input: {
    nodeId: string;
    name: string;
    rolePrompt: string;
  }) => Promise<AgentRole>;
  onBrowserCommand: (
    cb: (req: { id: string; args: string[]; terminalId: string }) => void,
  ) => () => void;
  browserResult: (id: string, ok: boolean, output: string) => void;
  /** Forward a legacy webview thumbnail to main for flag-off mobile clients. */
  browserThumb: (browserId: string, dataUrl: string) => void;
  /** True when browser nodes are owned by the shared headless runtime. */
  interactiveBrowserEnabled: () => Promise<boolean>;
  /** Desktop-only token authorizing its cross-origin localhost WS connection. */
  browserStreamToken: () => Promise<string | null>;
  /** Six digits for an Apple Watch, and where it can reach this Mac. Absent in the demo. */
  watchCode?: () => Promise<WatchCode>;
  /** Is a watch paired; and forget it, here and now. */
  watchState?: () => Promise<WatchState>;
  /** One code for a watch anywhere: the account's join code, armed on this Mac as the claim too. */
  watchInvite?: (current: string) => Promise<WatchInvite>;
  watchForget?: () => Promise<unknown>;
  /** Desktops of the account met for the first time, with the six words both screens show (main/seal-pins.ts). */
  sealPeersWaiting?: () => Promise<Array<{ deviceId: string; mine: string[]; theirs: string[] }>>;
  sealPeerAnswer?: (deviceId: string, answer: 'same' | 'not-same' | 'later') => Promise<boolean>;
  /** Refuse every plain request over the relay (main/seal-marks.ts): the owner's switch, off by default. */
  sealedOnly?: () => Promise<boolean>;
  setSealedOnly?: (on: boolean) => Promise<boolean>;
  /** Watches whose sealed key waits for the owner to compare six words (main/seal-watch-keys.ts). Owner's Mac only. */
  watchSealPending?: () => Promise<Array<{ deviceId: string; x: string; words: string[] }>>;
  /** The watch shows the same words: let this key in. False when it is not the key that waits. */
  watchSealConfirm?: (deviceId: string, x: string) => Promise<boolean>;
  watchSealForget?: (deviceId: string) => Promise<boolean>;
  /** A phone's join code and the link its QR holds, under the account's step-up. No menu offers it until the phone app ships. Absent in the demo. */
  phoneInvite?: (current: string) => Promise<PhoneInvite>;
  /** Phones that joined with a code this Mac showed, waiting for its Keep (owner 2026-11-17). */
  phonePending?: () => Promise<PhonePendingResult>;
  /** Keep a waiting phone, or remove it everywhere. */
  phoneAnswer?: (deviceId: string, answer: 'keep' | 'remove') => Promise<{ ok: boolean; reason?: string }>;
  /** New device → A phone: the account's plain code, armed on this Mac as the phone's claim (main/phone-pairing.ts). */
  phonePairInvite?: (current: string) => Promise<PhoneInvite>;
  /** The phone that claimed this Mac's code, and the six words it shows (main/phone-pairing.ts). */
  phonePairWaiting?: () => Promise<{ deviceId: string; name: string | null; words: readonly string[] } | null>;
  /** Same words: keep the phone and hand it the connect code, sealed to its key. Not the same: drop it. */
  phonePairAnswer?: (deviceId: string, same: boolean) => Promise<{ ok: boolean; reason?: string; joined?: string }>;
  phonePairClear?: () => Promise<void>;
  /** Remove the device that took this Mac's code when its words were not the same; the account password is the proof. */
  phonePairRemove?: (deviceId: string, current: string) => Promise<{ ok: boolean; reason?: string; message?: string }>;
  /**
   * The desktop's own line to a browser card's Chrome: a MessagePort from
   * main (browser-cast-ipc.ts). Absent on the phone and the demo, and on a
   * preload older than the port — the view then dials the socket.
   */
  openBrowserStream?: OpenBrowserStream;
  onBrowserOpenTab: (
    cb: (req: { webContentsId: number; url: string }) => void,
  ) => () => void;
  /**
   * In flag-off mode, main signals each phone /thumb poll so the legacy desktop
   * capture loop keeps that browser fresh while the window is hidden/occluded.
   */
  onBrowserPhoneViewing: (cb: (browserId: string) => void) => () => void;
  /** Main routes ⌘W here so the renderer can close the topmost layer first. */
  onCmdW: (cb: () => void) => () => void;
  /**
   * Sous driving the canvas (shared/sous-intent). A sentence goes up with the
   * surface it was spoken on; what comes back is what to SAY — the doing has
   * already happened in main. Zoom / zoom-back arrive separately as ui
   * commands, on every surface, so the TV follows the owner's voice too.
   */
  sousCommand: (
    text: string,
    ctx: { surface: SousSurface; focusedAgentId?: string | null; alternates?: string[]; box?: boolean }
  ) => Promise<SousCommandResult>;
  onUiCommand: (cb: (event: UiCommandEvent) => void) => () => void;
  /**
   * R3 · the decide step. `sousCommand` may answer `intent: 'decide'` with a
   * decision the box shows for `holdMs`; this commits it under its token —
   * once. Optional: an older bridge never decides, and the box then shows
   * what Sous said and nothing else.
   */
  sousCommit?: (token: string, choice?: { target?: string; ack?: 'send-anyway' }, surface?: SousSurface) => Promise<SousCommandResult>;
  /** HP · a late revision of a minted decision: main may only APPEND alternates. Optional on an older bridge. */
  onSousDecisionUpdated?: (cb: (update: { token: string; alternates: Alternate[] }) => void) => () => void;
  /** The box closed with a decision still held: main drops the token. */
  sousCancel?: (token: string, surface?: SousSurface) => Promise<boolean>;
  /** R3 · the HITL inbox: a one-shot read, and the subscription that holds the list open in main. */
  inbox?: () => Promise<InboxRow[]>;
  onInbox?: (cb: (rows: InboxRow[]) => void) => () => void;
  /** HP · a `sous` row's RETRY/OPEN, and any dismissable row's DISMISS (owner token only). */
  inboxAct?: (id: string) => Promise<{ ok: boolean; error?: string; dispatchId?: string }>;
  inboxDismiss?: (id: string) => Promise<{ ok: boolean }>;
  /**
   * The Mac's ear for the prompt box (prompt/use-dictation.ts: its mic, or ⌘
   * held) — desktop only; the phone dictates through the Web Speech API. Main
   * spawns the on-device recognizer on start, SIGINTs it on stop, and streams
   * ready / partial / final / error here.
   */
  listenAvailable: () => Promise<boolean>;
  listenStart: () => Promise<boolean>;
  listenStop: () => Promise<void>;
  onListenEvent: (cb: (event: ListenEvent) => void) => () => void;
  /**
   * The phone's mic, heard by the Mac (prompt/use-dictation.ts ear 'phone',
   * main/hear-file.ts): whether this Mac can, and the words of one recording.
   * Remote surfaces only — the desktop has the Mac's own ear above.
   */
  hearAvailable?: () => Promise<boolean>;
  /** The language this Mac hears in; a browser's own ear hears in it too. Null from an older Mac. */
  hearLocale?: () => Promise<string | null>;
  hearRecording?: (audio: Blob, signal?: AbortSignal) => Promise<{ text: string; alternates: Record<string, string> }>;
  /**
   * Spoken replies in the Mac's free local voice (prompt/reply-voice.ts,
   * main/local-voice.ts): whether it is installed, and one chunk of text as
   * audio ('en' picks the English voice). Absent, or not installed, and the
   * box reads with the browser's own voice. Arguments are strings only (the
   * desktop's preload bridge cannot carry an AbortSignal): a chunk named by
   * `requestId` is cancelled with speakCancel.
   */
  speakAvailable?: () => Promise<boolean>;
  speakAudio?: (text: string, lang?: 'zh' | 'en', requestId?: string) => Promise<Blob>;
  speakCancel?: (requestId: string) => void;
  /**
   * A `cookrew://` link the OS handed to the app, already parsed by main —
   * one of three verbs, never a raw URL (shared/deep-link.ts).
   */
  onDeepLink: (cb: (link: DeepLink) => void) => () => void;
  /**
   * Open a WEB URL in the system's default browser. Desktop bridge only —
   * the phone/demo fallbacks render a real anchor instead (see OpenExternal:
   * on the phone a genuine tap is what makes OS deep links fire).
   */
  openExternal?: (url: string) => Promise<void>;
  /** Still of a headless browser page for its card thumbnail; null when the
   *  flag is off or the page cannot be captured right now. */
  browserSnapshot?: (browserId: string) => Promise<string | null>;
  browserTileWake?: (browserIds: readonly string[]) => void;
  // ── the owner's account (identity v2, phase 1) ──
  //
  // ALL OPTIONAL, and the surface feature-detects rather than branching on
  // isRemoteMode(): main is the only bridge that has them, so an absent
  // `accountStatus` IS the statement "no account surface here". The phone
  // gets its own in phase 2.
  accountStatus?: () => Promise<AccountStatus>;
  accountActivity?: () => Promise<boolean>;
  accountCheck?: (username: string) => Promise<UsernameCheck>;
  accountClaim?: (input: {
    username: string;
    password: string;
    name?: string;
  }) => Promise<AccountResult<AccountStatus>>;
  /**
   * v3: the second Mac — sign in to an account this Mac has never held. Main
   * mints the device key; the answer is a session, the ladder (the same
   * `accountResume*` rungs finish it), or a refusal with the registry's own
   * sentence. `accountClaim` above stays the marker for "owner surface".
   */
  /**
   * v3 (D8): join an account with a code. Nothing about the password is
   * typed here — the code was minted on a device that is already trusted.
   */
  accountJoin?: (input: {
    code: string;
    name?: string;
  }) => Promise<AccountResult<AccountStatus>>;
  /** v3 (D12): mint a code for the next machine. Steps up for the password. */
  accountJoinCode?: (
    current: string,
  ) => Promise<AccountResult<{ code: string; expiresAt: number; url: string }>>;
  accountSignIn?: (input: {
    username: string;
    password: string;
    name?: string;
  }) => Promise<SignInAnswer<AccountStatus>>;
  /** Phase 6: set a password on the handle this Mac held before them. */
  accountMigrate?: (input: {
    password: string;
    name?: string;
  }) => Promise<AccountResult<AccountStatus>>;
  accountLock?: () => Promise<AccountResult<AccountStatus>>;
  accountUnlock?: (password: string) => Promise<UnlockAnswer>;
  /**
   * The password step, which may answer with the LADDER rather than a session.
   * The three calls under it are its rungs; they take the pending id the step
   * carried, never the password.
   */
  accountResume?: (password: string) => Promise<SignInAnswer<AccountStatus>>;
  accountResumeCode?: (input: {
    pending: string;
    factor: 'totp' | 'recovery';
    code: string;
  }) => Promise<SignInAnswer<AccountStatus>>;
  accountResumeAsk?: (pending: string) => Promise<AccountResult<ApprovalAsked>>;
  accountResumeWait?: (pending: string) => Promise<SignInAnswer<AccountStatus>>;
  accountProfile?: () => Promise<AccountResult<AccountProfile>>;
  accountDevices?: () => Promise<AccountResult<readonly AccountDevice[]>>;
  /** v3 (D12): REVOKE steps up for the password; the registry gets the DELETE only after it. */
  accountRevoke?: (input: { deviceId: string; password: string }) => Promise<AccountResult<void>>;
  /** Deletes the account everywhere; the status handed back has no username. */
  accountDelete?: (input: { confirm: string; password: string }) => Promise<AccountResult<AccountStatus>>;
  /**
   * v3 (D12): this Mac leaves the account. Answers the status an empty
   * avatar draws; refused with `last_device` on a one-device account.
   */
  accountSignOut?: (password: string) => Promise<AccountResult<AccountStatus>>;
  accountRecoveryCodes?: () => Promise<AccountResult<readonly string[]>>;
  accountSaveRecoveryCodes?: () => Promise<{
    ok: boolean;
    reason?: string;
    message?: string;
  }>;
  accountCodesSaved?: () => Promise<AccountResult<AccountStatus>>;
  // THESE THREE WRITE TO THE DISK, so they answer a result: the status when
  // the write happened, a sentence when it did not.
  accountSetLock?: (ms: number) => Promise<AccountResult<AccountStatus>>;
  accountSetProfile?: (patch: {
    displayName?: string;
    avatar?: string | null;
  }) => Promise<AccountResult<AccountProfile>>;
  accountWorkspacesReachable?: (on: boolean) => Promise<AccountStatus>;
  /**
   * THE FIRST RUN (main/first-run-store.ts). Absent on the phone: there the
   * person is by definition past it.
   */
  firstRunRead?: () => Promise<FirstRunStage>;
  /** Forward only; answers where the run stands now. */
  firstRunAdvance?: (to: FirstRunStage) => Promise<FirstRunStage>;
  /** One row per tool. Never rejects on a failed check: that row is "unknown". */
  firstRunPreflight?: () => Promise<readonly PreflightRow[]>;
  /** The first task while no agent has it yet: held, or handed back. */
  firstRunTask?: () => Promise<FirstTask | null>;
  /** Call off a held task: its words come back, and its agent closes. */
  firstRunDiscard?: () => Promise<void>;
  /** Why this preset cannot start an agent now, or null when it can. */
  firstRunCanStart?: (preset: string) => Promise<string | null>;
  onFirstRun?: (cb: (view: { stage: FirstRunStage; task: FirstTask | null }) => void) => () => void;
  /** Types a Setup line only at the pane's prompt (main/setup-line.ts). */
  setupLineStart?: (ask: SetupLineAsk) => Promise<SetupStart>;
  setupLineNow?: (terminalId: string, runId: string) => Promise<SetupLineNow>;
  setupLineCurrent?: (terminalId: string) => Promise<SetupLineRun | null>;
  /** The person's own endpoint (shared/agent-access.ts). Never carries the key. */
  accessState?: () => Promise<AccessState>;
  accessSave?: (input: EndpointInput) => Promise<AccessSaveAnswer>;
  accessClear?: () => Promise<AccessState>;
  /** Simple mode on, with no key typed, and this card started again. */
  accessSimple?: (input: { terminalId: string }) => Promise<AccessSimpleAnswer>;
  /** Is simple mode the fix for this card's refusals? */
  accessSimpleOffer?: (terminalId: string) => Promise<boolean>;
  /** The one URL the popout draws as a QR, or null when there is none yet. */
  accountPairingUrl?: () => Promise<PairingHandout | null>;
  /** Phones this Mac has let in, listed beside the registry's devices. */
  accountAdmittedDevices?: () => Promise<readonly AdmittedPhone[]>;
  /** Drops the admission HERE. Does not revoke the phone at cookrew.dev. */
  accountForgetAdmitted?: (deviceId: string) => Promise<boolean>;
  // ── seats & teams (identity v2, phase 5) ──
  //
  // Optional for the same reason as the rest: main is the only bridge that
  // serves teams, so an absent `accountSeats` IS "no seats surface here".
  accountSeats?: () => Promise<AccountResult<SeatsSurface>>;
  accountTeamSeats?: (slug: string) => Promise<AccountResult<readonly SeatFace[]>>;
  accountGrantSeat?: (input: {
    slug: string;
    username: string;
  }) => Promise<AccountResult<SeatFace>>;
  accountEndSeat?: (input: { slug: string; id: string }) => Promise<AccountResult<void>>;
  // ── third-party sign-in ──
  //
  // Optional like the rest. `accountOAuthProviders` answering nothing is the
  // ordinary state on a registry with no client id and secret: no button.
  accountOAuthProviders?: () => Promise<readonly ProviderOffer[]>;
  accountOAuthStart?: (provider: ProviderId) => Promise<ProviderSignInAnswer<AccountStatus>>;
  accountOAuthCancel?: () => Promise<boolean>;
  accountOAuthClaim?: (username: string) => Promise<SignInAnswer<AccountStatus>>;
  accountOAuthLink?: (input: { provider: ProviderId; current?: string; rescue?: string }) => Promise<AccountResult<void>>;
  accountOAuthUnlink?: (input: { provider: ProviderId; current?: string }) => Promise<AccountResult<void>>;
  // ── the one sign-in page (auth.cookrew.dev) ──
  //
  // Each answers 'unsupported' on a registry without the page, and the sheet
  // goes the old way. The trip is ended by `accountOAuthCancel`.
  accountBrowserSignIn?: (
    intent: 'sign-in' | 'create' | 'github' | 'google',
    username?: string,
  ) => Promise<SignInAnswer<AccountStatus>>;
  accountBrowserResume?: () => Promise<SignInAnswer<AccountStatus>>;
  /** Main falls back to the provider trip, with the same proof, on an older registry. */
  accountBrowserLink?: (input: { provider: ProviderId; current?: string; rescue?: string }) => Promise<AccountResult<void>>;
  /** A passcode is this Mac's alone: it never goes to cookrew.dev. */
  accountSetPasscode?: (input: { next: string; current?: string }) => Promise<AccountResult<AccountStatus>>;
  /** The account password, typed once on a machine signed in from a terminal: it becomes the lock. */
  accountAdoptPassword?: (password: string) => Promise<AccountResult<AccountStatus>>;
  accountSetTouchId?: (on: boolean) => Promise<AccountResult<AccountStatus>>;
  accountUnlockTouchId?: () => Promise<{ ok: boolean }>;
  accountRescueUnlock?: (code: string) => Promise<AccountResult<AccountStatus>>;
  /** The owner's canvas, told who is at its doors. */
  servingCallers?: () => Promise<readonly ServedCallersRow[]>;
  onServingCallers?: (cb: (rows: readonly ServedCallersRow[]) => void) => () => void;
  onAccountChanged?: (cb: () => void) => () => void;
  onAccountLocked?: (cb: (locked: boolean) => void) => () => void;
  // ── phase 4: the approval prompt (D6) and the factor ladder (D3) ──
  //
  // The list is what main's poll last saw, so the sheet and the avatar's
  // badge are drawing the same queue. A decision answers with the STATUS, so
  // the badge is right the instant the button is released.
  accountApprovals?: () => Promise<readonly ApprovalRequest[]>;
  /** The one queue (D11): what is waiting, and what is over. */
  accountRequests?: () => Promise<{
    pending: readonly QueueRow[];
    answered: readonly AnsweredRow[];
  }>;
  /**
   * Answer one row. The verb is the button's own id, so the card and main
   * cannot disagree about what a press meant; `match` is the two digits the
   * asking device shows and rides only with APPROVE.
   */
  accountDecideRequest?: (input: {
    id: string;
    action: RowAction['id'];
    match?: string;
  }) => Promise<
    | { ok: true; value: AccountStatus }
    /** `triesLeft` rides only on `bad_match`, which is the test for it. */
    | { ok: false; reason: string; message?: string; triesLeft?: number }
  >;
  accountSetPassword?: (input: {
    current: string;
    next: string;
  }) => Promise<AccountResult<void>>;
  accountFactors?: () => Promise<AccountResult<FactorsView>>;
  accountTotpEnrol?: () => Promise<AccountResult<TotpEnrolment>>;
  accountTotpConfirm?: (code: string) => Promise<AccountResult<void>>;
  accountTotpRemove?: (current: string) => Promise<AccountResult<void>>;
  accountPasskeys?: () => Promise<AccountResult<readonly PasskeySummary[]>>;
  accountPasskeyOptions?: () => Promise<AccountResult<Record<string, unknown>>>;
  accountPasskeyAdd?: (input: {
    name: string;
    credential: Record<string, unknown>;
  }) => Promise<AccountResult<PasskeySummary>>;
  /** Make the passkey on auth.cookrew.dev in a browser; the app writes it when the page hands back. */
  accountPasskeyBrowser?: () => Promise<AccountResult<PasskeySummary>>;
  accountPasskeyRemove?: (id: string, current: string) => Promise<AccountResult<void>>;
  onAccountRequests?: (cb: (requestId: string | null) => void) => () => void;
  /** account:changed, with its sentence already written (D11 · A4). */
  onAccountEvent?: (
    cb: (event: { kind: string; device?: string; at: number; sentence: string }) => void,
  ) => () => void;
  /**
   * Re-establish the push channel if it has died. Remote clients only: a
   * desktop renderer talks to main over IPC, which cannot go down while the
   * window it belongs to is still on screen.
   */
  reconnect?: () => void;
  quitApp: () => void;
}

export type AccessSaveAnswer = { ok: true; state: AccessState; moved?: boolean } | { ok: false; field: EndpointField; why: string };

import { createDemoApi } from "./demo-api";
import { createRemoteApi } from "./remote-api";
import {
  registerScopeState,
  scopeEpoch,
  scopeNeedsMachine,
} from "./machine-scope";

let demoApi: CookrewApi | null = null;
let remoteApi: { readonly api: CookrewApi; readonly epoch: number } | null =
  null;

// The remote api is made for the machine in scope: making it asks that machine
// whether this browser is paired. It is good for the visit it was made in and
// no longer (as the token store is, auth-gate.ts): one made while a machine
// was being left is never handed out for the next. Dropped when the machine
// is left, so nothing of it is held past the change.
registerScopeState("remote api", () => {
  remoteApi = null;
});

function bridge(): CookrewApi | undefined {
  return (window as unknown as { cookrew?: CookrewApi }).cookrew;
}

/**
 * Returns the Electron preload bridge when present. Outside Electron there
 * are two fallbacks: the remote HTTP/SSE api when served by the mobile
 * server (window.COOKREW_MOBILE marker), else the in-memory demo (plain
 * browser tab, embedded browser node).
 */
export function cookrew(): CookrewApi {
  const ipc = bridge();
  if (ipc) return ipc;
  if (isRemoteMode()) {
    const epoch = scopeEpoch();
    if (remoteApi === null || remoteApi.epoch !== epoch)
      remoteApi = { api: createRemoteApi(), epoch };
    return remoteApi.api;
  }
  if (!demoApi) demoApi = createDemoApi();
  return demoApi;
}

/** Phone browser talking to the desktop app through the mobile server. */
export function isRemoteMode(): boolean {
  // A machine's own page is marked by the machine that serves it; the console
  // is a static page that says so itself (machine-scope.ts).
  return (
    !bridge() &&
    ((window as unknown as { COOKREW_MOBILE?: number }).COOKREW_MOBILE === 1 ||
      scopeNeedsMachine())
  );
}

export function isDemoMode(): boolean {
  return !bridge() && !isRemoteMode();
}

/** Only the Electron renderer has real Chromium <webview>s for browsers. */
export function hasNativeWebview(): boolean {
  return bridge() !== undefined;
}
