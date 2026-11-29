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

Everything but `/healthz` needs the pass (see Passes), as `Authorization: Bearer <pass>` or `x-api-key: <pass>`. Clients use `https://models.cookrew.dev/v1` as the OpenAI base URL and `https://models.cookrew.dev/anthropic` as the Anthropic one (Claude Code adds `/v1/messages`). A model may be named bare (`DeepSeek-V4.1-Flash-HS`) or as `cookrew/DeepSeek-V4.1-Flash-HS`; upstream always gets the bare name.

Upstream paths were found by a live probe on 2026-11-29. `/anthropic/v1/messages` answers and streams, and `/anthropic/messages` is 404. `/v1/chat/completions` and `/v1/responses` both stream. The upstream has no `/anthropic/v1/models` and no `count_tokens`.

Refusals are `{ error, message }` codes from `GatewayRefusal`, shaped for the surface: OpenAI's `{ error: { message, type, code } }` under `/v1`, Anthropic's `{ type: 'error', error: { type, message, code } }` under `/anthropic`.

| Code | Status | When |
| --- | --- | --- |
| `unauthenticated` | 401 | any pass failure, all alike |
| `model_not_offered` | 403 | the body's `model` is not offered; nothing goes upstream |
| `user_daily_limit` | 429 | the user's worst case does not fit their day in the ledger; or the upstream refused the sub-key (HTTP 500 `apikey is out of credit in period limit`, or the key was switched off) |
| `global_daily_limit` | 429 | the call does not fit everyone's day in the ledger, until the upstream's reset (UTC+8 midnight) |
| `rate_limited` | 429 | more than 60 requests a minute, or more than 4 calls at once, from one user (`Retry-After`) |
| `upstream_unavailable` | 502 | the upstream cannot be reached or times out, no sub-key can be made, or the upstream refused a sub-key the key API still shows as live |

The gateway also answers some plain HTTP errors:

- `400 invalid_request`: not JSON, a field the route does not take, or upstream state (`previous_response_id`, `conversation`, `store: true`, `background: true`, `container`, `mcp_servers`);
- `404 not_found` and `405 method_not_allowed`;
- `413 request_too_large`: more than 10 MiB;
- `503 busy`: more than 32 calls at once, the buffered-bytes budget is spent, more than 20 new sub-keys this minute, or the ledger cannot be written.

What crosses the gateway:

- Of the client's query, only `?beta=true` on messages.
- Of its headers, only `content-type`, `accept`, `anthropic-version` and known `anthropic-beta` values.
- Back from the upstream, an allowlist of headers, less any that `Connection` names, with keys scrubbed from them and from error bodies.
- `/v1/responses` always goes upstream with `store: false`.

## The ledger (both daily caps)

`<stateDir>/ledger.json` is the authority. It is 0600, written atomically with fsync, and keyed by the upstream's day (UTC+8) and username.

**Reserve.** Before a call goes upstream, it reserves its worst case: (body bytes / 2, at least 1) input tokens at the input price, plus its `max_tokens` / `max_completion_tokens` / `max_output_tokens` at the output price. A body without one gets 8192 written in. The call is admitted only if the user's settled + reserved + this fits the user's daily credit, and everyone's fits the global credit.

**Settle.** After the call, the reservation is settled from the answer's usage (OpenAI and Anthropic shapes, streaming included). If the answer gives no usage, it is settled at the reservation. An upstream refusal costs nothing.

**Recover.** A reservation left by a crash is settled at its full amount once it is 15 minutes old.

**Fail closed.** If the ledger cannot be written, nothing is admitted.

**Cross-check.** The sub-key's `creditLimit` stays as a backstop. The upstream's own per-minute count is a cross-check that only raises the ledger (logged as `ledger_drift`). It is not believed in the first 15 minutes after the reset.

**Prices** are credits per token (`COOKREW_GATEWAY_PRICES`). For DeepSeek-V4.1-Flash-HS they are 1 input and 4 output, the list price from `https://51kik.com/v1/models` (`pricing.prompt` / `pricing.completion`, 2026-11-29). The discounted 0.56 / 2.24 are not used, because nothing shows which of the two the account is charged.

## Sub-keys

On a user's first call (at most 20 new keys a minute), the gateway creates the user's key with `POST /openapi/api-keys`, using `{ description: 'cookrew:<username>', creditLimit, creditResetInterval: 'daily', expiration: 'never', tags: ['cookrew-cloud'] }`. The upstream accepts `never` (probed 2026-11-29). It authenticates with the access token from `COOKREW_GATEWAY_ACCESS_TOKEN_FILE`.

The key is kept in `<stateDir>/sub-keys.json`, an append-only journal (0600, folder 0700, fsync per line) that is compacted on start. A key is created once per user however many calls arrive together.

**Replacement.** A key is replaced only on authoritative loss: the key API shows it deleted or expired. An upstream 401 alone answers 502, and a disabled key is the provider's pause. On compromise, run `cookrew-gateway revoke-subkey <username>`, or delete the key upstream. The gateway makes a new key when the next refusal is confirmed, and the user's spend stays in the ledger.

**Reconcile.** At start the store is reconciled with the upstream's keys under the tag, holding off issuance while it runs:

- a stored key is dropped only if the key API shows it gone;
- a key the store lost is adopted;
- extra and expired keys are deleted.

## Passes

The gateway verifies passes against `GET https://api.cookrew.dev/v2/keys/models` (`COOKREW_GATEWAY_KEYS_URL`). That document is the contract's `ModelKeys`, `{ kid, jwk, revoked: [{ jti, exp }] }`, read with `parseModelKeys`:

- The document's `kid` must be the RFC 7638 thumbprint of its `jwk`.
- A revoked entry is kept until its `exp` (in seconds) and dropped after.
- The document is read as a stream with a size cap sized for `MODEL_KEYS_MAX_ENTRIES` entries, and refreshed every 5 minutes. If it cannot be refreshed for 10 minutes, every pass is refused.

A pass must carry exactly the contract's eight claims. Its `kid` must equal the document's; an unknown kid triggers one refetch (throttled to once every 30 s), and a pass that still matches no kid gets 401. `iat` and `exp` must be integer seconds, and the lifetime at most `MODEL_PASS_TTL_MS` (24 h) + 5 minutes.

A removed device or a deleted account has its live pass's jti put on the same list by the registry.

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
