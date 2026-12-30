# From a crash to a fix: GlitchTip, the bridge, GitHub issues (P10)

How a crash report the person chose to send becomes one public GitHub issue, how that
issue reaches a fixing agent and a release, and where GlitchTip runs. The client side
(capture, consent, breadcrumbs, the envelope) is [CRASH-REPORTS.md](CRASH-REPORTS.md).

```
app/daemon ──(person says Send)──▶ GlitchTip ◀── reads (event:read), every 10 min ── crash-issues sweep (owner's Mac, launchd)
 report + breadcrumbs + log tail    groups by fingerprint                                 │            │
                                    reopens on a new release      GitHub issue ◀──────────┘            ▼
                                         ▲                        label crash, public summary   cookrew ask 版本经理
                                         │                                 ▲                           │ recruits a fixer
                                         └── crash-issues ship X ──────────┴── release X ◀── Refs #N ◀─┘ (crash-issues show)
                                             resolve in last broken release; milestone X, close
```

The same bridge can also run inside the registry, called by GlitchTip's alert webhook
(below); on the Mac it needs no webhook, and it is where the version manager can be told.

## The bridge (registry/src/crash-issues.ts)

**Two ways in.**

- `POST /v1/crash-alerts/<secret>`: GlitchTip's alert. GlitchTip signs nothing, so the
  URL's secret is the only check. It is 32–128 characters of `[A-Za-z0-9_-]` and compared in
  constant time; a wrong secret gets the registry's own 404. Only the issue ids are taken
  from the alert, and only from links to the configured GlitchTip and organization. The
  alert's text is not used.
- **The sweep**, every `CRASH_SWEEP_MINUTES` (10): GlitchTip's unresolved issues, newest
  first, one page of 100. It exists because GlitchTip alerts on an issue **once per alert
  rule** (`apps/alerts/tasks.py` excludes issues already notified). So these three are only
  ever found by the sweep:
  - a crash that comes back after its fix;
  - an issue past `MAX_ISSUES_PER_ALERT` in one alert;
  - an alert sent while the registry was down (GlitchTip does not retry).

**One way through.** Every id goes on one queue and is worked one at a time. The issue and
its latest event are read back from GlitchTip's API, summarized for the public, and then:

