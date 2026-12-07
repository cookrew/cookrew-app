# W4 · The window on Windows (P7)

The bar as the window's title bar: its buttons, its menus, the ways it closes,
the tray's drawing, the taskbar. Electron's Windows build is the reference,
row by row; what differs is here, with why.

Code: `native/app/p7_win_caption.go` (the bar's buttons and menus),
`native/win_window_windows.go` (the window's shape, its chrome, the system
menu, the session end), `native/app_menu.go` (the app's menu),
`native/quit_session.go` (a session end's quit). Tests: `p7_win_caption_test.go`
(the buttons, their room, a Mac's bar unchanged), `w4_menu_test.go` (the menu,
without a terminal's keys), `quit_session_test.go` (the mark before the drain).

## 1 · The window

| | Electron (Windows) | MyGo | Note |
|---|---|---|---|
| Frame | `titleBarStyle: 'hiddenInset'` → frameless: no caption, no menu bar (`index.ts:8552`) | hidden title bar, the system's buttons hidden (`TitleBarHidden`, `HideWindowButtons`) | Same shape |
| Title bar | the page's bar is the drag region (`styles.css · .cr-header`, `-webkit-app-region: drag`) | the page's bar is the drag region (`DragWindow`) | Same |
| Caption buttons | **none**: Electron draws none in a frameless window, so the window could not be closed with the mouse | Minimize, Maximize or Restore, Close at the bar's right end, 3 × 46 = **138 DIP** | Electron's is a bug; the three are W4's, not copied from it |
| Button names | — | `Minimize`, `Maximize` / `Restore`, `Close` (role button) | Narrator reads them; a test holds it |
| Snap layouts | — | `MaximizeButton` on the middle button: MyGo puts Windows 11's flyout over a drawn button (`SetMaximizeButton`) | CI screenshot |
| DPI | — | 138 DIP, so it scales with the window's DPI as every element does | No constant in pixels |
| Double click the bar | maximizes (Electron's drag region) | maximizes (`DragWindow`'s double click) | Same |
| Right click the bar | nothing (a frameless window gets no system menu) | the window's system menu at the pointer (Move, Size, Minimize, Maximize, Close; `GetSystemMenu` + `TrackPopupMenu`) | Windows' own menu, not a copy |
| Minimum size | 720 × 460 | 720 × 460 (`WindowOptions`) | Same |
| Several monitors | Electron places the window | MyGo keeps the window's state (`StateKey: "main"`) and places the system menu at the pointer, on that monitor; the buttons are DIPs, so per-monitor DPI is the content's | CI has one screen: multi-monitor is reasoned, not pictured |

## 2 · The menu, without a menu bar

MyGo has no menu bar on Windows (`docs/menus.md`), and Windows' own menu bar
would take the terminals' keys. The app's menu is a popup under the Co, and
F10 opens it. Every item the Mac's menu bar has, and where it lives here:

| macOS menu bar | Windows | Key shown |
|---|---|---|
| App menu → About Cookrew | Co → **About Cookrew** | — |
| App menu → Services, Hide, Hide Others, Show All | — | macOS-only; Windows has no window-less app |
| App menu → Quit ⌘Q | Co → **Exit** | — (Alt+F4 is Windows', unregistered) |
| File → Close ⌘W | Co → **Close Card** | **Ctrl+Shift+W** (`w3_keys.go`) |
| Edit → Undo, Redo, Cut, Copy, Paste, Select All | Co → **Edit** | Ctrl+Z, Ctrl+Y, Ctrl+X, Ctrl+C, Ctrl+V, Ctrl+A |
| View → Reload, Force Reload, zoom, Actual Size | — | a native window has no page; Ctrl+R and Ctrl+0/=/- are the terminal's |
| View → Full Screen ⌃⌘F | Co → **View → Full Screen**, F11 | F11 (the content first: a terminal gets it) |
| Window → Minimize, Zoom, Bring All to Front | the caption buttons and the taskbar | — |
| Edit → Delete, Paste and Match Style; Speech | — | macOS's own (an input's menu has them) |

**Electron's bug, not copied**: Electron's default Windows menu is live, and
Window → Close takes **Ctrl+W** (quits) and View → Reload takes **Ctrl+R**
(reloads the window) from a focused terminal. MyGo's build registers neither:
the app's Ctrl+W has no binding at all, and Ctrl+Shift+W is the one custom key.

**A lone Alt** opens nothing in this build: the app installs no native menu, so
there is no `SC_KEYMENU` handler to open one. F10 and the Co do, and both
respect the focus: the terminal takes F10 first (it quits htop and mc). This is
the coordinator's rule 3, taken the way it was suggested — an in-app menu
rather than the native bar. Alt alone would need MyGo to tell the app a lone
Alt arrived (`SC_KEYMENU` with no letter) before it opens a bar it has not got.

## 3 · Every way the window closes

All four end at `quitsWithTheDaemon` (`connect_desktop.go`): `quitting`,
`crashStopping()`, the daemon's stop, and its drain — the same path as ⌘Q on a
Mac, so the next start never reads a close as a crash.

| Path | How it reaches the quit | Test |
|---|---|---|
| The close button | `WinChrome.Close` = `win.Close()` → `OnClose` → last window → `App.Quit` → `App.Run` returns → main's `stop` | `p7_win_caption_test.go` (the button calls it), CI `w4-close` (the window ends, no `running.json`) |
| Alt+F4 | Windows' own `DefWindowProc` → `WM_SYSCOMMAND SC_CLOSE` → `WM_CLOSE` (the terminal's Alt+F4 is not taken: `view.go · keyDown` leaves `KeyF4`) | CI `w4-close` |
| Taskbar → Close window | `WM_CLOSE` | CI `w4-close` |
| Logout, restart, shutdown | `WM_QUERYENDSESSION` → `WM_ENDSESSION` → `OnBeforeQuit` with `SessionEnding` | `quit_session_test.go`, CI `w4-close` |

The session end is the one with no `App.Run` return to rely on: Windows may end
the process as soon as `WM_ENDSESSION` returns. So `quitOnSessionEnd` writes
the normal-exit mark **first**, then stops the daemon and waits at most 3 s
(`sessionDrain`) — inside Windows' patience, and `crashDisarm` has already
happened. The other three have main's own `stop` + `crashDisarm` after
`App.Run`.

## 4 · The tray

| | Electron (Windows) | MyGo |
|---|---|---|
| Shows | never: `remote-tray.ts` hides outside darwin | when `$shell:tray` arrives: an icon, in the notification area |
| Icon | — | the Co as a **template** image, so the taskbar draws it white on a dark bar and black on a light one, at 16/24/32/48 px for the display's scale (re-set when the display changes) |
| Left click | — | opens the tray's menu (`Tray.OnClick` → `PopUpMenu`) |
| Right click | — | opens it too (MyGo's own) |
| Menu | the Mac's rows: the session's lines, and Stop | the same rows, from `$shell:tray` (`shell_desktop.go · SetTray`); a row's choice answers `$shell:tray-click` (P10's) |

**Gap (not W4's to close):** under MyGo the daemon creates no tray at all — the
only `new Tray` is `remote-tray.ts`, instantiated by Electron's main
(`index.ts:8258`), and the MyGo build runs no Electron main. So `$shell:tray`
has no sender yet on **any** OS under MyGo, and the Electron Windows build
hides its tray anyway: the two builds agree in a screenshot by both showing
none. The shell's side (icon, theme, DPI, clicks, menu) is wired and waiting.

## 5 · Taskbar and jump list

| | Electron (Windows) | MyGo |
|---|---|---|
| Taskbar icon | the exe's (electron-builder, `resources/icon.png`) | the window's own icon (`win.SetIcon`, `native/win/icon.png`, 256²) until W6 gives the exe one |
| Jump list | none | none: no `JumpList.SetTasks`; there is no command a task could open that the window cannot |
| Taskbar identity (AUMID) | none set; the shell derives it from the exe | same: MyGo leaves it to the shell, which derives it from the exe |

## 6 · Still to come

- **Screenshots on the runner**, both builds, the same screens: the runner can
  open a window and picture the screen (run 47028340577). `native-windows-w4.yml`
  does it for this build; the Electron build's screens are the other column.
- **Several monitors**: the runner has one. What is reasoned above (state,
  DPI, the system menu's monitor) is not pictured.
- **A lone Alt** opening the menu: needs a MyGo hook (section 2), or a
  coordinator's decision to accept F10 alone.
