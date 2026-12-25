# W3 · Keys on Windows (P5)

The table the app's labels, the window's shortcuts and W4's Windows menu read.
In code it is `native/app/w3_keys.go`: `Shortcut.Label(goos)` for what a row or a
menu shows, `Shortcut.Accelerator(goos)` for a custom menu item's key. Tests:
`TestW3KeyTable`, `TestW3CloseTopmostKeys`, `TestW3PastePictureOnWindows`.

## Rules

1. **⌘ is Ctrl**, unless Ctrl+key belongs to a terminal or a text field (table B).
   Then the app's own key is **Ctrl+Shift+key**, as in Windows Terminal. Labels
   show the Windows key ("Ctrl+Shift+W"), never ⌘.
2. **When a terminal or a text field has the focus, every key in table B goes
   to it.** The app registers no window shortcut on those keys and no custom
   menu accelerator on them.
3. **A lone Alt or F10 opens the menu only when the focus is not in a terminal
   or a text field** (W4). A lone Alt is a Meta prefix in some shells, and F10
   quits htop and mc.
4. **Don't copy Electron.** Electron's default Windows menu takes Ctrl+R (it
   reloads the whole UI) and Ctrl+W (Window → Close, which quits). In this
   build Ctrl+R and Ctrl+W have no app binding at all.
5. **The app never binds Windows' own keys or the input method's** (table C).
6. **A test presses the platform's keys.** "Select all", "paste" and "the end
   of the text" are `ui.Cmd`: ⌘ on a Mac, Ctrl on Windows, as MyGo's text
   fields and terminal take them. `ui.Super` is the Win key on Windows (Win+V
   is the clipboard history), so a test that presses it fails on the Windows
   runner only. A line that means the key itself says "⌘ itself".
   `TestW3TestsPressThePlatformsKeys` checks every test under `native/`.

## A · The app's own keys

