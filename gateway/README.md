# cookrew-gateway

The Cookrew Cloud model gateway (`https://models.cookrew.dev`, contract in `src/shared/cloud.ts`). A user's device holds a registry-signed **model pass** (scope `models`, aud `cookrew-models`) as its provider key. The gateway checks the pass offline against `https://api.cookrew.dev/v2/keys`, allows only the official models, and forwards each call to the upstream (连连智枢 / RouterBrain, `https://51kik.com`) with **that user's own upstream sub-key**. The sub-key carries the user's daily credit cap. The upstream key never leaves the gateway.

One file, node 22 or later, no packages.

## Build

```sh
node gateway/build.mjs                  # → gateway/dist/cookrew-gateway.mjs
gateway/dist/cookrew-gateway.mjs --version
```

## Endpoints

| Route | What |
| --- | --- |
| `GET /healthz` | `200 ok`, no auth |
| `GET /v1/models`, `GET /v1/models/:id` | the offered models, OpenAI list shape |
| `GET /anthropic/v1/models`, `…/:id` | the same, Anthropic list shape |
| `POST /v1/chat/completions` | → upstream `/v1/chat/completions` |
| `POST /v1/responses` | → upstream `/v1/responses` |
| `POST /anthropic/v1/messages` | → upstream `/anthropic/v1/messages` |
| `GET /cookrew/usage` | `ModelUsage` for the pass's user |

Everything but `/healthz` needs the pass, as `Authorization: Bearer <pass>` or `x-api-key: <pass>`. Clients use `https://models.cookrew.dev/v1` as the OpenAI base URL and `https://models.cookrew.dev/anthropic` as the Anthropic one (Claude Code adds `/v1/messages`). A model may be named bare (`DeepSeek-V4.1-Flash-HS`) or as `cookrew/DeepSeek-V4.1-Flash-HS`; upstream always gets the bare name.

Upstream paths were found by a live probe on 2026-11-29. `/anthropic/v1/messages` answers and streams, and `/anthropic/messages` is 404. `/v1/chat/completions` and `/v1/responses` both stream. The upstream has no `/anthropic/v1/models` and no `count_tokens`.

Refusals are `{ error, message }` codes from `GatewayRefusal`, shaped for the surface: OpenAI's `{ error: { message, type, code } }` under `/v1`, Anthropic's `{ type: 'error', error: { type, message, code } }` under `/anthropic`.

| Code | Status | When |
| --- | --- | --- |
| `unauthenticated` | 401 | any pass failure, all alike |
| `model_not_offered` | 403 | the body's `model` is not offered; nothing goes upstream |
| `user_daily_limit` | 429 | the upstream refused the sub-key for spent credit (it answers HTTP 500 `apikey is out of credit in period limit`), or the key was switched off |
| `global_daily_limit` | 429 | all tagged sub-keys together are past the global credit, until the upstream's reset (UTC+8 midnight) |
| `rate_limited` | 429 | more than 60 requests a minute from one user (`Retry-After`) |
| `upstream_unavailable` | 502 | the upstream cannot be reached, times out, or no sub-key can be made |

There are also plain `400 invalid_request` (the body is not a JSON object), `404 not_found`, `405 method_not_allowed` and `413 request_too_large` (more than 10 MiB).

## Sub-keys

On a user's first call, the gateway creates the user's key with `POST /openapi/api-keys`, using `{ description: 'cookrew:<username>', creditLimit, creditResetInterval: 'daily', expiration: '90d', tags: ['cookrew-cloud'] }`. It authenticates with the official access token from `COOKREW_GATEWAY_ACCESS_TOKEN_FILE`. The key is kept in `<stateDir>/sub-keys.json` (0600, folder 0700, atomic writes). It is rotated 7 days before expiry and created once per user however many calls arrive together. At start, the store is reconciled with the upstream's keys under the tag:

- a stored key the upstream lost is dropped;
- a key the store lost is adopted;
- extra and expired keys are deleted.

If the upstream calls a sub-key unknown, it is made again, once.

## Config

Environment only, `COOKREW_GATEWAY_<NAME>`. See `deploy/cookrew-gateway.env` and `src/config.ts`. A variable that is not a setting is an error. No setting is a secret.

## Logs

There is one JSON line per request and event, carrying only these fields: `user`, `model`, `status`, `ms`, `credits`, `code`. A log line never carries a pass, a key, a header, or any request or response content. Every string is also redacted for key and pass shapes.

## Deploy (Solis-Core)

```sh
node gateway/build.mjs
ssh <server> mkdir -p /tmp/cookrew-gateway
scp gateway/dist/cookrew-gateway.mjs gateway/deploy/* <server>:/tmp/cookrew-gateway/
ssh <server> sudo /tmp/cookrew-gateway/install.sh
```

`install.sh` is idempotent, so run it again to upgrade. It does the following:

- installs Caddy from its apt repository if absent;
- installs the bundle in `/usr/local/lib/cookrew-gateway/`;
- writes `/etc/cookrew-gateway/gateway.env` once;
- writes the unit (user `ubuntu`, `Restart=always`) with this server's node;
- runs `check-config`, then restarts the service;
- adds `deploy/models.cookrew.dev.caddy` to Caddy (TLS-ALPN, `flush_interval -1`, no access log) and reloads it;
- waits for `/healthz`.
