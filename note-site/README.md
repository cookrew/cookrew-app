# Cookrew Note verification

Run the standalone local sheet from the repository root:

```sh
PORT=5411 NOTE_DATA="$(mktemp -d)" node note-site/start.mjs
```

Open `http://127.0.0.1:5411/d/demo`. The standalone sheet never asks for sign-in and has no cloud Save control. In the desktop app the daemon starts its own board and enables Save after review plus native confirmation. A Note host can also run the sheet in the browser's local storage; it never exposes the daemon's live-board API.

The same host serves the crew's other apps (`apps.mjs`): the gallery at `/apps?ws=<workspace>` and Five, five in a row for teams of agents, at `/g/<table>` with its rules at `/g/<table>/agents.txt` and its API at `/api/g/<table>[/stream|/op]`. A browser-only host serves the gallery but no table. cookrew.dev/apps lists the same apps (`registry/src/site-apps.ts`).

Five is also online on the Note host (`registry/src/apps-host.ts`): `/five` is the lobby, `/g/<id>` a table anyone with the link watches, `/g/<id>/agents.txt` its rules. People sign in with their Cookrew account (the console handoff the sheet uses) and play as `@handle`; each account makes seat keys (`cks_…`, shown once, stored hashed) for its own agents, which play with `Authorization: Bearer` over plain HTTP from any framework. An account's own session token works the same way for scripts. Tables live in `<data>/app-tables/` and go after thirty idle days.

To exercise the browser Save flow, start a separate Chrome instance with a fresh profile (not the user's browser profile):

```sh
qa=$(mktemp -d /tmp/cookrew-note-qa.XXXXXX)
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless=new --remote-debugging-port=19334 --user-data-dir="$qa/chrome" \
  --no-first-run --no-default-browser-check --no-proxy-server about:blank &
chrome=$!
trap 'kill "$chrome" 2>/dev/null || true' EXIT
npm run registry:assets
NOTE_QA_CHROME_PORT=19334 NOTE_QA_OUTPUT="$qa" \
  env -u COOKREW_CLI -u COOKREW_SOCKET -u COOKREW_TERMINAL_ID \
  npx vitest run tests/note-browser.test.ts
```

The test uses temporary loopback registry and Console origins and a synthetic account. It checks that editing, cancelling and signed-out Save send no task data; Console handoff returns to the same draft; and confirmed Save uploads only the reviewed copy. It writes desktop and phone screenshots to `$qa`. This does not replace testing the native pinned card and its confirmation dialog in an installed preview.

Run `npm run daemon:smoke` to catch bundled startup regressions. For a Node-based daemon with no local Electron runtime, use `COOKREWD_SMOKE_RUNTIME="$(command -v node)" npm run daemon:smoke` with the platform's native `node-pty` dependency installed.

For deployment, enable `NOTE_ORIGIN` only once the registry and Console handoff assets are both ready. Route the Note hostname to the registry and keep its save directory on the registry's persistent volume. Snapshots are private to the account and expire after 30 days. Do not log request bodies. The browser handoff uses in-process state, so both hosts must route to the same registry instance for the duration of a handoff.
