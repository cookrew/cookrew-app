# Crash reports and usage counts (P10)

Two pipes, kept apart on purpose:

| | Usage counts | Crash reports |
|---|---|---|
| What | daily counts of 10 core actions (`src/shared/usage-events.ts`) | one failure: Sentry event, available stack text, both processes' last steps (breadcrumbs) and up to 200 filtered daemon log lines |
| Consent | the ⋯ "Usage data" row (default on in packaged builds), `COOKREW_TELEMETRY=0` | asked **every time** in the sheet, unless the person picked *Always send* |
| Goes to | our registry, `POST /v1/usage` (allowlist, sums only) | our Sentry-compatible server (GlitchTip), by DSN |
| Code | `src/main/usage.ts`, `registry/src/usage-{counts,routes}.ts` | `src/main/crash-{report,trail}.ts`, `src/shared/crash-trail.ts`, `native/core/crash`, `native/app/crash_sheet.go` |

## The steps before a crash (breadcrumbs)

Each process keeps its own last steps in `<COOKREW_HOME>/crash-reports/breadcrumbs/`:

| File | Written by | Steps (closed lists) | Fields |
|---|---|---|---|
| `daemon.jsonl` | the daemon, at every usage count (`usage.ts · add` → `crash-trail.ts · note`) | the 10 usage events | none |
| `app.jsonl` | the MyGo app (`crash_desktop.go · crashNote` → `core/crash · Note`) | `app_started`, `daemon_started`, `daemon_exited`, `power`, `open_url`, `second_instance`, `quit`, `relaunch` | `daemon_exited`: `code`, `signal`; `power`: `state`; `open_url`: `scheme` (`cookrew`, `cookrew-machine` or `other`, never the link) |

- **On disk at once.** One `{"t": <ms>, "e": <name>, "d": <fields>}` line per step, appended with one
  write the moment it happens, so a process killed the next instant (SIGKILL, OOM) has already left
  it. A line torn by that death is skipped when read. Each run starts its file empty; a file is cut
  back to its newest 100 steps whenever it reaches 200 lines.
- **Nothing but names.** A step is a name on its process's list and that name's fields, each a word of
  at most 40 of `[A-Za-z0-9_.[]-]` or a whole number. Anything else in a line (another name, another
  field, a path, a URL) is dropped on write and again on read. The app's fields are redacted before
  they are written.
- **In every report.** Both processes' steps from the **30 minutes** before the report, at most **100**,
  in time order (the app's first at a tie), become the event's `breadcrumbs` (`category`: `daemon` |
  `app`). They are part of the event, so they pass the same redaction, show in *View report*, and
  leave only inside a report the person sends. Who adds them:
  - daemon `uncaughtException` / `unhandledRejection` → the daemon (`crash-report.ts · capture`);
  - Go panic, *Report a problem…* → the app (`core/crash · beforeSend`);
  - the daemon dying too hard to write anything (a signal, an OOM) → the app reads `daemon.jsonl`
    from disk (`DaemonExit`); a daemon report without steps (an older daemon) gets them there too;
  - an unclean exit found at the next start → the app reads both trails **before** this run resets
    them, and the 30 minutes end at that run's newest step, not now.
- **One set of rules, two copies.** `src/shared/crash-trail.ts` ≡ `native/core/crash/trail.go`, held to
  `tests/fixtures/crash-trail-cases.json` (lists, limits, torn lines, ordering, window).
- **The usage switch does not gate them.** The steps never leave on their own; they go only inside a
  crash report, under that report's consent (asked each time, or *Always send*), and the sheet's text
  says they are there. To make *Usage data off* drop them as well, gate `note` on the switch in
  `index.ts` (one line).

## Crash pipeline

1. **Capture, locally.** The daemon: `process-guards.ts` → `crash-report.ts` (@sentry/core event + V8
   stack parser). The MyGo app: `core/crash` (sentry-go). Both funnel every event through a
   `beforeSend` that redacts (`src/shared/crash-redact.ts` ≡ `core/crash/redact.go`, held to
   `tests/fixtures/crash-redact-cases.json`), writes `<COOKREW_HOME>/crash-reports/<event id>.json`,
   and returns null. The Go SDK has no DSN and a transport that goes nowhere.
2. **What is caught.** Daemon `uncaughtException` / `unhandledRejection` (≤3 a run); Go panics (main's
   recover with a redacted goroutine dump); an unclean exit (the `running.json` mark survived,
   including worker panics that bypass main's recover); the daemon ending on its own (exit code / signal, joined to its
   own report by pid). **Not** a daemon that declines to start: exit 78 (`EXIT_REFUSED`,
   `src/main/daemon/exit-refused.ts` = `core/daemon · ExitRefused`: not isolated where it must be, or launched from a
   pane of its own session) writes no report; the window's sheet says *Cookrew didn't start* in the daemon's own words,
   the last lines of its stderr (`crash_desktop.go · refusalOf`). Crash issue #141 was such a refusal, then with exit 1.
3. **Ask.** At start, and the moment the daemon dies, the sheet shows the newest report: *View report*
   is exactly what will be sent; optional words; *Send report* / *Don't send*; *Next time: Ask each
   time · Always send · Never ask* (`crash-reports/prefs.json`). ⋯ → *Report a problem…* sends an info
   event with the person's words.
4. **Send.** One Sentry envelope (event, attachments, `user_report` joined by event id; each
   attachment's text is in the event's extra too, since GlitchTip 7 drops attachment items) to
   `https://<host>/api/<project>/envelope/`. Sent reports move to `crash-reports/sent/`, and the
   daemon counts them once as `crash_reported`.

Electron builds write reports too (same `src/main`) but have no sheet; the MyGo app on the same
`~/.cookrew` picks them up (environment `electron`).

## DSN

- Build default: `native/crash.json` → `{"dsn": "https://<public key>@crash.cookrew.dev/<project id>"}`.
  Empty (today) = reports stay on the machine and *Send report* is disabled with a note.
- Runtime override: `COOKREW_CRASH_DSN` (set-but-empty also means local only).
- Only a build the release pipeline made uses the build default: its packaged version (`-ldflags` or the bundle's Info.plist) must be a tag `x.y.z` or a preview `x.y.z-preview.<UTC minute>` (`pipelineVersion`, the same pattern as the bridge's `PIPELINE_VERSION`). Any other build (a demo copy, `-dev`, a source build) keeps its reports here, and the sheet says "This build doesn't send reports (not a release)". `COOKREW_CRASH_DSN` still applies to any build. Crash issue #141 was reopened by a demo copy's report.
- The DSN's key is public by design (it can only post events); no secret ships in the client.
- `release` = `cookrew@<version>`, `environment` = `mygo` | `electron`. Go symbols / dSYM: later.

## Deploying GlitchTip, and crashes into GitHub issues

[CRASH-ISSUES.md](CRASH-ISSUES.md) covers:

- **Where GlitchTip runs:** GlitchTip 7 is one container, plus Postgres and Valkey,
  measured at about 250 MiB at rest. Plan C, the owner's choice, puts it in the existing
  EKS cluster next to Grafana and Argo CD; plans A (solis) and B (its own machine) are
  kept for the record.
- **The crash bridge** (`registry/src/crash-issues.ts`): GlitchTip's alert webhook and a
  sweep file one public GitHub issue per fingerprint. The issue holds a summary only, is
  reopened on a regression, and judges that against the fix's milestone.
- **The flow** from an issue to a fixing agent and a release.

To check a deployment end to end:
`COOKREW_CRASH_E2E_DSN=<dsn> go test -run TestSendToARealServer -v ./core/crash`.
