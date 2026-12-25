import { launchBoot } from './launch-settings-boot'
import { createRoomOrders } from './room-order'
import { spawn } from 'node:child_process'
import { app, BrowserWindow, dialog, ipcMain, MessageChannelMain, net, Notification, powerMonitor, powerSaveBlocker, safeStorage, session, shell, systemPreferences } from 'electron'
import path from 'node:path'
import { cookrewHome } from './cookrew-home'
import { forgetTerminalSession, readTerminalSession } from './terminal-session'
import { createStaleRecovery } from './herdr-stale-recovery'
import { herdrSessionDir } from './herdr-session-claim'
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { cpus, homedir, hostname } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash, randomUUID } from 'node:crypto'
import { parseSharedRoots } from '../shared/shared-roots'
import { PARKED_RECHECK_MS, WorkspaceStore } from './store'
import { PtyManager, multiplexer, paneSizes, sessionNameFor } from './pty'
import { runsAsDaemon, setWindowsPanes } from './windows-panes'
import { buildInbox, type InboxNode } from './inbox'
import { cachedDispatchReader, wireInbox } from './inbox-wiring'
import { deliverToRecruit, type RecruitWitness } from './recruit-delivery'
import { nameAgent } from './agent-namer'
import { autoNameIn, renameByHand, renameCardIn, type RenameDeps, type RenameOutcome } from './agent-rename'
import { recruitPatch, spawnInjectionFor } from './recruit-node'
import { placeBeside, type Harness } from '../shared/sous-decide'
import { SousLedger } from './sous-ledger'
import { createJevDecider, jevEnabled, JEV_DEADLINE_MS } from './sous-jev'
import { createSousBreaker } from './sous-breaker'
import { retryVerdict } from './sous-retry'
import { buildCandidates } from './decide-candidates'
import type { PtySession } from './pty'
import type { PaneCardInfo } from './multiplexer'
import { paneCardFor, reportAllPaneBindings, type BindableTerminal } from './pane-bindings'
import {
  agentStatus,
  statusFeed,
  type HerdrStatus,
  type StatusObservation,
  type StatusRetraction
} from './herdr-agent-status'
import { resolveRotationChain, rotationCommitVerdict } from './claude-rotation'
import { BootLatency, type BootSample } from './boot-latency'
import { TurnTracker, type CompletedTurn } from './turn-tracker'
import { LooseWords, firstPromptOf, looseDoor, type LooseDoor } from './loose-words'

import { blockAsPaste, createPacedInput } from './enter-pacing'
import { createMenuAnswerer, parseMenuRequest, setMenuAnswerer } from './menu-answer'
import { waitChoiceOfScreen, type WaitChoice } from '../shared/wait-choice'
import { aboutOfScreen, wholeBrief } from '../shared/wait-about'
import { createBackendPhaseGate } from './backend-phase-gate'
import { LEDGER_RECHECK_MS, TurnStore } from './turn-store'
import { watchLedgers } from './ledger-watch'
import {
  DispatchService,
  appendDispatchRecord,
  appendDispatchTombstone,
  compactDispatchRegistry,
  defaultDispatchRegistry,
  readDispatchRecords,
  readDispatchTombstones,
  turnDetails,
  type DispatchRecord
} from './dispatch'
import { HerdrHostMultiplexer, HERDR_SESSION } from './herdr-host-multiplexer'
import { refuseSelfHostedLaunch } from './self-host-guard'
import { DEEP_LINK_SCHEME, createDeepLinkQueue, deepLinkInArgv, parseDeepLink } from './deep-link'
import { DEEP_LINK_CHANNEL } from '../shared/deep-link'
import { createRegistryTokenVerifier, registryKeyOverHttp } from './registry-token'
import { harnessesOf } from './served-face'
import { askTerminal, beginShutdown, cancelAllAsks, ownerSubmit, pasteAndSubmit, waitForReady } from './ask'
import { CableSignalBus } from './cable-signal'
import { defaultProducerLease } from './producer-lease'
import {
  boardSourcesFrom,
  buildBoard,
  createProbeSampler,
  PROBE_INTERVAL_MS,
  tmuxProbeDeps
} from './board-index'
import { accountMachines, answerOf, callMachine, NO_ANSWER, registerZoomFleetIpc, type RemoteAnswer, type RemoteRead } from './zoom-fleet'
import { createFleetSchedule } from './fleet-schedule/schedule'
import { sharedGaugeWatch } from './machine-gauges'
import { scheduleCall, type CallAnswer, type ScheduleMethod } from './fleet-schedule/remote'
import { createPlacedStore, createPolicyStore, PLACED_FILE, SCHEDULE_FILE } from './fleet-schedule/stores'
import { guestAssets, installMachineGuest, registerMachineGuestScheme } from './machine-guest-install'
import { answerGuestFetch, parseGuestFetchAsk } from './machine-guest'
import { machineGuestUrl } from '../shared/machine-guest'
import { createRemoteRevalidation } from './remote-revalidate'
import type { RemoteMachineCall } from '../shared/remote-machine-calls'
import { setAnswerObserver, setShellObserver } from './multiplexer'
import { createLoopHealth } from './loop-health'
import { loadOrCreateReadOnlyToken } from './readonly-token'
import { loadOrCreatePairingToken } from './pairing-token'
import { searchHeads, searchTurns } from '../shared/turn-search'
import { streamHeads } from './stream-heads'
import { sousBreakerState, sousReadiness, summarizeTurn } from './sous'
import { translateBody } from './sous-translate'
import { remoteSousHost } from './sous-remote-config'
import { TRANSLATE_MAX_CHARS } from '../shared/translate'
import { startSocketServer, type SocketServerHandle, type SousDoor } from './socket-server'
import { RoutineScheduler } from './routines'
import { VoiceEngine } from './voice'
import { SousController } from './sous-control'
import { MacListener } from './listen'
import { hearAvailable, hearRecording } from './hear-file'
import { createLocalVoice } from './local-voice'
import { polishTranscript } from './sous-polish'
import { readSousVoiceConfig } from './sous-voice-config'
import type { IntentRoster } from '../shared/sous-intent'
import type { UiCommandEvent } from '../shared/sous-ui'
import { EventEmitter } from 'node:events'
import {
  cachedTailnet,
  ownerDoorFetch,
  startMobileServer,
  localFleetService,
  mobileUrls,
  mobileEndpointList,
  uncoveredCertHosts,
  rotateActivePairingToken,
  activePairingTokenValue,
  activeCertFingerprint,
  trustedOrigins,
  allowedCompanionOrigins,
  companionTokenAccepted,
  refreshMobileCert,
  advertisedHostsNow
} from './mobile-server'
import { createDesktopCert, type DesktopCert } from './desktop-cert'
import { createSecretsStore } from './secrets-store'
import { electronSealer, excludeFromBackup } from './secrets-seal'
import { noticeGate, secretNotice, withSecretActivity, type SecretActivityType, type SecretChange } from './secret-activity'
import { createRtcHost } from './rtc-peer'
import { createRtcTurn } from './rtc-turn'
import { readRtcTurnSetting } from './rtc-turn-setting'
import { createSocketBridge } from './socket-bridge'
import { BUILD_CHECK_MS, readBuildId } from './build-id'
import { secretAuditDetails, type SecretAudit } from './secret-cli'
import { ensureSecretSlotNote } from './secret-note'
import { createScrubber } from './scrub'
import { sousGatewayKey } from './sous-config'
import { scrubInboxRow, scrubSousResult } from './scrub-surfaces'
import { VphoneInstance } from './vphone-instance'
import { createSocketGuest, vphoneSocketPath } from './vphone-socket'
import { createUseInstances } from './use-instances'
import { SERVED_USE_REFUSED, sourcesText } from './use-commands'
import { createUseSourceService } from './use-source-service'
import { VirtualScreen } from './virtual-screen'
import { PhoneWindowSession } from './phone-window-session'
import { macPhoneWindow } from './mac-phone-window'
import { emptySourceList } from '../shared/use-sources'
import { UseSignalBus } from './use-signal-bus'
import { DEFAULT_NAME_ZONE } from '../shared/reach-names'
import { NameCertStore } from './name-cert-store'
import {
  activeBrowserTab,
  AgentRole,
  BrowserNodeData,
  BrowserTab,
  browserTabs,
  CanvasNode,
  NoteNodeData,
  DEFAULT_CANVAS_POSITION,
  DEFAULT_TERMINAL_SIZE,
  TeamClipStatus,
  TeamCopyResult,
  TeamForkSpec,
  RecoverResult,
  TeamMeta,
  TerminalNodeData,
  WorkspaceMeta
} from '../shared/model'
import { PRESETS } from './presets'
import { launchCommand, withoutRoutedPick } from '../shared/launch-tune'
import { launchOfferFor, withLaunchOffers } from './launch-offers'
import { GatewayMonitor } from './route/gateway'
import { RouteService } from './route/service'
import { magpieInstalled, defaultDiscoveryEnv } from './route/discovery'
import { FIRST_TASK_WAIT_MS, forkContextReady, forkTerminal as forkTerminalOp, harnessReadyForInput, injectWhenReady } from './fork'
import { AgentRegistry, type AgentRegistryUpsert } from './agent-registry'
import { HARNESS_FACTS } from './route/setup'
import { AgentExportStore } from './agent-export'
import { isOwnerPage, isOwnerSender } from './owner-grant'
import { Accounts, DEFAULT_LOCK_AFTER_MS, registryOrigin, signWithDevice } from './account-v2'
import { consoleOrigin, siteOrigin } from './registry-origin'
import { createMachineKeyStore, createRefusedMachines, enterMachines } from './machine-keys'
import { createMachineTrust } from './machine-trust-state'
import { parseAccountMachines } from '../shared/zoom-fleet'
import { GRANT_PATHS } from '../shared/account-pair'
import { relayHandle } from './legacy-identity'
import { WorkspaceShots } from './workspace-shots'
import { closeLane, landLane, listLanes, openLane, repoOf } from './lanes'
import type { LaneInfo, LandResult } from '../shared/model'
import { laneGit } from './git'
import { republishDoors, servingChange } from './serving-identity'
import { createAdmittedDeviceStore } from './admitted-devices'
import { createAccountPairDoor } from './account-pair'
import { pairingHandout } from './pairing-handout'
import type { PairingHandout } from '../shared/account-v2'
import { createReachPublisher, type ReachPublisher } from './reach'
import { createNetworkWatch } from './network-watch'
import { createCanvasRelay } from './canvas-relay'
import { loopbackDialer } from './canvas-bridge'
import { bootRelayPassLine } from './relay-pass-line-boot'
import { createSealTerminus } from './canvas-seal-terminus'
import { relayLineHeaders, sealProofHeaders } from './seal-proof'
import { createSealMarks } from './seal-marks'
import { createSealDevice } from './seal-device'
import { createSealPeers, SealPeerRelayError } from './seal-peers'
import { RELAY_UNAUTHENTICATED } from '../shared/machine-relay'
import { createSealPinStore } from './seal-pins'
import { answerPeer, blockedDesktopHoldings as blockedHoldingsOf, createBlockedLanes, forgetBlocked } from './seal-blocked'
import { createSealWatchKeys } from './seal-watch-keys'
import { forgetWatchSeal, watchDeviceHttp, watchSealHost } from './seal-watch-gate'
import { createSandboxOwnerSeal } from './sandbox-owner-seal'
import { createMachineRoad } from './machine-road'
import { machineDeviceHttp } from './machine-device-http'
import { deviceWords, keyWords } from '../shared/seal2/handshake'
import { sealedSwitchMemory } from './remote-switch-memory'
import { restoreSwitchWhenKeyed } from './remote-switch-restore'
import { singleConfirm } from './remote-switch-confirm'
import { createConnectCodes } from './connect-code'
import { IdleLock } from './lock'
import { mintPairInvite, mintPhoneInvite, mintWatchInvite, registerAccountIpc } from './account-ipc'
import { setPhoneInviter } from './phone-invite'
import { PhonePairing, setPhonePairHost } from './phone-pairing'
import { createRefusedPhones, refusalOnForget } from './refused-phones'
import type { AccountDoor, LoginAudit } from './login-cli'
import { paneInputs } from './pane-input'
import { injectWindowInput } from './ui-input'
import { localDeviceName } from './device-name'
import { machineProfile } from './machine-profile'
import { COMPANION_BOOTSTRAPS } from '../shared/lan-token-mode'
import { Requests, answeredStoreIn } from './requests'
import {
  DoorCallers,
  DoorSeats,
  seatedCallersFor,
  seatsApiOverAccounts,
  type ServedTeamRef
} from './door-seats'
import { Factors } from './factors'
import { SeatSettleQueue } from './seat-settle'
import { emit, isFreshInstall, resumeTelemetry, setTelemetryOn, startTelemetry, telemetryInstallId, telemetryOn, telemetryStatus } from './telemetry'
import { countUsage, flushUsage, sendUsage, startUsage } from './usage'
import { countedPairDoor, countedRoomInvites } from './usage-sites'
import { captureCrash, startCrashReports } from './crash-report'
import { createCrashTrail } from './crash-trail'
import { TELEMETRY_DEFAULT_ON } from '../shared/funnel-events'
import { createV2CallTokenVerifier, v2KeysOverHttp } from './v2-call-token'
import type { ServedCallersRow } from '../shared/seats'
import { buildGrantRoster } from './grant-roster'
import { CallCredentialService } from './call-credential'
import { makeCallCeremony } from './call-ceremony'
import { makeCallGate } from './call-gate'
import { CallConversationStore } from './call-conversation'
import { cutCallVersion } from './call-fork'
import { makeCallSession } from './call-session'
import { memoizeBriefly } from './call-cache'
import { CallsInFlight } from './call-inflight'
import { makeCallRun } from './call-run'
import { RecoverableStore, planRecovery } from './recoverable'
import { EventLog } from './event-log'
import { installProcessGuards } from './process-guards'
import { createSessionDrain, SESSION_DRAIN_TICK_MS } from './session-drain'
import { createWaitingLatch } from './waiting-latch'
import { openSettingsPage, type GuidePane } from './settings-guide'
import { createNoteLine, type NoteLine } from './note-line'
import { createNotifier, type AgentMoment, type MomentNote, type ShownNote } from './notifier'
import { artifactEndOf, artifactMomentOf, createMomentTracker, remoteMomentOf } from './hitl-moments'
import { createHitlCutoff, readHitlBook, recordHitlMarks } from './hitl-marks'
import { markOfRow, parseHitlMarks, type HitlMark } from '../shared/hitl-book'
import { readNotifyGuided, readNotifyPref, writeNotifyGuided, writeNotifyPref } from './notify-pref'
import { createPhonePush, type PushSubscriptionKeys } from './phone-push'
import { LazyTerminalAttachments } from './lazy-terminal'
import { planWorkspaceSwitch } from './workspace-switch'
import { SwitchRunner } from './switch-runner'
import { terminalHasLiveWork } from './session-liveness'
import { isClaudeCommand } from '../shared/claude-fork'
import { canonicalExternalUrl } from '../shared/external-url'
import { isChromiumErrorPage } from '../shared/browser-navigation'
import {
  claudeSessionFile,
  claudeSpawnCommand,
  claudeCwdRepair,
  keepSessionScans,
  locateClaudeSessionFile,
  realCwd,
  resolveClaudeSessionId,
  resolveExistingClaudeSession
} from './claude-fork'
import type { LiveClaudeView } from './claude-session-adoption'
import { pacedMap } from './paced'
import { resumableCards } from './sleep-resumable'
import { historyAsks } from './turn-history-asks'
import { isCodexCommand, resolveCodexRolloutByPid, validCodexSessionRef } from './codex-bind'
import { codexRolloutToFollow } from './codex-lineage'
import { harnessLaunchLine } from './harness-launch'
import { AgentNotices, noticeSent } from './agent-notice'
import { reportMissed, reportText } from './ask-report'
import { takeUpAsks } from './ask-takeup'
import { signPrompt } from '../shared/ask-sender'
import { asBoardSpeaker, speakerNote } from './board-speaker'
import { boardApi, boardBase, boardDoc, boardLines, boardName, boardPrompt, boardUrl, ensureBoardCard, postBoardOp, repointBoardCards } from './todo-board'
import { AppCardSeeds, ensureAppCards } from './app-cards'
import { BOARD_HOLDS_EVERY_MS, BoardHolds } from './board-holds'
import { createLocalNoteServer } from '../../note-site/server.mjs'
import { relayedRequest } from './host-gate'
import { noteCrew } from './note-crew'
import { carryFile, endedAway } from './board-carry'
import { BoardTurns, type BoardArtifact } from './board-turns'
import { APP_ID as APP_BOARD_ID, createAppBoard } from './app-board-remote'
import { APP_ID as APP_TABLE_ID, createAppTables, roomGuests, type AppTables } from './app-table-remote'
import { appResourceFor } from '../shared/app-access'
import { agyLastConversation } from './agy-bind'
import { devinNewerLock } from './devin-bind'
import { hostedNewerTranscript } from './hosted-bind'
import { probeHeld } from './pid-held-probe'
import { piAdoptableSession, piLaunchBinding, resolvePiSessionByPane } from './pi-bind'
import {
  applyTuning,
  fleetTuning,
  subjectOf,
  TuneAsks,
  TuningCache,
  tuningStateOf,
  type TuneDeps
} from './agent-tuning'
import type { AgentTuning, TuneKnob } from '../shared/agent-tuning'
import { relaunchInPlace, type RelaunchDeps } from './agent-relaunch'
import { MAC_VIEWER, type RemoteBuild, type ViewerWho } from '../shared/remote-access'
import { parseUseUrl } from '../shared/use-url'
import { listMacScreens, macKeystrokes, readMacListedApp, readMacSession } from './mac-bridge'
import { linuxScreenRefusal } from './linux-screen'
import { linuxHandFor } from './linux-input'
import { windowsHandFor, type ShellApp } from './windows-input'
import { shellFrameEncoderFor } from './shell-image'
import { shellStreamerFor } from './shell-stream'
import { shellFocusReaderFor } from './shell-focus'
import { createRemoteDesk, remoteGate } from './remote-desk'
import { createUpdateCheck, shellInstallsUpdates } from './update-check'
import { createUnlockDoor, loadUnlockKey, unlockMissesFile } from './remote-unlock'
import { admissionEpoch, createRememberedUnlocks } from './unlock-remembered'
import { createUnlockGrantDoor } from './unlock-grant'
import type { SealKeyPair } from '../shared/relay-seal'
import { fingerprintOfDigest } from '../shared/key-fingerprint'
import type { UpdateStatus } from '../shared/update-check'
import { commandRun, createSessionReader, linuxSession, remoteBuild, remoteSettingsFile } from './remote-probe'
import { createRemoteTray } from './remote-tray'
import { claudeSettingsGateway, launchPick, newAgentPlan, withGatewayModel } from './claude-model-route'
import { harnessFor, namedLaunch, settlesFromFile, type Harness as HarnessEntry, type PidHeldBind, type SessionField } from './harness'
import { harnessHas } from './harness-features'
import { claudeBoxEmpty, inputFor } from './harness-input'
import { StuckSends, leftWords } from './stuck-send'
import { boxTaken, dropOldMark } from './box-free'
import { createQueueStore } from './dispatch-queue-store'
import { HARNESS_CARDS, HARNESS_IDS, HARNESS_NAMES, isHarnessId } from '../shared/harness-catalog'
import { ROUTABLE } from '../shared/harness-route'
import { MAGPIE_AGENT } from '../shared/agents-page'
import { agentVersionProbe, buildAgentPage } from './agents-page'
import { supportFor, unsupported, type PerHarness } from '../shared/harness-support'
import { canRestoreExact as exactGate, isRefOwned, sessionOnDisk } from './recover-gate'
import { blocksResume, holderOf, liveSessionHolders, planHeldSessionFork, type SessionHolder } from './claude-live-session'
import { createTurnStopper } from './stop-turn'
import { subagentFileOf } from './subagents'
import { SubagentReader } from './subagent-reader'
import { SignalsStore } from './subagent-signals-store'
import { parseSubagentStreamId } from '../shared/subagents'
import { SubagentSweep, type SweepCard } from './subagent-sweep'
import { HarnessSubagents, type ChildHarness, type ChildStream } from './harness-subagents'
import {
  liveSessionOfPane,
  mayLookUpCold,
  oracleSweepCovers,
  oracleVerdict,
  ORACLE_BOOT_DELAYS_MS,
  ORACLE_SWEEP_MS,
  PANE_PID_MISS_TTL_MS,
  PanePidCache,
  processAlive
} from './claude-session-oracle'
import { RebindDamper } from './rebind-damper'
import { createRestoreHandlers, registerRestoreIpc, RestoreHandlers } from './restore'
import { withSessionLineage } from './session-lineage'
import { LineageSpill, installLineageSpill } from './lineage-spill'
import { carrySessionToCwd } from './session-move'
import { moveTerminalCwd } from './terminal-cwd'
import { createBrowserCast } from './browser-cast'
import { createLayoutRoute, dispatchUpgrade } from './layout/layout-route'
import { layoutOn } from './layout/layout-setting'
import { noCastEncoder, shellCastEncoderFor } from './cast-encoder'
import { createBrowserCastIpc } from './browser-cast-ipc'
import { WatchPairing } from './watch-pairing'
import { createWatchHost } from './watch-host'
import { inviteWatch, setWatchHost, watchSealedRouteAllowed } from './watch-routes'
import { BrowserThumbCache } from './browser-thumb-cache'
import { createTileWake } from './browser-tile-wake'
import { browserThumbKeep } from './browser-thumb-keep'
import { machineCopy, registryArgument } from '../shared/machine-words'
import { commandRunsInMain, mainDrawsCard } from './browser-owner'
import { REFUSAL_FOR_A_PERSON } from './host-claim'
import { findChrome, type HeadlessPageState } from './headless-chrome'
import { interactiveBrowserDefault, noBrowserEngineWords, relayOrigin, widenedPath } from './launch-defaults'
import { createLaunchSettings, launchSettingsPath } from './launch-settings'
import { createSkinStore, skinPath } from './skin-store'
import { accountSkinFrom, type SkinId } from '../shared/skins'
import { forgetCardWindow } from './use-window-memory'
import { addPaneDirs, installerDirs, panePath } from './pane-path'
import { bootStep, diskRefusal, paintFailure } from './boot-failure'
import { EXIT_REFUSED } from './daemon/exit-refused'
import { accessHandlers, registerAccessIpc } from './access-ipc'
import { registerShareIpc, shareHandlers } from './share-ipc'
import type { OwnerOps } from './owner-routes'
import { registerRoomInviteIpc } from './room-invites-ipc'
import { MagpieWeb, MAGPIE_WEB_FILE } from './route/magpie-web'
import { cookieAllowedFor, fileSignedCards, MAGPIE_CARDS_FILE, openMagpieCardSession, stripMagpieCookies, type MagpieSheetDeps } from './magpie-card-open'
import { configuredEndpointInventory, plainRemoteProviders, providersFile, remoteLoopbackPorts, remoteLoopbackProviders } from './route/remote-ports'
import type { LiveValues } from '../shared/launch-settings'
import { magpieBinary, magpieRunner, ShareKeys } from './route/share-keys'
import { fileIntentStore, INTENT_FILE } from './route/share-intents'
import { fileAuditLog, SHARE_AUDIT_FILE } from './route/share-audit'
import { createMagpieRemote } from './magpie-remote/setup'
import { desktopsUnreadWords } from './magpie-remote/auto-connect'
import { HeldPrompts, heldForTrust, spawnAfterTrust } from './trust-respawn'
import { reattachDelivery } from './dispatch-reattach'
import { createSandboxHost } from './sandbox-host/host'
import { readHugePages } from './sandbox-host/huge-pages'
import { createCookrewCloud } from './cloud/setup'
import { registerCloudIpc } from './cloud/cloud-ipc'
import { PROVIDER_HOST_VAR } from './cloud/provider-eligible'
import { readE2bConnection } from './sandbox-host/e2b-env'
import { loadE2bSdk } from './sandbox-host/sdk'
import { fileLedger, SANDBOX_LEDGER_FILE } from './sandbox-host/ledger'
import { fsBootDir, runSandboxBoot, SANDBOX_BOOT_VAR, sandboxSeedOf } from './sandbox-boot'
import { createMachineCredit } from './fleet/machine-credit'
import { fleetMachineChanged } from './fleet/mount'
import { statefulCards } from './fleet/sources'
import { createShareSender } from './sandbox-share/sender'
import { createShareSink } from './sandbox-share/sink'
import { createShareUploads } from './sandbox-share/uploads'
import { fileShareRecords, SHARES_FILE } from './sandbox-share/records'
import { SHARE_ROOT } from '../shared/sandbox-share'
import { createRoomHost } from './room/room-host'
import { memberBrowser } from './room/room-browse'
import { ROOM_TARGET_FILE, writeRoomTarget } from './room/room-target'
import { ROOM_DIR_NAME } from './room/room-log'
import { roomAsk } from './room/room-ask'
import { createGuestClient } from './room/guest-client'
import { createRoomGuestDoor, roomGuestAddressOf } from './room/room-guest-door'
import { OWNER_DOOR_BODY_MAX, ownerDoorPathOf } from './owner-door'
import { createRoomChat, registerRoomChatIpc } from './room/room-chat'
import { createRoomCardsClient, registerRoomCardsIpc } from './room/room-cards-client'
import { roomHostedVerdict } from './room/room-collab'
import type { RoomDoor } from './room/routes'
import { ROOM_HARNESSES, type RoomMaker } from './room/room-make'
import { nameFromPrompt } from '../shared/agent-name'
import { createCatalogRefresh } from './magpie-remote/catalog-refresh'
import { magpieSeatGate, trackServedSeat } from './magpie-remote/seat-gate'
import { afterPeerAnswer, sweepBlocked } from './magpie-remote/blocked'
import { callerIsMagpie } from './magpie-remote/caller'
import { createTailnetView } from './route/tailnet'
import { MAGPIE_REMOTE_KIND } from '../shared/remote-magpie'
import { createFtpDoor } from './ftp/ftp-door'
import { FTP_SEAL_KIND } from './ftp/ftp-tunnel'
import { AccessStore, probeEndpoint } from './agent-access'
import { macKeychain } from './pane-keychain'
import { createSetupLines, registerSetupLineIpc, shellHoldsTerminal } from './setup-line'
import { SETUP_CARD_NAME, SETUP_CARD_PRESET } from '../shared/setup-line'
import { FirstTasks } from './first-task'
import { registerFirstRunIpc } from './first-run-ipc'
import { FirstRunStore } from './first-run-store'
import { machineProbe, probeTools, readLoginShellDirs } from './preflight'
import { HeadlessBrowserManager } from './headless-browser-manager'
import { createCardCookieVault } from './card-cookie-vault'
import { createJarStore } from './signin-jar'
import { createSigninShare } from './signin-share'
import { createJarKeyStore, syncJar, type JarApi, type JarRemote } from './signin-jar-sync'
import { createHandoffBook } from './browser-handoff'
import { createHandoffEvents } from './handoff-events'
import type { BrowserHandoff } from '../shared/browser-handoff'
import { withCookrewMcp } from './route/cookrew-mcp'
import { createArtifactBook } from './artifact-book'
import { createArtifactHost } from './artifact-host'
import { createArtifactHandoffs } from './artifact-handoffs'
import { createArtifactDesk } from './artifact-desk'
import { createConnectionWorkspaces, createRemoteQuota, handleRemoteMcp, type RemoteMcpDeps } from './artifact-mcp-remote'
import { mcpResourceFor } from '../shared/mcp-access'
import { REGISTRY_KEY_TTL_MS, registrySignatureHolds } from './registry-token'
import { createRoomArtifacts, type RoomArtifacts } from './room/room-artifacts'
import { artifactRef } from './artifact-view'
import { ArtifactError } from './artifact-book'
import { ARTIFACT_TOOLS } from './artifact-tools'
import { createGuideBook } from './guide-book'
import { cookiesForNative, cookiesFromNative, ViewLogins, type NativeCookieDeps } from './native-card-cookies'
import { addsKeys, bringsMore, liveStorage, READ_STORAGE_SCRIPT, writeCardSignin, writeStorageScript, type CardSigninDeps, type PageStorage } from './card-signin'
import { NativePages } from './native-page-driver'
import { checkHandback, type HandbackSignin } from './handback-signin'
import { pageStatePatch } from './chrome-page-state'
import { HeadlessBrowserCommandEngine, withActiveUrl } from './headless-browser-command'
import { browserForCaller, keptBrowsers } from './browser-reach'
import { reapOrphanBrowserProfiles, removeBrowserProfile } from './browser-profile-store'
import { HeadlessReaper, reapOrphanChrome } from './orphan-chrome'
import { keepCachesOutOfIndex } from './cache-noindex'
import { installTscGate } from './tsc-gate'
import { pressureOf, readMachineMemory, sleepColdLookups, sleepWindowMs, type PressureLevel } from './machine-pressure'
import { sweepStaleAgents } from './agent-reconcile'
import { IdleSleep, idleSleepMsFrom, type SleepFacts } from './agent-sleep'
import { PtyViewers } from './pty-viewers'
import { reasonAwake, sleepReport, writeSleepReport } from './sleep-report'
import { AgentWaker } from './agent-wake'
import { cronArmedIn, gatherSleepEvidence, paneHolder, quietSince, readProcTable, sessionMoved } from './agent-sleep-evidence'
import { purgeRegenerableProfileData, reapOrphanPartitions } from './browser-storage-gc'

import { TraceReader, type SessionWatchSpec } from './trace'
import { createKeptDocuments, keptDocumentsEnabled } from './kept-documents'
import { defaultStreamStateDir } from './stream-state'
import { createStreamService } from './stream-service'
import {
  streamBlocks,
  streamIndex,
  streamOpen,
  streamTail,
  type StreamCursorRequest,
  type StreamIpcDeps
} from './stream-ipc'
import { copyMarks } from './marks'
import { LatestFileWatcher } from './latest-watch'
import { SessionTurnSync } from './session-sync'
import { RoleStore, type ListedRole, type RoleSaveResult } from './roles'
import { RoleService } from './role-service'
import { distillerFor, runDistiller } from './role-distill'
import { onPath } from './route/setup'
import {
  TeamStore,
  copyTeam,
  forkTeam,
  resolveTargetDir,
  workspaceFromTemplate,
  entryAgentOf,
  orchAgentOf
} from './teams'
import http from 'node:http'
import { MOBILE_HTTPS_PORT, MOBILE_PORT } from './mobile-ports'
import { createRelayServing } from './relay-serving'
import { doorMovedSentence } from '../shared/door-ownership'
import { startRelayProxy, type RelayProxy } from './relay-proxy'
import { importedDoors, rememberDoor, resolveDoor } from './relay-doorbook'
import { SERVED_SESSION_END_PATH } from '../shared/served-transcript'
import { prepareChoresDir, trustDirectory, type TrustOutcome } from './claude-trust'
import { ClaudeCardPrep } from './claude-card-prep'
import { forgetBoxOfOldProcess, forgetDeadBox } from './dead-box'
import { DoorTranscript } from './door-transcript'
import { DoorWatch } from './door-watch'
import { doorNameOf, transcriptSourceFor } from './transcript-source'
import { readJson, respondJson } from './mobile-http'
import { publishedLocalAddresses } from './local-interfaces'
import { wireServing, type Serving } from './session-serving'
import { servedTemplateFile } from './served-persist'
import { bootWorkspaceInPlace } from './session-boot'
import { openWorkspace, workspaceCheck } from './workspace-door'
import { CONDUCTOR, seedConductor } from './seed-conductor'
import { inspectForks, planWorkspaceRemove, removeFork, type ForkScope } from './workspace-fork-check'
import type { WorkspaceRemovePlan } from '../shared/workspace-door'
import { inSessionsRoot, profileDigest, servedConfinement, servedProfile, spawnMode, type ServedSpawnContext } from './session-spawn'
import { SeatLedger, lsofCwds, seatGate, type SeatGate } from './seat-ledger'
import { sessionsRootOf } from './owner-secrets'
import { makeEntryTerminalLookup, rmSandbox } from './session-instantiator-mount'
import { ACCOUNT_SUB_PREFIX, ServedCallers } from './served-callers'
import { serviceGrants } from './service-grants-store'
import { servedSessionProvisioner } from './served-onboarding'
import {
  gateCaller,
  handleServedRoute,
  identifyCaller,
  type ServedEndpointDeps
} from './served-endpoints'
import { handleServedLineRoute, type LinePtyView } from './served-line'
import {
  orchTerminalNode,
  parseAccountAddress,
  parseServeAddress,
  safeFaceName,
  validateFace,
  type ImportFace,
  type ServeTarget
} from './import-session'
import { signInToDoor } from './served-admission'
import { createServeGate, handOffCheckout } from './serve-gate'
import { PendingCheckouts } from './pending-checkout'
import { doorBearer, type DoorBearerPort } from './door-bearer'
import { expiryWarningDue } from '../shared/session-renew'
import { buildX402Payment, deviceWallet } from './x402-caller'
import { servedTurnReply } from './served-turn-reply'
import { handleServedPayRoute } from './served-pay-route'
import { railSettle } from './payment-rails'
import { createServedPaymentConfig } from './served-payment-config'
import {
  createStripeRedemptionStore,
  stripeCreateCheckout,
  stripeGet,
  stripePost,
  stripeSettle
} from './stripe-rail'
import {
  createNonceLedger,
  paymentRequirements,
  postJson,
  x402Settle,
  type PaymentRequirements
} from './x402-rail'
import { type ServedTemplate } from './session-served'
import { servedPaymentRails } from '../shared/served-payment-rails'
import type { ServeTransport } from '../shared/serve-transport'
import { PinStore } from './pin-store'
import { rekeyPinsByUuid } from './pin-rekey'
import { cutVersionPin } from '../shared/version-pin'
import { TeamClipboard } from './team-clip'
import { TerminalCloser, type CloseOutcome, type Survivor } from './terminal-close'
import { attachFailure, blockStands, cleanTail, commandWord, exitFailure, launchBlock } from './launch-check'
import { inOneStretch } from './one-stretch'
import { takePaneExit } from './pane-exit'
import { PaneFollower } from './pane-follow'
import type { LaunchFailure } from '../shared/launch-failure'
import type { EventActor } from './event-log'
import { provedSessions, strayPanes } from './orphan-reap'
import type { StrayPane } from '../shared/stray-pane'
import { UNCOPYABLE_PHASES, type TurnPhase } from '../shared/turn'
import { GitInfoCache, addWorktree, git as runGit } from './git'
import { uiCommandOpen } from '../shared/turn'
import type { TerminalActivity } from '../shared/turn'
import { defaultAttachmentsDir, saveAttachment } from './attachments'
import { fileStoreDir, isFileCard, keepAsCard, storeBytes, storeFile, type KeptFileArtifact, type StoredFile } from './file-artifacts'
import { createPromptImageReader, imageRefOf } from './prompt-image'
import { adoptPictures } from './picture-adopt'
import { servedSessionKey } from './storage-gc-served'
import { sweepStorageInWorker } from './storage-gc-worker'
import { markSweepStarted, sweepDue } from './storage-gc-cadence'
import { mainTreesOf, trimRepoWorktrees } from './worktree-trim'

// The loose words' door (loose-words.ts), made with the IPC handlers; the phone's /api/loose reads it.
let looseWordsDoor: LooseDoor | null = null

// ── COMPOSITOR BUDGET — the golden-frame flicker ─────────────────────────────
// Chromium sizes its raster-tile budget from a conservative GPU-memory guess.
// A 3.5K retina window full of layers (canvas cards, a zoomed WebGL terminal,
// half a dozen cr-blink animations invalidating every 500ms) exceeds it, the
// log floods with "tile memory limits exceeded, some content may not draw",
// and whole regions of chrome — header, dock, the zoom frame — blink in and
// out in step with the animations. Observed live 2026-08-26. Must be set
// before app ready; a real budget stops the tile drops at the source.
app.commandLine.appendSwitch('force-gpu-mem-available-mb', '2048')

const dirname = path.dirname(fileURLToPath(import.meta.url))

// What a pane gets, in every build: installers' dirs now, what the login shell
// adds when the check (or, packaged, this read) learns it. process.env.PATH is
// another matter: it picks the terminal host, so only a packaged app widens it.
addPaneDirs(installerDirs(homedir()))
if (app.isPackaged) {
  process.env.PATH = widenedPath(process.env, homedir())
  void readLoginShellDirs().then((dirs) => {
    addPaneDirs(dirs)
    firstRunStore.rememberDirs(dirs)
  })
}

/** A boot step failed: say why in a window, if the app can still draw one. */
const bootFailed = (error: unknown): void => {
  const refusal = runsAsDaemon(app) ? diskRefusal(error, cookrewHome()) : null
  if (refusal !== null) {
    console.error(refusal)
    app.exit(EXIT_REFUSED)
  }
  paintFailure(() => app.whenReady(), () => new BrowserWindow({ width: 640, height: 420 }), error)
}

// The durable lineage, installed BEFORE the store can patch a node: every
// session id ever bound to a card gets a copy outside workspace.json, so the
// 2026-09-06 loss shape (the node's capped array was the only record, and the
// cap dropped the oldest id) cannot cost a transcript again. Installed here
// and nowhere else — a unit test that constructs a store gets the no-op sink.
installLineageSpill(new LineageSpill())

// Asked before the store writes its first file: after that, every home looks
// like an upgrade, and `installed` must not fire for everyone already here.
const freshInstall = isFreshInstall()
startTelemetry({ appVersion: app.getVersion(), defaultOn: app.isPackaged && TELEMETRY_DEFAULT_ON })
// The steps before a crash (crash-trail.ts): this run's usage counts, on disk the moment they happen.
const crashTrail = createCrashTrail()
// The core flows' daily counts (usage.ts): the same switch, the same install id, one row a finished day.
startUsage({ appVersion: app.getVersion(), isOn: () => app.isPackaged && telemetryOn(), installId: telemetryInstallId, trail: crashTrail.note })
// Crash reports: written to <COOKREW_HOME>/crash-reports with both processes' last steps, sent only by the person's choice (crash-report.ts).
startCrashReports({ appVersion: app.getVersion(), breadcrumbs: crashTrail.breadcrumbs })

/**
 * A SANDBOX DEVICE: the template started this app with COOKREW_SANDBOX_BOOT
 * naming the boot directory it wrote first. Its first workspace is the boot's
 * (sandbox-boot.ts · sandboxSeedOf), and its one agent is the boot's to make.
 */
const sandboxBootDir = ((dir) => (typeof dir === 'string' && path.isAbsolute(dir) ? dir : null))(process.env[SANDBOX_BOOT_VAR])
const store = bootStep(() => new WorkspaceStore(undefined, {
  parkedRecheckMs: PARKED_RECHECK_MS,
  ...(sandboxBootDir ? { seed: sandboxSeedOf(fsBootDir(sandboxBootDir)) } : {})
}), bootFailed)
/** Version pins per terminal (§10) — what the rail's third marker class draws. */
const pinStore = new PinStore()

// Windows under the MyGo app: panes run PowerShell in ConPTY (windows-panes.ts); Electron's never.
setWindowsPanes(process.platform === 'win32' && runsAsDaemon(app))
const ptys = bootStep(() => new PtyManager({ instance: app.getPath('userData') }), bootFailed)
// Another live Cookrew owns the herdr session (a QA run with its own userData
// slips past the single-instance lock below). This one has not run a single
// session command and must not: on 2026-09-18 such an instance closed all 56
// panes of the fleet. See host-claim.ts.
if (ptys.hostRefusal) {
  console.error(ptys.hostRefusal)
  // A Dock launch has no console: without the box the app just never appears.
  // showErrorBox is allowed before 'ready' and blocks until dismissed.
  dialog.showErrorBox('Cookrew is already running', REFUSAL_FOR_A_PERSON)
  app.exit(1)
}
// Liveness covers EXISTENCE, not attachment: every terminal node — including
// inactive-workspace agents this process never spawns an attach for — pins
// its lease generation against tombstone eviction, and any write-ahead
// input-provenance fact from the previous process adopts fail-closed here.
defaultProducerLease().seedLive(store.terminalsAcross().map((node) => node.id))
/**
 * terminal.booted (p95-p98 spec, wave 3): spawn → the agent is reachable.
 *
 * The ready signal is herdr's OWN agent state — the first state it reports
 * for a pane that had none, which its detector cannot produce before an agent
 * is actually running (see boot-latency.ts). Wired here rather than inside
 * PtyManager so the emission rides the store's choke-point like every other
 * event, and so the whole feature is absent — not degraded — on a backend with
 * no lifecycle signal: `statusFeed()` is null under tmux and direct, nothing
 * subscribes, and no boot is ever timed. The asymmetry is deliberate: tmux can
 * say a pane exists, never that the agent inside it came up, and a metric that
 * meant different things per backend would be worse than one that is missing.
 */
const boots = new BootLatency()
boots.on('booted', ({ terminalId, durationMs }: BootSample) => {
  const node = store.node(terminalId)
  // Actor is the AGENT for the same reason turn.completed is: nobody typed
  // this event, an agent coming up produced it.
  store.withOpContext({ actor: 'agent' }, () =>
    store.recordEvent('terminal.booted', terminalId, node?.name ?? terminalId, undefined, durationMs)
  )
})
statusFeed()?.on('status', ({ sessionName }: StatusObservation) => boots.ready(sessionName))
// Held rather than inlined: both the Activity Board and checkpoint search read
// the WHOLE ledger (turnStore.loadAll()) to span workspaces the tracker cannot
// see. A second TurnStore would be a second cache serving stale turns.
const turnStore = new TurnStore(undefined, undefined, undefined, { recheckMs: LEDGER_RECHECK_MS })
watchLedgers([turnStore.dir, turnStore.annotationsDir])
// Read-only SCOPE token, persisted 0600 (~/.cookrew/wall-token). Authorizes
// GETs on the same routes as the pairing token — not a separate interface.
const wallToken = loadOrCreateReadOnlyToken()
/**
 * Pairing credential, passed EXPLICITLY so it reaches handleMobileApi. Without
 * this the token only ever reached the pairing URL builder, leaving
 * mobile-api's gate — and therefore /api/board — reading
 * `deps.pairingToken === undefined` and letting every request through.
 *
 * PERSISTED (~/.cookrew/pairing-token, 0600) rather than minted per run: a
 * per-run UUID unpaired every phone on every restart, which the phone had no
 * way to report. Because this value is supplied, it is what mobile-server
 * adopts — its own persisted fallback is only reached by callers that pass
 * nothing.
 */
const pairingToken = loadOrCreatePairingToken()
/**
 * L2 probe: phase for panes the TurnTracker cannot see (any workspace but the
 * active one). Only DETACHED sessions are captured — attached terminals are
 * already full-fidelity L1 — and the sampler parks itself when nothing is
 * detached, so an idle machine pays nothing.
 */
const turns = new TurnTracker(summarizeTurn, turnStore, undefined, sousReadiness)
const sessionSync = new SessionTurnSync(turns, undefined, {
  // Settle confirmation for background dispatches: on a quiet poll, let the
  // file observer close an armed dispatch — unless herdr's push feed says
  // the agent is still working/blocked. The positive signal may hold a turn
  // open (its real value through long silent tool calls); per the standing
  // asymmetry it never ends one, and its absence alone never completes
  // anything either — completion still needs the settled FINAL tail record.
  onQuiet: (terminalId) => {
    // No status veto here (Sol r3): completeFromHistory demands parser
    // finality plus exact identity, which is STRONGER evidence than any
    // status claim — a feed stuck at 'working' must never strand a
    // natively finalized dispatch. Status still holds the DRAIN open
    // (holdOpen below); it just cannot outrank a durable final row.
    turns.completeFromHistory(terminalId)
  },
  // Sol r1 P0: a switched-away human turn inside a long silent tool call must
  // not drain — herdr's working/blocked is the positive evidence that holds
  // the watch open (a hold, not a reset: drain fires on the first quiet tick
  // after it clears). Its absence is NOT evidence of rest; that asymmetry is
  // why drain also needs the full quiet window.
  // Soft hold: third-party status, subject to the 60s trust cap — a stuck
  // feed must not retain tracking forever (Sol r2/r3).
  holdOpen: (terminalId) => {
    const reported = agentStatus(sessionNameFor(terminalId))
    return reported === 'working' || reported === 'blocked'
  },
  // Hard hold: A4's observed-turn fact — first-party evidence the tracker
  // itself minted (live turn, confirmed delivery, surviving an untrack).
  // Exempt from the trust cap, like pins and subscribers; cleared only by
  // finality, interruption, or removal. The status feed supports the fact
  // but is never its sole representation (Sol r3).
  holdFact: (terminalId) => turns.hasOpenTurnFact(terminalId),
  isInTurn: (terminalId) => turns.inTurn(terminalId),
  onStale: (terminalId) => {
    // Each is a no-op for the other harness. A Codex card whose bound rollout
    // went quiet mid-turn is exactly what a backtrack looks like from here.
    followMovedCodexRollout(terminalId)
    void rebindRotatedClaudeSession(terminalId)
  },
  // Lets a subscriber START observation on a never-watched terminal — the
  // subscription is then the only hold, so a peek leaks nothing.
  resolveWatch: (terminalId) => traces.watchSpec(terminalId)
})
const routines = new RoutineScheduler(store, ptys)
const voice = new VoiceEngine()
// Saved roles v2 (roles.ts): a save is refused on any value the scrub would redact.
const roles = new RoleStore(undefined, { scrubValues: (text) => scrub(text) })
let localNoteServer: ReturnType<typeof createLocalNoteServer> | null = null
let localNoteOrigin: string | null = null
/** The game tables agents host on this computer (app-table-remote.ts); made once the local Note server stands. */
let appTables: AppTables | null = null
let appCardSeeds: AppCardSeeds | null = null
/** Swarm and Five beside the workspace's sheet, pinned once per workspace (app-cards.ts). Never in the way of anything. */
function pinAppCards(workspaceId: string, sheetUrl: string): void {
  try {
    appCardSeeds ??= new AppCardSeeds(path.join(cookrewHome(), 'app-cards.json'))
    ensureAppCards({
      nodes: store.workspaceState(workspaceId).nodes, sheetUrl, seeded: appCardSeeds.has(workspaceId),
      add: (made) => store.addNodeToWorkspace(workspaceId, made), refresh: (id, patch) => store.updateNodeUnsafe(id, patch)
    })
    appCardSeeds.add(workspaceId)
  } catch (error) {
    console.error('[cookrew] app cards: not pinned:', error)
  }
}

/** Each agent's latest turn activity, and when its phase last changed, for the TODO sheet's crew (note-crew.ts). */
const noteActivity = new Map<string, TerminalActivity>()
const noteSince = new Map<string, number>()
function noteActivitySeen(activity: TerminalActivity): void {
  if (noteActivity.get(activity.terminalId)?.phase !== activity.phase) noteSince.set(activity.terminalId, Date.now())
  noteActivity.set(activity.terminalId, activity)
}

/** A workspace's agent cards by the name the TODO board gives them (boardName); a name two cards share is none's. */
function boardAgentIds(workspaceId: string): Map<string, string> {
  const ids = new Map<string, string>()
  const ambiguous = new Set<string>()
  for (const node of store.workspaceState(workspaceId).nodes) {
    if (node.kind !== 'terminal' || node.servedSession) continue
    const name = boardName(node.name)
    if (ids.has(name)) ambiguous.add(name)
    ids.set(name, node.id)
  }
  for (const name of ambiguous) ids.delete(name)
  return ids
}
const teams = new TeamStore()
// Bring templates saved before the entry-orchestrator field onto the new logic:
// stamp each with its orch entry point. Non-destructive; logged once at boot.
{
  const migrated = teams.migrateEntryAgents()
  if (migrated > 0) console.log(`teams: migrated ${migrated} template(s) to the entry-orch logic`)
}
const gitCache = new GitInfoCache()
const agents = new AgentRegistry()
/** Dial turns typed into a pane but not yet confirmed by a reply. */
const tuneAsks = new TuneAsks()
/** Size+mtime-gated readout, so dozens of cards cost dozens of stats. */
const tuningCache = new TuningCache()
/** What each card was last TOLD, so an unchanged readout sends nothing. */
const tuningAnnounced = new Map<string, string>()
/** The same change-gated announcement the renderer gets, for phone streams. */
const tuningBus = new EventEmitter()
/** Each card's subagents when they change (subagent-sweep.ts), for phone streams. */
const subagentBus = new EventEmitter()
/** Each card's live monitors when they change (subagents.ts · Monitor), for phone streams. */
const monitorBus = new EventEmitter()
/**
 * 'changed' when the registry has taken a reach card that differs from the
 * last one it took: this Mac's addresses moved and the zone answers the new
 * names. Phone streams relay it as `reach` (mobile-api) and the renderer gets
 * `reach:changed`; both mean "try the direct path now, not after the gap" (a
 * WebRTC knock on a current console, a name race on an older one).
 */
const reachBus = new EventEmitter()
/**
 * THE BUILD THIS MAC SERVES (build-id.ts). Read now and every minute; a
 * change goes to every phone stream, whose page reloads itself when the
 * owner next switches away from it or back (renderer/build-watch.ts).
 */
const buildBus = new EventEmitter()
let buildId = readBuildId(app.getAppPath(), app.getVersion())
setInterval(() => {
  const next = readBuildId(app.getAppPath(), app.getVersion())
  if (next === buildId) return
  buildId = next
  buildBus.emit('build', next)
}, BUILD_CHECK_MS).unref()
/**
 * Signals on the cables: "A asked B" and "B answered A", one frame each, to
 * the desktop renderer over IPC and to every phone stream over SSE
 * (mobile-api). Minted by the CLI ask and by the dispatch engine; the owner's
 * own asks mint nothing, there being no cable from the owner.
 */
const cableSignals = new CableSignalBus()
/**
 * The internet gate's two stores (§9 · ④). The issuer signs this instance's
 * call credentials — owner-as-issuer, so nothing here reaches the registry —
 * and the grant record says who may call what. Both default closed: no agent is
 * callable until the owner exports it, and no caller holds a credential until
 * the owner enrols it.
 */
const callCredentials = new CallCredentialService()
const agentExports = new AgentExportStore()

const callConversations = new CallConversationStore()
/**
 * THE SEALED SLOTS (R4): ~/.cookrew/secrets/, one 0600 file of ciphertext per
 * name, the key in the keychain under this app's ACL (secrets-seal.ts). The
 * value goes in from the note slot (IPC `secret:put`, or the phone's owner-
 * token PUT) and comes out through `cookrew secret read` in an owner pane,
 * and through nothing else — not an event, not workspace state, not a log.
 */
const secrets = createSecretsStore({
  sealer: electronSealer(safeStorage),
  // Elsewhere a machine with no keyring keeps the 0600 file: refusing there
  // would take the slots away. A Mac always has a keychain to refuse from.
  requireSealer: process.platform === 'darwin',
  excludeFromBackup: (dir) => excludeFromBackup(dir, { warn: (message) => console.error(`[cookrew] ${message}`) }),
  warn: (message) => console.error(`[cookrew] ${message}`)
})
/**
 * THE DIRECT LINK BY WEBRTC (rtc-peer.ts): a phone on the relay offers, this
 * Mac answers on exactly the addresses it publishes — the LAN first, then
 * the tailnet — and the link needs no name and no certificate authority.
 */
/** The relay node's TURN credentials for the direct link; read at answer time, after boot set up the line. */
const rtcTurn = createRtcTurn({
  node: () => passLine?.nodes()[0] ?? null,
  pass: (node) => accounts.relayCallerPass(node),
  drop: (node, jti) => accounts.dropRelayCallerPass(node, jti)
})
const rtcHost = createRtcHost({
  hosts: () => {
    const endpoints = mobileEndpointList()
    const v4 = (kind: string): string[] =>
      endpoints.filter((e) => e.kind === kind && /^\d{1,3}(\.\d{1,3}){3}$/.test(e.host)).map((e) => e.host)
    return [...new Set([...v4('lan'), ...v4('tailscale')])]
  },
  deviceId: () => accounts.account()?.deviceId ?? null,
  // THE BINDING (shared/rtc-bind.ts): the offer's and the answer's DTLS
  // fingerprints under this Mac's device key, so the relay that carries the
  // SDPs cannot put itself in the middle of the link. No connect code.
  signer: () => {
    const account = accounts.account()
    return account ? { jwk: account.publicKeyJwk, sign: (message: string) => signWithDevice(account, message) } : null
  },
  // THE SECOND STAGE, when the console asks for it (`turn: true`) and unless
  // ~/.cookrew/rtc-turn.json turns it off (rtc-turn-setting.ts, on by default):
  // the TURN server of the trusted relay node this Mac holds its line at
  // (rtc-turn.ts, rtc-trusted-node.ts), asked on a caller pass. Off, no line,
  // another node, no pass: no TURN, the answer LAN and tailnet only.
  turn: () => (readRtcTurnSetting() ? rtcTurn.servers() : Promise.resolve(null)),
  // THE FIRST STAGE (`stun: true`): STUN only at the trusted node's fixed
  // address, and only while this Mac holds a line there (rtc-trusted-node.ts).
  heldRelayNodes: () => passLine?.nodes() ?? [],
  log: (message) => console.error(`[cookrew] ${message}`)
})
/**
 * THE SCRUB (scrub.ts): every string that leaves main for a pane, a phone,
 * a wall or a ledger. The sealed values are read per call from the store,
 * the tokens from where they live; nothing is cached across calls.
 */
const scrub = createScrubber({
  secrets: () =>
    secrets
      .list()
      .map((row) => secrets.read(row.name)?.value)
      .filter((value): value is string => typeof value === 'string'),
  // The pairing token, the gateway's bearer, and the scoped key Sous will
  // speak with (sous-config.ts) — read when the table is rebuilt.
  tokens: () => [activePairingTokenValue(), routeService.gatewayKey(), sousGatewayKey()],
  env: process.env,
  // A seal or a removal drops the table at once; otherwise it lives 2 s.
  onChange: (listener) => void secrets.onChange(listener)
})
/** The audit line every read and every missing read leaves: name only. */
/** The account for `cookrew login`, once its channels are registered. */
let accountDoor: AccountDoor | null = null
/**
 * What only the machine's own window had (owner-routes.ts): one implementation, asked by the
 * window's channels and by every door of the owner's. Null until the channels are registered.
 */
let ownerOps: OwnerOps | null = null

/**
 * A SIGN-IN ATTEMPT FROM A TERMINAL, ON THE RECORD, whichever way it went: a
 * refusal is the line an agent's try leaves. Nothing typed ever reaches this.
 */
const auditLogin = (event: LoginAudit): void => {
  const hit = store.nodeAcrossWorkspaces(event.terminalId)
  const home = store.workspaceOfNode(event.terminalId)
  const workspaceId = hit?.workspaceId ?? home?.id ?? store.focusedId
  events.append({
    type: event.type,
    entityId: event.terminalId,
    entityName: hit?.node.name ?? event.terminalId,
    workspaceId,
    workspaceName: home?.name ?? store.list().workspaces.find((w) => w.id === workspaceId)?.name ?? workspaceId,
    // A sign-in that went through got past every check for a person.
    actor: event.type === 'account.login-refused' ? 'agent' : 'user',
    timestamp: Date.now(),
    details: scrub(event.details)
  })
}

/**
 * A secret's activity, said aloud (secret-activity.ts). The toast is for the
 * owner at the window, so this is for the one who is not; it costs the gate's
 * quiet only when it actually speaks.
 */
const secretNoticeGate = noticeGate()
const noticeSecret = (type: SecretActivityType, who: string, name: string): void => {
  if (mainWindow?.isFocused()) return
  if (secretNoticeGate(`${type}|${who}|${name}`)) showNotification(secretNotice(type, who, name))
}

/** A seal or a delete from a door the owner uses. The name stays in `details`, the one field the wall loses. */
const recordSecretChange = (change: SecretChange): void => {
  const workspaceId = store.focusedId
  events.append({
    type: change.type,
    entityId: 'secrets',
    entityName: change.source,
    workspaceId,
    workspaceName: store.list().workspaces.find((w) => w.id === workspaceId)?.name ?? workspaceId,
    actor: 'user',
    timestamp: Date.now(),
    details: scrub(change.name)
  })
  noticeSecret(change.type, change.source, change.name)
}

/** The sealed slots as the owner's own window writes them: a change there is told as made at this Mac. */
const desktopSecrets = withSecretActivity(secrets, 'This Mac', recordSecretChange)

const auditSecret = (event: SecretAudit): void => {
  const hit = store.nodeAcrossWorkspaces(event.terminalId)
  const home = store.workspaceOfNode(event.terminalId)
  const workspaceId = hit?.workspaceId ?? home?.id ?? store.focusedId
  // A name nobody sealed gets a slot to land on (secret-note.ts) BEFORE the
  // row is written, so the row can name the note. Best effort: a canvas that
  // refuses the note still gets its audit line.
  if (event.type === 'secret.requested') {
    try {
      // The slot is the asking agent's doing: it lands in the HITL bar as theirs.
      const asking = hit?.node.kind === 'terminal' && isAgentTerminal(hit.node.id)
      const askingActor = (hit?.node as TerminalNodeData | undefined)?.orch ? 'orch' : 'agent'
      const asAsker = <T,>(fn: () => T): T => (asking ? store.withOpContext({ actor: askingActor }, fn) : fn())
      ensureSecretSlotNote(
        {
          nodesOf: (id) => store.workspaceState(id).nodes,
          createNote: (partial, id) => asAsker(() => store.createNote(partial, id)),
          writeNote: (id, content) => asAsker(() => store.writeNote(id, content)),
          connect: (from, to) => void store.connectAcross(from, to)
        },
        {
          workspaceId,
          asker: hit?.node.kind === 'terminal' ? (hit.node as TerminalNodeData) : null,
          name: event.name
        }
      )
    } catch (error) {
      console.error(`[secrets] could not make a slot for ${event.name}:`, error)
    }
  }
  events.append({
    type: event.type,
    entityId: event.terminalId,
    entityName: hit?.node.name ?? event.terminalId,
    workspaceId,
    workspaceName: home?.name ?? store.list().workspaces.find((w) => w.id === workspaceId)?.name ?? workspaceId,
    actor: 'agent',
    timestamp: Date.now(),
    // `<name>` or `<name> note:<id>` when a note on that canvas has the slot —
    // scrubbed like every string that leaves main, for everyone, not only
    // the wall (which still gets no details at all).
    details: scrub(
      secretAuditDetails(
        event.name,
        store.workspaceState(workspaceId).nodes.flatMap((node) => (node.kind === 'note' ? [node] : []))
      )
    )
  })
  noticeSecret(event.type, hit?.node.name ?? event.terminalId, event.name)
}
/**
 * The pre-credential lookup, memoized for a beat (Tinker HIGH-2).
 *
 * An unauthenticated call resolves a NAME before any credential is examined —
 * 404 before 401, so a caller cannot map the room — and for a workspace that is
 * not resident that read comes off disk. Cheap, not reordered: see
 * call-cache.ts for what the window can and cannot cost.
 */
/**
 * Calls currently being served, per workspace. Liveness fact 3 — see
 * call-inflight.ts for why the inferred turn-phase signal is not enough on its
 * own for a call to a PARKED workspace, which is the case §9 exists for.
 */
const callsInFlight = new CallsInFlight()
const callNodesOf = memoizeBriefly((workspaceId: string) => store.workspaceState(workspaceId).nodes)

// ── R30 SERVING — the instantiator subsystem, assembled once ─────────────────
//
// This constructs the machinery; the call path consults it (mobile-server) and
// the spawn path reads `servedSpawnContexts` to confine a served terminal. All
// side effects stay behind seams the composition root wires — see
// session-serving.ts. NOTE (app-verified): the mint→serve call at the listener
// and the per-backend Seatbelt wrap for herdr are the remaining live-tested
// steps; everything here compiles and is unit-tested.
const sessionsBase = cookrewHome()
const servedPayments = createServedPaymentConfig({ base: sessionsBase })
const servedStripeRedemptions = createStripeRedemptionStore(
  path.join(sessionsBase, 'stripe-redemptions.json')
)
/** workspaceId → the served context its terminals spawn under. Set at boot. */
const servedSpawnContexts = new Map<
  string,
  { serviceId: string; sessionId: string; sandbox: string }
>()

/** Every live seat and the profile it started under (seat-ledger.ts). */
const seatLedger = new SeatLedger()

/**
 * What a served terminal's confinement is built from, read NOW. The spawn and
 * the seat gate both use this, so "what would a spawn write now" is the spawn's
 * own answer and never a second spelling of it.
 */
function servedSpawnContextFor(servedCtx: { serviceId: string; sessionId: string; sandbox: string }): ServedSpawnContext {
  return {
    base: sessionsBase,
    serviceId: servedCtx.serviceId,
    sessionId: servedCtx.sessionId,
    sandbox: servedCtx.sandbox,
    // The owner's own environment PLUS whatever this service was lent by
    // name; `sessionEnv` still allowlists on top, so a value here reaches
    // nothing that grantedKeys does not name.
    ownerEnv: grants.ownerEnvFor(servedCtx.serviceId),
    grantedKeys: grants.envKeysFor(servedCtx.serviceId),
    // The canvas control plane is the owner's alone: pty.ts withholds the
    // env keys that name this socket, and the profile denies the connect.
    controlSocketPath: ptys.socketPath,
    // The owner's gateway is denied to a seat outright (sandbox-deny.ts).
    gatewayPorts: routeService.gatewayPorts(),
    // Every other loopback port is denied to a seat; only what this service was lent passes.
    loopbackPorts: grants.loopbackPortsFor(servedCtx.serviceId)
  }
}

/** The resolved path, or the path as given when it does not exist yet. */
function resolvedOr(dir: string): string {
  try {
    return realpathSync(dir)
  } catch {
    return dir
  }
}

/**
 * ASK BEFORE OPENING ANYTHING NEW ON THIS MACHINE (a remote provider, a tunnel):
 * closed while a live seat runs an older profile or a served session left a
 * process behind (seat-ledger.ts). Only seats whose pane still exists count.
 * NOT YET ASKED by anything but the boot check: origin/dev has no tunnel or
 * remote provider to gate. The Magpie lane's opener must await this and refuse
 * when it is closed; until then a lent port taken back reaches a running seat
 * only when it is respawned.
 */
function servedSeatGate(): Promise<SeatGate> {
  const seats = seatLedger.list().filter((seat) => ptys.get(seat.terminalId) !== undefined)
  return seatGate({
    seats,
    currentDigest: (seat) => {
      const ctx = [...servedSpawnContexts.values()].find((c) => c.sandbox === seat.sandbox)
      return ctx ? profileDigest(servedProfile(servedSpawnContextFor(ctx))) : null
    },
    // Resolved: lsof reports resolved working directories, so a symlinked
    // ~/.cookrew would otherwise hide every leftover.
    sessionsRoot: resolvedOr(sessionsRootOf(sessionsBase)),
    listCwds: lsofCwds
  })
}

/**
 * IS THIS A CUSTOMER'S WORKSPACE: its served context, or the mark it keeps on
 * disk (store.ts · markServed). The context lives in memory and a restart
 * empties it while the workspace stays; every yes/no served check reads this
 * one, so none of them forgets after a restart. The confinement that needs
 * the context itself (sandbox, session) still reads the map.
 */
function isServedWorkspace(workspaceId: string | undefined): boolean {
  if (workspaceId === undefined || workspaceId === '') return false
  if (servedSpawnContexts.has(workspaceId)) return true
  return store.list().workspaces.some((w) => w.id === workspaceId && w.served === true)
}

/**
 * THE LEND (R30 G2). The owner's per-service grant file, read per call.
 *
 * Still nothing by default — an unlisted service is lent no key, no file and no
 * budget, exactly as before. What changed is that there is now a way to lend on
 * purpose: `~/.cookrew/service-grants.json`, one entry per service, each with a
 * session budget it cannot exceed. See service-grants.ts for why the budget
 * counts sessions rather than dollars.
 */
const grants = serviceGrants(sessionsBase)
// THE ROUTE (route program, 2026-10-11): is the Magpie gateway here, what it
// serves, where each card's turns go. One service; the panel, the rail, the
// phone and every spawn read it. Its emitter fans out to the renderer and
// the phone stream (routeBus) exactly like the dials' tuningBus.
const routeBus = new EventEmitter()
/** The owner's live Magpie switches (launch settings), set once the store exists; until then nothing routes. */
let launchLive: (() => LiveValues) | null = null
/** The live launch values' setter, once registerIpc has made the store: a sandbox's boot switches Magpie on with it. */
let launchSetLive: ((values: LiveValues) => boolean) | null = null
/** Magpie's own settings page, opened in a browser card (route/magpie-web.ts). */
/** What this computer's Tailscale names, read in the background (route/tailnet.ts): plain http is let be only there. */
const tailnetView = createTailnetView()
void tailnetView.refresh()
setInterval(() => void tailnetView.refresh(), 60_000).unref()
const magpieWeb = new MagpieWeb({ bin: () => magpieBinary(defaultDiscoveryEnv()), file: path.join(cookrewHome(), MAGPIE_WEB_FILE) })
/** The cards signed in to Magpie's page: only these are reused (magpie-card-open.ts). */
const magpieCards = fileSignedCards(path.join(cookrewHome(), MAGPIE_CARDS_FILE))
const routeService = new RouteService({
  // Read on every route choice and dispatch; before the store exists, or if it throws, nothing routes (remote-gate.ts).
  switches: () => launchLive?.() ?? null,
  remotePorts: () => remoteLoopbackPorts(defaultDiscoveryEnv()),
  remoteLoopback: () => remoteLoopbackProviders(defaultDiscoveryEnv()),
  plainRemotes: () => plainRemoteProviders(defaultDiscoveryEnv(), undefined, tailnetView.known()),
  endpointInventory: () => configuredEndpointInventory(defaultDiscoveryEnv()),
  // PATH, ~/.local/bin (the installer's symlink, off a GUI app's PATH) and the app bundle.
  monitor: new GatewayMonitor({ hasBinary: () => magpieInstalled({ home: homedir(), env: process.env }, existsSync) }),
  fetch: (input, init) => fetch(input, init),
  home: homedir(),
  pathEnv: process.env.PATH,
  pluginDir: app.isPackaged ? path.join(process.resourcesPath, 'magpie') : path.join(app.getAppPath(), 'resources', 'magpie'),
  node: (id) => {
    const node = store.nodeAcrossWorkspaces(id)?.node
    return node?.kind === 'terminal' ? node : null
  },
  updateNode: (id, patch) => void store.updateNodeUnsafe(id, patch),
  isServed: (id) => {
    const owner = store.ownerOf(id)
    return owner !== undefined && isServedWorkspace(owner)
  },
  harnessOf: (command) => harnessFor(command)?.id ?? null,
  phaseOf: (id) => turns.phaseOf(id),
  delivering: (id) => turnUnseen(id),
  onRouteSet: (id) => tuneAsks.forgetKnob(id, 'model'),
  canRestoreExact: (node) => canRestoreExact(node),
  respawn: async (id) => respawnInPlace(id),
  dockCommands: () => PRESETS.map((p) => p.command),
  hasTurns: (id) => turns.history(id).length > 0,
  // The session file the node names, on disk: the harness resumes it itself,
  // whatever the lazy tracker has verified so far (claude and codex; the
  // other two keep the gate's answer).
  sessionOnDisk: (node) => sessionOnDisk(node),
  terminalsAcross: () => store.terminalsAcross()
})
const remoteCatalogRefresh = createCatalogRefresh(() => routeService.refresh())
// The roster a page holds learns each change as it happens (agent-registry onChange).
agents.onChange((entry) => {
  if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('agents:changed', entry)
})
routeService.on('route', (state) => {
  if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('route', state)
  routeBus.emit('route', state)
})
routeService.on('card-route', (row) => {
  if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('card-route', row)
  routeBus.emit('card-route', row)
})
const serving: Serving = wireServing({
  base: sessionsBase,
  teams,
  // M1 PLACEHOLDER: a template's pin resolves to v1 addressed by its id. Real
  // S1c resolution reads the template's rail pins (the pinId content hash); this
  // stub lets serving compile ahead of that lookup and is flagged for the wire.
  pins: { resolve: (templateId) => ({ version: 1, pinAddress: templateId }) },
  forkEngine: {
    fork: async ({ name, templateId, dir, serviceId, sessionId }) => {
      const meta = await forkTeam(
        {
          ...teamForkDeps(),
          // Boot in place (no focus switch), and register the served context
          // FIRST so each terminal's spawn (spawnTracked) confines and scrubs.
          bootTerminals: (id) => {
            servedSpawnContexts.set(id, { serviceId, sessionId, sandbox: dir })
            // Marked on disk too: after a restart the context is gone, the customer's workspace is not.
            store.markServed(id)
            remoteDesk.workspaceServed(id)
            const booted = bootWorkspaceInPlace(
              {
                nodesOf: (wid) => callNodesOf(wid),
                boot: (node) => bootTerminal(node as TerminalNodeData),
                // A partial boot must be LOUD: a served crew whose door never
                // spawned answers every ask with "no live door" and nothing
                // else says why.
                onError: (node, error) =>
                  console.error(`served boot failed for ${node.id}:`, error)
              },
              id
            )
            console.error(`served session ${sessionId}: booted ${booted} terminal(s) in ${id}`)
          }
        },
        { name, nodeIds: [], choices: [], fromSavedTeam: templateId, dirs: [dir], worktree: true }
      )
      return meta.id
    }
  },
  // The one fact that decides whether a crew may be served at all: does its
  // saved snapshot flag an orch? Never the first terminal — see orchAgentOf.
  door: { orchOf: (templateId) => {
    const snapshot = teams.load(templateId)
    return snapshot ? orchAgentOf(snapshot) : null
  } },
  entry: makeEntryTerminalLookup({
    nodesOf: (wid) =>
      callNodesOf(wid).map((n) => ({
        id: n.id,
        kind: n.kind,
        orch: (n as { orch?: boolean }).orch
      }))
  }),
  callsInFlight: { cancelWhere: (match) => callsInFlight.cancelWhere(match) },
  remover: rmSandbox,
  // First-run choices and the owner's grant land before the fork boots the
  // harness. The provisioner seeds only non-secret Claude state; credentials
  // still arrive exclusively through the grant.
  provision: servedSessionProvisioner(grants),
  liveWorkspaceId: (slug) => store.bySlug(slug)?.id ?? null,
  // Serving survives a restart — an owner stops serving by saying stop.
  persist: servedTemplateFile(sessionsBase)
})
/** Who has signed in to each served crew (TOFU accounts, M1). */
const servedCallers = new ServedCallers()

/**
 * The address an owner hands out for a served team, AND how far it carries.
 *
 * The two are one answer, which is why they are returned together. The card
 * hands this string to a person who will send it to someone else, so the card
 * has to be able to say who that someone can be — a LAN address shared with a
 * colleague in another city is a link that cannot work, and the product used
 * to give it out with no indication of that.
 *
 * The tailnet wins when it is up, for the same reason the phone's endpoint
 * list puts it first: the owner already has the wider of two links, and
 * advertising the narrower one would be choosing worse on their behalf. The
 * relay (cookrew.dev) joins this function when it exists; nothing else has to
 * change, because everything downstream reads the transport rather than
 * guessing from the shape of the URL.
 */
/**
 * THE RELAY. Opt-in until cookrew.dev was standing there to keep the promise;
 * the default since 0.4.0 (launch-defaults.ts). `COOKREW_REGISTRY=` (empty)
 * still turns it off, and then everything below behaves as it did before —
 * which is what keeps every existing test about reach meaningful.
 */
const RELAY_ORIGIN = relayOrigin()
/** COOKREW_HANDLE as the environment set it — a development override now. */
const ENV_HANDLE = process.env.COOKREW_HANDLE ?? ''

/**
 * THE OWNER'S ACCOUNT (identity v2, phase 1) — one file, one lock.
 *
 * Local-only is a complete state (architecture P4): no account.json means the
 * app boots, works and serves nothing, and every call below answers rather
 * than throws. Nothing here is on the serving path.
 */
/**
 * Set once the import gate exists (it is built from `accounts`, below). A
 * holder rather than a direct call because the account can announce a change
 * before the rest of this file has been evaluated.
 */
let gateAccountChanged: (() => void) | null = null
/** Set once the trust state exists, further down: the account's change listener is declared before it. */
let machineTrustLearn: (() => Promise<unknown>) | null = null
/**
 * THE ACCOUNT'S SKIN (skin-store.ts): the whole app's look, kept in the
 * account's profile so every Mac on it wears the same, with this Mac's copy
 * for its windows and its phones. The account is only asked from inside these
 * calls, never while this file is still being evaluated.
 */
const skins = createSkinStore({
  file: skinPath(),
  account: {
    read: async () => {
      if (accounts.account() === null) return undefined
      const result = await accounts.profile()
      return result.ok ? accountSkinFrom(result.value.skin) : undefined
    },
    write: async (skin) => accounts.account() !== null && (await accounts.setProfile({ skin })).ok
  }
})
skins.bus.on('skin', (skin: SkinId) => {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.webContents.isDestroyed()) window.webContents.send('skin:changed', skin)
  }
})
/** Another Mac's pick arrives when this one is next looked at, at most once a minute. */
const SKIN_PULL_MS = 60_000
let skinPulledAt = 0
const pullSkin = (force = false): void => {
  if (!force && Date.now() - skinPulledAt < SKIN_PULL_MS) return
  skinPulledAt = Date.now()
  void skins.pull()
}
const accounts = new Accounts({
  // "<model> · <host>" (v3, D12): two Macs of one model are told apart by
  // host, and a name already on the account gets a counter — decided here,
  // never at the registry, which files what it is sent.
  deviceName: localDeviceName(),
  // The record also says what kind of machine this is (machine-profile.ts).
  machine: async () => ({ profile: await machineProfile(), appVersion: app.getVersion() }),
  // A provider's login page opens in the system browser and never in a window
  // of ours: a person must not type a GitHub password into a page this app
  // controls. The scheme is asked rather than assumed, because a development
  // copy shares its bundle id with every other Electron on the machine.
  openBrowser: (url) => shell.openExternal(url),
  // A Linux archive can be launched without installing its .desktop file.
  // Prefer the current daemon's loopback callback rather than starting another copy.
  schemeHandled: () => process.platform !== 'linux' && (app.isPackaged || app.isDefaultProtocolClient(DEEP_LINK_SCHEME)),
  // THE ACCOUNT CHANGED WITHOUT A CLICK ON THIS MAC. A password changed on the
  // web ends this session; nothing local would ever notice. Pushing the status
  // is what turns that into a password prompt the owner can actually answer.
  onChange: () => {
    // A different person at this Mac must find none of the last one's door
    // Bearers, shown quotes or bought-seat stand-ins (serve-gate.ts).
    gateAccountChanged?.()
    // A sign-in is when the registry decides whether this machine is trusted: asked now, not at the next key round.
    void machineTrustLearn?.()
    if (mainWindow && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('account:changed')
    }
    // A REVOKE IS AN ACCOUNT CHANGE, and the phone it cut off may be sitting on
    // this Wi-Fi right now. Cut 1's event carries no payload, so this cannot
    // know WHICH device changed; it asks the registry who is revoked and lets
    // the answer decide. That is what makes the withdrawal prompt instead of
    // waiting out the sweep below.
    sweepRevocations()
    // REACH v2.1 — A CLAIM IS THE MOMENT A CERTIFICATE BECOMES POSSIBLE.
    // `ensure` was only ever called at boot and hourly, so a Mac that claimed
    // its account after starting served self-signed for up to an hour and
    // published `trusted: []` the whole time — the first run of the product,
    // every time. The pass is idempotent (it holds a lock, a quiet window and
    // the chain it already has), so saying it on every account write costs a
    // function call and closes the gap.
    void nameCertificate.ensure('the account changed').catch(() => undefined)
    // AND THE SAME GAP, FOR THE APPROVAL QUEUE (V3-UI1 · F1). The comment
    // above is about a certificate that only ever ran at boot; the queue had
    // the identical shape, and on the first run of the product it meant the
    // only rung a factorless account has was never announced at all.
    followAccount()
    // A sign-in brings the account's skin with it (or gives it this Mac's).
    pullSkin(true)
    // AND THE DOORS (V3-FIX-SERVING-ID). Same trigger, same reason: the name
    // this Mac serves under is decided by the account, so it moves when the
    // account does — not when the process happened to start.
    followServingIdentity()
  }
})

/** The handle the key in ~/.cookrew/registry holds, if this Mac ever served. */
const legacyHandleNow = (): string | null => accounts.legacyHandle()
/** How far a new person has got. Read first at boot: the seed below depends on it. */
const firstRunStore = new FirstRunStore(path.join(app.getPath('userData'), 'first-run.json'), {
  hasContent: () => !store.freshInstall || store.hasContent(),
  hasAccount: () => accounts.account() !== null || legacyHandleNow() !== null
})
addPaneDirs(firstRunStore.dirs())
/** The person's own endpoint, for someone with no Claude or Codex account (agent-access.ts). */
const accessStore = new AccessStore({
  file: path.join(cookrewHome(), 'access.json'),
  keyDir: path.join(cookrewHome(), 'access-keys'),
  secrets,
  keychain: process.platform === 'darwin' ? macKeychain() : null
})
/** Set where the keys path is built, which the companion's routes are not. */
let setupLinesTyper: ((terminalId: string, data: string) => void) | null = null
/** The Setup card's lines (setup-line.ts), for the desktop and the phone alike. */
const setupLines = createSetupLines({
  dir: path.join(cookrewHome(), 'setup-lines'),
  isSetupCard: (id) => {
    const node = store.nodeAcrossWorkspaces(id)?.node
    return node?.kind === 'terminal' && node.preset === SETUP_CARD_PRESET && node.name === SETUP_CARD_NAME
  },
  // A line is not a keyboard: it marks the pane driven, and a seal refuses it.
  view: (id) => (paneInputs.drive(id) && lazyTerminals.acquire(id) ? () => lazyTerminals.release(id) : null),
  shellPid: (id) => ptys.shellPid(id),
  holds: shellHoldsTerminal,
  type: (id, bytes) => setupLinesTyper?.(id, bytes),
  screen: async (id) => {
    const mux = multiplexer()
    const name = sessionNameFor(id)
    return (mux?.captureAsync ? await mux.captureAsync(name) : mux?.capture(name)) ?? null
  },
  alive: (id) => ptys.get(id) !== undefined
})
/** The first task, held until an agent has it (first-task.ts). */
const firstTasks = new FirstTasks<PtySession>({
  store: firstRunStore,
  inject: (session, words, hooks) => injectWhenReady(session, words, { timeoutMs: FIRST_TASK_WAIT_MS, onlyWhenReady: true, ...hooks }),
  session: (id) => {
    const live = ptys.get(id)
    if (live) return live
    const node = store.nodeAcrossWorkspaces(id)?.node
    if (node?.kind !== 'terminal') return null
    spawnTracked(node)
    return ptys.get(id) ?? null
  },
  removeCard: (id) => void removeNode(id).catch((error) => console.error('Clearing the first agent failed:', error)),
  keep: (id) => {
    lazyTerminals.acquire(id)
    return () => lazyTerminals.release(id)
  },
  closing: (id) => closingTerminals.has(id),
  failure: (id) => agents.lookup(id)?.failure ?? null,
  // A held task's role message is rebuilt from the card, never stored: first-run.json
  // keeps the person's words only (Test Line #23).
  injectFor: (id, words) => {
    const node = store.nodeAcrossWorkspaces(id)?.node
    if (!node || node.kind !== 'terminal' || !node.role) return words
    const boot = roleService.bootMessageFor({ ...node, cwd: node.cwd }) ?? ''
    return [boot, words].filter(Boolean).join('\n\n')
  },
  emit: () => {
    if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('first-run:changed', { stage: firstRunStore.read(), task: firstRunStore.task() })
  }
})

/**
 * WHICH NAME THIS MAC SERVES UNDER (identity v2, phase 6) — ASKED EACH TIME.
 *
 * THE ENVIRONMENT IS RETIRED AS IDENTITY. The account decides, then the key
 * this Mac already holds — which wins over a disagreeing account because a v1
 * door registration is signed with that key and the registry takes the handle
 * from the signature, so serving under a name we cannot sign for would refuse
 * the dial rather than rename the door. COOKREW_HANDLE decides only on a
 * machine that has neither, and is told what it is. The whole table is a pure
 * function (legacy-identity.ts) with a test per row.
 *
 * IT USED TO BE A `const`, AND THAT WAS THE BUG. Resolved once at module load,
 * a Mac that booted local-only and then claimed an account kept publishing its
 * doors under the environment's name or its old key's: the screen said
 * @magpie, cookrew.dev listed @drej/team, and a seat bought against
 * @magpie/team could not admit anyone there. Same shape as the certificate
 * `ensure` pass and the approval queue below — a fact that changes after boot,
 * read from the order the module happened to run in.
 */
const servingHandleNow = (): string =>
  relayHandle({
    account: accounts.account()?.username ?? null,
    legacy: legacyHandleNow(),
    env: ENV_HANDLE
  }).handle

// ONCE, at boot: a fact about how this process resolved its own name.
{
  const atBoot = relayHandle({
    account: accounts.account()?.username ?? null,
    legacy: legacyHandleNow(),
    env: ENV_HANDLE
  })
  if (atBoot.note !== null) console.error(atBoot.note)
}

/**
 * CREATED WHENEVER THERE IS A RELAY, not only when this Mac already had a name
 * for it (V3-SERVING-ID).
 *
 * The condition was `RELAY_ORIGIN && RELAY_HANDLE`, which on a first run — no
 * account, no key, no COOKREW_HANDLE — left this null for the life of the
 * process. The person then claimed an account and could not serve anything at
 * all until they restarted, with nothing on screen saying why. Serving needs a
 * handle at the moment a door goes up, which is where it is checked; `who`
 * below is read per dial for the same reason.
 */
const relayServing = RELAY_ORIGIN
  ? createRelayServing({
        origin: RELAY_ORIGIN,
        loopbackPort: () => MOBILE_PORT,
        /**
         * WHICH MAC IS DIALLING (V3-18). Read per dial rather than captured,
         * because signing in or out changes the answer and a door dialled
         * before the account existed must name this Mac on its next redial.
         * Null on a Mac with no account, and then the relay keeps refusing a
         * name already held — there is no other Mac to have taken it from.
         */
        who: () => {
          const account = accounts.account()
          if (account === null) return null
          return {
            deviceId: account.deviceId,
            name: account.name,
            // The session, when this Mac holds a live one. It is what lets the
            // SECOND Mac of an account serve at all — the v1 registry key it
            // would otherwise prove the handle with cannot be enrolled twice.
            ...(account.session === null || !accounts.sessionLive() ? {} : { session: account.session.token })
          }
        },
        /**
         * ANOTHER MAC OF THIS ACCOUNT TOOK ONE OF OUR DOORS (D14 · moved).
         *
         * By the time this runs, serving here has already stopped — that
         * decision is made in relay-serving, where the alternative was two
         * Macs taking the name from each other for ever. All that is left is
         * to say so, in the same breath on the canvas and in the system tray,
         * and to leave TAKE IT BACK where the person is looking.
         */
        onMoved: (door) => {
          doorsMovedHere = [
            ...doorsMovedHere.filter((held) => held.slug !== door.slug),
            { slug: door.slug, team: door.team, by: door.by, at: Date.now() }
          ]
          // The registry's own record of who holds what, brought into line the
          // moment this Mac knows — it no longer serves this name.
          publishDoorClaims()
          const sentence = doorMovedSentence(door.team, door.by)
          if (mainWindow && !mainWindow.webContents.isDestroyed()) {
            mainWindow.webContents.send('serving:moved', { slug: door.slug, team: door.team, by: door.by })
          }
          showNotification(sentence)
          console.error(`[cookrew] ${sentence}`)
        },
        log: (message) => console.error(message)
      })
    : null

/**
 * THE DOORS THIS MAC LOST WHILE IT WAS RUNNING (V3-18).
 *
 * Held here rather than only pushed at the renderer because the window may be
 * closed, minimised or reloading when a door moves, and a notice that existed
 * only as an event would be one the owner never sees. Cleared by taking the
 * door back or by serving it again.
 */
let doorsMovedHere: readonly { slug: string; team: string; by: string; at: number }[] = []

/**
 * THE SLUGS THIS MAC IS HOLDING AT THE RELAY — its claims, not its listings.
 *
 * Only a door actually on the relay holds a `@handle/team` name, so a team
 * served on the LAN alone claims nothing: there is no name for a second Mac
 * to collide with, and filing one would make a save sheet warn about a
 * conflict that cannot happen.
 */
function relayedSlugs(): readonly string[] {
  if (!relayServing) return []
  return serving.served
    .list()
    .map((template) => template.slug)
    .filter((slug) => relayServing.addressFor(slug) !== null)
}

/**
 * FILE THIS MAC'S DOOR CLAIMS — one name, one holder (V3-18 · A3).
 *
 * The registry keeps the claims on the desktop record, so the NEXT Mac to save
 * the same slug is told who holds it before the relay ever refuses the dial.
 * Best effort and silent: a claim that did not file costs a save sheet its
 * warning, and a door that works is worth more than a warning that does not.
 */
function publishDoorClaims(): void {
  if (accounts.account() === null) return
  void accounts
    .registerDesktop(
      store.list().workspaces.map((w) => ({ id: w.id, name: w.name })),
      undefined,
      undefined,
      relayedSlugs()
    )
    .catch(() => undefined)
}

/**
 * IDENTITY V2.1 — one credential, and the reach card.
 *
 * The admitted-phone list is created here, before the mobile server starts,
 * because the server records into it and the reach publisher needs the account
 * to sign. Both are inert without an account: no username, no hello, nothing
 * published.
 *
 * WHAT USED TO BE HERE: a six-character key ring, a cache of the registry's
 * signing key and a store of spent canvas tokens — the three moving parts of
 * the `?open=&key=&device=` ceremony. There is one credential now (the pairing
 * token this Mac mints), so a phone is authorised by holding it, on the relay
 * exactly as on the LAN, and none of the three has anything left to decide.
 */
const admittedDevices = createAdmittedDeviceStore()

/**
 * ENTERING THIS MACHINE WITH THE ACCOUNT (owner 2026-11-09): a device brings a
 * twelve-hour pass cookrew.dev issued after its password or passkey, checked
 * here offline against /v2/keys and the revoked list, and signs this machine's
 * own challenge with the key the pass names (account-pair.ts). The verifier is
 * declared further down; nothing calls the door before the mobile server starts.
 */
/**
 * THE ACCOUNT'S MACHINES TRUST EACH OTHER (owner 2026-11-09, full control):
 * this machine collects a key for every other one (machine-keys.ts), shortly
 * after start and every ten minutes, and reads them with it.
 */
/**
 * cookrew-seal/2 device mode: which of the account's other desktops the owner compared six words with
 * (seal-pins.ts). Here, before the machine keys: a desktop the owner said is NOT THE SAME is refused on
 * every lane, the plain machine-key one as well as the sealed one (seal-blocked.ts).
 */
const sealPins = createSealPinStore(path.join(cookrewHome(), 'seal-pins.json'))
/** Machines of the account the owner forgot here: their passes are turned away at the door. */
const refusedMachines = createRefusedMachines(path.join(cookrewHome(), 'machine-refused.json'))
/** The machine keys, the relay line's marks and the door's refusals, each with a blocked desktop kept off (seal-blocked.ts). */
const blockedLanes = createBlockedLanes({
  pins: sealPins,
  keys: createMachineKeyStore(path.join(cookrewHome(), 'machine-keys.json')),
  marks: createSealMarks(path.join(cookrewHome(), 'seal-marks.json')),
  forgotten: refusedMachines
})
/** A sandbox is reached sealed without pairing; other machines pair inside the seal. */
const machineRoad = createMachineRoad({
  accountRefusal: () => {
    if (accounts.account() === null) return 'no_account'
    return accounts.sessionLive() ? null : 'session-expired'
  },
  sealed: (machineId, request) => sealPeers.fetch(machineId, request),
  log: (line) => console.error(`[cookrew] ${line}`)
})
/** The account listing read anywhere here: which machines are sandboxes. */
function learnDesktops(value: unknown): void {
  const rows = parseAccountMachines(value, null)
  if (rows !== null) machineRoad.learn(rows)
}
const machineKeys = machineRoad.keys(blockedLanes.keys)
const MACHINE_KEYS_EVERY_MS = 10 * 60_000
/** Trusted phones forgotten here: out until they join the account again with a new phone's code. */
const refusedPhones = createRefusedPhones(path.join(cookrewHome(), 'phone-refused.json'))
/** Present once cookrew.dev has taken this machine's one proof (registry issueMachineGrant). */
const MACHINE_TRUSTED_FILE = path.join(cookrewHome(), 'machine-trusted')

/**
 * THIS MACHINE PROVES ITSELF ONCE, with the account password just typed at its
 * lock (account-ipc.ts · onAccountPassword). Until then cookrew.dev hands it
 * no machine pass: "desktop" is what a device says it is, and a device that got
 * onto the account by a code or a provider has proved nothing (security review
 * 2026-11-09). Sent once, never again after cookrew.dev has said yes.
 */
async function trustThisMachine(password: string): Promise<void> {
  if (existsSync(MACHINE_TRUSTED_FILE)) return
  const asked = machineTrust.who()
  const answer = await accounts.authed<{ grant?: unknown }>(GRANT_PATHS.machine, { method: 'POST', body: JSON.stringify({ password }) })
  if (!answer.ok) return
  machineTrust.heard(201, undefined, asked)
  void collectMachineKeys().catch(() => undefined)
}

/** The machine grant asked with no proof in it: what the registry answered, read once. */
async function askMachineGrant(): Promise<{ status: number; error?: string; grant?: string } | null> {
  const sent = await accounts.authedResponse(GRANT_PATHS.machine, { method: 'POST', body: '{}' })
  if (!sent.ok) return null
  const body = (await sent.response.json().catch(() => null)) as { grant?: unknown; error?: unknown } | null
  return {
    status: sent.response.status,
    ...(typeof body?.error === 'string' ? { error: body.error } : {}),
    ...(typeof body?.grant === 'string' ? { grant: body.grant } : {})
  }
}

/**
 * WHAT THIS MACHINE KNOWS OF ITS OWN STANDING (machine-trust-state.ts): asked
 * of the registry once per sign-in, whoever else is online. "Not asked" is not
 * "not trusted", and the zoom view says nothing until it knows.
 */
const machineTrust = createMachineTrust({
  marker: {
    exists: () => existsSync(MACHINE_TRUSTED_FILE),
    write: () => writeFileSync(MACHINE_TRUSTED_FILE, `${new Date().toISOString()}\n`, { mode: 0o600 }),
    remove: () => rmSync(MACHINE_TRUSTED_FILE, { force: true })
  },
  ask: askMachineGrant,
  // The sign-in, by who and until when: another account, or this one signed in again, is another question.
  who: () => {
    const account = accounts.account()
    return account?.session ? `${account.username}|${account.deviceId}|${account.session.exp}` : null
  }
})
/** The sign-in whose first key round was started: once each, not at every change of the account. */
let pairedAtSignIn: string | null = null
/** A sign-in that proved this machine takes its keys for the others at once, not at the next ten minutes' round. */
machineTrustLearn = async () => {
  const who = machineTrust.who()
  const standing = await machineTrust.learn()
  if (standing !== 'trusted' || who === null || who === pairedAtSignIn || who !== machineTrust.who()) return
  pairedAtSignIn = who
  await collectMachineKeys().catch(() => undefined)
}

let collectingMachineKeys: Promise<void> | null = null

function collectMachineKeys(): Promise<void> {
  // The fleet and the guest can ask at once. A second begin would replace the first challenge.
  collectingMachineKeys ??= enterMachines({
    self: () => {
      const account = accounts.account()
      return account ? { deviceId: account.deviceId, name: account.name, jwk: account.publicKeyJwk } : null
    },
    desktops: async () => {
      const answer = await accounts.authed<unknown>('/v2/me/desktops')
      if (!answer.ok) return null
      learnDesktops(answer.value)
      const rows = (parseAccountMachines(answer.value, accounts.account()?.deviceId ?? null) ?? []).map((m) => ({ id: m.id, name: m.name, online: m.online }))
      // A blocked desktop is never sent this machine's pass.
      return blockedLanes.desktops(rows)
    },
    grant: async () => {
      // Asked every round there is a machine to enter: a desktop signed in with a proof on it is trusted from that
      // sign-in, with nothing to do here. Whatever is answered is also what this machine knows of its standing.
      const asked = machineTrust.who()
      const answer = await askMachineGrant()
      if (answer === null) return null
      // A 201 with no grant in it is no verdict.
      if (answer.status !== 201 || answer.grant !== undefined) machineTrust.heard(answer.status, answer.error, asked)
      // Not proved here (signed in by a provider alone, or by a code): the zoom view offers the one proof.
      return answer.status === 201 ? (answer.grant ?? null) : null
    },
    relay: async (desktopId, route, body) => {
      const sent = await machineRoad.relayed(desktopId, route, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000)
      })
      if (!sent.ok) return null
      return { status: sent.response.status, body: await sent.response.json().catch(() => null) }
    },
    sign: (message) => {
      const account = accounts.account()
      if (!account) throw new Error('no account')
      return signWithDevice(account, message)
    },
    store: machineKeys,
    log: (line) => console.error(`[cookrew] ${line}`)
  }).then(() => undefined).finally(() => { collectingMachineKeys = null })
  return collectingMachineKeys
}

/** Another machine's own answer, read with the key this machine holds for it. */
/**
 * Another machine's answers, asked for again only if they changed (remote-revalidate.ts, bytes 0.6.2):
 * its fleet and gauges as parsed JSON, and its card reads as call answers, apart so a route one day
 * read both ways never hands one shape back as the other. Never a picture: a frame is megabytes.
 */
const remoteReads = createRemoteRevalidation()
const remoteCalls = createRemoteRevalidation()

/** What this machine held from those machines goes with the key it held for them. */
function forgetRemoteAnswers(machineIds: readonly string[]): void {
  for (const id of machineIds) {
    remoteReads.forget(id)
    remoteCalls.forget(id)
  }
}

/** That machine no longer takes this key (forgotten there, or its admission lost): drop it and what it said, so the next round asks again. */
function keyRefused(machineId: string): void {
  machineKeys.forget([machineId])
  forgetRemoteAnswers([machineId])
}

/** No key yet for a machine (one added since the last round): ask for a round, not for a blocked one (seal-blocked.ts). */
const askForMachineKey = blockedLanes.askForKey(() => void collectMachineKeys().catch(() => undefined))

/** What a desktop the owner said is NOT THE SAME holds here (seal-blocked.ts): its admission, and the key held for it. */
// Lazily: remoteDesk and rememberedUnlocks are declared further down, and this is only called long after startup.
const blockedDesktopHoldings = blockedHoldingsOf({
  admitted: { forget: (deviceId) => admittedDevices.forget(deviceId) },
  desk: { forgetDevice: (key) => remoteDesk.forgetDevice(key) },
  remembered: { forgetWho: (who) => rememberedUnlocks.forgetWho(who) },
  forgetKey: keyRefused
})

async function readAccountMachine(machineId: string, route: RemoteRead): Promise<unknown | null> {
  const key = machineKeys.token(machineId)
  if (key === null) {
    askForMachineKey(machineId)
    return null
  }
  const read = await remoteReads.get(
    machineId,
    route,
    async (headers) => {
      const sent = await machineRoad.relayed(machineId, route, { headers: { ...headers, authorization: `Bearer ${key}` } })
      return sent.ok ? sent.response : null
    },
    async (response) => {
      if (response.ok) return (await response.json().catch(() => null)) as unknown
      await response.body?.cancel().catch(() => undefined)
      return null
    }
  )
  if (read.response?.status === 401) keyRefused(machineId)
  return read.value
}

/**
 * ANOTHER MACHINE, WORKED FROM THIS ONE'S ZOOM VIEW (owner 2026-11-10, design
 * B): one call it allows (shared/remote-machine-calls.ts, checked in
 * zoom-fleet.ts · callMachine before this), with the key held for it.
 */
async function callAccountMachine(machineId: string, call: RemoteMachineCall, body: string | undefined): Promise<RemoteAnswer> {
  const key = machineKeys.token(machineId)
  if (key === null) {
    askForMachineKey(machineId)
    return NO_ANSWER
  }
  const send = async (headers: Record<string, string>): Promise<Response | null> => {
    const sent = await machineRoad.relayed(machineId, call.route, {
      method: call.method,
      headers: { ...headers, authorization: `Bearer ${key}` },
      ...(body !== undefined ? { body } : {})
    })
    return sent.ok ? sent.response : null
  }
  // A read is asked for again only if it changed (remote-revalidate.ts); a picture and a write go as they are.
  // So does a read with its own answer ceiling (a share's patch): megabytes are not kept for a revalidation.
  if (call.method === 'GET' && !call.binary && call.answerMax === undefined) {
    const read = await remoteCalls.get(machineId, call.route, send, (response) => answerOf(call, response))
    if (read.response?.status === 401) keyRefused(machineId)
    return read.value ?? NO_ANSWER
  }
  const response = await send({})
  if (response === null) return NO_ANSWER
  if (response.status === 401) keyRefused(machineId)
  return answerOf(call, response)
}

/**
 * ANOTHER MACHINE, AS THE POOL USES IT (fleet-schedule/remote.ts): one of the calls scheduleCall
 * allows and nothing else, with the key held for it. Nothing leaves while this machine is locked.
 */
async function scheduleMachineCall(machineId: string, method: ScheduleMethod, route: string, body?: Record<string, unknown>): Promise<CallAnswer> {
  const nothing: CallAnswer = { status: 0, body: null }
  if (IN_SANDBOX || ownerLock.locked || !scheduleCall(method, route) || !/^[0-9a-f-]{36}$/i.test(machineId)) return nothing
  const key = machineKeys.token(machineId)
  if (key === null) {
    askForMachineKey(machineId)
    return nothing
  }
  const sent = await machineRoad.relayed(machineId, route, {
    method,
    headers: { authorization: `Bearer ${key}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000)
  })
  if (!sent.ok) return nothing
  if (sent.response.status === 401) keyRefused(machineId)
  const answer = await answerOf({ method, route, binary: false }, sent.response)
  return 'body' in answer ? { status: answer.status, body: answer.body } : nothing
}

/**
 * THE ACCOUNT'S MACHINES AS ONE POOL (shared/fleet-schedule.ts): `cookrew fleet`, and where
 * `cookrew recruit` and `cookrew ask` go when this machine is busy or another one is named.
 *
 * A SANDBOX IS SENT WORK, AND SENDS NONE: inside one the pool is that sandbox alone. Its agents run
 * what they were handed, and the owner's computers are not theirs to place work on or to ask.
 */
const fleetSchedule = createFleetSchedule({
  policy: createPolicyStore(path.join(cookrewHome(), SCHEDULE_FILE)),
  placed: createPlacedStore(path.join(cookrewHome(), PLACED_FILE)),
  self: () => {
    const account = accounts.account()
    return { id: account?.deviceId ?? null, name: account?.name ?? hostname(), cpus: cpus().length, sandbox: IN_SANDBOX }
  },
  snapshot: () => localFleetService()?.current().snapshot ?? null,
  gauges: () => sharedGaugeWatch().read(),
  machines: () =>
    IN_SANDBOX
      ? Promise.resolve({ ok: false, reason: 'unavailable' })
      : accountMachines({
          authed: async (pathname) => {
            const answer = await accounts.authed<unknown>(pathname)
            if (answer.ok && pathname === '/v2/me/desktops') learnDesktops(answer.value)
            return answer
          },
          deviceId: () => accounts.account()?.deviceId ?? null
        }),
  read: (machineId, route) => (IN_SANDBOX || ownerLock.locked ? Promise.resolve(null) : readAccountMachine(machineId, route)),
  call: scheduleMachineCall,
  catalog: () => {
    const state = routeService.state()
    return state.status === 'online' ? { models: state.models.map((model) => model.id), defaultModel: state.defaultModel } : null
  },
  routeRefused: (route) => {
    const gate = routeService.gate(route)
    return gate.ok ? null : gate.why
  },
  tell: (cardId, key, text) => {
    if (store.nodeAcrossWorkspaces(cardId)?.node.kind !== 'terminal' || isServedWorkspace(store.ownerOf(cardId))) return false
    agentNotices.post({ to: cardId, key: `tell:${key}`, text, undelivered: () => showNotification(text.split('\n')[0].slice(0, 200)) })
    return true
  }
})

/**
 * THE ONE PROOF, FROM THE ZOOM VIEW: a machine signed in before machines
 * trusted each other (or unlocked by a passcode) proves itself as it does
 * before adding a machine to the account — the password, or a provider's trip
 * with the account's second step. True once cookrew.dev has said yes.
 */
async function proveThisMachine(): Promise<boolean> {
  if (ownerLock.locked || accounts.account() === null) return false
  // Signed in again on auth.cookrew.dev as this Mac's own device, with the account's second step:
  // a machine so signed in is trusted at that sign-in (registry startSession). A provider's trip alone
  // would not be, and the direct provider path refuses an account with a second step (security review).
  const signedIn = await accounts.browserResume()
  if (!signedIn.ok || ownerLock.locked) return false
  // Asked for itself, now: the key round asks only while another machine is online and unentered, so a proof
  // given with none in reach used to come back "try again".
  const standing = await machineTrust.learn({ now: true })
  await collectMachineKeys().catch(() => undefined)
  return standing === 'trusted'
}

setTimeout(() => {
  void collectMachineKeys().catch((error: unknown) => console.error('Collecting machine keys failed:', error))
  setInterval(() => void collectMachineKeys().catch(() => undefined), MACHINE_KEYS_EVERY_MS).unref()
}, 30_000).unref()

const accountPairDoor = countedPairDoor(createAccountPairDoor({
  account: () => accounts.account(),
  grants: async (token) => (v2CallTokens === null ? null : v2CallTokens.grant(token)),
  admitted: admittedDevices,
  platform: process.platform,
  // Read when a watch arrives, long after startup: watchPairing is declared further down.
  watch: { enter: (deviceId) => watchPairing.enter(deviceId) },
  // A forgotten machine's machine pass, and every pass a desktop the owner said is not the same brings.
  ...blockedLanes.door,
  refusedPhone: (deviceId, since) => refusedPhones.refuses(deviceId, since),
  log: (message: string) => console.error(`[cookrew] ${message}`)
}))

/**
 * REACH v2.1 — THIS MAC'S OWN TRUSTED CERTIFICATE.
 *
 * The key is minted here and never leaves; cookrew.dev runs the ACME order and
 * answers a chain for `*.<deviceId>.d.cookrew.dev`. Held at module scope
 * because four surfaces read it and none of them hold the others' state: the
 * HTTPS listener (by SNI), the endpoint list `cookrew mobile` prints, the
 * origins the CORS gate allows, and the reach card's `trusted` list.
 *
 * `ensure` is only ever called on a timer and at boot, and it answers rather
 * than throws — a Mac with no account, no internet or a registry that certifies
 * no names keeps its self-signed certificate and everything it always did.
 */
const nameCertificate: DesktopCert = createDesktopCert({
  store: new NameCertStore(),
  // The one authenticated call, with the session checked before the socket.
  // The token stays inside Accounts; what comes back is a Response.
  fetch: (pathname, init) => accounts.authedResponse(pathname, init),
  deviceId: () => accounts.account()?.deviceId ?? null,
  // The registry is configurable (COOKREW_REGISTRY), so the zone it is
  // authoritative for has to be too — a self-hosted one certifies its own.
  zone: process.env.COOKREW_NAME_ZONE || DEFAULT_NAME_ZONE,
  // A new chain means new trusted origins, and those are NOT in the signed
  // card — nothing else would notice that a Mac which published "no names"
  // now has some.
  onIssued: () => void reachPublisher?.republish('certificate issued').catch(() => undefined),
  log: (message: string) => console.error(`[cookrew] ${message}`)
})

/**
 * THE ONE URL, for both surfaces that show it.
 *
 * `cookrew mobile` prints it and the avatar popout draws it as a QR; they call
 * the same function so the terminal and the window can never disagree about
 * which credential is current.
 *
 * The token is read LIVE rather than captured: `cookrew mobile --rotate`
 * replaces it inside the running server, and a handout holding the boot value
 * would keep printing a credential that no longer opens anything.
 */
const currentPairingHandout = (): PairingHandout | null =>
  pairingHandout({
    account: () => {
      const account = accounts.account()
      return account
        ? { username: account.username, deviceId: account.deviceId, name: account.name }
        : null
    },
    consoleOrigin: () => consoleOrigin(),
    endpoints: () => mobileEndpointList(),
    pairingToken: () => activePairingTokenValue() ?? pairingToken,
    connectCode: () => connectCodes.encoded()
  })
let reachPublisher: ReachPublisher | null = null

/**
 * The owner's display name and avatar, as of the last time anything read the
 * profile. A snapshot rather than a cache with a policy: nothing here expires
 * it, because a stale display name on a phone is not a fault worth a refresh
 * loop, and the username underneath it is always current.
 */
let profileFace: { displayName?: string; avatar?: string | null } | null = null

/**
 * THE DESKTOP'S OWN LINE AT cookrew.dev — the picker's third path.
 *
 * A phone on LTE cannot dial this Mac, so this Mac dials out and holds a line
 * for its OWN CANVAS; the phone's request travels down it backwards and lands
 * on the companion's own loopback listener, where the admission ceremony and
 * the pairing gate answer exactly as they do on the LAN. The relay adds no
 * authority — see canvas-bridge.ts.
 *
 * The credential is re-asked on every dial and every redial, so no account, an
 * expired session, or reachability switched off all mean the same thing: no
 * line. Both of the last two are the owner saying no, and neither is an error.
 */
const canvasRelay = createCanvasRelay({
  origin: () => registryOrigin(),
  credential: () => {
    const account = accounts.account()
    if (!account || !account.workspacesReachable) return null
    const session = account.session
    if (!session || session.exp <= Date.now()) return null
    return { token: session.token, deviceId: account.deviceId }
  },
  // Its requests carry the line's own proof: what seal-marks.ts refuses in the clear is this line's, not the direct link's.
  dial: loopbackDialer(MOBILE_PORT, undefined, relayLineHeaders()),
  log: (message) => console.error(`[cookrew] ${message}`)
})
const canvasLink = canvasRelay.link
/**
 * A SECOND LINE, at one standalone relay node, held on relay passes beside the
 * line above (relay-pass-line.ts). ON BY DEFAULT: with no
 * ~/.cookrew/relay-pass-line.json it holds the line at the first relay the
 * registry lists (relay-pass-line-auto.ts); the file pins one node or turns it
 * off, and a bad file is off — null, no request, no line, no timer
 * (relay-pass-line-setting.ts). Started, refreshed and stopped wherever
 * canvasLink is; its held lines ride the reach card as `nodes`.
 */
const passLine = bootRelayPassLine({
  accounts,
  dial: loopbackDialer(MOBILE_PORT, undefined, relayLineHeaders()),
  log: (message) => console.error(`[cookrew] ${message}`)
})

// The sealed session (canvas-seal-terminus.ts). A slow line shows up as the link's
// unconfirmed bytes, what the paced uplink still holds, and (once the bridge has
// paused this stream) the loopback response's own buffer.
const connectCodes = createConnectCodes(path.join(cookrewHome(), 'connect-code'))
/**
 * Remembered passwords' ids (unlock-remembered.ts): issued under the connect code in force, so a rotation
 * refuses every box at once even if its clear below failed. Never a password.
 */
const rememberedUnlocks = createRememberedUnlocks(path.join(cookrewHome(), 'unlock-remembered.json'), {
  currentCode: () => connectCodes.currentId(),
  // A device's ids live only as long as the admission they were issued under (Relay: a failed drop never comes back).
  epochOf: admissionEpoch(() => admittedDevices.list())
})
// cookrew-seal/2 device mode: this desktop and the account's others (seal-device.ts, seal-pins.ts).
// Watches whose words the owner confirmed here (seal-watch-keys.ts): a watch's id is not its key's.
const sealWatchKeys = createSealWatchKeys(path.join(cookrewHome(), 'seal-watch-keys.json'))
/** This Cookrew runs inside a sandbox: its own computers of the account come in sealed, with no pairing (sandbox-owner-seal.ts). */
const IN_SANDBOX = (() => {
  const boot = process.env[SANDBOX_BOOT_VAR]
  return typeof boot === 'string' && path.isAbsolute(boot)
})()
const sealDevice = createSealDevice({
  relayVouches: IN_SANDBOX,
  watchKeys: sealWatchKeys,
  account: () => accounts.account(),
  desktops: async () => {
    const answer = await accounts.authed<unknown>('/v2/me/desktops')
    if (!answer.ok) return null
    learnDesktops(answer.value)
    return (parseAccountMachines(answer.value, null) ?? []).map((machine) => machine.id)
  },
  pins: sealPins
})
/**
 * openStream(peer, kind) and fetch(peer, request): sealed streams to another desktop of
 * this account (seal-peers.ts). The interface cross-device work and lane Magpie build on:
 * hand `sealPeers` to whatever needs another machine, here at the composition root.
 */
const sealPeers = createSealPeers({
  self: () => sealDevice.self(),
  verify: sealDevice.device.verify,
  relayed: async (deviceId, route, init) => {
    const sent = await accounts.relayed(deviceId, route, init)
    if (!sent.ok) throw new SealPeerRelayError(sent.reason)
    if (sent.response.status === 401 && /^\/?~seal\/(hello|finish)$/.test(route)) {
      const body = (await sent.response.clone().json().catch(() => null)) as { error?: unknown } | null
      if (body?.error === RELAY_UNAUTHENTICATED) throw new SealPeerRelayError('session-expired')
    }
    return sent.response
  },
  pins: sealPins,
  // A sandbox is not compared by words: nobody watches its screen, and its account vouched for it (owner 2026-12-18).
  onContact: (peer) => {
    if (!machineRoad.sealed(peer)) void sealPins.contact(peer)
  },
  log: (line) => console.error(`[cookrew] ${line}`)
})
// A blocked desktop is refused in the clear on the relay line too, whatever its marks (seal-blocked.ts).
const sealMarks = blockedLanes.marks
// SEALED IS THE ONLY WAY IN OVER THE RELAY (owner 2026-12-08): a Mac answers nothing sent in the clear
// through the relay, only sealed sessions and the pairing claims listed in
// seal-marks.ts. A Mac that once had it off is turned sealed at start.
if (!sealMarks.sealedOnly()) {
  try {
    sealMarks.setSealedOnly(true)
  } catch (error) {
    // Held sealed in memory all the same (seal-marks.ts sets it before it writes); only the file is behind.
    console.error('[cookrew] seal marks: sealed only not written', error)
  }
}
/**
 * The owner's gateway keys for their devices (route/share-keys.ts): ONE instance, so the
 * Routing panel's Make a key and another desktop's sealed ask share one queue. Made once
 * Magpie is found; asked again while it is not.
 */
let shareKeysHeld: ShareKeys | null = null
/** Ruling (a): what ShareKeys clears or keeps on its own goes to a durable file; stderr only when that fails. */
const shareAuditFile = fileAuditLog(path.join(cookrewHome(), SHARE_AUDIT_FILE))
/**
 * Every caller AWAITS this before it clears the record the line is about: the line is on disk first.
 * A write that fails says so on stderr and resolves, so the caller goes on as it always did.
 */
const shareAudit = (line: string): Promise<void> =>
  shareAuditFile(line).catch((error: unknown) => {
    console.error(`[cookrew] share audit not written (${error instanceof Error ? error.message : 'unknown'}): ${line}`)
  })
const shareKeysNow = (): ShareKeys | null => {
  if (shareKeysHeld !== null) return shareKeysHeld
  const bin = magpieBinary(defaultDiscoveryEnv())
  // Every revoke, from any path, unbinds the key from the sealed path first (a key Magpie forgets has no limit on loopback).
  if (bin !== null) shareKeysHeld = new ShareKeys({ run: magpieRunner(bin), intents: fileIntentStore(path.join(cookrewHome(), INTENT_FILE)), beforeRevoke: (id) => magpieRemote.unbind(id), audit: shareAudit })
  return shareKeysHeld
}
/**
 * Magpie across the owner's computers (magpie-remote/setup.ts): this computer's Magpie
 * served to the account's other desktops as the `magpie` stream kind, and theirs used
 * here through a loopback forwarder onto openStream. Both switches are read on every
 * stream and every request, at both ends.
 */
const magpieRemote = createMagpieRemote({
  base: cookrewHome(),
  switches: () => launchLive?.() ?? null,
  shareKeys: shareKeysNow,
  gatewayPort: () => routeService.gatewayPort(),
  openStream: (peer, kind, fields) => sealPeers.openStream(peer, kind, fields),
  desktops: async () => {
    const answer = await accounts.authed<unknown>('/v2/me/desktops')
    // The reason goes to the Your computers list, never "no other computer" (magpie-remote/auto-connect.ts).
    if (!answer.ok) throw new Error(desktopsUnreadWords(answer.reason))
    learnDesktops(answer.value)
    const machines = parseAccountMachines(answer.value, accounts.account()?.deviceId ?? null)
    if (machines === null) throw new Error('cookrew.dev answered with a list this app could not read.')
    return machines.map((m) => ({ id: m.id, name: m.name, online: m.online, os: m.profile?.os ?? null, arch: m.profile?.arch ?? null, sandbox: m.sandbox !== undefined }))
  },
  selfId: () => accounts.account()?.deviceId ?? null,
  // Only desktops the owner may dial: never a blocked one, and under the "pinned" policy only once its six words were compared.
  allowed: (peer) => sealPins.allows(peer),
  connected: () => void remoteCatalogRefresh.changed(),
  sealer: electronSealer(safeStorage),
  magpieBin: () => magpieBinary(defaultDiscoveryEnv()),
  env: () => defaultDiscoveryEnv(),
  // Lane Seatbelt's servedSeatGate on macOS; elsewhere no Seatbelt profile vouches for a served
  // terminal, so the forwarder stays shut while any is on the canvas (magpie-remote/seat-gate.ts).
  seatGate: magpieSeatGate({
    platform: process.platform,
    servedSeatGate,
    servedOnCanvas: () => store.terminalsAcross().some((node) => Boolean(node.servedSession) || ptys.isServed(node.id) || isServedWorkspace(store.ownerOf(node.id)))
  }),
  callerIsMagpie: (clientPort) => callerIsMagpie(clientPort, magpieBinary(defaultDiscoveryEnv())),
  log: (line) => console.error(`[cookrew] ${line}`),
  // What a blocked desktop's keys came to goes in the durable share-keys audit, as ShareKeys' own lines do.
  audit: shareAudit
})
/**
 * THIS COMPUTER'S SANDBOX DEVICES (sandbox-host/): only where E2B Embed's
 * credentials file is (~/.e2b-embed/env.sh), read afresh at each call and
 * handed to the SDK as arguments. The owner's window (sandbox:* IPC) and the
 * owner's pairing (api/sandboxes) ask it; nothing else does.
 */
const sandboxHost = createSandboxHost({
  connection: () => readE2bConnection(),
  hugePages: () => readHugePages(),
  sdk: (connection) => loadE2bSdk(connection),
  registry: {
    mintSandboxJoinCode: () => accounts.mintSandboxJoinCode(),
    removeSandboxDevice: (deviceId) => accounts.removeSandboxDevice(deviceId),
    devices: async () => {
      const devices = await accounts.devices()
      return devices.ok ? devices.value : null
    }
  },
  ledger: fileLedger(path.join(cookrewHome(), SANDBOX_LEDGER_FILE)),
  self: () => {
    const account = accounts.account()
    return account ? { deviceId: account.deviceId, name: account.name } : null
  },
  routeDefault: () => routeService.defaultModel()
})
/**
 * COOKREW CLOUD (cloud/): official models on this device as an option the
 * owner turns on (the pass is Magpie's `cookrew` provider key, never on a
 * command line), cloud sandboxes for this user, and, only on the official
 * server (its account, a proved machine, E2B set up, no sandbox itself),
 * provider host mode taking every user's orders onto this sandbox host
 * (opted into with COOKREW_PROVIDER_HOST=1, the official registry pinned).
 */
const cookrewCloud = createCookrewCloud({
  base: cookrewHome(),
  // The Response only: the token authedResponse hands back stays in Accounts.
  authedResponse: async (pathname, init) => {
    const sent = await accounts.authedResponse(pathname, init)
    return sent.ok ? { ok: true, response: sent.response } : sent
  },
  magpieRun: () => {
    const bin = magpieBinary(defaultDiscoveryEnv())
    if (bin === null) return null
    const run = magpieRunner(bin, 30_000)
    return (args) => run([...args])
  },
  providersFile: () => providersFile(defaultDiscoveryEnv()),
  catalogChanged: () => remoteCatalogRefresh.changed(),
  vms: sandboxHost.orders,
  identity: () => {
    const account = accounts.account()
    return account ? { registry: account.registry, username: account.username, deviceId: account.deviceId } : null
  },
  appRegistry: () => registryOrigin(),
  // Host mode is opted into on the official server alone; the registry, account and sandbox mark are checked in cloud/provider-eligible.ts.
  host: {
    optedIn: () => process.env[PROVIDER_HOST_VAR],
    trusted: () => machineTrust.state() === 'trusted',
    sandboxCapable: () => sandboxHost.available()
  }
})
/** Today's Cookrew Cloud credit on a sandbox's own fleet line (fleet/machine-credit.ts): the sandbox asks, with its own pass. */
const machineCredit = createMachineCredit({
  on: () => sandboxBootDir !== null && cookrewCloud.models.status().on,
  usage: () => cookrewCloud.models.usage(),
  changed: fleetMachineChanged
})
/**
 * A WORKSPACE SHARED INTO A SANDBOX DEVICE, AND ITS CHANGES BACK (sandbox-share/).
 * On the owner's computer, the sender: parts and patch over the machine call,
 * the owner's window only (share:* IPC), never behind a locked screen. Inside a
 * sandbox device (COOKREW_SANDBOX_BOOT set) the sink that takes them: the
 * workspace made as the boot makes it (createWorkspace trusts the folder).
 */
const shareSender = createShareSender({
  workspace: (id) => {
    const found = store.list().workspaces.find((w) => w.id === id)
    return found ? { id: found.id, name: found.name, dir: found.dir } : null
  },
  call: (deviceId, method, route, body) => (ownerLock.locked ? Promise.resolve(NO_ANSWER) : callMachine({ callOf: callAccountMachine }, deviceId, method, route, body)),
  records: fileShareRecords(path.join(cookrewHome(), SHARES_FILE)),
  now: () => Date.now()
})
const shareSink = (() => {
  const boot = process.env[SANDBOX_BOOT_VAR]
  if (typeof boot !== 'string' || !path.isAbsolute(boot)) return null
  return createShareSink({
    root: SHARE_ROOT,
    uploads: createShareUploads(() => Date.now()),
    workspaces: () => store.list().workspaces.map((w) => ({ id: w.id, name: w.name, dir: w.dir })),
    createWorkspace: (name, dir) => createWorkspace(name, dir, { stay: true }),
    cards: (workspaceId) => store.workspaceState(workspaceId).nodes.flatMap((node) => (node.kind === 'terminal' ? [{ id: node.id, name: node.name }] : [])),
    createCard: (card) => createTerminal({ preset: card.preset, name: card.name, cwd: card.cwd, ...(card.prompt ? { prompt: card.prompt } : {}) }),
    onShared: (shared) => writeRoomTarget(path.join(sessionsBase, ROOM_DIR_NAME, ROOM_TARGET_FILE), shared)
  })
})()
/**
 * THIS MACHINE'S FTP DOOR (ftp/ftp-door.ts; owner 12-10): FTPS on loopback, the tree
 * is the file artifacts. Another machine of the account comes in only as a sealed
 * "ftp" stream (the terminus below), handed to the server in process.
 */
const ftpDoor = createFtpDoor({
  home: cookrewHome(),
  storeDir: fileStoreDir(),
  // Every workspace: one with no slug yet is a folder by its id (the id names any one, artifacts-volume.ts).
  workspaces: () => store.list().workspaces.map((w) => ({ id: w.id, slug: typeof w.slug === 'string' ? w.slug : '' })),
  focusedId: () => store.focusedId,
  nodes: (id) => store.workspaceState(id).nodes,
  keep: (workspaceId, stored) => keepFileArtifact(workspaceId, stored),
  openStream: (peer, kind, fields) => sealPeers.openStream(peer, kind, fields),
  // The owner's paired phone on the connect code: the same credential its sealed "http" streams show the companion.
  codePeer: (token) => (companionTokenAccepted(token, (one) => admittedDevices.deviceFor(one)) ? (admittedDevices.deviceFor(token) ?? 'pairing') : null),
  machines: async () => {
    const devices = await accounts.devices()
    return devices.ok ? devices.value.filter((d) => d.kind === 'desktop' && !d.current).map((d) => ({ id: d.id, name: d.name })) : null
  },
  log: (line) => console.error(`[cookrew] ${line}`)
})

const sandboxOwnerSeal = createSandboxOwnerSeal({
  inSandbox: IN_SANDBOX,
  admits: (deviceId) => sealWatchKeys.keyOf(deviceId) === null && sealDevice.device.admits(deviceId),
  admitted: admittedDevices,
  log: (line) => console.error(`[cookrew] ${line}`)
})
const watchHttp = watchDeviceHttp(sealWatchKeys, watchSealedRouteAllowed)
const machineHttpDeps = { admits: sealDevice.device.admits, forgotten: blockedLanes.door.refusedMachine, admitted: admittedDevices }
const sealTerminus = createSealTerminus({
  codeFor: (id) => connectCodes.codeFor(id),
  replacedKeyFor: (id) => connectCodes.replacedKeyFor(id),
  currentCodeId: async () => connectCodes.currentId(),
  device: sealDevice.device,
  // A phone or console on v2 sends everything sealed from now on; its plain requests on the relay line are refused.
  // Desktops use sealPeers for machine calls.
  onSealed: ({ peer, outer }) => {
    if (peer.mode === 'code' && outer.device !== undefined) sealMarks.mark(outer.device)
    if (peer.mode !== 'device') return
    // A watch the owner confirmed by its words speaks sealed from now on: its plain relay requests are refused,
    // as a v2 phone's are (seal-marks.ts). Its words were its own; it is not a desktop met for the first time.
    if (sealWatchKeys.keyOf(peer.deviceId) !== null) return sealMarks.mark(peer.deviceId)
    // Another desktop met: under the "pinned" policy its words wait for the owner on both screens (seal-pins.ts).
    sealPins.contact(peer.deviceId)
  },
  deviceHttp: (deviceId, method, route, headers) => {
    if (sealWatchKeys.keyOf(deviceId) !== null) return watchHttp(deviceId, method, route)
    if (sandboxOwnerSeal.http(deviceId)) return true
    return machineDeviceHttp(machineHttpDeps, deviceId, method, route, headers)
  },
  deviceCredential: (deviceId) => sandboxOwnerSeal.credential(deviceId),
  kinds: { [MAGPIE_REMOTE_KIND]: magpieRemote.serve, [FTP_SEAL_KIND]: ftpDoor.tunnel },
  dial: loopbackDialer(MOBILE_PORT, undefined, sealProofHeaders()),
  // What the paced uplink still holds counts too: since relay-uplink.ts, an
  // answer waits there rather than in Node's socket buffer.
  socketBacklog: (down) => (down?.writableLength ?? 0) + canvasLink.backlog() + canvasRelay.uplink.queued(),
  log: (message) => console.error(`[cookrew] ${message}`)
})

/**
 * The idle lock covers the OWNER'S RENDERER and nothing else: agents keep
 * running, doors keep answering, the phone keeps its session.
 */
/** The guest machines' door (machine-guest.ts), set at `ready`: the lock cuts what it still carries. */
let cutGuestCalls: (() => void) | null = null
const ownerLock = new IdleLock({
  lockAfterMs: accounts.account()?.lockAfterMs ?? DEFAULT_LOCK_AFTER_MS,
  verify: (password) => accounts.verifyUnlock(password),
  // No account, or a lock still waiting for the account password: nothing
  // could open this lock, so it does not close.
  armed: () => accounts.lockable(),
  waiting: () => accounts.providerTripping(),
  onChange: (locked) => {
    // A provider trip in flight belongs to whoever just walked away.
    if (locked) accounts.providerCancel()
    // Another machine worked from here: what is still open to it is cut, and nothing new goes (machine-guest.ts).
    if (locked) cutGuestCalls?.()
    if (mainWindow && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('account:locked', locked)
    }
  }
})
/** Idleness is a question about a clock, so something has to ask it. */
setInterval(() => ownerLock.tick(), 15_000).unref()

/**
 * D7's row, kept honest by a slow poll.
 *
 * It is PUSHED at the two moments that matter (a session minted, a session
 * ended), and this is the backstop for every other way a session can start or
 * stop — the caller's own PTY line admits without passing through the /ask
 * seam, and a workspace the owner deletes ends a session from the far side.
 * The publish diffs before it sends, so an idle desktop sends nothing.
 */
setInterval(() => {
  if (serving.served.list().length > 0) publishServedCallers()
}, 15_000).unref()

/**
 * THE APPROVAL QUEUE (D6) AND THE FACTOR LADDER (D3).
 *
 * A waiting device is announced as a SYSTEM NOTIFICATION and as the avatar's
 * rose badge — never as a modal over the canvas. Clicking the notification
 * brings the window forward and opens the profile sheet on the request, which
 * is the same place the badge leads: one destination, so a person who saw the
 * toast and a person who saw the badge end up looking at the same card.
 */
/** The guide raised for each sign-in waiting on the Mac (see onChange below). */
const requestGuides = new Map<string, string>()
const requests = new Requests({
  accounts,
  notify: ({ title, body, requestId }) => {
    const note = new Notification({ title, body })
    note.on('click', () => {
      if (!mainWindow || mainWindow.webContents.isDestroyed()) return
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
      mainWindow.webContents.send('account:requests', requestId)
    })
    note.show()
  },
  onChange: (pending) => {
    if (mainWindow && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('account:requests', null)
    }
    // A SIGN-IN WAITING FOR A NOD IS A GUIDE on the Mac (owner 12-08: the phone's
    // 「This sign-in timed out」 came from nobody finding the request here in time).
    // One guide per request, in the HITL box, saying where to approve it.
    try {
      const live = new Set(pending.map((row) => row.id))
      for (const [id, guideId] of requestGuides) if (!live.has(id)) { guideBook.finish(guideId); requestGuides.delete(id) }
      for (const row of pending) {
        if (requestGuides.has(row.id)) continue
        const guide = guideBook.begin({
          agentId: 'cookrew-requests', agentName: 'Cookrew', workspaceId: store.focusedId,
          title: `Approve a sign-in${row.device ? `: ${row.device}` : ''}`,
          steps: [
            'On the phone, the screen shows two digits. Approve here only if this request shows the same two.',
            'Account & security → Requests → Approve (or Deny).'
          ]
        })
        requestGuides.set(row.id, guide.id)
      }
    } catch (error) {
      console.error('[cookrew] request guides:', error)
    }
  },
  // THE TOAST'S HALF. A system notification is for the person who is not
  // looking at Cookrew; a toast is for the one who is, and an account that
  // changed under them deserves to be said in the window they are in rather
  // than only in a corner of the screen they may have permissions turned off
  // for.
  onEvent: (event, sentence) => {
    if (mainWindow && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('account:event', { ...event, sentence })
    }
  },
  answered: answeredStoreIn(),
})
const factors = new Factors({ accounts, registry: registryOrigin() })

/**
 * Only the SENTENCE depends on this, so it is cached rather than fetched.
 *
 * The D6 line ends "no second factor on the account yet" when there is none.
 * Asking the registry for the factor list inside the poll would double every
 * request for one clause, so it is read at boot and every five minutes after
 * — a factor is added once in the life of an account, and the clause it
 * changes is the third one in a sentence about a device that is still waiting.
 */
const FACTOR_CACHE_MS = 300_000
let accountHasFactor = false
const readFactors = (): void => {
  void factors
    .view()
    .then((result) => {
      if (result.ok) accountHasFactor = result.value.totp || result.value.passkeys.length > 0
    })
    .catch(() => undefined)
}
/**
 * THE QUEUE AND THE FACTOR CACHE FOLLOW THE ACCOUNT (V3-UI1 · F1).
 *
 * Both of these used to be set up once, here, under `if (accounts.account())`
 * — and on the FIRST RUN of the product there is no account at that moment.
 * The person creates one a minute later and neither ever starts: no approval
 * poll, so no toast and no rose badge when their second Mac asks to join, and
 * a factor cache stuck at its boot-time default. Window focus was the only
 * other thing calling refresh, which is exactly the event a person already
 * looking at their canvas does not generate.
 *
 * Called at boot AND from `accounts.onChange`, so signing in, joining and
 * signing out all land in the right state. `follow` is idempotent and the
 * interval is guarded, so neither caller has to know which way it moved.
 */
let factorPoll: ReturnType<typeof setInterval> | null = null
const followAccount = (): void => {
  requests.follow()
  if (accounts.account()) {
    if (factorPoll === null) {
      readFactors()
      factorPoll = setInterval(readFactors, FACTOR_CACHE_MS)
      factorPoll.unref()
    }
    return
  }
  if (factorPoll !== null) {
    clearInterval(factorPoll)
    factorPoll = null
  }
  // A Mac with no account has no factors; leaving the last answer behind would
  // have D6's sentence describe an account that is not signed in here.
  accountHasFactor = false
}

/**
 * THE DOORS FOLLOW THE ACCOUNT TOO.
 *
 * Re-resolve the serving name and, if the doors on the relay are listed under
 * one that is no longer this Mac's, take them down and put them back under the
 * new one.
 *
 * IMMEDIATELY, AND ONLY WHEN THE NAME ACTUALLY MOVED. `accounts.onChange`
 * fires on every account write — a display name, a renewed session, a revoked
 * device — so the guard is not the event, it is `servingChange.republish`,
 * which compares what cookrew.dev is holding against what this Mac can now
 * prove. In the ordinary case that is a string compare and nothing happens.
 *
 * Immediately, because the window in between is the defect: a door listed
 * under a name the account cannot prove cannot honour a seat bought against
 * the account, and every minute of it is a person paying for a seat that does
 * not admit them. A debounce would buy nothing — the move happens once, when a
 * Mac gets an account — and "on the next serve" could be never, since serving
 * survives restarts and nobody re-serves a door that is already up.
 *
 * IT DOES COST SOMETHING and the cost is stated: republishing re-dials the
 * relay and MOVES THE ADDRESS, because the address is built from the handle.
 * Links to the old address stop resolving. That is the right trade exactly
 * once, because the link that still worked was a link to a door that refuses
 * the person the seat was bought for.
 *
 * One at a time, and failures are logged rather than thrown: this runs beside
 * the canvas, and a registry that is down must leave the Mac as it was.
 */
let republishing = false
const followServingIdentity = (): void => {
  if (!relayServing || republishing) return
  const change = servingChange({
    serving: relayServing.servingHandle(),
    account: accounts.account()?.username ?? null,
    legacy: legacyHandleNow(),
    env: ENV_HANDLE
  })
  if (!change.changed) return
  if (change.note !== null) console.error(change.note)
  if (!change.republish) {
    if (change.handle === '' && relayServing.servingHandle() !== '') {
      // Said, never done: withdrawing somebody's doors because they signed out
      // of a sheet would disconnect the callers those doors are carrying.
      console.error(
        `[cookrew] nothing names this Mac now, so its doors stay listed as @${relayServing.servingHandle()} — stop serving them to take them down.`
      )
    }
    return
  }
  const was = relayServing.servingHandle()
  console.error(`[cookrew] doors move from @${was} to @${change.handle}: re-listing them now.`)
  republishing = true
  void republishDoors({
    slugs: () => serving.served.list().map((template) => template.slug),
    withdraw: (slug) => relayServing.withdraw(slug),
    serve: async (slug) => {
      const template = serving.served.bySlug(slug)
      // A door withdrawn and then not served again is a door LOST, so neither
      // of these is allowed to pass quietly. `joinRelayFor` reports its own
      // refusals and returns either way, so the door's presence on the relay
      // is what is checked — the summary below has to be able to count.
      if (!template) throw new Error('it is no longer served here')
      await joinRelayFor(template)
      if (relayServing.addressFor(slug) === null) throw new Error('it did not go back up')
    },
    log: (message) => console.error(message)
  })
    .then(({ moved, failed }) => {
      console.error(
        `[cookrew] ${moved} door(s) now listed as @${change.handle}` +
          (failed.length === 0 ? '' : `; ${failed.join(', ')} could not be moved and stay as they were`)
      )
    })
    .finally(() => {
      republishing = false
      // ASK ONCE MORE. A move that arrived while this one was running was
      // dropped by the guard above; re-reading is a string compare that ends
      // immediately in every case but the one where it was needed.
      followServingIdentity()
    })
}

followAccount()
// NOT CALLED AT BOOT. Nothing is on the relay yet, so there is nothing to move
// — and the name this process resolved has already been said once, above.
// Every door that goes up from here reads the handle at the moment it goes up.

/**
 * Sign-in with a cookrew.dev token needs the registry's public key, and only
 * a door on the relay has a name a token could be minted for — so the verifier
 * exists exactly when the relay does. See registry-token.ts.
 */
const registryTokens = RELAY_ORIGIN
  ? createRegistryTokenVerifier({ keys: registryKeyOverHttp(RELAY_ORIGIN) })
  : null

/**
 * IDENTITY v2 AT THE DOOR (phase 5). Beside the v1 verifier, never replacing
 * it: both wire contracts are live until phase 6 retires the older one, and
 * which body arrives decides which is asked (served-endpoints.handleServedRoute).
 */
const v2CallTokens = RELAY_ORIGIN
  ? createV2CallTokenVerifier({
      keys: v2KeysOverHttp(RELAY_ORIGIN),
      // ONE FETCH, TWO READERS. The list is fetched for the doors; it is also
      // the only thing that can tell this Mac that a phone it opens for on the
      // LAN was cut off at the registry. A second poll of the same route would
      // be a second answer, and the two would drift.
      onRevoked: (revoked) => {
        // The watch let in by its pass goes with its device, as an admitted phone does.
        if (watchPairing.revoked(revoked)) console.error('Watch withdrawn: it was revoked at the registry')
        // A machine revoked at the account: the key this one held for it goes too.
        machineKeys.forget(revoked)
        forgetRemoteAnswers(revoked)
        for (const device of admittedDevices.prune(revoked)) {
          if (device.via === 'machine') sealTerminus.endPeer(device.deviceId, 'device revoked')
          remoteDesk.forgetDevice(`device:${device.deviceId}`)
          try {
            rememberedUnlocks.forgetWho(`device:${device.deviceId}`)
          } catch {
            // Its token is gone with the admission: no box of its reaches the door now.
          }
          // One line per phone, named. "Withdrew 1 admission" would leave the
          // owner with no idea which phone in their hand just stopped working.
          console.error(
            `Admission withdrawn: ${device.name ?? device.deviceId} was revoked at the registry`
          )
        }
      }
    })
  : null

/**
 * REVOCATION REACHES THIS MAC'S LAN ADMISSION.
 *
 * "Revoking a device kills its session now, its door tokens within the token
 * TTL, and its LAN admission on every Mac within a minute" — the security
 * model's fifth line. The first two were already true and the third was not: a
 * revoked phone went on opening this Mac over Wi-Fi until somebody pressed
 * FORGET here, which is why the copy had to admit as much.
 *
 * It hangs on a clock because there is nothing else to hang it on. A phone
 * that was cut off does not announce itself, and the door verifier asks the
 * registry anything only when a stranger calls a served crew — a Mac serving
 * nobody would never have asked at all. A minute is the number the security
 * model promises, so it is the number here.
 *
 * A function declaration rather than a const because `accounts`' onChange is
 * written above the verifier and calls it; it runs only after a write to the
 * account file, long after module scope has finished.
 */
const REVOCATION_SWEEP_MS = 60_000
function sweepRevocations(): void {
  if (!v2CallTokens) return
  // Nothing admitted is nothing to withdraw, and a Mac with no phone paired to
  // it should not be asking the registry a question it has no use for.
  if (admittedDevices.list().length === 0) return
  void v2CallTokens.refresh()
}
setInterval(sweepRevocations, REVOCATION_SWEEP_MS).unref()

/**
 * THE SESSION RENEWS ITSELF, AND SAYS SO WHEN IT CANNOT (v3, V3-17).
 *
 * A session lives thirty days, and until V3-16 the thirtieth day took every
 * door this Mac publishes offline — "no-relay" until a person happened to be
 * at the keyboard to retype a password. The marketplace's availability should
 * not be bounded by somebody's memory, so the Mac signs a registry nonce with
 * the device key that attached it in the first place.
 *
 * DAILY, NOT HOURLY. `renewDue` opens a whole week, so a day is six retries of
 * slack before anyone needs to be told; asking more often would only mean more
 * ways to be rate-limited on the day it matters.
 *
 * AND THE WARNING IS THE OTHER HALF. Renewal that keeps failing is the one
 * case a person must hear about BEFORE the doors go down, on every device they
 * have, naming the Mac that has to be opened. Twice a day is enough for a
 * two-day window and few enough that it is not noise.
 */
const RENEW_CHECK_MS = 24 * 60 * 60 * 1000
/** Boot is the likeliest moment for a Mac that was asleep through its week. */
const RENEW_AT_BOOT_MS = 30_000
let saidExpiring = 0

async function renewSessionIfDue(): Promise<void> {
  try {
    // A local "ended" mark is checked against the registry first: it has been
    // wrong (account-v2.ts · endSession), and while it is wrong the reach
    // card is never published and this Mac's names fall out of DNS. A mark
    // the registry does not confirm is lifted, and the card goes out at once.
    if (await accounts.reconcileEndedSession()) {
      void reachPublisher?.republish('session reconciled').catch(() => undefined)
    }
    await accounts.renew()
  } catch (error) {
    console.error('Could not renew this Mac\'s session:', error)
  }
  const account = accounts.account()
  if (!account || !expiryWarningDue(account.session, Date.now(), accounts.renewFailing())) return
  // Said at most twice a day. A warning repeated on every tick is a warning
  // the owner learns to dismiss, which is the one thing this must not become.
  if (Date.now() - saidExpiring < RENEW_CHECK_MS / 2) return
  saidExpiring = Date.now()
  const day = new Date(account.session?.exp ?? Date.now()).toLocaleDateString(undefined, { weekday: 'long' })
  const sentence = `@${account.username}'s doors go offline on ${day} unless ${account.name} renews — open Cookrew there once.`
  console.error(`[cookrew] ${sentence}`)
  if (mainWindow && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('account:expiring', sentence)
  }
}

setTimeout(() => void renewSessionIfDue(), RENEW_AT_BOOT_MS).unref()
setInterval(() => void renewSessionIfDue(), RENEW_CHECK_MS).unref()
/** Who has signed in at each served door — the memory behind D7's avatars. */
const doorCallers = new DoorCallers()
/** The owner's seat routes at cookrew.dev, spoken with the owner's session. */
const doorSeats = new DoorSeats(seatsApiOverAccounts(accounts))

function servedReach(slug: string): { address: string; transport: ServeTransport } {
  // THE RELAY WINS when it is carrying this door, because it is the only
  // address that works for the person an owner is most likely to send it to.
  const relayed = relayServing?.addressFor(slug)
  if (relayed) return { address: relayed.address, transport: 'relay' }
  // MagicDNS name, never a raw tailnet IP: it survives re-auth, and it is the
  // one a caller can actually type back to us.
  const magic = cachedTailnet()?.magicDnsName
  if (magic) {
    return { address: `https://${magic}:${MOBILE_HTTPS_PORT}/${slug}`, transport: 'tailnet' }
  }
  // The first PUBLISHED address, not the first the OS listed: on a Mac with a
  // container runtime the OS's first answer can be a host-only bridge, and a
  // served door's address is a URL an owner sends to someone else.
  const [lan] = publishedLocalAddresses()
  return { address: `http://${lan ?? '127.0.0.1'}:${MOBILE_PORT}/${slug}`, transport: 'lan' }
}

function servedAddress(slug: string): string {
  return servedReach(slug).address
}

/**
 * Put a served team on the relay — the same door, whether it was just served
 * or is being served again after a restart. Serving is an INTENT that
 * survives the app dying (served-persist); the relay connection does not, so
 * boot re-dials every template it rehydrates. Without this a restart left
 * the registry saying `live: false` and every imported card saying "Nobody
 * is serving", while the owner's surface said the team was up.
 */
async function joinRelayFor(template: ServedTemplate): Promise<void> {
  if (!relayServing) return
  // ASKED NOW, not at module load. A Mac that claimed its account after
  // booting serves under the account from this point on; one that has no name
  // at all does not go up nameless — the door stays local and says so, rather
  // than being listed somewhere nobody can look it up.
  const handle = servingHandleNow()
  if (handle === '') {
    console.error(`serving ${template.slug}: no account or key names this Mac, so it is not on the relay`)
    return
  }
  const snapshot = teams.load(template.templateId)
  const joined = await relayServing.serve({
    slug: template.slug,
    team: template.slug,
    handle,
    face: {
      title: snapshot?.name ?? template.templateId,
      door: (snapshot ? orchAgentOf(snapshot) : null) ?? '',
      agents: (snapshot?.nodes ?? []).filter((n) => n.kind === 'terminal').length,
      access: template.access,
      ...(template.access === 'paid' && template.priceUsd !== undefined
        ? { priceUsd: template.priceUsd }
        : {}),
      rails: servedPaymentRails(
        servedPaymentTerms({
          slug: template.slug,
          ...(template.priceUsd !== undefined ? { priceUsd: template.priceUsd } : {})
        })
      ),
      // The owner's words, verbatim, and the harness NAMES behind the door —
      // products, never the roster (served-face.ts).
      ...(template.summary !== undefined ? { summary: template.summary } : {}),
      ...(template.tags !== undefined ? { tags: template.tags } : {}),
      ...(snapshot ? { harnesses: harnessesOf(snapshot) } : {})
    }
  })
  if (!joined.ok) console.error(`serving ${template.slug}: not on the relay (${joined.reason})`)
}

/**
 * The teams this desktop is serving, named the way cookrew.dev names them.
 *
 * `team` is null for a door that is not on the relay: a seat names a `@handle/
 * team`, and a door with no published name cannot hold one. The Seats tab
 * shows those rows anyway and says so — serving is a fact this Mac knows on
 * its own, and hiding a team because it is LAN-only would read as "stopped".
 */
function servedTeamRefs(): readonly ServedTeamRef[] {
  return serving.served.list().map((template) => {
    const snapshot = teams.load(template.templateId)
    return {
      serviceId: template.serviceId,
      slug: template.slug,
      team: relayServing?.addressFor(template.slug)?.name ?? null,
      title: snapshot?.name ?? template.templateId,
      access: template.access,
      ...(template.priceUsd === undefined ? {} : { priceUsd: template.priceUsd })
    }
  })
}

/**
 * A PAID SEAT IS REPORTED TO cookrew.dev, and never lost to an outage.
 *
 * The door took the money at its own checkout; the registry only records who
 * ended up paying. The queue writes the receipt to disk before its first
 * attempt and drains at boot, so a registry that is down while somebody buys a
 * seat costs a retry rather than a dollar (seat-settle.ts).
 */
const seatSettles = new SeatSettleQueue({
  seats: doorSeats,
  onStuck: (entry) =>
    console.error(
      `[cookrew] seat for @${entry.username} at ${entry.team} is not recorded at cookrew.dev ` +
        `(receipt ${entry.receipt}) — grant it by hand from Seats & Teams`
    )
})

/** D7's rows: every served door, its orch card's NAME, and who is at it. */
function servedCallerRows(): readonly ServedCallersRow[] {
  const sessions = serving.instantiator.sessions().map((session) => ({
    serviceId: session.serviceId,
    sessionId: session.identity.sessionId,
    caller: session.accountId,
    conductorId: serving.instantiator.conductorFor(session.identity.sessionId),
    openedAt: doorCallers.since(session.serviceId, session.accountId) ?? 0
  }))
  return serving.served.list().map((template) => {
    const snapshot = teams.load(template.templateId)
    return {
      serviceId: template.serviceId,
      slug: template.slug,
      // The orch's name in the SAVED team — the card the owner recognises as
      // the door. The renderer matches on it (CallerAvatars.callersForCard).
      orchName: (snapshot ? orchAgentOf(snapshot) : null) ?? null,
      callers: seatedCallersFor(template.serviceId, sessions, doorCallers)
    }
  })
}

/** Push the caller rows to the owner's canvas. Cheap, and only on a change. */
let lastCallerRows = ''
function publishServedCallers(): void {
  const rows = servedCallerRows()
  const encoded = JSON.stringify(rows)
  if (encoded === lastCallerRows) return
  lastCallerRows = encoded
  if (mainWindow && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('serving:callers', rows)
  }
}

function servedPaymentReturn(slug: string): string {
  const url = new URL(servedAddress(slug))
  url.searchParams.set('payment', 'received')
  return url.toString()
}

/**
 * Nonces already settled, for this process's lifetime.
 *
 * Not the durable guard — an EIP-3009 authorization is single-use ON CHAIN, so
 * a replay fails at the facilitator whether or not we remember it. This just
 * refuses the second attempt for free, before a network round trip.
 */
const servedNonces = createNonceLedger()

/**
 * Where a served crew's money goes.
 *
 * COOKREW_PAY_TO is an ADDRESS, not a key — public by nature, and the whole
 * reason x402 was chosen over Stripe: nothing secret has to live here. Without
 * it there is no destination, so `paymentRequirements` cannot quote and the
 * paid door answers 503 rather than admitting anyone for free.
 */
function servedX402Config(): ReturnType<typeof servedPayments.x402Config> {
  return servedPayments.x402Config()
}

function servedStripeConfig(): ReturnType<typeof servedPayments.stripeConfig> {
  return servedPayments.stripeConfig()
}

/**
 * One quote composer for the gate and every surface that names its live rails.
 * Stripe extends this function's `accepts` list; no surface reads config itself.
 */
function servedPaymentTerms(
  template: Pick<ServedTemplate, 'priceUsd' | 'slug'>
): unknown | null {
  // The published name rides along so the quote says whose seat it is.
  const team = relayServing?.addressFor(template.slug)?.name ?? null
  return servedPayments.terms({ ...template, ...(team === null ? {} : { team }) })
}


/**
 * THE SERVED-CREW ADAPTER — HTTP ⇄ the gate (share-on-save, caller side).
 *
 * Mounted at the mobile server's unknown-slug fall-through, so a live workspace
 * always wins a slug and a served crew can never shadow the owner's own canvas.
 * Everything decided lives in `handleServedRoute`; this only moves bytes and
 * supplies the four app-side facts (admit, conductor, ask, the crew's face).
 */
async function handleServedSlug(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  url: URL,
  slug: string
): Promise<boolean> {
  const template = serving.served.bySlug(slug)
  if (!template) return false
  const method = (request.method ?? 'GET').toUpperCase()
  const pathname = url.pathname.slice(`/${slug}`.length) || '/'
  const headers: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(request.headers)) {
    headers[key.toLowerCase()] = Array.isArray(value) ? value[0] : value
  }
  let body: unknown = null
  if (method === 'POST') {
    try {
      body = await readJson<unknown>(request)
    } catch {
      body = null
    }
  }
  const issuer = {
    challenge: (binding: string) => callCredentials.challenge(binding),
    consumeChallenge: (value: string, binding?: string) =>
      callCredentials.consumeChallenge(value, binding),
    mint: (sub: string, scope: string) => callCredentials.mint(sub, scope),
    verifyToken: (token: string) => callCredentials.verifyToken(token)
  }
  const checkout = await handleServedPayRoute(
    {
      issuer,
      createCheckout: async (input) => {
            const config = servedStripeConfig()
            if (config === null) return null
            const result = await stripeCreateCheckout(
              { config, post: stripePost },
              {
                priceUsd: input.amountUsd,
                serviceId: input.serviceId,
                sub: input.sub,
                slug: input.slug,
                successUrl: input.successUrl,
                ...(input.team === undefined ? {} : { team: input.team })
              }
            )
            return result.ok ? result.url : null
          },
      successUrl: (t) => servedPaymentReturn(t.slug),
      // The published name is for the words on the receipt, nothing more.
      doorName: (t) => relayServing?.addressFor(t.slug)?.name ?? null
    },
    template,
    method,
    pathname,
    headers,
    body
  )
  if (checkout !== null) {
    for (const [key, value] of Object.entries(checkout.headers ?? {})) {
      response.setHeader(key, value)
    }
    respondJson(response, checkout.status, checkout.body)
    return true
  }

  // The gate verifies this again before it can call settle. Capturing the same
  // claims here gives the Stripe rail the expected subject without widening
  // the gate's two-argument settle seam.
  const authorization = headers.authorization ?? ''
  const settlementClaims = authorization.startsWith('Bearer ')
    ? issuer.verifyToken(authorization.slice(7))
    : null
  const servedDeps: ServedEndpointDeps = {
      issuer,
      callers: servedCallers,
      // A registry token is minted for ONE published name; a door that is not
      // on the relay has none, and refuses every such token.
      doorName: (template) => relayServing?.addressFor(template.slug)?.name ?? null,
      ...(registryTokens ? { registryTokens } : {}),
      ...(v2CallTokens ? { v2Tokens: v2CallTokens } : {}),
      // A v2 sign-in is the ONLY moment this door learns a caller's username;
      // after it every route works from `acct-<username>`. Recorded so the
      // owner's canvas can put a face on them (D7).
      onV2Seated: (entry) => {
        doorCallers.seated(entry)
        publishServedCallers()
      },
      // The money rung asks what the sign-in said: a seat, or the owner. A
      // caller nobody recorded (a key-based one) is quoted, as before.
      entitled: (serviceId, sub) => doorCallers.entitled(serviceId, sub),
      // The money moved. Report it to cookrew.dev as a bought seat, through
      // the queue that survives the registry being down (seat-settle.ts).
      onPaid: (payment) => {
        // Before the early return below: a caller with no account still paid.
        emit('paid')
        const template = serving.served.byService(payment.serviceId)
        const team = template ? (relayServing?.addressFor(template.slug)?.name ?? null) : null
        const username = payment.sub.startsWith(ACCOUNT_SUB_PREFIX)
          ? payment.sub.slice(ACCOUNT_SUB_PREFIX.length)
          : null
        // A key-based caller has no account for a seat to land on, and a door
        // with no published name has no team for one to be at. Both are
        // ordinary states, not failures — the caller is still admitted.
        // The door itself learns it first: the buyer's token still says no
        // seat, and their next session must not meet the 402 again.
        doorCallers.bought(payment.serviceId, payment.sub)
        if (team === null || username === null || username.length === 0) return
        void seatSettles
          .record({ team, username, by: payment.by, receipt: payment.receipt })
          .catch(() => undefined)
      },
      admit: async (serviceId, sub) => {
        const { session, created } = await serving.instantiator.admit(serviceId, sub)
        // A face appears when the SESSION does, not when the token was
        // checked: sign-in is a credential, an open session is a person in
        // the room, and the avatars are about the room.
        if (created) publishServedCallers()
        return { workspaceId: session.workspaceId, sessionId: session.identity.sessionId, created }
      },
      hasOpenSession: (serviceId, sub) =>
        serving.instantiator
          .sessions()
          .some((s) => s.serviceId === serviceId && s.accountId === sub),
      conductorFor: (sessionId) => serving.instantiator.conductorFor(sessionId),
      ask: async (conductorId, prompt) => {
        // The pty here is a MIRROR of the multiplexer pane, and it can be
        // absent while the agent itself is alive (the attach exited; observed
        // live: herdr held the minted Fresco pane, ptys.get() missed, every
        // ask 500'd). Re-attach exactly the way the zoomed transcript does
        // rather than refuse a crew that is actually standing there.
        if (!ptys.get(conductorId)) ensureTerminalMirror(conductorId)
        const session = ptys.get(conductorId)
        if (!session) throw new Error('the crew has no live door')
        return servedTurnReply(
          {
            history: () => turns.history(conductorId),
            deliver: () => askTerminal(session, prompt)
          },
          prompt
        )
      },
      endSession: (serviceId, sub) => {
        const session = serving.instantiator.sessionForCaller(serviceId, sub)
        if (session === null) return false
        endServedSession(session.identity.sessionId)
        return true
      },
      sessionForCaller: (serviceId, sub) => {
        const session = serving.instantiator.sessionForCaller(serviceId, sub)
        if (session === null) return null
        // A SESSION WHOSE WORKSPACE IS GONE IS OVER. The owner removed it from
        // the canvas; the record outlived it and answered every read with 503
        // ("not available right now — usually is again shortly") forever,
        // while the caller's line hung on "opening". Ended here, so the
        // caller is told 404 — no session — and their next line mints afresh.
        if (!store.list().workspaces.some((w) => w.id === session.workspaceId)) {
          serving.instantiator.end(session.identity.sessionId)
          return null
        }
        return {
          conductorId: serving.instantiator.conductorFor(session.identity.sessionId)
        }
      },
      turns,
      traces,
      grantBudget: { allowsNewSession: (serviceId) => grants.allowsNewSession(serviceId) },
      // The quote and the settle are ONE decision expressed twice: the caller
      // must be charged exactly what we asked for. Both read the same config
      // and the same template, so they cannot drift apart into a door that
      // quotes a dollar and accepts a cent.
      paymentTerms: servedPaymentTerms,
      settle: (payment, amountUsd) =>
        railSettle(
          {
            x402: async (x402Payment) => {
              const config = servedX402Config()
              const quoted = paymentRequirements(config, amountUsd, '', '')
              // No quotable price means no settlement to check against. Refusing to
              // VERIFY is our fault, so it apologises rather than accuses.
              if (quoted === null) return 'unverifiable'
              const requirements: PaymentRequirements = quoted.accepts[0]
              return x402Settle(
                { config, post: postJson, seen: servedNonces },
                x402Payment,
                requirements
              )
            },
            stripe: async (stripePayment) => {
              const config = servedStripeConfig()
              if (
                config === null ||
                settlementClaims === null ||
                settlementClaims.workspace !== template.serviceId
              ) {
                return 'refused'
              }
              return stripeSettle(
                {
                  config,
                  get: stripeGet,
                  redemptions: servedStripeRedemptions
                },
                stripePayment,
                {
                  amountUsd,
                  serviceId: template.serviceId,
                  sub: settlementClaims.sub
                }
              )
            }
          },
          payment
        ),
      crewFace: (t) => {
        const snapshot = teams.load(t.templateId)
        const nodes = snapshot?.nodes ?? []
        return {
          name: snapshot?.name ?? t.templateId,
          serviceId: t.serviceId,
          slug: t.slug,
          address: servedAddress(t.slug),
          version: 1,
          access: t.access,
          ...(t.priceUsd !== undefined ? { priceUsd: t.priceUsd } : {}),
          // The door's NAME only — the roster behind it is never listed. The
          // ORCH's name, and never an invented 'Conductor': a face that names a
          // door the mint cannot produce is the promise the 503 then breaks.
          // serve() refuses an orch-less crew, so a served template always has
          // one; the empty string is the unreachable branch said out loud.
          door: (snapshot ? orchAgentOf(snapshot) : null) ?? '',
          agents: nodes.filter((n) => n.kind === 'terminal').length
        }
      }
  }

  // The caller's PTY line (SSE + raw + resize) writes the response itself, so
  // it mounts beside the value-shaped routes rather than through them.
  const lineHandled = await handleServedLineRoute(
    {
      gate: (lineHeaders) => gateCaller(servedDeps, template, lineHeaders),
      identify: (lineHeaders) => identifyCaller(servedDeps, template, lineHeaders),
      admit: async (serviceId, sub) => {
        const { sessionId, created } = await servedDeps.admit(serviceId, sub)
        return { sessionId, created }
      },
      conductorFor: (sessionId) => serving.instantiator.conductorFor(sessionId),
      openConductorFor: (serviceId, sub) =>
        servedDeps.sessionForCaller(serviceId, sub)?.conductorId ?? null,
      hadSession: (serviceId, sub) => serving.instantiator.hadSession(serviceId, sub),
      attach: attachServedLine,
      resident: (conductorId) => ptys.get(conductorId) ?? null,
      write: async (conductorId, data) => {
        const session = ptys.get(conductorId)
        if (!session) return { ok: false, reason: 'the line is not up' }
        return ownerSubmit(session, data)
      }
    },
    template,
    method,
    pathname,
    { headers, body, request, response }
  )
  if (lineHandled) return true

  const answer = await handleServedRoute(servedDeps, template, method, pathname, {
    headers,
    body,
    query: Object.fromEntries(url.searchParams.entries())
  })
  if (answer === null) return false
  // The 401's www-authenticate carries the ceremony's challenge, so it is set
  // before the body goes out (respondJson writes the head itself).
  for (const [key, value] of Object.entries(answer.headers ?? {})) {
    response.setHeader(key, value)
  }
  if (answer.headers?.['content-type']?.startsWith('text/html')) {
    response.writeHead(answer.status)
    response.end(typeof answer.body === 'string' ? answer.body : '')
  } else {
    respondJson(response, answer.status, answer.body)
  }
  return true
}
/**
 * Boot the conductor's PTY mirror and wait (bounded, ~2s) for residency — the
 * served-line analogue of acquireViewWhenReady. ensureTerminalMirror is the
 * same primitive the /ask path re-attaches with, so a line and an ask can
 * never disagree about whether the crew is standing there.
 */
async function attachServedLine(conductorId: string): Promise<LinePtyView | null> {
  if (!ptys.get(conductorId)) ensureTerminalMirror(conductorId)
  for (let i = 0; i < 40; i += 1) {
    const session = ptys.get(conductorId)
    if (session) return session
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return ptys.get(conductorId) ?? null
}

/**
 * The main thread's own pulse — loop delay, ELU, and how long each periodic
 * loop held the thread — read by GET /api/health and sampled hourly by
 * scripts/perf-eval.mjs. Residency counts ride along so the O(active) claim
 * of the residency loops can be checked against what is actually held.
 */
const loopHealth = createLoopHealth({
  residency: () => {
    // What the trace reader keeps of transcripts, and what its misses cost (trace-memo.ts).
    const memo = traces.memoStats()
    // The process's own memory: resident pages, the JavaScript heap in use and reserved, and
    // what lives outside it (buffers).
    const memory = process.memoryUsage()
    return {
      store: store.resident().length,
      registry: sessions.residentCount(),
      rssBytes: memory.rss,
      heapUsedBytes: memory.heapUsed,
      heapTotalBytes: memory.heapTotal,
      externalBytes: memory.external,
      arrayBufferBytes: memory.arrayBuffers,
      traceFiles: memo.files,
      traceHeldBytes: memo.heldBytes,
      traceFileBytes: memo.fileBytes,
      traceWholeReads: memo.wholeReads,
      traceWholeReadBytes: memo.wholeReadBytes,
      traceRereads: memo.rereads,
      traceRereadBytes: memo.rereadBytes,
      traceEvictions: memo.evictions,
      traceKeptLoads: memo.keptLoads,
      traceKeptLoadBytes: memo.keptLoadBytes,
      traceKeptWrites: memo.keptWrites,
      traceKeptWriteBytes: memo.keptWriteBytes
    }
  },
  // The Sous breaker, so a loaded machine's silent titles are explained.
  sous: () => sousBreakerState(),
  probe: () => boardProbe.stats()
})

// Every synchronous fork the multiplexers make lands in the loop ledger
// under its command's name, so a multi-second stall on /api/health says
// which `herdr` or `tmux` call held the thread (multiplexer.ts).
setShellObserver((label, ms) => loopHealth.observe(label, ms))
setAnswerObserver((label, ms) => loopHealth.observe(label, ms))

const boardProbe = createProbeSampler(
  tmuxProbeDeps({
    knownTerminalIds: () => agents.list().map((entry) => entry.id),
    isAttached: (terminalId) => ptys.get(terminalId) !== undefined
  }),
  PROBE_INTERVAL_MS,
  { observe: (ms) => loopHealth.observe('boardProbe', ms) }
)
/**
 * Board sources incl. L2. A one-shot read TOUCHES the probe (at most one
 * pass, never the timer); a consumer that stays — the SSE ?board=1 stream,
 * the desktop panel's board:subscribe — holds it open through
 * probeSubscribe and is pushed through probeOnChange. The probe's cadence
 * is events first (see the invalidations wired below), a backed-off pass
 * as the fallback.
 */
function boardSources(): ReturnType<typeof boardSourcesFrom> {
  return boardSourcesFrom({
    store,
    turns,
    turnStore,
    agents,
    probe: () => boardProbe.touch(),
    probeWarm: () => boardProbe.warm(),
    probeSubscribe: () => boardProbe.subscribe(),
    probeOnChange: (listener) => boardProbe.onChange(listener)
  })
}
// A turn boundary is a phase change for one terminal: recompute it, no listing.
turns.on('turn', ({ terminalId }: { terminalId: string }) => void boardProbe.invalidate(terminalId))
// A turn ended: the auto-lander looks at the lane (lanes.ts rule 3).
turns.on('turn', ({ terminalId }: { terminalId: string }) => scheduleAutoLand(terminalId))
const events = new EventLog()
const recoverable = new RecoverableStore()
// Snapshot every killed terminal (node + position + session refs + edges)
// so recoverAgent can restore it exactly as it was (agent-recover feature).
store.setTerminalRemovedHook((snapshot) => recoverable.capture(snapshot))
const traces = new TraceReader(store, {
  piSessionsRootFor: (node) => {
    const owner = store.ownerOf(node.id)
    const servedCtx = owner ? servedSpawnContexts.get(owner) : undefined
    return servedCtx ? path.join(servedCtx.sandbox, '.cookrew', 'pi-sessions') : undefined
  },
  piAgentDirFor: (node) => {
    const owner = store.ownerOf(node.id)
    const servedCtx = owner ? servedSpawnContexts.get(owner) : undefined
    return servedCtx ? path.join(servedCtx.sandbox, '.pi', 'agent') : undefined
  },
  // What the parser made of a transcript, kept beside the stream's state for the daemon after this one.
  ...(keptDocumentsEnabled() ? { keptDocuments: createKeptDocuments({ dir: `${defaultStreamStateDir()}-docs` }) } : {})
})

/**
 * THE ONE STREAM (docs/site/one-stream-2026-09-07.html, phase T2).
 *
 * The lineage's transcripts read as one conversation, joined once with the
 * marks ledger, serving /api/terminal/:id/stream* — and, behind
 * COOKREW_STREAM_ADAPTERS, the five old routes as well. It composes what
 * already exists rather than standing anything up: `traces.documentOf` is the
 * SAME windowed per-file cache the pager uses (two caches over 119 MB files
 * is the "out of application memory" incident, not an abstraction cost), and
 * `traces.watchSpec` is the registry's own file resolution for the harnesses
 * that do not rotate.
 */
const streamService = createStreamService({
  nodeOf: (terminalId) => {
    const hit = store.nodeAcrossWorkspaces(terminalId)
    return hit && hit.node.kind === 'terminal' ? hit.node : null
  },
  // A built transcript (an Alma task, an OpenCode child) first; every real file through its parser.
  documentOf: async (file, kind) => (await harnessSubagents.documentOf(file)) ?? traces.documentOf(file, kind),
  fileOf: (node) => traces.watchSpec(node.id)?.file ?? null,
  subagentFile: (streamId) => subagentFileFor(streamId)
})

/** Codex's, Alma's and OpenCode's subagents (harness-subagents.ts). */
const harnessSubagents = new HarnessSubagents()

/** Which harness's reader a card's children come from, and what it reads them by. */
function subagentCardOf(id: string, node: TerminalNodeData): SweepCard | null {
  const harness = harnessFor(node.command)?.id
  if (harness === 'codex') {
    const rollout = validCodexSessionRef(node.codexSessionRef)
    return rollout ? { id, cwd: node.cwd, sessionId: rollout, harness: 'codex' } : null
  }
  if (harness === 'alma') return node.almaThreadId ? { id, cwd: node.cwd, sessionId: node.almaThreadId, harness: 'alma' } : null
  if (harness === 'opencode') return node.opencodeSessionId ? { id, cwd: node.cwd, sessionId: node.opencodeSessionId, harness: 'opencode' } : null
  return node.claudeSessionId ? { id, cwd: node.cwd, sessionId: node.claudeSessionId } : null
}

/** A subagent's transcript for its stream id, under its parent card's session (subagents.ts). */
function subagentFileFor(streamId: string): string | ChildStream | null {
  const sub = parseSubagentStreamId(streamId)
  if (sub === null) return null
  const node = store.nodeAcrossWorkspaces(sub.terminalId)?.node
  if (node?.kind !== 'terminal') return null
  const card = subagentCardOf(sub.terminalId, node)
  if (!card) return null
  if (card.harness && card.harness !== 'claude') return harnessSubagents.streamOf(card.harness, sub.agentId)
  return subagentFileOf(subagentSweep.transcriptFor(sub.terminalId) ?? locateClaudeSessionFile(node.cwd, card.sessionId), sub.agentId)
}

/**
 * WHERE A SOUS TITLE AND AN ACKNOWLEDGE-ON-VIEW GO NOW (one-stream T4).
 *
 * Until T4 the tracker wrote them back into ~/.cookrew/turns as two fields on
 * a stored record. That store is a reader now, so the two facts that are NOT
 * in the transcript take the route the design gives them: a mark, keyed by the
 * identity the stream assigns, through the one writer this design has. Wired
 * here rather than passed to the constructor because the tracker is composed
 * before the stream service is — and because a mark is a nicety: a tracker
 * that cannot write one must still take turns.
 */
turns.onMark = (terminalId, patch) => {
  const result = streamService.writeMark(terminalId, patch)
  if (!result.ok) console.error(`mark write for ${terminalId}: ${result.error ?? 'failed'}`)
  return result.ok
}

/** A prompt's pictures, for the prompt box and the CHAT/LOG views (prompt-image.ts). */
const promptImages = createPromptImageReader({
  chainFiles: async (terminalId) => (await streamService.chain(terminalId)).files.map((f) => f.file),
  attachmentsDir: defaultAttachmentsDir()
})

/** What the desktop's stream door reads through — the SAME service the HTTP
 *  routes use, and the same door/scrape provider the old routes use. */
const streamIpcDeps: StreamIpcDeps = {
  stream: streamService,
  turnHistory: (terminalId) => turnHistoryFor(terminalId)
}

/**
 * THE RECORD BEHIND A CARD comes from one of three places (transcript-source):
 * the harness's session file, the PTY scrape, or — for an imported card — the
 * DOOR the card is a line into. The five reads below are the only seam: the
 * renderer asks the same questions over the same IPC for every card, and the
 * rail, pager and idle preview are the same components. A remote card differs
 * from a preset card in where its record lives, and nowhere else.
 *
 * (The R30 crew lane once threaded a remote client through seven seams and a
 * second card type; the owner reverted it. This is one seam and no new card.)
 */
/**
 * The import gate's verbs, and the Bearers they hold. MAIN-ONLY BY
 * CONSTRUCTION: the gate sheet drives the ceremony over IPC by naming the
 * door, never by holding its credential, so a renderer bug cannot leak one.
 */
const serveGate = createServeGate({
  parse: (link) => parseServeAddress(link),
  reachable: (target) => reachable(target),
  accounts,
  signInWithKey: (at) => signInToDoor(at),
  wallet: () => deviceWallet(),
  buildX402Payment: (requirements) => buildX402Payment(requirements),
  // Card payments in flight, per account and door, on disk: a closed sheet or
  // a restart must not forget a Checkout page that can still take a card.
  pending: new PendingCheckouts()
})

/**
 * The port the two post-import calls are asked through. `accounts` is this
 * Mac's session on cookrew.dev; the key store is the door's own file.
 */
const doorPort: DoorBearerPort = {
  // An ordinary sign-in as the account — and, for the moment after a seat is
  // bought here, the Bearer the door admitted the purchase on (serve-gate.ts).
  admit: (target, team) => serveGate.admitCard(target, team),
  withKey: (target) => signInToDoor(target)
}

const doorTranscripts = new Map<string, Promise<DoorTranscript | null>>()

// A DIFFERENT PERSON AT THIS MAC finds none of the last one's door Bearers:
// not the gate's (serve-gate.ts), and not the ones the cached transcripts
// signed in with — a card on the canvas would otherwise go on reading its
// door as the person who left, for as long as that Bearer lived.
gateAccountChanged = () => {
  if (serveGate.accountChanged()) doorTranscripts.clear()
}

function doorTranscriptFor(terminalId: string): Promise<DoorTranscript | null> {
  const hit = store.nodeAcrossWorkspaces(terminalId)
  if (!hit || hit.node.kind !== 'terminal' || transcriptSourceFor(hit.node) !== 'door') {
    return Promise.resolve(null)
  }
  const existing = doorTranscripts.get(terminalId)
  if (existing) return existing
  const node = hit.node
  const facts = node.servedSession as NonNullable<TerminalNodeData['servedSession']>
  const name = doorNameOf(node)
  const made = (async (): Promise<DoorTranscript | null> => {
    // A relayed door is read at the relay's loopback end, exactly where the
    // card's own line goes; a dialled door at its address. Same sign-in
    // either way — the same key file and the same sub the line uses.
    const target = name
      ? { origin: `http://127.0.0.1:${(await relayProxy()).port}`, slug: name }
      : { origin: facts.origin, slug: facts.slug }
    return new DoorTranscript(target, { signIn: (at) => doorBearer(doorPort, at, name) })
  })().catch((error) => {
    console.error(`door transcript for ${terminalId}: ${String(error)}`)
    // NEVER the local file. A door card whose door cannot be reached is a
    // door card with a refusal to show, not a local card — so the answer is
    // a client that says 'not-serving' on every read, forgotten at once so
    // the next read tries the relay again.
    doorTranscripts.delete(terminalId)
    return new DoorTranscript(
      { origin: facts.origin, slug: facts.slug },
      {
        signIn: async () => {
          throw error instanceof Error ? error : new Error(String(error))
        }
      }
    )
  })
  doorTranscripts.set(terminalId, made)
  return made
}

/** Tell the door this card's session is over — as the same caller the card is. */
async function endSessionAtDoor(node: TerminalNodeData): Promise<void> {
  const facts = node.servedSession
  if (!facts) return
  try {
    const name = doorNameOf(node)
    const target = name
      ? { origin: `http://127.0.0.1:${(await relayProxy()).port}`, slug: name }
      : { origin: facts.origin, slug: facts.slug }
    const token = await doorBearer(doorPort, target, name)
    const res = await fetch(`${target.origin}/${target.slug}${SERVED_SESSION_END_PATH}`, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
      headers: { authorization: `Bearer ${token}` }
    })
    if (res.status !== 200 && res.status !== 404) {
      console.error(`ending the session behind ${node.name}: the door answered ${res.status}`)
    }
  } catch (error) {
    console.error(`ending the session behind ${node.name}: ${String(error)}`)
  }
}

/** Sync form, for the seams that must not await (pins, watch routing). The
 *  focused workspace is in memory and answers almost every call; the
 *  cross-workspace scan (which can read parked workspaces off disk) is only
 *  for a card that is not here. */
function isDoorCard(terminalId: string): boolean {
  const here = store.focusedState.nodes.find((node) => node.id === terminalId)
  const node = here ?? store.nodeAcrossWorkspaces(terminalId)?.node
  return node?.kind === 'terminal' && transcriptSourceFor(node) === 'door'
}

/** A local card's history; the first reads asked for together wait their turn (turn-history-asks.ts). */
const localHistoryOf = historyAsks(turns)

const turnHistoryFor = async (terminalId: string) => {
  const door = await doorTranscriptFor(terminalId)
  return door ? door.turns() : localHistoryOf(terminalId)
}


const traceIndexFor = async (
  terminalId: string,
  request: Parameters<TraceReader['index']>[1] = {}
) => {
  const door = await doorTranscriptFor(terminalId)
  return door ? door.traceIndex(request) : traces.index(terminalId, request)
}

const traceMarkersFor = async (terminalId: string) => {
  const door = await doorTranscriptFor(terminalId)
  return door ? door.traceMarkers() : traces.boundaryMarkers(terminalId)
}

/** Earlier lineage segments (pre-compact/pre-clear checkpoints). Local files
 *  only: a remote card's earlier session files exist at the author's app, and
 *  an empty listing is the honest answer — the ◆ markers themselves still
 *  render, they just do not open anything (parity contract §3). */
const lineageSegmentsFor = async (terminalId: string) =>
  isDoorCard(terminalId) ? [] : traces.lineageSegments(terminalId)

const tracePageFor = async (
  terminalId: string,
  request: Parameters<TraceReader['page']>[1] = {}
) => {
  const door = await doorTranscriptFor(terminalId)
  return door ? door.tracePage(request) : traces.page(terminalId, request)
}

const latestCheckpointFor = async (terminalId: string) => {
  const door = await doorTranscriptFor(terminalId)
  return door ? door.latest() : traces.latestCheckpoint(terminalId)
}


/** Version pins are caller-side annotations of a LOCAL session; a remote rail
 *  draws none (parity contract Q4: absent-and-not-rendering). */
const pinsFor = (terminalId: string) => (isDoorCard(terminalId) ? [] : pinStore.list(terminalId))

// Trace-perf T4: push a "your checkpoint changed" nudge to the renderer the
// instant a watched session file grows, so a card reflects a new turn without
// waiting for its poll. Refcounted per file; the renderer keeps a slow poll as
// the backstop for anything fs.watch coalesces or drops.
const latestWatch = new LatestFileWatcher({
  resolveFile: (terminalId) => {
    const sub = subagentFileFor(terminalId)
    if (sub !== null) return harnessSubagents.watchFileOf(typeof sub === 'string' ? sub : sub.file)
    return traces.watchSpec(terminalId)?.file ?? null
  },
  onChange: (terminalId) => mainWindow?.webContents.send('trace:latest-changed', terminalId)
})
// The same nudge for a record that lives at somebody else's app: while a
// remote card is subscribed, its door is asked on a short interval and the
// card is pushed when the answer changes (door-watch). Routed by source below.
const doorWatch = new DoorWatch({
  probe: async (terminalId) => {
    // Network traffic through the relay, unattended: not while nobody can
    // see the card. Null means "nothing new", and the poll simply resumes.
    if (!mainWindow || mainWindow.isDestroyed() || !mainWindow.isVisible() || mainWindow.isMinimized()) {
      return null
    }
    return (await doorTranscriptFor(terminalId))?.fingerprint() ?? null
  },
  onChange: (terminalId) => mainWindow?.webContents.send('trace:latest-changed', terminalId)
})

/** Resolve Herdr's sanitized pane label back to the persisted terminal id. */
function terminalIdForSessionName(sessionName: string): string | null {
  return (
    store.terminalsAcross().find((terminal) => sessionNameFor(terminal.id) === sessionName)?.id ??
    null
  )
}

/**
 * Herdr owns the long-lived agent process. The local PTY mirror is loaded only
 * for a zoomed transcript, then retained without a viewer only during work.
 */
const lazyTerminals = new LazyTerminalAttachments({
  attach: (terminalId) => ensureTerminalMirror(terminalId),
  detach: (terminalId) => detachTerminalMirror(terminalId),
  // Only a resident mirror can be kept alive — trim() is reached for every
  // terminal at boot and on every status event, and a linger armed for a
  // terminal with no mirror would defer its watch/tracker release for nothing.
  resident: (terminalId) => ptys.isLive(terminalId),
  isWorking: (terminalId) =>
    agentStatus(sessionNameFor(terminalId)) === 'working' || turns.inTurn(terminalId),
  watchWorking: (terminalId) => {
    if (watchSessionTurns(terminalId, { deferInitial: true })) sessionSync.release(terminalId)
  }
})

/**
 * The backend's word on a mirrorless terminal, in the card's own vocabulary.
 *
 * 'idle' and 'done' map to null rather than to 'idle': a card with no mirror
 * has nothing to say about a resting agent that its checkpoint preview does
 * not say better, and claiming READY is what this whole path exists to stop.
 * Only the two states a person needs to SEE from across the canvas are
 * published — the same mapping the board plane already makes.
 */
const backendPhaseOf = (status: HerdrStatus): TurnPhase | null =>
  status === 'working' ? 'thinking' : status === 'blocked' ? 'waiting' : null

/** The pane's rows as they stand, for a menu a mirror cannot show (none attached, or taller than its viewport). */
const paneRows = async (terminalId: string): Promise<string | null> => {
  const mux = multiplexer()
  const name = sessionNameFor(terminalId)
  if (mux instanceof HerdrHostMultiplexer) return mux.captureRowsAsync(name)
  return mux?.capture(name) ?? null
}

/** The pane as it stands: its mirror, every byte received parsed, else what the multiplexer reads. */
const paneNow = async (terminalId: string): Promise<string | null> => (await ptys.get(terminalId)?.settledViewport()) ?? paneRows(terminalId)

/** A Stop, checked (stop-turn.ts): from the app's own feed, a phone's, a room's, another machine's or a watch's. */
const stopTurn = createTurnStopper({
  running: (id) => {
    const phase = turns.phaseOf(id) ?? turns.backendPhaseFor(id)
    return phase === undefined ? null : phase === 'thinking' || phase === 'waiting'
  },
  // Running with no mirror (after a restart) it gets one, as an answer to its menu does; asleep it stays asleep.
  ready: async (id) => ptys.get(id) !== undefined || (turns.runningWithoutMirror().includes(id) && (await wakeAgent(id)) !== undefined),
  screen: paneNow,
  press: async (id) => {
    const session = ptys.get(id)
    return session !== undefined && (await ownerSubmit(session, '\u001b', { keyboard: true })).ok
  },
  turns: (id) => turns.history(id),
  readNow: (id) => sessionSync.readNow(id),
  turnBegan: (id) => turns.turnBegan(id)
})

/** Rows a permission box may run to on a narrow pane: a long command, wrapped at a phone's 43 columns. */
const BOX_HISTORY_ROWS = 600

/** Further back than paneRows, where a box taller than the screen keeps its top. */
const paneHistory = async (terminalId: string): Promise<string | null> => {
  const mux = multiplexer()
  return mux instanceof HerdrHostMultiplexer ? mux.captureRowsAsync(sessionNameFor(terminalId), BOX_HISTORY_ROWS) : null
}
turns.paneHistory = paneHistory

/** A menu read off a pane, its box whole if the box outgrew those rows. */
const withPaneBox = async (terminalId: string, choice: WaitChoice | null): Promise<WaitChoice | null> => {
  if (!choice?.about?.partial) return choice
  const history = await paneHistory(terminalId)
  return history === null ? choice : wholeBrief(choice, aboutOfScreen(history))
}

/** The latest read of each pane's menu: the gate's reads overlap, and a slow one must not land over a newer. */
const menuReads = new Map<string, number>()

/** The menu a pane shows, for a card with no mirror to read it from. */
const readPaneMenu = async (terminalId: string, rows?: string): Promise<void> => {
  const mine = (menuReads.get(terminalId) ?? 0) + 1
  menuReads.set(terminalId, mine)
  const screen = rows ?? await paneRows(terminalId)
  if (screen === null) return
  const choice = await withPaneBox(terminalId, uiCommandOpen(screen) ? null : waitChoiceOfScreen(screen))
  if (menuReads.get(terminalId) === mine) turns.observeBackendChoice(terminalId, choice)
}

// herdr's word reaches the tracker through the pane: a slash command's own
// UI (the /model picker) is not a turn, whatever herdr's screen guess says.
const herdrPhases = createBackendPhaseGate({
  read: async (terminalId) => {
    const mux = multiplexer()
    const name = sessionNameFor(terminalId)
    if (mux instanceof HerdrHostMultiplexer) return mux.captureAsync(name)
    return mux?.capture(name) ?? null
  },
  readRows: paneRows,
  current: (terminalId) => {
    const status = agentStatus(sessionNameFor(terminalId))
    return status ? backendPhaseOf(status) : null
  },
  apply: (terminalId, phase, agent) => turns.observeBackendPhase(terminalId, phase, agent),
  menu: readPaneMenu,
  turnOpen: (terminalId) => turns.turnOpen(terminalId),
  resting: (terminalId) => {
    const status = agentStatus(sessionNameFor(terminalId))
    return status === 'idle' || status === 'done'
  }
})

statusFeed()?.on('status', ({ sessionName, status }: StatusObservation) => {
  const terminalId = terminalIdForSessionName(sessionName)
  if (!terminalId) return
  idleSleep.touch(terminalId, Date.now())
  lazyTerminals.observeStatus(terminalId, status)
  herdrPhases.observe(terminalId, backendPhaseOf(status), isAgentTerminal(terminalId))
  // herdr's word IS the board's phase for this pane: fold it in at once.
  void boardProbe.invalidate(terminalId)
})
// herdr withdrawing a state is a change too: the pane is pixels-only again,
// and without this it would wait for the fallback pass at whatever rung.
statusFeed()?.on('retracted', ({ sessionName }: StatusRetraction) => {
  const terminalId = terminalIdForSessionName(sessionName)
  if (terminalId) void boardProbe.invalidate(terminalId)
})

/**
 * Re-ask herdr about every terminal, INCLUDING the ones it has nothing to
 * say about.
 *
 * The status feed announces states; a state herdr no longer stands behind
 * reaches nobody here as an event — herdr not answering (the feed clears its
 * map and emits nothing), a retraction to `unknown`, and a pane that simply
 * went away. A phase learned once and never retracted is the stuck `working`
 * that herdr-agent-status was hardened against, and here it would outlive the
 * terminal: a ghost board row, a drain that never reaches zero. agentStatus
 * answers null for all three, so passing that null through is the whole
 * retraction channel.
 */
function syncBackendPhases(): void {
  for (const terminal of store.terminalsAcross()) {
    const status = agentStatus(sessionNameFor(terminal.id))
    if (status) lazyTerminals.observeStatus(terminal.id, status)
    herdrPhases.observe(
      terminal.id,
      status ? backendPhaseOf(status) : null,
      terminal.command.trim().length > 0
    )
  }
}

/**
 * "An agent waits on you", once per wait, in the agent's own workspace
 * (waiting-latch.ts). The HITL bar reads its agents from the crew, not from
 * this row: it is for the Activity log and the notifications.
 */
const waits = createWaitingLatch()
function noteWaiting(terminalId: string, phase: TurnPhase, waitSeq?: number): AgentMoment | null {
  if (!waits.observe(terminalId, phase, waitSeq)) return null
  const at = agentMoment(terminalId, 'waiting')
  if (!at) return null
  try {
    store.withOpContext({ actor: (store.nodeAcrossWorkspaces(terminalId)?.node as TerminalNodeData).orch ? 'orch' : 'agent' }, () =>
      store.recordEventIn(at.workspaceId, 'agent.waiting', terminalId, at.name)
    )
  } catch (error) {
    console.error('agent.waiting could not be recorded:', error)
  }
  return at
}

/** An agent card's moment, named and placed; null for a shell, or a card no longer on any canvas. */
function agentMoment(terminalId: string, kind: AgentMoment['kind']): AgentMoment | null {
  const hit = store.nodeAcrossWorkspaces(terminalId)
  if (!hit || hit.node.kind !== 'terminal' || !isAgentTerminal(terminalId)) return null
  const workspaceName = store.list().workspaces.find((w) => w.id === hit.workspaceId)?.name ?? hit.workspaceId
  return { kind, agentId: terminalId, name: hit.node.name, workspaceId: hit.workspaceId, workspaceName }
}

/**
 * The owner's notifications, from the same activity every agent passes through
 * (hitl-moments.ts): a wait said, a reply landed unread, a wait answered or a
 * reply read. Nothing here may throw into the tracker's emit.
 */
const moments = createMomentTracker()
function noteMoments(activity: Pick<TerminalActivity, 'terminalId' | 'phase' | 'waitSeq' | 'reply' | 'waitChoice'>): void {
  try {
    const waiting = noteWaiting(activity.terminalId, activity.phase, activity.waitSeq)
    if (waiting) tellOwner(waiting, activity.waitChoice?.question)
    const moment = moments.observe(activity.terminalId, activity.phase)
    if (moment === 'settled') settleAgentNotes(activity.terminalId)
    if (moment === 'reply') {
      const reply = agentMoment(activity.terminalId, 'reply')
      if (reply) tellOwner(reply, activity.reply)
    }
  } catch (error) {
    console.error('A notification moment failed:', error)
  }
}

/** Does this terminal run an agent, or is it a bare shell? */
function isAgentTerminal(terminalId: string): boolean {
  const hit = store.nodeAcrossWorkspaces(terminalId)
  return hit?.node.kind === 'terminal' && (hit.node as TerminalNodeData).command.trim().length > 0
}

// The feed may have seeded its cache before this listener was installed.
// This is also where a COLD canvas learns what its agents are doing: nothing
// is attached yet, so without it every card paints READY until someone zooms
// one open.
syncBackendPhases()
// Observability: the store's op choke-point feeds the durable event log;
// the log's live stream broadcasts to the renderer (mobile gets the same
// stream over the /api/events SSE, subscribed in mobile-api).
store.on('op', (e) => events.append(e))
// What enters the capsule, as a system notification (notifier.ts): an agent waiting, an unread
// reply, an artifact an agent made or changed. Silent: the chime rings.
let notifyOn: boolean | null = null
const notifyEnabled = (): boolean => (notifyOn ??= readNotifyPref(app.getPath('userData')))
/**
 * A click opens what a press on its row in the capsule does (native/app/note_open.go);
 * one answered since only brings the window up.
 */
function openFromNote(note: ShownNote): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const target = notifier.target(note.key)
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
  if (target) mainWindow.webContents.send('hitl:open', target)
  notifier.clear()
}
/**
 * THE SYSTEM SETTINGS GUIDE (settings-guide.ts): the exact page for every
 * switch macOS keeps from the app, opened through the app.
 */
const settingsGuide = { open: (pane: GuidePane): Promise<void> => openSettingsPage(pane, (url) => shell.openExternal(url)) }
/** macOS turned a notification away (switched off, or never allowed): the page to allow it, once a launch. */
let notifyGuided = false
function guideNotifications(): void {
  if (notifyGuided || process.platform !== 'darwin') return
  notifyGuided = true
  void settingsGuide.open('notifications')
}
const notifier = createNotifier({
  show: (note) => {
    const shown = new Notification({ title: note.title, body: note.body, silent: true })
    shown.on('click', () => openFromNote(note))
    // Electron 42 speaks to macOS through UNNotification: refused, the owner is shown where to allow it.
    shown.on('failed', (_e, why) => {
      console.error('A notification was refused:', why)
      guideNotifications()
    })
    shown.show()
    return shown
  },
  enabled: () => notifyEnabled() && Notification.isSupported(),
  served: (workspaceId) => isServedWorkspace(workspaceId)
})

/**
 * THE ACCOUNT'S PHONES (phone-push.ts): the same moments (an artifact's too, owner 2026-11-29), encrypted here
 * and forwarded by the registry. The owner ruled (11-16) the phone buzzes even
 * while the desk is in use. A desktop signed out of an account has no phone to tell.
 */
const phonePush = createPhonePush({
  subscriptions: async () => {
    const answer = await accounts.authedResponse('/v2/me/push/subscriptions')
    if (!answer.ok) return { ok: false }
    if (answer.response.status === 404) return { ok: false, off: true }
    if (!answer.response.ok) return { ok: false }
    const list = (await answer.response.json()) as unknown
    return { ok: true, list: Array.isArray(list) ? list.filter(isPushKeys) : [] }
  },
  send: async (request) => {
    const answer = await accounts.authedResponse('/v2/me/push/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request)
    })
    if (!answer.ok) return 'failed'
    if (answer.response.status === 410) return 'gone'
    return answer.response.ok ? 'sent' : 'failed'
  },
  now: Date.now
})
function isPushKeys(value: unknown): value is PushSubscriptionKeys {
  const v = value as Partial<PushSubscriptionKeys> | null
  return typeof v?.id === 'string' && typeof v.p256dh === 'string' && typeof v.auth === 'string'
}
/** The account's browsers (console), told as this desktop is: the capsule's entries, each once (notifier.ts). */
const phoneNotifier = createNotifier({
  show: (note) => {
    const machineId = accounts.account()?.deviceId
    if (machineId) {
      void phonePush.send(
        { v: 1, title: note.title, body: note.body, tag: note.key, machineId, workspaceId: note.workspaceId, agentId: note.agentId, ...(note.itemId ? { itemId: note.itemId } : {}) },
        note.urgent ? 'high' : 'normal'
      )
    }
    // A push cannot be taken back from a phone; its tag replaces it there.
    return { close: () => undefined }
  },
  enabled: () => accounts.account() !== null,
  served: (workspaceId) => isServedWorkspace(workspaceId)
})
/** A first launch settles before the notifications page is put in front of it. */
const NOTIFY_GUIDE_DELAY_MS = 4000
/** How long after the window takes focus its notifications stand, so the click that brought it is heard. */
const NOTE_CLICK_GRACE_MS = 1000
/** The phone app's own line (note-line.ts): every moment as it is, unfolded; the phone groups them itself. */
const noteLine: NoteLine = createNoteLine({ served: (workspaceId) => isServedWorkspace(workspaceId), now: Date.now })
/** One moment to every surface that tells the owner: this desktop, and the account's phones. */
function tellOwner(moment: MomentNote, words?: string | null): void {
  notifier.notify(moment)
  noteLine.tell(moment, words)
  phoneNotifier.notify(moment)
}
/**
 * THE NOTIFICATIONS COME DOWN WITH THE BAR'S FACES (owner, 2026-12-05: "sync with the notifications"; design
 * docs/hitl-clear-2026-12-05). A wait answered or dismissed, a reply read, an artifact looked at,
 * changed by the owner, put off or gone: its notification here comes down, and the phones' come
 * down with the next push (a push cannot be taken back from a phone; phone-push.ts · clear) or when
 * the console is opened there.
 */
function settleAgentNotes(agentId: string): void {
  notifier.settle(agentId)
  phoneNotifier.settle(agentId)
  phonePush.cleared(`agent:${agentId}`)
  noteLine.settle(`agent:${agentId}`)
}
function settleItemNotes(itemId: string): void {
  notifier.settleItem(itemId)
  phoneNotifier.settleItem(itemId)
  phonePush.cleared(`item:${itemId}`)
  noteLine.settle(`item:${itemId}`)
}
/**
 * BROWSERS HANDED TO THE PERSON (browser-handoff.ts): told on every screen as an
 * urgent artifact moment (the push opens the card, on a phone at its size), on
 * the HITL bar of every owner device, and down once handed back. A card handed
 * back done gives its sign-ins to the owner's other cards and Macs.
 */
const handoffBus = new EventEmitter()
const handoffWorkspaceName = (id: string): string => store.list().workspaces.find((w) => w.id === id)?.name ?? id
const handoffEvents = createHandoffEvents({ log: events, workspaceName: handoffWorkspaceName })
handoffEvents.recoverBrowser()
/**
 * GUIDES (guide-book.ts): a walk-through an agent raises into the person's HITL box —
 * one step at a time, the agent's cursor on the control (owner 12-08, the Kumomado
 * landing's acceptance piece). The agent hears "X needs you" like any wait; the person
 * walks it in the bar, on the Mac or the phone.
 */
const guideBus = new EventEmitter()
const guideBook = createGuideBook({
  newId: () => randomUUID(),
  changed: () => {
    guideBus.emit('change')
    if (guideBook.list().length > 0) {
      const g = guideBook.list()[0]
      tellOwner({ kind: 'waiting', agentId: g.agentId, name: g.agentName, workspaceId: g.workspaceId,
        workspaceName: store.list().workspaces.find((w) => w.id === g.workspaceId)?.name ?? g.workspaceId })
    }
  }
})
/** Artifacts with versions and feedback, handed to the person by agents (artifact-tools.ts, `cookrew mcp`). */
const artifactBook = createArtifactBook({ dir: path.join(cookrewHome(), 'artifacts'), fileStore: fileStoreDir() })
let artifactMachine: string | null = null
/** Artifacts handed to the person (artifact-handoffs.ts): kept on disk, in the same HITL list as browser handoffs. */
const artifactHandoffs = createArtifactHandoffs({
  file: path.join(cookrewHome(), 'artifacts', 'handoffs.json'),
  opened: (handoff) => {
    handoffEvents.opened(handoff)
    handoffBus.emit('change')
    if (!forOwner(handoff)) return
    tellOwner({
      kind: 'artifact', itemId: handoff.cardId, itemKind: 'browser', made: false, title: handoff.cardName,
      workspaceId: handoff.workspaceId,
      workspaceName: handoffWorkspaceName(handoff.workspaceId),
      asks: { agent: handoff.agentName, reason: handoff.reason }
    })
  },
  closed: (handoff) => {
    handoffEvents.artifactClosed(handoff)
    handoffBus.emit('change')
    settleItemNotes(handoff.cardId)
  }
})
/** Every card handed to the person, browser and artifact: the HITL box's "needs you", and what the updater waits on. */
/** An artifact handed to a room member by name is theirs to answer (room/room-artifacts.ts), not the owner's. */
const forOwner = (h: { readonly to?: string }): boolean => h.to === undefined || h.to === accounts.account()?.username
const handedOver = (): BrowserHandoff[] => [...browserHandoffs.open(), ...artifactHandoffs.listed().filter(forOwner)]
const handBack = (cardId: string, outcome: 'done' | 'declined', by: string): boolean =>
  browserHandoffs.finish(cardId, outcome, by) || artifactHandoffs.finish(cardId, outcome, by)
const artifactHost = createArtifactHost({
  store,
  book: artifactBook,
  handoffs: artifactHandoffs,
  withCreator: (node) => withCreator(node),
  person: () => accounts.account()?.username ?? 'owner',
  machine: () => (artifactMachine ??= localDeviceName()),
  // A room's members, by user id, on a sandbox that holds one (room/room-members.ts); none elsewhere.
  recipients: async () => {
    const door = sandboxRoom()
    return door ? (await door.service.members.members()).map((one) => one.username) : null
  },
  harnessOf: (command) => harnessFor(command)?.id ?? null
})
/** The person's side of an artifact: its versions and threads in the full view, and "Ask to read" (artifact-desk.ts). */
const artifactDesk = createArtifactDesk({
  book: artifactBook,
  handoffs: artifactHandoffs,
  person: () => accounts.account()?.username ?? 'owner',
  showVersion: (record, n) => {
    const version = record.versions[n - 1]
    const file = artifactBook.versionPath(record.meta.id, n)
    if (!version || !file) return
    const person = accounts.account()?.username ?? 'owner'
    artifactHost.show({ id: '', name: person, workspaceId: record.meta.workspaceId, workspaceName: '', harness: null }, record, version, file)
  },
  tellAgent: async (agentId, text) => {
    const answer = await dispatchService.dispatch(agentId, { text, queue: true })
    return answer.status < 300
  },
  agentNamed: (workspaceId, name) => {
    const named = store.workspaceState(workspaceId).nodes.filter((n) => n.kind === 'terminal' && n.name === name)
    return named.length === 1 ? named[0].id : null
  }
})
/**
 * THIS PERSON'S MCP ENDPOINT FOR OUTSIDE HARNESSES (artifact-mcp-remote.ts, B7): reached through the registry's
 * edge and the relay at POST /api/mcp, its token checked here against the registry's key.
 */
let remoteMcpKey: { jwk: Record<string, unknown>; at: number } | null = null
/** When the registry last failed to give its key: asked again only a minute after (this listens on every interface). */
let remoteMcpKeyFailedAt = Number.NEGATIVE_INFINITY
async function registrySigned(token: string): Promise<boolean> {
  const fresh = async (): Promise<Record<string, unknown> | null> => {
    if (Date.now() - remoteMcpKeyFailedAt < 60_000) return null
    const jwk = await registryKeyOverHttp(registryOrigin()).fetch().catch(() => null)
    if (jwk !== null) remoteMcpKey = { jwk, at: Date.now() }
    else remoteMcpKeyFailedAt = Date.now()
    return jwk
  }
  const held = remoteMcpKey !== null && Date.now() - remoteMcpKey.at < REGISTRY_KEY_TTL_MS ? remoteMcpKey.jwk : await fresh()
  if (held === null) return false
  if (registrySignatureHolds(token, held)) return true
  // A key the registry rotated: asked again, at most once a minute.
  if (remoteMcpKey !== null && Date.now() - remoteMcpKey.at < 60_000) return false
  const again = await fresh()
  return again !== null && registrySignatureHolds(token, again)
}
const remoteMcpDeps: RemoteMcpDeps = {
  host: artifactHost,
  person: () => accounts.account()?.username ?? null,
  resource: (handle) => mcpResourceFor(registryOrigin(), handle),
  signed: registrySigned,
  readFile: (file) => readFileSync(file),
  quota: createRemoteQuota(),
  workspaceFor: createConnectionWorkspaces({
    file: path.join(cookrewHome(), 'artifacts', 'remote-connections.json'),
    find: (id) => {
      const meta = store.list().workspaces.find((w) => w.id === id)
      return meta ? { id: meta.id, name: meta.name } : null
    },
    handoffs: () => {
      const held = store.metaByName('Handoffs')
      if (held) return { id: held.id, name: held.name }
      const dir = path.join(cookrewHome(), 'handoffs')
      mkdirSync(dir, { recursive: true })
      const made = store.createWorkspace('Handoffs', dir, '📥')
      return { id: made.id, name: made.name }
    }
  })
}
/** One look per card handed back, for its agent's answer and for sharing its sign-ins (handback-signin.ts). */
const handbackLooks = new Map<string, Promise<HandbackSignin | null>>()
function handbackSignin(cardId: string): Promise<HandbackSignin | null> {
  const running = handbackLooks.get(cardId)
  if (running) return running
  const addressOf = (card: string): string | null => {
    const node = activeBrowserNode(card)
    return node ? activeBrowserTab(node).url : null
  }
  const look = checkHandback({ view: (card) => nativePages.loadedPage(card), chrome: (card) => browserManager.get(card), addressOf }, cardId)
    .then((signin) => {
      const url = addressOf(cardId)
      if (signin && url !== null) nativePages.stayInView(cardId, url, signin.reached !== 'reached')
      return signin
    })
    .finally(() => handbackLooks.delete(cardId))
  handbackLooks.set(cardId, look)
  return look
}
const browserHandoffs = createHandoffBook({
  newId: () => randomUUID(),
  opened: (handoff) => {
    handoffEvents.opened(handoff)
    handoffBus.emit('change')
    tellOwner({
      kind: 'artifact', itemId: handoff.cardId, itemKind: 'browser', made: false, title: handoff.cardName,
      workspaceId: handoff.workspaceId,
      workspaceName: handoffWorkspaceName(handoff.workspaceId),
      asks: { agent: handoff.agentName, reason: handoff.reason }
    })
  },
  closed: ({ handoff, outcome, by }) => {
    handoffEvents.browserClosed(handoff, outcome, by)
    handoffBus.emit('change')
    settleItemNotes(handoff.cardId)
    if (outcome !== 'done') return
    void handbackSignin(handoff.cardId)
      // A Chrome the site turned away holds a signed-out visit's cookies: nothing to share.
      .then((signin) => (signin?.reached === 'missing' ? { given: 0, reached: 0 } : signinShare.spreadFrom(handoff.cardId)))
      .then(({ given, reached }) => {
        if (given > 0) console.error(`[cookrew] handoff: ${handoff.cardName} handed back; ${reached} other cards took its sign-ins`)
        scheduleJarSync(2_000)
      })
      .catch((error) => console.error('[cookrew] handoff: sign-ins not shared:', error))
  }
})
// The owner's own window reads the list as the stream's devices do (mobile-api.ts · send("handoffs")).
handoffBus.on('change', () => {
  if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('browser:handoffs', handedOver())
})
const OWN_CHANGES: ReadonlySet<string> = new Set(['note.created', 'note.updated', 'browser.created', 'browser.navigated'])
function settleByOwner(e: { type: string; entityId: string; actor: string; timestamp: number; details?: string }): void {
  if (e.actor === 'user' && OWN_CHANGES.has(e.type)) return settleItemNotes(e.entityId)
  const mark = markOfRow(e)
  if (!mark) return
  if (mark.what === 'item') settleItemNotes(mark.id)
  else settleAgentNotes(mark.id)
}
/** The HITL book's machine half (hitl-marks.ts): one starting point, and the owner's marks as log rows. */
const hitlCutoff = createHitlCutoff({ file: path.join(cookrewHome(), 'hitl-book.json'), query: (q) => events.query(q) })
function hitlPlace(id: string): { name: string; workspaceId: string; workspaceName: string } | null {
  const hit = store.nodeAcrossWorkspaces(id)
  if (!hit) return null
  const workspaceName = store.list().workspaces.find((w) => w.id === hit.workspaceId)?.name ?? hit.workspaceId
  return { name: hit.node.name, workspaceId: hit.workspaceId, workspaceName }
}
const hitlApi = {
  cutoff: hitlCutoff,
  book: () => readHitlBook({ cutoff: hitlCutoff, query: (q) => events.query(q), now: Date.now }),
  mark: (marks: HitlMark[]): number => recordHitlMarks(marks, { place: hitlPlace, append: (e) => events.append(e), now: Date.now })
}
events.on('event', (e) => mainWindow?.webContents.send('event:new', e))
// The log's own rows are what the bar's ARTIFACTS group is folded from: the same rows are told.
events.on('event', (e) => {
  try {
    const gone = artifactEndOf(e)
    if (gone && 'item' in gone) {
      if (e.type === 'browser.closed') {
        browserHandoffs.cardGone(gone.item)
        artifactHandoffs.cardGone(gone.item)
      }
      settleItemNotes(gone.item)
    }
    if (gone && 'workspace' in gone) {
      for (const handoff of handedOver().filter((h) => h.workspaceId === gone.workspace)) {
        browserHandoffs.cardGone(handoff.cardId)
        artifactHandoffs.cardGone(handoff.cardId)
      }
      notifier.settleWorkspace(gone.workspace)
      phoneNotifier.settleWorkspace(gone.workspace)
      noteLine.settleWorkspace(gone.workspace)
    }
    settleByOwner(e)
    if (e.type === 'terminal.dismissed' || e.type === 'terminal.killed') noteLine.settle(`agent:${e.entityId}`)
    const made = artifactMomentOf(e)
    if (made) tellOwner(made)
  } catch (error) {
    console.error('An artifact notification failed:', error)
  }
})
cableSignals.on((signal) => mainWindow?.webContents.send('cable:signal', signal))
let mainWindow: BrowserWindow | null = null

/**
 * DEEP LINKS — `cookrew://import/@handle/team` and its kin (deep-link.ts).
 *
 * A link can arrive before the window exists (the app was launched BY it),
 * so it is queued until the renderer has loaded and delivered on
 * `app:deep-link` as the PARSED object; a link that does not parse goes
 * nowhere. Main never acts on a link itself — the renderer opens the same
 * sheet a person would, and the sheet still asks before anything is placed.
 */
const deepLinks = createDeepLinkQueue((link) => {
  if (mainWindow && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send(DEEP_LINK_CHANNEL, link)
  }
})

function acceptDeepLink(raw: string): void {
  // A PROVIDER'S WAY BACK STOPS HERE. It carries a handoff, so it never joins
  // the queue to the renderer; `accounts` drops it unless it started this trip.
  if (accounts.oauthReturn(raw)) return
  const link = parseDeepLink(raw)
  if (link === null) {
    // The link itself is not logged: it is whatever a stranger's page put in
    // an href, and a log line is not the place to reproduce it.
    console.error('deep link refused: not a shape this app acts on')
    return
  }
  deepLinks.push(link)
}

/** A link's arrival is the person asking for this window. */
function focusMainWindow(): void {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.focus()
}

/**
 * Claim the `cookrew://` scheme. A packaged app registers its own bundle; in
 * development the running Electron binary has to be told which script it
 * launches with, or the OS would open a bare Electron shell on the link
 * (the form Electron's own docs prescribe).
 *
 * ON macOS THAT FORM IS NOT ENOUGH. The OS binds a scheme to a bundle id and
 * ignores the arguments, and every project's node_modules Electron.app shares
 * the id com.github.Electron — so the link can open another project's copy,
 * bare, with the Electron welcome page (seen 2026-10-04). The claim is still
 * made, because it is right whenever this repository's copy is the only one
 * registered; scripts/dev-deeplink-doctor.mjs lists the others and unregisters
 * them. A packaged build has its own id and none of this applies.
 */
function registerDeepLinkScheme(): void {
  const claimed = app.isPackaged
    ? app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME)
    : process.argv.length >= 2 &&
      app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, process.execPath, [
        path.resolve(process.argv[1])
      ])
  if (!claimed) console.error(`could not register ${DEEP_LINK_SCHEME}:// with the OS`)
}

// Installed the moment the store and the log exist, and before any boot path
// can start a background promise. Node ≥15 makes an unhandled rejection fatal,
// and this process holds every agent's PTY — so a stray promise nobody awaited
// takes the fleet with it. That is not hypothetical: it is how the app died
// silently mid-instantiate in August (post-mortem, archive/wave-c-20260816).
// Rejections are logged and SURVIVED; a genuine uncaught exception still
// exits, but flushes the durable witnesses on the way out.
const faultGuards = installProcessGuards({
  append: (event) => events.append(event),
  // The report on disk, for the person to send or not (crash-report.ts; the MyGo app asks).
  crash: (kind, value) => void captureCrash(kind, value),
  workspace: () => {
    const meta = store.activeMeta()
    return { id: meta.id, name: meta.name }
  },
  // The three things this process is the ONLY witness to. Synchronous by
  // necessity — there is no awaiting anything on the way out of a fatal.
  flush: () => {
    store.flush()
    events.flush()
    turns.flushHistories()
  },
  // app.exit, not app.quit: the state is already suspect, so this must not
  // depend on the before-quit drain running to completion. The flush above is
  // what makes that safe.
  exit: (code) => app.exit(code)
})

/**
 * Persisted commands from before a preset default changed, upgraded on
 * spawn (e.g. terminals saved as plain `claude` predate bypass-by-default).
 * Custom commands (recruit --command ...) never match and pass through.
 */
const LEGACY_COMMANDS: Record<string, string> = {
  claude: 'claude --permission-mode bypassPermissions'
}

/**
 * Record a spawn in the durable agent registry (~/.cookrew/agents.json) and
 * arm exit-deactivation. Detaches (workspace switch, app quit) are NOT exits:
 * the tmux session keeps running, so wasDisposed exits leave the entry active.
 */
/** The node's harness session reference (claude/codex/opencode), or null. */
function nodeSessionRef(node: TerminalNodeData): string | null {
  const harness = harnessFor(node.command)
  if (!harness) return null
  const ref = node[harness.sessionField]
  return typeof ref === 'string' ? ref : null
}

/**
 * Start the boot clock for a spawn that makes a session.
 *
 * Only a COLD spawn is a sample. A pane that is already there is being
 * REATTACHED — the agent inside it booted minutes or days ago, and timing the
 * handover would report a multiplexer's attach cost as an agent's boot cost.
 * Those emit nothing at all. Which of the two this is, the backend finds out
 * itself as it brings the session up beside the main thread, and spawnTracked
 * passes its word on (PtySession.whenPaneKnown → boots.paneFound). Asking here
 * as well was one `pane list` child on the main thread before every boot and
 * wake: 132 and 135 ms held on 0.8.313.
 *
 * Only where the metric is possible: no status feed (tmux, direct) means no
 * ready signal, so there is nothing to sample.
 *
 * A HUSK — a labelled pane whose agent died with the herdr server — reads as
 * existing and is therefore never timed, even though ensureSession is about to
 * boot a real agent into it. That under-reports; it does not fabricate, which
 * is the direction this metric is allowed to be wrong in.
 */
function beginBootTiming(terminalId: string): boolean {
  if (statusFeed() === null) return false
  boots.spawned(sessionNameFor(terminalId), terminalId)
  return true
}

/** Terminals whose close is under way, for the whole removal: see spawnTracked. */
const closingTerminals = new Set<string>()

/** A card as the registry records it. */
function registryInput(terminalId: string): AgentRegistryUpsert | null {
  const hit = store.nodeAcrossWorkspaces(terminalId)
  if (!hit || hit.node.kind !== 'terminal') return null
  const meta = store.list().workspaces.find((w) => w.id === hit.workspaceId)
  return {
    id: hit.node.id,
    name: hit.node.name,
    preset: hit.node.preset,
    command: hit.node.command,
    role: hit.node.role,
    cwd: hit.node.cwd,
    workspaceId: hit.workspaceId,
    workspaceName: meta?.name ?? hit.workspaceId,
    orch: hit.node.orch,
    sessionRef: nodeSessionRef(hit.node as TerminalNodeData)
  }
}

/** What the pane's boot script will export, so a check here is a check there. */
const paneSearchPath = (): string => `${ptys.runtimeDir}${path.delimiter}${panePath()}`

/** The multiplexer's strict word on one pane: null when it could not say. */
function panePresence(id: string): boolean | null {
  const mux = multiplexer()
  const name = sessionNameFor(id)
  if (!mux) return false
  return mux.sessionPresence ? mux.sessionPresence(name) : mux.sessionExists(name)
}

/** Every live session now, or a rejection when the backend cannot be read. */
async function liveNow(): Promise<ReadonlySet<string>> {
  const mux = multiplexer()
  if (!mux) return new Set()
  return mux.liveSessions ? mux.liveSessions() : new Set(mux.listSessions())
}

type LaunchSubject = { id: string; command: string; cwd: string; claudeSessionId?: string | null }

const harnessInstallLine = (word: string): string | null => HARNESS_FACTS.find((harness) => harness.bin === word)?.installLine ?? null

/** What would stop this card booting, whatever runs now. Never a served one: its sandbox is its own. */
function bootBlockOf(t: LaunchSubject): LaunchFailure | null {
  const home = store.ownerOf(t.id)
  if (home !== undefined && isServedWorkspace(home)) return null
  // spawnTracked moves a card to where its claude session lives first, so the check looks there too.
  return launchBlock({
    cwd: bootCwdOf(t),
    command: t.command,
    path: paneSearchPath(),
    // The direct backend boots through a login shell, whose PATH this cannot see.
    checkCommand: multiplexer()?.capabilities.persistsAcrossRestart === true,
    installLine: harnessInstallLine
  })
}

/** Where the card boots: spawnTracked moves a card to where its claude session lives first. */
function bootCwdOf(t: LaunchSubject): string {
  const repaired = harnessHas('sessionCwdRepair', t.command) && t.claudeSessionId ? claudeCwdRepair({ cwd: t.cwd, sessionId: t.claudeSessionId }) : null
  return repaired ?? t.cwd
}

/**
 * What stops a NEW pane for this card. The Claude folder check rides here, not in
 * bootBlockOf: a running card asked to relaunch (model pick, restore, cut) is no
 * card Claude asks about; it answered long ago, maybe in a session nobody saved.
 */
function spawnBlockOf(t: LaunchSubject): LaunchFailure | null {
  return bootBlockOf(t) ?? claudeFolderBlock(t, bootCwdOf(t))
}

/** The owner's Claude: its trust, consent and wizard, answered once per process (claude-card-prep.ts). */
let claudePrepMemo: ClaudeCardPrep | null = null
function claudePrep(): ClaudeCardPrep {
  claudePrepMemo ??= new ClaudeCardPrep({ home: app.getPath('home'), env: process.env })
  return claudePrepMemo
}

/** Every folder a person chose for a workspace of their own: a served one's sandbox is not theirs. */
function ownerWorkspaceDirs(): string[] {
  return store
    .list()
    .workspaces.filter((w) => !isServedWorkspace(w.id))
    .flatMap((w) => w.dirs)
}

/** A Claude card would sit on "Is this a project you trust?" with nobody to answer: say so on the card. */
function claudeFolderBlock(t: LaunchSubject, cwd: string): LaunchFailure | null {
  if (!harnessHas('firstBootPrep', t.command)) return null
  const home = store.ownerOf(t.id)
  if (home !== undefined && isServedWorkspace(home)) return null
  const name = store.nodeAcrossWorkspaces(t.id)?.node.name
  return claudePrep().folderBlock(cwd, ownerWorkspaceDirs(), name)
}

/** Before an owner's Claude card boots a pane. Never throws: a card that asks is better than none. */
function prepareClaudeCard(command: string, cwd: string): void {
  try {
    const report = claudePrep().prepare(command, cwd, ownerWorkspaceDirs())
    const wrote = [
      report.trust === 'trusted' ? `trusted ${realDir(cwd)}` : null,
      report.consent === 'accepted' ? 'accepted bypass permissions (~/.claude/settings.json)' : null,
      report.onboarding === 'completed' ? 'completed onboarding (~/.claude.json)' : null
    ].filter((line) => line !== null)
    if (wrote.length > 0) console.error(`[cookrew] claude: ${wrote.join(', ')}`)
    const unread = [report.trust, report.consent, report.onboarding].filter((o) => o === 'skipped-unreadable' || o === 'failed')
    if (unread.length > 0) console.error(`[cookrew] claude: a config could not be read or written (${JSON.stringify(report)}); the card may ask`)
  } catch (error) {
    console.error('Preparing Claude for a card failed:', error)
  }
}

/**
 * The person's yes to Claude's trust question for a card's folder, home included
 * (the card's button, `cookrew trust`). The card's block is looked at again.
 */
function trustCardFolder(id: string): { dir: string; outcome: TrustOutcome; failure: LaunchFailure | null } {
  const hit = store.nodeAcrossWorkspaces(id)
  if (!hit || hit.node.kind !== 'terminal') throw new Error('No such agent')
  if (isServedWorkspace(hit.workspaceId)) throw new Error("A served card's folder is its own sandbox")
  // The folder the block was about: where the card will boot, after any session repair.
  const cwd = bootCwdOf(hit.node as TerminalNodeData)
  const outcome = claudePrep().trustChosen(cwd)
  console.error(`[cookrew] claude: the person trusted ${realDir(cwd)} (${outcome})`)
  const failure = checkLaunch(id)
  // The yes is the start: a card held for this folder boots now, and its first prompt follows (trust-respawn.ts).
  const after = { outcome, failure, live: ptys.get(id) !== undefined, closing: closingTerminals.has(id), resident: bootsTerminalsFor(hit.workspaceId) }
  // Its held first prompt follows the spawn itself (spawnTracked · deliverHeldPrompt).
  if (spawnAfterTrust(after)) spawnTracked(hit.node as TerminalNodeData)
  return { dir: realDir(cwd), outcome, failure: checkLaunch(id) }
}

/** First prompts of cards that could not start for their folder's trust question (trust-respawn.ts). */
const heldPrompts = new HeldPrompts()

/** A held first prompt, into the card's pane once its composer is drawn. */
function deliverHeldPrompt(id: string): void {
  const session = ptys.get(id)
  const words = session ? heldPrompts.take(id) : null
  if (!session || words === null) return
  injectWhenReady(session, words, { gone: () => ptys.get(id) !== session }).catch((error) => {
    console.error('A held first prompt could not be delivered:', error)
    noteInputLost(id)
  })
}

/**
 * A SANDBOX DEVICE'S COOKREW SETS ITSELF UP (sandbox-boot.ts), once per launch,
 * only when the template started it with COOKREW_SANDBOX_BOOT. Every step goes
 * the way its own screen goes: the account sheet's join, the Launch settings
 * switches, Routing's connect, createWorkspace (which trusts the folder for
 * Claude) and createTerminal.
 */
function startSandboxBoot(): void {
  const dir = sandboxBootDir
  if (dir === null) return
  void runSandboxBoot({
    files: fsBootDir(dir),
    deviceId: () => accounts.account()?.deviceId ?? null,
    username: () => accounts.account()?.username ?? null,
    join: async (input) => {
      const door = accountDoor?.join
      if (!door) return { ok: false, why: 'This app cannot join an account yet.' }
      const joined = await door(input)
      return joined.ok ? { ok: true } : { ok: false, why: joined.message ?? `cookrew.dev said no (${joined.reason}).` }
    },
    live: () => launchLive?.() ?? null,
    setLive: (values) => launchSetLive?.(values) ?? false,
    connect: (peer, name) => remoteCatalogRefresh.after(() => magpieRemote.connect(peer, name)),
    // A cloud sandbox's own pass, on its own session (cloud/models.ts), into its own Magpie.
    officialModels: async () => {
      const on = await cookrewCloud.models.enable()
      return on.ok ? { ok: true, models: on.value.models } : { ok: false, why: on.why }
    },
    // Its own row at the registry must show it as the order's sandbox before any pass is minted.
    hostedMark: () => cookrewCloud.hostedMark(),
    models: async () => (await routeService.refresh()).models.map((model) => model.id),
    setDefaultModel: (model) => void routeService.setDefault(model),
    workspaces: () => store.list().workspaces.map((w) => ({ id: w.id, name: w.name })),
    // No Conductor beside the boot's agent: the boot makes the workspace's one agent (agentStep).
    createWorkspace: (name, folder) => createWorkspace(name, folder, { seed: false }),
    focus: (workspaceId) => void switchWorkspace(workspaceId),
    renameWorkspace: (workspaceId, name) => void renameWorkspace(workspaceId, name),
    cards: (workspaceId) => store.workspaceState(workspaceId).nodes.flatMap((node) => (node.kind === 'terminal' ? [{ id: node.id, name: node.name }] : [])),
    createCard: (card) => createTerminal({ preset: card.preset, name: card.name, cwd: card.cwd, ...(card.orch ? { orch: true } : {}), ...(card.prompt ? { prompt: card.prompt } : {}) }),
    defaultAgent: () => ({ preset: CONDUCTOR.preset, name: CONDUCTOR.name }),
    // Viewed once: its session starts and keeps running after the mirror lingers out.
    wake: (cardId) => {
      if (lazyTerminals.acquire(cardId)) lazyTerminals.release(cardId)
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref?.()),
    now: () => Date.now(),
    // The boot's first step time counts from this process's start (state.json `took.start`).
    startedAt: Date.now() - process.uptime() * 1000
  }).then((outcome) => {
    if (outcome.step === 'ready') console.error('[cookrew] sandbox boot: ready')
  })
}

/**
 * A SANDBOX DEVICE'S ROOM (room/, S6): the owner and the guests listed at the
 * registry chat, and `@agent` asks the boot's card. Made at the first request,
 * only when the template started this app with COOKREW_SANDBOX_BOOT; on any
 * other computer there is none and every room route is 404.
 */
let sandboxRoomMade: { readonly door: RoomDoor | null } | null = null
let roomArtifactsMade: RoomArtifacts | null = null
function sandboxRoom(): RoomDoor | null {
  if (sandboxRoomMade !== null) return sandboxRoomMade.door
  const door = createRoomHost({
    bootDir: process.env[SANDBOX_BOOT_VAR],
    cookrewDir: sessionsBase,
    account: () => {
      const account = accounts.account()
      return account ? { username: account.username, deviceId: account.deviceId } : null
    },
    guestsOf: async (deviceId, signal) => {
      const devices = await accounts.devices(signal)
      if (!devices.ok) return null
      const guests = devices.value.find((device) => device.id === deviceId)?.sandbox?.guests
      return Array.isArray(guests) ? guests.filter((one): one is string => typeof one === 'string') : []
    },
    stateOf: async (deviceId, signal) => {
      const devices = await accounts.devices(signal)
      // Silence from cookrew.dev is not "no state": it is said as unreachable (room-host.ts).
      if (!devices.ok) throw new Error('the registry could not be read')
      const state = devices.value.find((device) => device.id === deviceId)?.sandbox?.roomState
      return state === 'open' || state === 'ended' ? state : null
    },
    verifyGuest: async (pass) => v2CallTokens?.guest?.(pass) ?? null,
    // Room collaboration's hosted check, from the REGISTRY's row only (room-collab.ts): Cookrew Cloud's mark naming this
    // sandbox's own order, and the room on the row this owner's and open. Anything else, or no answer: not hosted / unknown.
    hostedOf: async (signal, order) => roomHostedVerdict(await accounts.devices(signal), accounts.account(), order),
    // In the boot's own workspace only, and only when exactly one card answers to the name.
    cardNamed: (name, workspaceId) => {
      if (!store.list().workspaces.some((w) => w.id === workspaceId)) return null
      const named = store.workspaceState(workspaceId).nodes.filter((node) => node.kind === 'terminal' && node.name === name)
      return named.length === 1 ? named[0].id : null
    },
    ask: roomAsk({
      wake: (cardId) => wakeAgent(cardId),
      turns,
      nameOf: (cardId) => store.nodeAcrossWorkspaces(cardId)?.node.name ?? cardId,
      writeMark: (cardId, patch) => streamService.writeMark(cardId, patch)
    }),
    cardStatus: (cardId) => turns.phaseOf(cardId) ?? 'offline',
    cardExists: (cardId) => store.nodeAcrossWorkspaces(cardId)?.node.kind === 'terminal',
    // The room's workspace, which a member's reads of its canvas are scoped to (room/routes.ts · memberViewOf).
    workspaceOf: (cardId) => store.nodeAcrossWorkspaces(cardId)?.workspaceId ?? null,
    // A room's cards (room/room-cards.ts): the room agent's own canvas, as a member may use it.
    cards: {
      canvasOf: (cardId) => {
        const found = store.nodeAcrossWorkspaces(cardId)
        if (!found) return null
        const name = store.list().workspaces.find((w) => w.id === found.workspaceId)?.name ?? 'room'
        return { workspaceId: found.workspaceId, workspace: name, nodes: store.workspaceState(found.workspaceId).nodes }
      },
      // The picture of a page already running (peek: a look never launches one), at most one capture per 3 s per card.
      thumb: async (browserId) => {
        await browserThumbs.refresh(browserId).catch(() => undefined)
        return browserThumbs.frame(browserId) ?? null
      },
      // A note's words, whole, and who wrote them through the room.
      writeNote: (cardId, content, author) => {
        if (store.writeNote(cardId, content) === undefined) return null
        const marked = store.updateNodeAcrossWorkspacesUnsafe(cardId, { author })
        return marked?.kind === 'note' ? marked : null
      },
      createNote: (workspaceId, content, author, near) => roomNoteBeside(workspaceId, content, author, near),
      // The card's own Chrome (started if cold), through the live viewer's input whitelist; or, where pages are the
      // window's webviews (a Cookrew Cloud sandbox has no Chrome), its webview through the browser engine (room/room-browse.ts).
      browse: async (card, action) => {
        const outcome = await memberBrowse(card, action)
        // Something was just done to the page: the next look takes a new picture whatever the held one's age.
        if (outcome === 'done') void browserThumbs.refresh(card.id, { force: true }).catch(() => undefined)
        return outcome
      }
    }
  })
  // The room shares the sandbox's Active board: a member reads and adds to its waiting words (room/room-loose.ts).
  // A member makes an agent for themselves in the room's workspace (room/room-make.ts).
  const shared: RoomDoor | null = door
    ? {
        ...door,
        loose: () => looseWordsDoor,
        make: () => roomMakerOf(door),
        // Artifacts the room's agents hand to its members (room/room-artifacts.ts), in the room's workspace only.
        artifacts: () => (roomArtifactsMade ??= createRoomArtifacts({
          book: artifactBook, desk: artifactDesk, handoffs: artifactHandoffs,
          workspaceId: () => door.workspaceId?.() ?? null,
          fileOf: (cardId) => {
            const ws = store.ownerOf(cardId)
            const ref = ws === undefined ? null : artifactRef(store.workspaceState(ws), cardId)
            return ref?.kind === 'file' ? ref : null
          }
        })),
        // A Stop from the room's feed (room/room-loose.ts).
        stop: stopTurn
      }
    : null
  sandboxRoomMade = { door: shared }
  return shared
}

/** The room's agent maker: the box's own createTerminal, in the room's workspace, the card marked with its maker. */
function roomMakerOf(door: RoomDoor): RoomMaker {
  return {
    workspaceId: () => door.workspaceId?.() ?? null,
    liveAgents: (workspaceId) =>
      store.workspaceState(workspaceId).nodes.filter((node) => node.kind === 'terminal' && node.command.trim() !== '' && ptys.get(node.id) !== undefined).length,
    harnesses: () => PRESETS.filter((preset) => preset.command.trim() !== '' && ROOM_HARNESSES.includes(preset.name)).map((preset) => preset.name),
    make: (ask) => {
      const nodes = store.workspaceState(ask.workspaceId).nodes
      const added = createTerminal({
        name: nameFromPrompt(ask.prompt),
        preset: ask.preset,
        position: roomMadeSpot(nodes),
        prompt: ask.prompt,
        autoName: true,
        workspaceId: ask.workspaceId,
        madeBy: ask.madeBy,
        ...(ask.tune !== undefined ? { tune: ask.tune } : {}),
        ...(ask.loose ? { loose: { who: ask.madeBy } } : {})
      })
      return { id: added.id, name: added.name }
    }
  }
}

/** Below the room workspace's lowest card, so a made agent never lands on another. */
function roomMadeSpot(nodes: readonly CanvasNode[]): { x: number; y: number } {
  const bottom = nodes.reduce((most, node) => Math.max(most, node.position.y + node.size.height), 0)
  return { x: 0, y: nodes.length === 0 ? 0 : bottom + 40 }
}

/** A room member's new note, in the room's workspace, beside the room's agent card. */
function roomNoteBeside(workspaceId: string, content: string, author: string, near: string): NoteNodeData | null {
  const nodes = store.workspaceState(workspaceId).nodes
  const anchor = nodes.find((node) => node.id === near)
  const notes = nodes.filter((node) => node.kind === 'note').length
  const position = anchor
    ? { x: anchor.position.x + anchor.size.width + 80, y: anchor.position.y + notes * 40 }
    : { x: 0, y: notes * 40 }
  try {
    return store.createNote({ customName: null, content, locked: false, author, position, size: { width: 360, height: 280 } }, workspaceId)
  } catch (error) {
    console.error('[cookrew] room: a member note could not be made:', error instanceof Error ? error.message : 'unknown')
    return null
  }
}

/**
 * THIS DESKTOP IN A SHARED CARD'S ROOM (room/room-chat.ts, Room UX v5): its own
 * sandbox's room over the machine call line, another account's as a guest
 * (room/guest-client.ts: the pass and this device's key stay here).
 */
const roomGuest = createGuestClient({
  publicJwk: () => accounts.account()?.publicKeyJwk ?? null,
  sign: (message) => {
    const account = accounts.account()
    return account ? signWithDevice(account, message) : null
  },
  mintPass: (owner, deviceId) => accounts.guestPass(owner, deviceId),
  relayed: (deviceId, route, init) => accounts.relayed(deviceId, route, init)
})
const roomChat = createRoomChat({
  rooms: () => accounts.rooms(),
  share: (roomId, usernames) => accounts.shareRoom(roomId, usernames),
  leave: (roomId) => accounts.leaveRoom(roomId),
  self: () => accounts.account()?.username ?? null,
  ownerCall: async (deviceId, method, route, body) => {
    if (ownerLock.locked) return { status: 0, body: null }
    const answer = await callMachine({ callOf: callAccountMachine }, deviceId, method, route, body)
    // A room route answers JSON, never a picture.
    return 'body' in answer ? { status: answer.status, body: answer.body } : { status: 0, body: null }
  },
  guest: roomGuest,
  push: (event) => mainWindow?.webContents.send('chat:event', event)
})

/** A folder chosen for a workspace: trusted for Claude now, unless it is broad. Never fails the choice. */
function trustChosenWorkspaceFolder(dir: string): void {
  try {
    const outcome = claudePrep().trustWorkspaceFolder(dir)
    if (outcome === 'trusted') console.error(`[cookrew] claude: trusted workspace folder ${realDir(dir)}`)
  } catch (error) {
    console.error('Trusting a workspace folder for Claude failed:', error)
  }
}

/**
 * Would this command start here, before any card exists? The same check, on every
 * backend: a first agent or a Conductor is about to be made for this tool, and on
 * the direct backend too a tool the check cannot find should not get a card.
 */
function toolBlockOf(command: string, cwd: string): LaunchFailure | null {
  return launchBlock({ cwd, command, path: paneSearchPath(), checkCommand: true, installLine: harnessInstallLine })
}

/**
 * What stops this card starting now. A running agent whose folder went away is
 * still running, so a pane that is there, or may be, blocks nothing. Asked last:
 * it costs a fork, and only a card with a cause pays it. `live` saves a sweep that
 * fork per card. A strict read, never the admission cache: a cold cache says no pane.
 */
function launchBlockOf(t: LaunchSubject, live?: ReadonlySet<string>): LaunchFailure | null {
  const block = spawnBlockOf(t)
  if (!block) return null
  const open = live ? live.has(sessionNameFor(t.id)) : panePresence(t.id) !== false
  return open ? null : block
}

/** Put the failure on the card. `announce` when someone just tried, not when a sweep looked. */
function noteLaunchFailure(terminalId: string, failure: LaunchFailure, announce: boolean): void {
  const input = registryInput(terminalId)
  if (!input) return
  const known = agents.lookup(terminalId)?.failure
  if (known?.kind === failure.kind && known.why === failure.why) return
  agents.fail(input, failure)
  if (announce) store.recordEventIn(input.workspaceId, 'terminal.launch-failed', terminalId, input.name, failure.why)
}

/**
 * Could this offline card start now? Asked before words are sent to it (the box
 * keeps them when the answer is no) and by the sweep. A cause that has gone
 * lifts its failure, so a folder put back is not a card still saying it is lost.
 */
function checkLaunch(terminalId: string, announce = true, live?: ReadonlySet<string>): LaunchFailure | null {
  const hit = store.nodeAcrossWorkspaces(terminalId)
  if (!hit || hit.node.kind !== 'terminal' || ptys.get(terminalId)) return null
  const block = launchBlockOf(hit.node as TerminalNodeData, live)
  if (block) {
    noteLaunchFailure(terminalId, block, announce)
    return agents.lookup(terminalId)?.failure ?? block
  }
  const known = agents.lookup(terminalId)?.failure
  if (!known?.blocked) return null
  if (blockStands(known, spawnBlockOf(hit.node as TerminalNodeData))) return known
  agents.clearFailure(terminalId)
  return null
}

/** The cards on one workspace's screen: a stat each and one listing, never the whole machine. */
async function refreshLaunchBlocks(workspaceId: string): Promise<void> {
  try {
    const live = await liveNow()
    // One stretch for all the cards: a folder or a program many of them share is asked about once.
    inOneStretch(() => {
      for (const id of store.terminalIdsOf(workspaceId)) checkLaunch(id, false, live)
    })
  } catch (error) {
    console.error('Checking which cards can start failed:', error)
  }
}

/** What a mirror's process ending says about it, when the process did end. */
function failureOfExit(terminalId: string, session: PtySession, exitCode: number): LaunchFailure | null {
  const name = sessionNameFor(terminalId)
  // An attach client can go while its pane runs on: that is no death to report.
  if (multiplexer()?.sessionExists(name) === true) return null
  const record = takePaneExit(ptys.runtimeDir, name)
  const command = session.command ?? ''
  return exitFailure({
    name: commandWord(command) ?? store.nodeAcrossWorkspaces(terminalId)?.node.name ?? 'It',
    agent: command.trim().length > 0,
    // An attach client's own code says nothing of the pane; with no backend between, it IS the agent's.
    exitCode: record?.exitCode ?? (session.usesTmux ? null : exitCode),
    signal: record?.signal ?? null,
    tail: record && record.tail.length > 0 ? record.tail : cleanTail(session.outputTail),
    ranMs: Date.now() - session.startedAt,
    reattached: session.reattached
  })
}

/**
 * A session whose pane could not be brought up (PtySession.attachError). The
 * spawn used to wait for the boot and refuse in the same breath; a boot beside
 * the main thread fails a moment after it, so the card is told here: what
 * blocks the boot when something does (bootBlockOf), else what herdr said.
 */
function failureOfAttach(terminalId: string, error: unknown): LaunchFailure {
  const node = store.nodeAcrossWorkspaces(terminalId)?.node
  const block = node?.kind === 'terminal' ? bootBlockOf(node) : null
  return block ?? attachFailure(node?.name ?? 'It', error)
}

/** recordSpawn runs again for a REUSED session; the death is to be read once. */
const exitWatched = new WeakSet<PtySession>()

function recordSpawn(terminalId: string, session: PtySession): void {
  const input = registryInput(terminalId)
  if (!input) return
  agents.upsert(input)
  if (exitWatched.has(session)) return
  exitWatched.add(session)
  session.once('exit', (exitCode: number) => {
    if (session.wasDisposed) return
    const failure = session.attachError !== null ? failureOfAttach(terminalId, session.attachError) : failureOfExit(terminalId, session, exitCode)
    if (failure) noteLaunchFailure(terminalId, failure, true)
    else agents.deactivate(terminalId)
  })
}

/**
 * Slow retry tail for session-bind polls: after the fast spawn schedule runs
 * out, keep retrying once a minute until the bind lands or the terminal goes
 * away. Without this, an agent whose first session file appears late (or
 * whose lsof window is missed) stays unbound FOREVER — which is exactly how
 * the live Pi terminal ended up with no endpoint history.
 */
const BIND_RETRY_TAIL_MS = 60_000

/**
 * The card a herdr-hosted pane should wear: name, role (falling back to the
 * preset/harness), the workspace it belongs to and where it works. Only
 * backends with their own chrome implement the binding (multiplexer.ts),
 * so this is a no-op under tmux/direct.
 */
function paneCard(t: BindableTerminal): PaneCardInfo {
  // The card's OWN workspace, not the focused one — a terminal being re-bound
  // may live on a canvas nobody is looking at (pane-bindings.ts).
  const owner = store.ownerOf(t.id)
  return paneCardFor(t, owner ? workspaceName(owner) : store.focusedState.name)
}

/**
 * herdr's agent names, kept (herdr-host-multiplexer.ts · reconcileAgentNames):
 * a name drops whenever an agent restarts in its pane. One async listing per
 * tick, single-flight inside the backend; the first tick also names the
 * panes of workspaces not attached since boot.
 */
const AGENT_NAME_TICK_MS = 30_000
function keepAgentNames(): void {
  const tick = (): void => {
    void multiplexer()?.reconcileAgentNames?.().catch(() => 0)
  }
  setTimeout(tick, 10_000).unref()
  setInterval(tick, AGENT_NAME_TICK_MS).unref()
}

/**
 * Every pane wears its card again.
 *
 * ensureSession re-reports the binding for terminals it ATTACHES, which is the
 * resident workspaces only; a herdr server that was replaced under the fleet
 * (a `herdr update --handoff`, a restart) drops the metadata for all the rest,
 * and they stay nameless in herdr's chrome until each card is opened. Measured
 * across the 0.8.2 -> 0.9.0 handoff: 33 named panes before, 5 after.
 *
 * Display-only and best-effort: it must never be able to fail a boot.
 */
function reportPaneBindings(): void {
  const mux = multiplexer()
  const report = mux?.reportPaneCard
  if (!mux || !report) return
  try {
    reportAllPaneBindings({
      terminals: () => store.terminalsAcross(),
      workspaceOf: (id) => {
        const owner = store.ownerOf(id)
        return owner ? workspaceName(owner) : ''
      },
      sessionName: (id) => sessionNameFor(id),
      report: (name, card) => report.call(mux, name, card),
      beginBatch: () => mux.beginAttachBatch?.(),
      endBatch: () => mux.endAttachBatch?.()
    })
  } catch (error) {
    console.error('Could not re-assert pane card bindings:', error)
  }
}

/**
 * Which workspaces this process boots and holds PTYs for.
 *
 * Step 2 made this a RESIDENCY question, as commit 2 said it would — and it
 * changed here, in the one place, rather than in the eight call sites that
 * each used to spell `store.activeId`. Flag off, exactly one workspace is
 * resident and the answer is identical to focus; flag on, every resident
 * session holds its own runtimes.
 */
function bootsTerminalsFor(workspaceId: string): boolean {
  return store.resident().includes(workspaceId)
}

/**
 * The workspace half of the herdr binding: Cookrew's herdr workspace wears
 * the FOCUSED Cookrew workspace's name and identity tokens. Re-reported on
 * every switch (and once at boot); a no-op under tmux/direct.
 *
 * Commander's ruling (2026-08-20): panes already carry a cookrew_workspace
 * token, so a WorkspaceSession scopes by TOKEN under this single existing
 * label. No per-session relabeling — herdr reattach compat is not worth the
 * risk, and N labels get revisited only if token scoping proves insufficient.
 */
function reportWorkspaceBinding(): void {
  const focused = store.focusedMeta()
  if (!focused) return
  multiplexer()?.reportWorkspace?.({
    label: focused.name,
    tokens: { cookrew_workspace: focused.id, cookrew_dir: focused.dir }
  })
}

/**
 * How long to wait for a forked session file to appear, and how often to look.
 * Claude writes it as it boots; a pane that was merely reattached never will,
 * and that silence is the signal to leave the node's binding alone.
 */
const FORK_BIND_TIMEOUT_MS = 30_000
const FORK_BIND_POLL_MS = 500

/**
 * Rebind a node to the copy a held-session fork produced — but only once that
 * copy is really on disk.
 *
 * The old id goes onto the lineage, so the checkpoint rail keeps every turn
 * that happened before the fork and rewind can still reach into it.
 */
function bindForkWhenWritten(
  terminalId: string,
  from: string,
  forkedTo: string,
  cwd: string
): void {
  const deadline = Date.now() + FORK_BIND_TIMEOUT_MS
  const look = (): void => {
    if (!existsSync(claudeSessionFile(cwd, forkedTo))) {
      if (Date.now() < deadline) setTimeout(look, FORK_BIND_POLL_MS).unref()
      return
    }
    // Re-read: this lands seconds later and the node may have moved on.
    const node = store.node(terminalId)
    if (node?.kind !== 'terminal') return
    const current = node as TerminalNodeData
    if (current.claudeSessionId !== from) return
    store.updateNodeUnsafe(terminalId, withSessionLineage(current, forkedTo))
    console.error(
      `${current.name}: session ${from} was held by another claude process — ` +
        `resumed from a copy as ${forkedTo}`
    )
  }
  setTimeout(look, FORK_BIND_POLL_MS).unref()
}

/**
 * The Pi session an UNBOUND node should adopt, or null.
 *
 * Both the launcher and the recover gate ask this, and they must agree: a gate
 * that says "restorable" while the launcher boots fresh would strand the very
 * conversation the gate promised. Ownership is resolved against every node in
 * every workspace, so one session can never be handed to two terminals.
 */
function adoptablePiSession(terminalId: string, cwd: string): string | null {
  const peers = store.terminalsAcross()
  return (
    piAdoptableSession(cwd, {
      isOwned: (sessionId) => isRefOwned(peers, terminalId, 'piSessionId', sessionId)
    })?.id ?? null
  )
}

/**
 * Spawn (or reuse) a PTY for a terminal node and register turn tracking. False
 * when no session came of it: the card says why, and the caller must not say it started.
 */
// Every harness's session field, from the registry's own type: a new harness's
// field cannot be left off what a spawn reads (contract rule 9).
/**
 * THE TODO BOARD for an agent about to start (todo-board.ts): when a board
 * address is set, the workspace's pinned "TODO" card (made if missing) and the
 * instructions its agents get. Undefined when the board is off; a failure only
 * costs this spawn its board, never the spawn.
 */
function boardPromptFor(node: TerminalNodeData): string | undefined {
  const base = localNoteOrigin ?? boardBase()
  const workspaceId = base ? store.ownerOf(node.id) : undefined
  if (!base || !workspaceId) return undefined
  try {
    const url = boardUrl(base, store.slugOf(workspaceId), workspaceId)
    const card = ensureBoardCard(store.workspaceState(workspaceId).nodes, url,
      (made) => store.addNodeToWorkspace(workspaceId, made), (id, patch) => store.updateNodeUnsafe(id, patch))
    pinAppCards(workspaceId, url)
    return boardPrompt({ url, card, name: node.name, role: node.role })
  } catch (error) {
    console.error('[cookrew] todo board: no board for this spawn:', error)
    return undefined
  }
}

function spawnTracked(t: {
  id: string
  command: string
  cwd: string
  sessionLineage?: string[]
} & Partial<Pick<TerminalNodeData, SessionField>>): boolean {
  // A card being closed takes no new pane: it would outlive the card, or be
  // what the close's own retry ends.
  if (closingTerminals.has(t.id)) return false
  // A card whose Claude session lives under ANOTHER directory than its cwd
  // (launched in an adopted pane that kept its old directory) moves to where
  // the session is BEFORE anything below derives a path from the cwd: the
  // resume check, the fork, the boot's `cd`. Left alone, a respawn boots a
  // blank conversation under the same id, and the session observer never
  // finds the transcript (2026-11-04: eight GOAT Team cards, every --no-wait
  // ask to them interrupted at 60 s). Once moved, the file is found at the
  // cwd and this never fires again.
  // A served card is never moved: its sandbox is its boundary. Its folder says
  // so too, for a workspace served before the mark existed: judged here, on the
  // folder it STARTED in, so a move cannot carry it out of the refusal below.
  const home = store.ownerOf(t.id)
  const servedPlace = inSessionsRoot(t.cwd, sessionsRootOf(sessionsBase)) || inSessionsRoot(t.cwd, resolvedOr(sessionsRootOf(sessionsBase)))
  const repairedCwd =
    harnessHas('sessionCwdRepair', t.command) && t.claudeSessionId && !servedPlace && !(home !== undefined && isServedWorkspace(home))
      ? claudeCwdRepair({ cwd: t.cwd, sessionId: t.claudeSessionId })
      : null
  if (repairedCwd !== null) {
    console.error(`[cookrew] ${t.id}: cwd ${t.cwd} -> ${repairedCwd}, where its claude session lives`)
    // Enrolled like any cwd a card moves to (terminal-cwd.ts), so a later move
    // and its rollback treat it as the workspace's own directory.
    const workspace = home === undefined ? undefined : store.list().workspaces.find((w) => w.id === home)
    if (workspace && !workspace.dirs.includes(repairedCwd)) store.addWorkspaceDir(workspace.id, repairedCwd)
    store.updateNodeUnsafe(t.id, { cwd: repairedCwd })
    return spawnTracked({ ...t, cwd: repairedCwd })
  }
  // Before any pane exists: a pane that cannot start only hides why. Under herdr
  // a bad folder would not even fail, the agent starts wherever the pane was.
  const blocked = ptys.get(t.id) ? null : launchBlockOf(t)
  if (blocked) {
    noteLaunchFailure(t.id, blocked, true)
    return false
  }
  const owner = store.ownerOf(t.id) ?? store.focusedId
  const servedCtx = servedSpawnContexts.get(owner)
  // A served workspace keeps its mark across a restart; its context does not.
  // Without the context this would be the OWNER's spawn: unconfined, the owner's
  // env, a stranger's conversation. Refused instead (session-spawn.ts spawnMode).
  // The folder counts too (servedPlace, above): a workspace served before the mark existed has none.
  if (!ptys.get(t.id) && spawnMode(isServedWorkspace(owner) || servedPlace, servedCtx !== undefined) === 'refuse') {
    noteLaunchFailure(t.id, {
      kind: 'served-context-lost',
      why: "This served session's sandbox was lost when Cookrew restarted, so it will not start outside it.",
      fix: 'End this served session; a new caller gets a fresh seat.',
      blocked: true,
      exitCode: null,
      lastLines: [],
      at: Date.now()
    }, true)
    return false
  }
  const upgraded = LEGACY_COMMANDS[t.command.trim()]
  const command = upgraded ?? t.command
  if (upgraded) store.updateNodeUnsafe(t.id, { command })
  if (!ptys.get(t.id)) {
    // A pane that is gone took its input box with it (dead-box.ts): an agent that
    // exited under an unconfirmed brief must not refuse every ask after it.
    if (forgetDeadBox(defaultProducerLease(), t.id, () => panePresence(t.id))) {
      console.error(`[cookrew] ${t.id}: its pane is gone, and with it the input box a delivery was unconfirmed in`)
    }
    if (!servedCtx && harnessHas('firstBootPrep', command)) prepareClaudeCard(command, t.cwd)
  }
  // Bound and resumed by the harness's declared strategy (harness.ts
  // BindStrategy), never by its name: a harness that picks a strategy gets
  // binding and resume with no new branch here (contract rule 4).
  const harness = harnessFor(command)
  const effective = harness ? launchLineFor(harness, t, command, servedCtx) : command
  // The herdr pane wears the card's display info (no-op elsewhere). Resolved
  // from the store rather than threaded through every caller — the node is
  // always persisted before it spawns, so the store is the freshest source.
  // nodeAcrossWorkspaces, not store.node (focused-scoped): a served session's
  // terminal is in a non-focused workspace, so the focused lookup would drop its
  // card metadata (R30 boot-in-place nit).
  const cardNode = store.nodeAcrossWorkspaces(t.id)?.node
  const card = cardNode?.kind === 'terminal' ? paneCard(cardNode) : undefined
  // Before the spawn, because the spawn is what makes the pane exist. A session
  // already held is handed back as it is: nothing boots, so nothing is timed.
  const timingBoot = !ptys.get(t.id) && beginBootTiming(t.id)
  // Tagged with its owning workspace so the PTY plane can answer per-session
  // questions (multi-instance step 2). ownerOf resolves across every
  // workspace; focus is only the fallback for a terminal no canvas claims yet.
  // A served session's terminal spawns confined and scrubbed; the owner's own
  // spawns exactly as before (servedCtx is undefined).
  const served = servedCtx ? servedConfinement(servedSpawnContextFor(servedCtx)) : undefined
  // The card's route, as env and args the harness is spawned with. Decided
  // here, at the spawn, so what the process got is what the node records as
  // `routeEffective`; a served session gets none (the service refuses it).
  const route = cardNode?.kind === 'terminal' ? routeService.envFor({ ...cardNode, command, codexSessionRef: t.codexSessionRef }) : null
  if (route?.blocked && !served && !ptys.get(t.id) && panePresence(t.id) !== true) {
    if (timingBoot) boots.cancel(sessionNameFor(t.id))
    noteLaunchFailure(t.id, {
      kind: 'resume-route-unavailable',
      why: route.blocked,
      fix: 'Bring Magpie back or pick a Magpie model, then send again to resume this thread.',
      blocked: false,
      exitCode: null,
      lastLines: [],
      at: Date.now()
    }, true)
    return false
  }
  // Magpie's one MCP hub, handed to every agent so the fleet shares one copy
  // of each MCP server (route/shared-mcp.ts). Appended AFTER the route's args:
  // claude's --mcp-config is variadic and must be last on the line.
  const mcpArgs = cardNode?.kind === 'terminal' && !served ? routeService.sharedMcpFor(cardNode) : []
  // A person's own endpoint, for a card nothing else routes. Never a served
  // session: a stranger's seat must not run on the owner's key.
  // A codex thread born on another provider never gets the endpoint: it would end the resume.
  const access = !served && route?.effective === 'direct' ? accessStore.launchFor(harness?.id, route.codexResumeProvider) : null
  const routeArgs = route && !served ? [...route.args, ...(access?.args ?? []), ...mcpArgs] : []
  // Cookrew's own MCP server, the person as tools (route/cookrew-mcp.ts): routed or not,
  // last on the line. Never a served session's: a stranger's seat hands nothing to the owner.
  const lineArgs = cardNode?.kind === 'terminal' && !served
    ? withCookrewMcp(harness?.id, routeArgs, path.join(ptys.runtimeDir, process.platform === 'win32' ? 'cookrew.cmd' : 'cookrew'))
    : routeArgs
  const spawnRoute = !served && (route || lineArgs.length > 0) ? { env: { ...route?.env, ...access?.env }, args: lineArgs } : null
  // A routed card runs the route's model: a launch pick's model gives way to it.
  // A direct claude card's alias is spelled for the gateway its own settings name (claude-model-route.ts).
  // Per-harness launch arguments (harness-launch.ts): Codex inline, agy's session settings,
  // and the TODO board's instructions. Never a served session's: a stranger's seat writes to no board.
  const board = !served && cardNode?.kind === 'terminal' ? boardPromptFor(cardNode) : undefined
  // The role the card was recruited with, installed for this process alone (role-service.ts).
  const roleLaunch = !served && cardNode?.kind === 'terminal' ? roleService.launchFor({ ...cardNode, command: effective, cwd: t.cwd }, board) : null
  const launched = harnessLaunchLine(
    spawnRoute && route && (route.effective !== 'direct' || access) ? withoutRoutedPick(effective, harnessFor(effective)?.id) : directClaudeLine(effective),
    {
      cwd: t.cwd,
      terminalId: t.id,
      ...(spawnRoute && route?.settings ? { settings: route.settings } : {}),
      ...(board ? { boardPrompt: board } : {}),
      ...(roleLaunch ? { role: roleLaunch } : {})
    }
  )
  const fresh = !ptys.get(t.id)
  const spawnedAt = Date.now()
  let session: PtySession
  try {
    session = ptys.spawn(
      {
        terminalId: t.id,
        command: launched,
        cwd: t.cwd,
        card,
        served,
        ...(spawnRoute ? { route: spawnRoute } : {})
      },
      owner
    )
  } catch (error) {
    if (timingBoot) boots.cancel(sessionNameFor(t.id))
    // A husk the check let by (it has a pane) refuses here: the card says why.
    const block = bootBlockOf(t)
    if (!block) throw error
    noteLaunchFailure(t.id, block, true)
    return false
  }
  // Whether a process is being made is the backend's to say: at once when the
  // attach was made inline, and before anything is typed when it brings the
  // session up beside the main thread (PtySession.whenPaneKnown).
  session.whenPaneKnown((reattached) => {
    // A pane that was there is no boot: the sample opened above is dropped.
    if (timingBoot) boots.paneFound(sessionNameFor(t.id), reattached)
    // A new process owes nothing to an old death still on file.
    if (fresh && !reattached) takePaneExit(ptys.runtimeDir, sessionNameFor(t.id))
    // A role follows the conversation across a resume or reattach (role-give.ts).
    roleService.spawned(t.id, fresh && !reattached, effective)
    // The route is RECORDED only when a process was created: a tmux reattach
    // rode a surviving session and ignored the boot command, so what this
    // spawn computed never reached it; the card then reads "applies on restart".
    if (route && !served && fresh && !reattached) routeService.recordEffective(t.id, route)
  })
  if (fresh) {
    forgetBoxOfOldProcess(defaultProducerLease(), t.id, session, {
      since: spawnedAt,
      bootedAt: () => multiplexer()?.lastBootAt?.(sessionNameFor(t.id)) ?? null,
      typed: () => turns.hasDraft(t.id)
    })
  }
  // One producer per conversation: every owner keystroke consults the
  // tracker BEFORE the byte reaches the child; a dispatch in flight is
  // preempted durably or the write is refused (Sol r4 P0-1).
  session.beforeOwnerInput = (terminalId, data) => turns.guardOwnerInput(terminalId, data)
  // Keys written while the pane was still coming up, for a mirror that went before it did.
  if (fresh) session.once('unsent', (chunks: readonly string[]) => noteKeysLost(t.id, chunks))
  session.beforeMenuKeys = (terminalId, data) => turns.guardMenuKeys(terminalId, data)
  // Liveness: a registered id's lease generation is never tombstone-evicted,
  // so a rebound terminal cannot be mistaken for a dead one (Sol r9).
  defaultProducerLease().registerTerminal(t.id)
  // A terminal that dies before it is ready never booted: drop the pending
  // sample rather than leave it to time out. Registered only when a sample is
  // actually open — spawnTracked is called repeatedly for a REUSED session
  // (workspace switches), and an unconditional listener would pile up on it.
  if (timingBoot) session.once('exit', () => boots.cancel(sessionNameFor(t.id)))
  // A seat keeps the profile it started under until it is respawned: recorded
  // so the seat gate can tell when that is no longer what a spawn would write.
  if (served && servedCtx) {
    const seat = fresh && !session.reattached ? { terminalId: t.id, serviceId: servedCtx.serviceId, sandbox: servedCtx.sandbox, digest: served.profileDigest } : null
    // Recorded only when fresh; Magpie remote asks its gate afresh on every served start and end, a reattached one
    // included (magpie-remote/seat-gate.ts · trackServedSeat).
    trackServedSeat(seat, {
      record: (s) => seatLedger.record(s),
      // This record only: a respawn's new seat is recorded before the old exit fires.
      forget: (s) => seatLedger.forget(t.id, s),
      seatsChanged: () => magpieRemote.seatsChanged(),
      onExit: (run) => void session.once('exit', run)
    })
  }
  turns.track(session, command.trim().length > 0)
  recordSpawn(t.id, session)
  // Codex rollout bind (trace-sourced-context-final): the rollout file
  // appears seconds AFTER boot, so poll on a schedule, then keep a slow
  // retry tail until it binds (BIND_RETRY_TAIL_MS).
  // SPAWN-TIME successor probe, not only the quiet-pane watcher: a crash
  // recovery rotates the session while no pane exists, so by the time a pane
  // exists again the staleness watcher has nothing stale to notice.
  // resolveClaudeSessionId keeps a stored id merely because its file still
  // EXISTS — it never asks whether a newer file claims that file's uuids.
  // Measured on Conductor: 368/368 head uuids replayed into a successor and
  // the rail sat frozen until the binding was repointed by hand. So every
  // adopt asks the question too; the probe follows the chain to the newest
  // hop and refuses on every doubt, exactly as when a watcher raises it.
  if (harness) {
    // A card that came in bound follows its session if the harness moved it
    // (rotation, backtrack); an unbound one is bound once its file appears.
    const boundRef = t[harness.sessionField]
    if (boundRef) supportFor(FOLLOW_BOUND_SESSION, harness.id)?.(t.id)
    else bindAfterSpawn(harness, t, servedCtx)
  }
  // Session-bound terminals: the harness session file is the source of truth
  // for turn records — reconcile now (rebuilds legacy scraped records) and
  // keep reconciling so truncation and exact prompts flow through. The spec
  // is harness-generic (harness-integration-contract): any 'file'-capable
  // harness with a bound session ref gets durable history, not just Claude.
  watchSessionTurns(t.id)
  // A first prompt held while the card could not start goes in now, whichever way it came to start (review L7).
  if (fresh) deliverHeldPrompt(t.id)
  return ptys.get(t.id) !== undefined
}

type SpawnSubject = Parameters<typeof spawnTracked>[0]

/** A waking pane waits for its input box only where every input does (harness-input.ts). */
function wakeDrawn(session: PtySession): (() => boolean) | undefined {
  const input = inputFor(session.command ?? '')
  return input?.gatesEveryInput ? () => input.drawn(session.viewportText()) : undefined
}
type ServedSpawnPlace = NonNullable<ReturnType<typeof servedSpawnContexts.get>>

/** The line a (re)boot runs: the harness's own session resumed, or a fresh one bound. */
function launchLineFor(harness: HarnessEntry, t: SpawnSubject, command: string, servedCtx: ServedSpawnPlace | undefined): string {
  const bind = harness.bind
  switch (bind.kind) {
    case 'minted':
      return mintedLaunchLine(t, command)
    case 'pid-held':
      return pidHeldResumeLine(harness, t, command)
    case 'exclusive-dir':
      return exclusiveDirLaunchLine(t, command, servedCtx)
    case 'named':
      return namedLaunchLine(harness, t, command)
    default:
      return assertNeverBind(bind)
  }
}

/**
 * A 'named' harness boots on the card's own session name, minted on its first
 * boot and stored at once — so every later boot (a wake, a restart, a dead
 * pane) comes back into the same conversation (opencode: `--session <id>`).
 */
function namedLaunchLine(harness: HarnessEntry, t: SpawnSubject, command: string): string {
  const launch = namedLaunch(harness, command, t[harness.sessionField], { terminalId: t.id, cwd: t.cwd })
  if (!launch) return command
  if (launch.minted) {
    store.updateNodeUnsafe(t.id, { [harness.sessionField]: launch.key } as Partial<TerminalNodeData>)
    agents.setSessionRef(t.id, launch.key)
  }
  return launch.line
}

function assertNeverBind(bind: never): never {
  throw new Error(`unknown bind strategy: ${JSON.stringify(bind)}`)
}

/**
 * Resume the session the pane's process held open, as-is (codex: `codex
 * resume <uuid>`, uuid from the rollout filename, global opts kept before the
 * subcommand; opencode: `--session <id>`). Routed through resumeKey so the
 * stored ref is validated, never shelled raw (HIGH-2). No ref: a fresh boot.
 */
function pidHeldResumeLine(harness: HarnessEntry, t: SpawnSubject, command: string): string {
  const ref = t[harness.sessionField]
  const key = typeof ref === 'string' && ref.length > 0 ? harness.resumeKey(ref) : null
  return key ? harness.resumeCommand(command, key, { terminalId: t.id, cwd: t.cwd }) : command
}

function mintedLaunchLine(t: SpawnSubject, command: string): string {
  // Bind every Claude terminal to a known session id (adopting one already
  // baked into an older fork command) so session-file features — native
  // fork, resume after a dead tmux session — never guess which session
  // file is this terminal's. tmux reuses live sessions, so the effective
  // command only matters when the terminal actually (re)boots.
  // Resolve against what claude is REALLY running: a stored id whose file is
  // gone (minted for an already-live session tmux reattach never rebooted,
  // or orphaned by a cold reboot) is recovered from turn history rather than
  // resumed blind — otherwise the agent boots an empty conversation. Invalid
  // stored ids (e.g. planted via the unauthenticated node-update endpoint)
  // are dropped inside the resolver before reaching any path/command.
  // NOTE: a still-live tmux session is reattached by `new-session -A`, which
  // ignores this command — so resume only takes on a session that was killed
  // and recreated, never on one that merely detached.
  const resolved = resolveClaudeSessionId({
    command,
    cwd: t.cwd,
    storedId: t.claudeSessionId,
    turns: turns.history(t.id),
    // The pane's own process is the authority over any file (the 2026-09-06
    // adoption defect, claude-session-adoption.ts) — but ONLY from the warm
    // cache: a cold pane-pid lookup is a synchronous herdr child process,
    // and a fleet respawning at once would pay for one each. A card with no
    // cached pid resolves exactly as before and the oracle's boot retries
    // land the live answer seconds later.
    live: { panePid: panePids.isWarm(t.id) ? panePids.pidOf(t.id) : null }
  })
  const sessionId = dampedSpawnSession(t, resolved)
  if (t.claudeSessionId !== sessionId) {
    // Re-resolve = a transition (e.g. the stored id's file vanished after a
    // /clear): record the old binding on the lineage so the rail keeps the
    // earlier segment visible and rewind can still cut into it.
    if (t.claudeSessionId) rebinds.left(t.id, t.claudeSessionId)
    store.updateNodeUnsafe(t.id, withSessionLineage(t, sessionId))
  }
  // A session another LIVE claude process still holds cannot be resumed —
  // claude prints "currently running as a background agent … add
  // --fork-session" and exits. Nothing here noticed, so the pty booted, died
  // instantly, and the card reported READY over a black void (observed on
  // Forge, held by a leftover `claude bg-spare`). Forking branches off a copy
  // of the whole transcript, so the agent returns knowing what it knew; the
  // new id is picked up by the spawn-time rotation probe below, which records
  // the old one on the lineage so the rail keeps its history.
  const fork = planHeldSessionFork(
    claudeSpawnCommand(command, t.cwd, sessionId),
    sessionId,
    liveSessionHolders(),
    randomUUID
  )
  const effective = fork.command
  // Bind the copy only once it EXISTS. Naming it ourselves is what makes the
  // binding possible at all, but a still-live tmux session is reattached by
  // `new-session -A`, which ignores this command entirely — so the fork may
  // never run. Binding on intent pointed a node at a session file that was
  // never written, which is worse than the bug it was fixing: the rail had
  // nothing to read and the exact-context gate could no longer pass.
  if (fork.forkedTo) bindForkWhenWritten(t.id, sessionId, fork.forkedTo, t.cwd)
  return effective
}

function exclusiveDirLaunchLine(t: SpawnSubject, command: string, servedCtx: ServedSpawnPlace | undefined): string {
  // H4: wire the pi-bind machinery so the Pi preset actually uses it.
  // Every terminal gets an EXCLUSIVE session dir, so two Pi terminals in
  // the same cwd never share one session tree (the cross-agent race
  // pi-bind exists to eliminate). A node with a prior session in its dir
  // resumes it; otherwise a fresh session boots scoped to that dir.
  const binding = piLaunchBinding({
    command,
    cwd: t.cwd,
    terminalId: t.id,
    ...(servedCtx
      ? {
          sessionsRoot: path.join(servedCtx.sandbox, '.cookrew', 'pi-sessions'),
          agentDir: path.join(servedCtx.sandbox, '.pi', 'agent')
        }
      : {}),
    // An unbound node adopts an UNOWNED session from its own cwd scope
    // rather than booting fresh beside it. Ownership is checked here, not
    // in pi-bind, because only the store knows what every other node claims
    // — and that check is the whole reason this is not the most-recent
    // guess the exclusive-dir design exists to forbid.
    // Adoption is for a REATTACHED pane (one that was launched before the
    // exclusive-dir wiring and is still alive): its session sits in pi's
    // shared cwd dir and would otherwise never bind. A card being opened for
    // the first time has no pane yet and must start fresh — adoption here gave
    // brand-new agents an old stranger's conversation (owner, 2026-11-28: the
    // two new Pi cards opened on an August session).
    storedSessionId: t.piSessionId ?? (servedCtx || panePresence(t.id) !== true ? null : adoptablePiSession(t.id, t.cwd))
  })
  if (t.piSessionId !== binding.sessionId) {
    store.updateNodeUnsafe(t.id, { piSessionId: binding.sessionId })
  }
  return binding.command
}

/** Bind a card that booted with no session ref, once its session exists. */
function bindAfterSpawn(harness: HarnessEntry, t: SpawnSubject, servedCtx: ServedSpawnPlace | undefined): void {
  const bind = harness.bind
  switch (bind.kind) {
    case 'minted':
      // Named before boot (mintedLaunchLine); the oracle follows it from there.
      return
    case 'pid-held':
      return pollPidHeldBind(harness, bind.resolveByPid, t)
    case 'exclusive-dir':
      return pollExclusiveDirBind(t, servedCtx)
    case 'named':
      // Named before boot (namedLaunchLine): nothing to look for after it.
      return
    default:
      return assertNeverBind(bind)
  }
}

/**
 * DETERMINISTIC bind (EXACT-CONTEXT gate): the session is the file the
 * harness PROCESS holds open (lsof of the pane pid), never a most-recent
 * mtime guess — so it cannot grab a stray or cross-wire two agents. The file
 * appears seconds after boot (codex: at session start; opencode: at the
 * first turn), so poll on a schedule, then keep a slow retry tail until it
 * binds (BIND_RETRY_TAIL_MS, MEDIUM-3 — the lazy re-bind, not a single shot).
 */
function pollPidHeldBind(harness: HarnessEntry, resolveByPid: PidHeldBind['resolveByPid'], t: SpawnSubject): void {
  const field = harness.sessionField
  const attempt = (delays: number[]): void => {
    const delay = delays.length === 0 ? BIND_RETRY_TAIL_MS : delays[0]
    const next = (): void => attempt(delays.length === 0 ? [] : delays.slice(1))
    const unbound = (): boolean => {
      const node = store.nodeAcrossWorkspaces(t.id)?.node
      return node?.kind === 'terminal' && !(node as TerminalNodeData)[field]
    }
    setTimeout(async () => {
      try {
        if (!unbound()) return
        const pid = await ptys.agentPidSoon(t.id)
        const probe = await probeHeld(pid)
        // The card may have closed, or been bound, while the processes were read.
        if (!unbound()) return
        const ref = resolveByPid(pid, probe)
        if (!ref) return next() // not open yet
        // 1:1 authoritative: a session already owned by another node is never
        // reassignable (defense-in-depth; lsof already makes this 1:1).
        if (isRefOwned(store.terminalsAcross(), t.id, field, ref)) return next()
        store.updateNodeUnsafe(t.id, { [field]: ref } as Partial<TerminalNodeData>)
        agents.setSessionRef(t.id, ref)
        // Bound → durable turn history can start reconciling (registry-driven:
        // a no-op while the harness is scrape-only).
        watchSessionTurns(t.id)
      } catch (error) {
        console.error(`${HARNESS_CARDS[harness.id].name} session bind failed:`, error)
      }
    }, delay)
  }
  attempt([3000, 8000, 20000, 45000])
}

/**
 * Pi session bind: a FRESH boot has no session id yet — the file appears
 * once Pi starts, so poll on a schedule (same recipe as pid-held).
 * Resolution follows the LIVE pane's own launch, not the command we would
 * build today: a pane created before the exclusive-dir wiring is reattached
 * as-is by `new-session -A` and keeps writing to pi's shared cwd dir, and
 * scanning only the exclusive dir left such nodes forever unbound (their
 * rail degraded to PTY scrapes labelled '(recovered turn)'). Adoption from
 * the shared dir is gated on the pane's start window plus the 1:1 ownership
 * check, so no other agent's session can be taken.
 */
function pollExclusiveDirBind(t: SpawnSubject, servedCtx: ServedSpawnPlace | undefined): void {
  const attempt = (delays: number[]): void => {
    const delay = delays.length === 0 ? BIND_RETRY_TAIL_MS : delays[0]
    setTimeout(() => {
      try {
        const hit = store.nodeAcrossWorkspaces(t.id)
        if (!hit || hit.node.kind !== 'terminal') return
        if ((hit.node as TerminalNodeData).piSessionId) return
        const pane = ptys.paneLaunch(t.id)
        const session = resolvePiSessionByPane({
          cwd: t.cwd,
          terminalId: t.id,
          command: pane?.command ?? null,
          paneStartedAtMs: pane?.startedAtMs ?? null,
          // This card was launched by the spawn that called us, and that launch
          // passes its own --session-dir: the exclusive dir is the answer. A
          // pane's command is not reliable here (herdr reports none; the card's
          // stored command never holds the flag the launch added).
          exclusive: true,
          exclude: claimedPiSessions(t.id),
          // A SERVED pi writes its session under the SANDBOX roots (the
          // spawn passes them at line ~1145); scanning the owner's default
          // root here meant a served orch could answer forever and never
          // bind — no piSessionId, no file-backed turns, and every caller
          // ask died as "completed no file-backed agent turn" (the final
          // broken link of the paid-session line, 2026-08-27).
          ...(servedCtx
            ? {
                sessionsRoot: path.join(servedCtx.sandbox, '.cookrew', 'pi-sessions'),
                agentDir: path.join(servedCtx.sandbox, '.pi', 'agent')
              }
            : {})
        })
        if (!session) return void attempt(delays.length === 0 ? [] : delays.slice(1))
        store.updateNodeUnsafe(t.id, { piSessionId: session.id })
        agents.setSessionRef(t.id, session.id)
        // Session discovered → durable turn history can start reconciling.
        watchSessionTurns(t.id)
      } catch (error) {
        console.error('Pi session bind failed:', error)
      }
    }, delay)
  }
  attempt([3000, 8000, 20000, 45000])
}

/**
 * Follow a bound session the harness may have moved while nobody watched.
 * Keyed by every harness: one that keeps a single file per pane says so.
 */
const FOLLOW_BOUND_SESSION: PerHarness<(terminalId: string) => void> = {
  // SPAWN-TIME successor probe, not only the quiet-pane watcher: a crash
  // recovery rotates the session while no pane exists, so by the time a pane
  // exists again the staleness watcher has nothing stale to notice.
  // resolveClaudeSessionId keeps a stored id merely because its file still
  // EXISTS — it never asks whether a newer file claims that file's uuids.
  // Measured on Conductor: 368/368 head uuids replayed into a successor and
  // the rail sat frozen until the binding was repointed by hand. So every
  // adopt asks the question too; the probe follows the chain to the newest
  // hop and refuses on every doubt, exactly as when a watcher raises it.
  claude: (terminalId) => {
    void rebindRotatedClaudeSession(terminalId)
    // The process's own statement arrives once claude has booted and written
    // ~/.claude/sessions/<pid>.json — seconds after the pane exists. Ask on a
    // short schedule so a resume that minted a new id is bound before the
    // first turn, not at the next sweep.
    for (const delay of ORACLE_BOOT_DELAYS_MS) {
      setTimeout(() => void rebindRotatedClaudeSession(terminalId, 'oracle'), delay).unref()
    }
  },
  // An ALREADY-BOUND card may have been backtracked while nobody watched:
  // `codex resume` then writes the newest continuation, which can be days
  // old. Once the process has opened its rollout, look across the tree.
  codex: (terminalId) => {
    for (const delay of [8000, 45000]) {
      setTimeout(() => followMovedCodexRollout(terminalId, 'everywhere'), delay).unref()
    }
  },
  opencode: unsupported('one session file per pane: nothing moves it'),
  pi: unsupported('one session file per exclusive dir: nothing moves it'),
  // /clear, /new and /resume move these cards to another session: follow the
  // one their process now holds (followHeldSession), soon after a boot.
  agy: (terminalId) => followHeldSoon(terminalId),
  devin: (terminalId) => followHeldSoon(terminalId),
  dsh: (terminalId) => followHeldSoon(terminalId),
  alma: (terminalId) => followHeldSoon(terminalId)
}

function followHeldSoon(terminalId: string): void {
  for (const delay of [8000, 45000]) setTimeout(() => void followHeldSession(terminalId), delay).unref()
}

/**
 * The sweep's follow of a bound card, per harness: true when it handled the
 * card. `mayLookUp` spends the sweep's one cold pane-pid lookup.
 */
const SWEEP_FOLLOW: PerHarness<(terminalId: string, mayLookUp: () => boolean) => boolean> = {
  claude: (terminalId, mayLookUp) => {
    if (!mayLookUp()) return true
    void rebindRotatedClaudeSession(terminalId, 'oracle')
    return true
  },
  // Disk-only until a continuation of the bound rollout exists, so a quiet
  // fleet pays a few readdirs here, never a process lookup.
  codex: (terminalId) => {
    followMovedCodexRollout(terminalId)
    return true
  },
  opencode: unsupported('one session file per pane: nothing moves it'),
  pi: unsupported('one session file per exclusive dir: nothing moves it'),
  agy: (terminalId) => (void followHeldSession(terminalId, true), true),
  devin: (terminalId) => (void followHeldSession(terminalId, true), true),
  dsh: (terminalId) => (void followHeldSession(terminalId, true), true),
  alma: (terminalId) => (void followHeldSession(terminalId, true), true)
}

/**
 * What makes the sweep look a pid-held card's process up: a cheap disk sign
 * that it may have moved to another session. Keyed by every harness; one the
 * sweep never follows says so.
 */
const MOVED_HINT: PerHarness<(node: TerminalNodeData, bound: string) => boolean> = {
  claude: unsupported('the session oracle follows it (claude-session-oracle.ts)'),
  codex: unsupported('a continuation rollout on disk is the follow (codex-lineage.ts)'),
  opencode: unsupported('one session file per pane: nothing moves it'),
  pi: unsupported('one session file per exclusive dir: nothing moves it'),
  // One file read: agy's own folder index names another conversation.
  agy: (node, bound) => (agyLastConversation(node.cwd) ?? bound) !== bound,
  // One readdir: a session lock newer than the bound session's.
  devin: (_node, bound) => devinNewerLock(bound),
  // One readdir: a host transcript newer than the bound one (a /new).
  dsh: (_node, bound) => hostedNewerTranscript('dsh', bound),
  // One readdir: a host transcript newer than the bound one (a /new thread).
  alma: (_node, bound) => hostedNewerTranscript('alma', bound)
}

/** Cards whose processes are being read right now: one read each. */
const followingHeld = new Set<string>()

/**
 * The harness moved this card to another session (/clear, /new, /resume):
 * its process now holds that session's file. Follow it, never onto a session
 * another card owns. `hinted`: look the process up only when the harness's
 * MOVED_HINT says it may have moved. Pid-held harnesses only.
 */
async function followHeldSession(terminalId: string, hinted = false): Promise<void> {
  if (followingHeld.has(terminalId)) return
  followingHeld.add(terminalId)
  try {
    const hit = store.nodeAcrossWorkspaces(terminalId)
    if (!hit || hit.node.kind !== 'terminal') return
    const node = hit.node as TerminalNodeData
    const harness = harnessFor(node.command)
    if (!harness || harness.bind.kind !== 'pid-held') return
    const field = harness.sessionField
    const bound = node[field]
    if (typeof bound !== 'string' || harness.resumeKey(bound) === null) return
    const hint = supportFor(MOVED_HINT, harness.id)
    if (hinted && (!hint || !hint(node, bound))) return
    await panePids.warm(terminalId)
    const pid = panePids.pidOf(terminalId)
    const probe = await probeHeld(pid)
    // Closed, relaunched or bound anew while the processes were read: the next sweep asks again.
    const now = store.nodeAcrossWorkspaces(terminalId)?.node
    if (now?.kind !== 'terminal' || now.command !== node.command || (now as TerminalNodeData)[field] !== bound) return
    const held = harness.bind.resolveByPid(pid, probe)
    if (held === null || held === bound || harness.resumeKey(held) === null) return
    if (isRefOwned(store.terminalsAcross(), terminalId, field, held)) return
    store.updateNodeAcrossWorkspacesUnsafe(terminalId, { [field]: held } as Partial<TerminalNodeData>)
    agents.setSessionRef(terminalId, held)
    const spec = traces.watchSpec(terminalId)
    if (spec) {
      sessionSync.rebind(terminalId, spec.file, spec.parse)
      multiplexer()?.reportAgentSession?.(sessionNameFor(terminalId), spec.file)
    }
    store.withOpContext({ actor: 'agent' }, () =>
      store.recordEventIn(hit.workspaceId, 'terminal.session-rotated', terminalId, node.name, `${bound} → ${held}`)
    )
  } catch (error) {
    console.error(`Session follow failed for ${terminalId}:`, error)
  } finally {
    followingHeld.delete(terminalId)
  }
}

/** Claude sessions owned by OTHER terminals — current bindings AND lineage.
 *  Lineage counts: an earlier segment of another node's conversation is still
 *  its history, and adopting one would cross-wire two rails. */
function claimedClaudeSessions(selfId: string): ReadonlySet<string> {
  return new Set(
    store
      .terminalsAcross()
      .filter((node) => node.id !== selfId)
      .flatMap((node) => [
        ...(node.claudeSessionId ? [node.claudeSessionId] : []),
        ...(node.sessionLineage ?? [])
      ])
  )
}

const rotationProbes = new Set<string>()
/** Cross-wire refusals already logged: terminal → the live session refused. */
const claimedReported = new Map<string, string>()

/** Pane pids, one herdr lookup per pane lifetime (claude-session-oracle.ts). */
// shellPid, not panePid: the direct backend has no multiplexer to ask, and its
// pane's process IS the pty child. panePid answered null there, so no
// pid-held card (codex, opencode, agy) ever bound on the direct backend.
// A caller that can await asks beside the main thread first (warm): under herdr
// the waited-for lookup is two child processes.
const panePids = new PanePidCache(
  (terminalId) => ptys.agentPid(terminalId),
  processAlive,
  Date.now,
  PANE_PID_MISS_TTL_MS,
  (terminalId) => ptys.agentPidSoon(terminalId)
)

/**
 * Bindings a card has recently walked away from (rebind-damper.ts). A move
 * BACK onto one of them inside REBIND_BACKOFF_MS is the 2026-09-06 ping-pong
 * and is refused here, at both places a binding can change automatically.
 */
const rebinds = new RebindDamper()
/** Flaps already logged: terminal → the id whose re-adoption was refused. */
const flapReported = new Map<string, string>()

/** Report a refused ping-pong once per (card, session) pair, never per tick. */
function reportFlap(terminalId: string, name: string, sessionId: string): void {
  if (flapReported.get(terminalId) === sessionId) return
  flapReported.set(terminalId, sessionId)
  console.error(
    `Claude card ${name} (${terminalId.slice(0, 8)}) tried to bind back to session ` +
      `${sessionId.slice(0, 8)} it left moments ago; refused — a card that ping-pongs ` +
      'is a bug report, not a state machine (see rebind-damper.ts)'
  )
}

/**
 * The session a spawn may actually adopt.
 *
 * The resolver answers from files and from the live processes; this is the one
 * thing it cannot know — that the card was bound to `resolved` a moment ago and
 * something moved it off. Re-adopting it now is the flap, so the incumbent
 * binding is kept and the refusal is logged once. A genuine rotation names a
 * session the card has never left and is never damped.
 */
function dampedSpawnSession(
  t: { id: string; claudeSessionId?: string | null },
  resolved: string
): string {
  const stored = t.claudeSessionId
  if (!stored || stored === resolved || rebinds.allows(t.id, resolved)) return resolved
  reportFlap(t.id, store.nodeAcrossWorkspaces(t.id)?.node.name ?? t.id.slice(0, 8), resolved)
  return stored
}

/**
 * THE CHECKPOINT ⇔ LIVE-TRANSCRIPT SWEEP. Every live Claude card is held to
 * the invariant in claude-session-oracle.ts on a slow clock: the binding the
 * rail reads from is the session the pane's process reports. Oracle only —
 * no directory scan — so a fleet of quiet cards costs one readdir and a few
 * tiny reads per sweep, and a card whose process has moved house is rebound
 * within ORACLE_SWEEP_MS instead of the 33 hours measured on 2026-09-05.
 */
/** A pane that went with nobody attached: tmux may have kept what happened (pane-exit.ts). */
function noteDetachedDeath(id: string): void {
  const record = takePaneExit(ptys.runtimeDir, sessionNameFor(id))
  const entry = agents.lookup(id)
  const failure =
    record && entry
      ? exitFailure({
          name: commandWord(entry.command) ?? entry.name,
          agent: entry.command.trim().length > 0,
          exitCode: record.exitCode,
          signal: record.signal,
          tail: record.tail,
          ranMs: Number.POSITIVE_INFINITY,
          reattached: true
        })
      : null
  if (failure) noteLaunchFailure(id, failure, false)
  else agents.deactivate(id)
}

/**
 * THE REGISTRY OUTLIVES NOTHING IT DESCRIBES (agent-reconcile.ts).
 *
 * `active` flips only on an explicit dismiss/kill/exit event, so a pane lost
 * without one — a herdr restart, a dead login session, a crash — leaves a
 * card claiming to be a resting agent with a prompt box. Measured 2026-10-31:
 * Beacon had eight such entries, the oldest sixteen weeks old.
 *
 * One multiplexer listing per sweep, asked for beside the main thread, and
 * NOTHING is marked when the multiplexer cannot be seen or its listing cannot
 * be read: blindness is not absence (sweepStaleAgents).
 */
async function reconcileAgentLiveness(): Promise<void> {
  void refreshLaunchBlocks(store.focusedId)
  try {
    const mux = multiplexer()
    if (!mux?.available()) return
    const stale = await sweepStaleAgents({
      entries: () => agents.list(),
      sessions: liveNow,
      attached: (id) => ptys.get(id) !== undefined,
      sessionNameFor,
      exempt: (e) => isServedWorkspace(e.workspaceId)
    })
    for (const id of stale) noteDetachedDeath(id)
    if (stale.length > 0) {
      console.error(`Reconciled ${stale.length} stale agent entr${stale.length === 1 ? 'y' : 'ies'}`)
    }
  } catch (error) {
    console.error('Agent liveness reconcile failed:', error)
  }
}
const livenessSweep = setInterval(reconcileAgentLiveness, 5 * 60_000)
livenessSweep.unref()
setTimeout(reconcileAgentLiveness, 30_000).unref()

/**
 * IDLE SLEEP (agent-sleep.ts). Owner, 2026-10-31: keep the TUI, stop paying
 * for it while nobody uses it. A Claude agent with no turn, no viewer, no
 * input and no draft in its box for COOKREW_IDLE_SLEEP_MS (default an hour,
 * 0 = off) is NOMINATED; it sleeps only when Claude's own record agrees
 * (agent-sleep-evidence.ts — 2026-11-01, mid-turn agents were being ended).
 * Its conversation stays on disk and the next ask, dispatch, quick reply,
 * phone message or LIVE resumes it.
 *
 * Claude only, on purpose: its wake is proven (Harden, twice, 2026-10-31) and
 * resumes the exact session. Codex's wake depends on the herdr session being
 * able to start codex at all — until it can, a sleeping Codex card would be a
 * card nobody can wake.
 */
const IDLE_SLEEP_MS = idleSleepMsFrom(process.env.COOKREW_IDLE_SLEEP_MS)
const idleSleep = new IdleSleep(IDLE_SLEEP_MS)

/** One sweep old: the read is async and the sweep it steers is on a minute clock. */
let machinePressure: PressureLevel = 'normal'

async function readMachinePressure(): Promise<void> {
  const memory = await readMachineMemory()
  if (!memory) return
  const level = pressureOf(memory)
  if (level === machinePressure) return
  console.error(`[cookrew] machine pressure ${machinePressure} -> ${level}: swap ${Math.round(memory.swapUsedMb)} MB`)
  machinePressure = level
}

/**
 * "THERE MAY BE A DRAFT IN ITS BOX" IS WRITTEN DOWN AND NEVER RUNS OUT
 * (input-provenance.ts · owner-dirty), restarts included. For an ask that is
 * right; for sleep it kept 13 idle agents awake for up to 17 days while the Mac
 * paged (owner 12-25), and 8 of the 9 boxes read were empty. So a mark older
 * than this sweep's window does not count as typing, and confirmSleep reads the
 * box itself before anything ends.
 */
function oldDraftMark(id: string): boolean {
  const lease = defaultProducerLease()
  if (lease.holderOf(id) !== null) return false
  const mark = lease.provenanceDetail(id)
  return mark?.kind === 'owner-dirty' && Date.now() - mark.markedAt >= sleepWindowMs(machinePressure, IDLE_SLEEP_MS)
}

/** The pane as it stands now, whether or not a mirror is attached. */
async function paneScreen(id: string): Promise<string | null> {
  const mux = multiplexer()
  const name = sessionNameFor(id)
  return (mux?.captureAsync ? await mux.captureAsync(name) : mux?.capture(name)) ?? null
}

/** Its box, read off the pane, is drawn and empty. No pane, or no box in it: not empty. */
async function boxReadsEmpty(id: string): Promise<boolean> {
  const screen = await paneScreen(id)
  return screen !== null && claudeBoxEmpty(screen)
}

/** The mark of a draft that is no longer in this agent's box, dropped (box-free.ts). */
const dropOldDraftMark = async (id: string): Promise<boolean> => {
  const lease = defaultProducerLease()
  const drop = (): Promise<boolean> => dropOldMark(id, {
    marked: (at) => lease.isOwnerEditing(at),
    held: (at) => lease.holderOf(at) !== null,
    draft: (at) => turns.hasDraft(at),
    screen: paneScreen,
    gone: (at) => liveNow().then((live) => !live.has(sessionNameFor(at)), () => false),
    drop: (at) => lease.clearOwnerEditingProven(at)
  })
  if (await drop()) return true
  // A pane kept without its agent shows a shell, no box. The message would wake it anyway, and the
  // agent's new process is what lets the mark go (dead-box.ts).
  if (ptys.get(id) || agentStatus(sessionNameFor(id)) !== null) return false
  if ((await wakeAgent(id)) === undefined) return false
  return !turns.ownerComposing(id) || (await drop())
}

/** A person's unsent text in this agent's box (box-free.ts). */
const personsTextIn = (id: string): Promise<boolean | 'unread'> =>
  boxTaken(id, {
    composing: (at) => turns.ownerComposing(at),
    draft: (at) => turns.hasDraft(at),
    screen: paneScreen,
    wordsLeft: (at, screen) => turns.ownerWordsLeft(at, screen)
  })

/** A person's words whose Enter the agent took for a line break (stuck-send.ts). */
const stuckSends = new StuckSends({
  screen: paneScreen,
  free: (id) => {
    const session = ptys.get(id)
    const mayPress =
      turns.phaseOf(id) !== 'waiting' &&
      !turns.hasArmedDispatch(id) &&
      !turns.ownerComposing(id) &&
      defaultProducerLease().holderOf(id) === null
    return session && mayPress ? { mirror: session.viewportText() } : null
  },
  enter: async (id) => {
    const session = ptys.get(id)
    if (session) await ownerSubmit(session, '\r')
  },
  gone: (id) => turns.dropDraft(id),
  left: (id, sent) => {
    const takenBack = turns.takeBackSent(id, sent)
    const hit = store.nodeAcrossWorkspaces(id)
    if (hit) {
      store.withOpContext({ actor: 'agent' }, () =>
        store.recordEventIn(hit.workspaceId, 'terminal.words-unsent', id, hit.node.name, leftWords(takenBack))
      )
    }
    return takenBack
  }
})
turns.on('typed', ({ terminalId }) => stuckSends.typed(terminalId))
turns.on('owner-sent', ({ terminalId, sent }) => stuckSends.sent(terminalId, sent))

/** Anything that means a person or a turn is using this agent right now. */
function agentBusyWhy(id: string): string | null {
  if (lazyTerminals.viewerCount(id) > 0) return 'viewer'
  if (turns.inTurn(id)) return 'in a turn'
  if (turns.ownerComposing(id) && !oldDraftMark(id)) return 'owner composing'
  return agentStatus(sessionNameFor(id)) === 'working' ? 'herdr says working' : null
}

function agentBusy(id: string): boolean {
  return agentBusyWhy(id) !== null
}

/** What the evidence last said about a nominee it kept awake. */
const sleepHolds = new Map<string, string>()
const SLEEP_REPORT_FILE = path.join(cookrewHome(), 'sleep-sweep.json')

function reportSleepSweep(
  running: readonly TerminalNodeData[],
  facts: readonly SleepFacts[],
  nominated: ReadonlySet<string>,
  windowMs: number
): void {
  const cards = running.map((node, index) => ({
    id: node.id,
    name: node.name,
    why: reasonAwake(facts[index], agentBusyWhy(node.id), sleepHolds.get(node.id) ?? null, nominated.has(node.id))
  }))
  writeSleepReport(SLEEP_REPORT_FILE, sleepReport({ at: Date.now(), pressure: machinePressure, windowMs, cards }))
}

// What was read of each session file (its last continuation marker, its prompt keys) is
// kept across a restart: the first sweep of a run read 1.3 GB of them again on the main
// thread. COOKREW_KEEP_SCANS=0 keeps nothing: every restart reads every file again.
if (process.env.COOKREW_KEEP_SCANS !== '0') keepSessionScans(path.join(cookrewHome(), 'session-scans.json'))

/**
 * Whether the card's own conversation can be resumed. A session filed under
 * another directory is resumable too: the spawn moves the card there first
 * (claudeCwdRepair), so it is not a lost one.
 */
function sleepResumable(n: TerminalNodeData, live?: LiveClaudeView): boolean {
  return (
    harnessHas('idleSleep', n.command) &&
    !!n.claudeSessionId &&
    (canRestoreExact(n, live) || claudeCwdRepair({ cwd: n.cwd, sessionId: n.claudeSessionId }) !== null)
  )
}

let sweepingSleep = false

/** One multiplexer listing per sweep — the same price as the liveness sweep. */
async function sleepSweep(): Promise<void> {
  if (IDLE_SLEEP_MS <= 0 || sweepingSleep) return
  sweepingSleep = true
  void readMachinePressure()
  try {
    const windowMs = sleepWindowMs(machinePressure, IDLE_SLEEP_MS)
    const mux = multiplexer()
    if (!mux?.available()) return
    const inView = mux.sessionsInViewAsync
      ? await mux.sessionsInViewAsync()
      : { sessions: mux.listSessions(), focused: mux.focusedSessions?.() ?? [] }
    const sessions = new Set(inView.sessions)
    // A pane focused in herdr itself (the owner's own client, Alma on the
    // phone) has a person at it that Cookrew's viewer count cannot see.
    const focused = new Set(inView.focused)
    const inPanes = (): TerminalNodeData[] => store.terminalsAcross().filter((n) => sessions.has(sessionNameFor(n.id)))
    // Read from the cards' session files, a whole file the first time one is asked
    // (a restart, a new card): asked between turns of the loop, so that sweep is
    // many short holds of the thread and not one of seconds. Everything else is
    // asked after it, at one instant, of the cards there are then.
    // The live claude records are read once for the sweep (sleep-resumable.ts).
    const resumable = await resumableCards(inPanes(), (): LiveClaudeView => ({ holders: liveSessionHolders() }), sleepResumable)
    const running = inPanes()
    const facts = running.map((n) => ({
      id: n.id,
      resumable: resumable.get(n.id) ?? sleepResumable(n),
      served: n.servedSession != null || ptys.isServed(n.id) || isServedWorkspace(store.ownerOf(n.id)),
      busy: agentBusy(n.id) || focused.has(sessionNameFor(n.id))
    }))
    const due = idleSleep.due(facts, Date.now(), windowMs)
    reportSleepSweep(running, facts, new Set(due), windowMs)
    if (due.length > 0) void confirmSleep(due, windowMs)
  } catch (error) {
    console.error('Idle sleep sweep failed:', error)
  } finally {
    sweepingSleep = false
  }
}

let confirmingSleep = false

/**
 * The clock nominated these; the agent's own process decides. Claude must say
 * idle, nothing it started may still be running, and its newest sign of life
 * (status change, transcript or subagent write, a loop's next wakeup) must be
 * a whole window old. Otherwise the window restarts from that sign of life.
 */
async function confirmSleep(due: readonly string[], windowMs: number): Promise<void> {
  if (confirmingSleep) return
  confirmingSleep = true
  try {
    const procs = await readProcTable()
    let coldLookups = 0
    for (const id of due) {
      const node = store.nodeAcrossWorkspaces(id)?.node
      if (!node || node.kind !== 'terminal' || !node.claudeSessionId) continue
      // Left nominated: the next sweep warms it, a minute later.
      if (!panePids.isWarm(id)) {
        if (coldLookups++ >= sleepColdLookups(machinePressure)) continue
        await panePids.warm(id)
        // The card may have gone, or moved to another session, while its pane was asked.
        const still = store.nodeAcrossWorkspaces(id)?.node
        if (still?.kind !== 'terminal' || still.claudeSessionId !== node.claudeSessionId) continue
      }
      const holders = liveSessionHolders()
      const now = Date.now()
      const holder = paneHolder(panePids.pidOf(id), holders, node.cwd, realCwd, node.claudeSessionId)
      if (sessionMoved(holder, node.claudeSessionId)) {
        sleepHolds.set(id, 'pane runs another session')
        idleSleep.restart(id, now)
        continue
      }
      const transcript = locateClaudeSessionFile(node.cwd, node.claudeSessionId)
      const evidence = await gatherSleepEvidence({ holder, holders, procs, transcript, now })
      const quiet = quietSince(evidence, now)
      if (now - quiet.at < windowMs) {
        sleepHolds.set(id, quiet.why)
        idleSleep.restart(id, quiet.at)
        continue
      }
      if (await cronArmedIn(transcript, now)) {
        sleepHolds.set(id, 'a recurring cron is armed')
        idleSleep.restart(id, now)
        continue
      }
      if (turns.ownerComposing(id) && !(await boxReadsEmpty(id))) {
        sleepHolds.set(id, 'a draft in its box')
        idleSleep.restart(id, now)
        continue
      }
      sleepHolds.delete(id)
      putAgentToSleep(id, now - quiet.at)
    }
  } catch (error) {
    console.error('Idle sleep confirm failed:', error)
  } finally {
    confirmingSleep = false
  }
}
const sleepSweepTimer = setInterval(() => void sleepSweep(), 60_000)
sleepSweepTimer.unref()

/**
 * Once a day, give back the node_modules of worktrees whose work is already on
 * the base branch (worktree-trim.ts) in every repo a card works in. 233
 * worktrees and 49 GB on 2026-12-10, with nothing ever ending one.
 */
async function worktreeTrimSweep(): Promise<void> {
  const stamp = path.join(cookrewHome(), 'worktree-trim-started')
  if (!sweepDue(stamp, Date.now())) return
  markSweepStarted(stamp, Date.now())
  try {
    const gitRunner = { run: (cwd: string, args: string[]) => runGit(cwd, args, 60_000) }
    const cwds = store
      .allTerminalIds()
      .map((id) => store.nodeAcrossWorkspaces(id)?.node)
      .flatMap((node) => (node?.kind === 'terminal' && typeof node.cwd === 'string' ? [node.cwd] : []))
    for (const main of await mainTreesOf(gitRunner, cwds)) {
      const { trimmed } = await trimRepoWorktrees(main, Date.now(), { git: gitRunner })
      if (trimmed.length > 0) console.error(`[cookrew] worktree trim: removed node_modules from ${trimmed.length} merged worktree(s) of ${main}`)
    }
  } catch (error) {
    console.error('worktree trim failed:', error)
  }
}
setTimeout(() => void worktreeTrimSweep(), 10 * 60_000).unref()
setInterval(() => void worktreeTrimSweep(), 6 * 3_600_000).unref()

/** Old enough to be a leak, and clientless for long enough to not be a pause. */
const HEADLESS_LEAK_AGE_MS = 2 * 60 * 60_000
const HEADLESS_LEAK_QUIET_MS = 60 * 60_000
const headlessReaper = new HeadlessReaper(HEADLESS_LEAK_AGE_MS, HEADLESS_LEAK_QUIET_MS)

async function headlessLeakSweep(): Promise<void> {
  const killed = await headlessReaper.sweep(Date.now())
  if (killed.length > 0) console.error(`[cookrew] stopped ${killed.length} headless browser(s) nobody was driving`)
}
const headlessLeakTimer = setInterval(() => void headlessLeakSweep(), 10 * 60_000)
headlessLeakTimer.unref()

/**
 * End an idle agent's process and nothing else: the node, its wires, its
 * session id and its turn history all stay, so the wake is a plain resume.
 * Asked once more at the moment of the act — a turn can start inside the
 * sweep's minute.
 */
function putAgentToSleep(id: string, quietMs: number): void {
  const node = store.nodeAcrossWorkspaces(id)?.node
  if (!node || node.kind !== 'terminal' || agentBusy(id)) return
  // Nomination read focus up to a pass ago, and a pass can run long.
  if (multiplexer()?.focusedSessions?.().includes(sessionNameFor(id))) return
  lazyTerminals.forget(id)
  sessionSync.unwatch(id)
  herdrPhases.forget(id, true)
  turns.untrack(id)
  ptys.killSoon(id)
  agents.deactivate(id)
  idleSleep.markAsleep(id)
  const minutes = Math.round(quietMs / 60_000)
  store.withOpContext({ actor: 'agent' }, () =>
    store.recordEvent(
      'terminal.asleep',
      id,
      node.name,
      `idle ${minutes} min${machinePressure === 'normal' ? '' : ` (memory pressure ${machinePressure})`}; wakes on the next ask, reply or LIVE`
    )
  )
}

/**
 * Wakes an agent that has no running mirror (agent-wake.ts): one the idle
 * sweep slept, and any other card shown offline — the app restarted since it
 * slept, its pane was closed, herdr restarted. A cold agent resumes its own
 * session; a pane herdr still holds is only re-attached.
 */
/** Does the multiplexer still hold this terminal's pane (whether or not a mirror is attached)? */
function paneAlive(id: string): boolean {
  const mux = multiplexer()
  const name = sessionNameFor(id)
  if (mux instanceof HerdrHostMultiplexer) return mux.sessionExistsCached(name)
  return mux?.sessionExists(name) === true
}

/** Keys that reached no process, whoever held them (the waker, or a mirror whose pane never came up). */
function noteKeysLost(id: string, chunks: readonly string[]): void {
  if (chunks.length === 0) return
  if (chunks.some((chunk) => /[\r\n]/.test(chunk))) return noteInputLost(id)
  // Keys with no Enter are a draft on its way, and the box still has it. Only
  // its line has to hear (live-line.ts): it would count them as typed.
  const hit = store.nodeAcrossWorkspaces(id)
  if (hit) store.recordEventIn(hit.workspaceId, 'terminal.keys-lost', id, hit.node.name)
}

/** Words that reached no process: the box takes them back, and everyone else hears why. */
function noteInputLost(id: string): void {
  const hit = store.nodeAcrossWorkspaces(id)
  const failure = agents.lookup(id)?.failure
  store.withOpContext({ actor: 'agent' }, () =>
    store.recordEventIn(
      hit?.workspaceId ?? store.focusedId,
      'terminal.input-lost',
      id,
      hit?.node.name ?? id,
      failure ? `${failure.why} ${failure.fix}` : 'it is offline and would not start — the prompt was not delivered'
    )
  )
}

const waker = new AgentWaker<PtySession>({
  session: (id) => ptys.get(id),
  isTerminal: (id) => store.nodeAcrossWorkspaces(id)?.node.kind === 'terminal',
  paneAlive,
  boot: (id) => ensureTerminalMirror(id),
  // The boot runs beside the main thread: whether it started the agent is known once the mirror is attached.
  attached: (session) => session.whenAttached(),
  // A husk herdr restored is alive to paneAlive; the boot that just resumed its
  // agent is what makes it a cold start (herdr-conf.ts turns herdr's own resume off).
  booted: (id, since) => (multiplexer()?.lastBootAt?.(sessionNameFor(id)) ?? -Infinity) >= since,
  // A respawned TUI paints its resumed transcript and swallows the CRs sent
  // meanwhile (ask-cold-start); Claude can also sit silent before drawing
  // anything, so a Claude session waits for its input box as well.
  ready: (session) =>
    waitForReady(session, {
      drawn: wakeDrawn(session),
      gone: () => ptys.get(session.terminalId) !== session
    }),
  sleep: { take: (id) => idleSleep.takeAsleep(id), mark: (id) => idleSleep.markAsleep(id) },
  // Never a silent drop (Sol r8): the words went nowhere, so say so.
  lost: (id, chunks) => noteKeysLost(id, chunks),
  warn: (message) => console.warn(message)
})

/**
 * Bring back an agent that is not running, resolving with its session once it
 * takes input. Undefined when the id is no terminal card or it would not start.
 */
/**
 * A ROOM'S HANDOVER, TYPED AS A PERSON'S WORDS ARE (QA 0.8.210/212, logs of a live sandbox): on a
 * sandbox an idle agent's dispatch went by herdr, which answered "done" in milliseconds with nothing
 * typed; the dispatch then stood "running" and held every later @ of the room's members behind it.
 * The owner's own words, typed, always arrived. So a sandbox's loose take wakes the agent and pastes
 * the words with Enter (the same primitive the dispatch's typed fallback uses, which delivered every
 * take before): a busy agent takes them when it gets to them, as it does a person's. A dispatch
 * stays where the owner has words in the agent's box (they would mix) and on personal machines.
 */
async function typedHandover(terminalId: string, text: string): Promise<{ status: number; body: unknown }> {
  const session = (await wakeAgent(terminalId).catch(() => undefined)) ?? ptys.get(terminalId)
  if (!session) return { status: 503, body: { error: 'unreachable' } }
  const outcome = await pasteAndSubmit(session, text)
  return outcome === 'submitted'
    ? { status: 202, body: { dispatchId: `typed-${randomUUID()}`, queued: false } }
    : { status: 409, body: { error: 'The words could not be typed just now' } }
}

function wakeAgent(id: string): Promise<PtySession | undefined> {
  // Every caller types a whole message: it goes in after the keys held during the wake.
  return waker.wakeSettled(id)
}

const oracleSweep = setInterval(() => {
  // A cold pane-pid lookup is a synchronous herdr child process, so a tick
  // spends a bounded TIME on them (mayLookUpCold): a fleet that all boots at
  // once warms up over a few sweeps instead of stalling the main thread for
  // the whole fleet in one go, and not over half an hour either.
  let coldLookups = 0
  const sweepStart = Date.now()
  const mayLookUp = (id: string): boolean => {
    if (panePids.isWarm(id)) return true
    if (!mayLookUpCold(coldLookups, Date.now() - sweepStart)) return false
    coldLookups++
    return true
  }
  for (const node of store.terminalsAcross()) {
    // A pane herdr still holds counts even with no mirror attached here: the
    // app attaches lazily, so after a restart most live cards have none, and a
    // card bound to the wrong session was never put right (2026-12-21).
    if (!oracleSweepCovers(ptys.get(node.id) !== undefined, () => paneAlive(node.id))) continue
    const harness = harnessFor(node.command)
    if (!harness || !node[harness.sessionField]) continue
    const follow = supportFor(SWEEP_FOLLOW, harness.id)
    if (follow?.(node.id, () => mayLookUp(node.id))) continue
  }
  // Then retract phases herdr no longer stands behind — the silences it
  // never sends as events (feed down, a retraction to unknown, a pane that
  // went away). LAST, so a listener that throws cannot cost the oracle its
  // sweep; the walk is the same memoized terminalsAcross() plus map reads.
  syncBackendPhases()
}, ORACLE_SWEEP_MS)
oracleSweep.unref()

/**
 * Bring a Claude card's binding back to the session its pane is writing.
 *
 * ORACLE FIRST: the pane's process says which session it holds
 * (~/.claude/sessions/<pid>.json). When it agrees with the binding there is
 * nothing to scan; when it names another session, that is the answer and it
 * lands synchronously — no head reads, no inference. Only when the process
 * has no statement (older claude, no pane yet, a pane that died) does the
 * directory scan run, and only in 'scan' mode: the sweep and the boot
 * retries never pay for a scan on a card that is merely quiet.
 */
async function rebindRotatedClaudeSession(
  terminalId: string,
  mode: 'scan' | 'oracle' = 'scan'
): Promise<void> {
  try {
    // The pane's pid is asked beside the main thread when it is not in memory
    // yet (once per pane's life), BEFORE the card is read: everything below
    // still runs in one JS turn, on what is true after the answer.
    if (!panePids.isWarm(terminalId)) await panePids.warm(terminalId)
    const hit = store.nodeAcrossWorkspaces(terminalId)
    if (!hit || hit.node.kind !== 'terminal') return
    const node = hit.node as TerminalNodeData
    if (!isClaudeCommand(node.command)) return
    const bound = node.claudeSessionId
    if (!bound) return
    // The oracle is NOT behind the single-flight guard: it answers in this
    // same JS turn, and an answer must be free to land while a slow scan for
    // the same card is still reading heads — the scan's own commit is then
    // refused as 'binding-moved', which is the right outcome.
    const live = liveSessionOfPane(panePids.pidOf(terminalId), liveSessionHolders(), node.cwd)
    const verdict = oracleVerdict(bound, live, claimedClaudeSessions(terminalId))
    if (verdict === 'agree') return
    if (verdict === 'claimed' && live) {
      // Once per (card, session) pair, not once per sweep tick.
      if (claimedReported.get(terminalId) !== live.sessionId) {
        claimedReported.set(terminalId, live.sessionId)
        console.error(
          `Claude card ${node.name} (${terminalId.slice(0, 8)}) writes session ${live.sessionId.slice(0, 8)} that another card owns; binding left on ${bound.slice(0, 8)}`
        )
      }
      return
    }
    if (verdict === 'rebind' && live) {
      // Bind only a file that exists: the record precedes the first write by
      // a moment, and a watch on a name with no file behind it is the bug the
      // fork path already fixed once. The next sweep lands it.
      if (!existsSync(claudeSessionFile(node.cwd, live.sessionId))) return
      commitRotatedClaudeSession(terminalId, bound, [live.sessionId])
      return
    }
    if (mode === 'oracle') return
    // Single-flight per terminal for the SCAN: never stack probes. The sync
    // reports once per stale window, but a window can close while the
    // previous probe's bytes are still in flight, and two probes racing to
    // commit the same chain is a race with nothing to win.
    if (rotationProbes.has(terminalId)) return
    rotationProbes.add(terminalId)
    let chain: string[] | null
    try {
      chain = await resolveRotationChain({
        cwd: node.cwd,
        sessionId: bound,
        claimed: claimedClaudeSessions(terminalId)
      })
    } finally {
      rotationProbes.delete(terminalId)
    }
    if (chain === null) return
    // ---- last await is above this line; the commit re-reads and lands ----
    commitRotatedClaudeSession(terminalId, bound, chain)
  } catch (error) {
    console.error('Claude session rotation rebind failed:', error)
  }
}

/**
 * Land a proven rotation chain on the node — SYNCHRONOUSLY, and only if the
 * store still says what the probe assumed. Every fact is re-read here rather
 * than carried across the await: the node itself (it may have been killed or
 * repurposed), its binding (it may have been rebound by recover, fork or
 * another probe) and every other node's claims incl. lineage (a peer may have
 * taken a hop while we were reading). MUST NOT become async — see
 * rotationCommitVerdict.
 */
function commitRotatedClaudeSession(
  terminalId: string,
  bound: string,
  chain: readonly string[]
): void {
  const hit = store.nodeAcrossWorkspaces(terminalId)
  if (!hit || hit.node.kind !== 'terminal') return
  const node = hit.node as TerminalNodeData
  if (!isClaudeCommand(node.command)) return
  const verdict = rotationCommitVerdict({
    boundBefore: bound,
    boundNow: node.claudeSessionId,
    chain,
    claimed: claimedClaudeSessions(terminalId)
  })
  if (verdict !== 'commit') return
  const rotated = chain[chain.length - 1]
  // THE DAMPER (2026-09-06). Every automatic rebind lands here, so this is
  // where a return to an id the card just left is refused: a conversation only
  // moves forward, and a move back is two mechanisms disagreeing. The refusal
  // leaves the binding exactly where it is — the card keeps reading the session
  // it is on — and the window closes on its own.
  if (!rebinds.allows(terminalId, rotated)) {
    reportFlap(terminalId, node.name, rotated)
    return
  }
  // Every id the card passes through is one it LEFT — an intermediate hop is
  // as wrong a place to come back to as the id we started from.
  for (const left of [bound, ...chain.slice(0, -1)]) rebinds.left(terminalId, left)
  // Folded hop by hop so EVERY session the agent passed through lands on
  // the lineage: the rail keeps each earlier segment behind its own clear
  // marker, and cross-clear rewind can still cut into them.
  const patch = chain.reduce(
    withSessionLineage,
    {
      claudeSessionId: node.claudeSessionId,
      sessionLineage: node.sessionLineage
    } as Pick<TerminalNodeData, 'claudeSessionId' | 'sessionLineage'>
  )
  store.updateNodeAcrossWorkspacesUnsafe(terminalId, patch)
  agents.setSessionRef(terminalId, rotated)
  // A compaction can drop the session role's message: it goes in again (role-give.ts).
  roleService.compacted(terminalId)
  // The successor file is the durable record now. MIGRATE the observer —
  // rebind swaps the file while the pin count, subscriber count and drain
  // state survive (an unwatch would wipe them: a background dispatch would
  // lose its pin and the fresh watch would never drain — Sol r2).
  // Deliberately NOT interrupting an open dispatch here: a rotation is the
  // SAME conversation continuing in a new file — the armed stamp (prompt
  // identity + armedAt) survives, and the successor's tail is exactly where
  // the dispatched turn will land. The observer migrates; the record lives.
  const spec = traces.watchSpec(terminalId)
  if (spec) {
    sessionSync.rebind(terminalId, spec.file, spec.parse)
    multiplexer()?.reportAgentSession?.(sessionNameFor(terminalId), spec.file)
  } else {
    sessionSync.unwatch(terminalId)
  }
  store.withOpContext({ actor: 'agent' }, () =>
    store.recordEventIn(
      hit.workspaceId,
      'terminal.session-rotated',
      terminalId,
      node.name,
      `${bound.slice(0, 8)} → ${rotated.slice(0, 8)}`
    )
  )
}

/**
 * Move a Codex card onto the rollout its process moved to.
 *
 * A Codex backtrack (Esc-Esc edit) keeps the thread but writes every later
 * turn to a NEW rollout that continues a prefix of the old one
 * (codex-lineage.ts). The spawn bind only ever binds an UNBOUND card, so
 * without this the card stays on the abandoned file and CHAT freezes on the
 * exchange the backtrack dropped (Theme System, 2026-11-13).
 *
 * Same migration as a Claude rotation: the ref lands on the node, the
 * observer is REBOUND (pins, subscribers and drain state survive), and the
 * move is recorded. The stream needs nothing: its chain is the bound file,
 * and its read-repair already answers a cursor whose file left the chain.
 */
function followMovedCodexRollout(
  terminalId: string,
  scope: 'recent' | 'everywhere' = 'recent'
): void {
  try {
    const hit = store.nodeAcrossWorkspaces(terminalId)
    if (!hit || hit.node.kind !== 'terminal') return
    const node = hit.node as TerminalNodeData
    if (!isCodexCommand(node.command)) return
    const bound = validCodexSessionRef(node.codexSessionRef)
    const moved = codexRolloutToFollow(
      {
        bound,
        held: () => resolveCodexRolloutByPid(panePids.pidOf(terminalId)),
        ownedElsewhere: (file) =>
          isRefOwned(store.terminalsAcross(), terminalId, 'codexSessionRef', file)
      },
      { everywhere: scope === 'everywhere' }
    )
    if (moved === null || bound === null) return
    store.updateNodeAcrossWorkspacesUnsafe(terminalId, { codexSessionRef: moved })
    agents.setSessionRef(terminalId, moved)
    const spec = traces.watchSpec(terminalId)
    if (spec) {
      sessionSync.rebind(terminalId, spec.file, spec.parse)
      multiplexer()?.reportAgentSession?.(sessionNameFor(terminalId), spec.file)
    }
    store.withOpContext({ actor: 'agent' }, () =>
      store.recordEventIn(
        hit.workspaceId,
        'terminal.session-rotated',
        terminalId,
        node.name,
        `${path.basename(bound)} → ${path.basename(moved)}`
      )
    )
  } catch (error) {
    console.error('Codex rollout follow failed:', error)
  }
}

/** Pi sessions already bound to OTHER terminals — a shared-dir session is
 *  never reassignable, exactly as for codex rollouts / opencode sessions. */
function claimedPiSessions(selfId: string): ReadonlySet<string> {
  return new Set(
    store
      .terminalsAcross()
      .filter((node) => node.id !== selfId && node.piSessionId)
      .map((node) => node.piSessionId as string)
  )
}

/** Start (or refresh) the session-file turn reconcile for a terminal whose
 *  harness carries 'file' turn history; a no-op for scrape-only/plain shells. */
function watchSessionTurns(
  terminalId: string,
  opts: { deferInitial?: boolean } = {}
): SessionWatchSpec | null {
  const spec = traces.watchSpec(terminalId)
  if (!spec) {
    // A hosted agent's transcript is opened by the HOST, so at spawn there is no
    // id to watch. The boot window is scraped live and saved nowhere, as for a
    // file not proven yet — its own 'queued:' line once landed in the ledger as
    // the turn's reply (owner, 2026-12-11). The host's bind takes it from here.
    const hit = store.nodeAcrossWorkspaces(terminalId)
    const command = hit && hit.node.kind === 'terminal' ? hit.node.command : ''
    const harness = harnessFor(command)
    if (harness && HARNESS_CARDS[harness.id].hosted) sessionSync.awaitHosted(terminalId)
    return null
  }
  sessionSync.watch(terminalId, spec.file, spec.parse, opts)
  // The multiplexer gets the transcript path too, when it models agents —
  // this is the same fact, and herdr's own detection can use it rather than
  // inferring the agent's state from what it painted.
  multiplexer()?.reportAgentSession?.(sessionNameFor(terminalId), spec.file)
  return spec
}

/**
 * Scrollback rows the dispatch engine reads when it asks "did the prompt land?".
 * Deep enough that a multi-minute turn's own output cannot bury the echo.
 */
const DISPATCH_CAPTURE_LINES = 2000

/**
 * MESSAGES COOKREW SENDS AN AGENT BY ITSELF (agent-notice.ts): the end of an ask it wanted
 * reported; anything else that must reach a card posts here too. They go in as a dispatch
 * without an asker, so none is ever reported back.
 */
const agentNotices = new AgentNotices({
  exists: (id) => store.nodeAcrossWorkspaces(id)?.node.kind === 'terminal',
  restOf: (id) => {
    const phase = turns.phaseOf(id) ?? noteActivity.get(id)?.phase
    if (phase === 'waiting') return 'asking'
    return phase === 'thinking' || dispatchService.hasOpenDispatch(id) ? 'working' : 'rest'
  },
  send: async (id, text) => {
    const { status, body } = await dispatchService.dispatch(id, { text: signPrompt('Cookrew', text) })
    // Busy, or the person is typing in its box: not now.
    if (status === 409) return 'later'
    if (status !== 202) return 'failed'
    // The delivery leg may run as long as the turn: a refusal shows at once, in a second or two.
    const dispatchId = String(body.dispatchId)
    await Promise.race([dispatchService.settled(dispatchId), new Promise((resolve) => setTimeout(resolve, NOTICE_LANDS_MS).unref())])
    return noticeSent(dispatchService.get(dispatchId))
  },
  setTimer: (fn, ms) => setTimeout(fn, ms).unref(),
  now: () => Date.now(),
  log: (message) => console.error(message)
})
const NOTICE_LANDS_MS = 15_000
/** Once the panes are back and their turns are known. */
const NOTICES_OPEN_AFTER_MS = 60_000
/** An ask that ended while nobody could be told is still news for this long after a restart. */
const REPORT_FRESH_MS = 24 * 60 * 60_000
const reportKey = (dispatchId: string): string => `ask:${dispatchId}`

/** `ask --report`: its asker is told how it ended, once. The row keeps the debt until it was. */
function askEnded(record: DispatchRecord): void {
  if (record.origin === undefined) return
  const origin = record.origin
  const told = (): void => dispatchService.reportTold(record.id)
  const name = store.nodeAcrossWorkspaces(record.agentId)?.node.name ?? record.agentName
  agentNotices.post({
    to: origin,
    key: reportKey(record.id),
    text: reportText(record, name),
    delivered: told,
    undelivered: (why) => {
      told()
      // An asker that was removed wants nothing more; any other's report is the person's now.
      const asker = store.nodeAcrossWorkspaces(origin)?.node.name
      if (why !== 'gone' && asker !== undefined) showNotification(reportMissed(record, name, asker))
    }
  })
}

/** What ended while the app was going down or away, and what was posted since the start. */
function openNotices(): void {
  for (const record of dispatchService.owedReports()) {
    if (Date.now() - record.updatedAt > REPORT_FRESH_MS) dispatchService.reportTold(record.id)
    else askEnded(record)
  }
  dispatchService.openQueue()
  agentNotices.open()
}

/**
 * Accept time: the dispatch's turn must land in a watched session file, and
 * the pin holds that watch open until the record closes (v5 A4). False =
 * no durable observer could be installed AND no scrape covers the agent —
 * the engine refuses the dispatch rather than accept work only the sweep
 * can ever end (A2's exportability precondition). deferInitial: the accept
 * path must not pay a full-transcript parse inline; the poll covers it.
 */
function beginDispatchWork(agentId: string): 'native-file' | 'scrape' | false {
  // A2 exportability, sharpened by Sol r2: a 'boundary' harness only ever
  // finalizes a record when the NEXT one arrives — which a background
  // dispatch never sends — so a file target must prove NATIVE finality;
  // otherwise only a live scrape will do. Checked BEFORE any state
  // change, because false promises acceptance left nothing behind.
  const spec = traces.watchSpec(agentId)
  const grade =
    spec !== null && settlesFromFile(spec.finality)
      ? ('native-file' as const)
      : turns.isTracked(agentId)
        ? ('scrape' as const)
        : false
  if (grade === false) return false
  if (spec) watchSessionTurns(agentId, { deferInitial: true })
  sessionSync.pin(agentId)
  // A background target was watched BY this dispatch, not by focus, so the
  // watch must owe its drain from the start: released-but-pinned holds for
  // the whole dispatch and then drains on the ordinary quiet clock. A
  // focused target is repinned by presence on the next watch() anyway.
  // Focus is the conservative predicate here: releasing merely puts the
  // watch on the ordinary quiet clock, and a seat that IS rendering this
  // target repins it on the next watch(). With N windows this wants to ask
  // "is ANY seat watching" rather than "is it focused here" — safe either
  // way, because the answer only ever costs a repin.
  if (store.nodeAcrossWorkspaces(agentId)?.workspaceId !== store.focusedId) {
    sessionSync.release(agentId)
  }
  return grade
}

/** The agents whose file was asked for by turnEndedAway: read by its next look. */
const awayRead = new Set<string>()

/** A turn the last run of this daemon left open at `since`: its reply when it has ended, null while that is not certain (board-turns.ts). */
function turnEndedAway(agentId: string, since: number): { reply: string | null } | null {
  if (!awayRead.has(agentId)) {
    awayRead.add(agentId)
    if (watchSessionTurns(agentId, { deferInitial: true })) sessionSync.release(agentId)
    return null
  }
  const spec = traces.watchSpec(agentId)
  return endedAway({
    phase: turns.phaseOf(agentId) ?? turns.backendPhaseFor(agentId),
    status: agentStatus(sessionNameFor(agentId)),
    paneAlive: paneAlive(agentId),
    keepsFile: spec !== null && settlesFromFile(spec.finality),
    last: turns.history(agentId).at(-1)
  }, since, Date.now())
}

/** The live Claude process holding this card's session; undefined for a card that is no Claude's. */
function claudeHolderOf(agentId: string): SessionHolder | null | undefined {
  const node = store.nodeAcrossWorkspaces(agentId)?.node
  const session = node?.kind === 'terminal' ? node.claudeSessionId : null
  return session ? holderOf(session, liveSessionHolders()) : undefined
}

/** Is the turn answering this ask open and still moving (TurnTracker.ownTurnMoving)? */
function ownTurnMoving(agentId: string, prompt: string, armedAt: number): boolean {
  return turns.ownTurnMoving(
    agentId,
    prompt,
    armedAt,
    () =>
      statefulCards(subagentSweep.snapshot(), subagentSweep.monitorsSnapshot(), Date.now()).has(agentId) &&
      // A monitor outlives its agent on the transcript: it counts only while Claude itself runs.
      claudeHolderOf(agentId) !== null
  )
}

/**
 * The attach-free dispatch engine (v4 §3, on v5 tracking). Every dep is a
 * narrow function so the engine never learns what a PtySession is — the whole
 * point of the route is that the target has no terminal open on it.
 *
 * `beginWork`/`endWork` are the v5 replacement for the serviceState gate: a
 * dispatch is accepted for ANY resolvable agent, and the acceptance itself
 * brings up the tracking it needs — the session-file watch plus a drain pin
 * that holds it open through the longest quiet tool call — then hands the
 * terminal back to the ordinary drain clock when the record closes.
 *
 * `reattachFallback` is the single exception and the single PTY: it runs only
 * after the transcript has shown the prompt never landed, and it degrades to
 * "no fallback" whenever the agent has no live session to reattach.
 */
const dispatchService = new DispatchService({
  resolveAgent: (agentId) => {
    const hit = store.nodeAcrossWorkspaces(agentId)
    if (!hit || hit.node.kind !== 'terminal') return null
    return { name: hit.node.name, workspaceId: hit.workspaceId }
  },
  sessionNameFor,
  // Admission reads the bounded-staleness inventory (500ms) — a fresh herdr
  // fork per concurrent POST serialized the main thread (Sol r4/I6). A pane
  // that died inside the window becomes a classified delivery failure.
  sessionExists: (name) => {
    const mux = multiplexer()
    if (mux instanceof HerdrHostMultiplexer) return mux.sessionExistsCached(name)
    return mux?.sessionExists(name) === true
  },
  // Async capture for the delivery legs (Sol r10): the pane read rides the
  // async runner off the main thread; a cold inventory classifies as a
  // retryable failure instead of a synchronous fork.
  capture: (name) => {
    const mux = multiplexer()
    if (mux instanceof HerdrHostMultiplexer) return mux.captureAsync(name)
    return mux?.capture(name) ?? null
  },
  // The deep read the landing check needs: "is the prompt on screen?" is what
  // a re-send hangs on, and a viewport-sized capture answers no for every
  // prompt a long turn has already scrolled past. Backends that cannot go
  // deeper simply have no captureDeep and the engine uses the plain one.
  captureDeep: (name) => {
    const mux = multiplexer()
    if (mux instanceof HerdrHostMultiplexer) {
      return mux.captureDeepAsync(name, DISPATCH_CAPTURE_LINES)
    }
    return mux?.captureDeep?.(name, DISPATCH_CAPTURE_LINES) ?? null
  },
  agentStatus: (name) => agentStatus(name),
  promptAgent: (name, prompt, timeoutMs, signal) => {
    const mux = multiplexer()
    if (!mux?.capabilities.agentLifecycle || !mux.promptAgent) return Promise.resolve('failed')
    return mux.promptAgent(name, prompt, timeoutMs, signal)
  },
  // Submission-acknowledgement mode: the producer lease covers only the
  // irreversible delivery; the reply is observed by transcript correlation
  // outside the lease, so a minutes-long dispatched turn never locks the
  // owner's keyboard (Sol r9).
  submitAgent: (name, prompt, timeoutMs, signal) => {
    const mux = multiplexer()
    if (!mux?.capabilities.agentLifecycle || !mux.submitAgent) return Promise.resolve('failed')
    return mux.submitAgent(name, prompt, timeoutMs, signal)
  },
  noteDispatch: (agentId, dispatchId, prompt, armedAt) => {
    // A prompt is on its way to an agent: herdr's word on it is looked for at the short beat.
    statusFeed()?.watch()
    return turns.noteDispatch(agentId, dispatchId, prompt, armedAt)
  },
  takesUpOpenRows: true,
  // Confirmed delivery hands the tracker the EXACT prompt: scrape closure
  // then correlates on delivered text, never on a truncated screen echo.
  noteDelivered: (agentId, prompt, gen) => turns.noteDispatchDelivered(agentId, prompt, gen),
  // Proven non-delivery retracts the attempted fact — and ONLY proven: an
  // unconfirmed submission keeps its bytes so a settled scrape turn can
  // still be correlated when they arrive late.
  retractDelivered: (agentId, prompt, gen) => turns.retractDispatchDelivered(agentId, prompt, gen),
  clearDispatch: (agentId, dispatchId) => turns.clearDispatch(agentId, dispatchId),
  beginWork: (agentId) => beginDispatchWork(agentId),
  endWork: (agentId) => sessionSync.unpin(agentId),
  // The dispatch becomes VISIBLE the moment it exists: accepted and settled
  // flow through the ordinary event stream — toast layer, event panel and
  // the phone all get them for free (owner's product-surface rule).
  announce: ({ kind, record }) => {
    const node = store.nodeAcrossWorkspaces(record.agentId)
    const name = node?.node.name ?? record.agentId
    // Ownership first, focus only as a last resort: the record knows, then
    // the node knows, and focus is the guess of last resort when neither does.
    const workspaceId = record.workspaceId ?? node?.workspaceId ?? store.focusedId
    const type = kind === 'accepted' ? 'dispatch.accepted' : `dispatch.${record.state}`
    const details =
      kind === 'accepted'
        ? `→ ${name}`
        : record.error !== undefined
          ? `${name}: ${record.error}`
          : `→ ${name}`
    store.withOpContext({ actor: 'agent' }, () => {
      try {
        store.recordEventIn(workspaceId, type, record.agentId, name, details)
      } catch {
        store.recordEvent(type, record.agentId, name, details)
      }
    })
  },
  owedReport: (record) => askEnded(record),
  // The cable between the asking agent and this one lights at delivery and
  // at the answer; only CLI-minted dispatches carry the asker.
  signal: (moment) => void cableSignals.emit(moment),
  // The sweep must not spare a stuck-working agent whose durable final
  // answer already exists — status may hold, never outrank the row.
  hasFinalAnswer: (agentId, prompt, armedAt) => turns.hasFinalAnswer(agentId, prompt, armedAt),
  // An agent herdr calls idle while its own file still moves, or while it waits on a subagent or monitor.
  ownTurnMoving,
  // The input box belongs to a composing owner: admission refuses and both
  // delivery legs stand down rather than pasting under their typing.
  ownerComposing: (agentId) => turns.ownerComposing(agentId),
  ownerWordsLeft: (agentId, screen) => turns.ownerWordsLeft(agentId, screen),
  dropOldDraftMark,
  wake: async (agentId) => (await wakeAgent(agentId)) !== undefined,
  // Observer probation: a native-file acceptance must see its watch actually
  // reconcile; a path that never materializes interrupts at 60s, not 10min.
  // Asked by the probation before it interrupts: a null from the last poll is
  // not final — prove it once more on the file the spec names now
  // (session-sync.ts · verifyNow). Only a transcript that exists nowhere
  // still ends the dispatch.
  observerLive: (agentId) => {
    if (sessionSync.isVerified(agentId)) return true
    const spec = traces.watchSpec(agentId)
    if (spec === null) return false
    const live = sessionSync.verifyNow(agentId, spec.file, spec.parse)
    // A watch made here for a background agent owes its drain, exactly as
    // beginWork's does: held by the dispatch's pin, then the quiet clock.
    if (store.nodeAcrossWorkspaces(agentId)?.workspaceId !== store.focusedId) sessionSync.release(agentId)
    return live
  },
  persist: (record) => appendDispatchRecord(defaultDispatchRegistry(), record),
  loadRecords: () => readDispatchRecords(defaultDispatchRegistry()),
  persistTombstone: (tombstone) => appendDispatchTombstone(defaultDispatchRegistry(), tombstone),
  loadTombstones: () => readDispatchTombstones(defaultDispatchRegistry()),
  // Hydrate-time atomic compaction: the append-only registry stays bounded
  // across a commercial lifetime instead of parsing every historical line
  // on every restart forever.
  compactRegistry: () => void compactDispatchRegistry(defaultDispatchRegistry()),
  queueStore: createQueueStore(),
  // "Cannot say" (absent liveness) must never classify a failure as death —
  // only a positive dead answer routes delivery errors to 'interrupted'.
  backendAlive: () => {
    const mux = multiplexer()
    return mux instanceof HerdrHostMultiplexer ? mux.serverAlive() : true
  },
  // The typed path and ONLY the typed path: askTerminal asks the multiplexer
  // first, so reaching for it here would hand the same prompt back to herdr —
  // a second identical submission on the exact outcome that means "herdr could
  // not deliver this". pasteAndSubmit cannot reach herdr by construction.
  // A terminal nothing holds is attached for the delivery (dispatch-reattach.ts).
  reattachFallback: reattachDelivery<PtySession>({
    session: (agentId) => ptys.get(agentId),
    wake: (agentId) => wakeAgent(agentId),
    // stillValid is checked before EVERY write: a dispatch cancelled during
    // the paste delay never emits its CR (Sol r6 P0-2).
    type: async (session, prompt, stillValid) =>
      (await pasteAndSubmit(session, prompt, (data) => session.writeFromDispatch(data), stillValid)) === 'submitted',
    // No viewer came with it: it stays while its turn runs, then lingers out like any other.
    attachedHere: (agentId) => lazyTerminals.reconsider(agentId)
  })
})

/** PATH for the distiller: the daemon's own, then where harness installers put their binaries. */
const distillPath = [process.env.PATH, path.join(homedir(), '.local', 'bin'), path.join(homedir(), '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin']
  .filter(Boolean)
  .join(path.delimiter)

/** Saved roles v2: make (distill), save, give, recruit with (role-service.ts). */
const roleService = new RoleService({
  roles,
  terminal: (id) => {
    const node = store.nodeAcrossWorkspaces(id)?.node
    return node?.kind === 'terminal' ? node : null
  },
  harnessOf: (command) => harnessFor(command)?.id ?? null,
  phaseOf: (id) => turns.phaseOf(id) ?? null,
  sessionKeyOf: (id) => {
    const node = store.nodeAcrossWorkspaces(id)?.node
    if (node?.kind !== 'terminal') return null
    return node.claudeSessionId ?? node.codexSessionRef ?? node.opencodeSessionId ?? node.piSessionId ?? node.agySessionId ?? node.devinSessionId ?? node.dshSessionId ?? node.almaThreadId ?? null
  },
  turnsOf: (id) => turnHistoryFor(id),
  send: async (id, text) => {
    const answer = await dispatchService.dispatch(id, { text })
    if (answer.status >= 300) return null
    return typeof answer.body.dispatchId === 'string' ? answer.body.dispatchId : ''
  },
  // A dispatch accepted (202) can still fail to go in: the giver puts the role back in the queue.
  deliveryFailed: (dispatchId) => {
    const state = dispatchService.get(dispatchId)?.state
    return state === 'failed' || state === 'interrupted'
  },
  setSessionRole: (id, role) => {
    store.updateNodeUnsafe(id, { sessionRole: role ?? undefined } as Partial<CanvasNode>)
  },
  scrub: (text) => scrub(text),
  completer: () => {
    const distiller = distillerFor((bin) => onPath(bin, distillPath))
    return distiller ? runDistiller(distiller, { ...process.env, PATH: distillPath }) : null
  }
})

/**
 * The conductor's view of a card a recruit just made (recruit-delivery.ts):
 * the brief waits for the harness's own input prompt — the readiness a forked
 * agent waits for — and is called delivered only on a turn that started or
 * the text on the card's screen. Every read is the PTY mirror or the tracker,
 * never a backend fork: these are polled while the CLI waits.
 */
const recruitWitness: RecruitWitness = {
  readyForInput: (id) => {
    const session = ptys.get(id)
    if (!session) return false
    const node = store.nodeAcrossWorkspaces(id)?.node
    return harnessReadyForInput(session, node?.kind === 'terminal' ? node.command : session.command)
  },
  turnRunning: (id) => {
    const phase = turns.phaseOf(id)
    return phase === 'thinking' || phase === 'waiting'
  },
  turnCount: (id) => (turns.isTracked(id) ? turns.history(id).length : null),
  screen: (id) => ptys.get(id)?.viewportText() ?? null
}

// Backend death reaches the dispatch plane the moment the supervisor sees it:
// every open record the dead server hosted is stamped interrupted (billed as
// infrastructure, never as the agent failing), not left to the sweep.
ptys.onBackendDeath = (why) => {
  dispatchService.onBackendDeath(why)
  // Every pane died with the server: no first-party open-turn fact — and no
  // producer-lease hold — can outlive the process it observed.
  for (const node of store.terminalsAcross()) {
    turns.clearOpenTurnFact(node.id)
    defaultProducerLease().retire(node.id)
  }
}
// Owner typing into an agent mid-dispatch takes the agent over: the dispatch
// is interrupted BEFORE the owner's turn opens, so exact-bytes identity can
// never be asked to distinguish two producers on one conversation (Sol r3).
turns.onOwnerPreempt = (terminalId) => {
  dispatchService.interruptAgent(terminalId, 'preempted by owner input')
  // Success = the interrupt actually landed (fail-closed ledger can park it
  // open); a false verdict refuses the owner's write rather than letting two
  // producers share one conversation.
  return !dispatchService.hasOpenDispatch(terminalId)
}

/**
 * How often the sweep looks for dispatches nothing will ever close (D1).
 *
 * A minute: the sweep is a map scan over records the process already holds, and
 * the thing it frees is an agent's in-flight slot — an hour of 409 busy on a
 * dead dispatch is a worse trade than sixty cheap passes.
 */
const DISPATCH_SWEEP_MS = 60_000

const dispatchSweep = setInterval(() => {
  const stamped = dispatchService.sweep()
  if (stamped.length > 0) {
    console.error(`Dispatch sweep closed ${stamped.length} abandoned dispatch(es)`)
  }
}, DISPATCH_SWEEP_MS)
// Never hold the process open for a janitor.
dispatchSweep.unref?.()

/** Give a workspace, the focused one by default, its orch terminal (seed-conductor.ts). */
function seedConductorIfEmpty(workspaceId: string = store.focusedId): void {
  seedConductor({ store, stage: () => firstRunStore.read(), searchPath: paneSearchPath }, workspaceId)
}

// ---- workspace operations (shared by IPC and the cookrew CLI) ----
// Switching changes focus. Resident mirrors survive; cold terminals stay
// detached until a transcript viewer asks for them.

/**
 * Checkpoint search: the whole ledger AND every agent's stream heads, scanned in main, matches
 * back with a capped snippet. Turn bodies never cross the wire. The ledger alone is frozen
 * history (one-stream T4 stopped writing it for file/door cards), so heads carry every turn
 * since: see turn-search.ts. One search, for the window's channel and every device's route.
 */
function searchAllTurns(query: string, cap: number): ReturnType<typeof searchTurns> {
  return [...searchTurns({ ledger: turnStore.loadAll(), query, limit: cap }), ...searchHeads(streamHeads(), query, cap)]
    .sort((a, b) => b.score - a.score || b.endedAt - a.endedAt)
    .slice(0, cap)
}

/** The teams this machine serves, for the window's channel and every device's route. */
function servingList(): unknown[] {
  return serving.served.list().map((t) => ({
    ...t,
    ...servedReach(t.slug),
    paymentRails: t.access === 'paid' ? servedPaymentRails(servedPaymentTerms(t)) : []
  }))
}

/** The owner's Sessions table: who is on, on which version. One list for the channel and the route. */
function servingSessions(): unknown[] {
  return serving.instantiator.sessions().map((s) => ({
    sessionId: s.identity.sessionId,
    serviceId: s.serviceId,
    caller: s.accountId,
    workspaceName: s.identity.workspaceName,
    version: s.version,
    // The door's own card for this session — what a caller's imported card
    // is a line into. Owner-only; the twin-census gate diffs the two.
    conductorId: serving.instantiator.conductorFor(s.identity.sessionId)
  }))
}

/**
 * Harness presets PLUS saved templates: a template is a terminal preset, so placing it imports
 * the crew as one orch terminal. Templates last, so a built-in always wins a name clash (and
 * createTerminal checks them last too). Each harness preset carries what a new agent of it can
 * start on (the prompt box's tune chip, read off the harness's own catalog). One list, for the
 * window's channel and every device's route.
 */
function listPresets(): Array<{ name: string; command: string }> {
  return [
    ...PRESETS.map((p) => ({ ...p, launch: launchOfferFor(p.command) })),
    ...teams.list().map((t) => ({ name: t.name, command: `cookrew call · ${t.name}` }))
  ]
}

function listWorkspaces(): ReturnType<WorkspaceStore['list']> {
  return store.list()
}

function createWorkspace(name: string, dir: string, options: { stay?: boolean; seed?: boolean } = {}): WorkspaceMeta {
  const meta = openWorkspace(store, { name, dir, stay: options.stay === true, seed: options.seed === false ? () => undefined : seedConductorIfEmpty })
  // After the checks passed: a refused folder is trusted nowhere. A Conductor seeded
  // meanwhile was trusted at its own spawn (prepareClaudeCard).
  trustChosenWorkspaceFolder(meta.dir)
  countUsage('workspace_created')
  return meta
}

function switchWorkspace(nameOrId: string): WorkspaceMeta {
  const meta =
    store.list().workspaces.find((w) => w.id === nameOrId) ?? store.metaByName(nameOrId)
  if (!meta) throw new Error(`Workspace '${nameOrId}' not found`)
  return store.switchWorkspace(meta.id)
}

/** Every door's rename (the app, a phone, the CLI, a sandbox's boot): its slug, folder and id stay. */
function renameWorkspace(nameOrId: string, name: string): WorkspaceMeta {
  const meta =
    store.list().workspaces.find((w) => w.id === nameOrId) ?? store.metaByName(nameOrId)
  if (!meta) throw new Error(`Workspace '${nameOrId}' not found`)
  store.renameWorkspace(meta.id, name)
  // The active workspace's new name is what the herdr workspace wears.
  if (meta.id === store.focusedId) reportWorkspaceBinding()
  return { ...meta, name: name.trim() }
}

/**
 * END A SERVED SESSION, ALL OF IT. The instantiator forgets the record and
 * removes the sandbox; the WORKSPACE it minted — the terminals a stranger's
 * session was running on this machine — is destroyed with it. Whether the
 * owner ended it from the Sessions table or the caller ended it from their
 * card, nothing of the session is left running afterwards.
 */
function endServedSession(sessionId: string): { stopped: number } {
  const record = serving.instantiator.sessions().find((s) => s.identity.sessionId === sessionId)
  const stopped = serving.instantiator.end(sessionId)
  if (record && store.list().workspaces.some((w) => w.id === record.workspaceId)) {
    removeWorkspace(record.workspaceId).catch((error) =>
      console.error(`ending ${sessionId}: its workspace could not be removed: ${String(error)}`)
    )
  }
  // The face goes with the session. What we remember of a caller is about a
  // LIVE session, so a record that outlived one would draw somebody who left.
  if (record) doorCallers.forget(record.serviceId, record.accountId)
  publishServedCallers()
  return stopped
}

/** A fork's reach: where its worktrees live, and who else holds a folder. */
function forkScope(workspaceId: string): ForkScope {
  return {
    worktreeRoot: path.join(cookrewHome(), 'worktrees'),
    otherDirs: store.list().workspaces.filter((w) => w.id !== workspaceId).flatMap((w) => w.dirs)
  }
}

/** What removing this workspace would stop, delete and leave (the remove sheet). */
async function workspaceRemovePlan(nameOrId: string): Promise<WorkspaceRemovePlan> {
  const meta =
    store.list().workspaces.find((w) => w.id === nameOrId) ?? store.metaByName(nameOrId)
  if (!meta) throw new Error(`Workspace '${nameOrId}' not found`)
  const state = store.workspaceState(meta.id)
  const forks = await inspectForks(state.dirs, forkScope(meta.id))
  return planWorkspaceRemove({ id: meta.id, name: meta.name, state, forks })
}

/**
 * Remove a workspace and, when asked, the fork's worktree and branch. They go
 * LAST: its agents are stopped first, and each fork is checked again in
 * removeFork, so a change made since the offer keeps them. What could not go
 * comes back as a sentence, because by then the workspace itself has gone.
 */
async function removeWorkspaceWith(
  nameOrId: string,
  options: { worktree?: boolean } = {}
): Promise<ReturnType<WorkspaceStore['list']>> {
  const plan = options.worktree ? await workspaceRemovePlan(nameOrId) : null
  const scope = plan ? forkScope(plan.id) : null
  const list = await removeWorkspace(nameOrId)
  if (!plan || !scope) return list
  const results = await Promise.all(plan.forks.filter((f) => f.removable).map((fork) => removeFork(fork, scope)))
  const notice = results.flatMap((r) => (r.ok ? [] : [r.reason])).join(' ')
  return notice ? { ...list, notice } : list
}

const removingWorkspaces = new Map<string, Promise<ReturnType<WorkspaceStore['list']>>>()

/**
 * Delete a workspace, and every process it holds. Its terminals end FIRST, and
 * a survivor stops the delete: the workspace and its cards are the only way
 * anyone reaches that process again. One delete at a time per workspace, and the
 * last one left is counted with the ones already going.
 */
async function removeWorkspace(nameOrId: string): Promise<ReturnType<WorkspaceStore['list']>> {
  const meta =
    store.list().workspaces.find((w) => w.id === nameOrId) ?? store.metaByName(nameOrId)
  if (!meta) throw new Error(`Workspace '${nameOrId}' not found`)
  const underway = removingWorkspaces.get(meta.id)
  if (underway) return underway
  if (store.list().workspaces.length - removingWorkspaces.size <= 1) throw new Error('Cannot remove the last workspace')
  const run = endWorkspace(meta).finally(() => removingWorkspaces.delete(meta.id))
  removingWorkspaces.set(meta.id, run)
  return run
}

/** Passes over a workspace's terminals: one, and a card recruited during the wait gets the next. */
const WORKSPACE_END_PASSES = 3

async function endWorkspace(meta: WorkspaceMeta): Promise<ReturnType<WorkspaceStore['list']>> {
  const ended = new Set<string>()
  try {
    // Kill this workspace's terminals BEFORE deleting it — store.removeWorkspace
    // only switches away (detach) and rm's the state dir, so without this each
    // terminal's tmux session (a claude CLI, bypassPermissions) would leak
    // forever with no node left to reach it. Done before the switch-away so the
    // active workspace's terminals are killed, not merely detached. Kills are
    // by session name, so parked (detached) terminals are reached too.
    for (let pass = 0; ; pass += 1) {
      const ids = store.terminalIdsOf(meta.id).filter((id) => !ended.has(id))
      if (ids.length === 0) break
      if (pass === WORKSPACE_END_PASSES) throw new Error(`"${meta.name}" was not removed: cards kept arriving while it closed`)
      for (const id of ids) store.snapshotTerminal(id) // HIGH-1: capture recovery snapshot before the kill
      // An open dispatch dies WITH its workspace — interrupted (infrastructure),
      // never left submitted/busy until the sweep (Sol r1 P1).
      const survivors = await endTerminals(ids, 'workspace removed')
      const gone = new Set(survivors.map(({ id }) => id))
      for (const id of ids.filter((candidate) => !gone.has(candidate))) {
        ended.add(id)
        defaultProducerLease().forgetTerminal(id)
        turns.untrack(id)
        // Keep turn history as the recovery signal (see removeNode, R2 fix).
        agents.deactivate(id)
      }
      if (survivors.length > 0) {
        const names = survivors.map(({ id }) => store.nodeAcrossWorkspaces(id)?.node.name ?? id).join(', ')
        const stopped = ended.size > 0 ? ` ${ended.size} other agent(s) did stop.` : ''
        const why = `${names} did not stop (${survivors[0].error}).${stopped}`
        // The wall logs a rejection and no more, and some agents did end: this is what says so.
        store.recordEventIn(meta.id, 'workspace.remove-failed', meta.id, meta.name, why)
        throw new Error(`"${meta.name}" was not removed: ${why}`)
      }
    }
    // No await from the last look to the delete: nothing can arrive between them.
    const browserIds = store.browserIdsOf(meta.id)
    // A workspace that is gone should not keep a picture of itself (the screen
    // wall). Dropped here, where the removal is known, rather than left for the
    // sweep that runs when the wall next opens.
    workspaceShots.forget(meta.id)
    // A served session's workspace: the session ends WITH it. Otherwise the
    // record lingers open with no conductor and every caller read is a 503.
    const servedHere = serving.instantiator.sessionForWorkspace(meta.id)
    if (servedHere) serving.instantiator.end(servedHere.identity.sessionId)
    store.removeWorkspace(meta.id) // switches away first if active (fires 'switch')
    // Their roles were installed for those cards alone (role-session.ts).
    for (const id of ended) roleService.removed(id)
    void Promise.all(browserIds.map((id) => browserManager.discard(id))).catch((error) =>
      console.error('Failed to discard removed workspace browser profiles:', error)
    )
    return store.list()
  } finally {
    for (const id of ended) closingTerminals.delete(id)
  }
}

// ---- workspace directories + per-terminal cwd (workspace v2) ----

function addWorkspaceDir(id: string, dir: string): ReturnType<WorkspaceStore['list']> {
  const list = store.addWorkspaceDir(id, dir)
  if (!isServedWorkspace(id)) trustChosenWorkspaceFolder(dir)
  return list
}

function removeWorkspaceDir(id: string, dir: string): ReturnType<WorkspaceStore['list']> {
  return store.removeWorkspaceDir(id, dir)
}

function setPrimaryDir(id: string, dir: string): ReturnType<WorkspaceStore['list']> {
  return store.setPrimaryDir(id, dir)
}

/**
 * Repoint a terminal to another directory and respawn its PTY there — a
 * running process can't change cwd, so the session is killed and recreated
 * in the new dir. The conversation travels with it (session-move.ts), so the
 * agent resumes where it left off and its checkpoints keep their ordinals; a
 * directory the workspace does not have yet is enrolled first, which is what
 * makes the file browser a working escape hatch. Order lives in terminal-cwd.ts.
 */
/* ── LANES (lanes.ts) ────────────────────────────────────────────────────
 * One agent, one worktree, one branch; landing is the app's action, never a
 * prompt. The four operations below are what the card menu, the phone and
 * the auto-lander call; the rules live in lanes.ts and are tested there. */

function laneTerminal(nodeId: string): TerminalNodeData {
  const node = store.node(nodeId)
  if (!node || node.kind !== 'terminal') throw new Error('Not a terminal node')
  return node as TerminalNodeData
}

/** The lane directory is inside the repo; git must never see it. */
function ensureLaneDirIgnored(laneDir: string): void {
  mkdirSync(laneDir, { recursive: true })
  const ignore = path.join(laneDir, '.gitignore')
  if (!existsSync(ignore)) writeFileSync(ignore, '*\n')
}

function laneList(dir: string): Promise<LaneInfo[]> {
  return listLanes(laneGit(), dir)
}

/** Cut a lane from the agent's repo and move the agent into it (respawn, conversation carried). */
async function laneOpen(nodeId: string, name: string): Promise<CanvasNode> {
  const terminal = laneTerminal(nodeId)
  const opened = await openLane(laneGit(), terminal.cwd, name, ensureLaneDirIgnored)
  if (!opened.ok) throw new Error(opened.error)
  gitCache.invalidate(terminal.cwd)
  const moved = await setTerminalCwd(nodeId, opened.path)
  return store.updateNode(nodeId, { laneLast: null } as Partial<CanvasNode>) ?? moved
}

/** Land the agent's lane; the answer is kept on the node for the card. */
async function laneLand(nodeId: string, opts: { close?: boolean; gate?: string[] | null; auto?: boolean } = {}): Promise<LandResult> {
  const terminal = laneTerminal(nodeId)
  const lanePath = terminal.cwd
  // Closing removes the worktree the agent sits in, so the agent leaves first.
  const repo = opts.close ? await repoOf(laneGit(), lanePath) : null
  const result = await landLane(laneGit(), { lanePath, gate: opts.gate ?? null, close: false })
  if (result.ok && opts.close && repo) {
    await setTerminalCwd(nodeId, repo.main)
    const closed = await closeLane(laneGit(), lanePath)
    store.updateNode(nodeId, { laneLast: { ...result, closed: closed.ok, at: Date.now(), auto: false } } as Partial<CanvasNode>)
    gitCache.invalidate(repo.main)
    return { ...result, closed: closed.ok }
  }
  store.updateNode(nodeId, { laneLast: { ...result, at: Date.now(), auto: opts.auto ?? false } } as Partial<CanvasNode>)
  if (repo) gitCache.invalidate(repo.main)
  gitCache.invalidate(lanePath)
  return result
}

/** Drop the agent's lane (back to the shared tree first). Refuses unlanded work unless forced. */
async function laneClose(nodeId: string, force = false): Promise<CanvasNode> {
  const terminal = laneTerminal(nodeId)
  const lanePath = terminal.cwd
  const repo = await repoOf(laneGit(), lanePath)
  if (!repo) throw new Error(`${lanePath} is not in a git repo`)
  if (repo.root === repo.main) throw new Error('This agent is in the shared tree, not a lane')
  // Check before moving the agent, so a refused close leaves it where it was.
  const lanes = await listLanes(laneGit(), lanePath)
  const mine = lanes.find((l) => l.path === repo.root)
  if (!force && mine && (mine.dirty || mine.ahead > 0)) {
    throw new Error(mine.dirty ? 'The lane has uncommitted changes' : `The lane has ${mine.ahead} unlanded commit${mine.ahead === 1 ? '' : 's'} — LAND first`)
  }
  const moved = await setTerminalCwd(nodeId, repo.main)
  const closed = await closeLane(laneGit(), lanePath, force)
  if (!closed.ok) throw new Error(closed.error)
  return store.updateNode(nodeId, { laneAutoLand: false, laneLast: null } as Partial<CanvasNode>) ?? moved
}

function laneAuto(nodeId: string, on: boolean): CanvasNode {
  laneTerminal(nodeId)
  const updated = store.updateNode(nodeId, { laneAutoLand: on } as Partial<CanvasNode>)
  if (!updated) throw new Error('Not a terminal node')
  return updated
}

/**
 * THE AUTO-LANDER. A finished turn is the one moment an agent's lane is
 * worth looking at: if the agent committed, the lane lands; if it did not,
 * nothing happens and nothing is said. Debounced per terminal so a burst of
 * turn records is one landing, and never concurrent for one lane.
 */
const autoLandTimers = new Map<string, NodeJS.Timeout>()
const autoLanding = new Set<string>()
const AUTO_LAND_SETTLE_MS = 4000
function scheduleAutoLand(terminalId: string): void {
  const node = store.nodeAcrossWorkspaces(terminalId)?.node
  if (!node || node.kind !== 'terminal' || !(node as TerminalNodeData).laneAutoLand) return
  const pending = autoLandTimers.get(terminalId)
  if (pending) clearTimeout(pending)
  autoLandTimers.set(
    terminalId,
    setTimeout(() => {
      autoLandTimers.delete(terminalId)
      if (autoLanding.has(terminalId)) return
      autoLanding.add(terminalId)
      laneLand(terminalId, { auto: true })
        .then((result) => {
          if (result.ok) console.log(`[cookrew] auto-landed ${terminalId}: ${result.commits} commit(s) → ${result.landed}`)
          else if (result.reason !== 'nothing' && result.reason !== 'dirty') console.error(`[cookrew] auto-land ${terminalId} stopped: ${result.reason}`)
        })
        .catch((error) => console.error('[cookrew] auto-land failed:', error))
        .finally(() => autoLanding.delete(terminalId))
    }, AUTO_LAND_SETTLE_MS)
  )
}

async function setTerminalCwd(nodeId: string, dir: string): Promise<CanvasNode> {
  return moveTerminalCwd(
    {
      store: {
        activeId: store.focusedId,
        node: (id) => store.node(id),
        dirs: () => store.dirs(),
        addWorkspaceDir: (workspaceId, target) => store.addWorkspaceDir(workspaceId, target),
        setTerminalCwd: (id, target) => store.setTerminalCwd(id, target)
      },
      release: (id) => {
        // A deliberate rebind is a permanent ending for the OLD session —
        // same primitive as remove/cut, so the reborn id can never inherit a
        // phantom in-turn fact from the dead one (Sol r6).
        retireTerminal(id, 'terminal rebound')
      },
      kill: (id) => ptys.killAndWait(id),
      spawn: (node) => spawnTracked(node),
      // Only a process is at stake: a card with none may move onto an unmounted folder.
      cannotStart: (node, target) => {
        if (!ptys.get(node.id) && panePresence(node.id) === false) return null
        const block = bootBlockOf({ id: node.id, command: node.command, cwd: target })
        return block ? `${block.why} ${block.fix} ${node.name} was left running.` : null
      },
      carry: (move) => carrySessionToCwd({ ...move, turns: turns.history(move.node.id) }),
      dirExists: (target) => {
        try {
          return statSync(target).isDirectory()
        } catch {
          return false
        }
      }
    },
    nodeId,
    dir
  )
}

// ---- node operations (shared by renderer IPC and the mobile HTTP API) ----

/** Per-kind side effects that bring a just-added ACTIVE-canvas node alive. */
function adoptLiveNode(added: CanvasNode): void {
  if (added.kind === 'terminal') spawnTracked(added)
  if (added.kind === 'browser') void browserManager.syncNode(added).catch(() => undefined)
}

/**
 * A copy made while this terminal's workspace was inactive stashed its
 * context preamble on the node (copyTeam) — deliver it once a PTY exists.
 * The stage is cleared only when a session is actually there to receive it;
 * a failed spawn keeps the preamble for the next boot.
 */
function deliverPendingInject(t: TerminalNodeData): void {
  // The one text a (re)spawn may type — a staged copy preamble; never the
  // card's brief or role (recruit-node.ts).
  const inject = spawnInjectionFor(t)
  if (inject === null) return
  const session = ptys.get(t.id)
  if (!session) return
  store.updateNodeUnsafe(t.id, { pendingInject: null })
  injectWhenReady(session, inject).catch((error) => {
    console.error('Deferred copy context injection failed:', error)
  })
}

/** Boot one restored terminal: spawn + any deferred copy context. */
/**
 * Every resident session's browsers, not just the focused canvas's.
 *
 * replaceNodes() is a replace-the-WORLD call — anything absent is stopped — so
 * handing it one workspace's browsers while another session is resident would
 * silently kill that session's pages on every switch. The union is the honest
 * argument now that more than one canvas can be live.
 */
/**
 * The drain that makes residency bounded (multi-instance step 2, C3).
 *
 * Without this, SessionRegistry was a design with no caller: hydrating grew
 * the resident set monotonically and nothing ever released it — the unbounded
 * hold of ef5e13c, reinstated by the module written to prevent it. The three
 * liveness facts are read from where they already live, so there is still
 * nothing to set and nothing to leak.
 */
const drain = createSessionDrain({
  store,
  // A phone or SSE reader watching any of this workspace's terminals.
  subscriberCount: (tid) => sessionSync.subscriberCount(tid),
  // Work in flight: a terminal mid-turn is work, whoever is looking.
  hasLiveWork,
  // Plus any remote call this workspace is currently serving, which the
  // inferred signals cannot see during a cold fork's boot.
  callsInFlight: (id) => callsInFlight.count(id),
  releaseTerminal: (tid) => {
    sessionSync.release(tid)
    turns.untrack(tid)
  },
  detachWorkspace: (id) => ptys.detachWorkspace(id)
})
const sessions = drain.sessions

const sessionDrain = setInterval(() => {
  loopHealth.timed('sessionDrain', () => drain.tick())
}, SESSION_DRAIN_TICK_MS)
sessionDrain.unref?.()

/**
 * Runs a switch plan without holding the main thread.
 *
 * Yields between boots so the companion server can answer in the gaps. See
 * switch-runner.ts for why serial order and the single attach batch both
 * survive that.
 */
const switchRunner = new SwitchRunner<TerminalNodeData, BrowserNodeData>({
  detach: (terminalId) => detachTerminalMirror(terminalId),
  boot: (terminal) => bootTerminal(terminal),
  // The plan's list is a snapshot from before the boots; the set to keep is
  // read now (keptBrowserNodes), so nothing started meanwhile is stopped.
  syncBrowsers: () => {
    void browserManager.replaceNodes(keptBrowserNodes()).catch(() => undefined)
  },
  // The herdr workspace's chrome follows the focused Cookrew workspace.
  onBooted: () => reportWorkspaceBinding(),
  // ONE herdr inventory for the whole reattach. The baseline probe measured
  // unbatched pane resolution at 44.8x batched and linear in K (34 panes,
  // 2026-08-20), and a switch is exactly where K is largest.
  beginBatch: () => multiplexer()?.beginAttachBatch?.(),
  endBatch: () => multiplexer()?.endAttachBatch?.(),
  // setImmediate, not a timer: it runs after the poll phase, so pending HTTP
  // callbacks are served before the next boot rather than after a delay.
  yieldToLoop: () => new Promise<void>((resolve) => setImmediate(resolve))
})

function residentBrowsers(): BrowserNodeData[] {
  return store.resident().flatMap((id) =>
    store.workspaceState(id).nodes.filter((n): n is BrowserNodeData => n.kind === 'browser')
  )
}

/** A running page outside the resident workspaces survives a switch while used this recently. */
const BROWSER_KEEP_IDLE_MS = 30 * 60_000

/**
 * What a switch keeps running (browser-reach.ts · keptBrowsers). Read when the
 * switch SYNCS, not when it is planned: the boots in between yield to the
 * loop, and a page an agent starts in that window must not be stopped by a
 * list made before it existed.
 */
function keptBrowserNodes(): BrowserNodeData[] {
  return keptBrowsers({
    resident: residentBrowsers(),
    recentlyUsed: browserManager.liveIds(Date.now() - BROWSER_KEEP_IDLE_MS),
    nodeOf: activeBrowserNode
  })
}

function bootTerminal(t: TerminalNodeData): void {
  spawnTracked(t)
  deliverPendingInject(t)
  void boardProbe.invalidate(t.id) // attached now: L1 owns it, the probe's row goes
}

/** Open the local mirror for a zoomed transcript, never for canvas startup. */
function ensureTerminalMirror(terminalId: string): boolean {
  if (ptys.get(terminalId)) return true
  const hit = store.nodeAcrossWorkspaces(terminalId)
  if (!hit || hit.node.kind !== 'terminal') return false
  bootTerminal(hit.node as TerminalNodeData)
  return ptys.get(terminalId) !== undefined
}

/** Detach the mirror without killing the multiplexer-owned agent process. */
function detachTerminalMirror(terminalId: string): void {
  sessionSync.release(terminalId)
  turns.untrack(terminalId)
  ptys.detach(terminalId)
  void boardProbe.invalidate(terminalId) // detached now: the probe's to watch
}

/**
 * A BROWSER CARD IS ITS CREATOR'S (owner 2026-12-01): the account that made it,
 * written once as it is added, whatever the caller said. On a sandbox that is
 * the sandbox's account (its owner, and its agents, which run as it); a room's
 * member operates it only by that creator's grant (room/room-grants.ts).
 */
function withCreator<T extends CanvasNode>(node: T): T {
  const account = accounts.account()?.username
  if (node.kind !== 'browser') return node
  const { createdBy: _said, ...rest } = node as BrowserNodeData
  return (account ? { ...rest, createdBy: account } : rest) as T
}

function addNode(node: CanvasNode, workspaceId?: string): CanvasNode {
  const added = store.addNode(withCreator(node), workspaceId)
  adoptLiveNode(added)
  if (added.kind === 'browser') countUsage('browser_card_opened')
  return added
}

/**
 * Every patch to a card. `by` names who renamed it when a rename came from
 * somewhere other than the owner's own hands (`cookrew rename`, Sous): the
 * rename is recorded either way (`<kind>.renamed`, old name in details).
 */
function updateNode(id: string, patch: Partial<CanvasNode>, by?: string): CanvasNode | undefined {
  const existing = store.node(id) ?? store.nodeAcrossWorkspaces(id)?.node
  if (existing?.kind === 'note' && typeof (patch as { content?: string }).content === 'string') {
    const { content, ...rest } = patch as { content: string } & Partial<CanvasNode>
    const written = store.writeNote(id, content)
    return Object.keys(rest).length > 0 ? store.updateNode(id, rest) : written
  }
  const updated = store.updateNode(id, patch)
  if (existing && updated && 'name' in patch && updated.name !== existing.name) {
    recordRename(updated, existing.name, by)
    if (updated.kind === 'terminal') renameOnBoard(updated, existing.name)
  }
  // A rename is metadata: syncing would START a cold card's browser just to
  // relabel it, and `cookrew rename` reaches every card of a workspace.
  if (updated?.kind === 'browser' && Object.keys(patch).some((key) => key !== 'name')) {
    void browserManager.syncNode(updated).catch(() => undefined)
  }
  // A renamed/re-roled terminal re-binds its pane chrome (herdr only — the
  // method is absent elsewhere): the pane title, and on a rename its tab and
  // its entry in the agent directory. The name the pane wears comes from the
  // store, so this runs AFTER the patch lands.
  // The live session keeps the new card too, or an in-place reattach (a
  // dropped herdr client) would put the old name back on the pane.
  if (updated?.kind === 'terminal' && ('name' in patch || 'role' in patch)) {
    const card = paneCard(updated)
    ptys.get(id)?.rebindCard(card)
    const mux = multiplexer()
    mux?.reportPaneCard?.(sessionNameFor(id), card)
    if ('name' in patch) {
      if (mux?.followRename) mux.followRename(sessionNameFor(id), updated.name, id)
      else mux?.renameTab?.(sessionNameFor(id), updated.name)
      agents.rename(id, updated.name)
    }
  }
  return updated
}

/** Every agent's turn on the TODO board; set once the app is ready. */
let boardTurnsNow: BoardTurns | null = null

/** The workspace's sheet follows an agent's new name, on the lines kept under its card's id. */
function renameOnBoard(node: CanvasNode, was: string): void {
  const workspaceId = store.ownerOf(node.id)
  if (!localNoteServer || !workspaceId || isServedWorkspace(workspaceId)) return
  try {
    localNoteServer.renameAgent(boardUrl('', store.slugOf(workspaceId), workspaceId).slice('/d/'.length), node.id, was, node.name)
  } catch (error) {
    console.error('[cookrew] todo board: a rename did not reach it:', error)
  }
  boardTurnsNow?.renamed(node.id, node.name)
}

/** The audit line of a rename: who, from what, to what (event log + SSE). */
function recordRename(node: CanvasNode, was: string, by?: string): void {
  const owner = store.ownerOf(node.id)
  if (!owner) return
  try {
    store.recordEventIn(owner, `${node.kind}.renamed`, node.id, node.name, `was "${was}"${by ? ` · by ${by}` : ''}`)
  } catch (error) {
    console.error('Could not record a rename:', error)
  }
}

function workspaceName(id: string): string {
  return store.list().workspaces.find((w) => w.id === id)?.name ?? id
}

/**
 * The one rename path (agent-rename.ts) on this process's store: every
 * rename lands through updateNode, so an agent's herdr pane title, tab and
 * agent name follow and the rename is recorded.
 */
const renameDeps: RenameDeps = {
  find: (id) => store.nodeAcrossWorkspaces(id),
  siblings: (workspaceId) => store.workspaceState(workspaceId).nodes,
  update: (id, patch, by) => updateNode(id, patch, by),
  pin: (id) => store.updateNodeUnsafe(id, { nameByHand: true })
}

/**
 * Rename a card (agent-rename.ts · renameCardIn): checked against its
 * workspace's other cards; a note's new name is pinned against its content,
 * a chosen agent name against Sous. Shared by `cookrew rename`, the voice,
 * and the owner's hands (renameByHand: IPC node:rename, the phone's route).
 */
function renameCard(id: string, wanted: string, onClash: 'refuse' | 'suffix', by?: string): RenameOutcome {
  // A name refused on a clash is one somebody chose (`cookrew rename`, the voice): it is pinned.
  return renameCardIn(renameDeps, id, wanted, onClash, onClash === 'refuse', by)
}

/** renameCard for an agent only: `cookrew recruit`, Sous, and a name picked from a prompt. */
function renameTerminal(id: string, wanted: string, onClash: 'refuse' | 'suffix', by?: string): RenameOutcome {
  if (store.nodeAcrossWorkspaces(id)?.node.kind !== 'terminal') return { ok: false, error: 'That agent is not on any canvas.' }
  return renameCard(id, wanted, onClash, by)
}

/**
 * The name Sous picks for a card made from a prompt (agent-namer.ts), once it
 * answers. Null when it has nothing better, or when the card wears a choice
 * by then (renamed while it thought, or pinned by hand): a guess never
 * overwrites one.
 */
async function autoNameTerminal(id: string, standIn: string, prompt: string): Promise<RenameOutcome | null> {
  return autoNameIn({ ...renameDeps, pick: nameAgent }, id, standIn, prompt)
}

/**
 * EXACT-CONTEXT gate (extracted + unit-tested in recover-gate.ts): can this
 * node's exact prior session be restored right now? Wired to live turn history.
 */
function canRestoreExact(node: TerminalNodeData, live?: LiveClaudeView): boolean {
  return exactGate(node, {
    turnsHistory: (id) => turns.history(id),
    // Same question the launcher asks, so the two can never disagree about
    // whether this node's conversation is reachable.
    piAdoptable: (id, cwd) => adoptablePiSession(id, cwd),
    // A caller that asks about many cards hands over the live records it read once.
    ...(live ? { claudeResolver: (options) => resolveExistingClaudeSession({ ...options, live }) } : {})
  })
}

/** The active workspace's orch terminal, for reachability wiring. */
function activeOrch(): TerminalNodeData | undefined {
  return store
    .terminals()
    .find((t) => t.orch)
}

/**
 * Recover an inactive teammate as it was (agent-recover feature). Order:
 *  1. Node still on a canvas (dead process) → respawn if its workspace is
 *     active (resumes its session), else leave it for workspace activation.
 *  2. Kill snapshot → re-add the node bound to its session (harness resume on
 *     spawn), reconnect SURVIVING peers, and only if none reaches an orch wire
 *     to the current orch. PTY boots ONLY when the target workspace is active
 *     (registry-consistent; inactive workspaces defer to activation).
 *  3. No snapshot (legacy pre-feature kill) → best-effort re-add from the
 *     registry + wire to the current orch.
 */
function recoverAgent(id: string): RecoverResult {
  // Asked ONCE per recovery, before anything boots: a session another live
  // claude process holds cannot be resumed, only forked. Cheap (sub-ms, see
  // claude-live-session.ts), so it costs nothing to always know.
  const holders = liveSessionHolders()
  const heldSession = (node: TerminalNodeData): boolean =>
    harnessHas('heldSessionFork', node.command) &&
    !!node.claudeSessionId &&
    blocksResume(holderOf(node.claudeSessionId, holders))

  // (1) present-but-dead
  const hit = store.nodeAcrossWorkspaces(id)
  if (hit && hit.node.kind === 'terminal') {
    // Only report spawned when we actually (re)booted — an already-live
    // process is a no-op double-recover (LOW).
    const exact = canRestoreExact(hit.node as TerminalNodeData)
    const wanted = bootsTerminalsFor(hit.workspaceId) && !ptys.get(id) && exact
    const forked = wanted && heldSession(hit.node as TerminalNodeData)
    const didSpawn = wanted && spawnTracked(hit.node)
    return {
      ok: true, id, name: hit.node.name, workspaceId: hit.workspaceId,
      workspaceName: workspaceName(hit.workspaceId), spawned: didSpawn, legacy: false, exact, forked, ...notStarted(id, wanted, didSpawn)
    }
  }

  const snap = recoverable.get(id)
  if (snap) {
    const orch = activeOrch()
    const plan = planRecovery(snap, {
      activeWorkspaceId: store.focusedId,
      workspaceExists: (wid) => store.list().workspaces.some((w) => w.id === wid),
      nodeExists: (pid) => store.nodeAcrossWorkspaces(pid) !== undefined,
      isOrch: (pid) => {
        const peer = store.nodeAcrossWorkspaces(pid)
        return peer?.node.kind === 'terminal' && (peer.node as TerminalNodeData).orch === true
      },
      currentOrchId: orch?.id ?? null
    })
    const added = store.addNodeToWorkspace(plan.targetWorkspaceId, snap.node) as TerminalNodeData
    for (const peerId of plan.peerEdges) store.connectAcross(added.id, peerId)
    if (plan.orchEdge) store.connectAcross(added.id, plan.orchEdge)
    // EXACT-CONTEXT gate: boot only when the exact session is restorable —
    // never a fresh/stray session masquerading as recovery.
    const exact = canRestoreExact(added)
    const wanted = plan.spawn && exact
    const forked = wanted && heldSession(added)
    const didSpawn = wanted && spawnTracked(added)
    recoverable.remove(id)
    return {
      ok: true, id, name: added.name, workspaceId: plan.targetWorkspaceId,
      workspaceName: workspaceName(plan.targetWorkspaceId), spawned: didSpawn, legacy: false, exact, forked, ...notStarted(id, wanted, didSpawn)
    }
  }

  // (3) legacy fallback from the registry (no full snapshot).
  const entry = agents.lookup(id)
  if (!entry) throw new Error(`No recoverable agent '${id}'`)
  const wsExists = store.list().workspaces.some((w) => w.id === entry.workspaceId)
  const targetWs = wsExists ? entry.workspaceId : store.focusedId
  const harness = harnessFor(entry.command)
  const node: TerminalNodeData = {
    kind: 'terminal', id, name: entry.name, preset: entry.preset,
    command: entry.command, cwd: entry.cwd, orch: entry.orch, role: entry.role,
    // Carry the recorded session ref so legacy recover resumes the exact
    // session (R2 fix), not a fresh one.
    ...(harness && entry.sessionRef ? { [harness.sessionField]: entry.sessionRef } : {}),
    position: { x: 240, y: 200 }, size: DEFAULT_TERMINAL_SIZE
  }
  const added = store.addNodeToWorkspace(targetWs, node) as TerminalNodeData
  const orch = activeOrch()
  if (orch && orch.id !== added.id) store.connectAcross(added.id, orch.id)
  const exact = canRestoreExact(added)
  const wanted = bootsTerminalsFor(targetWs) && exact
  const forked = wanted && heldSession(added)
  const didSpawn = wanted && spawnTracked(added)
  return {
    ok: true, id, name: added.name, workspaceId: targetWs,
    workspaceName: workspaceName(targetWs), spawned: didSpawn, legacy: true, exact, forked, ...notStarted(id, wanted, didSpawn)
  }
}

/** A recover that meant to boot and could not: the toast says why, not "resumes later". */
function notStarted(id: string, wanted: boolean, didSpawn: boolean): { blocked?: string } {
  if (!wanted || didSpawn) return {}
  return { blocked: agents.lookup(id)?.failure?.why ?? 'it would not start' }
}

/**
 * Permanent terminal retirement — ONE primitive for every path that ends a
 * terminal's life (remove, workspace remove, cut, rebind death). Ordering is
 * the contract: interrupt the dispatch while its stamp still exists, clear
 * the first-party facts (untrack deliberately preserves them for ordinary
 * switches, so an ending MUST clear them or a moved/recovered id inherits a
 * phantom in-turn veto — Sol r5), then tear down observation. The kill
 * itself stays with the caller: cut awaits it, remove fire-and-forgets.
 */
function retireTerminal(id: string, why: string): void {
  dispatchService.interruptAgent(id, why)
  turns.clearOpenTurnFact(id)
  turns.forgetPane(id)
  paneFollower.forget(id)
  // A dead generation's lease holder becomes invisible and its late release
  // a no-op — a reborn id must never inherit a stranded submission window.
  defaultProducerLease().retire(id)
  // Same rule for the mirror's linger window: an armed one belongs to the
  // dead generation and would detach a reborn id's fresh mirror.
  lazyTerminals.forget(id)
  // A retired terminal has no phase; leaving one behind is a board row and a
  // drain reference that outlive the card.
  sessionSync.unwatch(id)
  herdrPhases.forget(id, true)
  turns.untrack(id)
  // Unsettled dial turns belong to the pane that was asked; a reborn id
  // must not inherit a pending ask nothing will ever confirm.
  tuneAsks.forget(id)
  tuningCache.forget(id)
  tuningAnnounced.delete(id)
}

/** How long a pane the boot sweep closed gets before it is looked at again. */
const SWEEP_CONFIRM_MS = 4000

/** The boot sweep closed these. Said once they are seen gone: one still there stays on the board. */
function noteSwept(sessions: readonly string[]): void {
  if (sessions.length === 0) return
  const confirm = async (): Promise<void> => {
    const live = await liveNow()
    for (const session of sessions.filter((name) => !live.has(name))) {
      const entry = agents.list().find((candidate) => sessionNameFor(candidate.id) === session)
      if (entry) agents.deactivate(entry.id)
      store.recordEvent('terminal.swept', entry?.id ?? session, entry?.name ?? session, 'it had no card, so it was closed at launch')
    }
  }
  setTimeout(() => void confirm().catch((error) => console.error('Confirming the boot sweep failed:', error)), SWEEP_CONFIRM_MS).unref()
}

/** Live panes no card reaches, for the board. Empty when the store cannot be read whole. */
async function listStrayPanes(): Promise<StrayPane[]> {
  const mux = multiplexer()
  if (!mux) return []
  try {
    return strayPanes([...(await liveNow())], store.allTerminalIdsStrict(), agents.list())
  } catch (error) {
    console.error('Listing panes with no card failed:', error)
    return []
  }
}

/** End a stray by hand: the same proof the sweep needs, asked again at the moment of the act. */
async function endStrayPane(session: string): Promise<CloseOutcome> {
  const stray = (await listStrayPanes()).find((pane) => pane.session === session)
  if (!stray) return { ok: false, error: 'That pane is not running without a card any more.' }
  if (!ptys.holdsHostClaim()) return { ok: false, error: 'This app does not own the terminal server, so it ends nothing.' }
  if (!stray.proved || stray.terminalId === null) {
    return { ok: false, error: 'Nothing proves this app started that pane, so it was left running.' }
  }
  const closed = await terminalCloser.close(stray.terminalId)
  if (!closed.ok) return closed
  agents.deactivate(stray.terminalId)
  store.recordEvent('terminal.killed', stray.terminalId, stray.name ?? session, 'a pane with no card')
  return closed
}

/** How often a no-mirror card or a running agent's pane is re-read. */
const PANE_FOLLOW_MS = 2000

/** A terminal whose card has only its pane to go on: no session file behind it. */
const hasNoRecord = (command: string): boolean => harnessFor(command)?.turns !== 'file'

const paneFollower = new PaneFollower({
  candidates: () => {
    // Cards with no record of their own (Shells, scraped harnesses) — and the
    // agents of the open workspace that are RUNNING with no mirror. A restart
    // or a workspace switch drops every mirror, and then a Claude agent's live
    // turn has only herdr's bare "working": the chat feed's thinking line and
    // tool line had nothing to show and stood still (owner 12-11: thinking
    // 不更新). Their panes are read here so the feed keeps being told what
    // they are doing; a file-backed record still supplies the turns' words.
    const onCanvas = new Set<string>()
    const ids: string[] = []
    for (const node of store.focusedState.nodes) {
      if (node.kind !== 'terminal' || ptys.get(node.id) || closingTerminals.has(node.id) || node.servedSession) continue
      onCanvas.add(node.id)
      if (hasNoRecord(node.command)) ids.push(node.id)
    }
    for (const id of turns.runningWithoutMirror()) {
      if (onCanvas.has(id) && !ids.includes(id)) ids.push(id)
    }
    return ids
  },
  live: async (ids) => {
    const sessions = await liveNow()
    return new Set(ids.filter((id) => sessions.has(sessionNameFor(id))))
  },
  capture: async (id) => {
    const mux = multiplexer()
    const name = sessionNameFor(id)
    return (mux?.captureAsync ? await mux.captureAsync(name) : mux?.capture(name)) ?? null
  },
  // Asked again: a capture takes a while, and the card may have gone or got a mirror.
  publish: (id, text) => {
    if (store.nodeAcrossWorkspaces(id) && !ptys.get(id) && !closingTerminals.has(id)) turns.observePane(id, text, isAgentTerminal(id))
  },
  gone: (id) => {
    turns.forgetPane(id)
    noteDetachedDeath(id)
  }
})
const paneFollowTimer = setInterval(() => void paneFollower.tick(), PANE_FOLLOW_MS)
paneFollowTimer.unref()

const terminalCloser = new TerminalCloser({
  kill: (id) => ptys.killAndWait(id),
  survived: (id, why) => {
    const hit = store.nodeAcrossWorkspaces(id)
    console.error(`Terminal ${id} survived its close: ${why}`)
    store.recordEventIn(hit?.workspaceId ?? store.focusedId, 'terminal.kill-failed', id, hit?.node.name ?? id, why)
  }
})

/**
 * Retire these terminals and end them, returning the ones that would not go.
 * The ended stay in closingTerminals until the caller's removal is done, or a
 * mirror or a wake could boot a pane under a card about to be deleted. A survivor
 * is taken back: its card is the only handle on it, so it must see and reach it.
 */
async function endTerminals(ids: readonly string[], why: string): Promise<Survivor[]> {
  for (const id of ids) {
    closingTerminals.add(id)
    retireTerminal(id, why)
  }
  const survivors = await terminalCloser.closeAll(ids)
  for (const { id } of survivors) {
    closingTerminals.delete(id)
    const hit = store.nodeAcrossWorkspaces(id)
    if (hit?.node.kind !== 'terminal' || panePresence(id) !== true) continue
    try {
      spawnTracked(hit.node as TerminalNodeData)
    } catch (error) {
      console.error(`Taking back terminal ${id} failed:`, error)
    }
  }
  return survivors
}

/**
 * The node store and the PTY table, as the two functions agent-tuning wants.
 *
 * Module scope because THREE callers need the identical object — the desktop's
 * two IPC handlers and the phone's three routes. A second copy built at the
 * mobile call site is how the two surfaces would come to disagree about which
 * cache they read and whose asks they remember.
 */
/**
 * In place, with exact context: the kill ends the pane, the spawn resumes the
 * same session under the card's current command and env (the recover path's
 * own guarantee). The route dial and the model/effort dials both restart here.
 *
 * killAndWait, not kill: kill returns before the pane is torn down, and a
 * spawn that lands first re-attaches to the dying pane, ignoring the new
 * command; and kill does nothing for a pane running with no mirror attached.
 * The node is read AFTER the wait, so the spawn takes the command as saved.
 */
async function respawnInPlace(id: string): Promise<boolean> {
  const current = store.nodeAcrossWorkspaces(id)?.node
  if (current?.kind !== 'terminal') return false
  // Before the kill: ending a running agent that cannot start again loses it.
  const cannot = bootBlockOf(current as TerminalNodeData)
  if (cannot) {
    console.error(`respawn ${id}: ${cannot.why} It was left running.`)
    return false
  }
  try {
    await ptys.killAndWait(id)
  } catch (error) {
    console.error(`respawn ${id}: the old pane would not end, so nothing was started`, error)
    return false
  }
  const node = store.nodeAcrossWorkspaces(id)?.node
  if (!node || node.kind !== 'terminal') return false
  return spawnTracked(node)
}

/**
 * Work a restart would cut that the turn phase cannot show (QA 2026-11-03): an
 * open dispatch, a held submission window, undelivered text in the box — and,
 * for a card the tracker does not follow (no mirror), herdr saying it works or
 * asks. herdr errs towards idle, so it only ever adds a refusal.
 */
function turnUnseen(id: string): boolean {
  if (dispatchService.hasOpenDispatch(id) || defaultProducerLease().holderOf(id) !== null || defaultProducerLease().isContaminated(id)) return true
  if (turns.phaseOf(id) !== undefined) return false
  const status = agentStatus(sessionNameFor(id))
  return status === 'working' || status === 'blocked'
}

/** Where a card's turns go, for a model pick: routed through the gateway (its catalog and levels), or direct. */
function cardRouteFor(node: TerminalNodeData): { routed: boolean; catalog: readonly string[]; levelsOf: (id: string) => readonly string[] } {
  const state = routeService.state()
  const levelsOf = (id: string): readonly string[] => state.models.find((m) => m.id === id)?.levels ?? []
  if (state.status !== 'online') return { routed: false, catalog: [], levelsOf }
  return { routed: routeService.routeOf(node) !== 'direct', catalog: state.models.map((m) => m.id), levelsOf }
}

/** The effort levels a claude card's model takes: its route's catalog row, else null (claude's own). */
function cardEffortChoices(id: string): readonly string[] | null {
  const node = store.nodeAcrossWorkspaces(id)?.node
  if (node?.kind !== 'terminal' || !harnessHas('routeEffortChoices', node.command)) return null
  const where = cardRouteFor(node)
  if (!where.routed) return null
  const levels = where.levelsOf(routeService.routeOf(node))
  return levels.length > 0 ? levels : null
}

/** A direct claude line, with an alias `--model` sent as the gateway's id when claude's settings route claude there. */
function directClaudeLine(command: string): string {
  if (!isClaudeCommand(command) || !/\s--model[=\s]/.test(command)) return command
  let settings: unknown = null
  try {
    settings = JSON.parse(readFileSync(path.join(homedir(), '.claude', 'settings.json'), 'utf8'))
  } catch {
    return command
  }
  if (!claudeSettingsGateway(settings)) return command
  const state = routeService.state()
  return state.status === 'online' ? withGatewayModel(command, state.models.map((m) => m.id)) : command
}

/**
 * A new claude agent's model pick on a card the default route will take: the
 * pick becomes its route, as a live pick on a routed card does, so the route
 * cannot outrank it (claude-model-route.ts).
 */
function routedNewAgent(node: TerminalNodeData): TerminalNodeData {
  const model = /\s--model(?:=|\s+)(\S+)/.exec(node.command)?.[1]
  if (model === undefined || !isClaudeCommand(node.command)) return node
  const where = cardRouteFor(node)
  if (!where.routed) return node
  const plan = launchPick({ command: node.command, knob: 'model', value: model, ...where })
  return 'route' in plan && plan.route !== undefined ? { ...node, command: plan.command, route: plan.route } : node
}

/**
 * A new agent's launch from the prompt box's pick: every harness the gateway
 * can carry reads the one list (shared/new-agent-pick.ts, claude-model-route.newAgentPlan).
 */
function newAgentLaunch(command: string, tune: unknown): { command: string; route?: string } {
  const offer = launchOfferFor(command)
  const harness = harnessFor(command)?.id
  if (harness === undefined || !ROUTABLE[harness]) return { command: launchCommand(command, tune, offer) }
  const state = routeService.state()
  const online = state.status === 'online'
  return newAgentPlan({
    command,
    tune,
    offer,
    catalog: online ? state.models.map((m) => m.id) : [],
    levelsOf: (id) => state.models.find((m) => m.id === id)?.levels ?? []
  })
}

/** A model or effort pick, as a launch flag: saved on the card, then a restart in place (agent-relaunch.ts). */
function relaunchDeps(): RelaunchDeps {
  return {
    node: (id) => {
      const node = store.nodeAcrossWorkspaces(id)?.node
      return node?.kind === 'terminal' ? node : null
    },
    phaseOf: (id) => turns.phaseOf(id),
    delivering: (id) => turnUnseen(id),
    save: (id, patch) => {
      store.updateNodeUnsafe(id, patch)
      if (patch.route !== undefined) routeService.cardChanged(id)
    },
    live: (id) => ptys.get(id) !== undefined || paneAlive(id),
    restorable: (node) => routeService.restorable(node),
    cannotStart: (node) => bootBlockOf(node)?.why ?? null,
    respawn: (id) => void respawnInPlace(id)
  }
}

function tuneDeps(): TuneDeps {
  return {
    // ACROSS WORKSPACES, not just the focused one. store.node() searches only
    // what the desktop is currently looking at, and the phone can be scoped to
    // a different workspace entirely — a card there would have answered "no
    // such terminal" and drawn a blank rail. The fleet readout already spans
    // every workspace (it is built from the durable registry), so the per-card
    // route has to reach as far or the two disagree about the same card.
    node: (id) => {
      const node = store.nodeAcrossWorkspaces(id)?.node
      return node?.kind === 'terminal' ? node : null
    },
    write: (id, data) => ptys.get(id)?.write(data),
    relaunch: (id, patch) => relaunchInPlace(relaunchDeps(), id, patch),
    routeFor: (node) => cardRouteFor(node),
    effortChoices: (id) => cardEffortChoices(id),
    asks: tuneAsks,
    cache: tuningCache,
    // The RTE dial: offered only when the gateway is online and the card's
    // harness can be routed; 'direct' first, then the catalog, groups first.
    routeChoices: (id) => {
      const state = routeService.state()
      if (state.status !== 'online') return null
      const node = store.nodeAcrossWorkspaces(id)?.node
      if (node?.kind !== 'terminal' || !harnessHas('routeDial', node.command)) return null
      return ['direct', ...state.models.map((m) => m.id)]
    }
  }
}

/**
 * EVERY agent with a card, not only the open workspace's: the roster spans
 * workspaces that are not loaded, and a card there wears the same tag. The
 * durable registry holds exactly what a readout needs (command, cwd, session
 * ref), so nothing has to be resident to be readable. Ids with nothing
 * recorded are ABSENT rather than null — a card with no reading draws no tag.
 */
function tuningFleet(): Record<string, AgentTuning> {
  return fleetTuning(agents.list(), tuningCache, (id) => store.nodeAcrossWorkspaces(id) !== undefined)
}

/**
 * Tell the renderer this card's dials CHANGED, and only then.
 *
 * Activity fires several times a second while a turn runs; the model an agent
 * answers on changes perhaps twice a day. The cache makes the question cheap
 * (one stat on an unchanged file) and this makes the answer quiet.
 */
function announceTuning(terminalId: string): void {
  const node = store.node(terminalId)
  if (node?.kind !== 'terminal') return
  const tuning = tuningCache.of(subjectOf(node))
  if (tuning === null) return
  const stamp = `${tuning.model ?? ''}|${tuning.effort ?? ''}`
  if (tuningAnnounced.get(terminalId) === stamp) return
  tuningAnnounced.set(terminalId, stamp)
  const row = { terminalId, tuning }
  mainWindow?.webContents.send('terminal:tuning', row)
  // The phone is the owner's own surface and gets the same frame, filtered to
  // its own canvas by the stream (mobile-api onTuning).
  tuningBus.emit('tuning', row)
}

/**
 * EVERY CLAUDE CARD'S SUBAGENTS (subagent-sweep.ts): an agent whose turn ended
 * on "Waiting for N background agents" is not resting, and the full view deals
 * each subagent's transcript as a card after its parent. Polled, change-gated:
 * the renderer and the phone hear a card only when its list moved.
 */
// What each transcript said is kept across a restart, so the next run reads only what was
// appended. COOKREW_KEEP_SIGNALS=0 keeps nothing: every restart scans every transcript again.
const subagentReader = new SubagentReader(
  process.env.COOKREW_KEEP_SIGNALS === '0' ? {} : { store: new SignalsStore(path.join(cookrewHome(), 'subagent-signals.json')) }
)
const subagentSweep = new SubagentSweep({
  cards: () =>
    agents.list().flatMap((entry) => {
      const node = store.nodeAcrossWorkspaces(entry.id)?.node
      const card = node?.kind === 'terminal' ? subagentCardOf(entry.id, node) : null
      return card ? [card] : []
    }),
  holders: () => liveSessionHolders(),
  locate: (cwd, sessionId) => locateClaudeSessionFile(cwd, sessionId),
  read: (transcript, startedAt) => subagentReader.read(transcript, startedAt),
  readOther: (card) => harnessSubagents.read(card.harness as ChildHarness, card.sessionId),
  forget: (transcript) => subagentReader.forget(transcript),
  monitors: (transcript, startedAt) => subagentReader.monitors(transcript, startedAt),
  announceMonitors: (row) => {
    if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('terminal:monitors', row)
    monitorBus.emit('monitors', row)
  },
  announce: (row) => {
    if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('terminal:subagents', row)
    subagentBus.emit('subagents', row)
  }
})
/** Often enough that a subagent's newest action reads as live; the reader makes an unchanged tick a stat per file. */
const SUBAGENT_SWEEP_MS = 2_500
setInterval(() => void subagentSweep.tick().catch((error) => console.error('Subagent sweep failed:', error)), SUBAGENT_SWEEP_MS).unref()

/**
 * Close a card. A terminal's card goes only once its process has: see
 * terminal-close.ts. Its own workspace, not the one on screen: a phone can close
 * a card while the desktop looks elsewhere (focus is only focus, ruling 11-04).
 */
async function removeNode(id: string, opContext: { actor?: EventActor; via?: string | null } = {}): Promise<CloseOutcome> {
  const node = store.nodeAcrossWorkspaces(id)?.node
  // NOTE: turn history is deliberately NOT cleared on kill — it is the third
  // recovery net (resolveClaudeSessionId matches it to the real session when
  // no snapshot/registry ref exists). Disk-capped at 100/agent, negligible;
  // clearing it destroyed a recovery signal for nothing (R2 fix).
  // killAndWait clears the input-provenance fact, and only on a proven death:
  // a surviving pane's box is still real.
  if (node?.kind === 'terminal') {
    const [survivor] = await endTerminals([id], 'terminal removed')
    if (survivor) return { ok: false, error: survivor.error }
    // Its turn ends on the TODO board: what it held goes for review, or nobody could ever take it up.
    boardTurnsNow?.forget(id)
    // Its roles were installed for this card alone (role-session.ts): they go with it.
    roleService.removed(id)
  }
  try {
    // Everything below only once the process is gone: a card that keeps a
    // survivor keeps its door, its route and its lease.
    // A removed remote card forgets its door; a re-import signs in afresh.
    doorTranscripts.delete(id)
    doorWatch.forget(id)
    // "END THIS SESSION" means at the door, too. The card is the caller's only
    // handle on a session running at someone else's app; closing it without
    // telling the door left that session — its workspace, its agents — running
    // there for nobody. Best effort and off the critical path: the card goes
    // whatever the door says, and a door that cannot be reached is logged.
    if (node?.kind === 'terminal' && node.servedSession) void endSessionAtDoor(node)
    defaultProducerLease().forgetTerminal(id)
    routeService.forget(id)
    browserThumbs.forget(id)
    forgetCardWindow(USE_WINDOWS_FILE, id)
    const browserStopped = node?.kind === 'browser'
      ? browserManager.discard(id)
      : browserManager.remove(id)
    store.withOpContext(opContext, () => store.removeNodeAcross(id))
    firstTasks.cardGone(id)
    heldPrompts.drop(id)
    agents.deactivate(id)
    await browserStopped
    return { ok: true }
  } finally {
    closingTerminals.delete(id)
  }
}

/** Fork an agent from one of its turns — shared by IPC, CLI and mobile. */
function forkTerminal(sourceId: string, turnIndex?: number): TerminalNodeData {
  return forkTerminalOp({ store, ptys, turns, spawnTerminal: spawnTracked }, sourceId, turnIndex)
}

interface CreateTerminalOpts {
  name: string
  preset: string
  position?: { x: number; y: number }
  orch?: boolean
  /** Work here instead of the focused canvas's directory (a chore card in ~/.cookrew/chores). */
  cwd?: string
  /** Boot a fresh agent from a saved role instead of a bare preset. */
  roleName?: string
  /**
   * Its first prompt, submitted once the agent's TUI is quiet (the global
   * prompt box makes an agent from a prompt; owner, 2026-11-01).
   */
  prompt?: string
  /**
   * `name` is a stand-in read off `prompt` (the global prompt box): Sous names
   * the card properly once it answers, unless it was renamed meanwhile.
   */
  autoName?: boolean
  /**
   * A person's first task (the first screen): held until the agent's composer
   * is drawn, through its sign-in, and never typed into anything else.
   */
  patient?: boolean
  /**
   * The model and effort a new agent starts on (the prompt box's tune chip,
   * owner 2026-11-01): launch flags, checked against the harness's offer
   * (shared/launch-tune). A role or a `command` keeps its own line. Unknown:
   * it arrives over IPC and HTTP, and launchCommand keeps only what it offers.
   */
  tune?: unknown
  /**
   * Run THIS instead of the preset's command. Used by a placed remote-orch
   * card, whose command is a line to someone else's orch, not a local harness.
   */
  command?: string
  /**
   * Made from the chat page's box (loose-words.ts): words waiting there for an @ go into its
   * first prompt ahead of its own, each "who: words"; who is the box's speaker (a sandbox's user id).
   */
  loose?: { who?: unknown }
  /** Its card goes in this workspace, working in its folder (a room member's make: room/room-make.ts); absent: the focused one. */
  workspaceId?: string
  /** The room member who made it (TerminalNodeData.madeBy). */
  madeBy?: string
}

/** A folder as the OS resolves it; as given when it cannot be read. */
function realDir(dir: string): string {
  try {
    return realpathSync(dir)
  } catch {
    return dir
  }
}

/**
 * The preset a role starts on: the one asked for, else the one its source agent
 * ran; an unknown one, or a shell, gives way to the first agent preset, so a
 * role is never typed into a shell.
 */
function rolePresetFor(role: { preset: string }, asked?: string): (typeof PRESETS)[number] {
  const picked = PRESETS.find((p) => p.name === (asked || role.preset))
  if (picked && picked.command.trim() !== '') return picked
  return PRESETS.find((p) => p.command.trim() !== '') ?? PRESETS[PRESETS.length - 1]
}

/** The line a role launches (team fork): a pre-v2 role's saved line, else its preset's. */
function roleLaunchCommand(role: AgentRole & { legacy?: true }): string {
  return role.legacy && role.command.trim() ? role.command : rolePresetFor(role).command
}

function createTerminal(opts: CreateTerminalOpts): CanvasNode {
  const role = opts.roleName ? roles.get(opts.roleName) : undefined
  if (opts.roleName && !role) throw new Error(`No saved role '${opts.roleName}'`)

  // A v2 role carries no command: it starts on rolePresetFor's preset. A legacy
  // role keeps the exact line it was saved with.
  const preset = role && !role.legacy ? rolePresetFor(role, opts.preset) : (PRESETS.find((p) => p.name === opts.preset) ?? PRESETS[PRESETS.length - 1])
  const legacyRole = role?.legacy && role.command.trim() ? role : undefined
  const terminal: TerminalNodeData = {
    kind: 'terminal',
    id: randomUUID(),
    name: opts.name || role?.name || preset.name,
    preset: legacyRole ? legacyRole.preset : preset.name,
    // The catalogs are read only when a pick came with the ask: most terminals bring none.
    command:
      opts.command ??
      (legacyRole ? legacyRole.command : opts.tune === undefined ? preset.command : newAgentLaunch(preset.command, opts.tune).command),
    cwd: opts.cwd ?? (opts.workspaceId ? store.workspaceState(opts.workspaceId).dir : store.focusedState.dir),
    orch: opts.orch ?? false,
    role: role ? role.name : null,
    position: opts.position ?? { ...DEFAULT_CANVAS_POSITION },
    size: DEFAULT_TERMINAL_SIZE,
    ...(opts.madeBy ? { madeBy: opts.madeBy } : {})
  }
  // Checked, and a boot pointer's session copy written, BEFORE the card exists:
  // a harness that cannot load a role by file, or a copy that cannot be written,
  // leaves nothing behind (role-service.ts).
  if (role) roleService.assertDelivery(terminal.command)
  const roleBoot = role ? (roleService.bootMessageFor(terminal) ?? '') : ''
  // A pick from the one list carries its route (model-pick.ts); an older bare alias is routed as before.
  const pickedRoute = !legacyRole && opts.command === undefined && opts.tune !== undefined ? newAgentLaunch(preset.command, opts.tune).route : undefined
  const placed = pickedRoute !== undefined ? { ...terminal, route: pickedRoute } : opts.tune === undefined ? terminal : routedNewAgent(terminal)
  // The person chose this folder for the agent, on a screen saying what it may
  // do there: the owner's ruling (2026-11-05) is that this answers Claude's trust
  // dialog. By real path: Claude keys its answer on one, and /tmp is a symlink.
  if (opts.patient === true && harnessHas('firstBootPrep', terminal.command)) trustDirectory(realDir(terminal.cwd), claudePrep().claudeJson)
  const added = opts.workspaceId ? store.addNodeToWorkspace(opts.workspaceId, placed) : store.addNode(placed)
  spawnTracked(added as TerminalNodeData)
  countUsage('terminal_opened')
  if (terminal.command.trim() !== '') countUsage('agent_started')
  // A bare shell takes no first prompt: typed into zsh, the words would run as a command.
  const own = typeof opts.prompt === 'string' && terminal.command.trim() ? opts.prompt.trim() : ''
  // Made from the chat page's box: the words waiting there for an @ come in with its own.
  const swallowed = own && opts.loose ? (looseWordsDoor?.takeNew(added.id, own, opts.loose.who) ?? null) : null
  const first = firstPromptOf(own, swallowed?.prompt, opts.madeBy)
  const boot = [roleBoot, first].filter(Boolean).join('\n\n')
  // The hold types the whole boot (role message included) but shows and hands back
  // only the person's own words: the role text never lands in first-run.json or the
  // box (Test Line #21 and #23).
  if (opts.patient === true && first) firstTasks.hold(added.id, first, added.kind === 'terminal' ? added.preset : preset.name, boot)
  else if (boot) {
    const session = ptys.get(added.id)
    if (session) {
      injectWhenReady(session, boot, { gone: () => ptys.get(added.id) !== session }).catch((error) => console.error('Boot prompt injection failed:', error))
    } else if (first && heldForTrust(agents.lookup(added.id)?.failure)) {
      // Held for its folder: the words go in once the person trusts it (trustCardFolder).
      heldPrompts.hold(added.id, boot)
    } else if (first) {
      swallowed?.giveBack()
      noteInputLost(added.id)
    }
  }
  if (opts.autoName && first) {
    void autoNameTerminal(added.id, added.name, first).catch((error) => console.error('Naming the new agent failed:', error))
  }
  return added
}

// ---- team fork / save + roles (spec: team-fork-roles v1, Forge lane) ----

async function teamFork(spec: TeamForkSpec, options: { stay?: boolean } = {}): Promise<WorkspaceMeta> {
  const meta = await forkTeam(forkDepsFor(options), spec)
  store.recordEvent('team.forked', meta.id, meta.name)
  return meta
}

function teamForkDeps(): Parameters<typeof forkTeam>[0] {
  return {
    store,
    turns,
    roles,
    teams,
    ptys,
    switchWorkspace: (id) => void switchWorkspace(id),
    adoptNode: adoptLiveNode,
    isWorking: terminalIsWorking,
    carrySession: carrySessionToPastedCard,
    git: { gitInfo: (dir) => gitCache.info(dir), addWorktree },
    worktreeRoot: path.join(cookrewHome(), 'worktrees'),
    // A role-mode fork loads its role by file, never typed in (role-service.ts).
    roleDelivery: {
      command: (role) => roleLaunchCommand(role),
      assert: (command) => roleService.assertDelivery(command),
      boot: (node) => roleService.bootMessageFor(node)
    }
  }
}

/**
 * A CUT card arrives with its conversation. Two things have to move, because
 * the paste changes BOTH coordinates a session is found by:
 *
 *   the ledger  keyed by TERMINAL ID, and a terminal must re-id on paste —
 *               so without this the transcript opens blank even when the
 *               agent itself resumes perfectly (the “Homelab Codex” report).
 *   the session keyed by WORKDIR for claude and pi, and the copy adopts the
 *               target workspace's dirs — the same repoint the workdir move
 *               already does, which is why it is the same function.
 *
 * Codex and OpenCode need only the first: their refs are global addresses, so
 * carrying the binding is enough to resume from anywhere.
 */
function carrySessionToPastedCard(from: TerminalNodeData, to: TerminalNodeData): void {
  const history = turnStore.load(from.id)
  // T4: the LEDGER copy is gone with the writer — a file-backed card's history
  // is derived from a transcript the paste does not move, so the new id reads
  // the same stream the old one did. What DOES have to move is the marks: they
  // are keyed by terminal id, and a title the owner wrote is not derivable from
  // anything. Without this a cut-and-paste silently strips every Sous title off
  // the card, which is exactly the loss this phase exists to prevent.
  const marks = copyMarks(from.id, to.id)
  if (marks.failed > 0) {
    console.error(`Pasted card ${to.id}: ${marks.failed} mark(s) could not be carried across`)
  }
  carrySessionToCwd({
    node: from,
    fromCwd: from.cwd,
    toCwd: to.cwd,
    toNodeId: to.id,
    turns: history
  })
}

// ---- SELECT-mode clipboard: copy/cut a selection, paste it anywhere ----

/** Is this terminal mid-turn? Only phases in UNCOPYABLE_PHASES refuse; a
 *  detached (untracked) terminal reads as not-working — the paste result
 *  carries `staleSource` so that blindness is surfaced, not hidden. */
function terminalIsWorking(id: string): boolean {
  // A detached terminal reads as not-working — the paste carries
  // staleSource instead of blocking on a detector's guess.
  const activity = turns.listVerified().find((a) => a.terminalId === id)
  return activity !== undefined && UNCOPYABLE_PHASES.has(activity.phase)
}

/**
 * Is there live work on this terminal? The rule lives in session-liveness.ts —
 * imported by this wiring AND by its test, so the two cannot drift. This
 * function only gathers the facts.
 */
/**
 * Is there live work on this terminal? The rule lives in session-liveness.ts.
 *
 * phaseOf, NOT list().find(): list() maps activityOf over every tracked
 * terminal and activityOf walks the whole xterm buffer, so asking it for one
 * scalar cost a full fleet walk PER TERMINAL — and the drain asks once per
 * terminal per resident workspace. That is O(workspaces x terminals^2 x
 * scrollback) every five seconds on the main thread, which is wave C's
 * O(attached x panes) wearing a different hat, in the module written to make
 * that impossible. Measured on the live app under the flag: it put an ~11s
 * floor under EVERY http route, including /api/workspaces, which does no work
 * at all.
 */
function hasLiveWork(id: string): boolean {
  return terminalHasLiveWork({
    phase: turns.phaseOf(id),
    hasOpenDispatch: dispatchService.hasOpenDispatch(id)
  })
}

const teamClipboard = new TeamClipboard({
  activeId: () => store.focusedId,
  workspaces: () => store.list().workspaces,
  workspaceState: (id) => store.workspaceState(id),
  activeNodes: () => store.focusedState.nodes,
  isWorking: terminalIsWorking,
  paste: (spec) => copyTeam(teamForkDeps(), spec),
  // Cut removal is WORKSPACE-SCOPED: identity-moved notes/browsers now
  // exist in the target under the SAME id, so an id-based cross-workspace
  // lookup could remove the freshly pasted card instead of the source.
  // The source is inactive by construction (same-workspace cut refused),
  // but its cut agents' detached sessions are still ALIVE — end them now
  // (kill reaches sessions with no live PTY), not at the next
  // startup reap. Moved notes/browsers have nothing to tear down.
  // A cut MOVES the session, so the copy will resume the very file the source
  // is still appending to. An inactive workspace's agents are detached, not
  // dead, so they are ended here — before the paste, not after it. killAndWait
  // throws on a survivor rather than letting `new-session -A` reattach it.
  stopCut: async (nodeIds, fromWorkspaceId, intoWorkspaceId) => {
    const state = store.workspaceState(fromWorkspaceId)
    const targetDirs = store.list().workspaces.find((w) => w.id === intoWorkspaceId)?.dirs ?? []
    // All of them before any kill, and where the paste will boot them, which is
    // the target's folder unless it also lists theirs. A card with no process
    // has nothing to lose, so it goes and its new card says what it needs.
    for (const node of state.nodes) {
      if (node.kind !== 'terminal' || !nodeIds.includes(node.id)) continue
      if (!ptys.get(node.id) && panePresence(node.id) === false) continue
      const block = bootBlockOf({ id: node.id, command: node.command, cwd: resolveTargetDir(node.cwd, undefined, targetDirs) })
      if (block) throw new Error(`"${node.name}" was not moved: ${block.why} It was left running.`)
    }
    for (const node of state.nodes) {
      if (node.kind !== 'terminal' || !nodeIds.includes(node.id)) continue
      retireTerminal(node.id, 'terminal cut')
      defaultProducerLease().forgetTerminal(node.id)
      defaultProducerLease().clearProvenanceOnDeath(node.id)
      await ptys.killAndWait(node.id)
    }
  },
  removeCut: async (nodeIds, fromWorkspaceId) => {
    const state = store.workspaceState(fromWorkspaceId)
    for (const node of state.nodes) {
      if (node.kind !== 'terminal' || !nodeIds.includes(node.id)) continue
      retireTerminal(node.id, 'terminal cut')
      defaultProducerLease().forgetTerminal(node.id)
      defaultProducerLease().clearProvenanceOnDeath(node.id)
      ptys.kill(node.id)
      agents.deactivate(node.id)
    }
    store.removeNodesFromWorkspace(fromWorkspaceId, nodeIds)
  }
})

function teamClipSet(
  nodeIds: string[],
  cut: boolean,
  worktree?: { name: string }
): TeamClipStatus {
  return teamClipboard.set(nodeIds, cut, worktree)
}

function teamClipStatus(): TeamClipStatus | null {
  return teamClipboard.status()
}

async function teamPaste(): Promise<TeamCopyResult> {
  const cut = teamClipboard.status()?.cut === true
  const result = await teamClipboard.paste()
  // This is the paste's ONE operation event/toast. copyTeam batches its state
  // append without per-node/per-cable events, so a 30-node paste neither
  // floods the renderer nor schedules 59 redundant event-log entries.
  store.recordEvent(
    cut ? 'team.moved' : 'team.copied',
    result.workspaceId,
    result.workspaceName,
    `${result.copiedNodes} node${result.copiedNodes === 1 ? '' : 's'}` +
      (result.staleSource ? ' · context as of last visit' : '')
  )
  return result
}

/**
 * A fork a phone asked for boots where it stands: the phone takes its own seat
 * on the new workspace, and the desktop stays on what it was showing.
 */
function forkDepsFor(options: { stay?: boolean }): Parameters<typeof forkTeam>[0] {
  if (!options.stay) return teamForkDeps()
  return {
    ...teamForkDeps(),
    bootTerminals: (id) => {
      bootWorkspaceInPlace(
        {
          nodesOf: (wid) => callNodesOf(wid),
          boot: (node) => bootTerminal(node as TerminalNodeData),
          onError: (node, error) => console.error(`boot failed for ${node.id}:`, error)
        },
        id
      )
    }
  }
}

/**
 * FEATURE 1: workspace pre-populated from a saved team template. Routes
 * through the team-fork engine (native session restore included), so the
 * workspace.created event carries the 'team fork' detail.
 */
async function createWorkspaceFromTeam(
  name: string,
  dir: string,
  team: string,
  options: { stay?: boolean } = {}
): Promise<WorkspaceMeta> {
  const verdict = workspaceCheck(store, name, dir)
  if (!verdict.ok) throw new Error(verdict.reason)
  const meta = await workspaceFromTemplate(forkDepsFor(options), { name, dir: verdict.dir, team })
  trustChosenWorkspaceFolder(verdict.dir)
  countUsage('workspace_created')
  return meta
}

/**
 * IMPORT a template as a SESSION: a new workspace holding one terminal — the
 * entry orchestrator — that reaches the served crew over HTTP. The team runs on
 * the owner's side; the caller talks to the one door. See import-session.ts.
 *
 * `target` is the served origin+slug. With no target (a LOCAL import, the
 * fixture path) the orch still points at 127.0.0.1's own listener, so the flow
 * is exercisable end to end before any public relay exists.
 */
function orchMirrorScript(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'orch-mirror.mjs')
    : path.join(dirname, '../../resources/orch-mirror.mjs')
}

/** The remote-import card's transport, resolved for dev and packaged. */
/**
 * THE CALLER'S SIDE OF IMPORTING A SERVED TEAM — one set of operations,
 * reached from the desktop over IPC and from the phone over the mobile API.
 *
 * The phone used to be refused ("served teams can only be imported from the
 * desktop app") on the reasoning that a phone has no terminal to place. It
 * never needed one: the card is placed and spawned HERE, at the desktop, and
 * the phone is a remote view of this canvas — placing a preset from the phone
 * already works that way. The refusal was a missing route, not a rule.
 *
 * Every Bearer and every key stays in this process either way.
 */
const serveOps = {
  inspect: (link: string) => inspectServeAddress(link),
  browse: async (link: string) => {
    const account = parseAccountAddress(link)
    if (!account) return { ok: false as const, reason: 'bad-address' as const }
    try {
      const found = await fetch(new URL(`/v1/doors/@${account.handle}`, account.origin), {
        redirect: 'manual',
        signal: AbortSignal.timeout(5000)
      })
      if (!found.ok) return { ok: false as const, reason: 'not-serving' as const }
      const body = (await found.json()) as { doors?: unknown }
      const doors = Array.isArray(body.doors) ? body.doors : []
      return {
        ok: true as const,
        handle: account.handle,
        teams: doors.map(publicTeam).filter((t): t is BrowsedTeam => t !== null)
      }
    } catch {
      return { ok: false as const, reason: 'unreachable' as const }
    }
  },
  /**
   * THE GATE — which walk, what the door said, and the two verbs that pay
   * (serve-gate.ts). `intent` is the sheet's BUY A SEAT press and nothing
   * else; the phone's verbs (mobile-api /api/serve/*) run these same functions.
   */
  gate: (link: string, intent?: 'buy') => serveGate.gate(link, intent),
  checkout: (link: string) => serveGate.checkout(link),
  settle: (link: string, rail: 'x402' | 'stripe', session?: string, shown?: string) =>
    serveGate.settle(link, rail, session, shown),
  import: async (
    link: string,
    position?: { x: number; y: number },
    paid?: { price: string; asset: string; rail: 'x402' | 'stripe' }
  ) => {
      const inspected = await inspectServeAddress(link)
      if (!inspected.ok) return inspected
      const node = orchTerminalNode(
        inspected.face,
        inspected.target,
        orchLineScript(),
        randomUUID(),
        store.focusedState.dir,
        position ?? { x: 160, y: 120 },
        // The receipt, taken at the moment of admission — not re-derived
        // later, when the door may be quoting a different price.
        { openedAt: Date.now(), ...(paid ? { paid } : {}) }
      )
      const placed = store.addNode(node)
      /**
       * PLACING IS THE COMMITMENT; booting the terminal is not.
       *
       * A throw here used to reject the whole call, so the sheet showed a raw
       * internal error — no herdr pane labelled … ensureSession first — while
       * the card sat on the canvas anyway. The person was told it failed and
       * given the thing at the same time, which is the worst of both.
       *
       * The card is placed. If its terminal could not start this second it
       * starts when the card is opened, like every other card that boots late.
       */
      try {
        spawnTracked(placed as TerminalNodeData)
      } catch (error) {
        console.error(`import: ${inspected.face.name} was placed but did not boot: ${String(error)}`)
      }
      store.recordEvent('session.imported', inspected.face.name, inspected.face.door, link.trim())
      return { ok: true as const, node: placed }
  }
}

function orchLineScript(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'orch-line.mjs')
    : path.join(dirname, '../../resources/orch-line.mjs')
}

/** A public face is small; anything larger is not a face we should parse. */
const MAX_FACE_BYTES = 64 * 1024

/** One team, as a directory listing describes it. Validated, like any face. */
interface BrowsedTeam {
  title: string
  door: string
  agents: number
  access: 'account' | 'paid'
  priceUsd?: string
  live: boolean
  /** The address to import — built here so the sheet never assembles one. */
  link: string
}

/**
 * A directory entry, validated before anything renders it.
 *
 * This is a stranger's registry answering over the network, so it is treated
 * exactly like a door's face: a known shape, bounded, or nothing.
 */
function publicTeam(value: unknown): BrowsedTeam | null {
  if (typeof value !== 'object' || value === null) return null
  const raw = value as Record<string, unknown>
  const title = safeFaceName(raw.title)
  const door = safeFaceName(raw.door)
  const handle = typeof raw.handle === 'string' ? raw.handle : ''
  const name = typeof raw.name === 'string' ? raw.name : ''
  if (title === null || door === null || !handle || !name) return null
  if (raw.access !== 'account' && raw.access !== 'paid') return null
  const priceUsd = typeof raw.priceUsd === 'string' ? raw.priceUsd.slice(0, 32) : undefined
  return {
    title,
    door,
    agents: Number.isFinite(raw.agents) ? (raw.agents as number) : 0,
    access: raw.access,
    ...(priceUsd !== undefined ? { priceUsd } : {}),
    live: raw.live !== false,
    link: `@${handle}/${name}`
  }
}

/**
 * ONE PROXY for every relayed door this app is reaching.
 *
 * Started the first time one is needed rather than at boot: a caller who never
 * imports a relayed team never has a listener they did not ask for.
 */
let callerProxy: RelayProxy | null = null
/**
 * The one in-flight start, so two callers cannot each begin one.
 *
 * A boot-time start and a first import raced: both saw `callerProxy` null,
 * both started a listener, and both wrote the file a card reads its port from.
 * Whichever lost still held a socket, and the first call through the loser
 * failed with nothing in any log to say why. A promise is the whole fix —
 * everybody waits on the same start.
 */
let callerProxyStarting: Promise<RelayProxy> | null = null

function relayProxy(): Promise<RelayProxy> {
  if (callerProxy) return Promise.resolve(callerProxy)
  if (!callerProxyStarting) {
    callerProxyStarting = startRelayProxy({
      log: (message) => console.error(message),
      // A card placed months ago starts with nothing in memory. This is how it
      // finds its door again without being imported a second time.
      resolve: resolveDoor,
      /**
       * THE CARD'S OWN LINE, ON THE ACCOUNT (v3-04c). The third caller of a
       * listed door is `orch-line.mjs`, in the card's PTY — a separate process
       * that cannot mint a call token because minting needs this Mac's
       * cookrew.dev session. So it asks here, and the answer comes from the
       * SAME `doorBearer` the transcript and END use: one function, one rule
       * about listed versus direct, one caller at the door.
       *
       * The target is the proxy's own loopback end, which is where a listed
       * door is always reached — exactly as `doorTranscriptFor` addresses it.
       */
      bearer: async (name) => {
        const port = (await relayProxy()).port
        return doorBearer(doorPort, { origin: `http://127.0.0.1:${port}`, slug: name }, name)
      },
      account: () => accounts.account()?.username ?? null
    }).then((proxy) => {
      callerProxy = proxy
      return proxy
    })
  }
  return callerProxyStarting
}

/**
 * Where to actually send a request for this target.
 *
 * A dialled door is its own address. A RELAYED door is a name, so the door
 * record is fetched from the directory it names — for its seal key, which the
 * caller pins from this moment on — and the request goes to the loopback end
 * of the relay instead.
 */
async function reachable(
  target: ServeTarget
): Promise<{ at: ServeTarget; listed: boolean; live: boolean } | null> {
  if (!target.door) return { at: target, listed: false, live: true }
  try {
    const found = await fetch(new URL(`/v1/doors/${target.door}`, target.origin), {
      redirect: 'manual',
      signal: AbortSignal.timeout(5000)
    })
    if (!found.ok) return null
    const record = (await found.json()) as {
      sealKey?: unknown
      transport?: unknown
      live?: unknown
    }
    // No key means nothing to pin, and an unpinned relayed door is one the
    // relay could stand in the middle of. Refused rather than reached.
    if (typeof record.sealKey !== 'string' || record.transport !== 'relay') return null
    const proxy = await relayProxy()
    // Which directory this door came from, kept — a name alone does not say,
    // and guessing would look a team up on a registry it was never on.
    rememberDoor(target.door, target.origin)
    proxy.serve({ name: target.door, key: record.sealKey, relayOrigin: target.origin })
    // The SAME shape as a dialled door, so everything downstream — the
    // sign-in, the 402, the settle — is unchanged and unaware.
    return {
      at: { origin: `http://127.0.0.1:${proxy.port}`, slug: target.door, door: target.door },
      listed: true,
      live: record.live !== false
    }
  } catch {
    return null
  }
}

/**
 * Read a served door's public face — what the owner chose to publish.
 *
 * Hostile until proven otherwise: this fetches an address a user pasted, from
 * the MAIN process, and what comes back becomes a card's command. So the
 * request does not follow redirects (a public-looking address must not bounce
 * the probe onto loopback), is time- and size-bounded, and the body is
 * validated into a known shape before any consumer sees it.
 */
async function inspectServeAddress(
  link: string
): Promise<
  | { ok: true; target: ServeTarget; face: ImportFace }
  | {
      ok: false
      reason: 'bad-address' | 'not-serving' | 'unreachable' | 'offline' | 'flaky'
    }
> {
  const target = parseServeAddress(link)
  if (!target) return { ok: false, reason: 'bad-address' }
  /**
   * WHAT WE ALREADY KNOW when the face fetch fails.
   *
   * A door we just read a record for is not an address that might not exist,
   * and it is certainly not evidence that the person's own app is down. Held
   * out here so the catch can say something true instead of the worst guess.
   */
  let known: { listed: boolean; live: boolean } = { listed: false, live: false }
  try {
    const reached = await reachable(target)
    if (!reached) return { ok: false, reason: 'not-serving' }
    const { at, listed, live } = reached
    known = { listed, live }
    // LISTED BUT NOT THERE is its own answer. A team whose record exists and
    // whose author's machine is simply shut is not a wrong address, and being
    // told "nobody is serving a team at that address" sends a person off to
    // check a link that was right all along.
    if (listed && !live) return { ok: false, reason: 'offline' }
    const res = await fetch(`${at.origin}/${at.slug}/crew`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(5000)
    })
    if (!res.ok) return { ok: false, reason: failedButKnown(known) }
    const body = await res.arrayBuffer()
    if (body.byteLength > MAX_FACE_BYTES) return { ok: false, reason: 'not-serving' }
    const face = validateFace(JSON.parse(new TextDecoder().decode(body)))
    if (face === null) return { ok: false, reason: 'not-serving' }
    return { ok: true, target, face }
  } catch {
    // The SAME judgement as above. Thrown or refused, the question is what we
    // knew before we asked — not which line of ours noticed.
    return { ok: false, reason: known.listed ? failedButKnown(known) : 'unreachable' }
  }
}

/**
 * A door we know exists did not answer. Which is it?
 *
 * `flaky` matters because the alternative sentence blames the reader's own
 * machine for a team the app had just been told was live, which is the most
 * damaging thing this flow can say: a correct address, a working setup, and a
 * message sending them to check both.
 */
function failedButKnown(known: { listed: boolean; live: boolean }): 'offline' | 'flaky' | 'not-serving' {
  if (!known.listed) return 'not-serving'
  return known.live ? 'flaky' : 'offline'
}

async function importTemplateAsSession(
  team: string,
  position?: { x: number; y: number }
): Promise<WorkspaceMeta> {
  const snapshot = teams.load(team)
  if (!snapshot) throw new Error(`No saved template '${team}' to import`)
  const callerWs = store.focusedId

  // REQ 1 — a REAL session: a new workspace forked from the template, the team
  // booted from its saved sessions, WITH A GIT WORKTREE per repo dir.
  // workspaceFromTemplate hardcodes worktree:false (the "no worktree" bug), so
  // import forks directly with worktree enabled. forkTeam switches to it.
  const dir = snapshot.dir || store.focusedState.dir
  const meta = await forkTeam(teamForkDeps(), {
    name: `${snapshot.name} · session`,
    nodeIds: [],
    choices: [],
    fromSavedTeam: team,
    dirs: dir.length > 0 ? [dir] : undefined,
    worktree: true
  })
  // VERSION PIN — the rail says which template edition this session runs.
  const sessionNodes = store.workspaceState(meta.id).nodes
  cutTemplatePins(sessionNodes.filter((n) => n.kind === 'terminal').map((n) => n.id))

  // REQ 2 — the PROXY. Find the session's entry orchestrator and place a proxy
  // terminal back in the CALLER's workspace that mirrors it over the SAME mobile
  // API the phone uses (resources/orch-mirror.mjs: GET /turns, POST /input). So
  // the caller talks to the orch from their own canvas; the crew runs in the
  // session with its worktree.
  const entryName = entryAgentOf(snapshot)
  const orch = sessionNodes.find(
    (n): n is TerminalNodeData => n.kind === 'terminal' && n.name === entryName
  )
  store.switchWorkspace(callerWs)
  if (orch) {
    const proxy: TerminalNodeData = {
      kind: 'terminal',
      id: randomUUID(),
      name: `${snapshot.name} ▸ ${orch.name}`,
      preset: 'Shell',
      // No env-var prefix: a pane may exec argv without a shell, so the script
      // sets TLS trust itself and takes the origin as a flag.
      command:
        `node ${orchMirrorScript()} ${orch.id} ` +
        `--origin https://127.0.0.1:${MOBILE_HTTPS_PORT} --name ${JSON.stringify(orch.name)}`,
      cwd: store.focusedState.dir,
      orch: false,
      role: null,
      position: position ?? { x: 160, y: 120 },
      size: DEFAULT_TERMINAL_SIZE
    }
    const placed = store.addNode(proxy)
    spawnTracked(placed as TerminalNodeData)
    store.recordEvent('session.imported', meta.name, orch.name, `proxy → ${orch.id}`)
  }
  return meta
}

function teamSaveTracked(name?: string, nodeIds?: string[]): TeamMeta {
  const meta = teamSaveInner(name, nodeIds)
  store.recordEvent('team.saved', meta.name, meta.name, `${meta.terminalCount} agents`)
  // A saved template IS a version — so SAVE cuts a version pin on every agent
  // it snapshotted, at that agent's current checkpoint. Without this the save
  // was invisible: the template existed but no rail marker said "this is V1",
  // so nothing on the canvas changed and the author could not see what they
  // saved. The pin is per-terminal because the rail is per-terminal, and it is
  // the same cut call the fork/import paths use, so the marker is identical.
  cutTemplatePins(nodeIds)
  return meta
}

/**
 * Cut a version pin on each saved agent's rail at its latest checkpoint.
 * Silent per-terminal: an agent with no completed turn has nothing to pin, and
 * a failed cut on one agent must not sink the save of the rest.
 */
function cutTemplatePins(nodeIds?: string[]): void {
  const saved = store
    .terminals()
    .filter((t) => !nodeIds || nodeIds.includes(t.id))
  for (const term of saved) {
    try {
      const history = turns.history(term.id)
      if (history.length === 0) continue
      const atIndex = history[history.length - 1].index
      const pin = cutVersionPin(pinStore.list(term.id), {
        atIndex,
        // The latest record's uuid — identical in ledger and file space, so
        // the pin anchors compaction-proof (checkpoint-session-alignment).
        atUuid: history[history.length - 1].uuid,
        scrollLine: ptys.get(term.id)?.paneScrollState().historySize ?? 0,
        cutAt: Date.now()
      })
      pinStore.add(term.id, pin)
    } catch (error) {
      console.error(`template save: could not pin ${term.id}:`, error)
    }
  }
}

function teamSaveInner(name?: string, nodeIds?: string[]): TeamMeta {
  return teams.save(store.focusedState, (id) => turns.history(id), name, nodeIds)
}

interface RoleSaveInput {
  nodeId: string
  name: string
  rolePrompt: string
}

/**
 * The pre-v2 save (role:save, /api/role/save, `cookrew role save`): a role
 * written by hand from a prompt, scanned like a distilled one and refused on
 * a secret. Checkpoint provenance and session copies are retired: a role is
 * distilled from the agent's record now (role:distill).
 */
function roleSaveTracked(input: RoleSaveInput): ListedRole {
  const saved = roleService.saveWritten(input)
  if (!saved.ok) throw new Error(saved.error)
  store.recordEvent('role.saved', saved.role.name, saved.role.name, saved.role.source?.preset ?? '')
  return roles.get(saved.role.id) ?? { ...saved.role, preset: saved.role.source?.preset ?? '', command: '', rolePrompt: saved.role.prompt }
}

/** role:save-draft: a reviewed draft, saved whole or refused with its findings. */
function roleSaveDraftTracked(draft: unknown): RoleSaveResult {
  const saved = roleService.save(draft)
  if (saved.ok) store.recordEvent('role.saved', saved.role.name, saved.role.name, saved.role.source?.preset ?? '')
  return saved
}

/**
 * Debug input injection: drives the renderer through Electron's real input
 * pipeline (same hit-testing and event handlers as user clicks), so UI flows
 * can be verified headlessly alongside `app-shot`.
 */
async function injectInput(args: string[]): Promise<string> {
  if (!mainWindow) throw new Error('No window')
  return injectWindowInput(mainWindow.webContents, args)
}

/**
 * The canvas pictures the screen wall draws. Its capturer is the main window,
 * injected so the store itself never imports Electron and can be tested.
 */
const workspaceShots = new WorkspaceShots({
  capturer: {
    capture: async (rect, maxWidth) => {
      if (!mainWindow || mainWindow.webContents.isDestroyed()) throw new Error('no window')
      // A window of this process can shrink its own picture. The daemon's cannot
      // decode one, so its webContents takes the width instead and the app does
      // the shrinking (electron-shim.ts · capturePageScaled).
      const scaled = mainWindow.webContents as unknown as {
        capturePageScaled?: (r: { x: number; y: number; width: number; height: number }, w: number) => Promise<{ toJPEG(quality: number): Buffer }>
      }
      if (maxWidth > 0 && typeof scaled.capturePageScaled === 'function') return scaled.capturePageScaled(rect, maxWidth)
      const image = await mainWindow.webContents.capturePage(rect)
      return maxWidth > 0 && image.getSize().width > maxWidth ? image.resize({ width: maxWidth }) : image
    }
  }
})

/**
 * Every workspace's picture, for the desktop wall (IPC) and the phone's
 * (GET /api/workspaces/shots) alike. Swept here rather than on a timer: a wall
 * opening is the only moment anything reads these, so it is the only moment
 * a stale one costs.
 */
function currentWorkspaceShots(): Record<string, { src: string; at: number }> {
  workspaceShots.sweep(store.list().workspaces.map((w) => w.id))
  return workspaceShots.all()
}

async function captureWindow(): Promise<string> {
  if (!mainWindow) throw new Error('No window')
  const image = await mainWindow.webContents.capturePage()
  const file = path.join(ptys.runtimeDir, `app-shot-${Date.now()}.png`)
  await import('node:fs/promises').then((fs) => fs.writeFile(file, image.toPNG()))
  return file
}

/**
 * Latest browser thumbnails. Kept here (not just in renderer state) so the
 * mobile companion can serve them as images to the phone's canvas cards —
 * pushed by the renderer's capturePage() loop with the flag off, taken from
 * the headless page main itself owns with the flag on.
 */
const browserThumbs = new BrowserThumbCache({
  // The last picture of each browser, past a restart: a tile's front page shows the page as last seen.
  keep: browserThumbKeep(),
  // peek, not get: drawing a thumbnail must never be what launches a browser.
  // A page that cannot be photographed right now (navigating, mid-resize) is
  // ordinary, not an error: the card keeps its last frame and the next poll
  // tries again.
  capture: async (browserId) =>
    streamsCard(browserId) && !showsThisMachine(browserId)
      ? ((await browserManager.peek(browserId)?.snapshot().catch(() => null)) ?? null)
      : null
})

/**
 * A phone polled /thumb. What that heartbeat has to trigger depends on who
 * owns the page: with the flag OFF the desktop renderer must keep its legacy
 * webview capture running even while hidden, and with it ON main takes the
 * picture itself — which is what a phone-only viewer needs, since the desktop
 * loop is paused whenever its window is hidden and skips the zoomed card.
 */
async function noteBrowserViewed(browserId: string): Promise<void> {
  if (streamsCard(browserId)) {
    await browserThumbs.refresh(browserId)
    return
  }
  // The keep-alive decision (with its TTL) lives entirely in the renderer's
  // phoneViewingRef — main just relays the heartbeat. No map is held here, so
  // an unauth LAN client polling /thumb with junk ids cannot accumulate state.
  if (mainWindow && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('browser:phone-viewing', browserId)
  }
}

/** A workspace tile's page with no picture anywhere: started once, photographed, stopped (browser-tile-wake.ts). */
const tileWake = createTileWake({
  held: (id) => browserThumbs.frame(id) !== undefined,
  running: (id) => browserManager.liveIds().includes(id),
  wakeable: (id) => store.nodeAcrossWorkspaces(id)?.node.kind === 'browser' && streamsCard(id) && !showsThisMachine(id),
  start: async (id) => (await browserManager.get(id)) !== null,
  capture: (id) => browserThumbs.refresh(id, { force: true }),
  usedSince: (id, since) => browserManager.liveIds(since).includes(id),
  stop: (id) => browserManager.remove(id)
})

/** Decided once per launch: on by default where a Chrome is installed (launch-defaults.ts). */
let interactiveBrowserDecision: boolean | null = null
const interactiveBrowserEnabled = (): boolean => {
  interactiveBrowserDecision ??= interactiveBrowserDefault(process.env, () => findChrome() !== null)
  return interactiveBrowserDecision
}
/** Main draws this card: a use card always, a page when headless Chrome owns pages (browser-owner.ts). */
const streamsCard = (browserId: string): boolean => interactiveBrowserEnabled() || mainDrawsCard(activeBrowserNode(browserId), false)
const desktopBrowserStreamToken = randomUUID()

/**
 * A browser card wherever it lives — the canvas on screen first (the cheap
 * common case), then every other workspace. The headless page of a card in a
 * workspace nobody is looking at keeps running (owner ruling 2026-11-04), so
 * its viewers, page state and opened tabs must still find their card.
 */
function activeBrowserNode(browserId: string): BrowserNodeData | null {
  const node = store.node(browserId) ?? store.nodeAcrossWorkspaces(browserId)?.node
  return node?.kind === 'browser' ? node : null
}

/** Reflect real headless-page navigation/title state into the browser node. */

function recordHeadlessPageState(
  browserId: string,
  tabId: string,
  state: HeadlessPageState
): boolean {
  const node = activeBrowserNode(browserId)
  if (!node) return true
  // Chrome's private failure document is an implementation detail, not the
  // address the user or agent requested. Persisting it makes a later sync try
  // to navigate to chrome-error:// explicitly.
  if (isChromiumErrorPage(state.url)) return true
  const patch = pageStatePatch(node, tabId, state, nativePages.isLoaded(browserId))
  if (patch === 'left') return false
  if (patch !== 'same') store.updateNodeUnsafe(browserId, patch)
  return true
}

/** Adopt a real target=_blank/window.open page into the browser-node tab model. */
function recordHeadlessTabOpened(browserId: string, tab: BrowserTab): void {
  const node = activeBrowserNode(browserId)
  if (!node) return
  const tabs = browserTabs(node)
  if (tabs.some((candidate) => candidate.id === tab.id)) return
  const updated = store.updateNodeUnsafe(browserId, {
    tabs: [...tabs, tab],
    activeTabId: tab.id,
    url: tab.url
  })
  if (updated?.kind === 'browser') void browserManager.syncNode(updated).catch(() => undefined)
}

/** A page target closed itself (window.close); keep the tab model truthful. */
function recordHeadlessTabClosed(browserId: string, tabId: string): void {
  const node = activeBrowserNode(browserId)
  if (!node) return
  const tabs = browserTabs(node)
  if (tabs.length <= 1 || !tabs.some((tab) => tab.id === tabId)) return
  const remaining = tabs.filter((tab) => tab.id !== tabId)
  const wasActive = activeBrowserTab(node).id === tabId
  const nextActive = wasActive ? remaining[0] : activeBrowserTab(node)
  const updated = store.updateNodeUnsafe(browserId, {
    tabs: remaining,
    activeTabId: nextActive.id,
    url: nextActive.url
  })
  if (updated?.kind === 'browser') void browserManager.syncNode(updated).catch(() => undefined)
}

/** Application Support half of a headless browser profile. */
const browserProfileRoot = (): string =>
  path.join(app.getPath('userData'), 'interactive-browser')

/**
 * Every card's cookies, session ones included, kept sealed beside its profile
 * across a Chrome restart (card-cookie-vault.ts). The owner wants it on for
 * every card and every site, with no exclusion list (11-28);
 * `cardCookieVault.forgetAll()` is the action a future settings toggle calls.
 */
const cardCookieVault = createCardCookieVault({ safeStorage, profileRoot: browserProfileRoot })
/**
 * THE OWNER'S SIGN-INS, SHARED BY THEIR CARDS AND THEIR MACS (signin-jar.ts,
 * signin-share.ts, signin-jar-sync.ts; owner 12-08, after Kumomado). Sealed with
 * the keychain key here; end to end between Macs. Never a served workspace's card.
 */
const signinShare = createSigninShare({
  jar: createJarStore({ file: path.join(app.getPath('userData'), 'signin-jar.bin'), sealer: electronSealer(safeStorage) }),
  ownsCard: (browserId) => {
    const hit = store.nodeAcrossWorkspaces(browserId)
    return !!hit && hit.node.kind === 'browser' && !isServedWorkspace(hit.workspaceId)
  },
  // Called only after boot: the manager is declared below.
  liveCards: () => browserManager.liveIds(),
  live: (browserId) => browserManager.peek(browserId) ?? null,
  changed: () => scheduleJarSync(5_000)
})
const signinJarKeys = createJarKeyStore(path.join(app.getPath('userData'), 'signin-jar-keys.bin'), electronSealer(safeStorage))
const signinJarApi: JarApi = {
  get: async () => {
    const got = await accounts.authed<JarRemote>('/v2/me/signin-jar')
    return got.ok ? got.value : null
  },
  putMac: async (publicKey) => (await accounts.authed('/v2/me/signin-jar/mac', { method: 'PUT', body: JSON.stringify({ publicKey }) })).ok,
  put: async (base, envelope) => {
    const sent = await accounts.authedResponse('/v2/me/signin-jar', { method: 'PUT', body: JSON.stringify({ base, envelope }) })
    if (!sent.ok) return null
    const body = (await sent.response.json().catch(() => ({}))) as { version?: unknown }
    if (sent.response.status === 409) return { conflict: Number(body.version ?? -1) }
    return sent.response.ok && typeof body.version === 'number' ? { version: body.version } : null
  }
}
let jarSyncTimer: ReturnType<typeof setTimeout> | null = null
let jarSyncing = false
/** The next sync between Macs: soon after a change here, else every five minutes. */
function scheduleJarSync(ms = 5 * 60_000): void {
  if (jarSyncTimer) clearTimeout(jarSyncTimer)
  jarSyncTimer = setTimeout(() => void runJarSync(), ms)
  jarSyncTimer.unref?.()
}
async function runJarSync(): Promise<void> {
  if (jarSyncing) return scheduleJarSync(10_000)
  jarSyncing = true
  try {
    const report = await syncJar({ api: signinJarApi, deviceId: () => accounts.account()?.deviceId ?? null, share: signinShare, keys: signinJarKeys })
    if (report.state === 'pulled' || report.state === 'pushed') console.error(`[cookrew] sign-in jar: ${report.state} (${report.cookies} sign-in cookies, version ${report.version})`)
  } catch (error) {
    console.error('[cookrew] sign-in jar: sync failed:', error instanceof Error ? error.message : error)
  } finally {
    jarSyncing = false
    scheduleJarSync()
  }
}
scheduleJarSync(30_000)
// Kumomado's sync_once on this Mac: every minute, what changed in a running card reaches the others.
/** Write a web view's localStorage into the card's page (on its origin only), when takes says so of what the page has. */
async function writeCardStorage(cardId: string, storage: PageStorage, takes: (before: unknown) => boolean): Promise<number> {
  const live = browserManager.peek(cardId) ?? (await browserManager.get(cardId))
  const before = live ? await liveStorage(() => live.evaluate(READ_STORAGE_SCRIPT), storage.origin) : null
  if (!live || before === null || !takes(before)) return 0
  const n = await live.evaluate(writeStorageScript(storage))
  // A sign-in arrives as keys the page lacked (Telegram's user_auth): a page that read its storage at load shows it only once reloaded.
  if (typeof n === 'number' && n > 0 && addsKeys(before, storage)) void live.evaluate('setTimeout(() => location.reload(), 0)').catch(() => undefined)
  return typeof n === 'number' && n > 0 ? n : 0
}

/**
 * A card's real page on the owner's phone, signed in (card-signin.ts, native/native_pages_phone.go): one site's
 * cookies out, and the phone's sign-in back into the card, the jar and the owner's other cards.
 */
const cardSigninDeps: CardSigninDeps = {
  pageOf: (cardId) => {
    const hit = store.nodeAcrossWorkspaces(cardId)
    if (!hit || hit.node.kind !== 'browser' || isServedWorkspace(hit.workspaceId)) return null
    return activeBrowserTab(hit.node as BrowserNodeData).url
  },
  cookiesOf: async (cardId) => {
    const answer = await cookiesForNative({ live: (id) => browserManager.peek(id), vault: cardCookieVault, isCard: () => true }, cardId)
    return 'cookies' in answer ? answer.cookies : null
  },
  lacking: (cardId, have) => signinShare.lacking(cardId, have),
  save: async (cardId, cookies) => {
    const saved = await cookiesFromNative({ live: (id) => browserManager.peek(id), vault: cardCookieVault, isCard: () => true }, cardId, cookies)
    if ('saved' in saved && saved.saved > 0 && (signinShare.give(cardId, cookies) ?? 0) > 0) void signinShare.reach(cardId).catch(() => 0)
    return saved
  },
  // Started when none runs: after a restart the card's Chrome is down until something shows it.
  readStorage: async (cardId, origin) => {
    const live = browserManager.peek(cardId) ?? (await browserManager.get(cardId))
    return live ? liveStorage(() => live.evaluate(READ_STORAGE_SCRIPT), origin) : null
  },
  // The phone's sign-in kept in localStorage, back into the card's page (on its origin only).
  writeStorage: (cardId, storage) => writeCardStorage(cardId, storage, () => true)
}
setInterval(() => void signinShare.sweep().catch((error) => console.error('[cookrew] sign-in jar: sweep failed:', error)), 60_000).unref()

/**
 * Caches half of the same profile — `~/Library/Caches/<app>/interactive-browser`
 * on macOS, where Chrome splits a user-data-dir in two.
 *
 * Derived as the sibling of appData (Electron's path list has no 'cache' key)
 * and keyed by userData's own basename, because the app NAME differs in case
 * from the directory on disk. Anywhere the profile is not split this resolves
 * to a path that does not exist, and every caller reads that as nothing to do.
 */
const browserCacheRoot = (): string =>
  path.join(
    path.dirname(app.getPath('appData')),
    'Caches',
    path.basename(app.getPath('userData')),
    'interactive-browser'
  )

// C-2 ownership: one headless process/profile per active browser node. Cast
// viewers and trusted agent commands both resolve through this manager.
// THE USES (use-instances.ts): a Mac display or window, an adb phone, a
// camera — each a browser card the cast streams and the agent drives.
// Driving THIS Mac from a viewer or an agent is a decision, never a default:
// the remote desk holds it, and everything below asks.
/**
 * This PC's hand under the MyGo app (windows-input.ts): the app's own SendInput,
 * asked across the owner link. Null everywhere else, the Electron build of
 * Windows included, which shares no screen.
 */
const windowsHand = windowsHandFor(process.platform, app as unknown as ShellApp)
const sessionReader = createSessionReader({
  read: () =>
    process.platform === 'darwin'
      ? readMacSession()
      : windowsHand
        ? windowsHand.session().then(({ locked }) => ({ locked, displayAsleep: false, grant: null }))
        : linuxSession(process.env, commandRun)
})
// Fixed for the life of this process, and read once: it is a helper process.
let listedApp: string | null = null
if (process.platform === 'darwin') {
  void readMacListedApp().then((bundle) => {
    listedApp = bundle
  })
}
let heldUnlockKey: SealKeyPair | null = null
const unlockKey = (): SealKeyPair => (heldUnlockKey ??= loadUnlockKey(path.join(cookrewHome(), 'unlock-key.json')))
function currentBuild(): RemoteBuild {
  // Under the native shell this process is the runtime inside the app's bundle:
  // the app itself says who it is (core/shell · Identity, electron-shim's
  // shellIdentity), so the desk names the row System Settings actually lists —
  // "Cookrew", not "Electron" or whichever app launched the daemon.
  const mine = (app as unknown as { shellIdentity?: () => { name: string; bundle: string; exe: string; packaged: boolean } | null }).shellIdentity?.() ?? null
  return remoteBuild({
    execPath: mine?.exe || process.execPath,
    packaged: mine ? mine.packaged : app.isPackaged,
    persists: multiplexer()?.capabilities.persistsAcrossRestart === true,
    servedLive: servedSpawnContexts.size > 0,
    listedApp: listedApp ?? (mine && mine.name !== '' ? `${mine.name}.app` : null)
  })
}
let keepAwakeId: number | null = null
let stayUpId: number | null = null
// Touch ID exists only on a Mac; anywhere else the question is a dialog on this machine's own screen.
const SWITCH_DETAIL =
  process.platform === 'darwin'
    ? 'Your paired devices can unlock it with its password, from any network, until you turn this off.'
    : 'Your paired devices can take control of a card for 15 minutes, and agents can click and type here, until you turn this off.'
const confirmSwitch = singleConfirm({
  canTouch: () => process.platform === 'darwin' && systemPreferences.canPromptTouchID(),
  touch: () => systemPreferences.promptTouchID('turn on remote control of this Mac'),
  ask: async () => {
    const options = { type: 'warning' as const, message: machineCopy('Turn on remote control of this Mac?', process.platform), detail: SWITCH_DETAIL, buttons: ['Turn on', 'Cancel'], defaultId: 1, cancelId: 1 }
    return (await dialog.showMessageBox(options)).response === 0
  }
})
/** This machine's hand on Linux (xdotool): the desk and the cards ask the same one. */
const linuxHand = process.platform === 'linux' ? linuxHandFor(process.env, () => linuxScreenRefusal(process.env)) : null
// The virtual display stages one explicit window pick, never the Mac's desktop.
const PHONE_WINDOW_HELPER = 'cr-phone-window'
const phoneWindowHelper = app.isPackaged
  ? path.join(process.resourcesPath, PHONE_WINDOW_HELPER)
  : path.join(dirname, '../../resources', PHONE_WINDOW_HELPER, PHONE_WINDOW_HELPER)
function phoneViewerActive(who: ViewerWho): boolean {
  return who.admission !== undefined && admittedDevices.live().some((row) =>
    `device:${row.deviceId}` === who.key && row.tokenHash === who.admission)
}

const virtualScreen = new VirtualScreen({ onExit: () => { void phoneScreen?.end() } })
const phoneScreen = process.platform === 'darwin' && existsSync(phoneWindowHelper)
  ? new PhoneWindowSession({
      display: virtualScreen,
      viewerActive: phoneViewerActive,
      window: (id, name) => macPhoneWindow(phoneWindowHelper, listMacScreens, id, name, process.pid),
      onEnding: (card) => {
        remoteDesk.endControl(card, MAC_VIEWER)
        browserThumbs.forget(card)
        browserCast.drop(card)
        browserCastIpc.drop(card)
      },
      onRestoreError: (error) => console.error('Could not restore the phone screen window:', error)
    })
  : null

/** Remote control, kept on across a restart: a mark only the app's key opens (remote-switch-memory.ts). */
const switchMemory = sealedSwitchMemory(path.join(cookrewHome(), 'remote-switch'), electronSealer(safeStorage))
const remoteDesk = createRemoteDesk({
  phoneScreen: {
    session: phoneScreen,
    isCard: (id) => {
      const node = activeBrowserNode(id)
      return node !== null && parseUseUrl(activeBrowserTab(node).url)?.phoneScreen === true
    }
  },
  platform: process.platform,
  build: currentBuild,
  linuxRefusal: () => linuxScreenRefusal(process.env),
  linuxInput: () => linuxHand?.refusal() ?? null,
  ...(windowsHand ? { windowsInput: () => windowsHand.refusal() } : {}),
  screenAccess: () => systemPreferences.getMediaAccessStatus('screen'),
  accessibility: () => process.platform === 'darwin' && systemPreferences.isTrustedAccessibilityClient(false),
  // Under the native shell both are the app's answers, cached (electron-shim · settleGrants); Electron reads the system.
  grantsSettled: async () => {
    await (systemPreferences as unknown as { settleGrants?: () => Promise<void> }).settleGrants?.()
  },
  session: () => sessionReader.read(),
  settings: remoteSettingsFile(path.join(cookrewHome(), 'remote-control.json')),
  servedWorkspace,
  workspaceOfCard: (card) => store.nodeAcrossWorkspaces(card)?.workspaceId ?? null,
  cardName: (card) => store.nodeAcrossWorkspaces(card)?.node.name ?? card,
  record: (type, card, name, details) => store.recordEvent(type, card, name, details),
  keepAwake: {
    start: () => {
      keepAwakeId ??= powerSaveBlocker.start('prevent-display-sleep')
    },
    stop: () => {
      if (keepAwakeId !== null) powerSaveBlocker.stop(keepAwakeId)
      keepAwakeId = null
    }
  },
  // The display may sleep; the machine may not, or a locked Mac drops off the network.
  stayUp: {
    start: () => {
      stayUpId ??= powerSaveBlocker.start('prevent-app-suspension')
    },
    stop: () => {
      if (stayUpId !== null) powerSaveBlocker.stop(stayUpId)
      stayUpId = null
    }
  },
  switchMemory,
  host: (view) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('use:remote-host', view)
    remoteTray.show(view)
  },
  refreshCards: () => useInstances.refresh(),
  dropViewers: (cards) => {
    for (const card of cards) browserCast.drop(card)
  },
  openSettings: async (pane) => useInstances.sources()?.openSettings(pane),
  relaunch: () => {
    app.relaunch()
    app.quit()
  },
  unlockWords: () => {
    const key = unlockKey().publicKey
    return fingerprintOfDigest(new Uint8Array(createHash('sha256').update(Buffer.from(key, 'base64url')).digest())).words
  },
  wakeDisplay: async () => {
    await (process.platform === 'darwin' ? commandRun('/usr/bin/caffeinate', ['-u', '-t', '2']) : commandRun('xset', ['dpms', 'force', 'on']))
  }
})
const unlockDoor = createUnlockDoor({
  closed: () => remoteDesk.forgetSwitch(),
  misses: unlockMissesFile(path.join(cookrewHome(), 'unlock-misses')),
  keyPair: unlockKey,
  refusal: (who) => remoteDesk.unlockRefusal(who),
  locked: async () => {
    sessionReader.invalidate()
    return (await sessionReader.read()).locked
  },
  wake: async () => {
    await commandRun('/usr/bin/caffeinate', ['-u', '-t', '2']).catch(() => undefined)
  },
  // Held past the unlock until the viewer's picture arrives: the display would sleep, and lock the Mac again (remote-unlock.ts).
  awake: (ms) => remoteDesk.holdAwake(ms),
  typable: (password) => macKeystrokes(password).every((key) => key.code >= 0),
  type: (password) => useInstances.typeAtLock(password),
  record: (outcome, who) => store.recordEvent('remote.unlock', 'machine', 'this Mac', `${who.name}: ${outcome}`),
  // Remember on the console, inside cookrew-seal/2 only (remote-unlock.ts).
  remembered: rememberedUnlocks
})
const remoteTray = createRemoteTray(() => remoteDesk.stopAll(), process.platform)
/** Who a paired credential is: an admitted phone by its own name, the global token by what it can only be. */
function viewerWho(credential: string | null): ViewerWho {
  const id = credential ? admittedDevices.deviceFor(credential) : null
  if (id === null) return { key: 'root', name: 'A paired device', here: false }
  const device = admittedDevices.live().find((row) => row.deviceId === id)
  return { key: `device:${id}`, name: device?.name ?? 'A paired phone', here: false,
    ...(device?.tokenHash ? { admission: device.tokenHash } : {}) }
}
const unlockGrantBus = new EventEmitter()
/**
 * A NEW DEVICE ASKS TO UNLOCK THIS MAC (unlock-grant.ts). The words are in a
 * system dialog, and a yes takes a finger on Touch ID, which nothing pressing
 * the window can give. With no sensor the dialog is all there is, so it is not
 * taken while someone away, or an agent, is driving this Mac.
 */
async function confirmUnlockGrant(ask: { name: string; words: readonly string[]; signal: AbortSignal }): Promise<boolean> {
  if (process.platform === 'darwin') app.focus({ steal: true })
  const answer = await dialog.showMessageBox({
    type: 'question',
    message: `Let ${ask.name} unlock this Mac?`,
    detail: `Allow only if that device shows exactly these words:\n\n${ask.words.join('   ')}\n\nIt can then unlock this Mac with its password, from any network. You can forget it in Devices.`,
    buttons: ['Allow', 'Don’t allow'],
    defaultId: 1,
    cancelId: 1,
    signal: ask.signal
  })
  if (answer.response !== 0 || ask.signal.aborted) return false
  if (systemPreferences.canPromptTouchID()) {
    return systemPreferences.promptTouchID(`allow ${ask.name} to unlock this Mac`).then(
      () => !ask.signal.aborted,
      () => false
    )
  }
  return !remoteDesk.hostView().rows.some((row) => row.mode === 'controlling')
}
const unlockGrants = createUnlockGrantDoor({
  refusal: () => (process.platform === 'darwin' ? null : 'Only a Mac can be unlocked from another device.'),
  code: () => connectCodes.encoded(),
  unlockKey: () => unlockKey().publicKey,
  confirm: confirmUnlockGrant,
  record: (outcome, who) => store.recordEvent('remote.unlock-grant', 'machine', 'this Mac', `${who.name}: ${outcome}`),
  changed: () => unlockGrantBus.emit('changed')
})
const USE_WINDOWS_FILE = path.join(cookrewHome(), 'use-windows.json')
// Under the MyGo app this process has no image codec: frames are fitted by the app.
const shellFrameEncoder = shellFrameEncoderFor(app as unknown as ShellApp)
// And a Mac's focus is read by the app, which holds Accessibility (a phone's keyboard, T4).
const shellFocusReader = shellFocusReaderFor(app as unknown as ShellApp)
// And a desk card's region is streamed by the app (ScreenCaptureKit), screencapture where it cannot be.
const shellStreamer = shellStreamerFor(app as unknown as ShellApp)
const useInstances = createUseInstances({
  captureDir: path.join(app.getPath('userData'), 'use-capture'),
  remote: (card) => remoteGate(remoteDesk, card),
  blocked: () => remoteDesk.blocked(),
  phoneDisplayId: () => virtualScreen.held()?.id,
  phoneWindowReserved: (_card, id) => phoneScreen?.reserves(id) === true,
  phoneWindow: (card, window) => {
    if (window && phoneScreen?.matches(card, window)) return true
    void phoneScreen?.end({ card })
    return false
  },
  ...(linuxHand ? { linuxHand } : {}),
  ...(windowsHand ? { windowsHand } : {}),
  ...(shellFrameEncoder ? { encode: shellFrameEncoder } : {}),
  ...(shellFocusReader ? { focus: shellFocusReader } : {}),
  ...(shellStreamer ? { stream: shellStreamer } : {}),
  onBlocked: (card) => browserThumbs.forget(card),
  onRested: (card) => {
    void phoneScreen?.end({ card })
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('use:rested', card)
  },
  onRebound: (card) => remoteDesk.endControl(card, MAC_VIEWER),
  windowsFile: USE_WINDOWS_FILE,
  settingsGuide: (pane) => settingsGuide.open(pane)
})
/**
 * A card showing this machine's own screen. Its picture is shown to a viewer
 * the host can see and nobody else: a thumbnail has no name, no banner and no
 * Stop, so neither the wall nor the phone's grid gets one, and a watch gets no frame.
 */
const showsThisMachine = (card: string): boolean => {
  const node = store.nodeAcrossWorkspaces(card)?.node
  return node?.kind === 'browser' && parseUseUrl(activeBrowserTab(node).url)?.use === 'computer'
}
const useSignals = new UseSignalBus()
useSignals.on((signal) => {
  mainWindow?.webContents.send('use:signal', signal)
  if (signal.use === 'computer') remoteDesk.noteAgent(signal.card, store.nodeAcrossWorkspaces(signal.agent)?.node.name ?? 'An agent', signal.verb)
})

/**
 * resources/cr-disclaim: starts a card's Chrome as its own responsible app, so
 * macOS never blames Cookrew for Chrome's launch-time write into its own
 * bundle. Mac only; null (Chrome spawned directly) where it was not built.
 */
function chromeLauncher(): string | null {
  if (process.platform !== 'darwin') return null
  const binary = app.isPackaged
    ? path.join(process.resourcesPath, 'cr-disclaim')
    : path.join(dirname, '../../resources/cr-disclaim/cr-disclaim')
  return existsSync(binary) ? binary : null
}

// Cards a phone has watched: from then on their pages keep image bodies (layout/page-bodies.ts).
const watchedCards = new Set<string>()
const browserManager = new HeadlessBrowserManager({
  enabled: interactiveBrowserEnabled,
  // With the layout switch on, each card page keeps its image bodies for a phone that comes later (layout/page-bodies.ts).
  keepPageBodies: () => layoutOn(),
  wasWatched: (browserId) => watchedCards.has(browserId),
  onCardWatched: (browserId) => void watchedCards.add(browserId),
  chromePath: findChrome,
  chromeLauncher,
  profileRoot: browserProfileRoot,
  // The card's own vault, with the owner's shared sign-ins folded in (signin-share.ts).
  cookieVault: signinShare.keeper(cardCookieVault),
  // Chromium's own layout keeps downloaded components at INSTALLATION scope,
  // beside the profiles rather than inside each one. Cookrew gives every card a
  // whole user-data-dir, so without this every card downloads its own copy.
  sharedInstallationRoot: () => path.join(app.getPath('userData'), 'browser-shared'),
  deleteProfile: (browserId) => {
    // BOTH halves. macOS Chrome splits a profile across Application Support and
    // Caches; removing one left 110 orphaned cache directories behind.
    removeBrowserProfile(browserProfileRoot(), browserId)
    removeBrowserProfile(browserCacheRoot(), browserId)
  },
  resolveNode: activeBrowserNode,
  onPageState: recordHeadlessPageState,
  onTabOpened: recordHeadlessTabOpened,
  onTabClosed: recordHeadlessTabClosed,
  // A `vphone://<machine>` card is a vphone-cli guest on this Mac, reached
  // through the machine's own socket under ~/.vphone/machines (or
  // VPHONE_LIBRARY). The VM is the user's: never launched or stopped here.
  vphone: {
    makeInstance: (machine) =>
      new VphoneInstance({ machine, guest: createSocketGuest(vphoneSocketPath(machine), { machine }) })
  },
  uses: { makeInstance: (target, node) => useInstances.makeInstance(target, node) },
  // Declared below; called only after boot, never during construction.
  onInstanceGone: (browserId) => {
    remoteDesk.cardGone(browserId)
    browserCast.drop(browserId)
    browserCastIpc.drop(browserId)
    layoutRoute.drop(browserId)
  }
})

/**
 * A browser card's Chrome nobody has viewed or commanded for this long is
 * stopped, its page kept on the card (HeadlessBrowserManager.hibernateIdle);
 * the next look or agent command starts it again.
 */
const BROWSER_HIBERNATE_IDLE_MS = 10 * 60_000
setInterval(() => {
  void browserManager
    .hibernateIdle(BROWSER_HIBERNATE_IDLE_MS)
    .then((stopped) => {
      if (stopped.length > 0) console.error(`[cookrew] hibernated ${stopped.length} idle browser card(s): ${stopped.join(', ')}`)
    })
    .catch(() => undefined)
}, 60_000).unref()

/**
 * The desktop's own view of a card's Chrome: a MessagePort from main, raw
 * JPEG bytes, no socket and no token (browser-cast-ipc.ts). The phone keeps
 * the WebSocket below.
 */
const browserCastIpc = createBrowserCastIpc({
  getInstance: (browserId) => browserManager.get(browserId),
  enabled: streamsCard
})

/** The wrist's credential (watch-pairing.ts): module scope, because rotating every session ends it too. */
// A forgotten watch is let in sealed no more either: its keys and its sealed-only marks go with
// its token, by whichever road it was forgotten. Only the window's channel dropped them; a watch
// unpaired from a phone, the console or another machine kept its seal keys.
const watchPairing = new WatchPairing({ forgotten: () => void forgetWatchSeal(sealWatchKeys, sealMarks) })

/**
 * Where a phone's live view is encoded as H.264 (cast-encoder.ts): the app's
 * VideoToolbox (native/core/shell/h264.go) on a Mac under the native app.
 * Elsewhere there is no encoder (the hidden Electron window that ran WebCodecs
 * drew nothing under the shim), so every viewer keeps JPEG, as it always did.
 */
const castEncoder = shellCastEncoderFor(app as unknown as ShellApp) ?? noCastEncoder()

const browserCast = createBrowserCast({
  getInstance: (browserId) => browserManager.get(browserId),
  enabled: streamsCard,
  encoder: castEncoder,
  desktopToken: () => desktopBrowserStreamToken,
  // The console keeps its address while its data plane moves onto this Mac's
  // own name, so the Origin of that socket is the console's. Same-host alone
  // would refuse it and the browser card would never stream over the fast
  // path. Exact origins only; see companion-cors.ts.
  allowedOrigins: () => allowedCompanionOrigins(consoleOrigin()),
  // AND THE ORIGIN ONLY FILTERS — this is what authenticates the socket. The
  // global pairing token or an admitted phone's own companion token, compared
  // by the same code as every HTTP route (mobile-http.ts · tokenAccepted).
  // The TV wall's read-only token is deliberately NOT accepted: this socket
  // carries pointer and key INPUT, so admitting a read-only credential here
  // would hand it a write it does not have anywhere else.
  paired: (credential) => companionTokenAccepted(credential, (one) => admittedDevices.deviceFor(one)),
  who: viewerWho
})

/**
 * A card's page as a layout stream a phone draws itself (layout/layout-route.ts),
 * beside the live view and let in by the same pairing. Off unless
 * ~/.cookrew/replica.json says {"enabled": true}, read per viewer.
 */
const layoutRoute = createLayoutRoute({
  getInstance: (browserId) => browserManager.get(browserId),
  enabled: streamsCard,
  allowedOrigins: () => allowedCompanionOrigins(consoleOrigin()),
  paired: (credential) => companionTokenAccepted(credential, (one) => admittedDevices.deviceFor(one)),
  who: viewerWho,
  layoutOn: () => layoutOn(),
  // ROI video is encoded in the live view's own encoder window, within its session cap.
  encoder: castEncoder
})

// THE DESKTOP'S OWN WEB VIEW OF A CARD AS THE AGENTS' ENGINE while it holds the card
// (native-page-driver.ts): runs go to the owner's app, its answers come back over ipc below.
const nativePages = new NativePages({ send: (request) => mainWindow?.webContents.send('browser:native-run', request) })

const headlessBrowserCommands = new HeadlessBrowserCommandEngine({
  store,
  nativePage: (card, url) =>
    nativePages.settledDriver(card, () => {
      const node = activeBrowserNode(card)
      return node ? activeBrowserTab(node).url : url
    }),
  manager: browserManager,
  // A card an agent asked for is its own in the activity log (socket-server.ts · agentActorOf).
  addNode: (node, workspaceId, actor) => (actor ? store.withOpContext({ actor }, () => addNode(node, workspaceId)) : addNode(node, workspaceId)),
  updateNode,
  connectNodes: (aId, bId) => void store.connectAcross(aId, bId),
  // The caller's own workspace, whatever the window shows (browser-reach.ts).
  resolveBrowser: (name, terminalId) =>
    browserForCaller(store, terminalId, name, ptys.isServed(terminalId) || isServedWorkspace(store.ownerOf(terminalId)))?.node,
  homeOf: (terminalId) => store.ownerOf(terminalId),
  // The picker's list for an agent, behind the picker's own served gate and Stop (use-source-service.ts).
  sources: async (terminalId) => {
    if (ptys.isServed(terminalId)) throw new Error(SERVED_USE_REFUSED)
    const answer = await useSources.list(store.ownerOf(terminalId) ?? store.focusedId, { key: 'agent', name: 'An agent', here: false })
    if (!answer.ok) throw new Error(answer.error)
    const others = await accounts.devices().catch(() => null)
    return sourcesText(answer.value, others?.ok ? others.value.filter((d) => d.kind === 'desktop' && !d.current) : [])
  },
  onUse: (signal) => void useSignals.emit(signal),
  preview: {
    visible: (card) => mainWindow !== null && store.ownerOf(card) === store.focusedId,
    send: (frame) => {
      const node = activeBrowserNode(frame.card)
      if (node && !parseUseUrl(activeBrowserTab(node).url)) mainWindow?.webContents.send('browser:step-frame', frame)
    }
  },
  shotsDir: path.join(app.getPath('userData'), 'use-shots')
})

/** A caller's session runs here: the use surfaces are refused (use-source-service.ts). */
function servedWorkspace(workspaceId: string): boolean {
  if (isServedWorkspace(workspaceId)) return true
  return store.workspaceState(workspaceId).nodes.some((node) => node.kind === 'terminal' && ptys.isServed(node.id))
}

// THE WINDOW PICKER: the sheet's one service, over IPC here and HTTP for the phone.
const useSources = createUseSourceService({
  provider: () => useInstances.sources(),
  servedWorkspace,
  desk: remoteDesk,
  unlock: unlockDoor,
  ...(phoneScreen ? { phoneScreen } : {}),
  phoneViewerActive,
  phoneWindowReserved: (id) => phoneScreen?.reserves(id) === true,
  who: viewerWho,
  cardAt: (workspaceId, url) =>
    store.workspaceState(workspaceId).nodes.find((node): node is BrowserNodeData => node.kind === 'browser' && activeBrowserTab(node).url === url) ?? null,
  addCard: (workspaceId, card) => addNode(card, workspaceId) as BrowserNodeData,
  findCard: (id) => {
    const found = store.nodeAcrossWorkspaces(id)
    return found?.node.kind === 'browser' ? { workspaceId: found.workspaceId, node: found.node } : null
  },
  readdress: async (node, url, name) => {
    // updateNode syncs the card, and the manager swaps its device (backingOf).
    updateNode(node.id, { url, tabs: withActiveUrl(node, url).tabs })
    renameCardIn(renameDeps, node.id, name, 'suffix', false)
    const updated = store.nodeAcrossWorkspaces(node.id)?.node
    return updated?.kind === 'browser' ? updated : node
  }
})

/** A room member's action on a browser card (room/room-browse.ts · memberBrowser). Main's own request to the engine: no terminal. */
const memberBrowse = memberBrowser({
  pagesHeadless: () => interactiveBrowserEnabled(),
  headless: (card) => browserManager.syncNode(card),
  renderer: () => noBrowserEngine()
})

/** No Chrome on this machine: no engine runs a page's command, and it says so at once (launch-defaults.ts). */
function noBrowserEngine(): Promise<never> {
  return Promise.reject(new Error(noBrowserEngineWords(process.env)))
}

/**
 * A browser card made in a workspace that is not on screen (an agent's own,
 * while the owner looks elsewhere). No engine is booted — the page runs when
 * that workspace is shown — and the card is wired to its caller the same way
 * the on-screen path wires it, so `cookrew list --workspace` sees it there.
 */
function createBrowserInWorkspace(card: { url: string; name: string; terminalId: string; workspaceId: string }): {
  name: string
  adopted: boolean
} {
  const state = store.workspaceState(card.workspaceId)
  const existing = state.nodes.find(
    (n): n is BrowserNodeData => n.kind === 'browser' && n.name.toLowerCase() === card.name.toLowerCase()
  )
  if (existing) {
    if (!store.connectedTo(card.terminalId).some((n) => n.id === existing.id)) store.connect(card.terminalId, existing.id)
    return { name: existing.name, adopted: true }
  }
  const anchor = store.node(card.terminalId)
  const tab: BrowserTab = { id: randomUUID(), url: card.url, title: '' }
  const node: BrowserNodeData = {
    kind: 'browser',
    id: randomUUID(),
    name: card.name,
    url: card.url,
    tabs: [tab],
    activeTabId: tab.id,
    position: { x: (anchor?.position.x ?? 0) + (anchor?.size.width ?? 640) + 80, y: anchor?.position.y ?? 0 },
    size: { width: 720, height: 560 }
  }
  const added = store.addNodeToWorkspace(card.workspaceId, withCreator(node)) as BrowserNodeData
  if (anchor) store.connect(card.terminalId, added.id)
  return { name: added.name, adopted: false }
}

/**
 * A stored file as a card in a workspace (file-artifacts.ts): a phone's or the
 * console's upload, a drop on the desktop, a file FTP brought in. Null: the
 * workspace in front.
 */
function keepFileArtifact(workspaceId: string | null, stored: StoredFile): KeptFileArtifact {
  const id = workspaceId ?? store.focusedId
  return keepAsCard(
    {
      nodes: () => store.workspaceState(id).nodes,
      add: (node) => store.addNodeToWorkspace(id, withCreator(node))
    },
    stored
  )
}

/** A file artifact's bytes on this disk, by its card id in any workspace (file-artifacts.ts). */
function fileCardPath(cardId: string): string {
  const ws = store.ownerOf(cardId)
  const card = ws === undefined ? undefined : store.workspaceState(ws).nodes.find((n) => n.id === cardId)
  if (!isFileCard(card)) throw new Error('That card is not a file artifact.')
  return fileURLToPath(activeBrowserTab(card).url)
}

/** Sends a file artifact to a machine of the account through the sealed FTP tunnel (ftp/ftp-door.ts). */
function sendFileCard(cardId: unknown, machineId: unknown): Promise<string> {
  if (typeof cardId !== 'string' || typeof machineId !== 'string') return Promise.reject(new Error('A card and a machine, please.'))
  return ftpDoor.send(fileCardPath(cardId), machineId)
}

/** This command's card lives in main, wherever the caller stands (browser-owner.ts). */
function browserCommandInMain(args: string[], terminalId: string): boolean {
  const served = ptys.isServed(terminalId) || isServedWorkspace(store.ownerOf(terminalId))
  return commandRunsInMain(args, interactiveBrowserEnabled(), (name) => browserForCaller(store, terminalId, name, served)?.node)
}

function browserCommand(args: string[], terminalId: string, actor?: EventActor): Promise<string> {
  if (!browserCommandInMain(args, terminalId)) return noBrowserEngine()
  const me = onBoardCard(args, terminalId) ? store.nodeAcrossWorkspaces(terminalId)?.node.name : undefined
  const said = me === undefined ? args : asBoardSpeaker(args, me)
  const ran = headlessBrowserCommands.run(said, terminalId, actor)
  return me !== undefined && said[3] !== args[3] ? ran.then((out) => `${out}. ${speakerNote(me)}`) : ran
}

/** An agent of the owner's filling a card that shows this machine's TODO board (board-speaker.ts). */
function onBoardCard(args: readonly string[], terminalId: string): boolean {
  if (args[0] !== 'fill' || !args[1] || !localNoteOrigin || !isAgentTerminal(terminalId)) return false
  if (ptys.isServed(terminalId) || isServedWorkspace(store.ownerOf(terminalId))) return false
  const card = browserForCaller(store, terminalId, args[1], false)?.node
  return card !== undefined && activeBrowserTab(card).url.startsWith(`${localNoteOrigin}/d/`)
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 1000,
    title: 'Cookrew',
    backgroundColor: '#FAF8F4',
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: path.join(dirname, '../preload/index.cjs'),
      webviewTag: true,
      additionalArguments: [registryArgument(registryOrigin())]
    }
  })

  // ⌘W is layered: the renderer closes the topmost closeable thing first (a
  // browser tab, then a zoomed-in overlay) and only quits when nothing is left.
  // ⌘Q always quits. Handled here (not via a menu) so both fire with focus
  // inside an xterm terminal or a browser webview, which have their own
  // webContents — the event is always routed to the main renderer to decide.
  const appShortcuts = (
    event: Electron.Event,
    input: Electron.Input
  ): void => {
    if (input.type !== 'keyDown' || !input.meta) return
    const key = input.key.toLowerCase()
    if (key === 'w') {
      event.preventDefault()
      if (mainWindow && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('app:cmd-w')
      }
    } else if (key === 'q') {
      event.preventDefault()
      app.quit()
    }
  }
  mainWindow.webContents.on('before-input-event', appShortcuts)

  // Focus is presence, for the same reason a keystroke is. Without it, coming
  // back to a window left open for twenty minutes locks a second later.
  mainWindow.on('focus', () => ownerLock.focus())
  // Once per desktop, with notifications on: where macOS allows them (it never says whether it does).
  mainWindow.webContents.once('did-finish-load', () => {
    const dir = app.getPath('userData')
    if (process.platform !== 'darwin' || !notifyEnabled() || readNotifyGuided(dir)) return
    setTimeout(() => {
      writeNotifyGuided(dir)
      guideNotifications()
    }, NOTIFY_GUIDE_DELAY_MS).unref()
  })
  // In front, the bar holds what the notifications said. A click on one brings the window to the front
  // too, and its click is heard after the focus: taken down at once, the notification would hear none.
  mainWindow.on('focus', () => {
    setTimeout(() => notifier.clear(), NOTE_CLICK_GRACE_MS).unref()
  })
  // And it is the moment the owner can actually answer a waiting device, so
  // the queue is re-read then rather than waiting out the poll (D6).
  mainWindow.on('focus', () => void requests.refresh())
  // The account's skin, picked on another Mac: asked now, and when the window is next looked at.
  pullSkin()
  mainWindow.on('focus', () => pullSkin())

  // The window holds the owner's bridge: a page only ever leaves it for the
  // browser. Followed in here it would inherit the preload (owner-grant.ts · isOwnerPage).
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isOwnerPage(url, ownerPageUrl())) return
    event.preventDefault()
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url)
  })
  // The owner window is the MyGo app across the owner link (daemon/electron-shim.ts): this names
  // the owner page it stands for (owner-grant.ts · isOwnerPage). No file is read; the React
  // renderer that used to be there is gone (2026-12-20).
  void mainWindow.loadFile(ownerPagePath())
  // A deep link waits for the renderer, not for the window: the subscriber
  // lives in App.tsx, which does not exist until the page has loaded.
  mainWindow.webContents.on('did-finish-load', () => deepLinks.ready())
  // The gateway's clock runs while the window lives: a card spawned after a
  // restart routes when the gateway is online and a default is set.
  const releaseRouteHold = routeService.hold()
  mainWindow.on('closed', () => {
    mainWindow = null
    // The capture host is a hidden window: left open, it would keep the app from quitting.
    useInstances.dispose()
    deepLinks.gone()
    releaseRouteHold()
  })
  // Electron 35+: the details ride on the event (the positional arguments are deprecated).
  mainWindow.webContents.on('console-message', (_event, _level, message, line, sourceId) => {
    console.log(`[renderer] ${message} (${sourceId}:${line})`)
  })
}

// ONE Cookrew per machine, enforced before anything else runs.
//
// Two instances do not merely conflict over ports — they FIGHT over the same
// multiplexer panes. Under herdr every attach uses --takeover, so instance B
// steals each pane from instance A, A's client exits, A reattaches and steals
// it back. That churn of near-instant PTY exits lands in node-pty's known
// ThreadSafeFunction crash window (Napi::Error thrown in CallJS -> libc++
// abort), which took the whole app down at launch on 2026-08-08 — see the
// Electron-*-172115.ips crash report. The lock turns "two instances slowly
// corrupt each other" into "the second instance exits immediately".
// Another machine of the account, drawn here as the console draws it (machine-guest.ts): its page
// origin is registered before `ready`, as Electron requires.
registerMachineGuestScheme()

if (!app.requestSingleInstanceLock()) {
  // A refusal, not a crash: the window says these words, and no report is asked for.
  console.error('Another Cookrew is already running on this computer. Use the one that is open, or end cookrewd in Task Manager (Activity Monitor on a Mac) and open Cookrew again.')
  app.exit(EXIT_REFUSED)
} else {
  // Holding the lock, before `ready`: nothing has these caches open yet, and no
  // pane has been spawned that would name a gate not on disk.
  keepCachesOutOfIndex(app.getPath('userData'))
  if (!installTscGate()) console.error('[cookrew] could not write the tsc gate; panes run without it')
  // THE FIRST INSTANCE HEARS THE SECOND. On Windows and Linux a protocol link
  // launches a fresh process, which exits above — but not before the OS hands
  // its argv to the instance holding the lock, and that argv carries the link.
  app.on('second-instance', (_event, argv) => {
    focusMainWindow()
    if (argv.some((arg) => accounts.oauthReturn(arg))) return
    const link = deepLinkInArgv(argv)
    if (link) deepLinks.push(link)
  })
  // macOS hands a link to the running app as an event instead.
  app.on('open-url', (event, url) => {
    event.preventDefault()
    acceptDeepLink(url)
    focusMainWindow()
  })
  registerDeepLinkScheme()
  // The link this very launch was started with, on the platforms that pass it
  // as an argument.
  const launchedWith = deepLinkInArgv(process.argv)
  if (launchedWith) deepLinks.push(launchedWith)
}

// See self-host-guard.ts. Same medicine as the single-instance lock above:
// launching from a Cookrew card hands this instance the identity of the session
// it is about to adopt, so it takes over its own launcher's pane and dies by
// SIGTERM a minute later with nothing in the log to explain it. cookrewd has
// refused such a start in its entry already (daemon/entry.ts); this is for
// Electron's main. Either leaves with EXIT_REFUSED, a refusal, not a crash.
refuseSelfHostedLaunch(process.env, HERDR_SESSION, (code) => app.exit(code))

/**
 * The CLI socket this process serves, if it owns the shared path at all
 * (socket-claim.ts). Released on quit, and only while the path is still ours.
 */
let cliSocket: SocketServerHandle | null = null

app.whenReady().then(async () => {
  // The FTP door: loopback, FTPS only (ftp/ftp-door.ts). A machine with no certificate keeps working without it.
  void ftpDoor.start().catch((error) => console.error(`[cookrew] ftp door did not start: ${error instanceof Error ? error.message : String(error)}`))
  // Load role bindings before panes attach. Only sweep on a strict read of every
  // workspace: a card hidden by a bad file must not lose its session copy.
  try {
    const known = new Set(store.allTerminalIdsStrict())
    roleService.startup(store.terminalsAcross().filter((t) => known.has(t.id)))
  } catch (error) {
    console.error('[roles] start-up sweep skipped:', error)
  }
  if (!boardBase() && process.env.COOKREW_TODO_BOARD !== '') {
    try {
      localNoteServer = createLocalNoteServer({
        data: path.join(cookrewHome(), 'todo-boards'),
        assets: path.join(app.getAppPath(), 'note-site'),
        tables: (request, response, url) => appTables?.local(request, response, url) ?? false,
        agentIds: (doc) => {
          const workspace = store.list().workspaces.find((entry) => boardDoc(entry.slug, entry.id) === doc && !entry.served)
          return workspace ? Object.fromEntries(boardAgentIds(workspace.id)) : {}
        },
        // The workspace's crew by state, beside the lines (note-crew.ts).
        agents: (doc) => {
          const workspace = store.list().workspaces.find((entry) => boardDoc(entry.slug, entry.id) === doc && !entry.served)
          if (!workspace) return []
          const terminals = store.workspaceState(workspace.id).nodes.filter((node): node is TerminalNodeData => node.kind === 'terminal')
          return noteCrew(terminals, {
            workspace: workspace.name ?? doc,
            activity: (id) => noteActivity.get(id),
            live: (id) => ptys.isLive(id),
            since: (id) => noteSince.get(id) ?? null
          })
        },
        saveCloud: async (snapshot) => {
          const account = accounts.account()
          if (!account || !accounts.sessionLive() || ownerLock.locked) return { status: 401, body: { msg: 'Sign in to Cookrew on this computer first.' } }
          const answer = await dialog.showMessageBox({
            type: 'question', message: `Save ${snapshot.items.length} reviewed tasks to the Cookrew cloud?`,
            detail: snapshot.items.map(({ text, status, result }) => `[${status}] ${text}${result ? `\n  ${result}` : ''}`).join('\n'),
            buttons: ['Cancel', 'Save copy'], defaultId: 0, cancelId: 0
          }).catch(() => null)
          const current = accounts.account()
          if (answer?.response !== 1 || ownerLock.locked || current?.username !== account.username || current?.deviceId !== account.deviceId) {
            return { status: 409, body: { msg: 'Save cancelled.' } }
          }
          const saved = await accounts.authed<{ id: string; url: string }>('/v2/me/note-snapshots', {
            method: 'POST', body: JSON.stringify(snapshot), redirect: 'error', signal: AbortSignal.timeout(10_000)
          })
          if (saved.ok) return { status: 201, body: saved.value }
          if (saved.reason === 'no_account' || saved.reason === 'session-expired') return { status: 401, body: { msg: 'Sign in to Cookrew on this computer first.' } }
          return { status: 503, body: { msg: 'Cloud save is unavailable.' } }
        }
      })
      const server = localNoteServer
      await new Promise<void>((resolve) => {
        server.on('error', () => { localNoteOrigin = null; resolve() })
        server.listen(0, '127.0.0.1', () => {
          const address = server.address()
          if (address && typeof address !== 'string') localNoteOrigin = `http://127.0.0.1:${address.port}`
          resolve()
        })
      })
      // Who holds which line, as each holder's cursor parked on it (board-holds.ts).
      const holds = new BoardHolds({
        boards: () => browserManager.liveIds().flatMap((card) => {
          const hit = store.nodeAcrossWorkspaces(card)
          if (!hit || hit.node.kind !== 'browser' || isServedWorkspace(hit.workspaceId)) return []
          const url = activeBrowserTab(hit.node).url
          return localNoteOrigin && url.startsWith(`${localNoteOrigin}/d/`) && boardApi(url) ? [{ card, workspaceId: hit.workspaceId }] : []
        }),
        measure: (card, script) => browserManager.peek(card)?.evaluate(script) ?? null,
        agentOf: (workspaceId, name) => boardAgentIds(workspaceId).get(name) ?? null,
        emit: (signal) => void useSignals.emit(signal)
      })
      setInterval(() => void holds.tick(), BOARD_HOLDS_EVERY_MS).unref()
      const base = localNoteOrigin
      if (base) for (const workspace of store.list().workspaces) {
        if (workspace.served) continue
        repointBoardCards(store.workspaceState(workspace.id).nodes, boardUrl(base, workspace.slug, workspace.id),
          (id, patch) => store.updateNodeUnsafe(id, patch))
        pinAppCards(workspace.id, boardUrl(base, workspace.slug, workspace.id))
      }
    } catch { console.error('[cookrew] local TODO board unavailable') }
  }
  // A desktop blocked by an older build kept its admission and key: they go now (seal-blocked.ts). Never in the way of the start.
  try {
    const blockedIds = forgetBlocked(sealPins, { ...blockedDesktopHoldings, refuseMachine: (id) => refusedMachines.add(id) })
    // And the Magpie keys this Mac gave them, with any remote of theirs here (magpie-remote/blocked.ts).
    void sweepBlocked(blockedIds, (id) => magpieRemote.blocked(id))
  } catch (error) {
    console.error('[cookrew] blocked desktops could not be swept:', error)
  }
  // A served session's detached process outlives the app under the sandbox it
  // started with, older builds' included (seat-ledger.ts). Said at boot, where
  // the owner's log can show it. Whatever later opens something new on this
  // machine must ask the same gate (servedSeatGate).
  if (process.platform === 'darwin') {
    void servedSeatGate()
      .then((gate) => {
        if (!gate.open) console.error(`[cookrew] served seats: ${gate.why}`)
      })
      .catch((error: unknown) => console.error('[cookrew] served seat check failed', error))
  }
  // Before anything reads a secret: a value still in the clear goes under the key.
  try {
    const moved = secrets.migrate()
    if (moved.sealed.length > 0) console.error(`[cookrew] secrets sealed: ${moved.sealed.join(', ')}`)
    if (moved.failed.length > 0) console.error(`[cookrew] secrets left as they were: ${moved.failed.join(', ')}`)
  } catch (error) {
    console.error('[cookrew] secrets could not be moved', error)
  }
  // The call signing key, proven private before the first request asks for it:
  // on Windows that proof is async (file-privacy.ts), and until it lands every
  // call is refused rather than any request waiting on it.
  callCredentials.prepare().catch((error: unknown) => console.error('[cookrew] call signing key not ready:', error))
  // Hold the forwarder's port from the start (magpie-remote/forward.ts): while Cookrew runs,
  // nothing else can take the address this computer's Magpie sends other computers' requests to.
  void magpieRemote.start()
  // Cookrew Cloud: the model pass renewed a day before it ends; provider host mode where this is the official server.
  cookrewCloud.start()
  if (sandboxBootDir !== null) machineCredit.start()
  // Dock icon must be set at runtime in dev; packaged builds also bundle
  // resources/icon.icns via the packager config when one is added.
  if (process.platform === 'darwin' && app.dock) {
    const iconPath = app.isPackaged
      ? path.join(process.resourcesPath, 'icon.png')
      : path.join(dirname, '../../resources/icon.png')
    try {
      app.dock.setIcon(iconPath)
    } catch (error) {
      console.error('Dock icon failed to load:', error)
    }
  }
  if (freshInstall) emit('installed')
  // The cards routed before this restart are still routed (their node data
  // says so); seed them, then one probe before the first card spawns.
  routeService.seedRouted()
  void routeService.refresh()
  // Ship the CLI next to the socket so PTYs get it on PATH.
  const cliSource = app.isPackaged
    ? path.join(process.resourcesPath, 'cli', 'cookrew.mjs')
    : path.join(dirname, '../../cli/cookrew.mjs')
  try {
    ptys.installCli(cliSource)
  } catch (error) {
    console.error('CLI install failed:', error)
  }
  // Push the current tmux config to sessions that survived a previous run,
  // so reattached terminals show the (possibly updated) status bar.
  ptys.reloadTmuxConfig()

  // ANY SEAT SOMEBODY PAID FOR THAT cookrew.dev NEVER HEARD ABOUT. Deferred
  // rather than awaited: it is a network round trip per receipt and there is
  // almost never one, so it must not sit between the owner and a window.
  setTimeout(() => {
    void seatSettles
      .drain()
      .then((settled) => {
        if (settled > 0) console.error(`[cookrew] recorded ${settled} seat(s) at cookrew.dev`)
      })
      .catch(() => undefined)
    // AND ANY CARD PAYMENT THIS ACCOUNT LEFT IN FLIGHT as a buyer. A Checkout
    // page paid after the app was closed has charged a card and seated nobody:
    // the door only learns of it when the session is presented, so it is
    // presented now rather than whenever the sheet is next opened.
    void serveGate.resumePending().catch(() => undefined)
    // Whatever the last run left queued for the funnel; off, it stays home.
    void resumeTelemetry()
    // The usage counts' finished days, now and every six hours of a long run (usage.ts).
    void sendUsage()
    setInterval(() => void sendUsage(), 6 * 3_600_000).unref?.()
  }, 5_000)

  // Reclaim what the stores leaked. Deferred rather than awaited: it walks
  // ~/.cookrew and must never sit between the user and a window. It is also
  // deliberately quiet on the happy path — a sweep that frees nothing is the
  // normal case and does not deserve a line in the log.
  setTimeout(() => {
    // Once a day, not once a launch: preview updates relaunch the app many
    // times an hour, and every sweep reads every store (storage-gc-cadence.ts).
    const sweepStamp = path.join(cookrewHome(), 'storage-sweep-started')
    if (!sweepDue(sweepStamp, Date.now())) return
    markSweepStarted(sweepStamp, Date.now())
    // Which served sessions are OPEN is a fact only the instantiator holds;
    // a sweep not told it plans nothing for that class. At boot the answer
    // is the empty list — served sessions die with the app — and saying so
    // is what lets the sandboxes a crash left behind be reclaimed. A throw
    // here is "not told", never an uncaught error in a timer.
    let openServedSessions: string[] | null = null
    try {
      openServedSessions = serving.instantiator
        .sessions()
        .map((s) => servedSessionKey(s.serviceId, s.identity.sessionId))
    } catch (error) {
      console.error('storage sweep: could not read open served sessions:', error)
    }
    void sweepStorageInWorker(path.join(dirname, 'storage-gc-worker.js'), {
      apply: true,
      openServedSessions
    })
      .then((swept) => {
        if (swept.skipped.length > 0) {
          // A store it could not read: nothing was freed, and this is why.
          console.error(`storage sweep: skipped ${swept.skipped.join(', ')} — a store was unreadable`)
        }
        if (swept.remove.length > 0) {
          // "up to": sidecars are APFS clones, so file length bounds what the
          // disk actually gives back.
          const mb = (swept.bytes / 1024 / 1024).toFixed(1)
          console.error(`storage sweep: reclaimed ${swept.remove.length} files (up to ${mb}MB)`)
        }
        if (swept.failed.length > 0) {
          console.error(`storage sweep: ${swept.failed.length} file(s) could not be removed`)
        }
        // Hand-made backup copies are the owner's to remove, so this is the
        // one line that stops them being invisible.
        if (swept.residue.length > 0) {
          const mb = (swept.residueBytes / 1024 / 1024).toFixed(1)
          const names = swept.residue.map((r) => path.basename(r.path)).join(', ')
          console.error(`storage sweep: ${swept.residue.length} hand-made backup(s) (${mb}MB) left in place: ${names}`)
        }
      })
      .catch((error) => {
        // Reclaiming disk is never worth freezing or failing the app.
        console.error('storage sweep worker failed:', error)
      })
  }, 30_000)

  // Re-key legacy version pins by checkpoint uuid (pin-rekey.ts — the re-key
  // refuseRenumber demanded before T4 deleted it). A pin cut before atUuid existed
  // is anchored by index alone, and a /compact renumbers that index out from
  // under it; the durable ledger still holds the uuid for the turn the pin
  // was cut at, so backfill it once per boot. Deferred like the storage sweep
  // above — a maintenance walk over ~/.cookrew must never sit between the
  // user and a window — and quiet unless a file actually changed.
  // One card after another, the thread let go on the way (paced.ts): each
  // card's history is read for the first time here, a whole ledger.
  setTimeout(() => {
    const rekeyAll = async (): Promise<void> => {
      await pacedMap(pinStore.listIds(), (terminalId) => {
        const { pins: rekeyed, changed } = rekeyPinsByUuid(pinStore.list(terminalId), turns.history(terminalId))
        if (changed > 0) {
          pinStore.replace(terminalId, rekeyed)
          console.error(`pin re-key: ${changed} pin(s) on ${terminalId} gained checkpoint uuids`)
        }
      })
    }
    // A failed re-key leaves legacy pins on their index anchoring — worse
    // than keyed, never worse than yesterday.
    void rekeyAll().catch((error) => console.error('pin re-key failed:', error))
  }, 30_000)

  // Endpoint restore handlers: rewind a live agent to a checkpoint + undo.
  const { restoreCheckpoint, undoRestore } = createRestoreHandlers({
    store,
    ptys,
    traces,
    spawnTracked,
    cannotStart: (node) => {
      const block = bootBlockOf(node)
      return block ? `${block.why} ${block.fix} The agent was left running.` : null
    },
    // Restore/undo kill the CLI; refuse while a turn is in flight so the
    // session file is never truncated out from under a writing process.
    phaseOf: (id) => turns.listVerified().find((a) => a.terminalId === id)?.phase ?? null,
    // A detached/background target has no tracked phase but may carry an
    // armed dispatch or an open-turn fact — restore must not kill and rebind
    // a session mid-commissioned-work (Sol r4).
    hasArmedDispatch: (id) => turns.hasArmedDispatch(id),
    hasOpenWork: (id) => turns.hasOpenTurnFact(id)
  })

  // SOUS AT THE WHEEL. One controller behind four doors (⌘-hold, phone 🎙️,
  // voice-gateway's POST, `cookrew sous`); it decides and does, the doors
  // speak. The `ui` bus carries zoom/zoom-back to every surface: the desktop
  // over IPC, the phone and the TV over /api/events.
  const uiBus = new EventEmitter()
  const sousRoster = (): IntentRoster => {
    const aliases = readSousVoiceConfig().aliases
    const workspaces = store.list().workspaces
    const nameOf = (id: string | undefined): string => workspaces.find((w) => w.id === id)?.name ?? ''
    return {
      agents: store.terminalsAcross().map((t) => {
        const workspaceId = store.ownerOf(t.id) ?? ''
        return {
          id: t.id,
          name: t.name,
          workspaceId,
          workspaceName: nameOf(workspaceId),
          aliases: aliases[t.name],
          role: t.role,
          orch: t.orch === true
        }
      }),
      workspaces: workspaces.map((w) => ({ id: w.id, name: w.name })),
      presets: PRESETS.map((p) => p.name)
    }
  }
  // THE SOUS LEDGER (HP): every decision, the owner's answer, the delivery's end — 0600, scrubbed, 30 d.
  const sousLedger = new SousLedger(undefined, undefined, scrub)
  const sousBus = new EventEmitter()
  const sous = new SousController({
    roster: sousRoster,
    activeWorkspaceId: () => store.focusedId,
    switchWorkspace: (id) => void switchWorkspace(id),
    createTerminal: ({ preset, name, workspaceId }) => {
      const make = (): { id: string; name: string } => {
        // To the right of everything on the canvas, so a spoken "create" never
        // lands under an existing card.
        const nodes = store.focusedState.nodes
        const right = nodes.reduce((max, n) => Math.max(max, n.position.x + n.size.width), 0)
        const node = createTerminal({ name, preset, position: { x: right + 60, y: nodes[0]?.position.y ?? 120 } })
        return { id: node.id, name: node.name }
      }
      return workspaceId ? store.inSeat(workspaceId, make) : make()
    },
    seats: () => store.isMultiInstance,
    createBrowser: async (anchorId, name) => {
      await browserCommand(['create', 'about:blank', name], anchorId)
    },
    connect: (a, b) => store.connectAcross(a, b),
    rename: (id, name) => {
      const renamed = renameTerminal(id, name, 'refuse', 'Sous (voice)')
      if (!renamed.ok) throw new Error(renamed.error)
    },
    // Short by nature (one spoken sentence), so the owner-submit primitive is
    // the right sink: it holds the producer lease and answers at submission,
    // and a refusal (busy input box, armed dispatch) is a sentence, not a
    // silently dropped prompt.
    submit: async (agentId, text, { enter }) => {
      const node = store.terminalsAcross().find((t) => t.id === agentId)
      if (!node) throw new Error('that agent is not on any canvas')
      let session = ptys.get(agentId)
      if (!session) {
        spawnTracked(node)
        session = ptys.get(agentId)
      }
      if (!session) throw new Error(`${node.name} has no running terminal`)
      // Typed-and-left goes in as one bracketed paste so a line break inside
      // the cleaned text is a line break in the box, not an Enter.
      const bytes = enter ? `${text}\r` : `\x1b[200~${text}\x1b[201~`
      const verdict = await ownerSubmit(session, bytes)
      if (!verdict.ok) throw new Error(verdict.reason)
    },
    polish: (text) => polishTranscript(text),
    ui: (command, workspaceId) => {
      const event: UiCommandEvent = { workspaceId, command }
      // The desktop zooms for what it is showing: a phone on another workspace
      // zooming its own card must not pull this window after it.
      if (workspaceId === store.deskId) mainWindow?.webContents.send('ui:command', event)
      uiBus.emit('command', event)
    },
    note: (kind, subjectId, detail) => store.recordEvent(`sous.${kind}`, subjectId ?? '', detail, 'voice'),
    // THE DECIDE STEP (R3): who takes a brief the intent core did not match.
    // Candidates are the cards as the Board sees them; a context-full card is
    // read off its pane the way the pre-dispatch probe reads it, for the idle
    // same-repo cards only (one capture each, never the whole fleet).
    decide: {
      workdir: () => store.focusedState.dir,
      candidates: async () => {
        // NO PANE CAPTURES HERE (HP budget): context-full is read off the
        // tracker's mirror; the capture is wired so the builder's test can
        // prove it is never called (decide-candidates.ts).
        const rows = new Map(buildBoard(boardSources()).rows.map((r) => [r.terminalId, r]))
        return buildCandidates({
          terminals: () => store.terminalsAcross(),
          rowOf: (id) => rows.get(id),
          ownerOf: (id) => store.ownerOf(id),
          contextFull: (id) => turns.contextFullCached(id),
          capture: (id) => multiplexer()?.capture(sessionNameFor(id)) ?? null
        })
      },
      status: () => ({ openDispatches: dispatchService.openDispatchIds().length }),
      recruit: ({ preset, name, brief, besideId, cwd }) => {
        const nodes = store.focusedState.nodes
        const anchor = besideId ? (nodes.find((n) => n.id === besideId) ?? null) : null
        const position = placeBeside(anchor, nodes, DEFAULT_TERMINAL_SIZE)
        // A chore works outside the repo: ~/.cookrew/chores, 0700, never the tree.
        const choresDir = path.join(cookrewHome(), 'chores')
        // Created 0700 and pre-trusted in ~/.claude.json: a fresh chore card must not stop at Claude's trust dialog.
        if (cwd === 'chores') prepareChoresDir(choresDir, claudePrep().claudeJson)
        const node = createTerminal({ name, preset, position, ...(cwd === 'chores' ? { cwd: choresDir } : {}) })
        // The sentence is the card's BRIEF, not its role: a role is a saved
        // role's name, worn by the pane chrome and typed by role boot; a brief
        // is display only and nothing types it on a respawn (recruit-node.ts).
        updateNode(node.id, recruitPatch(scrub(brief)))
        return { id: node.id, name: node.name }
      },
      // The same door `cookrew ask --no-wait` uses: admitted by the dispatch
      // engine (retrying the boot-time 503s of a card made a moment ago),
      // delivered by herdr once the harness is at its prompt, on the ledger.
      deliver: async (input) => {
        const { dispatchId } = await deliverToRecruit(dispatchService, input, { witness: recruitWitness })
        // The ledger learns how the delivery ended once the engine settles it.
        if (input.token) {
          const token = input.token
          void dispatchService.settled(dispatchId).then(() => {
            const record = dispatchService.get(dispatchId)
            if (record?.state === 'failed' || record?.state === 'interrupted') sousLedger.write({ token, dispatchId, outcome: record.state })
          })
        }
        return { dispatchId }
      },
      ledger: sousLedger,
      // THE FIVE-QUESTION JEV (E2E lane jev), only when COOKREW_SOUS_JEV=1:
      // one budgeted POST to the gateway's /v1/systemone through its own
      // breaker; with the flag off this dep is absent and nothing changes.
      ...(jevEnabled()
        ? {
            jev: createJevDecider({
              gateway: () => {
                const g = routeService.state().gateway
                return g ? { v1: g.v1 } : null
              },
              key: () => sousGatewayKey(),
              breaker: createSousBreaker({ probeTimeoutMs: JEV_DEADLINE_MS }),
              recent: () => sousLedger.rows().slice(-3).map((r) => `${r.ownerResponse ?? 'pending'}: ${r.sentence.slice(0, 60)} → ${r.target?.name ?? '—'}`)
            })
          }
        : {}),
      decisionUpdated: (update) => {
        mainWindow?.webContents.send('sous:decision-updated', update)
        sousBus.emit('sous', { kind: 'decision-updated', ...update })
      },
      // The target's route, when Forge's routeOfCard exists on this build; a
      // card whose new route applies on restart will respawn to take the brief.
      routeOf: ({ cardId }) => {
        // A recruit has no card yet: its intended route is the fleet default
        // (pinned at start), or direct when none is set.
        if (!cardId) return { route: routeService.defaultModel() ?? 'direct', effective: null, respawn: false }
        const svc = routeService as unknown as { routeOfCard?: (id: string) => { route: string; effective: string | null; appliesOn?: string } | null }
        if (typeof svc.routeOfCard !== 'function') return null
        const r = svc.routeOfCard(cardId)
        return r ? { route: r.route, effective: r.effective, respawn: r.appliesOn === 'restart' } : null
      },
      // Routability, read from the route service: a default route set means
      // a recruit should land on a harness the gateway can carry. `routable`
      // comes from HarnessRow when the service reports it (round 2 contract);
      // until then, the one table route-env reads (shared/harness-route.ts).
      routing: () => {
        const state = routeService.state()
        const names: Record<string, Harness> = HARNESS_NAMES
        const routable: Partial<Record<Harness, boolean>> = Object.fromEntries(HARNESS_IDS.map((id) => [names[id], ROUTABLE[id]]))
        for (const row of state.harnesses) {
          const flag = (row as { routable?: boolean }).routable
          if (flag !== undefined) routable[names[row.id]] = flag
        }
        return { defaultSet: state.defaultModel !== null, routable }
      }
    }
  })
  // The desktop's box: one caller, on the surface it says. A token minted on
  // the canvas is the canvas box's to commit or cancel, and nobody else's.
  // THE DOOR EVERY SURFACE GETS — the desktop box, the phone, the CLI: the
  // same controller, its spoken sentence and its choices scrubbed on the way
  // out (scrub-surfaces.ts). Commit and cancel pass through untouched.
  const sousDoor: SousDoor = {
    handle: async (input) => scrubSousResult(await sous.handle(input), scrub),
    // A commit answers a result too — the same scrub; cancel answers a boolean.
    commit: async (token, choice, caller) => scrubSousResult(await sous.commit(token, choice ?? {}, caller), scrub),
    cancel: (token, caller) => sous.cancel(token, caller)
  }

  // THE INBOX (R3): one ranked list of what only a person can move. Built
  // only while a client holds it, on a trailing debounce over the store, the
  // event log and the probe — never on Sous's own lines (inbox-wiring.ts).
  // The rows come from the probe's CURRENT phases, not from a touch that
  // would announce back into this very builder.
  const readDispatches = cachedDispatchReader(defaultDispatchRegistry())
  const inbox = wireInbox({
    build: () => {
      const workspaces = store.list().workspaces
      const nameOf = (id: string): string => workspaces.find((w) => w.id === id)?.name ?? id
      const nodes: InboxNode[] = []
      const connections: { a: string; b: string }[] = []
      for (const meta of workspaces) {
        const state = store.workspaceState(meta.id)
        for (const n of state.nodes) {
          nodes.push({
            id: n.id,
            name: n.name,
            kind: n.kind,
            workspaceId: meta.id,
            workspaceName: nameOf(meta.id),
            served: n.kind === 'terminal' && n.servedSession != null
          })
        }
        for (const c of state.connections) connections.push({ a: c.a, b: c.b })
      }
      const sources = { ...boardSources(), probe: () => boardProbe.phases() }
      return buildInbox({
        rows: () => buildBoard(sources).rows,
        nodes: () => nodes,
        connections: () => connections,
        dispatches: readDispatches,
        events: (type, since) => events.query({ type, since }),
        // Sous's own stuck deliveries, from the ledger (already scrubbed on write; scrubbed again on the way out).
        sous: () => sousLedger.stuck().map((r) => ({ token: r.token, deliveredTo: r.deliveredTo as string, proposalText: r.proposalText as string, outcome: r.outcome, updatedAt: r.updatedAt }))
      }).map((row) => scrubInboxRow(row, scrub))
    },
    // The op itself rides along: Sous's notes are store ops too.
    onStoreOp: (cb) => {
      const listener = (op: { type: string }): void => cb(op)
      store.on('op', listener)
      return () => void store.off('op', listener)
    },
    onEvent: (cb) => {
      events.on('event', cb)
      return () => void events.off('event', cb)
    },
    onProbeChange: (cb) => boardProbe.onChange(cb),
    onLedgerChange: (cb) => {
      sousLedger.on('change', cb)
      return () => void sousLedger.off('change', cb)
    },
    announce: (rows) => mainWindow?.webContents.send('inbox:changed', rows)
  })
  // The window holds the list while its box is subscribed; a one-shot read
  // builds on demand. The hold goes with the page that took it: a reload or a
  // closed window never sends the unsubscribe (inbox-window-hold.ts).
  // RETRY re-sends the proposal the owner saw, from the ledger, through the
  // engine, to the same card; DISMISS hides the row and the ledger remembers.
  const inboxAct = async (token: string): Promise<{ ok: boolean; error?: string; dispatchId?: string }> => {
    // Only a brief that never landed, and only into a card that can take it
    // right now (sous-retry.ts) — never a second copy of a delivered one.
    const verdict = retryVerdict(sousLedger.get(token), (nodeId) => {
      const hit = store.nodeAcrossWorkspaces(nodeId)
      if (!hit || hit.node.kind !== 'terminal') return null
      return { served: hit.node.servedSession != null, phase: turns.phaseOf(nodeId), ownerComposing: turns.ownerComposing(nodeId) }
    })
    if (!verdict.ok) return { ok: false, error: verdict.error }
    try {
      const { dispatchId } = await deliverToRecruit(
        dispatchService,
        { nodeId: verdict.nodeId, sentence: verdict.text, originId: null },
        { witness: recruitWitness }
      )
      sousLedger.write({ token, dispatchId, outcome: 'delivered', dismissed: false })
      void dispatchService.settled(dispatchId).then(() => {
        const record = dispatchService.get(dispatchId)
        if (record?.state === 'failed' || record?.state === 'interrupted') sousLedger.write({ token, dispatchId, outcome: record.state })
      })
      return { ok: true, dispatchId }
    } catch (error) {
      const what = error instanceof Error ? error.message : String(error)
      return { ok: false, error: what }
    }
  }
  const inboxDismiss = (token: string): boolean => sousLedger.dismiss(token)

  // THE MAC'S EAR. One recognizer child per hold of ⌘; the roster's names go
  // in as hints so "cookrew dev" is not heard as "cooker Dev".
  const earOptions = {
    binary: app.isPackaged
      ? path.join(process.resourcesPath, 'cr-listen')
      : path.join(dirname, '../../resources/cr-listen/cr-listen'),
    // Two ears: the owner's locale first (its partials are what the pill
    // shows), en-US alongside because that is the ear that spells the
    // roster's English names right. Same audio, one microphone.
    locales: (): string[] => {
      const primary = readSousVoiceConfig().locale
      return primary === 'en-US' ? [primary] : [primary, 'en-US']
    },
    hints: (): string[] => {
      const roster = sousRoster()
      return [
        'Sous',
        'Cookrew',
        ...roster.agents.map((a) => a.name),
        ...roster.workspaces.map((w) => w.name),
        ...roster.presets
      ]
    }
  }
  const listener = new MacListener(earOptions)
  // The same ears for a recording the phone made (hear-file.ts, POST /api/listen).
  const phoneEar = {
    available: () => hearAvailable(earOptions),
    locale: () => earOptions.locales()[0] ?? null,
    recording: (bytes: Uint8Array) => hearRecording(earOptions, bytes)
  }
  ipcMain.handle('listen:available', () => listener.available())
  // Spoken replies in the free local voice (local-voice.ts): the box asks per
  // chunk. Not installed, and the box uses the browser's voice.
  const replyVoice = createLocalVoice()
  // Asked as a turn starts: the answer, and a warm voice by the time the reply lands.
  ipcMain.handle('speak:available', () => {
    replyVoice.warm()
    return replyVoice.available()
  })
  // Each chunk carries an id so a stopped reading can cancel it upstream.
  const speaking = new Map<string, AbortController>()
  ipcMain.handle('speak:audio', async (_e, id: unknown, text: unknown, lang: unknown) => {
    const key = typeof id === 'string' && id.length <= 64 ? id : null
    const controller = new AbortController()
    if (key) speaking.set(key, controller)
    try {
      return await replyVoice.speak(text as string, controller.signal, lang === 'en' ? 'en' : 'zh')
    } finally {
      if (key) speaking.delete(key)
    }
  })
  app.on('before-quit', () => replyVoice.stop())
  ipcMain.on('speak:cancel', (_e, id: unknown) => {
    if (typeof id === 'string') speaking.get(id)?.abort()
  })
  ipcMain.handle('listen:start', () =>
    listener.start((event) => mainWindow?.webContents.send('listen:event', event))
  )
  ipcMain.handle('listen:stop', () => listener.stop())

  void takeUpAsks({
    held: () => dispatchService.heldOverRows(),
    watch: (agentId) => beginDispatchWork(agentId) === 'native-file',
    read: (agentId) => sessionSync.isVerified(agentId),
    history: (agentId) => turns.history(agentId),
    processStartedAt: (agentId) => claudeHolderOf(agentId)?.startedAt ?? null,
    moving: (row, prompt) => ownTurnMoving(row.agentId, prompt, row.createdAt),
    settle: (dispatchId, turn) => dispatchService.takeUp(dispatchId, turn)
  })
  setTimeout(openNotices, NOTICES_OPEN_AFTER_MS).unref()
  cliSocket = startSocketServer({
    store,
    ptys,
    guide: (input) => ({ id: guideBook.begin(input).id }),
    artifacts: { tools: () => ARTIFACT_TOOLS, run: (input) => artifactHost.run(input) },
    handbackSignin,
    browserHandoff: ({ me, card, reason, timeoutMs, signal }) => browserHandoffs.begin({
      cardId: card.node.id, cardName: card.node.name, workspaceId: card.workspaceId,
      agentId: me.id, agentName: me.name, reason, timeoutMs, signal
    }),
    // Windows under the native app: the CLI is a named pipe, narrowed to this
    // user by the app (cli-transport.ts, electron-shim.ts · narrowPipe). The
    // Electron build serves none there, as before.
    mygo: runsAsDaemon(app),
    narrowPipe: (pipe) =>
      (app as unknown as { narrowPipe?: (pipe: string) => Promise<void> }).narrowPipe?.(pipe) ??
      Promise.reject(new Error('this app cannot narrow a pipe')),
    spawnTerminal: spawnTracked,
    wakeAgent,
    boxTaken: personsTextIn,
    dismissTerminal: (id, by = 'orch') => removeNode(id, { actor: by, via: 'dismiss' }),
    closeCard: (id, actor) => removeNode(id, { actor: actor ?? undefined, via: 'close' }),
    trustCardFolder,
    agents,
    turns,
    sous: sousDoor,
    // `cookrew secret read/list` (secret-cli.ts): the store, and the line
    // each read leaves in the event log.
    secrets,
    audit: auditSecret,
    // `cookrew login`, `logout`, `whoami`: the account's own functions, and the
    // line each attempt leaves. The door is registered further down, so this
    // reads it when asked.
    account: () => accountDoor,
    auditLogin,
    // THE SERVED FACT for the secret verbs: a pane spawned for a stranger's
    // seat (pty.ts), or any pane on a workspace this app serves out
    // (servedSpawnContexts). `servedSession` on the node is the OTHER thing —
    // the owner's receipt of a session served elsewhere — and must not be
    // read for this.
    isServed: (terminalId) =>
      ptys.isServed(terminalId) || isServedWorkspace(store.ownerOf(terminalId)),
    // `ask --no-wait` and `cookrew dispatch <id>`: the SAME engine the HTTP
    // route uses, so a CLI-minted dispatch and an API-minted one are one
    // record with one lifecycle.
    dispatch: dispatchService,
    reportHeard: (askerId, dispatchId) => {
      agentNotices.withdraw(askerId, reportKey(dispatchId))
      dispatchService.reportTold(dispatchId)
    },
    // Nobody to tell in the end: the owner sees it instead.
    tellAgent: (cardId, key, text) => {
      if (store.nodeAcrossWorkspaces(cardId)?.node.kind !== 'terminal' || isServedWorkspace(store.ownerOf(cardId))) return false
      agentNotices.post({ to: cardId, key: `tell:${key}`, text, undelivered: () => showNotification(text.split('\n')[0].slice(0, 200)) })
      return true
    },
    // `cookrew recruit --prompt`: the brief waits for the harness and needs
    // evidence it landed before the command says "delivered".
    recruitWitness,
    // `cookrew rename` and `cookrew recruit --prompt`: the same rename the
    // prompt box's model-picked name goes through, herdr's chrome included.
    renameCard,
    autoNameTerminal,
    adoptPictures: (text) => adoptPictures(text, defaultAttachmentsDir()),
    // The cable between the asking pane and the agent it asks lights twice.
    signal: (moment) => void cableSignals.emit(moment),
    // A command on an artifact (a note read, written or edited) as the desktop's rail picture sees it.
    onArtifactUse: (signal) => void useSignals.emit(signal),
    forkTerminal,
    routines,
    browserCommand,
    createBrowserInWorkspace,
    browserAnyWorkspace: browserCommandInMain,
    notify: showNotification,
    captureWindow,
    injectInput,
    // `cookrew remote`: the switch from a shell on this machine. On a Mac it asks Touch ID like
    // the ⋯ menu; elsewhere the terminal's own prompt was the question (remote-cli.ts).
    remote: {
      platform: process.platform,
      access: () => remoteDesk.access('here'),
      hostView: () => remoteDesk.hostView(),
      setSwitch: (on, how) => {
        if (on) unlockDoor.reopen()
        return remoteDesk.setSwitch(on, how)
      },
      confirmOn: () => (process.platform === 'darwin' ? confirmSwitch() : Promise.resolve(true)),
      stopAll: () => remoteDesk.stopAll()
    },
    // `cookrew ftp`: this machine's FTP door and the sealed way to the account's other machines (ftp/ftp-cli.ts).
    ftp: { door: ftpDoor, workspaceOf: (terminalId) => (terminalId ? (store.ownerOf(terminalId) ?? null) : null) },
    // `cookrew fleet`, and recruit and ask across the account's machines (fleet-schedule/schedule.ts).
    fleet: fleetSchedule,
    // `cookrew room`: an agent starts the shared room its person's friends can join (room-order.ts).
    rooms: createRoomOrders({ sandboxes: cookrewCloud.sandboxes, inSandbox: () => sandboxBootDir !== null }),
    voice,
    mobileUrls,
    mobileEndpoints: mobileEndpointList,
    uncoveredCertHosts,
    // Ending every session ends the watch's too.
    rotatePairingToken: () => {
      watchPairing.unpair()
      // Whoever came in on the old token: a socket outlives the token that opened it.
      remoteDesk.forgetDevice('root')
      const rotated = rotateActivePairingToken()
      // The same revocation: whoever holds the old code is out with the old token.
      // Last, because a code that cannot be saved throws, and the owner should hear it.
      try {
        connectCodes.rotate()
      } finally {
        sealTerminus.endSessions('the pairing was rotated')
        sealMarks.clearDevices()
        // Every remembered password goes with the code it was remembered under (already refused by its code id).
        try {
          rememberedUnlocks.clear()
        } catch (error) {
          console.error('[cookrew] remembered passwords could not be cleared:', error)
        }
      }
      return rotated
    },
    pairingHandout: currentPairingHandout,
    signedIn: () => accounts.account() !== null,
    listWorkspaces,
    createWorkspace,
    checkWorkspace: (name, dir) => workspaceCheck(store, name, dir),
    workspaceRemovePlan,
    createWorkspaceFromTeam,
    switchWorkspace,
    renameWorkspace,
    removeWorkspace: removeWorkspaceWith,
    addWorkspaceDir,
    removeWorkspaceDir,
    setPrimaryDir,
    setTerminalCwd,
    gitInfo: (dir: string) => gitCache.info(dir),
    teamFork,
    teamSave: teamSaveTracked,
    teamList: () => teams.list(),
    roleSave: roleSaveTracked,
    roleList: () => roles.list(),
    roleDelete: (name: string) => roles.delete(name),
    roles: {
      show: (nameOrId) => roleService.show(nameOrId),
      distill: (terminalId) => roleService.distill(terminalId),
      saveDraft: (draft) => roleSaveDraftTracked(draft),
      give: (nameOrId, terminalId) => roleService.give(nameOrId, terminalId),
      takeBack: (terminalId) => roleService.takeBack(terminalId)
    }
  })
  routines.start()

  // THE CALLER'S END OF THE RELAY, up before any card can ask for it.
  //
  // Started whenever this app has ever imported a relayed team, because those
  // cards start with the app and go looking for a loopback port. Left lazy,
  // they would find the PREVIOUS run's port number in a file and dial a socket
  // nobody is holding — which reads as the team having gone away.
  if (importedDoors()) void relayProxy()

  // THE OWNER'S END OF THE RELAY, for every team still being served. The
  // templates came back from disk; their doors have to be dialled again.
  for (const template of serving.served.list()) void joinRelayFor(template)
  // After the boot dials, not with them: a claim filed before the relay
  // answered would name doors this Mac may turn out not to be holding.
  setTimeout(publishDoorClaims, 5_000).unref?.()

  // The person's coboard on the web (app-board-remote.ts): this computer's sheets, and a task handed to an agent here.
  const appBoard = localNoteServer
    ? createAppBoard({
        person: () => accounts.account()?.username ?? null,
        resource: () => appResourceFor(registryOrigin(), APP_BOARD_ID),
        signed: registrySigned,
        relayed: (request) => relayedRequest(request),
        machineName: () => localDeviceName(),
        boards: () => store.list().workspaces
          .filter((workspace) => !workspace.served)
          .map((workspace) => ({ id: workspace.id, doc: boardDoc(workspace.slug, workspace.id), name: workspace.name ?? boardDoc(workspace.slug, workspace.id) })),
        sheet: (doc) => localNoteServer?.sheet(doc) ?? null,
        apply: (doc, op) => localNoteServer?.apply(doc, op) ?? { ok: false, code: 404, msg: 'no sheet', line: null },
        // The person's own words: a busy agent takes them when its turn ends (DispatchInput.queue).
        dispatch: (agentId, text) => dispatchService.dispatch(agentId, { text, queue: true, consumer: 'owner' })
      })
    : undefined

  // The game tables an agent hosts here (app-table-remote.ts): kept on this computer, played from cookrew.dev/app/table.
  if (localNoteServer && localNoteOrigin) {
    const local = localNoteOrigin
    // A disk that cannot hold the tables costs the tables alone, never the server started below.
    try { appTables = createAppTables({
      person: () => accounts.account()?.username ?? null,
      resource: () => appResourceFor(registryOrigin(), APP_TABLE_ID),
      signed: registrySigned,
      relayed: (request) => relayedRequest(request),
      directory: path.join(cookrewHome(), 'app-tables'),
      machine: () => accounts.account()?.deviceId ?? null,
      // A sandbox seats its room's members too, by the guest list on its own row at the registry; no other computer does.
      ...(sandboxBootDir === null ? {} : {
        guest: roomGuests({
          read: async () => {
            const deviceId = accounts.account()?.deviceId
            const devices = deviceId === undefined ? null : await accounts.devices(AbortSignal.timeout(3_000))
            if (devices === null || !devices.ok) return null
            const guests = devices.value.find((device) => device.id === deviceId)?.sandbox?.guests
            return Array.isArray(guests) ? guests.filter((one): one is string => typeof one === 'string') : []
          }
        })
      }),
      page: `${siteOrigin()}/app/table`,
      local: () => local
    }) } catch (error) { console.error('[tables] not started:', error) }
  }

  startMobileServer({
    appVersion: () => app.getVersion(),
    credit: () => machineCredit.read(),
    sandboxes: () => sandboxHost,
    // Inside a sandbox device: a workspace shared in, and its patch back (sandbox-share/routes.ts).
    shares: () => shareSink,
    room: () => sandboxRoom(),
    /**
     * v3 (V3-21 · H2): an OVERRIDE for QA, never the switch.
     *
     * The default lives with the build (shared/lan-token-mode.ts) because it
     * is a fact about the companion bundle this Mac serves, and because the
     * revoke sentence has to read the same fact. Setting this to 1 gives the
     * strict world early — the root opens the admission route and nothing
     * else — for QA against a companion that already sends the admission.
     * Unset, the build decides, which is what "shipping" means.
     */
    perDeviceOnly: () =>
      process.env.COOKREW_LAN_TOKEN_STRICT === '1' ? true : COMPANION_BOOTSTRAPS,
    servedSlug: handleServedSlug,
    store,
    // Sous's door for the phone and for voice-gateway; `ui` events for both.
    sous: sousDoor,
    uiBus,
    // The phone's mic, heard by the Mac's ears.
    hear: phoneEar,
    // The inbox (R3): the same rows the desktop box lists; a stream holds it open.
    inbox: () => inbox.read(),
    inboxAct,
    inboxDismiss,
    // Loose words (loose-words.ts): the phone's chat page says them as the desktop's does.
    loose: () => looseWordsDoor,
    // The owner's answer to an agent's menu, in a sandbox's feed under the owner's id (LooseWords keeps it only there).
    menuAnswered: (terminalId, label) => looseWordsDoor?.note(terminalId, accounts.account()?.username, 'answered', label),
    sousBus,
    inboxHold: () => inbox.hold(),
    inboxBus: inbox,
    // THE DIALS on the phone — the same reads and the same write the desktop
    // does, through the same deps, so the two surfaces cannot drift.
    tuning: {
      state: (terminalId) => tuningStateOf(tuneDeps(), terminalId),
      fleet: tuningFleet,
      turn: (terminalId, knob, value) =>
        applyTuning(tuneDeps(), terminalId, knob as TuneKnob, value)
    },
    tuningBus,
    // Each card's subagents and live monitors, the same change-gated rows the desktop gets.
    subagents: { list: () => subagentSweep.snapshot(), bus: subagentBus },
    monitors: { list: () => subagentSweep.monitorsSnapshot(), bus: monitorBus },
    // The same cable signals the desktop gets, filtered to the stream's canvas.
    signalBus: cableSignals,
    useBus: useSignals,
    reachBus,
    // Serves the CA-issued chain by SNI for this Mac's names, keeps the
    // self-signed one as the default, and spells the printed URLs.
    nameCert: nameCertificate,
    // Importing a served team from the phone: the same operations the desktop
    // sheet drives, over the mobile API.
    serve: serveOps,
    // §10: the same pin store the desktop rail reads — the phone's rail must
    // not drift from what the canvas shows.
    listPins: (terminalId) => pinsFor(terminalId),
    // The sealed slots, for the phone's note editor: names out, values in.
    secrets: withSecretActivity(secrets, 'Phone', recordSecretChange),
    secretsHere: desktopSecrets,
    ownerOps: () => ownerOps,
    // The direct link over WebRTC (rtc-peer.ts), answered on the published addresses.
    rtc: rtcHost,
    // The browser card's socket over plain HTTP, for a phone on the relay.
    socketBridge: createSocketBridge({ port: MOBILE_PORT }),
    build: { id: () => buildId, bus: buildBus },
    // The account's skin: the phone wears it and may pick another (skin-store.ts).
    skin: skins,
    // A new device sets up unlock; one that can already unlock approves it.
    unlockGrants: { door: unlockGrants, who: viewerWho, bus: unlockGrantBus },
    // Gates slug routing: off, /<slug>/... is not a route (see mobile-server).
    multiInstance: () => store.isMultiInstance,
    // THE INTERNET GATE (§9 · ④), mounted per workspace session. Reachable only
    // under a slug, so multi-instance gates it without a second flag: an
    // exported agent is addressable because the WORKSPACE is.
    //
    // Every lookup it is given is workspace-scoped at the call site.
    // workspaceState() reads the addressed workspace (from memory when it is
    // the active one, from disk otherwise) — deliberately NOT store.terminals()
    // or store.nodeByName(), both of which read focusedState and would answer
    // for whichever canvas the owner is looking at.
    calls: {
      decide: makeCallGate({
        nodesOf: callNodesOf,
        exportOf: (workspaceId, nodeId) => agentExports.exportOf(workspaceId, nodeId),
        // Live, at the call: a revoked caller stops being entitled the instant
        // the record says so, not when its credential expires.
        enrolled: (workspaceId, sub) => agentExports.enrolledKey(workspaceId, sub) !== null,
        issuer: callCredentials
      }),
      ceremony: makeCallCeremony({
        issuer: callCredentials,
        enrolledKey: (workspaceId, sub) => agentExports.enrolledKey(workspaceId, sub)
      }),
      slugOf: (workspaceId) => store.slugOf(workspaceId),
      // §10: a call runs against a fork, never the original — see call-fork.ts
      // for why that is a safety property and not a tidiness one. The fork
      // engine and the pin store are the SHIPPING ones (the owner's own ⑂
      // button and the rail's markers), so a marketplace copy cannot drift
      // from what the canvas shows.
      session: makeCallSession({
        conversations: callConversations,
        cutVersion: (sourceId) =>
          cutCallVersion(
            {
              fork: (id, turnIndex) => forkTerminal(id, turnIndex),
              turnsOf: (id) => turns.history(id),
              scrollLineOf: (id) => ptys.get(id)?.paneScrollState().historySize ?? null,
              pins: {
                list: (id) => pinStore.list(id),
                add: (id, pin) => pinStore.add(id, pin)
              },
              now: () => Date.now()
            },
            sourceId
          ),
        forkAlive: (forkId) => store.nodeAcrossWorkspaces(forkId) !== undefined,
        now: () => Date.now()
      }),
      // The only path from the internet into a pty. askTerminal brings the
      // producer lease and the 409 vocabulary with it; the fork id comes from
      // the session above, which cannot produce the original.
      run: makeCallRun({
        sessionOf: (forkId) => ptys.get(forkId),
        ready: (forkId) => forkContextReady(forkId),
        ask: (session, prompt, signal) => askTerminal(session as PtySession, prompt, { signal }),
        inFlight: (identity, cancel) => callsInFlight.enter(identity, cancel),
        wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      })
    },
    events,
    hitl: hitlApi,
    handoffs: { list: handedOver, finish: handBack, bus: handoffBus },
    noteLine,
    artifactDesk,
    remoteMcp: (request, response) => handleRemoteMcp(request, response, remoteMcpDeps),
    appBoard,
    appTables: appTables ? (request, response, url) => appTables!.web(request, response, url) : undefined,
    cardSignin: cardSigninDeps,
    guides: { list: () => guideBook.list(), next: (id) => guideBook.next(id), done: (id) => guideBook.finish(id), bus: guideBus },
    agents,
    traces: {
      index: traceIndexFor,
      boundaryMarkers: traceMarkersFor,
      page: tracePageFor,
      latestCheckpoint: latestCheckpointFor
    },
    turnHistory: turnHistoryFor,
    // One stream (T2): the three new routes, and the five old ones as
    // adapters over the same reader while COOKREW_STREAM_ADAPTERS is on.
    stream: streamService,
    // Activity Board data plane. Without this /api/board answers 503 —
    // deliberately, so a missing wire-up is loud instead of an empty board.
    // probe (L2) is absent until the tmux sampler lands; rows then degrade to
    // their last known task rather than claiming a phase nobody observed.
    board: boardSources(),
    // Handed on to handleMobileApi with the rest of these, which reads them whole.
    ...{ setupLines },
    // The main thread's pulse (loop-health.ts) for GET /api/health.
    health: () => loopHealth.snapshot(),
    // The route program's four endpoints, the stream's two frames, and the
    // `route` field on /api/health (mobile-api.ts).
    route: {
      state: () => routeService.state(),
      refresh: () => routeService.refresh(),
      endpointInventory: () => routeService.endpointInventory(),
      setDefault: (model) => routeService.setDefault(model),
      setSharedMcp: (on) => routeService.setSharedMcp(on),
      cardState: (id) => routeService.cardState(id),
      setCardRoute: (id, route) => routeService.setCardRoute(id, route),
      health: () => routeService.health(),
      hold: () => routeService.hold()
    },
    routeBus,
    // Folders this computer shares with its devices beyond the workspace's own
    // (shared-roots.ts): a phone or console reads them the way a NAS is read.
    sharedFolders: () => {
      try {
        return parseSharedRoots(JSON.parse(readFileSync(path.join(cookrewHome(), 'shared-roots.json'), 'utf8')))
      } catch {
        return []
      }
    },
    // The owner's own list, written atomically and readable by them alone.
    saveSharedFolders: (roots: readonly string[]) => {
      const file = path.join(cookrewHome(), 'shared-roots.json')
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      const tmp = `${file}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify({ roots: [...roots] }, null, 2), { mode: 0o600 })
      renameSync(tmp, file)
    },
    // The screen wall's pictures, for the phone (GET /api/workspaces/shots).
    workspaceShots: currentWorkspaceShots,
    // Terminals from an earlier login, for the phone (GET /api/terminal-session).
    terminalSession: () => staleTerminals.check(),
    terminalRestart: () => staleTerminals.restartNow(),
    searchTurns: searchAllTurns,
    // Attach-free dispatch (v4 §3): the two /api routes answer 503 without it.
    dispatch: dispatchService,
    // While a dispatch is armed, the HTTP input/ask producers refuse 409 —
    // two writers racing one agent is two answers to one reservation.
    hasArmedDispatch: (terminalId) => turns.hasArmedDispatch(terminalId),
    acquireTerminalView: (terminalId) => lazyTerminals.acquire(terminalId),
    releaseTerminalView: (terminalId) => lazyTerminals.release(terminalId),
    // A live stream is a watcher (A4): open holds/starts the file watch,
    // close hands the terminal back to the drain clock.
    subscribeTerminal: (terminalId) => sessionSync.subscribe(terminalId),
    unsubscribeTerminal: (terminalId) => sessionSync.unsubscribe(terminalId),
    wallToken,
    pairingToken,
    // Identity v2.1: `/api/hello`, the phones this Mac has let in, and the
    // owner's public face. `/api/hello` answers above the pairing-token gate
    // because it exists for a phone that has not got the token yet — it is how
    // the phone checks it found the right Mac before it sends a credential.
    // Where the reach publisher stands with the registry, so /api/reach can
    // withhold names the zone no longer answers and say why (reach.ts).
    reachPublish: () => reachPublisher?.state() ?? { acceptedAt: null, refused: null },
    identity: {
      account: () => accounts.account(),
      registryOrigin: () => registryOrigin(),
      admitted: admittedDevices,
      // Whatever the last successful profile read left behind. Never fetched
      // on the request path: the avatar must draw a letter immediately, and a
      // phone waiting on cookrew.dev to learn the owner's initials is a phone
      // showing "?" every time the WAN is slow.
      profileFace: () => profileFace,
      log: (message: string) => console.error(`[cookrew] ${message}`),
      pairDoor: accountPairDoor
    },
    recoverAgent,
    restoreCheckpoint,
    undoRestore,
    ptys,
    wakeAgent,
    // A shared card's prompts name its Room and that the owner speaks (room/room-service.ts · ownerPrompt).
    roomPrompt: async (terminalId: string, text: string) => (await sandboxRoom()?.service.ownerPrompt(terminalId, text)) ?? text,
    holdInput: (terminalId: string, data: string) => waker.hold(terminalId, data),
    voice,
    turns,
    // Each preset's `launch` offer is read per request (launch-offers.ts).
    presets: withLaunchOffers(PRESETS),
    presetList: listPresets,
    // Spoken replies in this machine's local voice, for every device and not its own window alone.
    speak: replyVoice,
    ops: {
      useSources,
      checkLaunch,
      trustCardFolder: (id) => {
        const { outcome, failure } = trustCardFolder(id)
        return { outcome, failure }
      },
      listStrayPanes,
      endStrayPane,
      addNode,
      updateNode,
      renameNode: (id, name) => renameByHand(renameDeps, id, name),
      removeNode,
      createTerminal,
      forkTerminal,
      listWorkspaces,
      createWorkspace: (name, dir, team, options) =>
        team ? createWorkspaceFromTeam(name, dir, team, options) : createWorkspace(name, dir, options),
      checkWorkspace: (name, dir) => workspaceCheck(store, name, dir),
      switchWorkspace,
      renameWorkspace: (id, name) => {
        renameWorkspace(id, name)
        return store.list()
      },
      setWorkspaceIcon: (id, icon) => {
        store.setWorkspaceIcon(id, icon)
        return store.list()
      },
      workspaceRemovePlan,
      setWorkspaceBrief: (id, brief) => {
        store.setWorkspaceBrief(id, brief)
        return store.list()
      },
      removeWorkspace: removeWorkspaceWith,
      addWorkspaceDir,
      removeWorkspaceDir,
      setPrimaryDir,
      setTerminalCwd,
      gitInfo: (dir: string) => gitCache.info(dir),
      gitGlance: (dir: string) => gitCache.glance(dir),
      laneList,
      laneOpen,
      laneLand,
      laneClose,
      laneAuto,
      teamFork,
      teamSave: teamSaveTracked,
      teamClipSet,
      teamClipGet: teamClipStatus,
      teamPaste,
      teamList: () => teams.list(),
      templateImport: importTemplateAsSession,
      servingList,
      servingSessions,
      roleSave: roleSaveTracked,
      roleList: () => roles.list(),
      roleDelete: (name: string) => roles.delete(name),
      roles: {
        show: (nameOrId) => roleService.show(nameOrId),
        distill: (terminalId) => roleService.distill(terminalId),
        saveDraft: (draft) => roleSaveDraftTracked(draft),
        give: (nameOrId, terminalId) => roleService.give(nameOrId, terminalId),
        takeBack: (terminalId) => roleService.takeBack(terminalId)
      }
    },
    saveAttachment: (name, data) => saveAttachment(defaultAttachmentsDir(), name, data),
    addFileArtifact: async (workspaceId, name, data) => keepFileArtifact(workspaceId, await storeBytes(fileStoreDir(), name, data)),
    ftpMachines: () => ftpDoor.machines(),
    ftpSend: (cardId, machineId) => sendFileCard(cardId, machineId),
    promptImage: promptImages,
    browserThumb: (id) => browserThumbs.frame(id),
    interactiveBrowserEnabled,
    browserThumbRequested: noteBrowserViewed,
    browserTileWake: (ids) => tileWake.want(ids),
    // The layout stream's own path to it; every other socket to the cast exactly as before.
    onUpgrade: dispatchUpgrade(layoutRoute, (request, socket) => browserCast.upgrade(request, socket)),
    // The machine's own page (scripts/lan-page-build.mjs): the wasm app's web build, served to
    // phones so mobile gets the full canvas, beside out/daemon in every package.
    pageDir: path.join(dirname, '../lan-page'),
    sealTerminus: () => sealTerminus,
    sealMarks: () => sealMarks
  })
  registerIpc({ restoreCheckpoint, undoRestore })
  // Profiles outlive crashes, but not their browser nodes. Enumerate every
  // workspace strictly so corrupt parked state makes this fail closed.
  try {
    // Processes BEFORE directories: a Chromium from an instance that died
    // hard holds its profile open, so deleting the directory under it frees
    // nothing. Orphaned by definition (ppid 1), so no live card is touched.
    const stray = reapOrphanChrome(browserProfileRoot())
    if (stray.length > 0) console.error(`Killed ${stray.length} orphaned browser process(es)`)
    const owned = store.allBrowserIdsStrict()
    const reaped = reapOrphanBrowserProfiles(browserProfileRoot(), owned)
    if (reaped.length > 0) console.error(`Reaped ${reaped.length} orphaned browser profile(s)`)
    // The two halves the profile reaper never knew about: the canvas webview's
    // own partition, and — on macOS — the Caches side of a Chrome profile.
    // Deleting only userData left every retired card half-resident.
    const partitions = reapOrphanPartitions(
      path.join(app.getPath('userData'), 'Partitions'),
      owned
    )
    const cached = reapOrphanBrowserProfiles(browserCacheRoot(), owned)
    if (partitions.length + cached.length > 0) {
      console.error(
        `Reaped ${partitions.length} orphaned partition(s), ${cached.length} orphaned cache dir(s)`
      )
    }
    // Chrome downloads its component and model stores per profile however many
    // flags say otherwise, so they are deleted rather than argued with. Safe
    // here specifically because startup has not spawned a browser yet: nothing
    // holds these files open. Site state is never touched.
    let freed = 0
    for (const id of owned) {
      freed += purgeRegenerableProfileData(path.join(browserProfileRoot(), id))
    }
    if (freed > 0) {
      console.error(`Browser caches: reclaimed ${(freed / 1024 ** 3).toFixed(2)}GB`)
    }
  } catch (error) {
    console.error('Skipping browser profile reap: could not enumerate all workspace browsers', error)
  }
  // Restore browser cards as cold metadata. replaceNodes preserves any live
  // node-owned instances, but startup does not spend one Chromium process (and
  // profile) per saved reference card; a stream or agent command starts it.
  void browserManager.replaceNodes(store.browsers()).catch(() => undefined)
  createWindow()

  // Seed the active workspace with a bypass-permission orch. A new person's
  // first run comes first: it holds this back (shared/first-run.ts). Not on a
  // sandbox device: its one agent is the boot's (sandbox-boot.ts · agentStep).
  if (sandboxBootDir === null) seedConductorIfEmpty()

  // Reap orphaned tmux sessions before booting: leaks from past
  // workspace-deletes (pre-fix) or crashes, whose ids match no terminal node
  // anywhere. Runs before spawn so the active workspace's own sessions (which
  // ARE owned) are never touched — spawn reattaches them via `new-session -A`.
  // Fail SAFE: if any workspace's terminals can't be enumerated (corrupt
  // workspace.json), reap NOTHING rather than mistake owned sessions for
  // orphans.
  // The single-instance lock is held by now, so a live claim under our own
  // userData can only be a predecessor still exiting: take it over.
  ptys.confirmHostClaim()
  try {
    const reaped = ptys.reapOrphanSessions(store.allTerminalIdsStrict(), provedSessions(agents.list()))
    if (reaped.length > 0) console.error(`Reaped ${reaped.length} orphaned agent session(s)`)
    noteSwept(reaped)
  } catch (error) {
    console.error('Skipping orphan reap: could not enumerate all workspace terminals', error)
  }
  void refreshLaunchBlocks(store.focusedId)
  void listStrayPanes().then((strays) => {
    if (strays.length === 0) return
    const line = strays.length === 1 ? '1 pane' : `${strays.length} panes`
    store.recordEvent('terminal.strays', 'strays', line, 'running with no card; see the search board')
  })

  // Terminals stay detached on cold start. Herdr keeps their processes alive;
  // a settled semantic zoom acquires the local PTY mirror on demand. Working
  // agents are observed through their session files without opening mirrors.
  reportWorkspaceBinding()
  // ...and the pane half, for EVERY workspace's terminals rather than the
  // resident ones ensureSession will reattach. A herdr server replaced under
  // the fleet keeps the panes and forgets what they were called.
  reportPaneBindings()
  keepAgentNames()
  // Inside a sandbox device: set this Cookrew up from the host's boot directory (sandbox-boot.ts).
  startSandboxBoot()

  // File this Mac's workspaces under the account, by NAME AND ID only (P1).
  // Best effort and never awaited: a registry that is down must not delay a
  // boot, and a desktop with no account has nothing to file.
  // The reach card rides with them: the addresses this Mac answers on, the
  // fingerprint of the certificate it serves, and whether the relay is up —
  // signed by the device key, so cookrew.dev is a repeater and not an
  // authority about where to find this machine.
  reachPublisher = createReachPublisher({
    account: () => accounts.account(),
    endpoints: () => mobileEndpointList(),
    certFp: () => activeCertFingerprint(),
    // TRUE ONLY WHILE THE LINE IS ACTUALLY HELD. `held()` is ready-received
    // and neither aborted nor closed — a card claiming a relay that is not
    // carrying sends a phone down a path that receives every request and
    // answers none. (The door relay is a different thing entirely: it carries
    // a served team, not this Mac's canvas.)
    relay: () => canvasLink.held(),
    workspaces: () => store.list().workspaces.map((w) => ({ id: w.id, name: w.name })),
    // The origins a browser will trust for this Mac right now — empty until a
    // chain is actually held, because the phone reads this list as "these load
    // without a warning".
    trusted: () => trustedOrigins(),
    // The relay node lines HELD right now (relay-pass-line.ts · nodes), beside
    // the signed card: the node and the origin its pass names, only while up.
    nodes: () => passLine?.nodes() ?? [],
    register: (workspaces, reach, trusted) =>
      accounts.registerDesktop(workspaces, reach, trusted),
    // ONLY ONCE THE ZONE ANSWERS, for an older console that still races names:
    // told before the registry took the card it would resolve the new name to
    // NXDOMAIN and cache that answer for minutes (2026-10-04). A current
    // console only knocks the WebRTC link on it. When the names go (lane LAN
    // step D) this push must come from the address change itself.
    onChanged: () => {
      reachBus.emit('changed')
      if (mainWindow && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send('reach:changed')
      }
    },
    log: (message) => console.error(`[cookrew] ${message}`)
  })
  // The line's state IS half the card, so a line that comes up or goes down
  // republishes: without this a Mac that dialled out after boot would sit
  // advertising `relay: false` until the next network change.
  canvasLink.onChange(() => void reachPublisher?.republish('relay link').catch(() => undefined))
  // And the same for a relay node line: its `nodes` entry is there only while it is held.
  passLine?.onChange(() => void reachPublisher?.republish('relay node line').catch(() => undefined))
  canvasLink.start()
  passLine?.start()
  void reachPublisher.republish('boot').catch(() => undefined)
  // The addresses move without anyone asking: a laptop lid, a new Wi-Fi, a
  // Tailscale that finally came up. Polling is the only honest way to notice.
  reachPublisher.watch()
  // AND NOTICE IN SECONDS, NOT A MINUTE. The publisher's clock is the floor;
  // this diff of the interfaces is one syscall and forks nothing (it reads
  // the tailnet from the cache the minute clocks fill), so it runs every few
  // seconds, and the two moments macOS can name — waking and unlocking — are
  // checked at once. On a change the self-signed certificate is re-issued
  // for the new bare address FIRST, then the card goes to the registry, and
  // the registry's acceptance (onChanged above) is what tells the phone.
  const networkWatch = createNetworkWatch({
    read: advertisedHostsNow,
    onChange: ({ reason, added, removed }) => {
      console.error(
        `[cookrew] addresses changed (${reason}): +[${added.join(' ')}] -[${removed.join(' ')}]`
      )
      void refreshMobileCert()
        .catch((error) => console.error('Mobile cert refresh after a network change failed:', error))
        .then(() => reachPublisher?.republish('addresses changed'))
        .catch(() => undefined)
    }
  })
  networkWatch.check('boot')
  networkWatch.start()
  powerMonitor.on('resume', () => void networkWatch.check('wake'))
  powerMonitor.on('unlock-screen', () => void networkWatch.check('unlock'))
  // The lock is heard here first: the card should not wait out a cache or a backoff.
  for (const event of ['lock-screen', 'unlock-screen', 'resume', 'suspend'] as const) {
    powerMonitor.on(event as 'resume', () => {
      sessionReader.invalidate()
      if (event === 'lock-screen' || event === 'suspend') void phoneScreen?.end()
      remoteDesk.sessionChanged()
      useInstances.wake()
    })
  }
  remoteDesk.start()

  // The certificate, once the account and the addresses are known. Best
  // effort and never awaited: an order is seconds of polling at the registry
  // and a boot must not wait on cookrew.dev for any of them.
  void nameCertificate.ensure('boot').catch(() => undefined)
  nameCertificate.watch()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  app.quit()
})

let appShutdownStarted = false
let appShutdownComplete = false

app.on('will-quit', () => {
  remoteCatalogRefresh.dispose()
  magpieWeb.stop()
  void magpieRemote.stop()
  cookrewCloud.stop()
})
app.on('before-quit', (event) => {
  // The sizes panes last had, so their mirrors start at them next launch (pane-sizes.ts).
  paneSizes().flush()
  if (appShutdownComplete) return
  event.preventDefault()
  if (appShutdownStarted) return
  appShutdownStarted = true
  // A fault storm's held-back count is said before the log closes (process-guards.ts).
  faultGuards.releaseHeld()
  flushUsage()
  // Before anything is torn down: an open dispatch is commissioned work whose
  // outcome this process was the only witness to. Stamping it interrupted is
  // what separates "we lost sight of it" from "it never happened" for whoever
  // reads the ledger after the restart.
  clearInterval(dispatchSweep)
  clearInterval(sessionDrain)
  loopHealth.stop()
  routeService.dispose()
  // Latch FIRST: no new ask may register after the drain snapshot begins
  // (Sol r11) — then interrupt commissioned work and retire the lease
  // generations, firing the abort seam into everything still in flight.
  beginShutdown()
  boardTurnsNow?.stop()
  browserHandoffs.shutdown()
  dispatchService.interruptAll('app quit')
  // Panes stay alive across a quit, but no herdr CLI child may survive it:
  // retire every lease generation (fires the abort seam into active asks and
  // deliveries) and await the bounded TERM→KILL settlements (Sol r10).
  defaultProducerLease().retireAll()
  browserCast.shutdown()
  browserCastIpc.shutdown()
  layoutRoute.shutdown()
  // The line goes down BEFORE the app does, so the registry stops handing the
  // owner's phone a name whose Mac is quitting — a downlink the process drops
  // silently is a relay that claims this desktop for as long as it takes the
  // pulse to notice.
  sealTerminus.close()
  sealPeers.close()
  canvasLink.stop()
  passLine?.stop()
  store.flush()
  events.flush()
  sessionSync.dispose()
  lazyTerminals.dispose()
  latestWatch.dispose()
  doorWatch.dispose()
  turns.flushHistories()
  // Panes going down with the app are no dead agents: a held task waits for the next launch.
  firstTasks.stop()
  turns.disposeAll()
  ptys.disposeAll()
  // The shared CLI path goes only if it still holds the socket we bound: a
  // live app's socket is never ours to remove (2026-09-18).
  void cliSocket?.claim.then((claim) => claim.release()).catch(() => undefined)
  // The bounded drain: asks, then every tracked herdr child. The fold drain
  // that used to close this list went with the fold (T4) — nothing writes the
  // turn ledger any more, so there is no unproven rename left to outlive us.
  const phoneScreenDone = phoneScreen?.dispose()
  void cancelAllAsks()
    .catch(() => undefined)
    .then(() => {
      const mux = multiplexer()
      return mux instanceof HerdrHostMultiplexer
        ? mux.cancelAllHerdrOperations(4000)
        : undefined
    })
    .catch(() => undefined)
    // Each card's Chrome hands its cookies to its vault before it is closed,
    // inside COOKIE_CAPTURE_MS (headless-browser-manager.ts · keepCookies).
    .then(() => phoneScreenDone)
    .then(() => browserManager.shutdown())
    .then(() => useInstances.dispose())
    .catch((error) => console.error('Headless browser shutdown failed:', error))
    .finally(() => {
      appShutdownComplete = true
      app.quit()
    })
})

function showNotification(message: string): void {
  new Notification({ title: 'Cookrew', body: message }).show()
}

function broadcast(): void {
  if (mainWindow && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send('workspace:state', store.focusedState)
  }
}

/** The owner page's name: what the owner window is told to load (createWindow). Never a file read. */
function ownerPagePath(): string {
  return path.join(dirname, '../owner/index.html')
}

/** The address the owner's page is served from, as the window was told to load it. */
function ownerPageUrl(): string | null {
  return pathToFileURL(ownerPagePath()).href
}

/** The owner's window, its top frame, showing the owner's page. */
function publishUpdateStatus(status: UpdateStatus): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('update:status', status)
}

function ownerFrame(event: { sender: unknown; senderFrame: { parent: unknown; url?: string } | null }): boolean {
  return isOwnerSender(event.sender, event.senderFrame, mainWindow?.webContents) && isOwnerPage(event.senderFrame?.url, ownerPageUrl())
}

/** Cookrew's herdr server, when herdr hosts the terminals. */
const herdrHost = (): HerdrHostMultiplexer | null => {
  const mux = multiplexer()
  return mux instanceof HerdrHostMultiplexer ? mux : null
}
/**
 * Terminals from an earlier macOS login, read and recovered (herdr-stale-recovery.ts):
 * the herdr server is named by its socket, and restarted in this login once no
 * agent is mid-turn, or at once from the notice.
 */
const staleTerminals = createStaleRecovery({
  read: () => {
    const dir = herdrHost() ? herdrSessionDir(HERDR_SESSION, process.env) : null
    return dir ? readTerminalSession(path.join(dir, 'herdr.sock')) : Promise.resolve({ stale: false, serverPid: null, serverStartedAt: null, loginAt: null })
  },
  appStartedAt: Date.now() - process.uptime() * 1000,
  working: async () => (await herdrHost()?.workingAgents()) ?? null,
  stop: () => herdrHost()?.stopServer(),
  forget: forgetTerminalSession,
  now: () => Date.now()
})
setInterval(() => void staleTerminals.check().catch(() => undefined), 60_000).unref()

function registerIpc(handlers: RestoreHandlers): void {
  store.on('change', broadcast)

  // A workspace switch used to be a teardown: detach every outgoing PTY, boot
  // the incoming canvas, rebuild the browser runtime from scratch. That is the
  // singleton showing through — focus deciding what exists.
  //
  // With sessions resident (step 2) a switch is a FOCUS CHANGE. The workspace
  // you left keeps its live screens, so switching back costs nothing and the
  // work you looked away from was never interrupted. Only what is not resident
  // is torn down, which flag-off makes the outgoing workspace — today's
  // behaviour exactly.
  store.on('switch', () => {
    void refreshLaunchBlocks(store.focusedId)
    // The cards just came on screen: they should not wait out the interval.
    void paneFollower.tick()
  })
  store.on('switch', ({ previousTerminalIds }: { previousTerminalIds: string[] }) => {
    // The DECISION lives in workspace-switch.ts and the EXECUTION in
    // switch-runner.ts; this handler only connects them. Both were once one
    // synchronous loop here, which is how a 16-terminal switch held the main
    // thread — and therefore the companion HTTP server — for ~90 seconds.
    const plan = planWorkspaceSwitch({
      previousTerminalIds,
      workspaceOfTerminal: (id) => ptys.workspaceOfTerminal(id),
      isResident: (workspaceId) => store.resident().includes(workspaceId),
      focusedTerminals: store.terminals(),
      residentBrowsers: residentBrowsers()
    })
    // Fire-and-forget by necessity: 'switch' is an EventEmitter callback with
    // nobody to await it.
    //
    // A boot that throws ABORTS THE REST OF THE SWITCH. The loop has no
    // per-iteration catch, so the throw unwinds out of it: the remaining
    // terminals are not booted, syncBrowsers and the chrome report are skipped,
    // and it surfaces here as one logged line. What it can no longer do is
    // strand the attach batch — the runner closes that in a finally — which is
    // the part the synchronous loop got wrong.
    //
    // Whether a failed boot SHOULD abort the rest is a real question and not
    // this commit's to answer: making it continue changes what a partially
    // booted workspace looks like to every seat reading it, and wants its own
    // test. Filed as a follow-up rather than slipped in between review and
    // merge.
    void switchRunner.run(plan).catch((error) => {
      console.error('Workspace switch failed:', error)
    })
  })

  // Push the workspace list to the renderer whenever it changes.
  store.on('workspaces', (list) => {
    if (mainWindow && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('workspace:list', list)
    }
  })


  // ---- the owner's grant surface (owner-only IPC, never a route) ----
  //
  // Every handler goes through ownerOnly. "Owner-only IPC" is worth nothing if
  // a page the app merely RENDERS can reach the channel — a browser card hosts
  // whatever the owner browsed to, an install page comes from a registry, a
  // preset can ship a URL. So the sender must BE the owner window's top frame,
  // proved rather than assumed from the fact that IPC is not HTTP.
  const ownerOnly =
    <A extends unknown[], R>(op: (...args: A) => R) =>
    (event: Electron.IpcMainInvokeEvent, ...args: A): R | { ok: false; reason: string } => {
      if (!ownerFrame(event)) {
        console.error('[cookrew] grant refused: sender is not the owner window top frame')
        return { ok: false, reason: 'not_owner' }
      }
      return op(...args)
    }

  // Sharing this computer's Magpie with the owner's other devices (route/share-keys.ts):
  // a key is minted on the owner's gateway, so only the owner's top frame may ask.
  const routeShare = shareHandlers({
    enabled: () => launchLive?.() ?? null,
    makeKeys: shareKeysNow,
    tailnet: () => tailnetView.known()
  })
  registerShareIpc((channel, handler) => ipcMain.handle(channel, ownerOnly(handler)), {}, routeShare)
  // Another computer's Magpie over the seal (magpie-remote/setup.ts): owner's window only.
  ipcMain.handle('magpie-remote:list', ownerOnly(() => magpieRemote.list()))
  ipcMain.handle('magpie-remote:connect', ownerOnly((peer: unknown, name: unknown) => remoteCatalogRefresh.after(() => magpieRemote.connect(peer, name))))
  ipcMain.handle('magpie-remote:disconnect', ownerOnly((peer: unknown) => remoteCatalogRefresh.after(() => magpieRemote.disconnect(peer))))
  // This computer's sandbox devices (sandbox-host/): null from the list where it makes none.
  ipcMain.handle('sandbox:list', ownerOnly(() => (sandboxHost.available() ? sandboxHost.list() : null)))
  ipcMain.handle('sandbox:create', ownerOnly((input: unknown) => {
    const asked = typeof input === 'object' && input !== null ? (input as { name?: unknown; firstTask?: unknown }) : {}
    return sandboxHost.create({ name: asked.name, firstTask: asked.firstTask })
  }))
  ipcMain.handle('sandbox:destroy', ownerOnly((sandboxId: unknown) => sandboxHost.destroy(sandboxId)))
  // Cookrew Cloud (cloud/cloud-ipc.ts): official models here and this user's cloud sandboxes, owner's window only.
  registerCloudIpc((channel, handler) => ipcMain.handle(channel, ownerOnly(handler)), { models: cookrewCloud.models, sandboxes: cookrewCloud.sandboxes })
  // A workspace shared into a sandbox device, and its changes back (sandbox-share/sender.ts): owner's window only.
  const sandboxShare: OwnerOps['sandboxShare'] = {
    start: (workspaceId, deviceId, options) => shareSender.start(workspaceId, deviceId, options),
    list: (workspaceId) => shareSender.list(workspaceId),
    review: (workspaceId, deviceId) => shareSender.review(workspaceId, deviceId),
    apply: (workspaceId, deviceId, reviewId) => shareSender.apply(workspaceId, deviceId, reviewId)
  }
  ipcMain.handle('share:start', ownerOnly((workspaceId: unknown, deviceId: unknown, options: unknown) => sandboxShare.start(workspaceId, deviceId, options)))
  ipcMain.handle('share:list', ownerOnly((workspaceId: unknown) => sandboxShare.list(workspaceId)))
  ipcMain.handle('share:patch', ownerOnly((workspaceId: unknown, deviceId: unknown) => sandboxShare.review(workspaceId, deviceId)))
  ipcMain.handle('share:apply', ownerOnly((workspaceId: unknown, deviceId: unknown, reviewId: unknown) => sandboxShare.apply(workspaceId, deviceId, reviewId)))
  // A shared card's room (room/room-chat.ts): its messages, a line, an ask, a watch, its members, leaving it.
  registerRoomChatIpc((channel, handler) => ipcMain.handle(channel, ownerOnly((...args: unknown[]) => handler(...args))), roomChat)
  registerRoomCardsIpc((channel, handler) => ipcMain.handle(channel, ownerOnly((...args: unknown[]) => handler(...args))), createRoomCardsClient(roomChat))

  // A room's invite links (room-invites-ipc.ts): the owner's window only, as whoever is signed in here.
  registerRoomInviteIpc((channel, handler) => ipcMain.handle(channel, ownerOnly(countedRoomInvites(channel, handler))), accounts)

  // ---- the owner's account (identity v2) ----
  //
  // Registered through the SAME ownerOnly wrapper, by construction: the module
  // hands over a table and this is the only place a guard could be forgotten.
  accountDoor = registerAccountIpc((channel, handler) => ipcMain.handle(channel, ownerOnly(handler)), {
    accounts,
    lock: ownerLock,
    onAccountPassword: (password) => void trustThisMachine(password).catch((error: unknown) => console.error('This machine could not prove itself to the account:', error)),
    requests,
    factors,
    envUsername: ENV_HANDLE || null,
    // Phase 6: a Mac that already serves under a handle opens the claim sheet
    // on a password, not on a name. Read at boot, and null once it has crossed.
    legacy: legacyHandleNow() === null ? null : { handle: legacyHandleNow() as string },
    workspaces: () => store.list().workspaces.map((w) => ({ id: w.id, name: w.name })),
    pairingHandout: currentPairingHandout,
    admitted: {
      list: () => admittedDevices.list(),
      forget: (deviceId) => {
        // A machine of the account would come back with its pass: forgotten here, it stays out.
        const row = admittedDevices.list().find((device) => device.deviceId === deviceId)
        if (row?.via === 'machine') {
          refusedMachines.add(deviceId)
          sealTerminus.endPeer(deviceId, 'device forgotten')
        }
        // So would a trusted phone, whatever pass it last came in on: out until it joins again with a new phone's code.
        const keptOut = refusalOnForget(row, Date.now())
        if (keptOut !== null) refusedPhones.add(deviceId, keptOut)
        const forgotten = admittedDevices.forget(deviceId)
        remoteDesk.forgetDevice(`device:${deviceId}`)
        // A forgotten phone that joins again does not get its remembered password back. A drop that could not be
        // written is the one honest false, as the admission's is: the row stays on screen and Forget can be pressed again.
        let idsDropped = true
        try {
          rememberedUnlocks.forgetWho(`device:${deviceId}`)
        } catch (error) {
          idsDropped = false
          console.error('[cookrew] a forgotten device\'s remembered passwords could not be dropped:', error)
        }
        return forgotten && idsDropped
      }
    },
    publishReach: (reason) => {
      // The reachability toggle and a fresh claim both land here, and both
      // change whether there is a line to hold at all.
      canvasLink.refresh()
      passLine?.refresh()
      void reachPublisher?.republish(reason).catch(() => undefined)
    },
    // SIGN OUT ON THIS MAC (v3, D12): the doors this Mac serves come down —
    // each one stopped here and delisted at the registry, exactly as the
    // SERVING panel's own STOP does — and the relay line is let go. The
    // canvas link re-reads the account and finds none to hold a line for.
    // Workspaces, cards and terminals are not touched.
    signedOut: async () => {
      for (const template of serving.served.list()) {
        serving.stop(template.serviceId)
        await relayServing?.withdraw(template.slug).catch(() => undefined)
      }
      relayServing?.closeAll()
      canvasLink.refresh()
      passLine?.refresh()
    },
    // SAVE AS FILE. The dialog lives here because account-ipc.ts must stay
    // free of Electron; the CODES come from main's own memory, never from the
    // call, so the renderer chooses the file and nothing else. 0600, because
    // eight of these open the account.
    // The OS draws this prompt, and it is macOS only. Elsewhere there is none.
    touchId: {
      available: () => process.platform === 'darwin' && systemPreferences.canPromptTouchID(),
      prompt: (reason) =>
        systemPreferences.promptTouchID(reason).then(
          () => true,
          () => false
        )
    },
    saveCodes: async (codes) => {
      if (!mainWindow) return { ok: false, reason: 'no_window' }
      const picked = await dialog.showSaveDialog(mainWindow, {
        title: 'Save your recovery codes',
        defaultPath: path.join(app.getPath('downloads'), 'cookrew-recovery-codes.txt'),
        filters: [{ name: 'Text', extensions: ['txt'] }]
      })
      if (picked.canceled || !picked.filePath) return { ok: false, reason: 'cancelled' }
      try {
        writeFileSync(picked.filePath, `${codes.join('\n')}\n`, {
          encoding: 'utf8',
          mode: 0o600
        })
        chmodSync(picked.filePath, 0o600)
        return { ok: true }
      } catch (error) {
        // The path, never the codes — an error line is the one place a secret
        // reaches a log by accident.
        console.error('Could not save the recovery codes:', error)
        return { ok: false, reason: 'write_failed' }
      }
    },
    // Seats & Teams (phase 5). The door is wired even with no account on this
    // Mac — `Accounts.authed` answers `no_account` and the tab says so.
    seats: { door: doorSeats, serving: servedTeamRefs }
  })

  // READ paths, so the owner can see what they granted. Same ownership check:
  // the roster of who may call your agents is not for a rendered page either.
  //
  // The ROSTER rather than the raw exports: the record's shape is not the
  // question's, and the revoke ruling made "is anything running right now" a
  // thing the surface has to be able to answer — a control that promises to
  // stop calls already running is unusable if it cannot say whether any are.
  ipcMain.handle(
    'grant:list',
    ownerOnly((workspaceId: string) =>
      buildGrantRoster({
        workspaceId,
        enrolledIn: (id) => agentExports.enrolledIn(id),
        revokedIn: (id) => agentExports.revokedIn(id),
        exportsIn: (id) => agentExports.exportsIn(id),
        callsIn: (id) => callsInFlight.listIn(id)
      })
    )
  )

  /**
   * Translate a checkpoint body with Sous. The renderer holds the text already
   * (it rendered it), so it sends the text rather than a checkpoint id — this
   * handler never reads a session file and cannot translate a checkpoint the
   * caller is not already looking at.
   *
   * Never throws at the boundary: a rejected invoke gives the renderer an
   * Error whose message it would have to parse to say anything useful. The
   * failure reasons are a closed set, so they come back as data.
   */
  // Which Sous is configured — the renderer says "sent to <host>" with it, so
  // "this text left the machine" is on screen rather than in a config file.
  ipcMain.handle('sous:host', () => remoteSousHost())
  ipcMain.handle('sous:translate', async (_e, text: unknown, language: unknown) => {
    if (typeof text !== 'string' || typeof language !== 'string') {
      return { ok: false, failure: 'unusable-output' }
    }
    if (text.length > TRANSLATE_MAX_CHARS) return { ok: false, failure: 'too-long' }
    try {
      return await translateBody(text, language)
    } catch (error) {
      console.error('sous:translate failed:', error)
      return { ok: false, failure: 'unreachable' }
    }
  })

  // ---- the author journey (Door A), reachable at last -------------------
  //
  ipcMain.handle('workspace:list', () => store.list())
  ipcMain.handle('workspace:create', (_e, name: string, dir: string, team?: string) =>
    team ? createWorkspaceFromTeam(name, dir, team) : createWorkspace(name, dir)
  )
  ipcMain.handle('workspace:check', (_e, name: string, dir: string) => workspaceCheck(store, name, dir))
  // Import a template as a session: one workspace, one orch terminal over HTTP.
  ipcMain.handle('template:import', (_e, team: string, position?: { x: number; y: number }) =>
    importTemplateAsSession(team, position)
  )

  const doors: OwnerOps['doors'] = {
    /** The doors this Mac lost to another of the account's, still unanswered. */
    moved: () => doorsMovedHere,
    /**
     * TAKE IT BACK — the second half of the D14 moved card.
     *
     * It dials the same door with the same face, which supersedes the Mac that
     * took it exactly as that Mac superseded this one. Deliberately symmetric:
     * the rule is one holder, not first-come, and an owner pressing this on the
     * machine in front of them is the most explicit statement of which one they
     * mean there is.
     */
    takeBack: async (slug) => {
      if (typeof slug !== 'string' || !relayServing) return { ok: false as const, reason: 'never-served' as const }
      const back = await relayServing.takeBack(slug)
      if (!back.ok) return back
      doorsMovedHere = doorsMovedHere.filter((held) => held.slug !== slug)
      publishDoorClaims()
      return back
    },
    /** Dismiss the notice without taking the door back — KEEP THEIRS, after the fact. */
    clearMoved: (slug) => {
      doorsMovedHere = doorsMovedHere.filter((held) => held.slug !== slug)
      return { ok: true as const }
    }
  }
  ipcMain.handle('serving:moved', () => doors.moved())
  ipcMain.handle('serving:take-back', (_e, slug: unknown) => doors.takeBack(slug))
  ipcMain.handle('serving:moved-clear', (_e, slug: unknown) => doors.clearMoved(slug))
  ipcMain.handle('serving:list', () => servingList())
  /** The owner's Sessions table: who is on, on which version. */
  ipcMain.handle('serving:sessions', () => servingSessions())
  /**
   * D7: who is at each served door, for the avatars on the door's card.
   *
   * OWNER-ONLY, unlike its older neighbours on this seam, because this is the
   * one that carries USERNAMES. A page the owner merely browsed to must not be
   * able to enumerate the people at their doors, and a channel that names
   * strangers is exactly the kind the account IPC's guard exists for.
   */
  ipcMain.handle('serving:callers', ownerOnly(() => servedCallerRows()))

  // ---- import a served team (caller side): one address, one orch card ----
  ipcMain.handle('serve:inspect', (_e, link: string) => serveOps.inspect(link))

  /**
   * BROWSE AN OWNER — what one account is serving.
   *
   * The import sheet takes a team's address, which assumes the person already
   * has one. An owner hands out their own name at least as often, and until
   * now that was a dead end: you could read their page in a browser and then
   * had to copy a second address out of it by hand.
   *
   * Free and commits nothing, like inspect: it reads a directory, and the door
   * still decides everything when you actually knock.
   */
  ipcMain.handle('serve:browse', (_e, link: string) => serveOps.browse(link))

  /**
   * THE GATE, asked. Sign in as the account the card will use, then open the
   * line once to hear what the door wants. Free doors answer `open` and the
   * import proceeds; a paid one answers `pay` with the terms it quoted, which
   * is what the gate sheet paints.
   *
   * The Bearer never leaves the main process — the renderer drives the sheet,
   * it does not hold the credential.
   */
  // BUY is the exact word or it is not said: an import is never quietly a purchase.
  ipcMain.handle('serve:gate', (_e, link: string, intent?: unknown) =>
    serveOps.gate(link, intent === 'buy' ? 'buy' : undefined)
  )

  /**
   * Start a card payment: the door mints a hosted Checkout session and we open
   * it in the user's REAL browser. It cannot be paid inside the app — an
   * embedded page has no wallet and no autofill — and a hosted page is where
   * Stripe wants the card, so the hand-off is the honest move.
   */
  ipcMain.handle('serve:checkout', async (_e, link: string) =>
    // The desktop opens the hosted page in the user's REAL browser itself; a
    // phone opens the URL it is handed, in its own. Only Stripe's Checkout is
    // ever opened — the address is a door's word (serve-gate.ts handOffCheckout).
    handOffCheckout(await serveOps.checkout(link), (url) => shell.openExternal(url))
  )

  /**
   * Present a payment and be admitted. For a card that is the Checkout session
   * id; for x402 it is a transfer authorization signed HERE, by the wallet the
   * owner of this device provisioned — the key never reaches the renderer.
   *
   * On success the session is open at the author's app, so the card placed
   * next opens its line into it and never meets the money.
   */
  ipcMain.handle(
    'serve:settle',
    (_e, link: string, rail: 'x402' | 'stripe', session?: string, shown?: unknown) =>
      // `shown` is what the sheet displayed for the wallet rail: text, or not said.
      serveOps.settle(link, rail, session, typeof shown === 'string' ? shown : undefined)
  )
  /**
   * Place the imported team's interface: ONE orch card on the caller's own
   * canvas, running the line script. The card is the door — the team behind it
   * runs in the session workspace the author's app mints for this caller.
   */
  ipcMain.handle(
    'serve:import',
    (_e, link: string, position?: { x: number; y: number }, paid?: { price: string; asset: string; rail: 'x402' | 'stripe' }) =>
      serveOps.import(link, position, paid)
  )

  /**
   * THE SCREEN WALL'S PICTURES.
   *
   * Taken when the wall OPENS, which is the moment a workspace stops being
   * looked at — the canvas is still on screen and still current, and the
   * person is by definition on their way somewhere else. Never on a timer.
   *
   * The rect comes from the renderer because only it knows where the canvas
   * sits; `capturePage` takes CSS pixels, which is what a DOMRect already is.
   */
  ipcMain.handle('workspace:snap', async (_e, rect: { x: number; y: number; width: number; height: number }) => {
    const id = store.focusedId
    if (!id) return false
    return workspaceShots.capture(id, rect)
  })
  ipcMain.handle('workspace:shots', () => currentWorkspaceShots())
  /** Whether the terminals' herdr server predates this macOS login (terminal-session.ts). */
  ipcMain.handle('terminals:session', () => staleTerminals.check())
  /** The notice's RESTART TERMINALS: a herdr server in this login now, mid-turn agents or not. */
  ipcMain.handle('terminals:restart', () => staleTerminals.restartNow())

  ipcMain.handle('workspace:switch', (_e, id: string) => {
    switchWorkspace(id)
    return store.list()
  })
  ipcMain.handle('workspace:rename', (_e, id: string, name: string) => {
    renameWorkspace(id, name)
    return store.list()
  })
  ipcMain.handle('workspace:brief', (_e, id: string, brief: unknown) => {
    store.setWorkspaceBrief(id, brief)
    return store.list()
  })
  ipcMain.handle('workspace:icon', (_e, id: string, icon: unknown) => {
    store.setWorkspaceIcon(id, icon)
    return store.list()
  })
  // Workspace v2: remove + multi-directory + per-terminal cwd + git.
  ipcMain.handle('workspace:removePlan', (_e, id: string) => workspaceRemovePlan(id))
  ipcMain.handle('workspace:remove', (_e, id: string, options?: { worktree?: boolean }) =>
    removeWorkspaceWith(id, options)
  )
  ipcMain.handle('workspace:dir:add', (_e, id: string, dir: string) => addWorkspaceDir(id, dir))
  ipcMain.handle('workspace:dir:remove', (_e, id: string, dir: string) =>
    removeWorkspaceDir(id, dir)
  )
  ipcMain.handle('workspace:dir:setPrimary', (_e, id: string, dir: string) =>
    setPrimaryDir(id, dir)
  )
  ipcMain.handle('terminal:setCwd', (_e, nodeId: string, dir: string) => setTerminalCwd(nodeId, dir))
  // THE DIALS (agent-tuning) — the zoomed card's left rail. Reading and
  // turning share one deps object so the rail can never show a value the
  // record did not state: the readout comes off the harness's own session
  // file, and turning a dial is one line typed through the ordinary input
  // gate, not a privileged side channel.
  ipcMain.handle('terminal:tuning', (_e, terminalId: string) =>
    tuningStateOf(tuneDeps(), terminalId)
  )
  ipcMain.handle('terminal:tune', (_e, terminalId: string, knob: TuneKnob, value: string) =>
    applyTuning(tuneDeps(), terminalId, knob, value)
  )
  // EVERY agent the fleet knows, not only the open workspace: the roster spans
  // workspaces that are not loaded, and a card there wears the same tag. The
  // durable registry holds exactly what a readout needs (command, cwd, session
  // ref), so nothing has to be resident to be readable.
  ipcMain.handle('tuning:list', () => tuningFleet())
  ipcMain.handle('subagents:list', () => subagentSweep.snapshot())
  ipcMain.handle('monitors:list', () => subagentSweep.monitorsSnapshot())
  // The route (route program): read on demand, pushed on change (routeService).
  ipcMain.handle('route:state', () => routeService.refresh())
  // The Agents page (shared/agents-page.ts): the scan's rows, a cached version each, the dock line.
  const agentVersions = agentVersionProbe()
  const agentsPage = (): ReturnType<typeof buildAgentPage> =>
    buildAgentPage({
      harnessRow: (id) => routeService.state().harnesses.find((row) => row.id === id) ?? null,
      presets: PRESETS,
      version: agentVersions
    })
  ipcMain.handle('agents:page', () => agentsPage())
  // Magpie's own page for an agent (`magpie <agent>` — its model and effort live there).
  ipcMain.handle('agents:open-magpie', async (_event, id: unknown) => {
    const agent = isHarnessId(id) ? MAGPIE_AGENT[id] : null
    if (!agent) return { ok: false, error: 'Magpie does not know this agent' }
    return new Promise<{ ok: boolean; error?: string }>((resolve) => {
      try {
        const child = spawn('magpie', [agent], { stdio: 'ignore', detached: true })
        child.on('error', (error: Error) => resolve({ ok: false, error: error.message }))
        child.unref()
        resolve({ ok: true })
      } catch (error) {
        resolve({ ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    })
  })
  ipcMain.handle('route:set-default', (_e, model: string | null) => routeService.setDefault(model))
  ipcMain.handle('route:set-shared-mcp', (_e, on: boolean) => routeService.setSharedMcp(on === true))
  ipcMain.handle('terminal:route', (_e, terminalId: string) => routeService.cardState(terminalId))
  ipcMain.handle('terminal:route-set', (_e, terminalId: string, route: string) =>
    routeService.setCardRoute(terminalId, route)
  )
  ipcMain.handle('git:info', (_e, dir: string) => gitCache.info(dir))
  // Lanes: worktree per agent, landing as a product action (lanes.ts).
  // The sealed slots (R4): the zoom editor's SEAL button and its listing.
  // The value crosses IPC once, into the store, and is never sent back.
  ipcMain.handle('secret:put', (_e, name: string, value: string, served?: boolean) =>
    desktopSecrets.put(name, value, { served: served === true })
  )
  ipcMain.handle('secret:list', () => secrets.list())
  ipcMain.handle('lane:list', (_e, dir: string) => laneList(dir))
  ipcMain.handle('lane:open', (_e, nodeId: string, name: string) => laneOpen(nodeId, name))
  ipcMain.handle('lane:land', (_e, nodeId: string, opts?: { close?: boolean; gate?: string[] | null }) =>
    laneLand(nodeId, opts ?? {})
  )
  ipcMain.handle('lane:close', (_e, nodeId: string, force?: boolean) => laneClose(nodeId, force ?? false))
  ipcMain.handle('lane:auto', (_e, nodeId: string, on: boolean) => laneAuto(nodeId, on))
  registerFirstRunIpc(ipcMain, {
    store: firstRunStore,
    tasks: firstTasks,
    blocked: (name) => {
      const found = PRESETS.find((p) => p.name === name)
      if (!found) return null
      const block = toolBlockOf(found.command, store.focusedState.dir)
      return block ? `${block.why} ${block.fix}` : null
    },
    probe: () =>
      probeTools(
        machineProbe({
          chrome: () => findChrome() !== null,
          magpie: () => magpieInstalled({ home: homedir(), env: process.env }, existsSync),
          host: () => multiplexer()?.id ?? null,
          panePath: () => panePath(),
          adoptDirs: (dirs) => {
            addPaneDirs(dirs)
            firstRunStore.rememberDirs(dirs)
          },
          endpointTools: () => accessStore.state().active?.tools ?? []
        })
      )
  })
  const accessDeps = {
    store: accessStore,
    probe: (input: Parameters<typeof probeEndpoint>[0]) => probeEndpoint(input),
    respawn: respawnInPlace,
    cardOf: (id: string) => {
      const node = store.nodeAcrossWorkspaces(id)?.node
      return node?.kind === 'terminal' ? { preset: node.preset, direct: (node.routeEffective ?? 'direct') === 'direct' } : null
    }
  }
  const access = accessHandlers(accessDeps)
  registerAccessIpc(ipcMain, accessDeps, access)
  registerSetupLineIpc(ipcMain, setupLines)

  // "Open in browser" from a browser card/popout. Validated HERE, not only in
  // the renderer: shell.openExternal on a non-web scheme launches whatever
  // local handler claims it. The CANONICAL href is what gets opened — WHATWG
  // URL strips embedded tab/newline, so validating the raw string and opening
  // it would let 'ht\ntps://…' pass one parser and mean something else to the
  // OS one. The `unknown` is honest: type annotations don't cross IPC.
  ipcMain.handle('shell:openExternal', (_e, url: unknown) => {
    const canonical = typeof url === 'string' ? canonicalExternalUrl(url) : null
    if (canonical === null) {
      throw new Error('Only http(s) URLs and renderable local files can be opened externally')
    }
    return shell.openExternal(canonical)
  })

  // The TODO board kept from every card's turns, whatever its harness
  // (board-turns.ts). Off while no board address is set: cardOf says null.
  const boardTurns = boardTurnsNow = new BoardTurns({
    cardOf: (id) => {
      // The machine's own board first, as the board prompt does (boardPromptFor): with only
      // boardBase() a local board was never reached, and no line was ever marked or closed.
      const base = localNoteOrigin ?? boardBase()
      const hit = base ? store.nodeAcrossWorkspaces(id) : undefined
      if (!base || !hit || hit.node.kind !== 'terminal') return null
      return { url: boardUrl(base, store.slugOf(hit.workspaceId), hit.workspaceId), name: hit.node.name }
    },
    post: postBoardOp,
    lines: boardLines,
    // The browser and note cards wired to the agent: those new at its turn's end go in its lines' results.
    artifactsOf: (id) => store.connectedToAcross(id).flatMap(({ node }): BoardArtifact[] => {
      if (node.kind === 'browser') return [{ id: node.id, kind: 'browser' as const, name: node.name, url: activeBrowserTab(node).url || null }]
      if (node.kind === 'note') return [{ id: node.id, kind: 'note' as const, name: node.name, url: null }]
      return []
    }),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    log: (message) => console.error(message),
    carry: carryFile(path.join(cookrewHome(), 'board-turns.json')),
    ended: turnEndedAway
  })

  // Turn/summary activity for the canvas cards.
  turns.on('activity', (activity) => {
    noteActivitySeen(activity)
    boardTurns.onActivity(activity)
    // A role given while the agent was busy goes in at its turn's end; after a /compact it goes in again.
    roleService.onActivity(activity)
    lazyTerminals.reconsider(activity.terminalId)
    noteMoments(activity)
    // A routed card in flight is followed at the gateway; at rest, it is not.
    routeService.onActivity(activity.terminalId, activity.phase)
    if (mainWindow && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('terminal:activity', activity)
      announceTuning(activity.terminalId)
    }
  })

  // A completed turn is the fleet's headline latency (p95-p98 spec). The
  // tracker measures it and index.ts records it, so it enters the log through
  // the store's choke-point like everything else rather than growing a second
  // way in. Actor is the AGENT: nobody typed this event, an agent finishing
  // its work produced it. A terminal whose node has since gone (dismissed
  // between the reply and this tick) still reports — losing the sample would
  // bias the tail toward the agents that survive.
  turns.on(
    'turn',
    ({ terminalId, durationMs, dispatchId, turnIndex, latencyReported, outcome }: CompletedTurn) => {
      // One latency sample per exchange: an attached file-backed dispatch is
      // observed by the scrape first (no dispatchId) and closed by the file
      // path second — the second event carries latencyReported and must not
      // land a duplicate row in the event log.
      // A finished turn ends its wait: the next one is said again (waiting-latch.ts).
      waits.clear(terminalId)
      if (latencyReported !== true) {
        // In the AGENT'S workspace, not the one on screen: a background agent's
        // turn was logged where the owner happened to be looking.
        const hit = store.nodeAcrossWorkspaces(terminalId)
        store.withOpContext({ actor: 'agent' }, () =>
          store.recordEventIn(
            hit?.workspaceId ?? store.focusedId,
            'turn.completed',
            terminalId,
            hit?.node.name ?? terminalId,
            turnDetails(dispatchId),
            durationMs
          )
        )
      }
      // Close the dispatch this turn answered (v4 §3): submitted → running →
      // done {turnIndex, reply}. The event names the ANSWERING record — a
      // tail read would bill the follow-up prompt whenever the file closer
      // fired past a tail-overtake (Sol r2).
      if (dispatchId !== undefined) {
        const history = turns.history(terminalId)
        const completed =
          turnIndex !== undefined
            ? history.find((record) => record.index === turnIndex)
            : history[history.length - 1]
        dispatchService.completeTurn(dispatchId, {
          turnIndex: completed?.index ?? 0,
          ...(completed?.reply !== undefined ? { reply: completed.reply } : {}),
          ...(outcome !== undefined ? { outcome } : {}),
          // The answering identity survives rewinds; the ordinal is display.
          ...(completed?.uuid !== undefined ? { uuid: completed.uuid } : {})
        })
      }
    }
  )
  ipcMain.handle('activity:list', () => turns.list())

  // LOOSE WORDS (loose-words.ts): words said on the Agents chat page with no @
  // wait at the feed's foot; the next @ takes them into that agent's prompt,
  // through the dispatch `cookrew ask --no-wait` uses (a busy agent gets it
  // when it is free). A handover the agent never got gives the words back.
  // A sandbox's pile is shared by its room, so each word keeps its speaker's user id; else "user".
  const loose = looseDoor(new LooseWords(undefined, undefined, Boolean(process.env[SANDBOX_BOOT_VAR])), {
    focusedId: () => store.focusedId,
    agentWorkspace: (terminalId) => {
      const hit = store.nodeAcrossWorkspaces(terminalId)
      return hit && hit.node.kind === 'terminal' ? hit.workspaceId : null
    },
    wake: async (terminalId) => {
      await wakeAgent(terminalId)
    },
    // A sandbox's handover is typed as a person's words are (typedHandover); elsewhere it is a dispatch.
    dispatch: (terminalId, text, mayRun) =>
      process.env[SANDBOX_BOOT_VAR] && !turns.ownerComposing(terminalId)
        ? typedHandover(terminalId, text)
        : dispatchService.dispatch(terminalId, { text, queue: true, ...(mayRun ? { mayRun } : {}) })
  })
  looseWordsDoor = loose
  ipcMain.handle('loose:list', (_e, workspaceId?: unknown) => loose.list(workspaceId))
  ipcMain.handle('loose:add', (_e, workspaceId: unknown, text: unknown, who?: unknown) => loose.add(workspaceId, text, who))
  ipcMain.handle('loose:drop', (_e, workspaceId: unknown, id: unknown) => loose.drop(workspaceId, id))
  ipcMain.handle('loose:take', (_e, terminalId: unknown, words: unknown, who?: unknown) => loose.take(terminalId, words, who))

  // Acknowledge-on-view: the renderer reports "user is viewing this
  // terminal's result" (overlay mount / phone popout) — fire-and-forget.
  ipcMain.on('turn:seen', (_e, terminalId: string) => turns.seen(terminalId))

  // Turn history + fork-from-turn for the canvas cards.
  ipcMain.handle('turn:history', (_e, terminalId: string) => turnHistoryFor(terminalId))
  // Checkpoint search: scan the whole ledger AND every agent's stream heads in
  // MAIN, and return matches with a capped snippet. Turn bodies never cross the
  // wire. The ledger alone is frozen history (one-stream T4 stopped writing it
  // for file/door cards), so heads carry every turn since — see turn-search.ts.
  ipcMain.handle('turn:search', (_e, query: string, limit?: number) => searchAllTurns(query, limit ?? 50))
  ipcMain.handle('trace:lineage', (_e, terminalId: string) => lineageSegmentsFor(terminalId))
  // T4 push: a card subscribes while it shows a checkpoint; the file watch then
  // nudges it (`trace:latest-changed`) on every append, no poll wait.
  ipcMain.handle('trace:latest-watch', (_e, terminalId: string) => {
    if (isDoorCard(terminalId)) doorWatch.subscribe(terminalId)
    else latestWatch.subscribe(terminalId)
  })
  ipcMain.handle('trace:latest-unwatch', (_e, terminalId: string) => {
    // Both, unconditionally: by the time a removed card's view unmounts the
    // node no longer resolves, and routing by source here would strand the
    // door poll forever. Each is a no-op when it holds nothing.
    doorWatch.unsubscribe(terminalId)
    latestWatch.unsubscribe(terminalId)
  })

  // ONE STREAM, THE DESKTOP'S DOOR (one-stream T3). T2 put the stream behind
  // HTTP, which is the wire the COMPANION has; this renderer has no origin to
  // fetch, so without these five reads "the renderer reads one stream" would
  // be true of the phone and false of the Mac. Same StreamService, same
  // projections (stream-ipc.ts) — nothing is re-derived for this door.
  //
  // There is no live channel here on purpose: the file watch behind
  // trace:latest-watch already says "this card's record changed", and the
  // bridge transport rides it to re-read the tail and the marks. One watcher,
  // not two.
  ipcMain.handle('stream:open', (_e, terminalId: string, includeWindow?: unknown) =>
    streamOpen(terminalId, streamIpcDeps, includeWindow === true)
  )
  ipcMain.handle('stream:index', (_e, terminalId: string, request?: unknown) =>
    streamIndex(terminalId, (request ?? {}) as StreamCursorRequest, streamIpcDeps)
  )
  ipcMain.handle('stream:blocks', (_e, terminalId: string, request?: unknown) =>
    streamBlocks(terminalId, (request ?? {}) as StreamCursorRequest, streamIpcDeps)
  )
  ipcMain.handle('stream:tail', (_e, terminalId: string) => streamTail(terminalId, streamIpcDeps))
  // Observability event log: filtered history + counts + agent roster.
  ipcMain.handle('events:query', (_e, query) => events.query(query ?? {}))
  ipcMain.handle('agents:list', () => agents.list())
  ipcMain.handle('hitl:cutoff', () => hitlApi.cutoff())
  ipcMain.handle('hitl:book', () => hitlApi.book())
  ipcMain.handle('hitl:marks', (_e, body: unknown) => {
    const marks = parseHitlMarks(body)
    if (!marks) throw new Error('Marks are a list of read or snooze marks')
    return hitlApi.mark(marks)
  })
  const notifications: OwnerOps['notifications'] = {
    get: () => notifyEnabled(),
    set: (on, here) => {
      writeNotifyPref(app.getPath('userData'), on)
      notifyOn = on
      if (!on) notifier.clear()
      // Turned on: macOS must allow it too, and only the owner can; the page, with what to
      // switch, where the person sits at this machine and not for a switch thrown from afar.
      else if (here && process.platform === 'darwin') void settingsGuide.open('notifications')
      return on
    }
  }
  ipcMain.handle('notify:get', () => notifications.get())
  ipcMain.handle('notify:set', (_e, on: unknown) => {
    if (typeof on !== 'boolean') throw new Error('Notifications are on or off')
    return notifications.set(on, true)
  })
  // The account's other machines' cards, as the window's bar reads them (native/app/remote_notices.go):
  // this desktop's notifications only, since each machine tells the phones of its own.
  ipcMain.on('notify:remote', (event, raw: unknown) => {
    if (!ownerFrame(event)) return
    const moment = remoteMomentOf(raw)
    if (moment) notifier.notify(moment)
  })
  ipcMain.on('notify:remote-settle', (event, key: unknown, kind: unknown) => {
    // Another machine's keys only: this machine's notifications settle by its own tracker.
    if (!ownerFrame(event) || typeof key !== 'string' || key.length > 400 || !key.startsWith('remote:')) return
    if (kind === 'item') notifier.settleItem(key)
    else notifier.settle(key)
  })
  ipcMain.handle('agents:launch-check', (_e, id: string) => checkLaunch(id))
  ipcMain.handle('agents:trust-folder', (_e, id: unknown) => {
    if (typeof id !== 'string') throw new Error('An agent id is needed')
    const { outcome, failure } = trustCardFolder(id)
    return { outcome, failure }
  })
  ipcMain.handle('strays:list', () => listStrayPanes())
  ipcMain.handle('strays:end', (_e, session: string) => endStrayPane(session))
  // A desktop board panel that stays open: hold the probe, push on change,
  // release on the last unsubscribe, the page going, or the renderer going
  // (src/main/board-hold.ts owns the rules and has the units).
  // The ⋯ row's two questions (TelemetryRow.tsx).
  ipcMain.handle('telemetry:status', () => telemetryStatus())
  ipcMain.handle('telemetry:set', (_e, on: unknown) => (typeof on === 'boolean' ? setTelemetryOn(on) : telemetryStatus()))
  // And the update check's (UpdateRow.tsx). Packaged only, so a source build answers null and shows no row.
  // It only looks: the native shell installs (native/core/update).
  const updateCheck = app.isPackaged || shellInstallsUpdates(app)
    ? createUpdateCheck({
        version: app.getVersion(),
        file: path.join(cookrewHome(), 'update-check.json'),
        // Electron's own stack, not Node's: it honours the system proxy.
        fetch: (url, init) => net.fetch(url, init),
        publish: publishUpdateStatus
      })
    : null
  const launchSettings = createLaunchSettings({ file: launchSettingsPath(), boot: launchBoot, signedIn: () => accounts.account() !== null })
  launchLive = launchSettings.live
  launchSetLive = (values) => launchSettings.setLive(values).ok
  // Turning Magpie or Magpie remote off cuts other computers' answers still streaming here, at once.
  launchSettings.onLive(() => magpieRemote.switchesChanged())
  // A Magpie switch moved: the route state says so at once, and the screens that draw Magpie follow.
  launchSettings.onLive((values) => {
    routeService.emit('route', routeService.state())
    if (mainWindow && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send('launch-live', values)
    if (!values.magpie) magpieWeb.stop()
  })
  ipcMain.handle('launch-settings:live', (event) => (ownerFrame(event) ? launchSettings.live() : null))
  ipcMain.handle('launch-settings:set-live', (event, input: unknown) => (ownerFrame(event) ? launchSettings.setLive(input) : { ok: false, reason: 'not-owner' }))
  // Magpie's settings page in a card: main signs that card's own browser session in, and the
  // renderer gets the bare address only (magpie-card-open.ts). Only the owner's window may ask.
  const magpieSession: MagpieSheetDeps = {
    switchedOn: () => launchSettings.live().magpie,
    open: () => magpieWeb.open(),
    setPartitionCookie: async (partition, cookie) => {
      await session.fromPartition(partition).cookies.set(cookie)
    },
    // Cookies are scoped by host, not port: in this session the page's cookie goes to its own port only.
    guardPartition: (partition, port) => {
      session.fromPartition(partition).webRequest.onBeforeSendHeaders({ urls: ['http://127.0.0.1/*', 'https://127.0.0.1/*', 'ws://127.0.0.1/*', 'wss://127.0.0.1/*'] }, (details, done) => {
        const headers = { ...details.requestHeaders }
        for (const name of Object.keys(headers)) {
          const site = Object.entries(details.requestHeaders).find(([n]) => n.toLowerCase() === 'sec-fetch-site')?.[1]
          if (name.toLowerCase() !== 'cookie' || cookieAllowedFor(details.url, port, site, details.resourceType === 'mainFrame' && details.method === 'GET')) continue
          const kept = stripMagpieCookies(headers[name])
          if (kept === '') delete headers[name]
          else headers[name] = kept
        }
        done({ requestHeaders: headers })
      })
    }
  }
  ipcMain.handle('magpie-web:open', (event, offered: unknown) => {
    if (!ownerFrame(event)) return { ok: false, why: 'not_owner' }
    return openMagpieCardSession(offered, {
      ...magpieSession,
      primeHeadless: (id, cookies) => browserManager.primeCookies(id, cookies),
      signed: magpieCards,
      newId: () => randomUUID()
    })
  })
  ipcMain.handle('launch-settings:status', (event) => (ownerFrame(event) ? launchSettings.status() : null))
  ipcMain.handle('launch-settings:save', (event, input: unknown) => (ownerFrame(event) ? launchSettings.save(input) : { ok: false, reason: 'not-owner' }))
  // Every piece stands: the owner's routes answer from here on (owner-routes.ts).
  ownerOps = {
    notifications,
    telemetry: { status: () => telemetryStatus(), set: (on) => setTelemetryOn(on) },
    doors,
    agentsPage,
    launch: {
      status: () => launchSettings.status(),
      save: (input) => launchSettings.save(input),
      live: () => launchSettings.live(),
      setLive: (input) => launchSettings.setLive(input)
    },
    sandboxShare,
    access,
    routeShare
  }
  // The account's skin: any window reads it, the app's own page picks it.
  ipcMain.handle('skin:get', () => skins.get())
  ipcMain.handle('skin:set', (event, input: unknown) => (ownerFrame(event) ? skins.choose(input) : null))
  ipcMain.handle('update:status', () => updateCheck?.status() ?? null)
  ipcMain.handle('update:set', (event, on: unknown) => {
    if (updateCheck === null) return null
    if (typeof on !== 'boolean' || !ownerFrame(event)) return updateCheck.status()
    const status = updateCheck.setOn(on)
    publishUpdateStatus(status)
    return status
  })
  updateCheck?.start()
  // THE ZOOM NAVIGATOR'S DEVICES (zoom-fleet.ts): this desktop's fleet feed,
  // pushed per window like the board, and the account's desktops from the
  // registry, cut to directory facts before they reach the renderer.
  registerZoomFleetIpc(ipcMain.handle.bind(ipcMain), {
    service: localFleetService,
    authed: async (pathname) => {
      const answer = await accounts.authed<unknown>(pathname)
      if (answer.ok && pathname === '/v2/me/desktops') learnDesktops(answer.value)
      return answer
    },
    deviceId: () => accounts.account()?.deviceId ?? null,
    readOf: readAccountMachine
  })
  // ANOTHER MACHINE, DRAWN AS THE CONSOLE DRAWS IT (owner 2026-11-25; machine-guest.ts): its page from this
  // app's own build, its `/api/m` down the account's relay with the session added here, never in a renderer.
  const guestKeyOf = (machineId: string): string | null => {
    const key = machineKeys.token(machineId)
    // No key yet (a machine added since the last round): one is asked for, and the guest says it has none.
    if (key === null) askForMachineKey(machineId)
    return key
  }
  const guestDoor = installMachineGuest({
    relayed: (machineId, route, init) => machineRoad.relayed(machineId, route, init),
    keyOf: guestKeyOf,
    asset: guestAssets(path.join(dirname, '../lan-page')),
    locked: () => ownerLock.locked,
    // That machine no longer takes the key: dropped, and a new one asked for, as a fleet read does.
    refused: (machineId) => {
      keyRefused(machineId)
      askForMachineKey(machineId)
    }
  })
  cutGuestCalls = guestDoor.cutAll
  // The same door for the native window, which draws the guest itself and has no webview to load it in
  // (machine-guest.ts · answerGuestFetch): the key main would write into the guest's page, and the
  // guest's calls, each answered on a fresh port. The owner window's top frame only, as browser-stream:open.
  ipcMain.handle('machine-guest:boot', ownerOnly((machineId: unknown) => {
    if (typeof machineId !== 'string' || machineGuestUrl(machineId) === null) return { ok: false, reason: 'unknown' }
    return { ok: true, key: ownerLock.locked ? null : guestKeyOf(machineId) }
  }))
  ipcMain.on('machine-guest:fetch', (event, ask: unknown, nonce: unknown) => {
    if (!ownerFrame(event)) return
    if (typeof nonce !== 'string' || nonce.length === 0 || nonce.length > 100) return
    const checked = parseGuestFetchAsk(ask)
    const { port1, port2 } = new MessageChannelMain()
    event.sender.postMessage('machine-guest:port', { nonce }, [port2])
    if (checked === null) {
      port1.postMessage({ t: 'error' })
      port1.close()
      return
    }
    void answerGuestFetch(guestDoor, checked, port1)
  })
  // ANOTHER ACCOUNT'S ROOM, DRAWN AS THIS APP DRAWS A WORKSPACE (room/room-guest-door.ts): the native window's
  // calls for the room's chat, cards and canvas read, each down the relay as this member's (pass and proof added
  // here). The owner window's top frame only; nothing is carried behind the owner's lock.
  const roomDoor = createRoomGuestDoor({ client: roomGuest, locked: () => ownerLock.locked })
  ipcMain.on('room-guest:fetch', (event, ask: unknown, nonce: unknown) => {
    if (!ownerFrame(event)) return
    if (typeof nonce !== 'string' || nonce.length === 0 || nonce.length > 100) return
    const checked = parseGuestFetchAsk(ask, (url) => roomGuestAddressOf(url) !== null)
    const { port1, port2 } = new MessageChannelMain()
    event.sender.postMessage('room-guest:port', { nonce }, [port2])
    if (checked === null) {
      port1.postMessage({ t: 'error' })
      port1.close()
      return
    }
    void answerGuestFetch(roomDoor, checked, port1)
  })
  // THIS MACHINE, THROUGH THE DOOR EVERY OTHER DEVICE USES (owner-door.ts; owner 2026-12-25): the native
  // window's calls of this machine's own HTTP API, answered in process by the handler the listeners run,
  // each on a fresh port as the guest's are. The owner window's top frame only; it needs no token, and no
  // lock stands in its way (the window's own lock screen covers what the answers draw, as for the channels).
  // The door stands once this is registered: the window asks before its first request, since a
  // request sent to a channel nobody hears yet is dropped without a word (native/core/source/own.go).
  ipcMain.handle('machine-own:ready', ownerOnly(() => true))
  ipcMain.on('machine-own:fetch', (event, ask: unknown, nonce: unknown) => {
    if (!ownerFrame(event)) return
    if (typeof nonce !== 'string' || nonce.length === 0 || nonce.length > 100) return
    const checked = parseGuestFetchAsk(ask, (url) => ownerDoorPathOf(url) !== null, OWNER_DOOR_BODY_MAX)
    const { port1, port2 } = new MessageChannelMain()
    event.sender.postMessage('machine-own:port', { nonce }, [port2])
    if (checked === null) {
      port1.postMessage({ t: 'error' })
      port1.close()
      return
    }
    void answerGuestFetch({ handle: ownerDoorFetch }, checked, port1)
  })
  // Owner acts, gated as the account's are: work in another machine from here, and this machine's one proof.
  // Full control of another machine is never handed out behind a locked screen.
  ipcMain.handle('zoom-fleet:call', ownerOnly((machineId: unknown, method: unknown, route: unknown, body: unknown) =>
    ownerLock.locked ? NO_ANSWER : callMachine({ callOf: callAccountMachine }, machineId, method, route, body)
  ))
  // Null while the registry has not answered for this sign-in: the view says nothing about a thing nobody asked.
  ipcMain.handle('zoom-fleet:trust-state', ownerOnly(async () => {
    const standing = await machineTrust.learn()
    return standing === 'unknown' ? null : { trusted: standing === 'trusted' }
  }))
  ipcMain.handle('zoom-fleet:trust-prove', ownerOnly(() => proveThisMachine()))
  ipcMain.handle('agent:recover', (_e, id: string) => recoverAgent(id))
  // Endpoint restore channels live alongside the executor (M10).
  registerRestoreIpc(ipcMain.handle.bind(ipcMain), handlers)
  ipcMain.handle('terminal:fork', (_e, sourceId: string, turnIndex?: number) =>
    forkTerminal(sourceId, turnIndex)
  )

  ipcMain.handle('workspace:get', () => store.focusedState)
  // A card's live view, straight from main: the owner window's top frame
  // asks, main answers with one end of a fresh MessageChannel (the nonce
  // pairs the answer with the ask). Anything else asking gets nothing — a
  // browser card's page has no ipcRenderer, and a frame below the top is not
  // the owner (owner-grant.ts · isOwnerSender).
  ipcMain.on('browser-stream:open', (event, browserId: unknown, nonce: unknown) => {
    if (!ownerFrame(event)) return
    if (typeof browserId !== 'string' || browserId.length === 0 || browserId.length > 200) return
    if (typeof nonce !== 'string' || nonce.length === 0 || nonce.length > 100) return
    const { port1, port2 } = new MessageChannelMain()
    browserCastIpc.open(browserId, port1)
    event.sender.postMessage('browser-stream:port', { nonce }, [port2])
  })

  ipcMain.handle('node:add', (_e, node: CanvasNode) => addNode(node))
  ipcMain.handle('node:update', (_e, id: string, patch: Partial<CanvasNode>) =>
    updateNode(id, patch)
  )
  // The owner's rename by hand (zoom card, full view head): the same path as
  // `cookrew rename`, so a clash is answered in the same words, and pinned.
  ipcMain.handle('node:rename', (_e, id: unknown, name: unknown) => renameByHand(renameDeps, id, name))
  ipcMain.handle('node:remove', (_e, id: string) => removeNode(id))
  // The window picker, for the window on this desktop: the workspace it shows.
  ipcMain.handle('use:sources', async () => {
    const answer = await useSources.list(store.focusedId, MAC_VIEWER)
    return answer.ok ? answer.value : emptySourceList('unavailable', answer.error)
  })
  ipcMain.handle('use:open-source', async (_e, pick: unknown) => {
    const answer = await useSources.open(store.focusedId, pick, MAC_VIEWER)
    return answer.ok ? { ok: true, card: answer.value.card } : { ok: false, error: answer.error }
  })
  ipcMain.handle('use:screen-settings', ownerOnly(async (pane: unknown) => {
    const answer = await useSources.openSettings(store.focusedId, pane, 'here')
    return answer.ok ? { ok: true } : { ok: false, error: answer.error }
  }))
  // THE REMOTE DESK, from the Mac's own window. The switch and Stop exist only
  // here: there is no route to either, so nothing away from the Mac can reach them.
  // Straight to the desk: the Mac must reach its own switch from any workspace, a served one above all.
  ipcMain.handle('use:remote-access', ownerOnly(() => remoteDesk.access('here')))
  ipcMain.handle('use:remote-control', ownerOnly(async (ask: unknown) => {
    const answer = await useSources.control(store.focusedId, ask, MAC_VIEWER)
    return answer.ok ? { ok: true } : { ok: false, error: answer.error, ...(answer.state ? { state: answer.state } : {}) }
  }))
  ipcMain.handle('use:remote-restart', ownerOnly(async () => {
    const answer = await useSources.restart(store.focusedId, MAC_VIEWER)
    return answer.ok ? { ok: true } : { ok: false, error: answer.error }
  }))
  ipcMain.handle('use:remote-switch', ownerOnly(async (on: unknown) => {
    if (typeof on !== 'boolean') return { ok: false, error: 'On or off' }
    if (on && !(await confirmSwitch())) return { ok: false, error: machineCopy('Remote control stays off: it was not confirmed at the Mac.', process.platform) }
    // Pressed at the Mac, so it is also what reopens an unlock closed by wrong passwords.
    if (on) unlockDoor.reopen()
    return remoteDesk.setSwitch(on)
  }))
  // Read again until the app's key is here: the one read at boot comes before it (remote-switch-restore.ts).
  restoreSwitchWhenKeyed({
    restore: () => {
      try {
        remoteDesk.restoreSwitch()
      } catch (error) {
        console.error('[cookrew] remote control could not be restored', error)
      }
    },
    waiting: () => switchMemory.waiting()
  })
  ipcMain.handle('use:remote-stop', ownerOnly(() => {
    remoteDesk.stopAll()
    return { ok: true }
  }))
  ipcMain.handle('use:remote-host', ownerOnly(() => remoteDesk.hostView()))

  // connectAcross, not connect: it VALIDATES both ids exist (in any workspace)
  // and mirrors a legitimate cross-workspace edge. store.connect writes an edge
  // for any pair of strings, which is how a renderer caller could leave one
  // pointing at a node the active workspace does not hold.
  ipcMain.handle('node:connect', (_e, aId: string, bId: string) => store.connectAcross(aId, bId))

  // Harness presets PLUS saved templates: a template is a terminal preset, so
  // placing it imports the crew as one orch terminal. Templates last, so a
  // built-in always wins a name clash (and createTerminal checks them last too).
  // Each harness preset carries what a new agent of it can start on (the
  // prompt box's tune chip, read off the harness's own catalog).
  ipcMain.handle('preset:list', () => listPresets())

  ipcMain.handle('terminal:create', (_e, opts: CreateTerminalOpts) => createTerminal(opts))

  // Team fork / team save / roles (contract in note team-fork-roles-spec-v1).
  ipcMain.handle('team:fork', (_e, spec: TeamForkSpec) => teamFork(spec))
  ipcMain.handle('team:save', (_e, name?: string, nodeIds?: string[]) =>
    teamSaveTracked(name, nodeIds)
  )
  ipcMain.handle('team:list', () => teams.list())
  ipcMain.handle('role:save', (_e, input: RoleSaveInput) =>
    roleSaveTracked(input)
  )
  ipcMain.handle('role:list', () => roles.list())
  ipcMain.handle('role:delete', (_e, name: string) => roles.delete(name))
  // Saved roles v2 (role-service.ts): make one from an agent's record, review,
  // save; show it (prompt AND skills); give it to a session; take it back.
  ipcMain.handle('role:distill', (_e, terminalId: string) => roleService.distill(terminalId))
  ipcMain.handle('role:save-draft', (_e, draft: unknown) => roleSaveDraftTracked(draft))
  ipcMain.handle('role:show', (_e, nameOrId: string) => roleService.show(nameOrId))
  ipcMain.handle('role:give', (_e, input: { role: string; terminalId: string }) => roleService.give(input.role, input.terminalId))
  ipcMain.handle('role:take-back', (_e, terminalId: string) => roleService.takeBack(terminalId))


  // 📎 attach: save raw bytes (a pasted clipboard image) and return its path.
  // Same store + 20MB cap + name sanitize as phone uploads.
  ipcMain.handle('attach:save', (_e, name: string, bytes: Uint8Array) =>
    saveAttachment(defaultAttachmentsDir(), name, Buffer.from(bytes))
  )
  // A file dropped on the desktop's artifacts becomes a file artifact (file-artifacts.ts): the
  // owner's own app names a file on this disk, and the store keeps a copy of it by hash.
  // Send a file artifact to another machine of the account, and the machines it could go to (ftp/ftp-door.ts).
  ipcMain.handle('ftp:machines', () => ftpDoor.machines())
  ipcMain.handle('ftp:send', (_e, cardId: unknown, machineId: unknown) => sendFileCard(cardId, machineId))
  ipcMain.handle('artifact:file', async (_e, source: unknown, workspaceId: unknown) => {
    if (typeof source !== 'string' || !path.isAbsolute(source)) throw new Error('A file artifact needs a file on this disk.')
    const ws = typeof workspaceId === 'string' && workspaceId !== '' ? workspaceId : null
    return keepFileArtifact(ws, await storeFile(fileStoreDir(), source))
  })
  // A prompt's picture, as a view scrolls to it: the owner's own renderer reads any picture a prompt names.
  ipcMain.handle('image:read', async (_e, raw: unknown) => {
    const ref = imageRefOf(raw)
    return ref ? promptImages.read(ref, { trusted: true }) : null
  })

  // Terminal stream bridging renderer xterm <-> PTY
  const inputRefusalAnnounced = new Map<string, number>()
  // An answer to a waiting agent's menu, checked against the screen (menu-answer.ts).
  const answerMenu = createMenuAnswerer({
    screen: async (terminalId) => {
      const session = ptys.get(terminalId)
      const shown = session ? await session.settledViewport() : null
      if (shown !== null && waitChoiceOfScreen(shown)) return shown
      return paneRows(terminalId)
    },
    send: (terminalId, keys, inMenu) => {
      idleSleep.touch(terminalId, Date.now())
      const session = ptys.get(terminalId)
      // No mirror under an armed dispatch: a wake flushes through the box's
      // guards, where this Enter would read as a new prompt and preempt it.
      if (!session && turns.hasArmedDispatch(terminalId)) return false
      turns.noteMenuAnswer(terminalId)
      // A card with no mirror wakes one, as for any key.
      if (waker.hold(terminalId, keys)) return true
      return session?.writeMenuKeys(keys, inMenu) === 'allow'
    },
    whole: withPaneBox,
    moved: (terminalId) => {
      turns.refreshBox(terminalId)
      void readPaneMenu(terminalId).catch(() => undefined)
    }
  })
  setMenuAnswerer(answerMenu)
  // The wrist's routes (watch-routes.ts): a token of its own, a short list of routes.
  const watchHost = createWatchHost({
      pairing: watchPairing,
      deviceName: () => localDeviceName(),
      endpoints: mobileEndpointList,
      httpPort: MOBILE_PORT,
      canvas: (workspaceId) => store.workspaceState(workspaceId),
      node: (id) => store.nodeAcrossWorkspaces(id)?.node,
      thumbViewed: noteBrowserViewed,
      thumbNow: (id) => browserThumbs.refresh(id, { force: true }),
      thumb: (id) => browserThumbs.frame(id),
      browser: (id) => browserManager.get(id),
      // The last agent's harness; a bare shell takes no first prompt, so it is no harness to start one on.
      lastPreset: () =>
        [...agents.list()].filter((entry) => entry.active && entry.command.trim().length > 0).sort((a, b) => b.spawnedAt - a.spawnedAt)[0]?.preset ?? 'Claude Code',
      screen: (id) => ptys.get(id)?.viewportText() ?? null,
      createTerminal,
      stop: stopTurn,
      stopped: (id) => turns.history(id).at(-1)?.outcome === 'interrupted',
      workspaces: () => store.list().workspaces.map((w) => ({ id: w.id, name: w.name })),
      accountKind: () => (accounts.account() === null ? 'none' : accounts.isPasswordless() ? 'passwordless' : 'password'),
      invite: (current, here) => mintWatchInvite({ accounts, lock: ownerLock }, current, here)
    })
  setWatchHost({
    ...watchHost,
    // The confirmed watch, its token refused in the clear, and who a claim's key is offered to (seal-watch-gate.ts).
    seal: watchSealHost({ self: () => sealDevice.self(), listed: sealDevice.listed, keys: sealWatchKeys })
  })
  // A watch's key waits for the owner to see the same six words on the watch and here (seal-watch-keys.ts).
  ipcMain.handle(
    'watch:seal-pending',
    ownerOnly(async () => {
      const self = sealDevice.self()
      if (self === null) return []
      return Promise.all(sealWatchKeys.pending().map(async (row) => ({ deviceId: row.deviceId, x: row.jwk.x, words: (await keyWords(row.jwk, self.jwk, row.nonce)).words })))
    })
  )
  ipcMain.handle(
    'watch:seal-confirm',
    ownerOnly((deviceId: unknown, x: unknown) => typeof deviceId === 'string' && typeof x === 'string' && sealWatchKeys.confirm(deviceId, x))
  )
  ipcMain.handle(
    'watch:seal-forget',
    ownerOnly((deviceId: unknown) => {
      // "Not the same": only the key that waited; a watch already let in stays in.
      if (typeof deviceId === 'string') sealWatchKeys.dropPending(deviceId)
      return true
    })
  )
  ipcMain.handle(
    'watch:code',
    ownerOnly(() => ({ ...watchPairing.mintCode(), bases: watchHost.bases(), claims: watchPairing.claims }))
  )
  ipcMain.handle(
    'watch:state',
    ownerOnly(() => ({
      paired: watchPairing.paired,
      deviceId: watchPairing.accountDeviceId,
      pending: watchPairing.pending(),
      account: watchHost.accountKind(),
      sealed: true,
      claims: watchPairing.claims
    }))
  )
  // Another desktop of the account whose words the owner asked to compare: the six words both screens show (seal-pins.ts).
  ipcMain.handle(
    'seal:peers-waiting',
    ownerOnly(async () => {
      const self = sealDevice.self()
      if (self === null) return []
      const mine = (await deviceWords(self.deviceId)).words
      return Promise.all(sealPins.waiting().map(async (deviceId) => ({ deviceId, mine, theirs: (await deviceWords(deviceId)).words })))
    })
  )
  // Account → Devices → Compare words. This computer itself, or anything that is no device id: false.
  ipcMain.handle(
    'seal:peer-compare',
    ownerOnly((deviceId: unknown) => {
      if (typeof deviceId !== 'string' || deviceId.toLowerCase() === accounts.account()?.deviceId.toLowerCase()) return false
      try {
        sealPins.compare(deviceId)
        return true
      } catch {
        return false
      }
    })
  )
  // Same pins, Later closes the question, Not the same refuses it on every lane and ends every way it is in.
  ipcMain.handle(
    'seal:peer-answer',
    ownerOnly((deviceId: unknown, answer: unknown) =>
      // NOT THE SAME also takes back the Magpie keys this Mac gave that desktop (magpie-remote/blocked.ts).
      afterPeerAnswer(
        deviceId,
        answer,
        answerPeer(deviceId, answer, {
          pins: sealPins,
          peers: sealPeers,
          terminus: sealTerminus,
          ...blockedDesktopHoldings,
          refuseMachine: (id) => refusedMachines.add(id)
        }),
        (id) => magpieRemote.blocked(id),
        () => magpieRemote.autoConnect('words compared')
      )
    )
  )
  ipcMain.handle(
    'watch:invite',
    ownerOnly((current: unknown) => inviteWatch(watchHost, typeof current === 'string' ? current : '', true))
  )
  // ⋯ → Phone app: a phone's join code for the QR, minted on this Mac (a provider's trip may open here).
  const invitePhone = (current: string, here: boolean) => mintPhoneInvite({ accounts, lock: ownerLock }, current, here)
  setPhoneInviter(invitePhone)
  ipcMain.handle(
    'phone:invite',
    ownerOnly((current: unknown) => invitePhone(typeof current === 'string' ? current : '', true))
  )
  // New device → A phone: the account's plain code, armed here as the phone's claim (phone-pairing.ts,
  // account-ipc.ts · mintPairInvite says why plain).
  const phonePairing = new PhonePairing()
  setPhonePairHost({ pairing: phonePairing, machine: () => accounts.account()?.deviceId ?? null })
  ipcMain.handle(
    'phone-pair:invite',
    ownerOnly(async (current: unknown) => {
      const invite = await mintPairInvite({ accounts, lock: ownerLock }, typeof current === 'string' ? current : '')
      if (invite.ok) phonePairing.arm(invite.code, invite.expiresAt)
      return invite
    })
  )
  // The phone that claimed the code shows six words; the dialog shows this Mac's (phone-pairing.ts).
  ipcMain.handle('phone-pair:waiting', ownerOnly(() => phonePairing.waiting()))
  ipcMain.handle(
    'phone-pair:answer',
    ownerOnly(async (deviceId: unknown, same: unknown) => {
      if (typeof deviceId !== 'string' || typeof same !== 'boolean') return { ok: false, reason: 'unknown' }
      if (!same) {
        phonePairing.refuse(deviceId)
        // Nothing is handed over. The device joined with the code is on the account now: say which, so the
        // owner can remove it in Devices (removing takes the password, which this dialog no longer holds).
        const profile = await accounts.profile().catch(() => null)
        const joined = profile?.ok ? (profile.value.devices.find((device) => device.id === deviceId) ?? null) : null
        return { ok: true, ...(joined && !joined.current ? { joined: joined.name } : {}) }
      }
      // The box first, held back; then the keep at the registry, which says no for any device but the phone
      // that joined with this Mac's code; only then is the box served. A phone is never kept with nothing to show.
      const handout = currentPairingHandout()
      const machine = accounts.account()?.deviceId ?? null
      const sealed = handout !== null && handout.via === 'console' && machine !== null && (await phonePairing.seal(deviceId, { url: handout.url, machine }))
      if (!sealed) {
        phonePairing.refuse(deviceId)
        await accounts.answerPhone(deviceId, 'remove').catch(() => undefined)
        return { ok: false, reason: 'unknown' }
      }
      const kept = await accounts.answerPhone(deviceId, 'keep').catch(() => ({ ok: false as const, reason: 'unknown' as const }))
      // Nothing to keep: a browser already signed in to this account claimed without joining (console-pair.ts),
      // so it is no phone waiting at the registry. The relay named it as a device of this account and the owner
      // saw its words: it gets the box, and goes on entering machines on its own sign-in, as before.
      // Only when the registry answered and said no: a keep that never arrived is no reason to hand anything over.
      const answered = !kept.ok && kept.reason !== 'offline' && kept.reason !== 'session-expired' && kept.reason !== 'rate_limited'
      const known = answered ? await signedInDeviceOfAccount(deviceId) : false
      if (!kept.ok && !known) {
        phonePairing.refuse(deviceId)
        return { ok: false, reason: kept.reason }
      }
      return { ok: phonePairing.publish(deviceId) }
    })
  )
  ipcMain.handle('phone-pair:clear', ownerOnly(() => phonePairing.clear()))
  // "Not the same", and the device that took the code joined the account: removed here, under the password,
  // as Devices removes one. Never this computer itself.
  ipcMain.handle(
    'phone-pair:remove',
    ownerOnly(async (deviceId: unknown, current: unknown) => {
      if (typeof deviceId !== 'string' || typeof current !== 'string' || current === '') return { ok: false, reason: 'password_required' }
      if (deviceId === accounts.account()?.deviceId) return { ok: false, reason: 'unknown' }
      return accounts.revokeDevice(deviceId, current)
    })
  )
  /** A phone or browser of this account, not revoked and not waiting to be kept: it signed in on its own. */
  async function signedInDeviceOfAccount(deviceId: string): Promise<boolean> {
    const profile = await accounts.profile().catch(() => null)
    if (!profile?.ok) return false
    return profile.value.devices.some((device) => device.id === deviceId && (device.kind === 'browser' || device.kind === 'phone'))
  }
  ipcMain.handle(
    'watch:forget',
    ownerOnly(() => watchPairing.unpair())
  )
  ipcMain.handle('turn:stop', (_e, terminalId: unknown) => (typeof terminalId === 'string' ? stopTurn(terminalId) : 'not_running'))
  ipcMain.handle('menu:answer', (_e, terminalId: string, body: unknown) => {
    const request = parseMenuRequest(body)
    return request ? answerMenu(terminalId, request) : { ok: false, reason: 'refused' }
  })
  const typeInto = createPacedInput((terminalId, typed) => {
    const data = isAgentTerminal(terminalId) ? blockAsPaste(typed) : typed
    // Keys for an offline agent wake it; they wait for it, then go in in order.
    if (waker.hold(terminalId, data)) return
    const verdict = ptys.get(terminalId)?.write(data)
    // A refused byte must be VISIBLE (Sol r8): silently vanishing keystrokes
    // during a delivery window or a contaminated box read as a broken app.
    // Announced through the ordinary event stream (toast layer + phone),
    // throttled per terminal so held-down keys make one toast, not fifty.
    if (verdict && verdict !== 'allow') {
      const last = inputRefusalAnnounced.get(terminalId) ?? 0
      if (Date.now() - last > 3000) {
        inputRefusalAnnounced.set(terminalId, Date.now())
        const node = store.node(terminalId)
        store.withOpContext({ actor: 'agent' }, () =>
          store.recordEvent(
            'terminal.input-refused',
            terminalId,
            node?.name ?? terminalId,
            turns.refusalReason(terminalId) ??
              'a dispatch is being delivered — input refused for a moment'
          )
        )
      }
    }
  })
  const ownerTypes = (terminalId: string, data: string): void => {
    paneInputs.noteWindowKey(terminalId, data)
    idleSleep.touch(terminalId, Date.now())
    typeInto(terminalId, data)
  }
  ipcMain.on('pty:input', (_e, terminalId: string, data: string) => ownerTypes(terminalId, data))
  setupLinesTyper = (terminalId, data) => {
    idleSleep.touch(terminalId, Date.now())
    typeInto(terminalId, data)
  }
  ipcMain.on('pty:resize', (_e, terminalId: string, cols: number, rows: number) => {
    ptys.get(terminalId)?.resize(cols, rows)
  })
  // One viewer per terminal, following the terminal across its panes (pty-viewers.ts).
  const viewers = new PtyViewers<PtySession>({
    session: (terminalId) => ptys.get(terminalId),
    onSpawn: (terminalId, listener) => ptys.onSpawn(terminalId, listener),
    acquire: (terminalId) => lazyTerminals.acquire(terminalId),
    ensure: (terminalId) => lazyTerminals.ensure(terminalId),
    release: (terminalId) => lazyTerminals.release(terminalId),
    subscribe: (terminalId) => sessionSync.subscribe(terminalId),
    unsubscribe: (terminalId) => sessionSync.unsubscribe(terminalId)
  })
  ipcMain.handle('pty:attach', (event, terminalId: string) => viewers.attach(terminalId, event.sender))
  // The popout detaches on close; without this the forwarder would keep
  // serializing every output chunk to a channel nobody listens on.
  // History for this window's live terminal (PtySession.seedFrame): sent down
  // ITS OWN data channel, so it lands in order with the deltas around it and
  // goes to no other viewer.
  ipcMain.handle('pty:seed', async (event, terminalId: string, nonce: string, lines: number) => {
    const session = ptys.get(terminalId)
    if (!session || typeof nonce !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(nonce)) return false
    const frame = await session.seedFrame(Number(lines) || 0, nonce)
    if (frame === null || event.sender.isDestroyed()) return false
    event.sender.send(`pty:data:${terminalId}`, frame)
    return true
  })
  ipcMain.on('pty:detach', (event, terminalId: string) => {
    // A stale/destroyed renderer must not release a replacement window's view.
    viewers.detach(terminalId, event.sender)
  })



  /**
   * Card thumbnail with the flag ON. There is no renderer webview to capture
   * any more, so the picture has to come from the headless page that actually
   * owns the tab — without it every browser card sits on the placeholder
   * forever. The DESKTOP loop's entry point only: a phone reaches the same
   * cache through /api/browser/:id/thumb, which no longer waits on this.
   */
  // A card's logins for the desktop's own web view of it, and back (native-card-cookies.ts). Owner only.
  const nativeCookieDeps: NativeCookieDeps = {
    live: (browserId) => browserManager.peek(browserId),
    vault: cardCookieVault,
    isCard: (browserId) => store.nodeAcrossWorkspaces(browserId)?.node.kind === 'browser' && streamsCard(browserId)
  }
  const viewLogins = new ViewLogins({
    actedAt: (card) => browserManager.peek(card)?.lastActAt ?? 0,
    viewLoaded: (card) => nativePages.isLoaded(card)
  })
  // The desktop's web view and the card's Chrome (what the console and agents see) share the owner's
  // sign-ins through the jar (signin-share.ts): a web view loads with what the jar adds, and what it
  // sets goes into the jar and on to the owner's other running cards.
  // The cards agents handed to the person, and the person handing one back (browser-handoff.ts).
  ipcMain.handle('browser:handoffs', ownerOnly(() => handedOver()))
  // The person's side of an artifact (artifact-desk.ts): a refusal is { error }, said in the view.
  const deskCall = <A extends unknown[]>(fn: (...args: A) => unknown) => ownerOnly(async (...args: A) => {
    try {
      return { ok: true, value: await fn(...args) }
    } catch (error) {
      if (error instanceof ArtifactError) return { ok: false, error: error.message }
      throw error
    }
  })
  const deskId = (value: unknown): string => (typeof value === 'string' ? value : '')
  ipcMain.handle('artifact:detail', deskCall((cardId: unknown) => artifactDesk.detail(deskId(cardId))))
  ipcMain.handle('artifact:comment', deskCall((cardId: unknown, input: unknown) =>
    artifactDesk.comment(deskId(cardId), input && typeof input === 'object' ? input as Record<string, unknown> : {})))
  ipcMain.handle('artifact:reply', deskCall((threadId: unknown, body: unknown) => artifactDesk.reply(deskId(threadId), body)))
  ipcMain.handle('artifact:resolve', deskCall((threadId: unknown, resolve: unknown) => artifactDesk.resolve(deskId(threadId), resolve === true)))
  ipcMain.handle('artifact:view', deskCall((cardId: unknown, version: unknown) => artifactDesk.view(deskId(cardId), version)))
  ipcMain.handle('artifact:ask-read', deskCall((cardId: unknown) => artifactDesk.askRead(deskId(cardId), 'desktop')))
  ipcMain.handle('browser:handback', ownerOnly((cardId: unknown, outcome: unknown) => ({
    ok: typeof cardId === 'string' && (outcome === 'done' || outcome === 'declined') && handBack(cardId, outcome, 'desktop')
  })))
  ipcMain.handle('browser:native-cookies', ownerOnly(async (browserId: unknown) => {
    const answer = await cookiesForNative(nativeCookieDeps, browserId)
    if (!('cookies' in answer) || typeof browserId !== 'string') return answer
    const own = viewLogins.forView(browserId, answer.cookies)
    return { cookies: own === null ? [] : [...own, ...signinShare.lacking(browserId, own)] }
  }))
  ipcMain.handle('browser:native-cookies-save', ownerOnly(async (browserId: unknown, cookies: unknown) => {
    const saved = await cookiesFromNative(nativeCookieDeps, browserId, cookies)
    if ('saved' in saved && saved.saved > 0 && typeof browserId === 'string' && Array.isArray(cookies)) {
      viewLogins.gave(browserId, cookies)
      if ((signinShare.give(browserId, cookies) ?? 0) > 0) void signinShare.reach(browserId).catch(() => 0)
    }
    return saved
  }))
  // The desktop web view's localStorage of the card's origin into the card's Chrome, the one agents drive
  // (12-20: Telegram signed in on the desktop card, on its sign-in page for the agents). Owner only.
  ipcMain.handle('browser:native-storage-save', ownerOnly(async (browserId: unknown, storage: unknown) => {
    if (typeof browserId !== 'string' || !nativeCookieDeps.isCard(browserId)) return { reason: 'not_a_card' }
    const wrote = await writeCardSignin(
      { ...cardSigninDeps, writeStorage: (cardId, given) => writeCardStorage(cardId, given, (before) => bringsMore(before, given)) },
      browserId, [], storage)
    // Not taken: said, so the app offers it again the next time the card leaves the screen.
    return 'stored' in wrote && wrote.stored === 0 ? { reason: 'not_taken' } : wrote
  }))
  // Which cards the desktop's web views hold, and what they answered an agent (native-page-driver.ts). Owner only.
  ipcMain.handle('browser:native-held', ownerOnly((cards: unknown) => nativePages.hold(cards)))
  ipcMain.handle('browser:native-result', ownerOnly((answer: unknown) => nativePages.answer(answer)))

  ipcMain.handle('browser:snapshot', async (event, browserId: unknown) => {
    if (typeof browserId !== 'string' || !streamsCard(browserId)) return null
    // The Mac looking at its own screen, in its own window: the one place that
    // picture needs no banner. It skips the cache that serves everyone else.
    if (showsThisMachine(browserId)) {
      const jpeg = ownerFrame(event) ? await browserManager.peek(browserId)?.snapshot().catch(() => null) : null
      return jpeg ? `data:image/jpeg;base64,${jpeg}` : null
    }
    await browserThumbs.refresh(browserId)
    return browserThumbs.dataUrl(browserId)
  })

}
