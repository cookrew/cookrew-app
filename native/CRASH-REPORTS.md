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
   own report by pid).
3. **Ask.** At start, and the moment the daemon dies, the sheet shows the newest report: *View report*
   is exactly what will be sent; optional words; *Send report* / *Don't send*; *Next time: Ask each
   time · Always send · Never ask* (`crash-reports/prefs.json`). ⋯ → *Report a problem…* sends an info
   event with the person's words.
4. **Send.** One Sentry envelope (event, attachments, `user_report` joined by event id) to
   `https://<host>/api/<project>/envelope/`. Sent reports move to `crash-reports/sent/`, and the
   daemon counts them once as `crash_reported`.

Electron builds write reports too (same `src/main`) but have no sheet; the MyGo app on the same
`~/.cookrew` picks them up (environment `electron`).

## DSN

- Build default: `native/crash.json` → `{"dsn": "https://<public key>@crash.cookrew.dev/<project id>"}`.
  Empty (today) = reports stay on the machine and *Send report* is disabled with a note.
- Runtime override: `COOKREW_CRASH_DSN` (set-but-empty also means local only).
- The DSN's key is public by design (it can only post events); no secret ships in the client.
- `release` = `cookrew@<version>`, `environment` = `mygo` | `electron`. Go symbols / dSYM: later.

## Deploying GlitchTip on solis

- **Containers** (official compose): `glitchtip/glitchtip` web (uWSGI, `:8000`), the same image as a
  worker (`./bin/run-celery-with-beat.sh`), `postgres:16`, `valkey/valkey:8` (or redis). Optionally a
  migrate one-shot (`./manage.py migrate`). ~1 GB RAM total is enough at our volume; 2 vCPU.
- **Storage:** a Postgres volume (events and attachments live in the DB; plan a few GB, set
  `GLITCHTIP_MAX_EVENT_LIFE_DAYS=90`), and a small volume for uploads (`/code/uploads`) if source
  maps / debug files come later. Back up the Postgres volume.
- **Domain:** e.g. `crash.cookrew.dev` → solis, TLS at the reverse proxy (Caddy/nginx) to `:8000`.
  `GLITCHTIP_DOMAIN=https://crash.cookrew.dev`. Only `/api/<id>/envelope/` needs to be public for
  clients; the UI can sit behind the same host with sign-up closed.
- **Env:** `SECRET_KEY` (random), `DATABASE_URL`, `REDIS_URL`, `GLITCHTIP_DOMAIN`,
  `DEFAULT_FROM_EMAIL` + `EMAIL_URL` (alerts), `ENABLE_USER_REGISTRATION=False`,
  `ENABLE_ORGANIZATION_CREATION=False`, `CELERY_WORKER_AUTOSCALE=1,3`.
- **Privacy at the edge:** the proxy should not pass the client's address to GlitchTip (drop
  `X-Forwarded-For` / `X-Real-IP` on the ingest path), so no IP is stored with an event; the app sends
  no user, no hostname.
- **Then:** create org + project "cookrew-desktop", copy its DSN into `native/crash.json`, ship.
  Smoke test (the unit tests only ever hit a fake): run a `-sandbox` build with
  `COOKREW_CRASH_DSN=<dsn>`, ⋯ → Report a problem… → Send, and check the event and its
  feedback in the UI (confirm GlitchTip shows the `user_report` item; older versions may only list it
  under User Feedback).
- **Issues / fixes:** GlitchTip groups by fingerprint and alerts on new issues / regressions by email
  or webhook. It does **not** file GitHub or Linear issues itself (that is Sentry's integration); for
  that, point a webhook alert at a small bridge (or a GitHub Action via `repository_dispatch`).
