# The side copy beside the app in use: what was checked (2026-12-02, 12:40–13:20)

Bundle: `release-side/Cookrew MyGo.app`, 0.7.0, built by `npm run dist:mac:side`
(see README.md here). Machine: this Mac, with **/Applications/Cookrew.app 0.6.111
(Electron) running the owner's own work**.

## Isolation — what each instance keeps to itself

| | app in use (`/Applications/Cookrew.app`) | side copy (`Cookrew MyGo.app`) |
|---|---|---|
| bundle id | `dev.cookrew.app` | `dev.cookrew.app.side` |
| daemon userData | `~/Library/Application Support/cookrew` | `…/cookrew-side/userdata` |
| **state root** | `~/.cookrew` | `…/cookrew-side/cookrew` (`COOKREW_HOME`) |
| account | `@anvztor` (11-25, never written by a QA run) | `@qa…` (a test account made per run) |
| skin, launch settings | `~/.cookrew/{skin,launch-settings}.json` | `…/cookrew-side/cookrew/{skin,launch-settings}.json` |
| workspaces | `~/.cookrew/workspaces` | `…/cookrew-side/cookrew/workspaces` (its own) |
| machine keys / certs | `~/.cookrew/machine-keys.json`, `certs/` | `…/cookrew-side/cookrew/{machine-keys.json,certs/}` — its own CA |
| caller keys, socket | `~/.cookrew/…` | `…/cookrew-side/cookrew/…` |
| herdr session | `~/.config/herdr/sessions/cookrew` | `…/cookrew-side/herdr/cookrew.sock` — its own server |
| phone ports | 8639 / 8643 | 8649 / 8653 |
| `cookrew://` | declared, default handler | **not declared** (the graft drops `CFBundleURLTypes`) |
| updates | its own | none: `COOKREWD_UPDATES` is only set for the app in use |
| single-instance lock | `Cookrew` | `Cookrew MyGo` |

Both ran at once: the app in use kept its four processes and its window (shot 02), the
side copy opened its own (shot 01). `~/Library/Application Support/Cookrew` kept mtime
08:32 — the side wrote nothing there. The owner's `~/.cookrew/{account,machine-keys,agents,skin,launch-settings}.json`
were byte for byte identical before and after every run (the QA test asserts this).

## Account: registration → login, on the side copy

`TestSideCopyQA` (`native/core/daemon/side_qa_test.go`) drives the **packaged bundle's own
daemon** (`app.asar/out/daemon/index.js`, through `Bundle.Side`'s isolation) over the owner
link, against `native/packaging/qa-side-registry.ts` — a real registry, password-only
(`secondStep: 'legacy'`), on loopback with a database of its own. No account of the owner's
is touched, and no account is made on the real cookrew.dev.

```
registering qaf09ed3 on http://127.0.0.1:63432
claim → {"ok":true,"value":{"displayName":"qaf09ed3", …}}
a second device meets the ladder: {"ok":false,"reason":"second_factor","step":{"pending":…}}
resumeCode → {"ok":true,"value":{"displayName":"qaf09ed3", …}}
the second device is @qaf09ed3, its own state root: …/001/cookrew/account.json
the side copy's account: ~/Library/Application Support/cookrew-side/cookrew/account.json
app in use untouched: ~/.cookrew/machine-keys.json
app in use untouched: ~/.cookrew/agents.json
app in use untouched: ~/.cookrew/account.json
status: {"username":"qaf09ed3","sessionExpired":false,"workspacesReachable":true, …}
PASS
```

The app itself, restarted on that state root, carries the account in its header (shot 04:
the "QA" avatar beside "My Workspace") — a different account from the app in use's.

## Not checked / limits

- **Driving the app's own window** was not possible from this shell: with the app in use
  frontmost, macOS never activated the side copy (no AX window, and posted clicks and keys
  never reached it), so the registration above runs through the packaged daemon rather than
  a typed form. The window is proven by its own `Window.CapturePage` (`COOKREW_TEST_HOOKS`).
- Magpie's forwarder stays on 3428 (one port by protocol), so the side copy reports
  "another program holds port 3428" while the app in use runs. By design, not a defect.
- Not done here: a real account on the real registry (test accounts only), notarized
  signing (local ad-hoc), and the Windows/Linux builds.