| State | What the bridge does |
|---|---|
| unknown | adopts the `crash`-labelled issue whose body carries its marker (the map was lost), else files a new issue, label `crash` |
| known, open | comments only when there is news: another version, or twice the events since its last word |
| known, closed, seen since | reopens it, adds `regression`, and says so, if the crash came from the version its **milestone** names (the fix's) or a later one. An older version leaves it closed, as does "closed as not planned" |
| GitHub says 404/410 | the issue is gone: adopt or file again, never stuck |
| first seen differs | GlitchTip started over and the id now names another crash: the old issue is left alone |
| info level, or `user-report` | not a crash: recorded, never filed |

**What is public** (`crash-issue-summary.ts`) comes only from fields too narrow to carry
anyone's text:

- the kind (`js-exception`, `go-panic`, `daemon-exit`, …) and the process;
- the exception's **type**, never its message;
- versions, shell, OS, the event count, first and last seen;
- the daemon's exit (`signal killed`);
- the 5 innermost frames of **our own code**: files under `out/`, `native/` and `src/`, and
  the app's Go packages.

A function name that could mention someone (`@`), link an issue (`#`) or break the markdown
(`` ` `` `|`) is shown as `?`. The message, the steps before the crash, the log lines and
the person's note stay in GlitchTip behind its sign-in, and the issue links there.

**Settings**, from the environment only (a flag would show in `ps`), in an EnvironmentFile
readable by root alone. Unless all five required ones are set, there is no route, and the
registry prints one line naming the missing ones:

| Variable | What |
|---|---|
| `CRASH_ALERT_SECRET` | the webhook URL's last part (`node -e 'console.log(require("crypto").randomBytes(30).toString("base64url"))'`) |
| `CRASH_GLITCHTIP_ORIGIN` | `https://crash.cookrew.dev` (GlitchTip's `GLITCHTIP_DOMAIN`) |
| `CRASH_GLITCHTIP_ORG` | the organization's slug, `cookrew` |
| `CRASH_GLITCHTIP_TOKEN` | a GlitchTip API token with **event:read** only |
| `CRASH_GITHUB_TOKEN` | a fine-grained token: repository `cookrew/cookrew-app`, **Issues: read and write**, nothing else |
| `CRASH_GITHUB_REPO` | optional, `cookrew/cookrew-app` |
| `CRASH_SWEEP_MINUTES` | optional, 10 |

The map from GlitchTip issue to GitHub issue is `<data>/crash-issues.json`. It holds ids,
issue numbers, first and last seen, counts and versions; nothing secret.

**In GlitchTip** (once):
1. Project `cookrew-desktop` → Alerts → a rule with *1 event in 1 minute*.
2. Its recipient: *General Webhook*, `https://api.cookrew.dev/v1/crash-alerts/<secret>`.
3. Profile → Auth tokens → one token with `event:read` for the bridge.

**Verified end to end** on 2026-12-04 against GlitchTip 7.0.0 in docker (OrbStack), with
the registry's real router and bridge and a GitHub stand-in:

- five reports sent with `TestSendToARealServer` (`core/crash/send_e2e_test.go`): the daemon's
  TypeError written by the real TS code, two Go panics, cookrewd's death, a person's report;
- the two panics became one issue with two events, and the breadcrumbs of both processes
  show in GlitchTip's events;
- one alert filed three GitHub issues (the person's report is not filed), and nothing
  private was in them;
- resolved in 0.7.5, the same panic from 0.7.6 was reopened by GlitchTip, and the sweep
  reopened the GitHub issue with `regression`. A second sweep said nothing.
- the bridge's token had `event:read` only, and that was enough.

## From an issue to a fix: the loop (registry/src/crash-issues-cli.ts)

The bridge runs as a job on the owner's Mac, where Cookrew and the version manager are:
`crash-issues`, bundled from `registry/src/crash-issues-main.ts`, every 10 minutes from
launchd (`registry/deploy/dev.cookrew.crash-bridge.plist`). It reads GlitchTip and is never
called by it. Its folder, `~/.config/cookrew-crash-bridge/` (mode 700), holds:

| File | What |
|---|---|
| `config.json` | `{"github":{"account":"<gh account>"},"notify":{"as":"<its card>","to":"版本经理"}}`. GlitchTip defaults to `https://crash.cookrew.dev`, organization `cookrew`, project `cookrew-desktop` |
| `glitchtip-read.token` | a GlitchTip API token with **event:read**: sweep and show. Mode 600, or it is refused |
| `glitchtip-write.token` | one with **event:write**: ship only. Mode 600 |
| `crash-issues.json`, `notices.json` | the bridge's map, and what the version manager has not heard yet |

GitHub's token is gh's, asked for on each run (`gh auth token -u <account>`) and never kept.
No GitHub Action and no secret on GitHub's side: the repository is public.

1. **Filed.** `crash-issues sweep` files `[crash] TypeError in openStore` (label `crash`) for
   each new crash of the project `cookrew-desktop` (never another project's, such as
   `cookrew-smoke`), and reopens a fixed one that came back, as in the table above.
2. **Told.** The same run tells the version manager's card of each new issue and each
   regression: `cookrew --as <card> ask 版本经理 --no-wait "<the issue, its link, how to read
   the whole report, the rules>"`. A message the card refuses (the owner is typing in it)
   waits in `notices.json` for the next run, 50 at most.
3. **Triaged and dispatched** by the version manager: it puts the crash in the note
   「版本计划」, with the version it should go into, and recruits or picks the fixing agent:
   `cookrew recruit "修崩溃 #123" --preset "Claude Code" --prompt -`. The prompt holds:
   - the issue's link;
   - the GlitchTip issue id;
   - the rules below.
4. **Read the whole report.** `crash-issues show 123` (or `show gt:<GlitchTip id>`) prints,
   on the owner's Mac only, what GlitchTip keeps of the latest event: the message, every
   frame, the steps before the crash, the daemon's log tail and a Go stack, and the person's
   note. None of it is ever pasted into the GitHub issue, a commit or a PR: they are public.
   (GlitchTip 7 drops envelope attachments, `IgnoredItemType` in its ingest schema, so the
   app also puts each attachment's text in the event's extra: `core/crash` · `withAttachments`.)
5. **Fixed** the way every lane works:
   - a branch and worktree from `origin/dev`;
   - first a test that fails the way the report does, then the fix;
   - typecheck, vitest and go test;
   - a report to the version manager with the branch, the SHA and the results.

   The commit says `Refs #123`, not `Fixes #123`: `Fixes` would close the issue the
   moment it merges, before any release has the fix.
6. **Shipped.** The version manager merges into dev and releases X as the plan says, then runs
   `crash-issues ship X --repo-dir <the repository>`. It takes the issues that the commits
   since the release before X name with `Refs #N` (or `--issues 123,124`), and for each crash
   issue:
   - **GlitchTip** resolves it in its *last seen* release, the version that still has the
     bug (the write token):
     `PUT /api/0/issues/<id>/ {"status":"resolved","statusDetails":{"inRelease":"<lastRelease>"}}`.
     GlitchTip reopens a resolved issue on an event from any release other than that one
     (`apps/event_ingest/process_event.py`). Stragglers on the buggy release stay quiet;
     X or later reopens it. Never "in X": X's own events would then never reopen it, and a
     fix that did not hold would go unseen.
   - **GitHub**: milestone `X`, a comment "Fixed in `cookrew@X`", closed as completed. The
     milestone is what the bridge compares against, so a crash from someone still on an
     older version is no regression.
   - An issue GlitchTip already saw in X or later stays open, and `ship` exits 2: the fix
     may not hold. An issue that is no crash issue (no `crash` label, no marker) is left
     alone. `--dry-run` reads everything and writes nothing.
7. **Regression.** GlitchTip reopens its issue on X's event. The next sweep reopens the
   GitHub issue with `regression` and tells the version manager, and it goes around again.

**Setting it up**, once, on the owner's Mac (after GlitchTip runs and has its tokens):

```bash
B=~/.config/cookrew-crash-bridge; mkdir -p "$B" && chmod 700 "$B"
npx esbuild --bundle registry/src/crash-issues-main.ts --format=esm --platform=node --outfile="$B/crash-issues.mjs"
# config.json as above; the two tokens (GlitchTip → Profile → Auth Tokens) in their files, chmod 600
node "$B/crash-issues.mjs" sweep --dry-run
cp registry/deploy/dev.cookrew.crash-bridge.plist ~/Library/LaunchAgents/
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/dev.cookrew.crash-bridge.plist
```

Its log is `~/.config/cookrew-crash-bridge/sweep.log` (one line per thing done or failed;
kept under 1 MB). With the job running, the registry's webhook route is optional: a new
crash is on GitHub within 10 minutes without it.

### Copilot agent tasks (owner, 2026-12-06)

With a `copilot` object in `config.json`, each sweep also hands work to GitHub's Copilot
coding agent (`https://github.com/<repo>/agents`), as a task of the account active in the
bridge's own gh config dir `~/.config/cookrew-crash-bridge/gh` (the global gh
account is left alone):

- each crash issue it files, and each regression it reopens;
- with `"ci": true` inside `copilot`, a red `ci.yml` push run on `dev` or `main` as well. Off since
  2026-12-25: 62 such tasks had been started and none merged. What still waited is dropped.

A red run gets one `ci-failure` issue per branch either way (a later red run comments on it, a
green run closes it).

`gh agent-task create -R <repo> --base dev` starts each one; the agent's pull request goes to
the version manager like any other, with `Refs #N`. The agent sees only the public issue,
never GlitchTip's report. Caps: `perDay` (5) and `perMonth` (300) tasks, UTC; past them,
or when a task can't start, it waits in `copilot.json` and goes first next sweep.

```json
"copilot": { "perDay": 5, "perMonth": 300, "base": "dev", "branches": ["dev", "main"], "workflow": "ci.yml" }
```

### A red CI goes back to the agent whose change it came with

With `"ci": { "branches": ["dev", "main"] }` in `config.json`, each sweep also reads the finished
`ci.yml` runs of those branches, and with `main` the nightly race run (`registry/src/ci-tell.ts`; which reds are new is
`scripts/ci-new-red.mjs`, which runs by itself too: `node scripts/ci-new-red.mjs --branch dev`):

- a test that was green and is red is told once, to the one agent whose commit it came with
  (`cookrew tell <card id>`): the test, the run and that agent's commits since it was green;
- whose commit it is comes from the session transcripts on this Mac (`registry/src/ci-pushers.ts`);
  nothing of them leaves it. When no one agent is left, the person gets one desktop notification;
- one test, or one type error, is one red, whichever branch and system shows it. On `main` it is
  told to nobody once `dev` has shown it fixed, and it waits, an hour at most, for the run of a
  commit on `dev` that may have mended it;
- it is told again only when that agent has pushed something since that touches the test or what it
  uses, and it failed again, three times at most. "Not mine" ends it. A red older than a day is
  left alone;
- a test ends being red only when a run shows it passing: `dev` runs the tests of what changed.
  A race night whose `native/app` process ended before the end of its tests is no green night for
  that package: the tests it never reached say nothing.

What is known is in `ci-red.json` in the bridge's folder; delete it and the next sweep learns what is
red to begin with, and tells nobody of that.

## Deploying GlitchTip: plan C (the existing EKS cluster, chosen and drafted), plan A (solis) and plan B (its own machine)

### What it is either way

- **GlitchTip 7** (`glitchtip/glitchtip`, published for amd64 and arm64; checked
  2026-12-04): web, worker and scheduler in one container (`./bin/run-all-in-one.sh`;
  GlitchTip 7 needs no Celery or second container), plus **Postgres 18** and **Valkey 9**,
  as GlitchTip's own `compose.yml` has them.
- **Measured** on 2026-12-04 (OrbStack, after a few events):

  | | |
  |---|---|
  | RAM, idle | GlitchTip 170 MiB, Postgres 75 MiB, Valkey 6 MiB: about 250 MiB |
  | Images | 640 + 500 + 142 MB: about 1.3 GB |
  | Database | 21 MB to start |

- **Size.** 2 vCPU; 2 GB RAM is enough, 4 GB is comfortable. Plan **20 GB of disk** for it:
  images 1.3 GB, the database, and nightly dumps kept a week. An event of ours is at most
  about 150 KB: two 64 KB attachments (log tail, goroutine dump) and the event. 10,000
  events in 90 days is 1.5 GB at the worst.
- **Settings** (an env file, mode 600):

  | Variable | Value |
  |---|---|
  | `SECRET_KEY` | random |
  | `DATABASE_URL` | the Postgres container |
  | `VALKEY_URL` | the Valkey container |
  | `GLITCHTIP_DOMAIN` | `https://crash.cookrew.dev` |
  | `ENABLE_USER_REGISTRATION` | `false` |
  | `ENABLE_ORGANIZATION_CREATION` | `false` |
  | `GLITCHTIP_MAX_EVENT_LIFE_DAYS` | `90` |
  | `EMAIL_URL`, `DEFAULT_FROM_EMAIL` | optional: password resets and invites only (alerts go by webhook) |

- **In front of it.** Caddy, TLS for `crash.cookrew.dev` → `127.0.0.1:8000`, no access log.
  On the ingest path (`/api/*/envelope/`) it drops `X-Forwarded-For` and `X-Real-IP`, so no
  address is stored with an event. The app sends no user and no hostname.
- **DNS.** An A record `crash` → the machine, *DNS only* (grey cloud), as `api.` and
  `models.` are. The Cloudflare token is only for doing this from a script; the owner can
  add the record in the dashboard instead.
- **Then, either plan:**
  1. `./manage.py createsuperuser` (the owner).
  2. Organization `cookrew`, project `cookrew-desktop`.
  3. The alert rule and webhook and the bridge's token (above).
  4. The registry's five `CRASH_*` variables, then restart it. Its start line must say
     `crash issues: GlitchTip alerts → cookrew/cookrew-app issues`.
  5. Labels `crash` and `regression` in the repository.
  6. The DSN into `native/crash.json`. That is a code change, shipped by the version manager
     in a release; until then reports stay on the machine.
- **Backups.** A nightly `pg_dump`, kept 7 days, copied off the machine.
- **Smoke test.** Use a second project, `cookrew-smoke`, with no alert rule: a test crash
  must not become a public issue. Then run
  `COOKREW_CRASH_E2E_DSN=<cookrew-smoke's DSN> go test -run TestSendToARealServer -v ./core/crash`
  and check that its five reports arrive with their steps. Send one crash to
  `cookrew-desktop` only when a real issue on GitHub is wanted.

### Plan C: in the existing EKS cluster, next to Grafana and Argo CD (the owner's choice, 2026-12-04)

Drafted, not deployed yet (the status is at the end of this section). Everything goes in
through the cluster's GitOps repository as one directory and one Argo CD Application;
nothing is applied by hand except its Secret, and a first `kubectl apply -k` if it has to
start before the Application exists (the repository's own bootstrap rule).

- **GlitchTip.** A Deployment with the same image pinned to a 7.x tag (7.0.0 on
  2026-12-04). It runs `./bin/run-all-in-one.sh`, requests 250m CPU and 512Mi with a 1Gi
  limit, and is probed with the image's own `python3 /code/healthcheck.py`. Plus a Service.
- **Its own Postgres 18.** A StatefulSet with 20Gi gp3 and `-c max_locks_per_transaction=512`.
  It does not share the cluster's existing Postgres: GlitchTip partitions its tables and
  wants that setting server-wide, and a crash flood must never reach another app's
  database.
- **Its own Valkey 9.** A Deployment with no volume, since it only holds a queue and a
  cache: losing it loses in-flight tasks, nothing more.
- **Ingress.** The cluster's nginx ingress class and its cert-manager cluster issuer, host
  `crash.cookrew.dev`.
- **Secret.** `SECRET_KEY`, `DATABASE_URL`, `VALKEY_URL` and the rest, created out of band
  the way the repository's other apps get theirs. Never committed.
- **Backups.** A CronJob runs a nightly `pg_dump` to S3 and keeps 7 days.
- **Argo CD.** An Application synced by hand for the first rollout (it is stateful, and
  the first migration should be watched). After that, automated, without prune. It gets the
  same notification subscriptions as the other apps, and the cluster's Prometheus and
  Grafana see its pods.
- **DNS.** One CNAME in Cloudflare, `crash` → the ingress load balancer's hostname,
  *DNS only*. cert-manager's HTTP-01 check reaches the ingress, so no Cloudflare token is
  needed. The cluster's external-dns could do it with no hand step, but only on a domain it
  manages, and the app's DSN would then name that domain in a public binary.
- **Client addresses.** Our events carry no user, so GlitchTip has no reason to keep one.
  Check one event's JSON after the first real report; if an address is there, clear
  `X-Forwarded-For` and `X-Real-IP` on `/api/*/envelope/` at the ingress (only if the
  controller allows that annotation).
- **Cost.** About 0.5 vCPU and 1 GiB on nodes already paid for, 20 GiB of gp3 (about
  $1.60 a month), cents of S3, no new load balancer: **about $2 a month**.
- **Then** the same steps as either plan above: the superuser, the organization and
  project, the alert and the bridge's token, the registry's `CRASH_*` variables, the labels,
  the DSN in a release, the smoke test.

### Plan A: on solis (Solis-Core, the EC2 machine)

Solis already runs Caddy (`models.cookrew.dev`, the gateway), the online cloud sandboxes
(E2B) and their template builds. Its disk is at **98%**, and the E2B template rebuild failed
on that at 12-04 00:24. Its instance type and volume size are not written down anywhere
this plan could read without logging in, which it did not.

1. **Make room**, with the owner choosing what goes: delete old E2B snapshots (about 7 GB).
   Better, also **grow the EBS volume by 20 GB** (gp3; *modify volume*, then `growpart` and
   `resize2fs` or `xfs_growfs`, online), so GlitchTip never competes with E2B for the last
   gigabytes.
2. Docker and compose, if not already there. GlitchTip goes in `/opt/glitchtip`, compose
   project `glitchtip`, bound to `127.0.0.1:8000`.
3. A Caddy site for `crash.cookrew.dev`, next to `models.cookrew.dev.caddy`, then reload.
4. DNS, the steps above, the smoke test.

- **Cost:** no new machine. 20 GB more gp3 is about **$1.60 a month** at $0.08/GB-month
  (us-east-1 list price; check solis's region). RAM: about 250 MiB more at rest; check
  solis's free memory under E2B load first.
- **Risk:** it shares disk, memory and CPU with live sandboxes and `models.cookrew.dev`. A
  full disk takes crash ingest and the sandboxes down together, and a GlitchTip upgrade or
  migration runs on the machine paying users are on. It is also one more internet-facing
  service on the machine that holds the gateway's and E2B's secrets.

### Plan B: its own small machine (recommended before plan C was on the table)

1. A small VM with 2 vCPU, 4 GB and 40 GB:
   - **Hetzner Cloud**, whose entry plans list at **€5.49–5.99 a month** excl. VAT
     (hetzner.com/cloud, read 2026-12-04);
   - or **AWS** `t4g.small` (arm64; GlitchTip publishes arm64 images) plus 30 GB gp3, to
     stay on AWS: on-demand about $12 a month plus about $2.40 of disk (not checked today:
     check the region's price).
2. Ubuntu LTS, SSH keys only, firewall 22/80/443, `unattended-upgrades`, Docker and
   compose, Caddy.
3. The same compose and settings as above; DNS; the steps above; nightly dumps to off-box
   storage; the smoke test.

- **Cost:** about €6–7 a month with VAT (Hetzner) or about $15 a month (AWS).
- **Why B:** solis is full and serves users. GlitchTip on its own can be resized, upgraded,
  restored or thrown away without touching a sandbox, and a crash flood cannot fill
  E2B's disk.
- **Against it:** one more machine to patch, and a small bill.

**Decided (2026-12-04):** plan C, in the cluster that already serves the registry
(`api.cookrew.dev`), beside Grafana and Argo CD. **Drafted** the same day as a pull request
on the cluster's GitOps repository (a private repository): the directory `glitchtip`
(GlitchTip 7.0.0, its own postgres 18.7 on 20Gi gp3, valkey 9.2.1, all pinned by digest;
the nginx ingress with cert-manager; a daily EBS snapshot kept 7 days) and the Argo CD
Application `glitchtip` (automated, self-heal, no prune). The bridge's GitHub token is gh's
on the owner's Mac (above), so no GitHub token goes on a server. **Still to do:**
- cluster access (an MFA session) to make the namespace and its Secret and start it;
- the CNAME `crash` → the ingress load balancer, DNS only, in Cloudflare;
- the pull request merged, and `terraform apply` in the repository's `infra/argocd-apps`;
- the superuser made at first start, its password kept in the owner's login keychain;
- the organization, the two projects and the two tokens, then the DSN in
  `native/crash.json` for the next release.