| Action | macOS | Windows | Heard on Windows |
|---|---|---|---|
| Close the topmost card or page (`Store.CmdW`) | ⌘W | **Ctrl+Shift+W** | Anywhere, a focused terminal included. Plain Ctrl+W: no app binding |
| New shell (`Store.NewShell`) | ⌘T | **Ctrl+Shift+T** | Anywhere, a focused terminal included |
| Quit | ⌘Q | Alt+F4 (Windows closes the window and the app quits) | Anywhere; the app registers nothing |
| Paste a picture into the folded prompt | ⌘V | Ctrl+V | Only when no terminal or field has the focus (`p1_prompt_opens.go`). Win+V is Windows' clipboard history |
| Page the deck | ⌥] ⌥[ | Alt+] Alt+[ | Only when no terminal or field has the focus (`p1_deck_preview.go`) |
| Open the folded prompt | ⏎ | Enter | Same guard |
| Search the board | / | / | Same guard (`view.go`) |
| Full screen | ⌃⌘F | F11 | MyGo's role, heard after the content: a focused terminal gets F11 first |
| Hold to talk | hold ⌘ | — | The Mac's ear only |
| Minimize | ⌘M | — | Win+↓ is Windows'. No Ctrl+M: in a terminal it is Enter |
| Reload, Force Reload, zoom roles | ⌘R ⇧⌘R ⌘0 ⌘+ ⌘- | — | A native window has no page to reload. Ctrl+R and Ctrl+0/=/- belong to the terminal |

## B · Keys that belong to a focused terminal or text field

The terminal's own (MyGo `plugins/terminal`, default keybinds on Windows, which
are Windows Terminal's; `term_native.go` overrides none of them):

| Key | In the terminal |
|---|---|
| Ctrl+C | Copies the selection if there is one; otherwise goes to the program (interrupt) |
| Ctrl+Shift+C, Ctrl+Insert | Copy |
| Ctrl+V | Pastes if the clipboard has something (a picture goes up as a file, `term_native.go · OnPaste`); otherwise goes to the program |
| Ctrl+Shift+V, Shift+Insert | Paste |
| Ctrl+Shift+A | Select all |
| Ctrl+Shift+K | Clear the screen (only when it does something; a full-screen program gets the key) |
| Ctrl+= Ctrl+- Ctrl+0 | Font size |
| Shift+PgUp/PgDn, Ctrl+Shift+Home/End/PgUp/PgDn | Scroll (only when it does something) |
| Ctrl+click | Open a link |
| Everything else: Ctrl+W, R, D, L, A, E, K, U, Z…, Alt+letter (Meta), F1–F12, Esc | Goes to the program |

A text field's keys: Ctrl+C/X/V, Ctrl+A, Ctrl+Z, Ctrl+Y and Ctrl+Shift+Z,
Ctrl+←/→, Ctrl+Backspace/Delete. These are the editor's and MyGo's Edit roles',
which fire after the field. While an input method is composing, every key
(Enter, Esc) goes to the input method.

`w3TextKeyWindows` encodes table B: every Ctrl+key without Shift or Alt, every
Alt+key, every bare F-key, and the terminal's Ctrl+Shift and Shift keys above.

## C · Windows' and the input methods' keys

Any Win+ chord (Win+V clipboard history, Win+. emoji, Win+Space input method),
Alt+Tab, Alt+Space, Alt+F4, Ctrl+Esc, Ctrl+Shift+Esc. Microsoft Pinyin: lone
Shift (Chinese/English), Ctrl+Space, Ctrl+. (Chinese punctuation), Ctrl+Shift+F
(Simplified/Traditional). Ctrl+Shift and Alt+Shift alone switch the keyboard
layout.

## MyGo facts for W4 (v0.10.0)

- **Order of a key** (`internal/windows/surface.go`, WM_KEYDOWN): a custom menu
  item's accelerator runs **before** the content sees the key
  (`menuShortcut(wp, false)`). Then the content gets it. A role item's key (Edit,
  View, Window) runs only if the content **did not** take it
  (`menuShortcut(wp, true)`). So a custom item may carry only a key from table A
  marked "Anywhere"; today those are Ctrl+Shift+W and Ctrl+Shift+T.
  `Shortcut.Accelerator("windows")` is "" for everything else.
- **One command per key, and the last item wins** (`internal/windows/menu.go ·
  buildMenu`, `accels[key] = cmd` in item order). Today's `cookrewMenu` has
  File → Close (custom, CmdOrCtrl+W) followed by MyGo's default Window menu
  (Minimize Ctrl+M, Close Ctrl+W as a role). On Windows, Ctrl+W therefore
  resolves to the role Close, which closes the window and so the app: Electron's
  bug again. The Windows menu must not include MyGo's default `RoleWindowMenu`
  or View → Reload/Force Reload, and File → Close takes
  `ShortcutCloseTopmost.Accelerator(runtime.GOOS)`. On a Mac that returns
  "CmdOrCtrl+W", as today.
- **A lone Alt or F10**: DefWindowProc posts WM_SYSCOMMAND SC_KEYMENU, and
  `window.go` pops up or reveals the menu bar whenever the window has one
  (`hmenu != 0`), even after the content took F10. The surface returns
  "handled" only for raw keys. Alt+letter is swallowed when the content took it
  (WM_SYSCHAR with `keyTaken`). Rule 3 therefore needs a focus check before the
  bar opens: for example no native bar on Windows and an in-app menu, or an
  option upstream.
- The window also hears Ctrl+Shift+W by itself (`Store.w3Keys`, Windows only),
  so the key works without a menu as well. When W4's menu carries it, the menu
  takes it first; either way the topmost card closes once.

## The terminal on Windows

- **ghostty-vt.dll.** MyGo's `plugins/terminal` binds libghostty-vt on
  windows-amd64 and windows-arm64, both pinned by SHA-256 in its
  mygo-plugin.json. `mygo build` puts the DLL next to Cookrew.exe; `go test`
  downloads it into the user's cache. `TestW3GhosttyDLLLoads` runs on the
  runner.
