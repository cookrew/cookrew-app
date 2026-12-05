# Porting ledger

Every component of src/renderer/src (generated 2026-11-30; statuses edited by hand as parts land), and where it stands. `done`: drawn in native/ and checked (parity or flow test); `part`: its rest state only; `todo`: not yet; `-`: not reached from main.tsx or console-main.tsx (parity/oracle/reach.mjs), so not counted.
Lines: done 44549, partial 190, todo 0 of 44739.



## The room, owner's side (P7, 0.7.0)
Shared layer others call (committed first, not part of any one component's lines): `core/source/room.go`
(RoomChat/RoomInvites/RoomPage/RoomRows, ChatEventChanged), `app/p7_room_store.go` (the room held while
drawn, pushed or polled; `p7CardRoom`/`p7MemberRoom`/`roomLook`/`roomHeard`), `app/p7_room_words.go`
(the room's words, oracle 5000), `app/p7_room_timeline.go` (roomTimeline/roomRowsOf/prompt lines, oracle 8600),
`app/p7_rooms_devices.go` + `p7_member_room_place.go` (the devices stop's read and the open member's room).

- `room-chat/RoomShareSheet.tsx` [x]: the owner's sheet and the member's, in the ink sheet dressing (420, 12
  inside, 8 between, centred, scrolled at the window's end). Held: owner 3.18 / 3.5%, member 1.43 / 2.6%,
  invite-link row 4.38 / 5.3%. Body text is on P1's baseline rule (p1BodyLift on 12/16.8), not per-view lifts. The People row, the invite link (a minted one too: the field, COPY LINK in
  .cr-ws-dir-pick, "expires in 24 h", NEW LINK, REVOKE), the members with REMOVE, the can/cannot paragraph and
  the foot (a grid of auto 1fr: Leave, then Close, from the left) all land; the marks match to the glyph, and
  the sheet's 12px body is lifted 1 where MyGo sits a pixel lower than Chrome (measured).
- `room-chat/CardRoomTools.tsx` [x]: the card head's members and SHARE in the full view's tools row (the
  head's own row of coins — p7RoomAvatar: the 2px rim, amber, the initials on P1's baseline, the presence dot
  with Chrome's 1px ::after ring — five at most, then +n, then SHARE at .cr-look-corner 28 high), held at
  4.29 / 5.0%. Wired: SHARE on a machine's card in the devices stop, and in a guest the press reports
  {kind:'share'} over the bridge, whose window opens the sheet.

- `room-chat/RoomBrowserGrants.tsx` [x]: the sheet's browsers, held at 2.16 / 3.5%. Every card's title,
  address and presses land; the 1px the whole block sat high at the sheet's end was the foot's margin (1: the
  sheet's content now ends where Chrome's does, so a scroll to the end lands the same).
- `room-chat/RoomCollabPanel.tsx` [x]: held at 4.40 / 5.0% in the owner's sheet with no scroll, using the same
  window rectangle (393,431)–(787,744). The confirmation row and its following button move up one pixel;
  the warning list draws the renderer's disc markers in its 18px indent.

- `room-invite/InviteLinkRow.tsx` [x]: both states, in the sheet, 4.38 / 5.3%.
- `room-chat/RoomLines.tsx`: P4's lane (p4RoomLines and its reference are on mainline); its lines in a card's
  chat and the composer's route are theirs to land. `MemberCards` and the member's view are P6's.

## (root)

- [x] `AgentRow.tsx` (181)
- [x] `App.tsx` (1879)
- [x] `AttachButton.tsx` (34)
- [x] `AttachPanel.tsx` (260)
- [x] `BoardSearch.tsx` (188)
- [x] `BrowserLayer.tsx` (780)
- [x] `BrowserRow.tsx` (149)
- [x] `CableEdge.tsx` (38)
- [-] `CableHarness.tsx` (382)
- [x] `CardMenu.tsx` (419)
- [x] `CheckpointRowView.tsx` (108)
- [x] `CheckpointTimeline.tsx` (764)
- [x] `ConfirmClose.tsx` (167)
- [-] `CrLogoMark.tsx` (23)
- [x] `DirectoryManager.tsx` (296)
- [x] `Dock.tsx` (330)
  P4: [x]. dev's only change is the member room stepping the bar aside; natively the member's room covers the
  bar at ZIndex 46, and TestParityStops (the four stops, the bar in each) passes.
  P4 (dev 0.6.109): a member's room open steps the bar aside as another machine does. The renderer tells the dock
  (Dock.tsx · useMemberRoomOpen); natively the member's room draws a full-stage box at ZIndex 46 over it
  (p6_member_room.go), so nothing of the bar shows — the same result, drawn the other way.
- [x] `DoorMovedNotice.tsx` (111)
- [-] `EnrolSheet.tsx` (206)
- [x] `ErrorBoundary.tsx` (61)
- [x] `EventToast.tsx` (181)
- [-] `ExportToggle.tsx` (152)
- [x] `GateSheet.tsx` (411)
- [x] `GitChip.tsx` (70)
- [-] `GrantPanel.tsx` (485)
- [x] `Header.tsx` (152)
- [x] `HeaderMore.tsx` (273)
  Watch pairing opens New device when available and keeps the watch sheet otherwise. `TestP4MoreWatchParity` holds the new dialog at 1.62 / 255, 1.8% off.
  P4 (dev 0.6.109): ⋯ → Apple Watch… and the phone hint's Pair open New device on their tile where the desktop has
  it (p4_device_open.go · p4DesktopCreation = DesktopDeviceCreation's context: a desktop bridge ordering sandboxes;
  the console and a machine's page keep their own sheets). Route held (TestP4PairOpensNewDevice); the dialog against
  p4-morewatch.png logged 33.45 — its contents are dev's NewDeviceSheet/PairCodePane (P5): [x] once that lands.
- [x] `HeaderRoute.tsx` (205)
- [x] `ImportGate.tsx` (636)
- [x] `ImportServedSheet.tsx` (401)
- [x] `LanePane.tsx` (171)
- [x] `LaunchSettingsSheet.tsx` (367)
- [-] `LineagePanel.tsx` (189)
- [-] `LodOverlays.tsx` (159)
- [x] `MarkdownText.tsx` (181)
- [x] `MatchLine.tsx` (18)
- [x] `MetricsPanel.tsx` (299)
- [x] `MobileBrowserFrame.tsx` (1114)
- [x] `NoteRow.tsx` (72)
- [x] `PathBadge.tsx` (177)
- [-] `PaymentSettingsSheet.tsx` (152)
- [x] `ReauthAccountEntry.tsx` (149)
- [x] `ReauthOverlay.tsx` (212)
- [x] `RemoteKeyBar.tsx` (93)
- [x] `RosterPanel.tsx` (877)
- [-] `SaveRoleInline.tsx` (59)
- [x] `SealPeerWords.tsx` (148)
- [x] `SealedOnlyRow.tsx` (49)
- [-] `SelectionBar.tsx` (792)
- [-] `ServedTeamCard.tsx` (226)
- [-] `ShareOnSave.tsx` (380)
- [-] `SnapGuides.tsx` (40)
- [x] `StrayPanes.tsx` (89)
- [x] `TeamForkPicker.tsx` (456)
- [x] `TeamGraphThumb.tsx` (130)
- [x] `TeamSaveBar.tsx` (56)
- [x] `TeamTurnChooser.tsx` (139)
- [x] `TelemetryRow.tsx` (58)
- [x] `TerminalOverlay.tsx` (1602)
  P4: [x]. dev's changes are the room's rows (wired through chatBody/chatTurnRoom, p4_room_lines.go) and the
  empty conversation saying nothing when the room has lines before it; TestP2Parity (the full view's scenes)
  and TestChatParity (2.41) pass.
- [x] `TerminalSessionNotice.tsx` (97)
- [x] `TranscriptRow.tsx` (242)
  P4: [x]. The room's rows are held (RoomLines 3.71 above); the transcript around them is the record's own
  (TestChatParity 2.41 with the wiring in, TestTranscriptPagesBack for the rail and the pages).
  P4 (dev 0.6.109): wired — the prompt's tag and p7ShownRoomPrompt's words (chat bubble and log line alike), the
  room's lines after the turn (p4TranscriptRoomLines), the agent's line with its face. Pixel: p4-roomlines.png (the
  chat's own nesting, as MemberRoomView.tsx mounts it) 3.28 — the member lines, the agent's bubble and their tags on
  the renderer's pixels, every line lifted onto Chrome's baseline with p1BodyLift (13.5/19.575, 12/1.45 for a block's
  paragraphs) rather than by hand.
  P4 (dev 0.6.109): the room's lines drawn (p4_room_lines.go · RoomLines/RoomTag/RoomPrompt on P7's p7RoomAvatar):
  a member's words the prompt bubble with '@who' and their avatar, the agent's its own bubble. Logged, not held
  (14.79): P7's p7-room-lines.png mounts '.ctx-transcript.cr-room-view-chat' alone, where .ctx-block-prompt is the
  transcript's look ('❯ ', mono on the phos colour); in a card's chat the same class sits under '.lod-overlay
  .look-chat' and is the right-hand amber bubble drawn here — a reference of the chat's own wrapper is still to shoot.
  Wiring it into chatTurn/chatRows was reverted: inserting it took TestChatParity from 2.46 to 4.29 across the whole
  frame (guard on source.RoomPage and room==nil both checked; signature alone did not), the same shape as P9's
  element-ids-move-with-their-place — to be solved before the rows are wired.
- [x] `TranscriptView.tsx` (779)
  P4: [x]. The room's rows are held (RoomLines 3.71 above); the transcript around them is the record's own
  (TestChatParity 2.41 with the wiring in, TestTranscriptPagesBack for the rail and the pages).
  P4 (dev 0.6.109): roomBefore (the room's lines said before its first turn) is its own .ctx-block above the rows, and
  each row carries its p7RowRoom; an empty conversation says nothing when the room has lines before it
  (TerminalOverlay.tsx). TestChatParity 2.41 with the wiring in.
- [x] `TranslateButton.tsx` (138)
- [x] `UpdateRow.tsx` (92)
- [x] `VoiceBar.tsx` (202)
- [x] `WatchPairRow.tsx` (59)
- [x] `WatchPairSheet.tsx` (290)
- [x] `WatchSealWords.tsx` (100)
- [x] `WorkspaceCreateSheet.tsx` (204)
- [x] `WorkspaceEditSheet.tsx` (73)
- [x] `WorkspaceMapView.tsx` (45)
- [x] `WorkspaceRemoveSheet.tsx` (63)
- [x] `WorkspaceSwitcher.tsx` (34)
- [x] `WorkspaceWall.tsx` (605)
- [x] `WorkspaceWallHost.tsx` (278)
- [x] `console-main.tsx` (46)
  The page's entry: boot, who is signed in, the route, the skin. Boot and the round trip back are walked in
  TestConsoleFlow; the route is core/console's ParseRoute (oracles) and its view switch; the kept skin is
  TestConsoleWearsTheKeptSkin (p8_console_skin.go); /pair is a page of its own (Pairing, drawn by app/p5_console_pair_page.go)
  and /invite another (ConsoleInvite); a notification's landing is TestConsoleLanding; and every page it can land on is
  measured by TestP8Parity*/TestP5Console* above.
  P4 (dev 0.6.109): /pair is a page of its own and the console runtime does not boot there (main.go · Pairing,
  PairView); the code page is app/p5_console_pair_page.go (ConsolePairPage.tsx, [x] below).
- [x] `icons.tsx` (337)
- [x] `launch-section.tsx` (24)
- [x] `main.tsx` (99)

## account

- [x] `account/AccountPasswordCard.tsx` (112)
- [x] `account/AccountSheet.tsx` (506)
- [x] `account/AccountSurface.tsx` (338)
- [x] `account/AccountToasts.tsx` (70)
- [x] `account/Avatar.tsx` (55)
- [x] `account/BrowserPane.tsx` (26)
- [x] `account/DeleteAccountRow.tsx` (125)
- [x] `account/DevicePairing.tsx` (51)
- [x] `account/FactorRows.tsx` (144)
- [x] `account/FirstRunCard.tsx` (84)
- [x] `account/HandleCard.tsx` (124)
- [x] `account/JoinCard.tsx` (92)
- [x] `account/LinkRows.tsx` (394)
- [x] `account/LockScreen.tsx` (203)
- [x] `account/NewPasswordCard.tsx` (111)
- [x] `account/PairPhoneSheet.tsx` (142)
- [x] `account/ProfileSheet.tsx` (755)
- [x] `account/ProviderButtons.tsx` (110)
- [x] `account/QrCode.tsx` (46)
- [x] `account/RequestsTab.tsx` (217)
- [x] `account/ResumeLadder.tsx` (243)
- [x] `account/ResumeSession.tsx` (215)
- [x] `account/SeatsTab.tsx` (279)
- [x] `account/SecurityCard.tsx` (430)
- [x] `account/SheetPanes.tsx` (238)
- [x] `account/TotpSheet.tsx` (143)

## artifact

- [x] `artifact/ArtifactSheet.tsx` (246)
- [x] `artifact/FilesSheet.tsx` (162)

## console

- [x] `console/ConsoleDeviceCanvas.tsx` (38)
- [x] `console/ConsoleDevicesView.tsx` (231)
  P4 (dev 0.6.109): [x]. SelectedSandbox against p4-sandbox.png (console fixture scene 'sandbox', ?sandbox=<id>):
  0.31 / 0.3% at its notice's rect — 'main · @mira’s sandbox', the quiet ×; consoletest's registry answers
  /v2/me/rooms from console-scenes.json's rooms.
  P4 (dev 0.6.109): the address's shared sandbox — SelectedSandbox.tsx ported (p4_selected_sandbox.go): the account's
  rooms with a fresh token, the sandbox by device id, its sentence, × leaving; the notice under the gate and "No
  machines yet" held back while one is selected. Its parser is shared/rooms.ts · parseRoomViews, oracle p4-rooms.mjs
  1500 bodies, 0 differ, mutants caught. Pixel reference not yet shot (the console page's ?sandbox= scene).
- [x] `console/ConsoleMachine.tsx` (88)
- [x] `console/ConsolePushItem.tsx` (47)
- [x] `console/ConsoleShell.tsx` (106)
  The shell is what every console page stands in: the boot page, the top bar, the notice, the newer line. Its references
  are ref-p8.mjs's console scenes (shot on 0.6.109) and TestP8Parity* holds them — starting 0.60 (frame), signin 1.07,
  signin-line 1.33, gate 3.53 (frame) / 1.57 (bar), devices 1.84 / 1.52 (bar), notice 1.78 / 0.29 (the notice itself),
  entering 1.69, newer 1.91 / 3.98 (the line), menu 1.97 / 2.54 (the menu). The bar is the shell's own and is measured
  apart on every page that has one; the invite page is its own <main> (ConsoleInvite, [x] below).
  P4 (dev 0.6.109): the invite view is a page of its own, before and after signing in (core/console · ParseRoute's
  /invite, DecideView's invite view — oracles cover both); its token (fragment or /invite/<token>) is kept for the
  tab and taken off the address at boot (core/console/invite_token.go · console-invite-token.ts, oracle 3000 cases
  incl. tokens at and past the length and alphabet limits, bare /invite resuming a round trip). The Join page itself
  is drawn by app/console_invite.go (ConsoleInvite.tsx, [x] below): the flow, the sign-in that comes back, and the
  room's card.
- [x] `console/NewerBuild.tsx` (35)

## first-run

- [x] `first-run/AccessRows.tsx` (290)
- [x] `first-run/AccountNudge.tsx` (98)
- [x] `first-run/AccountWays.tsx` (148)
- [x] `first-run/FirstRunHints.tsx` (95)
  `TestP4PairOpensNewDevice` covers the new phone pairing entry, and `TestP5HintsParity` holds both hints within budget.
  P4 (dev 0.6.109): ⋯ → Apple Watch… and the phone hint's Pair open New device on their tile where the desktop has
  it (p4_device_open.go · p4DesktopCreation = DesktopDeviceCreation's context: a desktop bridge ordering sandboxes;
  the console and a machine's page keep their own sheets). Route held (TestP4PairOpensNewDevice); the dialog against
  p4-morewatch.png logged 33.45 — its contents are dev's NewDeviceSheet/PairCodePane (P5): [x] once that lands.
- [x] `first-run/FirstRunScreens.tsx` (99)
- [x] `first-run/FirstScreen.tsx` (131)
- [x] `first-run/FirstWait.tsx` (72)
- [x] `first-run/Preflight.tsx` (259)
- [x] `first-run/RemoteRows.tsx` (144)

## guest

- [x] `guest/GuestMachine.tsx` (71)

## new-thing

- [x] `new-thing/DesktopDeviceCreation.tsx` (88)
- [x] `new-thing/DeviceTiles.tsx` (74)
- [x] `new-thing/NewDeviceSheet.tsx` (73)
- [x] `new-thing/NewSheet.tsx` (73)
- [x] `new-thing/device-sources.tsx` (44)

## nodes

- [x] `nodes/AgentAvatar.tsx` (31)
- [-] `nodes/AgentSprite.tsx` (139)
- [x] `nodes/BrowserNode.tsx` (123)
- [-] `nodes/CallerAvatars.tsx` (170)
- [-] `nodes/CardClose.tsx` (23)
- [-] `nodes/CardPick.tsx` (49)
- [x] `nodes/CardTune.tsx` (95)
- [x] `nodes/DialTag.tsx` (50)
- [x] `nodes/ModelDial.tsx` (190)
- [-] `nodes/NodeHandles.tsx` (14)
- [-] `nodes/NoteNode.tsx` (203)
- [x] `nodes/OpenExternal.tsx` (82)
- [x] `nodes/RoleAvatar.tsx` (104)
- [x] `nodes/SecretSlot.tsx` (124)
- [x] `nodes/SecretVault.tsx` (292)
- [-] `nodes/TerminalNode.tsx` (275)
- [x] `nodes/TuneMenu.tsx` (98)
- [x] `nodes/TuneRail.tsx` (241)
- [x] `nodes/TurnPager.tsx` (214)
- [x] `nodes/TurnView.tsx` (100)

## pets

- [x] `pets/AgentPetCard.tsx` (24)
- [x] `pets/AgentPets.tsx` (136)
- [x] `pets/ItemPets.tsx` (249)
- [x] `pets/PetTroop.tsx` (753)

## pictures

- [x] `pictures/PictureStrip.tsx` (108)

## prompt

- [x] `prompt/FaceTip.tsx` (98)
- [x] `prompt/GlobalPrompt.tsx` (1158)
  P4: [x]. dev's change is the box's room hint (p4_room_hooks.go: the card's room, its error sentence or the
  room's hint, asked every frame so the box holds the room) — TestP4BoxHint and TestP2Parity pass.
- [x] `prompt/HarnessGlyph.tsx` (34)
- [x] `prompt/ItemRefChip.tsx` (20)
- [x] `prompt/NewAgentTune.tsx` (155)
- [x] `prompt/PromptExtras.tsx` (108)
- [x] `prompt/PromptFace.tsx` (227)
- [x] `prompt/SentToast.tsx` (65)
- [x] `prompt/WaitChoices.tsx` (208)
- [x] `prompt/WhoPicker.tsx` (263)

## routing

- [x] `routing/AccountCard.tsx` (63)
- [x] `routing/AgentsSheet.tsx` (147)
- [x] `routing/CloudModelsRow.tsx` (102)
- [x] `routing/DevicesGuide.tsx` (161)
- [x] `routing/MagpieSheet.tsx` (176)
- [x] `routing/MagpieSwitches.tsx` (201)
- [x] `routing/RoutingPanel.tsx` (173)
- [x] `routing/RoutingSections.tsx` (485)
- [x] `routing/SetupScreen.tsx` (193)
- [x] `routing/ShareDevices.tsx` (192)
- [x] `routing/SheetDevices.tsx` (199)

## sandbox-share

- [x] `sandbox-share/SandboxChangesPanel.tsx` (107)
- [x] `sandbox-share/SandboxShareSheet.tsx` (126)

## skins

- [x] `skins/SkinSheet.tsx` (87)

## stage

- [x] `stage/AgentArtifacts.tsx` (240)
- [x] `stage/DeckParts.tsx` (136)
- [x] `stage/ItemDeck.tsx` (127)
- [x] `stage/MonitorsPanel.tsx` (84)
- [x] `stage/SecretMaker.tsx` (90)
- [x] `stage/StageItemPane.tsx` (31)
- [x] `stage/StageTerminal.tsx` (90)
- [x] `stage/StageView.tsx` (453)
  The stage is the full view (its parts are [x] above: StageTerminal, StageItemPane, DeckParts, DeckPager, MonitorsPanel,
  SubagentSheet, CardRoomTools wired by P7). TestFullParity holds the frame — the header, the deck, the previews, the pager,
  the prompt and the dock — at 0.85/255 with the terminal's body masked, which is StageTerminal's own test (p6-stage-wait,
  4.5) since a live screen is not reproducible; the item stage is 1.08 (note) / 1.26 (browser) / 1.44 (chrome); and with
  nothing picked the card is .cr-stage-wait ("No agent here yet"), drawn and held by the same p6-stage-wait test.
- [x] `stage/SubagentSheet.tsx` (141)

## use

- [x] `use/RemoteHostBanner.tsx` (11)
- [x] `use/RemotePanel.tsx` (276)
- [x] `use/RemoteSwitch.tsx` (68)
- [x] `use/SourcePicker.tsx` (149)
- [x] `use/SourceSheet.tsx` (123)
- [x] `use/UnlockDialog.tsx` (46)
- [x] `use/UnlockGrantPrompt.tsx` (97)
- [x] `use/UnlockGrantSheet.tsx` (102)
- [x] `use/UnlockSheet.tsx` (360)
- [x] `use/UseOverlay.tsx` (317)

## zoom

- [x] `zoom/AgentCard.tsx` (185)
- [x] `zoom/AgentFace.tsx` (29)
- [x] `zoom/AgentFailure.tsx` (55)
- [x] `zoom/AgentLatest.tsx` (61)
- [x] `zoom/BarCards.tsx` (246)
- [x] `zoom/BarGroups.tsx` (498)
- [x] `zoom/BarRemote.tsx` (92)
- [x] `zoom/BarWaitCard.tsx` (69)
- [x] `zoom/CardBody.tsx` (87)
- [x] `zoom/DevicesAgents.tsx` (104)
- [x] `zoom/DevicesCanvas.tsx` (274)
- [x] `zoom/DevicesPickCard.tsx` (20)
- [x] `zoom/InkAvatar.tsx` (366)
- [x] `zoom/MachineFrame.tsx` (90)
- [x] `zoom/MachineGauges.tsx` (91)
- [x] `zoom/MachineGuestView.tsx` (138)
  The guest's SHARE report opens the host's RoomShareSheet, which closes with the visit (TestP4GuestShare).
  `p6-guest-share.png` exercises the renderer's report handler over the loaded iframe stand-in
  (`ref-p6b.mjs`, guest-share). `TestP7GuestShareParity` holds the frame at 1.58 / 1.5% and the sheet at
  3.68 / 3.7%. The room backdrop uses the wall's scrim and leaves the host's route bar undimmed.
- [x] `zoom/MachineTrustRow.tsx` (69)
- [x] `zoom/NameEdit.tsx` (268)
- [x] `zoom/RelayGaugeLine.tsx` (46)
- [x] `zoom/RemotePickCard.tsx` (265)
  P4: the waiting menu 7.12 → 4.91 (still [~]: mean 0.41 over; off 5.7% inside its 6%). Rings are paths now
  (p4_ring.go · p4Ring): a 1.5 CSS px line at the card's 1.4 keeps the fractions a snapped fill drops — the menu's ring
  lands on the renderer's pixels (515/874), each row's sits a shade under its box as Chrome draws it. The rows' text
  ink and gaps match to the pixel (ink weight within 1%); what is left is glyph antialiasing at 16.8px.
  P4: the waiting menu 4.91 → 3.23 / 4.1% (held). It was no font-size or whole-menu shift (a 0.25px grid search
  found 0/0 best); single lines sat a pixel high or low, each its own way. The card is a CSS scale(1.4): Chrome sets
  its text on the card's own pixels and scales them, so each wrapped label line (p4GridLines) and each mono key/hint
  (p4Snap) is snapped on that grid (p4Frame: the menu's top, L(1) a pixel) — on the window's grid it read 3.65, unsnapped 4.91.
  RemotePickCard [x]: card 1.88 / 1.74 / 2.77, Stop 4.25 / 4.37, menu 3.23.
- [x] `zoom/ShelfCard.tsx` (196)
- [x] `zoom/TurnRefused.tsx` (63)
- [x] `zoom/ViewTools.tsx` (89)
- [x] `zoom/WorkspaceTile.tsx` (301)
- [x] `zoom/WorkspaceTileCard.tsx` (14)
- [x] `zoom/WorkspaceTileShot.tsx` (15)
- [x] `zoom/ZoomParts.tsx` (186)
- [x] `zoom/ZoomView.tsx` (1314)
  P4: [x]. dev's changes are the devices stop's rooms (P6's shelf, SHARE and avatars, reached from view.go) and
  MemberRoomView (P6's view); TestParityStops and TestP6RoomsParity (p6-rooms-*.png) pass.
  P4 (dev 0.6.109): the devices stop's rooms — another account's sandbox shelf, a card's SHARE and avatars, the
  member's room as a view — are P6/P7's drawing reached through ZoomView: view.go calls p7RoomsShow / p6RoomShelf /
  p6MemberRoomView, held by P6 against p6-rooms-*.png.
- [x] `zoom/agents-group.tsx` (38)
- [x] `zoom/gauge-row.tsx` (51)
- [x] `zoom/page-parts.tsx` (96)
- [x] `zoom/quick-reply.tsx` (180)

## dev 0.6.109 merged 2026-12-02 (62 commits): new reachable components
- [x] `new-thing/PairCodePane.tsx` (206)
- [~] `replica/ReplicaFrame.tsx` (139)
- [x] `room-invite/InviteLinkRow.tsx` (124)
- [x] `room-chat/RoomLines.tsx` (69)
  P4 (dev 0.6.109): [x], 3.71 / 3.3% against p4-roomlines.png (ref-p4.mjs · roomlines, the nesting
  MemberRoomView.tsx mounts: .lod-overlay.cr-room-view-chat > .popout-main.look-chat.look-records >
  .ctx-transcript > .ctx-block). p4_room_lines.go: a member's words the prompt bubble with '@who' and a 16px
  avatar, the agent's its own (a 30 disc even with no face in view, .ctx-chat-agent's 92%). Two things it
  took: the block's content box is 4 in each side (520 of 528), and the bubble's markdown is the BODY face at
  13.5 (p4RoomWords) — Markdown's paragraphs are the serif, which fitted the words on one line.
- [x] `room-chat/RoomBrowserGrants.tsx` (88)
- [x] `room-chat/RoomCollabPanel.tsx` (92)
- [x] `room-chat/RoomShareSheet.tsx` (232)
- [x] `room-chat/MemberCards.tsx` (276)
- [x] `room-chat/sheet-portal.tsx` (11)
- [x] `room-chat/CardRoomTools.tsx` (69)
- [x] `room-chat/MemberRoomView.tsx` (203)
- [~] `room-chat/MachineRoomRow.tsx` (51)
- [x] `room-chat/MemberRoomsShelf.tsx` (26)
- [x] `room-chat/use-devices-rooms.tsx` (91)
- [x] `console/SelectedSandbox.tsx` (41)
- [x] `console/ConsoleInvite.tsx` (221)
- [x] `console/ConsolePairPage.tsx` (178)
  MobileBrowserFrame re-checked after dev 0.6.109 (a27a0629, LEAD_MOVES_THE_PICTURE = false: the picture moves only
  when a frame does): native never slid the picture with the finger. p6-frame / p6-phone-browser re-shot on the merged
  renderer are pixel-identical to the old ones (frame 0.17, phone-frame-sheet 1.81); TestP2PictureStillUnderAFinger
  holds a striped picture still through a pan while its touchmoves reach the page (a 4px-slide mutant fails it).
  Changed on dev and re-opened [~]: device-sources, NewDeviceSheet, DesktopDeviceCreation, HeaderMore, GlobalPrompt, Dock, MobileBrowserFrame, BrowserLayer, MachineGuestView, ZoomView, FirstRunHints, TranscriptRow, TranscriptView, TerminalOverlay, StageView, ConsoleDevicesView, ConsoleShell, console-main.
  FixedLineHeight is not rounded to whole pixels (P1, 15:40): asked and measured — a paragraph at 12/16.8 wrapped
  over ten lines advances 16.8 a line in MyGo exactly as in Chrome: Go 43 60 77 94 110 127 144 161 178 194, Chrome
  43 60 77 93 110 127 144 161 177 194 — the last line on the same row, total 151 either way; the only difference is
  which line absorbs the 0.8 (Go the 5th and 10th, Chrome the 4th and 9th), so at most 1px mid-paragraph and it comes
  back. Rounding it to 17 measures worse: 44 61 78 95 112 129 146 163 180 197, three low by the tenth line. So MyGo
  must keep 16.8. A block that needs a pixel more than its text (a panel whose box sits high in a sheet) wants it on
  the box — P7's Margin 9 on the collab panel is such a block offset, not a missing line. Pinned by
  parity/oracle/p1-lines.mjs + TestP1LinesProbe (P1_LINES=1), which fails if the row list drifts.
Hand lifts → p1TextLift (P1, on 68f9a357): the sweep of the ~30 hand lifts, one surface at a time, each
  checked against its own parity numbers. The rule covers five of them — 12px Inter (and one 11.5px label) whose
  line heights the table puts one row low — and each is pixel-identical after the change, as the rule says:
  reauth 3.06, wsremove 4.41, member room 1.92/1.53/2.29, the new-sheet's .cr-ws-say, the bar card's who 3.70→3.71.
  The others are not this rule and keep their lift: mono/pixel labels (MyGo's mono is low at its own metrics),
  1px rules and layout margins, serif paragraphs (Iowan) and the system-font overlays (rpFace). No component enters
  budget from this batch — they were already inside it, which is the point: the pixel each view had paid by hand is
  now a rule, and the ones that were wrong (line heights 15/17/19, where the lift is 0) can be seen as wrong.
  RoomCollabPanel and RoomBrowserGrants do not move with it, measured: the rule alone takes collab 16.12 → 17.31
  (its own box lift already answers for the paragraphs; hairline at 142 in both, first ink Go 158 / ref 156), box −2
  takes collab to 5.21 and box −1 plus the rule to 6.14; grants 6.11 → 6.06 with the rule, 2.37 with the whole panel
  one up. Theirs is the box's position (and the scroll the reference used: p7RoomScroll.Y = 289), not the baseline.
  MachineRoomRow's band is best at no shift at all (8.62; 10.39 at −1), so it is not this bug either.
Body text's baseline (P1, on 596c4d98): *why* 12px Inter sits 1px low in MyGo, and the one fix.
  The glyphs are identical — put both at the same baseline and their ink differs by 0.002px
  (app/p1-canvasprobe oracle, see parity/oracle/p1-baseline.mjs). What differs is the row the baseline lands on:
  Chrome rounds Inter's metrics to whole pixels first (12px: 12/3; 13px 13/3; 24px 23/6) and floors the
  half-leading, floor((lh−A−D)/2)+A; MyGo centres Core Text's fractional 11.625/2.895 and paints the line at
  ceil((lh−A−D)/2+A). At most line heights those two rows are 1 apart: 12px is 1 low at lh 14/16/16.8/17.6/18/20/24
  and equal at 15/17/19 (10-line table, ink centroids). A 1px shift is exactly two-thirds of RoomCollabPanel's
  16.12 (16.12 → 5.21 shifted), and every view had answered it by hand: 12 files, ~72 lifts.
  Fix: app/p1_text_baseline.go — p1TextLift(size, lh) (whole pixels: 0 at 12/15 and 12/17, −1 at 12/16, 12/16.8,
  12/18, 12/20 …), p1BodyLift(e, size, lh) to wrap any Text, p1Body(...) for a paragraph. Adopt per view with the
  hand lift removed; a Translate moves a Text by exactly what it is given (measured to 0.001px).
  Oracle: parity/oracle/p1-baseline.mjs shoots Chrome's rows for parity/p1-baseline-cases.json (20 cases, 7 sizes,
  two columns so none fall off the page); p1_baseline_oracle_test.go scans that picture beside MyGo's, row by row
  — 20/20 on Chrome's row within 0.15px; 13 of the 20 fail with the lift forced to 0.
  Not adopted yet (coordinator: report first): touches every 12px Inter paragraph. RoomCollabPanel also has a
  second cause beyond the pixel (its box's −1 lift and the hairline rows).
Reference refresh (P1, on 82ae928f): every ref reshot from the merged renderer with parity/ref-p1-d.mjs
(ref-serve 5401 + Chrome 9341 with --host-resolver-rules=MAP notes.example 127.0.0.1:5398 and the demo's
pages server on 5398; skin-*.png by oracle/skin-ground.mjs). P1's own scenes moved under 0.12; the whole-frame
tests (stops/full/chat/items/shell/skins) are all within budget. Drift left for their lines: p2-* full-view
bodies (attach 6.79, clip 7.20, drop 9.50, log 6.00 — served body 10.08, empty words 10.83, clip note 21.00),
p4-board's boxes, P8's ParityClouds.

Changed on dev and re-opened [~]: device-sources, NewDeviceSheet, DesktopDeviceCreation, HeaderMore, GlobalPrompt, Dock, MobileBrowserFrame, BrowserLayer, MachineGuestView, ZoomView, FirstRunHints, TranscriptRow, TranscriptView, TerminalOverlay, StageView, ConsoleDevicesView, ConsoleShell, console-main.


## P2 prototype: the page replica over the console's canvas (feat/p2-replica-stage, 2026-12-02)
- `replica/ReplicaFrame.tsx` is [~] and BLOCKED. What the console cannot do, stated once:
  1. **No web view.** MyGo's browsers (GOOS=js) have none (docs/ui/web-view.md: "Browsers have no web views"),
     so the copy cannot sit inside the canvas the way a webview-backed <iframe> does in the renderer. The only
     place for it is a DOM element the app positions over the canvas — the prototype below.
  2. **Nothing painted over it.** MyGo's canvas is one surface: a menu, sheet, tooltip or toast that the
     renderer paints above the copy in CSS has no way to paint above a DOM stage, so the stage must be hidden
     or clipped while any of them is open (the card's ⋯ menu, the prompt's pickers, the room sheet, toasts).
  3. **No layout or parity for it.** The stage is a page element in window coordinates: it has to be moved
     every frame the camera tweens, a card's rounded corner cannot clip it the way the canvas clips its own
     drawing, and Go's parity tests cannot see it at all — only a browser check can (parity/p2-replica-check.mjs).
  Transport, separately: the copy's line must leave sealed through cookrew.dev's relay (replica-line.ts ·
  replicaLineAllowed). The console's relay does seal its requests (core/console/relay.go), but the prototype
  cannot tell from inside the bridge that a given socket went sealed, so it opens the line only for a page
  served from this machine and refuses elsewhere — a real console keeps the picture.
  A desktop or a phone would show the copy in a real web view (ui.WebView) instead; that seam is not built.
  Ported and checked: the prototype below (drawing AND the finger, by fixture). Not ported: the line to a Mac.
  Decision (P2, 2026-12-02, owner to confirm): NOT the default path — the three costs above are structural,
  and the picture path is in budget. It stays behind `?replicaStage=1` (off: no stage, no bundle) so it can be
  tried against a real Mac; turning it on by default needs 1 and 2 answered, which is a product call.
- The DOM stage's cost, which is why this is not the default path:
  · MyGo paints nothing over a DOM element, so a menu, sheet, tooltip or toast that must sit above the card's
    page has to hide or clip the stage while it is open (the renderer paints them above the copy in CSS);
  · the stage is a page element in window coordinates, so it must be moved every frame while the camera
    tweens, and a card's rounded corner cannot clip it the way the canvas clips its own drawing;
  · Go's parity tests cannot see it: only a browser check (parity/p2-replica-check.mjs) can.
- The proof, rerun by `node parity/p2-replica-check.mjs` (preview.mjs is the fake Mac): the stage sits on the
  card's box (14,125 1152×482), rrweb rebuilds the recorded page in its own frame, the finger's
  pointerdown/mousedown/click land on the page's own button, and the copy answers with rintent (focus, tap).
- Off by default: with `?replicaStage=1` absent, no stage and no bundle; the canvas draws the picture as before.
- Go: app/p2_replica.go (state, boot link, fixture flag), p2_replica_js.go (the stage div, the bundle, the
  feed, the line), p2_replica_desktop.go (nothing off the console); core/source/p2_replica.go (the copy's
  socket through the cast's bridge, loopback only). JS: replica/stage.ts runs replica-run.ts, bundled into
  app/p2_replica_stage.js; replica/record.ts made ref-fixture/p2-replica.json; ?replicaFixture=1 feeds it.

## Notes

- The zoom's motion (M15): `zoom-path.ts` and `zoom-camera.ts`'s cameras are in app/zoom/m15_path.go,
  m15_frame.go and m15_motion.go, asked of the TS by parity/oracle/motion.mjs (path, the tick's integrator,
  and `paint()` on a desk through stand-in elements; 3000 path cases, 400 runs of 20–120 frames, 2500 frames
  of the scene); the stylesheet's motion (ink-blink/ink-lap/ink-watch, zv-halo, zv-shelf-card-in, the wall's
  300 ms bezier and 240 ms fade) is in m15_ease.go/m15_css.go, and parity/oracle/motion-css.mjs has Chrome
  play the rules read out of zoom.css and workspace-wall.css. The stops are no longer cuts: app/m15_tween.go
  walks the renderer's path (an exponential approach, 90 ms a step, or a cut across the two paths with a
  220 ms fade), drawing the stop's page where that camera puts it — the workspaces and the machines into the
  crew, and each face out of the open workspace's fan into its row — with the page beneath still drawn
  (the machine and its tiles under the gathering crew, every machine under the dive into one). A face moves in app/m15_face.go (a
  working agent's ensō laps, a waiting one's ring and glyph blink; the store's own 25-a-second clock,
  never the draw's, or a still window would redraw itself for ever), and the wall's row eases between
  picks on the stylesheet's bezier and pans while the finger is down (the pointer mapped to the wall's
  own x, wallXOf, since a screen's own box turns with the row). The page is moved by its camera, never
  by a transform: MyGo hit-tests layout rectangles, so a transformed page would take every press where
  the page is not. Not drawn: the wash's own camera (`paint` · the wash), the crew → artifacts seam (a
  fade, not a snapshot of the old view), the thumbnails' grid on the artifacts page, full-poses.ts (the
  way into a full view), and the card's own arrival (zoom.css · zv-shelf-card-in, pinned by the CSS
  oracle but not applied: a fade from 0 fails the card's pixel budget, and a transform would miss its
  presses; the card-stop camera, which is the zoom's own "open the card", is there).
- The full view (StageView, the deck) is drawn with its terminal: libghostty-vt on the desktop, the cell grid
  of app/term_grid.go in the browser (MyGo's terminal does not run on js/wasm). Its chat and log looks read the
  transcript (stream:* / /stream*); older turns past the newest 30 do not page in yet, and the checkpoint rail,
  translations, pictures in prompts and pins are not drawn.
- The prompt (M09; app/prompt_*.go): who the words go to (the full view's agent or an item's latest user, never the crew's shelf card;
  a pick or × lasting until the zoom's next deliberate move, as prompt-target.ts), the chip and its who-picker (Send to…
  filter, ↑ ↓ ⏎ Esc; needs you / recent or used it / new agent), × and Backspace let go, the new agent made from the
  words (terminal:create with nameFromPrompt, the harness picked, the tune chip's model · effort, the box following the
  made agent), "@Name the rest" to another agent, "#Name" and a teammate's "@Name" said as `cookrew note/browser/ask`,
  the item nobody used riding as a #ref chip. The menu a waiting agent shows stands over the box (WaitChoices: face,
  NEEDS YOU, steps, brief, review, rows with their keys, the footer); a tap, a row's key typed into the empty box or Esc
  answers it through menu:answer (/api/terminal/:id/menu), the row fills, and a refusal says why. The tools behind ^
  (open by themselves while the agent waits): 📎 (the native dialog; files as escaped paths, pictures kept at the
  draft's end with a × chip each), 🔊 spoken replies (speak:available / speak:audio chunk by chunk, played by MyGo's
  audio, AAC in MP4 or WAV), Esc ← ↓ ↑ → (the menu's road while one stands), paste (a bracketed paste of the clipboard's
  text; a picture is saved through attach:save into the draft; ⌘V of a picture in the box does the same), the mic (the
  Mac's ear: listen:start/stop and listen:event, the partial words shown, the final ones into the draft they were for),
  Send and the sent toast. Folded, the box is the face at the bar's end (→ an agent, ＋ a new one, a dot for waiting
  words, a hover tip); in a browser's or a note's full view it stands in the corner; Esc folds it. The pure parts equal
  the TS on ~11k random cases with İ, Σ, CJK and emoji (parity/oracle/prompt.mjs: who-keys, item-user, wait-choice,
  wait-answer, WaitChoices' words, send-plan, prompt-words, extras-pref, SentToast, face-tip, launch-pref,
  NewAgentTune, launch-tune, new-agent-pick, speakable, dictation, attach, draft-pictures, clipboard-image,
  artifact-refs, mentionTarget, pendingName + suggestionsFor). "@…" and "#…" offer the names they could become
  while the box has the focus (prompt_suggest.go): six at most over the words, ↑ ↓, ⏎ or Tab takes one, Esc puts the
  list away until the words change, a tap takes one and the box keeps the focus (KeepFocus). Not yet: the folded face's and the box's flights (face-flip, fold-flight), drops on the
  box or the face, Enter opening a folded box, a press outside folding it, ⌘-hold to talk, the browser's and the phone's
  ears (the console shows no mic), a spoken sentence to Sous, the browser's voice when the Mac's is missing (it says so),
  the console's 📎 (no picker on js), wiring a #ref to the agent (connectNodes), the first
  screen's box (first-run keeps its own), the harness and tune picks surviving a restart, ＋ menu's OPEN NOW rows, the
  folded face's custom tip styling (the theme's tooltip draws it). Not pixel-compared yet: no reference capture of the
  open picker or the folded face; the wait box is drawn to wait-choices.css's numbers and sits in item-note's
  reference (3.43 / 255 with the frame's mask).
- Workspaces: create (with templates and the folder check), the wall (keys, snapshots, the live map), rename and icon,
  directories and brief and each terminal's cwd, on both ends. Not yet: remove, sandbox share, history, the wall's 3D
  tilt and swipe, and More's other items.
- GlobalPrompt: its words and the terminal keys work; attach, speak, paste, more tools and dictate are drawn only.
- The integration's entries (M16 into main): nothing of M06's or M12's waits in More. Remote desktop is the view
  toolbar's last button and the full view's tools' (ViewTools.tsx · RemoteDeskButton, only where the surface has the
  picker); "Window or screen" is the new-agent picker's OPEN NOW row (WhoPicker.tsx · OpenNowRows, the Dock's
  acts.onSource) — its shell and role rows wait on make-card.ts; the board's SELECT / DONE ticks rows and puts N SELECTED,
  SAVE TEAM and FORK TEAM at its foot (RosterPanel.tsx, the popover: no COPY/CUT there, as in the renderer; another
  workspace's agent is refused in its words); the import sheet opens through import-request.ts (Store.RequestImport),
  asked by the Seats tab's OPEN on a held seat — the Dock's "+ IMPORT A TEAM" sits in a row the renderer only draws
  with TERMINAL armed, which the retired canvas never is, and the cookrew://import link itself is not wired to the
  native app yet; Files stays on the artifact's page beside OPEN HERE. The remote switch row is one row again: M16's
  drawing on remoteAccess, M06's flip (stays open, says the new position, reads again on a refusal). Oracle
  parity/oracle/entries.mjs evaluates the renderer's own expressions (open-now filter, the refusal), 6k cases.
- The shell (M16): the ⋯ menu in HeaderMore's order — the working count, the open agent's rows, Connection (a device
  elsewhere), Routing, Activity…, Workspaces…, Sounds, Notifications, Skin (the sheet is the skins card's, so the row
  only closes the menu), Agent light, the remote switch, the update rows (download / downloading / restart), usage
  data, sealed only, Launch settings, Refresh — each drawn only where the source has the call (update:status and set
  and restart, telemetry:*, notify:*, seal:*, serving:*, terminals:session, event:new, shell:openExternal). The event
  toasts (grouped in two seconds, "in <workspace>", five at most, five seconds), the moved door (take back, leave it,
  and the sentence when it does not come back), the old-login card (LATER kept per server, in the app's own prefs
  file), and the crash panel behind a guard at the window's root (a panic is recorded to the log and the next frame
  draws the panel; Reload is the app's own reset). The wall: the renderer's tier, MRU order and opening pick
  (the previous workspace), 34° turns in real perspective, the label under the picked screen, the sheen, the shade,
  the reflection at one step, the age stamp, the NEW screen, the actions strip and the HUD; Enter squares the screen
  up (140 ms) and carries it onto the stage (300 ms, flipOnto) while the workspace mounts under it, then fades. A
  swipe pans the row; on MyGo the pointer's x is local to the turned screen, so the pan lands when the finger does
  (the browser pans live). Pixel parity against the renderer on the reference fixture: the ⋯ menu 3.99/255 over its
  own part, the wall 2.90/255 (parity/ref-shell.mjs → parity/ref/d-more.png, d-wall.png). shell.mjs is the oracle for
  event-log.ts (57 event types embedded from it), update-check.ts, the three row components (rendered to static
  markup), door-ownership.ts, HeaderRoute's deviceLabel, TerminalSessionNotice's sentence, workspace-wall-store.ts
  and the skin/light/switch names: 20,123 random cases, none differ. Not yet: the Watch pairing rows (their sheet is
  not ported), the skin sheet, the phone's fullscreen row, the sealed-only confirmation, the labels' 3D pose mid-flip,
  and the wall's live pan while the finger moves.
- Workspaces: create (with templates and the folder check), the wall (keys, snapshots, the live map, the 3D tilt and
  the swipe), rename and icon, directories and brief and each terminal's cwd, on both ends. Not yet: remove, sandbox
  share, history.
- Artifacts in full: a note (read, double-click to edit, Esc saves through node:update) and a page, the pager, the ×.
  The page (BrowserLayer · BrowserHost, AttachPanel · BrowserSlot): the title row (title over host; a click makes it the
  address field, resolved as address-bar.ts does), the tabs pill and strip (pick, close), New tab, Full screen over the
  whole window (Esc leaves it first), Minimize; each edit is the card's node:update. The live cast: on the desktop over
  the owner link's relayed ports; on the console over the relay's socket bridge (core/source/bridge_line.go:
  /api/socket-bridge event stream down, numbered POSTs up, paint receipts as `a`, resumed from the last numbered message
  after a drop, stale aimed input blanked; bridge-outbox.ts equal to the TS on 2400 cases; checked against a fake Mac and
  a real isolated cookrewd, which has no browser engine, so no real frame crosses it in tests). Input is in frame pixels
  (viewToFramePoint) and releases cross a hold (streamInputAllowed). Fingers reach the page as touches (tap, swipe, two
  fingers; updateTouchGesture equal to the TS on 1500 cases); a finger's own scroll and fling are not sent again. Not yet:
  the agent's waiting card over the page, the popup-tab opener (onBrowserOpenTab), the phone's keyboard raise,
  press-and-hold selection, copy/paste, pinch-zoom of the picture, the key bar, H.264, the mobile viewport offer, and
  AttachTabs (a terminal's side tabs, in TerminalOverlay).
- Board (Roster): a browser's row is BrowserRow — chips, still, showing page; searched, its sites with the words marked
  (site-lines.ts equal to the TS on 1200 cases). nodes/BrowserNode is drawn as a part (browserNode: chrome with OpenExternal
  and CardClose, still, foot, mini; P4 parity 2.88); the canvas that holds cards, its resizer, handles and pick are not
  ported (the canvas is retired). P4: zoom/RemotePickCard is drawn as AgentCardPlate (state face and word,
  the now line or the words in full, up to three pages with coins, Stop as .zv-pick-stop, the menu from the wait
  rows at the card's scale) and stood by shelfCardSpot with what hangs under it measured: card 1.96 / 1.84,
  Stop 4.25; still [~]: the menu's wrapped lines sit a pixel low on their second line (7.12 over the menu; the question is set line by line). P4: a roster row wears AgentAvatar and TurnView (parity ≤3.6); SecretSlot is drawn as P4: zoom/BarCards · BarAgentCard (and zoom/CardBody) against
  p4-baragent.png at 4.07: the bar's card stands by barCardSpot with the remove mark's overhang and over the box
  its agent opens (GlobalPrompt.tsx · viewed: the bar's agent), the controls risen over the box as the renderer's;
  the plate's words 4 lines at 16 over its pages (64; 132 with none), cut with the fade and more; the pages in
  attachmentIndex's order, an opaque host read as new URL reads it (screen://main → main). P4: zoom/BarWaitCard against p4-barwait.png at 2.63: the
  pet card's frame at 1 (340, as tall as it reads, measured, hair-ringed), its head (36 face, the name, NEEDS YOU,
  the ×), the question, the rows in their small form (waitRowLook · small), the foot apart; one look for the bar and
  a pet (waitCardLook). P4: zoom/BarCards · BarAwayCard against p4-baraway.png at 4.26:
  .zv-away-card 280 at 12/14, 8 apart, measured and stood by barCardSpot; the 32 face, Inter 16/700 over "in <ws>",
  `${word} · ${lineOf}` at 13/1.4 (three lines), the inked way there. With BarAgentCard 4.07, BarWaitCard 2.63 and
  BarItemCard 3.83/1.04, BarCards [x]. P4: zoom/TurnRefused against p4-cardrefused.png at 3.76
  (Checker's reply the service's 400, the crew's card at the agents stop): the sentence, What it said folded; and
  the agent reads failed, not done, wherever the crew draws its state (statusOf · agent-rows.ts · phaseOf). P4: zoom/AgentFailure against p4-cardfailure.png at 3.74
  (Checker failed by the registry — failure and active false — its folder untrusted): the word could not start
  (failureWord) in .zv-st's soft ink (stateColor follows zoom.css: soft by default, ink working, seal done, red
  waiting), why / Trust this folder / fix / last lines flush at the latest's 16, cut with more; wrapped lines stand
  at round(i·lh) as Chrome's do (p4Lines); the send ➜ falls back in both and is set where Chrome's lands. P4: zoom/page-parts · Page against p4-cardpages.png at 3.02
  (Planner's card at the agents stop, a note's sheet among its pages: its first line, or empty note; its lines at
  their CSS boxes); the browser's page is held in every plate above. Still [~]: Counts in the crew's head (the
  .zv-tot spacing now: 10 from its hairline, 8 between, 3 to a number, a zero left out) is 10.70 at its own 63×19,
  ten more than a shape: the theme's page/note icons are drawn smaller and a rule short, so Counts now uses
  page-parts.tsx's own PAGE_GLYPH (p4_page_glyph.go) and NOTE_GLYPH, the 0.06em track and a zero left out; 10.70 → 8.22,
  the numbers a pixel up (p4CntNumLift). P6 took it to [x] (below: Counts in the crew's head, held at three scales). The crew's hover fold (zoom-frame.ts: the hovered
  face raised ×1.19, its tied faces carried out on the fold, the others a step back, the fold's faces in the paper's
  light) and ⋯ → Agent light's light at rest (every agent its own peak, or one terrain) are drawn natively since
  12-04 (crew_light.go, zoom/fold.go; zoom/fold_oracle_test.go asks paint for 1200 hovered and lit crews; before,
  the row only changed its word). A card open on the crew is the card stop: the fold gives way there. The references
  press the face without a pointer. P4: zoom/DevicesPickCard against p4-remotesmall.png (1000×440): another
  machine's card at the card stop's scale for the stage it floats over (cardStopScale: 1.1211 there, 1.4 on a desk
  with room, at most 1.5 on a phone) — card 2.77 standing at the renderer's (446, 119) 291.5 wide, Stop 4.37.
  a part (p4SecretSlot, empty 4.03 / sealed 3.99), since the renderer mounts it only inside the retired canvas card.
- First run: the computer's check (rows, fixes typed into the Setup card and watched to their end, its pane, Continue /
  Skip), the first task (folder, examples, the first agent made patient and orchestrating, named as nameFromPrompt does:
  equal to the TS on 1500 prompts), the wait, Look around first. Not yet: the check's account, endpoint, devices and
  remote-control rows (AccountWays, AccessRows, DevicesGuide, RemoteRows) and the hints after the first turn (FirstRunHints).
- Routing panel (More → Routing): status, harness ticks with their install/sign-in lines, Add (subscription, local,
  groups), account quotas, default model and shared MCP, catalogue, live routes, risks, the Setup terminal. route-view.ts
  and quota-view.ts equal to the TS on 800 random states. M04: Add's API key and Another computer's Magpie (Magpie's
  page in its browser card, M05's magpie-web:open + cast), Cookrew Cloud's row where the guide is not drawn, Share with
  my devices (route:share-*: make a key, shown once, Done, revoke, pending keys), the sign-in link (read from the line's
  last printed line; the TS reads the pane's tail). Not yet: the Magpie sheet's Reload.
- Launch settings (More → Launch settings): host, workspaces, pages, Advanced registry and Use defaults, pinned notes,
  Discard/Save (launch-settings:status/save), the Magpie switches (sheet variant) and the account's devices with Use its
  Magpie / Stop using. Not yet: the New device sheet (shown disabled).
  and quota-view.ts equal to the TS on 800 random states. Not yet: AgentsSheet, the Magpie sheet, API-key/remote items
  (they open Magpie's own page), ShareDevices, the sign-in link while an OAuth line runs.
- Agent card controls (M10): the one tune button in the prompt (`model · effort ▾`, terminal:tuning / terminal:tune
  with the 0.4/1.2/3 s acknowledgment chase; terminal:route / terminal:route-set and card-route pushes), its rail as menu
  rows (MDL/EFF/RTE; the one model list with sections, search over 12 rows, the fold and "N more models…"), DialTag on
  roster rows (tuning:list + terminal:tuning pushes), RoleAvatar (roleGrid equal to the TS), rename in place on the crew,
  the open card and the full view's head (node:rename; the field opens on a double-click, a press waits out 300 ms) and
  ⋯ → Rename / Role, fork, lane…, the card menu on a right-click or a long press (RENAME, SAVE ROLE and FORK from a
  checkpoint, WORKDIR with the desktop's Browse…, LANE opens the lane pane), the vault in a secret note (secret:list,
  secret:put, + add secret writes the slot line through node:update; the words edit without the slot lines), and the
  checkpoint pager. agent-tuning, model-pick, the route dial's lines and tuneSummary are equal to the TS on 2000 random
  states; names, the rename reducer, roleGrid, the secret-slot grammar, vaultAdd, sealedWhen and the card's affordances on
  1500 (parity/oracle/tuning.mjs, cards.mjs). The CrIcon set the controls draw comes from icons.tsx itself
  (parity/oracle/cr-icons.mjs → app/cr-icons.json). Not pixel-compared yet (no reference capture of an open tune panel,
  card menu or vault). The pager, TurnView's block, SecretSlot's block and CableEdge have no live host: the canvas that
  drew them (TerminalNode, NoteNode, ReactFlow) is unmounted in the renderer too; the roster's rows keep M11's own turn
  line. A seal on an isolated cookrewd is refused ("the keychain is not available"): the vault says that sentence.
- Security (M02): Profile → SECURITY and the sheet shown once after an account is created here (SecurityCard: the
  factor rows with every passkey by name, REMOVE with the password a removal costs, recovery codes with the 5 s primary,
  COPY / SAVE AS FILE, the lock delay and LOCK NOW; account:factors, totpEnrol/Confirm/Remove, passkeyBrowser,
  passkeyRemove, recoveryCodes, saveRecoveryCodes, codesSaved, setLock, lock), TotpSheet (main's QR rows, the secret as
  text, digits-only code), NewPasswordCard (the must-change banner), AccountPasswordCard (lockWaits set-password, LATER),
  LockScreen over everything (unlock, Touch ID when on, the passcode's recovery-code rescue, who is waiting via
  account:approvals, unlocking onto REQUESTS), ResumeSession's password rung and providers with ResumeLadder (totp /
  recovery / ask my other device + resumeWait; also on the sign-in sheet's second_factor), ReauthOverlay and
  ReauthAccountEntry behind a reauthDoor. The words and rules are equal to the TS on 60k random cases with İ, CJK, emoji,
  NBSP and half UTF-8 sequences (parity/oracle/security.mjs); tokenFromInput reuses url_whatwg.go with userinfo and
  non-special authorities allowed (pairingURL). Flows walked in Tester against fixtures. Not pixel-compared. No passkey
  is made in-app (no WebAuthn in MyGo: the renderer's no-platform-authenticator branch, the page or the browser row).
  LinkRows (provider link/unlink under the factor rows) is not drawn. Nothing reports a refused credential to the
  Not paired card yet and no door is wired (the console is onConsole, where the TS draws it only for read-only).
- Watch, words and sandbox share (M13; app/watch_*.go, sandbox_*.go, core/source/watch.go): Pair an Apple Watch (ask with
  the account's join code and the password field where the account has one, or six digits on this network; the code's
  countdown and the 1.5 s claim poll; GET A NEW CODE / START AGAIN once it runs out; done with the six words), opened
  from New device → A watch over that sheet as DesktopDeviceCreation does; WatchSealWords (SAME WORDS ON THE WATCH / NOT
  THE SAME, the changed-key note); SealPeerWords on the owner's Mac (5 s poll, LATER / NOT THE SAME / SAME WORDS, Blocked
  only in part); SandboxShareSheet and SandboxChangesPanel (the account's sandboxes, SHARE / SHARE AGAIN / REPLACE, the
  first task, CHANGES with files, diff and APPLY). watch-code.ts, share-client.ts, the panels' helpers and the sheets'
  words (read off the rendered TSX) are equal to the TS on 54k random cases with İ, CJK, emoji and NBSP
  (parity/oracle/watch.mjs); sandboxDevicesOf sorts as ICU's localeCompare: x/text collate (CLDR 23) with ICU's own
  pictograph ranks (app/emoji-order.json, written by watch.mjs --write). Flows walked on a fake source and on a real
  cookrewd (watch:*, seal:*, share:*; New device → A watch → six digits). Not pixel-compared. With M16: ⋯ →
  Apple Watch… after Agent light (Forget the watch on a second tap), the wall's SANDBOX… after HISTORY (the wall's keys
  and strip wait while the sheet is up), and Relay: sealed only asked first when it turns on (window.confirm: the note,
  OK, Cancel; off is not asked).
- **Console sign-in and the account's machines (M03).** core/console ports console-session (PKCE round trip to the
  auth host, the 15-minute token renewed with the device key, sign-out ended at the registry or the key erased),
  console-gate (device pass: passkey here, password on the auth host), account-pair-client · enterWithGrant (each
  machine's door), relay-machines / relay-machine-call (the relay's one address, ETag reads, blocks), console-devices,
  console-navigator and console-runtime. core/seal2 is cookrew-seal/2 code mode (handshake, records, frames, streams,
  HTTP carrier): tests/fixtures/seal-v2-vectors.json pass and it interoperates with the TS terminus of src/main run in
  node (parity/oracle/fake-mac.mjs); a machine whose connect code this browser holds is read sealed and pinned to v2.
  Pure rules vs TS: parity/oracle/console.mjs, ~17k random cases (İ, 中文, emoji, Unicode spaces), 0 diffs. Flows: a
  local registry + relay (core/console/consoletest) in front of the TS Mac; app/console_flow_test.go walks sign-in →
  gate → Devices → a machine → sign-out in Tester; the wasm build was driven in headless Chrome (key minted
  non-extractable in IndexedDB `cookrew-device`, shared with the React console). source.Remote.Account replaces
  ErrNotSignedIn. Not done: pixel parity of the console pages; zoom-sync (route ↔ zoom inside a machine); push
  (ConsolePushItem, console-push), NewerBuild, the service worker; handed connect codes from the fragment
  (handed-code.ts) and seal successor/replaced proofs; relay nodes (relay-node-*); guest/, MachineGuestView,
  MachineTrustRow; the account avatar inside a machine on the console.

- **The rest (M17).** The bar's cards (zoom/BarCards, BarWaitCard, BarAwayCard: a dock face opens the crew's own
  card over the bar, the menu a waiting agent shows inside it, another workspace's read-only "in <workspace>"; a second
  press goes to its full view), why a card cannot start and the Trust this folder it asks for (zoom/AgentFailure), a
  turn the model service refused and Use simple mode (zoom/TurnRefused), the ARTIFACTS group's inbox folded from the
  activity log with its seen book (zoom/hitl-artifacts, bar-seen), the devices stop's proof (zoom/MachineTrustRow,
  machine-trust), and another machine's agent's card (zoom/RemotePickCard, DevicesPickCard, remote-machine: read from
  that machine every 3 s while it is up, its words sent there, Stop, its menu's rows). One call on another machine
  (source.MachineCalls: zoom-fleet:call on the desktop, the console's door on the relay) carries all of it.
  Pure rules vs TS: parity/oracle/m17.mjs (turnFailure · refusalKind · REFUSED_COPY · launchFailureOf ·
  parseRemoteCards · sendRefusal · replyCall/menuCall/stopCall/trustCall/launch-check route · foldArtifacts ·
  markSeen/withCutoff · artifactInbox · sinceWord · groupSize · badgeOf · machineMark · blockedByTrust ·
  machineTrustLine · barCardSpot · buildAttachmentPaste/shellQuotePath · canonicalExternalUrl/externalOpenMode),
  ~7k random cases (İ, 中文, emoji, surrogates), 0 diffs. Flows on a fake desktop: app/m17_flow_test.go (the bar's
  card over a face and its second press, why it cannot start and the trust, the refusal and simple mode, an artifact
  that lands after the boot read, the proof, another machine's card and its reply and Stop).
  The rest of the list, after it: the bar's faces of ANOTHER machine's agents and artifacts (zoom/BarRemote,
  remote-hitl: each machine's log read at the one address its allow-list takes, folded as this one's is, every 15 s
  while a bar is on show), a browser's picture inside a workspace tile (zoom/WorkspaceTileShot: the card's still,
  kept 10 s), the Setup screen (routing/SetupScreen with screen-fit: the phosphor palette, its type shrunk to show the
  screen), the console's newer-build line (console/NewerBuild, console-version: /version.json against the page's own
  build; Update reloads, at no other time), the console's notifications (console/ConsolePushItem, console-push: the
  registry's key, what this browser can do, and every browser the account tells with its Remove), and the SECURITY
  tab's sign-in links (account/LinkRows: providers linked, paused and offered, the email, the first password, the
  lock's password, the passcode and Touch ID, each under the account's proof).
  HeaderRoute (P7): every desktop state against the renderer — the workspaces stop, an agent's and an item's full
  view, and inside another machine (remote-machine-store driven in the reference: at its workspaces 0.66, in a
  workspace 0.97, on an agent 1.28). Native draws that last from Store.p7Inside and sends its steps' commands to
  Store.p7GuestCommand; only MachineGuestView sets them, and it is still todo (below). reportGuestRoute is the guest
  side (guest/GuestMachine). The phone's bar is P6's.
  BarRemote (P7, [x]): another machine's faces and cards against the renderer (ref-p7-shots.mjs · bar-remote*:
  Build Server's Builder waiting, Triage replied, a note an agent changed; and -alone, this Mac's agents quiet).
  Held: the agent's card 2.18 and the item's 1.61 (BarAwayCard with a machine: one m17AwayCard draws both, P4's
  own away card 4.23 -> 1.76), and the dock whole as the bar's parity holds it, 3.44 with this Mac's faces beside
  them and 2.93 alone. Matching part for part: the marks (.zv-gf-ws/.zv-gf-mc in ui-monospace = SF Mono, glyph
  rows exact), the note's page (.zv-th.note with its ::before hair, its clip taking the shadow), the waiting dot,
  the order (oneOrder against this Mac's own), the +N coin (border-box, 24).
  TAKEN OUT OF THE BUDGET, for the owner to review (logged in p7_bar_remote_parity_test.go, not held):
  a remote agent's face among the stack (P8, 2026-12-02: 14.32 -> 7.05 and 10.18 -> 5.52). Not the ink avatar's
  drawing — split by element, the avatars are ~1/7 of it; it is spread over the coins (letters and rounded-rect
  edges a few tenths of a pixel off Chrome's anti-aliasing), the dashed rings and the faces, no one part dominant.
  The faces' animations are not it: every one ends on its base (ink-in, zv-gf-in) and ink-blink's first frame is
  opacity 1, as animation: none. A remote item's face is held again (2.62 / 3.60): its seal ring is Blink's one
  closed dashed rounded rect (p7SealRing).
  Found on the way: a machine's first empty log read never started the book, so its first change after was hidden
  (remote-hitl.ts · land); an opened item's face and card now hold (bar-inbox.ts · withHeld, heldRemote).
  LineagePanel is [-] (P7, owner's call 2026-12-01): it cannot be opened in the renderer. Its one way in is the
  segment-boundary tick on the checkpoint rail (CheckpointTimeline · cr-ckpt-tick.lineage), drawn only when the rail
  is not tagOnly, and the rail's one mount (TerminalOverlay) always passes tagOnly. So native has no way in either:
  the full view's own "Lineage" button (and openLineage) is gone.
  Not done: the canvas's node components (TerminalNode, NoteNode, AgentSprite, CallerAvatars, CardClose, CardPick,
  NodeHandles: `nodeTypes` is still built but no <ReactFlow> is ever mounted, CANVAS_RETIRED); the seen books are this
  run's only (the renderer keeps them in localStorage); a card's launch check is asked when its card opens
  (agents:launch-check), not read off a registry polled every few seconds; the Setup screen's fitted type reaches the
  console's own grid (grid.SetFont), not the desktop's libghostty pane, whose size is its own; push can only be turned
  on where a service worker holds the page, which this host does not serve (the menu says so); and none of the cards
  above is pixel-compared yet (P2/P3).

- P1 parity (app/p1_parity_test.go, references parity/ref/p1-*.png from parity/ref-p1.mjs on the reference
  fixture with ?scene=signed-in): the profile sheet on each of its six tabs, cropped to the sheet, all within
  mean 4.5 / 6% — profile 1.43, devices 3.42, requests 1.51, workspaces 1.95, seats 1.65, security 3.08. That
  covers ProfileSheet, RequestsTab (a waiting row), SeatsTab (a serving row, no seats), SecurityCard,
  FactorRows, LinkRows (an offered provider), DevicePairing, Avatar (44) and DeleteAccountRow (closed). The
  states the scene does not show (a step-up open, the delete form, a paused link, the codes card) are drawn
  with the same kit but have no picture of their own.
  Signed out (?scene=signed-out): the account sheet on its sign-in side, 3.91 — AccountSheet and ProviderButtons.
  SheetPanes (the password forms) and BrowserPane (the wait) are not on that picture and stay [~].
  Locked (?scene=locked): LockScreen, 1.04 — the ink veil at .86, the paper card, the waiting line, UNLOCK and USE TOUCH ID.
  Totp opened from SECURITY (?scene=signed-in): TotpSheet, 2.74, and accountLabel is .gs-label.
  The forms behind the browser page (?scene=signed-out, a registry with no page): SheetPanes, 3.40 (sign in)
  and 2.45 (create account) — .gs-label, the reserved .cr-acct-tag, .cr-acct-lede, and the repeat field with no label.
  A password the registry demands (?scene=mustchange): NewPasswordCard, 1.39.
  A provider identity nobody has (?scene=handle): HandleCard, 4.37, its suggestion taken. A title alone in a
  sheet head sits on the head's top (p1HeadTitle): account 3.26, signin 2.99, register 2.10, totp 3.79.
  A code from another device (the account sheet's last button): FirstRunCard's join half, 4.17 — on the canvas at
  (24,72), no scrim, the wrapped .cr-acct-firstrun-foot (3.14). JoinCard in the same card, the code typed and
  offered: 2.84.
  The browser trip out (?scene=onpage, browserSignIn never answers): BrowserPane's wait, 1.69.
  The second factor a resume asks for (?scene=ladder): ResumeLadder on its authenticator rung, 2.05.
  The authenticator sheet once enrolment answers (?scene=totpqr): QrCode and the secret, 1.20.
  The tool check's foot (ref-p5.mjs ways, ?fresh=gaps): AccountWays, 2.78 — .fr-access-head, .fr-why, MagpieSwitches as
  .mg-switches (Chrome's checkbox, .mg-configure), each way an .fr-access-row (frRow, bare), the endpoint rows.
  P5's own shot of it (TestP5Parity/ways, desktop-less source, anchored on .fr-accounts): 2.87.
  The launch nudge (ref-p5.mjs acctnudge, its view mounted in .cr-app as App mounts it): AccountNudge, 1.06 — the
  renderer fixed (zoom.css gives .fr-nudge the ink tokens, first-run.css sizes the pill max-content): one line, the
  skin's paper / ink / muted, JetBrains Mono, Set one up on an ink pill, 617.5 wide and centred.
  The hint cards after the first turns (ref-p5.mjs hint-phone / hint-second, HintCard mounted in .cr-app): FirstRunHints,
  1.49 / 1.48 — the same fix (zoom.css gives .fr-hint the ink tokens): mono 12.5/1.45 throughout, the bold title, the
  lede muted, Show the QR code / Got it on an ink pill and Not now muted (it was ink: .fr-quiet had no fallback).
  Two account events (ref-p5.mjs toasts, a second AccountToasts fired by hand): AccountToasts, 3.07 — bottom-left
  14, 340 across, the cream card in a 2px line with the 3/3 shadow, revoked/not-me on a 4px rose edge.
  The pairing gate (ref-p5.mjs reauth/reauthro, an AuthError reported to authStore): ReauthOverlay, 3.06 unpaired /
  2.76 read-only — auth-gate.css's own fallbacks, cropped to the card. Gap: the renderer blurs the canvas behind the
  veil 6px (backdrop-filter); MyGo has no backdrop filter, so the veil is flat.
  Pair an Apple Watch (ref-p5.mjs watch-*, the bridge patched early: a password account, Date.now frozen, a code
  with 5:00 left, one watch's six words): WatchPairSheet on P1's sheet kit (.gs-small 420, .gs-consequence, .gs-label +
  .gs-input, .gs-sub, .cr-acct-joincode 22/.22em, .gs-hint, the dashed .gs-paste-error) — ask 4.25, code 2.15, digits
  1.92; the done pane with WatchSealWords, 1.59 (.gs-words has no rule: the sheet's 16px Inter, 1em above). Ask's last
  1px is the sheet's centring at y 255.4: Chrome draws the text on the fraction, MyGo on the pixel.
  Another of the account's computers (ref-p5.mjs peer-words / peer-failed, sealPeersWaiting patched early, NOT THE SAME
  answered false): SealPeerWords 3.95, Blocked only in part 2.52 — the same kit, a 25-high head with no ✕, the words'
  16 under them taking the next paragraph's 6; the intro, the second words and the press note sit 1px higher, as
  Chrome rounds this sheet's fractional tops (peerPara).
  The ⋯ rows the bridge backs (ref-p5.mjs more-rows, 1180×1100 over the devices stop: an update found, the check on,
  a watch paired, sealed only off): WatchPairRow 1.07, UpdateRow (found + check) 0.73, TelemetryRow 0.68,
  SealedOnlyRow 0.95, each row's band alone; the menu 1.01. A tall row's label line is 13, not 12.54: Chrome rounds
  the mono line up, and the half pixel a row lost added up down the menu (d-more's own part 3.47 → 1.15); the note's
  glyphs stay a pixel up in the same room. SealedOnlyRow's ask is window.confirm in the renderer (no page to shoot);
  sealed_confirm.go's sheet stands in for it.
  One pair code (dev 0.6.109, P5): device-sources' tiles say pair code on the desktop and point the console's phone at
  console.cookrew.dev/pair (teams.mjs · deviceSources, 300 cases); pair-code.ts' PAIR_COPY and dashedCode (JS's \\s, the
  full upper-case mapping, UTF-16 length) in app/p5_pair_code.go, 1,500 random codes (TestP5PairCodeMatchesRenderer).
  One pair code in the New device dialog (ref-p5.mjs pair-*, signed in on the devices stop, Date.now frozen, watch:*
  and phone-pair:* answered as p5_pair_flow_test.go / p5_pair_parity_test.go do): the password field where the account
  has one, SHOW A PAIR CODE, then PairCodePane — the code at 30/600 mono, the countdown, the phone's six words, the
  stranger's REMOVE IT, the computer's joined line, the watch's words. ask 2.31, computer 2.42, phone 2.99, watch 2.83,
  words 3.89, joined 1.24, stranger 2.22. The dialog's padding is the CSS's own 4 above / 2 below; .cr-ws-say takes the
  window's face (Inter on the desktop, the console page's serif), a pixel up as p1Consequence does.
  The console's join page (ref-fixture console.html?scene=invite-*, shot by ref-p8.mjs): console-invite.ts in Go
  (lookupInvite/acceptInvite, linkOver's 401/410/409/404, sentenceOf's fixed words, the flow's turns) and
  ConsoleInvite.tsx drawn as .cd-page.cd-signin: loading 3.57, signed out 3.46, the room to join 2.52, one already in
  2.73, the link that expired 3.05, a refusal 2.92 — all inside the budget. Its card is the CSS's .cd-gate (17/19 in
  for the 1px line, 24 under), the room name's ROOM pill .cd-path, and the sign-in comes back to /invite
  (Session.CreateAccount is console-session.ts' create intent).
  The console's pair page (console.html?scene=pair*): asking 2.22, signed in with a rate refusal 2.69, the six words
  3.37. The rows are placed at their own rounded tops — Chrome lays the grid's first row at a fractional y and each
  line keeps that fraction — which is what took the ±1 alternation out; .cd-pair-code is centred and in capitals, and
  the six words are broken into lines as Chrome breaks one text's spaces (MyGo has no word-spacing).
  The console's pair page (ref-fixture console.html?scene=pair*, P5's): console-pair.ts in Go — canonicalCode, the page's
  copy, pairWithCode's order (join, find the armed computer, claim, reveal, the six words, the result's box), the phone's
  half of the ceremony in app/p5_phone_pair.go (X25519, HKDF, AES-GCM; TestP5PhonePairMatchesRenderer compares 1,600 cases
  with console-pair.ts / phone-pair.ts and opens 12 boxes the renderer sealed). TestP5ConsolePairCeremony walks the whole
  order on fakes. The page itself is [~]: its rows, margins and heights are the grid's (Chromium's track sizes), positions
  match the reference exactly but pair 4.72 / pair-who 6.45 / pair-words 13.38 — the mark's glyphs and the pill's are
  Skia AA at 34px, and the words scene's rows are still off; not [x] until all three are inside the budget.
  ReauthAccountEntry (ref-p5.mjs reauthenter: ReauthOverlay's card as it leads with the account, the entry on deps
  that land in the password phase): 3.50. Reach: both renderers ask for the account's way in only when unpaired
  (!scopeNeedsMachine) and then hand it out only under scopeNeedsMachine — so it shows only if the scope gains a
  relay while pairOffer is in flight. Ported as written; reported, not changed.
  An account just created here (?scene=created, the page's create landing signed in): AccountSurface's own
  security sheet, 3.78 — a headless .gs-small, SecurityCard at 370 (its rows flex-wrap: RESCUE's state and SHOW NEW
  take a line of their own), DONE in .gs-sheet-foot. The rest of AccountSurface is the sheets it mounts, all [x].
  TerminalOverlay (ref-p2.mjs, an agent in full, each state its own scene): the agent's block of ⋯ (fullmore
  2.34 — Rename, Role/fork/lane…, Translate, Titles: conclusions/precise (useTitleMode, kept with the ⋯
  switches), Back Esc, Close card & kill session ⌘W); the live look (live 0.09 — xterm's WebGL grid: cells
  floor(advance·dpr), rows the page's whole-pixel line, the theme's ground on the cell grid only, the demo
  pty's bytes replayed); a served session's THIS SESSION line (served 1.43) and the head's hairline (full
  1.58 → 1.35); no conversation yet (empty 1.50); the translation strip on the paper (trfail 0.96); the paste
  key's note in the live look (clip 1.51); files dragged over it and the drop (drop 1.81, edge 0.15,
  TestP2DropAttaches); why it cannot start (failure card 1.96). AttachTabs 不可达: it draws only under
  SideTabsContext, which StageView sets false round the one reachable mount (LodOverlays is [-]) — no
  reference, not ported. Not drawn, no source behind them: the door's transcript states and a refused
  attach's sentence on the session line (traceStatus, served sessions only); the slim header
  (zoomSlots.bar === null: the cookrew.dev embed only). A failed translation's words are --amber-soft on
  the card, as the renderer has them (about 1.1:1) — copied, reported.
  WorkspaceTileShot (ref-p2.mjs tileshot: rr-browser last on the board so it fronts Release Room's deck, the
  bridge's snapshot of it rr-browser's own page at 1280×800, ref-fixture/p2-tile-still.png): 1.58 — the still
  1.08 (object-fit cover from the top), the pocket 1.19. The pocket names the deck's front, not the feed's newest,
  and counts ▭n ▤n in words; a browser sheet's dot is .dm-page i's 7×4 pill. A synthetic still of 3px stripes
  measures 8–9 whatever the Go side does (MyGo's bilinear vs the composited sheet's Skia mip sampling; geometry
  within 0.4px) — not the component's drawing.
  CheckpointTimeline (ref-p1-full.mjs ckpttag, 1180×460, the chat read from T1): 1.69. TerminalOverlay mounts it
  only with tagOnly, so the tag is all of it that is reached — the 31-tall row on the rail's T1 fraction, its
  marquee title (6s alternate, frozen at 0 in the shot), the dot, the amber edge and progress line. Rail, ticks,
  count, list and scrub are not mounted anywhere.
  MetricsPanel (ref-p5.mjs activity: the event log of ref-fixture/p1-events.json, range ALL): 2.83 — the .tf-panel,
  the five tiles, the LATENCY table (P98 amber head to foot), the chips, the two selects and the day-split timeline.
  latencyRows / formatDuration / METRIC_ORDER / the tally: parity/oracle/p1-metrics.mjs, 3000 cases agree.
  WorkspaceWallHost (ref-p5.mjs wsnew, + New workspace outside the wall): its own .cr-wsw-solo veil round
  WorkspaceCreateSheet, 1.62 (whole frame 0.74). The rest of it is WorkspaceWall and DirectoryManager, both [x];
  History on the wall closes the wall before Activity opens, as the host's onActivity does.
  WorkspaceRemoveSheet (ref-p5.mjs wsremove, the sheet in its .cr-wsw-sheet on a plan with a removable worktree,
  cropped to the card): 4.41. Its lines break only at spaces (a path's slash is no break in Chrome).
  Dock (TestP1ParityDock on d-item-browser.png, the pill's band over a page in full, open on its owner): 3.55.
  With CANVAS_RETIRED its tools are empty, so tool never becomes terminal/connect (no presets row, no hint) and
  boardFor is always null; browserFor reads overlayPrimaryId, which App never sets (only the retired LodOverlays
  did). What is left is the bar that places GlobalPrompt (nothing while the prompt is folded). Not ported:
  useInsideMachine's hiding — Go's OpenMachine hands the window to that machine's view, there is no guest layer.
  ref-p5.mjs dockbrowser is the same page shot with the runner's new `point` step (a real pointer press).
  DeckParts (ref-p5.mjs deckdrag: Reviewer's full view dragged 400 left by its head, the press held): 1.60 — the
  dragged card and Checker's DeckPreview beside it (head, its rule, the ask and the latest words). DeckPager was P2's
  (2.59); its arrows now stop at the ends instead of wrapping. The swipe that brings DeckPreview on screen
  (use-deck-swipe.ts: 6px to take, 8px vertical to let go, 0.35 past an end, flick 0.45px/ms, the 360ms
  cubic-bezier(.2,.8,.2,1) settle) is p1_deck_swipe.go; settleStep/sheetPose/pagerWindow/pagerEdge agree with
  stage/deck.ts on 3000 cases (parity/oracle/p1-deck.mjs). Not ported: the wheel swipe (deck-wheel.ts) and
  StageView's ⌥[ / ⌥] (MyGo's window shortcut would take ⌥[ from a focused field, which TS leaves to it).
  ⋯ → Launch settings (?scene=launch): LaunchSettingsSheet, 4.44 — .ls-sec with its ↻/● badge, .ls-group rows
  (.ls-seg, the square .ls-toggle, .ls-more), .ls-advanced and the sheet's Magpie switches; cropped above the
  DEVICES section, which is SheetDevices (P5).
  A machine with no password yet (?scene=setpass): AccountPasswordCard, 3.65, and a sheet head is 27 tall with
  an avatar and 25 without (p1SheetFrameHead).
  A session that ended (?scene=expired): ResumeSession, 1.65 — the rose card (.cr-acct-resume) above the tabs' own
  content, which still draws from the status.
  content, which still draws from the status. ResumeLadder (the second-factor rungs inside it) has no picture yet.

- P6 parity (app/p6_parity_test.go, references parity/ref/p6-*.png from parity/ref-p6.mjs, ports 5407/9347):
  the bar's groups (zoom/BarGroups.tsx) on the desk, cropped to .zv-groups — bar-agents 4.19 / 4.7%, bar-items
  3.78 / 4.1%. That covers the inbox's one order (waiting first, newest first within, this machine and the
  others together), another workspace's mark on a face, the waiting dot, the 380 zoom control shared 1 : 1 : 2,
  and the face slot's 1×20 hairline. The desk's stops get closer with it: devices 3.54, workspaces 2.03,
  agents 3.30, artifacts 3.24, card 3.49, confirm 2.61.
  MobileBrowserFrame on the desk (frame, 0.17): the bridge says pages stream (the reference patches
  interactiveBrowserEnabled), has none to give, so the frame stands on its own surface — the dark phos ground,
  the browser's mark and its kicker, the live dot, the page as a rounded sheet, the hand-over button in the
  foot's right corner.
  THE PHONE (ZoomView.tsx narrow), second pass: the bar (phone-bar crew 3.14, devices 3.14: the pill 8 in,
  stops as marks at ≤400, three faces a group, the groups growing twice a stop, 11 px at 0.02 em), the crew
  (phone-crew-scene 3.06: zoom-camera.ts · phoneCamera ported exactly — S 0.8927, Planner at 190.5/266.1 —
  the two-line label at 10/11, names pinned at 11, 2–5 a row from 2), the artifacts (phone-items-scene 3.97:
  phoneThumbs, words pinned at 11/10), the workspaces stop's head and door (1.96, 1.73: deviceCam narrow, the
  title 1:1 at 14 over gridTop − 12, no tile type to pick, the door 92 above the bar), and every machine
  (stacked, words held on screen, gauge rows stretched, the deck 9% wider: 6.60, gated behind P6_PHONE).
  Fixed on the way, desk too: a working face lost its glyph (m15CutFace cuts it, avatarLive drew it back only
  for waiting); the wash was its box's size, not 1352×692 over a 1200×540 middle (agents 3.27→2.08, artifacts
  →2.28, card →2.31); the folded face's ring is Chrome's short dashes and its verb a drawn mark; no New device
  where the bridge has no sandboxes; the New workspace door as zoom.css draws it.
  A page in full on a phone (phone-frame-sheet 2.20; the whole picture 16.50→4.55, the rest being the app's
  header and the prompt, other components): the sheet 8/10/100, its head 54 at 13, the browser's head 44.4 with
  30 buttons, the pager without arrows, no floating way back. MobileBrowserFrame [x]: its surface on the desk
  (frame 0.17) and on a phone; the live path's input is covered by the cast flow tests (cast_touch_*); the
  keyboard bar, the copy chip and the stalled chip have no picture of their own.
  Third pass: a workspace tile is one 260 drawing times its stop's scale (a phone's 171), and its deck is
  WorkspaceTile's own — the deck's things (the canvas's, else the feed's deckOf) at deckDepth, each sheet's look
  by its id, a note's corner cut, the bag 14% in and each sheet turned about its foot (desk workspaces
  1.80→1.13, phone-ws-scene 1.12); every machine on a phone with its pinned caption lifted to Chrome's line
  boxes (phone-devices-scene 3.42). ZoomView [x]: the desk's four stops (TestParityStops), the phone's four and a
  page in full (phone-*-scene, phone-frame-sheet), the bar both ways. Not pictured: the swipe across sides,
  the keys' reveal and the shelf's sideways swipe (flow-tested only). The whole phone pictures
  (P6_PHONE=1 … P6PhoneParity) differ only by the app's header, Header.tsx at narrow, which is not ZoomView's.
- P8 (console pixel parity, app/p8_console_parity_test.go against parity/ref/p8-*.png from parity/ref-p8.mjs on
  parity/ref-fixture/console.html + console-scenes.json; fake parts over the real console-devices.ts):
  signin 1.07, signin-line 1.33, starting 0.60, gate 3.32, devices 1.98, notice 1.91, entering 1.80, newer 2.05
  (its line 3.98), menu 2.11 (the menu 2.54). zoom/DevicesCanvas was marked [x] but had never been ported (the console
  borrowed the desktop's stopDevices, which centres a local machine): app/p8_canvas.go is it now (canvasOf, the
  new-device tile and door, the bar at DEVICES, deviceCaption, "no reading"). Still [~]: console/ConsoleDeviceCanvas
  (its pending sandbox tiles, panel line and the console's NewDeviceSheet are wired but not measured on the console)
  and console/ConsoleMachine (it draws the app itself; its route/zoom sync is the console runtime's).
- P8, second batch: the console's cloud sandboxes (core/console/sandboxes.go: createCloudSandboxes over the registry
  with the console's session; 3000 scripted answers agree with the TS through parity/oracle/console.mjs · cloud), read
  by the Devices level's store (Store.Clouds), so an order on its way is a tile of the row (PendingSandboxTile, pending
  1.85), a sandbox machine carries its Remove, and the panel's line stands over the canvas. NewSheet redrawn as the TS
  draws it (two columns of cards, the 12px serif consequence, CANCEL + gold primary) in .cr-new-device-dialog, desktop
  and console alike: sheet 2.90 (frame 1.62). Still [~]: new-thing/DeviceTiles (SandboxPanelLine is drawn but not
  measured; the desktop's device stop lists orders in a column at its top left, the renderer as tiles of the row) and
  console/ConsoleMachine (the app itself; its address/zoom sync is the console runtime's).
- P8, third batch: the desktop's devices stop makes devices as the renderer does (DesktopDeviceCreation ·
  useDesktopDeviceTiles): the orders on their way and the new device's tile in the machines' row, the door and the
  panel's line (DeviceTiles) — the same Store methods the console draws. parity/ref/p8-desk-*.png come from the app's
  own page signed in with cloud sandboxes patched onto its bridge (ref-p8.mjs): desk-door 3.73, desk-tiles 4.42, the
  door 1.64; the plain devices stop 3.45 → 2.93 on the way (screen inset in scene units, .da-list wrapping, the hair
  ring, the lid's shadow, the deck's lip, faces inked at 36 px, the frame unsnapped). device-sources: its logic was
  already the TS's (TestNewThingLogicMatchesRenderer), its look the sheet's (2.90).
  RENDERER BUG, fixed in both (2026-12-01, ce882cbe + the Go follow): use-zoom-motion.ts painted with
  layoutOf(layoutModel) and no extras while ZoomView placed the tiles and sized agentK over the row WITH them; now one
  layout. p8-desk-* reshot: desk-tiles 1.38, desk-door 1.78.
- P8, ConsoleMachine (still [~]): the address and the zoom in step (zoom-sync.ts: RouteOfZoom/ZoomOfRoute agree with
  the TS on 2000 cases; applyRoute + followZoom in app/p8_zoom_sync.go; the seat taken before the first read;
  TestConsoleZoomSync). Not done: consoleLanding — a notification pressed while a machine is drawn (the service
  worker's open message → switchWorkspace → that agent or artifact in full); the wasm side has no worker message
  channel yet. setMachineOpener (another machine from inside one) is the Store's OpenMachine, already wired.
- P8, ConsoleMachine [x]: consoleLanding too — the worker's open message and its pending note (routeOfOpenMessage,
  takePendingOpen; 5000 oracle cases) land the address, and the machine drawn goes to that agent or artifact in full
  with its workspace switched (app/p8_landing.go, TestConsoleLanding). The wasm listener (p8_landing_js.go:
  navigator.serviceWorker message, caches note at boot and on visibilitychange) builds and vets; it has not been run
  against a real service worker in a browser. keyRefused (keyWatch) and setMachineOpener (Store.OpenMachine) were
  already wired.

- P6 sheets (app/p6_sheets_parity_test.go, references parity/ref/p6-art-*.png from parity/ref-p6b.mjs, which mounts
  ArtifactSheetView itself in each state): ArtifactSheet [x] — the panel as artifact-sheet.css draws it (a 0.55 ink
  scrim, min(960) × min(900) 16 in, a 1.5 rule and 10 round, the whole screen on a phone; the head and the foot
  over and under rules, 32 buttons, the title in 14 mono, the note centred at 46ch with its 24 inside, Save and
  Open as amber 36 buttons). Loading 0.06, save-only 0.73 (its note's band 3.48), saved 0.79, link 0.04, failed
  with ‹ 0.60, phone 0.94. A frame's page (a note, markdown) is drawn as markdown on the frame's white, and a PDF
  is kept to Save (no PDF renderer here): neither has a picture of its own.
  FilesSheet [x] (references p6-files-*.png, FilesSheetView mounted in each state): the browser in the artifact
  panel, its path a 44 row over a rule (underlined steps, muted /, the current folder plain), each entry 44 over
  a rule with its small word right and amber under the pointer, the failure's note holding Try again, the
  truncation's words 12 14 round; Esc steps back as filesSheet.back. Roots 0.11, folder 0.64 (listing band 1.73),
  empty 0.37, failed 0.26, folder on a phone 1.35 (band 4.30: the rules on the same rows, the mono ≤1 px).
- P8, VoiceBar [x]: the tray with an agent in the box, from the app's own page (parity/ref/p8-voice*.png, Reviewer in
  full): 0.88 / 0.87 (spoken replies on). TermKeys' gesture (touch-key-gesture.ts) ported — keys on release, slide-off
  sends nothing, held arrows repeat 450/70 ms, Escape and paste single — oracle 1505 runs, TestTrayKeysGesture.
- P8, main.tsx (still [~]): applyColorScheme ported — the desktop's window is always light, a browser's page follows
  the system (Store.SchemeAuto, skinNight = color-scheme.ts · isNight; TestSchemeFollowsThePage). Not ported, none
  drawn: phone-beacon.ts (the phone page's vitals to the server every 3 s), machine-session.ts's build watch (reload on
  a new build; the console has its NewerBuild line), user-input.ts, gpu-warmup, vite:preloadError reload, and the
  guest machine page (guest/, [-]).
- P8, FaceTip [x]: parity/ref/p8-facetip.png (the agents stop, pointer resting on the folded face) 4.37 / 4.4% —
  tipPlace's spot, the inline-flex's collapsed edge spaces, the serif's inherited letter-spacing, MyGo's mono/serif
  lifts. TIP_DELAY_MS 450 and hide-on-press (TestP8ParityFaceTip, TestFaceTipGoesWithAPress). Not ported: Escape
  hiding it and the below-the-face flip of tipPlace (the folded face never sits within 45 px of the top).
- P8, console-main.tsx [x]: scheme auto (p8_scheme.go), the kept skin and a machine's taken and kept
  (p8_console_skin.go, TestConsoleWearsTheKeptSkin), ConsoleShell + NewerBuild (their references), boot, and the
  worker registered (console_web.go · registerConsoleWorker — builds and vets for wasm, not run in a browser). The
  "not built to reach Cookrew" page does not apply: one wasm serves both pages and picks the console by its meta.
- P8, launch-section [x]: the two heads as their own bands of parity/ref/p1-launch.png — 3.20 / 0.91
  (TestLaunchSectionHeads). routing_options.go's lsSection (SheetDevices' DEVICES head, no badge) is a second copy.
  StageTerminal [x] (reference p6-stage-wait.png: StageTerminal mounted with no local card in the full view's
  body box, with StageView's stage.css): only the loaded canvas's terminals open in the full view; another's
  agent shows .cr-stage-wait ("That agent is not in this workspace…", 10 px mono, 0.1em, capitals, muted) and
  its terminal is not opened (box 0.08, its words' band 0.64). The live terminal is TerminalOverlay's. Not
  ported: opening a just-popped item in the lower half once — its input is stage-pick.ts's 'popped' target,
  which the Go stage does not pick (the zoom's jumps pin an agent with no item).
- P6, WorkspaceMapView [x] (reference p6-wall-map.png: the view in a flat .cr-wsw-glass 400×260 with
  parity/p6-map-nodes.json, run through shared/workspace-map.ts on the page; TestP6WallMap draws the same nodes):
  workspaceMap ported (1000 span, rounded, ≥3, kept in the box), the svg 7% in by the width on all sides, meet,
  clipped to its box, fills by kind (an unnamed kind black), the rule 6 units centred on each edge. 1.04 / 1.5%
  (MyGo snaps the fills to whole pixels; Chrome's sit at 249.3). The tilted wall: 2.79→2.75.
- P6, CableEdge [x] (reference p6-cables.png: CableEdge mounted in an svg of its own with four cables, a hot one among
  them — App.tsx keeps edgeTypes but mounts no ReactFlow, so nothing in the renderer draws it either): cableEdge is one
  quadratic dashed 7/7 from its start with round caps (the old per-step dashing drifted), 2 in #2D2A20 or 3 in
  #D97706. Each cable's band 0.26–0.86 (TestP6Cables). Nothing in the Go app calls it yet, as in the renderer.
- P6, Header.tsx at a phone's width (header.css @media 700/480, phone-type.css; app/p6_header_phone.go): the mark
  16×20, the device step its icon alone, the workspace's step padded 4 with its emoji at 11 and the name at 13, the
  search folded to its magnifier with its count over the corner, More 10 in; with an agent or a page in full the
  steps fold into a round ‹ (Georgia's, as Chrome sets it) beside the workspace's name over "N agents/artifacts"
  (WorkspaceRoute), and the bar stands 51 — the stage under it starts there (Store.headH; the page in full's top
  inset is 8, the 10 it had absorbed the 2). TestP6PhoneParity now always runs, each picture with its bar's own
  band: bands 0.78–0.79 at rest, 1.31 in full; wholes 1.20–3.63. Not pictured on a phone: the account's avatar
  (placed 46 in, the search 76), an agent in full (the same route, its count of agents), a remote machine's route.
- P8, AttachButton (still [~]): files dropped on the live terminal paste as attachFilesToTerminal does (the terminal's
  OnDrop, TestFilesDroppedOnTheTerminal), and a picture pasted in it is saved and its path pasted (OnPaste ·
  pasteClipboardImages, TestPicturePastedInTheTerminal). Not ported: a browser page's drop (uploads through
  dropped-files.ts · pathsForFiles; the console's grid terminal takes no drop or picture paste).
- P6, MachineGuestView [x] — its own drawing, not the page it hosts (references p6-guest-*.png: the renderer's own
  ZoomView, entered through its remotePlace from the devices stop; failure by did-fail-load on the <webview>):
  .mg-stage over the whole stage and bar under the header (paper + grain, z 46), the .mg-note at 38% centred at
  Chrome's fractional x (seal 3, 0 8 8 0, ink-soft 12 mono), "Opening <name>…", and the failure's sentence with
  Back to devices (out to this window's devices stop); Esc and the account's lock leave too. Stage 0.15 / 0.24 /
  phone 0.22, note bands 3.75 / 3.87 / 3.94. The desktop now enters another machine here from its frame, its pick
  card's second press, the bar's remote face and Open on (Store.enterMachine; the console keeps its router).
  The open state is GuestMachine's (below). Not ported: the entry's clip-path opening from the frame (ENTRY_MS).
  Inside it, the title line is P7's HeaderRoute remote route (Store.p7Inside): header band 1.02 / 1.20.
- P6, guest/GuestMachine [x] — the guest drawn here, with no webview (app/p6_machine_guest.go, core/source/guest.go;
  references p6-guest-open*.png: the renderer's window entered at Build Box, its guest page the same app booted as
  the guest — body.cr-guest, its own storage — standing where the webview does, on that machine's workspaces and in
  its Release Room). The renderer's guest is this app's page at cookrew-machine://<id>/ whose `/api/m/<id>/…` main
  carries down the account's relay with the session added there. Native asks main's SAME door over the owner link
  (src/main: machine-guest:boot → the key main writes into the guest's page; machine-guest:fetch → the door's
  handle, answered on a $port — head, chunks, end; closing it aborts — main/machine-guest.ts · answerGuestFetch,
  tests/machine-guest-fetch.test.ts), so every check of the door holds (that machine only, the relay path only,
  nothing while locked, a refused key dropped) and the session never reaches the window. On it: an api.Client with
  the machine's key (source.GuestTransport), a Remote source, and a Store of its own with no title line
  (guest.css), drawn in .mg-stage. GuestMachine's wiring: entered at that machine's workspaces, its outermost stop
  the way out (guestRouter), the title line naming its workspace and agent and its steps stepping it
  (runGuestCommand), no key / a refused key / the sign-in gone leaving with machine-guest-words' sentence over the
  bar. Whole 1.08 / 1.85, title line 1.02 / 1.20, the guest's stage 1.09 / 1.94, its bar 2.55 / 2.72
  (TestP6GuestOpenParity); flows TestP6GuestOpensTheMachinesApp / WithNoKey / KeyRefused; end to end
  TestRealCookrewdGuestMachine (two isolated cookrewds, the far one behind consoletest's relay). Not ported: an
  entry at a workspace, agent or artifact (enterMachine takes the machine; the renderer's bar faces ask for more),
  the guest's keys focus (Esc is the guest's once open; ⌘W is not wired), and the console's seal (the guest goes
  the relay's plain way, as the renderer's guest does).
- P8, main.tsx [x]: the page's scheme (p8_scheme.go) and kept skin (p8_page_skin.go), the phone page's beacon
  (p8_beacon.go: /api/beacon every 3 s, skipWhileOut; vitals are the viewport and the Go heap, not the DOM's counts),
  its build watch (p8_build_watch.go: reload for a newer build when next in view; oracle 1000 runs), the window's
  last input for the size claim (p8_user_input.go · user-input.ts), and the installed app's cover (p8_cover.go). Not
  applicable: gpu-warmup (xterm's WebGL; MyGo draws its own), vite:preloadError (one wasm, no lazy chunks), markStage
  (no caller). The guest machine page stays [-] (guest/).
- P8, AttachButton [x]: attachFilesToTerminal with dropped-files.ts · pathsForFiles on both terminals — desktop paths
  kept but a /TemporaryItems/ one saved, a browser page's files (MyGo's virtual paths) all saved
  (TestPathsForDropped, TestFilesDroppedOnTheTerminal, TestGridTakesADrop); pasteClipboardImages on the desktop's
  terminal (TestPicturePastedInTheTerminal; the phone has no clipboard-image API, as in TS).

- P6, zoom/page-parts · Counts in the crew's head [x] (app/p6_counts.go, TestP6HeadCountsParity): it was not the SVG's
  antialiasing. The head is inside .zv-scene, scaled by the camera (0.9897 at the card frame), and Go drew it at a
  flat 11 on whole pixels. Now the name and .zv-tot are laid out from the group's origin in CSS px × S (seal 24 in
  the flow, 8, the name's button = its tracked capitals + 4, 8, 4 of margin; border 1, padding 10/4, glyph 11, 3,
  the number, 8) and painted on one Draw: the glyphs as page-parts' own paths, the name and numbers letter by letter
  on Chrome's baseline — Blink rounds JetBrains Mono's ascent/descent (1.02/0.3 em) to whole px, centres them in the
  11 line, ×S, and Skia puts the baseline on a whole device row (no per-size constant). Two fitted constants remain,
  one pair for every scale: MyGo's stroke coverage sits 0.2 right / 0.4 down short of Skia's and inks ~7% heavier
  (drawn 0.9); the border-left is whole in --zv-hair-2 at S 1 (Chrome snaps the box) and lighter when scaled.
  Counts 8.22 → 3.71 at S 0.9897 (p4-cardpages.png), 3.71 at S 0.869 (p6-head-counts-1040.png); held out from the
  glyph fit, S 1 (p6-head-counts-1320.png) 4.38. The rest of the head's pictures moved with it: agents 1.95 → 1.85,
  guest-open-agents 1.85 → 1.79, the others ±0.01. The workspace tiles' counts and the items stop's head keep the
  row (countsSpaced); the seal stays the row's.
- P6, the rooms' member side (app/p6_rooms_devices.go, app/p6_member_room.go, TestP6RoomsParity): P7's data layer
  (p7RoomsShow/p7Devices.rows/p7RoomsOwn/p7RoomsShared/p7RoomOfMachine, p7MemberPlace*, p7MemberRoom) is the read; this
  lane draws. Open with OPEN on Shared with you: the head (‹, the agent's name, the workspace and whose sandbox, the
  members, ⋯), the lede, then the agent's CHAT (every line as said: a member reads no transcript) with its box and the
  sentence it refuses with, beside the room's browsers (their pictures every 4 s, "View only" or "You can use") and
  notes (read, and SAVE while open; read only once ended), NEW NOTE. Reference: ref-p6c.mjs over p6-rooms.json; stage
  means 2.99 / 2.48 / 1.99, the member's two columns 1.52+2.29 and 1.53+1.16, Shared with you 3.76. MachineRoomRow
  [~]: its avatars wait for P7's RoomAvatar/RoomMembers (the drawn coins' 6 px initials); logged 5.39. MemberRoomView
  [~]: the head's one long 12 px Inter lede line is MyGo's text raster against Skia's; logged 6.93.
- P6, the rooms' defects fixed on the renderer (with the coordinator's ok, TS as oracle for everything else):
  1) room-chat.css · .cr-room-view was z-index 20, under the devices stop's overview (41): OPEN showed nothing but the
  dock stepping aside. Now 46, as another machine's stage. 2) its CHAT is .lod-overlay, which is position:fixed with a
  canvas card's insets: it stood 30 px tall, and in phosphor (transcript-paper.css came only with the lazy
  TerminalOverlay, so a member who had opened no agent saw the CRT). Now a relative paper column, its tokens
  (--fv-*, as .zv-view-tools takes them) and transcript-paper.css imported with the view. 3) the head's ‹ is
  .cr-look-corner, placed at a transcript's top right: it lay over Members (⋯); now static in the head. Guards:
  tests/member-room-stacking.test.ts.
- P6, the member's room end to end at the owner link (app/p6_room_e2e_test.go, consoletest's registry now lists rooms
  and mints guest passes): an isolated cookrewd signed in as @drej (an Ed25519 device key, as account-v2 makes one)
  answers chat:rooms/room/post/cards, card-thumb and card-note-write through the bridge to a fake sandbox: the rooms
  list carries the member's role, the room says Planner's lines, the note is written at the sandbox, and the sandbox
  was asked GET api/room, POST api/room/messages, GET api/room/cards, POST .../lp-note/note.
- P6, the member side closed against P7's merged layer (12:38–, main baa69910): P7's own coin/words/place/store
  are the read; this lane draws and wires. SHARE on a sandbox's card and ⋯ in the member's view now open P7's
  RoomShareSheet (p7RoomSheetOpen) instead of a private flag: the member's branch (members, Leave) is the sheet's.
  MemberCards' operable branch is drawn: an address and GO, a line and TYPE, ↵ and ⌫ (chat:card-browse with
  navigate/type/key), the picture's press as the page's fraction (ObserveInput), the refusal said under the card;
  the frames are asked again 600 ms after an action. TestP6RoomActions: the ⋯ opens the sheet on the room's device,
  GO navigates, ↵/⌫ are keys, TYPE a line — each at the sandbox, through the fake source.
  Numbers (ref-p6c.mjs + p6-rooms.json, 1180×760; on P1's baseline: every 12–16 px Inter line here goes through
  p1BodyLift with its CSS line height — the lede, the sentence a send is refused with, a browser's "View only", a note's
  refusal, a card's name, the room's lines — which took room-member 1.91 → 1.56 and its chat column 1.52 → 0.75):
  room-member stage 2.49 → 1.56, room-ended 2.00 → 1.12; the head
  band 6.93 → 1.92 (the lede is 12 px at a fixed 16 px line — MyGo's LineHeight multiplies the font's natural line,
  not the size — and the banner carries its 1 px rule, which was missing); the two columns 1.52+2.29 and
  1.53+1.16; Shared with you 4.14 → 3.76 with the coin's rim taken as 2×S (p6RoomCoin, the camera's scale; P7's own
  24 keeps its device pixel). MachineRoomRow stays [~], and its bands say where the rest is: on the row's
  area (645,606)-(840,634) 5.33, of which the two coins 15.27, SHARE 7.95, and above it the caption's own block
  (645,528)-(840,606) 19.67 → 16.97.
  · The coins are P7's avatar at 17.26 px: their ink boxes and the SHARE label's match the renderer's within a pixel,
    and sweeping the initials' tracking (0 / 0.17 / 0.5) and the row's translate (0 / 1 / 2 px) leaves 15.27 the best
    — the rest is coverage at that size, the same class P8 logged for the bar's coins.
  · The caption was the device card's own, and this lane took the part of it that is its text: the card's name
    (Iowan 18) sat 3 px low in MyGo (measured 539 against the renderer's 536 on the devices stop, and in
    p8-desk-tiles too) — lifted, its box kept, as the serif elsewhere here is; the room's stage went 2.98 → 2.89 and
    the caption's block 19.67 → 16.97, with p8-desk-tiles unmoved (1.38 → 1.39) and P2's and P8's references green.
  P6 follow-up: `native/app/stop_devices.go` · `(*Store).machineCaption` now lifts the desktop small line by
  7 scene px and the gauges by another 2 scene px. These offsets correct the stacked line boxes and scale
  with the camera. At the reference scale the small line's 5 px error is gone, and the 6–8 px gauge text
  error is within 1 px. The original (645,600)-(840,634) band improves from 8.62 to 3.30 and is now held
  at 4.50 / 6%; the caption block is 10.27 and the devices stage 2.58. The row-only band is 2.07.
  MachineRoomRow remains [~] for the tighter cuts of `p6MachineRoomAvatars` (9.83) and `p6MachineShare`
  (8.42) in `native/app/p6_rooms_devices.go`.
  Last attempt (21:00, after main 31fd0a5d): both drawn as vector paths at Chrome's fractional places — the coin as
  a filled disc + a 2×S rim ring (p4RoundRect/p4RingPath) with the initials on Blink's baseline (p6PaintMono), SHARE as
  a rounded card + a 1×S inset ring with letters at 7.4×S advance — measured worse (coins 9.83 → 11.64, SHARE
  8.42 → 9.15, the held row band 3.30 → 3.60) and was reverted. Shift sweeps on both cuts put the best at (0, 0):
  the boxes and glyph positions already match, what is left is MyGo's coverage of a 17 px ring and 7 px glyphs and of
  a 0.72 px hairline against Skia's. Kept [~] with those two numbers; the held (645,600)-(840,634) band stays 3.30.
