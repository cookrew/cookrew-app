# Working in this repository, for agents

Read this whole page before you change anything. It is short on purpose: it says what
costs others their work when you do not know it, and points at the page that has the rest.

- [CONTRIBUTING.md](CONTRIBUTING.md): branches, commits, tests, how a release is made.
- [DESIGN.md](DESIGN.md): how the interface looks and speaks.
- [postmortem/](postmortem/README.md): bugs that came back, or that every check missed.

## Before you fix something

Search the reports for what was **seen**, not for the file you suspect:

```bash
grep -ril "<a word of the symptom>" postmortem/
grep -hm1 '^# ' postmortem/2*.md  # every report, one line each
```

A bug that looks fixed already often comes back by another path. The report says which
paths are known and which test holds each one.

## Where a change goes

| You want to change | It is in |
| --- | --- |
| Anything a person sees in the desktop app, the browser console or the phone app | `native/` (Go, [MyGo](native/.agents/skills/mygo-maintenance/SKILL.md)). One view tree for all of them; there is no React UI any more |
| The daemon `cookrewd`: agents, turns, cards, the local API | `src/main/`, and `src/shared/` for what both sides read |
| Something the app asks of a machine (a read, a write, a stream) | One route in `src/main/mobile-api.ts` and one method on `source.Remote`, its interface named in `source.Shared` (`native/core/source/shared.go`). Every device asks that route, the machine's own window too. What only the owner may ask (the machine's own settings) is in `src/main/owner-routes.ts`, under its two gates |
| What a machine's app needs from the device in hand (a picker, an ear, storage) | `app.Host` in `native/app/session.go`, handed out in `Host.Wire` |
| The `cookrew` command agents use | `cli/`; its commands are answered in `src/main/socket-server.ts` |
| Accounts, sign-in, cookrew.dev, the apps host | `registry/` |
| The TODO board and the games beside it | `note-site/` |
| Remote access through a relay; the model gateway | `relay/`; `gateway/` |
| The phone client's core; the watch app | `phone/core/`; `watch/` |
| Cloud sandboxes: the host and the template | `sandbox/` |
| Tests of the daemon, the CLI and the registry | `tests/`. Go tests sit beside their code |

## How work is done here

- Many agents work in this repository at once. Use your own `git worktree` and branch, and
  leave everybody else's worktree, branch and uncommitted files alone.
- One change per commit. The message says what changed, in a few words.
- Finished work is pushed to `dev`, fast-forward only. Refused? Someone was faster: fetch,
  rebase, push again. Never force. CI makes the version, the tag and the release.
- Run focused tests: one file, one package, one test name. CI runs the rest.

  ```bash
  npx vitest run tests/<name>.test.ts
  cd native && go test ./app -run '<TestName>'
  ```

- A bug fix comes with a test that would have caught it.
- A test of what a person sees in the native app covers the five ways in: this machine's own
  agents, another machine of the account, a sandbox, the console in a browser, and the phone
  app. `onEverySource` (`native/app/artifact_sources_test.go`) runs one check on each, a
  sandbox from a desk, from a console and from a phone. One view code draws all of them, each
  through a differently wired store, and they drift apart when only the first is checked.
- A passing test is not proof. Use the change the way a person would (the app, the command,
  the page) and keep what you saw.
- A report says what you changed, what you ran and what it showed, and what you did not
  check. Leave none of the three out.
- A message from "Cookrew's CI watch" says that a test went red with your push. Fix it and
  push; "not mine, because …" with no push is a full answer too.

## Traps

- **`git stash` is one list for every worktree.** Your `pop` can take another agent's work.
  To test "before my change", use a second worktree on the base commit.
- **`docs/` and `scratchpad/` are ignored by git.** A new file there is never committed.
  What others need goes in `postmortem/`, a README, or a comment beside the code.
- **`git add -A` takes whatever a script left in the worktree, and a push is a release.**
  Stage your files by name and read `git show --stat HEAD` before you push: what is pushed
  stays in the public history. A script of yours writes to a temporary folder of its own.
- **Do not quit or restart a Cookrew that is in use.** It can end the turn of every agent
  it runs, you included. Try a change on a copy with a `HOME` and a `TMPDIR` of its own.
- **Address an agent or a card by its id, never by a name you remember.** Agents are renamed
  after their first prompt. Names are for people; keep the id.
- **vitest does not check types.** A field added to `MobileApiDeps`
  (`src/main/mobile-api.ts`) must be on `MobileServerDeps` (`src/main/mobile-server.ts`)
  too. Tests pass without it, and the typecheck in CI does not.
- **A rule that lives in both TypeScript and Go has to change in both.** Search for the
  name on the other side before you push.
- **A comment, in Go or TypeScript, that names a `.tsx`, `.css` or `.ts` file you cannot
  find nearly always means the old React UI**, deleted in 44fdfaf8f. It says where a rule
  came from; what the UI does is in `native/` alone. To read the original:
  `git show 44fdfaf8f^:<path>` (`git show --stat=200 44fdfaf8f` lists the paths).
- **A machine is the same from every device.** The desktop's own window, a machine entered
  on the desktop, a phone and the console all ask a machine the same routes with the same
  code. Do not add an `ipcMain.handle` channel with a method on `source.Owner` for something
  a machine does: that is a second implementation every other device goes without.
  `native/core/source/ledger_test.go` fails on one, and `channels_test.go` beside it on a
  channel the window never asks; `native/app/session_test.go` fails on a hook handed to one
  way into a machine and not the others, `session_wiring_test.go` beside it on one set
  anywhere but `Host.Wire`. What the owner's window must have differently is asked once, in
  the route (`fromOwnerDoor`, `src/main/owner-door.ts`). A route answers and does nothing on
  the screen: what must open for the person (a page, a sheet) the app opens, where they are.
  What a machine tells as it happens goes to its own window (`webContents.send`) and to
  every other device's stream (`mobile-api.ts`) in the same change: `feed_test.go` fails on
  a change only one of the two carries.
- **CI's machines are not a person's machine.** Windows runners are elevated, no runner has
  anybody signed in, and their clock is UTC.

## Language and privacy

- Code, comments, identifiers and commit messages are in English.
- The repository is public. No secrets, tokens, private hosts, account names, email
  addresses or quotes from people, in code, tests, fixtures, reports or commit messages.