- **The pane: ConPTY and PowerShell** (`src/main/windows-panes.ts`). Windows
  has only the direct backend, which ran `$SHELL -l -c …`. Windows has no SHELL
  and no /bin/zsh, so no pane started: the Electron Windows build has the same
  gap. Under the MyGo daemon on Windows (`runsAsDaemon(app)`, decided in
  index.ts), a pane runs Windows PowerShell through node-pty's win32 prebuild,
  which picks ConPTY:
  - `-NoLogo` with no command, `-NoLogo -Command <command>` with one, arguments
    in PowerShell quoting;
  - one environment entry per name (`Path` and `PATH` are one);
  - Electron's Windows build is not the daemon, so its spawn is unchanged.
  - Open: npm's `.ps1` shims (codex, claude from npm) do not run where the
    execution policy is Restricted (the Windows client default).
    `-ExecutionPolicy Bypass` for panes is the owner's call.
- **Keys**: table B. **Chinese**: the input method's composition never reaches
  the pane, and is dropped when the focus leaves. A committed candidate reaches
  the pane whole as UTF-8: the plugin writes it as one item, and `runKeys` only
  joins whole writes. `TestW3TerminalTakesChinese` runs on darwin and on the
  runner; `TestW3TerminalCopyPasteOnWindows` runs on the runner (Ctrl+C copies
  or interrupts; Ctrl+V and Shift+Insert paste Chinese intact).

## Install lines

A pane runs PowerShell, so the Setup card's lines there are PowerShell's
(`src/shared/windows-lines.ts`): each vendor's own `install.ps1`, in a PowerShell of its
own, since those scripts end a failure with `exit`. A tool is found as `.exe` or `.cmd`
(`src/main/program-files.ts`), on the PATH Windows holds now and not the one Cookrew
started with (`src/main/preflight.ts · readLoginShellDirs`). A changed line is tried for
real, on a machine to spare, with `scripts/windows-install-lines.ts`.

## The clipboard on Windows

- The daemon's electron (`src/main/daemon/electron-shim.ts`) read and wrote the
  clipboard with `/usr/bin/pbpaste` and `/usr/bin/pbcopy`. Windows has neither
  (P10 found this).
- Under the MyGo app on Windows the clipboard is the app's. The daemon sends a
  `$shell:clipboard` ask: `{op: "read"}` answers `{text}`, and
  `{op: "write", text}` answers `{}` once the text is on the clipboard. The app
  uses MyGo's clipboard (`native/deskclip`: text/plain, which is CF_UNICODETEXT
  on Windows). An app without a clipboard, a write without text, and an unknown
  op are refused (`core/shell · Clipboard`, optional on a Native).
- An ask is not synchronous. The daemon has one system-clipboard reader,
  `readMachineClipboard`: what a remote viewer's copy chord copied. It calls
  `clipboard.readTextAsync`, and the copy reaches the viewer when the app
  answers. A read that answers at once is still delivered at once, so Electron
  and the Mac keep their timing. `readText()` answers `''` and logs once:
  answering something it does not know would be worse. `writeText` sends and
  does not wait, as Electron's returns nothing.
- Windows has no screen device yet (`use-instances.ts`:
  `platform !== 'darwin'` gives null), so this read is ready for W5's.
- macOS is unchanged: pbpaste and pbcopy, and no `readTextAsync`. Electron's
  Windows build never loads the shim.
- Tests:
  - `TestAskClipboard` (the bridge).
  - The shim's "the clipboard" tests, run as win32 and as darwin.
  - pixel-instance: a copy the app reads reaches the viewer; a failed read
    reaches nobody.
  - `readMachineClipboard`.
  - On the runner: `native/deskclip · TestChineseClipboardRoundTrip`, on the
    real Windows clipboard with the app's loop running (its own `TestMain`).
    What the app copies, PowerShell's `Get-Clipboard` pastes whole, and what
    `Set-Clipboard` copies, the app reads whole. The text has Chinese, U+20000,
    an emoji and `\r\n`. An emptied clipboard reads `""`.

