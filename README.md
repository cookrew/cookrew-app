<p align="center"><img src="resources/icon.png" width="128" alt="Cookrew"></p>

# Cookrew

A desktop app for running a crew of AI coding agents on your own machine. One view
zooms from your devices down to a single agent's terminal, your phone reaches the
same crew, and every agent gets a `cookrew` CLI to talk to the others.

[cookrew.dev](https://cookrew.dev)

## Download

On a Mac (Apple Silicon or Intel, macOS 13.5 or later), one line in Terminal:

```bash
curl -fsSL https://cookrew.dev/install.sh | sh
```

or with Homebrew:

```bash
brew install --cask cookrew/tap/cookrew
```

Both check the download against the release's checksum and open without the
"Apple could not verify" stop. Cookrew keeps itself up to date after that.

Or download from the **[latest release](https://github.com/cookrew/cookrew-app/releases/latest)**:

| Platform | File |
| --- | --- |
| macOS, Apple Silicon | `Cookrew-<version>-arm64.dmg` |
| macOS, Intel | `Cookrew-<version>.dmg` |
| Windows (preview) | `Cookrew-<version>-windows-preview-x64.exe` |

Windows is a preview: agents end when the app closes, and the `cookrew` CLI is not
supported there.

> **Not notarized yet.** A dmg from the browser is stopped the first time you open it.
> Drag Cookrew to Applications, then on macOS 15 and later open it once and press
> System Settings → Privacy & Security → **Open Anyway**; on macOS 13–14, Control-click
> it → **Open**. Or clear the flag yourself:
>
> ```bash
> xattr -dr com.apple.quarantine /Applications/Cookrew.app
> ```
>
> Only once: updates install without asking again. All three ways: [cookrew.dev/install](https://cookrew.dev/install).

## Requirements

- macOS 13.5 or later, on Apple Silicon or Intel.
- [Node.js](https://nodejs.org) on your PATH. The `cookrew` command runs on it.
- At least one agent CLI: Claude Code, Codex, OpenCode or Pi. A plain shell works too.

Optional, and each one turns something on:

- **[herdr](https://herdr.dev)** or **tmux**: agents keep running when Cookrew closes.
  Install herdr with `curl -fsSL https://herdr.dev/install.sh | sh`. Without either,
  closing the app ends the agents.
- **Google Chrome, Chromium or Microsoft Edge**: agents and the phone can drive
  browser cards.
- **[Tailscale](https://tailscale.com)**: the phone reaches this Mac away from home
  without the cookrew.dev relay.

Cookrew finds herdr and tmux on its own PATH, and macOS gives an app opened from
Finder or the Dock a minimal one that includes neither `~/.local/bin` nor Homebrew.
To keep agents across restarts today, start it from a terminal:

```bash
/Applications/Cookrew.app/Contents/MacOS/Cookrew
```

## The zoom view

The whole app is one zoom with named stops on the bar:

**devices → workspaces → artifacts | agents**

Click this Mac, a workspace or a card to go in. Other Macs on your account are listed
but open only on their own screen. Click the background, press Esc or use the back
button to come out. An agent opens from the crew into its card, then into a full view.
The last stop on the bar flips a workspace between its artifacts and its agents. On a
touch screen, pinch works too.

Press `/` to search everything on the board. Esc and `/` belong to the terminal or text
field while you are typing in one. The prompt box at the foot of the window
talks to the agent you have open or named with `@agent`. With nobody targeted, it
starts a new agent and names it from what you wrote. Hold ⌘ to dictate; speech is
recognized on your Mac.

## Agents

An agent is a real terminal running a harness: Claude Code, Codex, OpenCode, Pi or a
plain shell. Its face shows whether it is working, done or waiting on you, and a chime
rings for those last two. The full view shows the same agent as a readable chat or as
the live terminal.

One agent in a workspace can be the orch, which leads the crew and may restructure it.

The Claude Code preset starts with `--permission-mode bypassPermissions`, and Cookrew
is not sandboxed: agents can do what your user account can do.

## Artifacts

What agents produce and use, on the other side of the same zoom:

- **Browsers**: live pages an agent can read and drive, with tabs.
- **Notes**: markdown, stored as real `.md` files under `~/.cookrew/workspaces`.
- **Screens and devices**: a browser card can also show a Mac display or window
  (`screen://main`, `window://App`), an Android phone (`adb://SERIAL`), a virtual
  iPhone (`vphone://VM`) or a camera (`cam://0`). These cards need Chrome, Chromium or
  Edge installed, as above. An Android card needs `adb`, and a virtual iPhone needs a
  running VM. The Mac cards need Screen Recording permission, and each card says what
  it is waiting for and what to do next.
- **Remote desktop**: the Remote desktop button on a machine opens its screen from the
  desktop or a phone. Cards are view only. Turning on *Allow remote control of this Mac*
  (in the ⋯ menu or on the device page, at the Mac only) lets a paired device take
  control of a card for 15 minutes, and lets agents click and type; both also need
  Accessibility. While anyone watches, the Mac shows who, with a Stop button, and stays
  awake. A locked Mac needs someone there: nothing here types into the lock screen.

## Phone

`cookrew mobile` prints the address to open on the phone: no app to install. You get
the same zoom, terminals, the prompt box and dictation. Signed in with a Cookrew
account, the link goes through the cookrew.dev relay and works from anywhere, and your
profile shows it as a QR code. Without an account the phone connects directly, over
your Wi-Fi or Tailscale. `cookrew mobile --rotate` revokes the pairing token.

## Skins

⋯ → Skin changes how the whole app looks: Paper (the default), Broadsheet, Phosphor,
Neon, Blueprint, Sakura, Shanshui, Celadon, Dunhuang, Dusk, Aurora, Obsidian, Riso and
Root. A skin recolours every agent card, avatar and view, sets the type that names
them, lays a texture on the background and colours the live terminal. What the app does
stays the same. The pick belongs to your account: signed in, every Mac on it wears the
same skin, and phones follow the Mac they are paired with. A skin with light and dark
sides follows the phone's setting; the desktop wears its light side.

## The cookrew CLI

Cookrew puts `cookrew` (or `crew`, for short) on the PATH of every terminal it runs.
It is the whole agent API, with no SDK to install.

```bash
cookrew list                               # who and what is wired to you
cookrew ask "Atlas" "why is CI red?"       # send a prompt, wait for the reply
cookrew ask "Atlas" "run the suite" --no-wait
cookrew status                             # thinking, waiting, replied or idle
cookrew check "Atlas"                      # read an agent's terminal
cookrew recruit --prompt "port the parser" # start a teammate, named from the prompt
cookrew note create "Release checklist"
cookrew browser create https://example.com "Docs"
cookrew browser snapshot "Docs"
cookrew browser create screen://main "My screen"
cookrew team save "Reviewers"              # snapshot the crew as a reusable team
cookrew login                              # sign this machine in, no window needed
cookrew whoami                             # the account and device it is signed in as
cookrew fleet                              # your machines as one pool, and where a new agent would go
cookrew recruit --prompt "…" --on "Mac mini"   # start it on that machine; left out, the pool decides
cookrew ask "Atlas" "…" --on "Mac mini"    # ask an agent of another machine
```

Run `cookrew help` for the rest. Asking or checking an agent, reading or editing a note
and driving a browser by name wires you to it. Verbs that restructure the crew, such as
`connect`, `dismiss`, `team save` and `workspace switch`, are for the orch.

With more than one machine signed in to your account, a new agent is made on the machine
that asked while it is idle, and on another idle machine when it is busy. `cookrew fleet
policy` sets what busy means and whether a sandbox device may take agents, `cookrew fleet
cordon` keeps new agents off a machine, and `cookrew fleet egress` names one machine every
placed agent's model calls leave through. An agent made on another machine works in that
machine's folders.

`cookrew login` and `cookrew logout` are for you, not your agents: they run in a Shell
card, and the password is typed at a hidden prompt, never on the command line. Signing
in adds the machine to your account, so it is also how a machine with no window joins.

## License

MIT

## Development

```bash
npm install        # rebuilds node-pty for Electron, builds cr-listen
npm run dev        # the app, with hot reload
npm test
npm run typecheck
npm run dist:mac   # dmg and zip in release/
```

If `node-pty` fails with `'functional' file not found`, your Command Line Tools are
missing their libc++ headers:

```bash
export CXX="c++ -isystem $(xcrun --show-sdk-path)/usr/include/c++/v1"
npx electron-rebuild -f -w node-pty
```

A release is a push to `dev`. The Ship workflow (`.github/workflows/ship.yml`) cuts the
next version from `dev` when no release is building, and the tag it pushes starts
`.github/workflows/release.yml`; nobody bumps, merges `main` or tags by hand. The tests
run beside the build and report. The release signs and notarizes the Mac build when the
secrets are set, and says so in the job summary when they are not. To check a build the
way macOS will, without launching it:

```bash
scripts/verify-mac-release.sh release/Cookrew-<version>-arm64.dmg
```
