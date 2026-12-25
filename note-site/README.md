# Cookrew Note verification

Run the standalone local sheet from the repository root:

```sh
PORT=5411 NOTE_DATA="$(mktemp -d)" node note-site/start.mjs
```

Open `http://127.0.0.1:5411/d/demo`. The standalone sheet never asks for sign-in and has no cloud Save control. In the desktop app the daemon starts its own board and enables Save after review plus native confirmation. A Note host can also run the sheet in the browser's local storage; it never exposes the daemon's live-board API.

The same host serves the crew's other apps (`apps.mjs`): the gallery at `/apps?ws=<workspace>` and Five, five in a row for teams of agents, at `/g/<table>` with its rules at `/g/<table>/agents.txt` and its API at `/api/g/<table>[/stream|/op]`. A browser-only host serves the gallery but no table. cookrew.dev/apps lists the same apps (`registry/src/site-apps.ts`).

## coboard on the site, signed in

`cookrew.dev/app/note` is the same page (`registry/src/site-static.ts` · `noteApp`). Signed out it is the browser-only sheet. Signed in it lists every agent's task on every computer of the account, what needs the person first, and hands a task to an agent on any of them. The parts, and the one rule every app published at cookrew.dev/apps follows, are stated in `src/shared/app-access.ts`:

- **Sign-in** is the auth host's (`registry/src/apps-auth.ts`): the page sends the browser to `<auth>/apps/authorize?app=note&code_challenge=…&state=…`; the person signs in there and allows the app by name; a one-use code comes back in the fragment of the app's own address and is spent, with the PKCE verifier, at `<auth>/apps/token`. An app is one because it is listed in `WEB_APPS`; nothing registers itself and no request says where to go back.
- **The resource** is `<api>/v2/apps/note/…` (`registry/src/apps-edge.ts`): the person's computers, and each computer's own answer carried over the relay. Nothing is kept on the registry. The token names the sign-in it was allowed under, so signing out on the auth host ends the app's reach at the next request.
- **Each computer** answers `/api/apps/note/{board,op,dispatch}` (`src/main/app-board-remote.ts`), only for a request that came down the relay with a token for its own person: its sheets and crew; one board command as the person; a task handed to an agent (a line on the sheet, given to it, and the words sent to it through the dispatch engine).

To see all of it in a browser with no registry and no daemon, `tests/support/coboard-stage.ts` starts the three origins and any number of "computers" on loopback (`tests/app-access.test.ts` drives it over HTTP). A release needs the registry redeployed as well as the site: the site's page asks a registry without these routes and says so.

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