## Input methods on Windows (Microsoft Pinyin)

MyGo's Windows backend gets composition from IMM32
(`internal/windows/surface.go`). Microsoft Pinyin is a TSF input method, and
Windows bridges TSF input methods to these messages for IMM32 applications.

- `WM_IME_STARTCOMPOSITION` puts the composition and candidate windows at the
  caret, in the monitor's DPI.
- `WM_IME_COMPOSITION` with `GCS_COMPSTR` sets the field's marked text. With
  `GCS_RESULTSTR` it commits the text: ReplaceText, the "上屏". A message with
  neither, or an empty string, is the composition given up: Esc, the "取消".
  `WM_IME_ENDCOMPOSITION` ends it.
- A key the input method takes arrives as `VK_PROCESSKEY`, which the content
  never sees as a key. So Enter (pick, or commit the letters) and Esc (give up)
  while composing submit nothing and close nothing, as Chrome's `isComposing`
  does.
- When the focus moves to another field, MyGo tells the input method to cancel
  (`CPS_CANCEL`). When no field has the focus, it completes (`CPS_COMPLETE`) on
  an input context that has just been cancelled.
- The commit that matters happens one layer up, as on a Mac. When the focus
  leaves, the ui layer's `textInputAdapter.release` unmarks the field, and that
  keeps the marked text. `app/p5_ime.go · imeKeep` puts the field back, so the
  rule is unchanged on Windows: an unconfirmed composition is given up, never
  committed. Every text input goes through the ime* constructors
  (`TestEveryTextInputIsMadeThroughTheIMEWrappers`).
- Microsoft Pinyin's own keys (Shift alone for Chinese/English, Ctrl+Space,
  Ctrl+., Ctrl+Shift+F) are table C: the app binds none of them.
- The terminal (`takesText`, no text client) gets the same composition as
  events. It drops its preedit when it loses the focus, and writes to the pane
  only what is committed.

Tests: `TestW3PromptTakesChinese`, `TestW3TerminalTakesChinese`,
`TestP5IMEPreeditIsNotCommittedByAPress` and `TestP5IMECommitStillTypes`.
`Tester.Compose` and its key filter stand in for IMM32 and `VK_PROCESSKEY`;
they run on the runner as on a Mac. The prompt test composes, presses Enter
and Esc (nothing sent, the page stays), cancels (the field unchanged), then
commits 你好，世界 𠀀 and presses Enter; the pane gets exactly that, then
`\r`.

Open: real Microsoft Pinyin on the runner. windows-2022 is en-US with no
Chinese input method. Driving one takes installing the zh-CN language
capability, enabling the Pinyin TIP, and SendInput keys to the app's window.
That is a proposal for W1's workflow or W7's QA. MyGo's own `internal/e2e`
covers the WM_IME_* path with its test hooks, which are internal and cannot be
called from here.

## DPI

- MyGo is per-monitor aware (PerMonitorV2): its manifest
  (`cmd/mygo/winres.go`) and `SetProcessDpiAwarenessContext` at start. It
  handles `WM_DPICHANGED` (`internal/windows/window.go`), so a window moved to
  a monitor of another DPI draws at the new scale on the next frame.
- The app draws in DIPs and reads `Painter.Scale()` on every paint. It keeps
  nothing taken at the first scale: the terminal's cells refit to each scale
  (`p2_term_ground.go`), and the grain and skin textures are drawn per paint.
- Fonts: see the font stacks above. DirectWrite rasterizes them at the
  monitor's scale.
- Test: `TestW3TerminalAtWindowsScales` walks 1.25, 1.5, 1.75, 2 and back to
  1. At each scale it checks that the cells are laid for that scale, the grid
  stays the pane's 100×30, the text stays, and the window draws at that size.
  If the terminal keeps the first scale, the test fails (checked).
