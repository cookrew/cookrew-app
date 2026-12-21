// Dev registry entry point (P2-A1 + A2). Public serving plus the 401 path.
//
// Usage:  npx esbuild --bundle registry/src/main.ts \
//           --format=esm --platform=node --outfile=/tmp/registry.mjs
//         node /tmp/registry.mjs [--port 8790] [--data <dir>] [--seed]
//
//   --seed  publish the three seed presets into an EMPTY data dir before
//           serving, so a fresh checkout has something to browse. Refuses on a
//           non-empty store rather than duplicating or overwriting.
//
// Routes (spec §2; codes are the protocol, never chrome — R14):
//   GET  /v1/presets?q=              browse / search
//   GET  /v1/presets/:id/manifest    the gate
//   HEAD /v1/presets/:id/manifest    update check, x-cookrew-preset-version (R3)
//   GET  /v1/blobs/:address          a preset's file, behind the same gate as its manifest
//   GET  /v1/log?from=&preset=       transparency log, replayable; preset narrows it (R20)
//   POST /v1/identity/register       enrol a credential (TOFU)
//   POST /v1/identity/assert         verify a ceremony, mint a short-lived token
//   POST /v2/accounts                claim a username with a password (identity v2)
//   POST /v2/sessions                sign in; the server sets __Host-cr_session HttpOnly
//   GET  /v2/me                      the reader's devices, desktops and security
//   GET  /account (auth host)        the same, as a page: the only page this process draws besides sign-in
//   POST /v2/me/desktops/:id/cert    a Mac's own certificate, by ACME dns-01
//   GET  /v2/me/desktops/:id/cert    pending / issued / failed
//   POST /v1/funnel                  one onboarding event, into daily sums
//   GET  /v1/funnel                  the totals, for the --funnel-owner account
//   POST /v1/usage                   one install's finished day of core-flow counts
//   GET  /v1/usage                   the totals, for --usage-owner (else the funnel's owner)
//
// REACH v2.1 flags, ALL OPTIONAL and off by default:
//   --dns-port 8753          bind UDP+TCP DNS on this port. Absent → no listener.
//   --dns-zone d.cookrew.dev the zone we are authoritative for.
//   --dns-ns ns1.d.cookrew.dev=1.2.3.4,ns2.d.cookrew.dev=5.6.7.8
//                            the NS records and their glue — the same values
//                            typed once at the parent zone.
//   --acme-directory <url>   default Let's Encrypt STAGING. Production is
//                            always an explicit value: a typo must not be able
//                            to spend the real 50-a-week allowance.
//   --acme-email <addr>      optional contact on the ACME account.
//   --acme-weekly-budget 35  new certificates this registry may order in a
//                            week, across every Mac. Let's Encrypt counts 50
//                            per registered domain and cookrew.dev's OWN
//                            renewal comes out of the same allowance.
// Absent flags mean nothing listens and nothing changes.
//
// COOKREW CLOUD: --providers cookrew-cloud,<more>  the accounts whose proved machines may
//                offer sandboxes and models (v2-cloud.ts). Default: cookrew-cloud alone.
//                Every name is reserved: no sign-up may claim it.
//   --provider-devices cookrew-cloud=<id>,<id>  the machines, by device id, each may use.
//   --official-capacity 4                       the official provider's sandboxes at once.
//
// Flags: --port --data --seed --origin --chain --terms-ttl. The origin defaults to the port that is
// bound; pass it only to serve a ceremony on a host other than localhost, and a
// value that contradicts --port refuses at boot.
import { generateKeyPairSync } from 'node:crypto'
import path from 'node:path'
import { RegistryStore } from './store'
import { TransparencyLog } from './log'
import { createRegistry } from './server'
import { IdentityService, identityConfigFor } from './identity'
import { makeAuthorize } from './authorize'
import { PayoutStore } from './payouts'
import { DEFAULT_TERMS_CONFIG } from './terms'
import { FilePaymentNonces } from './payment-nonces'
import { facilitatorFor } from './facilitator-boot'
import { ReceiptStore } from './receipts'
import { DoorStore } from './doors'
import { StarStore } from './stars'
import { Pulse } from './pulse'
import { FunnelCounts } from './funnel-counts'
import { UsageCounts } from './usage-counts'
import { createCrashIssues, readCrashIssuesEnv, type CrashIssues } from './crash-issues'
import { createV2 } from './v2-routes'
import { openOpsAudit } from './ops-audit'
import { readModelsOrigin } from './ops-gateway'
import { RELAY_NODES_ENV, readRelayNodes } from './v2-relay-pass'
import { readOAuthEnv } from './v2-oauth-providers'
import { loadVapidKeys } from './v2-push-vapid'
import { readHostOrigins, readNoteOrigin } from './auth-origin'
import { MODELS_ORIGIN, OFFICIAL_PROVIDER_ACCOUNT, SANDBOX_CAPACITY } from '../../src/shared/cloud'
import { readProviderDevices } from './v2-cloud'
import { AcmeClient, LETSENCRYPT_STAGING } from './acme-client'
import { createNames, type NamesFeature } from './names'
import { ORDERS_PER_WEEK } from './cert-store'
import { createDnsServer, type DnsServer } from './dns-server'
import { readNameServers } from './dns-glue'
import { buildManifest, signManifest } from '../../src/main/preset-publish'
import { scrubForPublish } from '../../src/main/preset-scrub'
import type { TeamSnapshot } from '../../src/main/teams'
import type { CanvasNode } from '../../src/shared/model'

// This process holds every served door's downlink. A promise nobody awaited
// must be a log line, never the end of the process.
process.on('unhandledRejection', (reason) => {
  console.error(`unhandled rejection: ${reason instanceof Error ? reason.stack ?? reason.message : String(reason)}`)
})

const args = process.argv.slice(2)
const flag = (name: string, fallback: string): string => {
  const at = args.indexOf(`--${name}`)
  return at >= 0 && args[at + 1] ? args[at + 1] : fallback
}
const PORT = Number(flag('port', '8790'))
/**
 * M2-A1. How long a 402 quote stands, in ms — SETTABLE, and that is a test
 * requirement rather than a convenience. A gate cannot sleep out a real
 * fifteen-minute TTL, so without this flag the "expired payment" case is
 * unjudgeable from outside the process. Same shape and same reason as the
 * challenge TTL identity.ts already carries.
 */
const TERMS_TTL_MS = Number(flag('terms-ttl', String(DEFAULT_TERMS_CONFIG.ttlMs)))
const CHAIN = flag('chain', DEFAULT_TERMS_CONFIG.chain)
const DATA = path.resolve(flag('data', path.join(process.cwd(), 'registry', 'data')))
/**
 * DEVELOPMENT MODE, and it is OFF unless asked for.
 *
 * It was `true` here, unconditionally, because this file began as a dev-only
 * entry point. The moment the same binary was deployed at cookrew.dev that
 * constant published `/v1/dev/identities` — a list of every enrolled
 * credential, and a DELETE that forgets all of them — to the open internet.
 *
 * A deployment either was started for development or it was not. That is a
 * decision made at boot by whoever ran it, never a default, and never
 * something a reader has to infer from which file the flag lives in.
 */
const DEV = args.includes('--dev')

const store = new RegistryStore(DATA)
const log = new TransparencyLog(DATA)

/** The same three shapes the client seed uses, so both ends demo one story. */
const AUTHOR_DIR = '/Users/author/workspace/lab'
let seq = 0
const terminal = (name: string, preset: string, command = ''): CanvasNode =>
  ({
    kind: 'terminal',
    id: `seed-t${++seq}`,
    name,
    preset,
    command,
    cwd: AUTHOR_DIR,
    orch: false,
    role: name,
    position: { x: 40 * seq, y: 40 * seq },
    size: { width: 420, height: 300 }
  }) as CanvasNode

const SEEDS: { name: string; version: number; visibility: 'public' | 'identified'; nodes: CanvasNode[] }[] = [
  { name: 'Deep Research', version: 2, visibility: 'public', nodes: [terminal('Scout', 'Claude Code')] },
  {
    name: 'Ship Crew',
    version: 4,
    visibility: 'public',
    nodes: [
      terminal('Forge', 'Claude Code'),
      terminal('Tinker', 'Codex'),
      terminal('Runner', 'Shell', 'npm run build')
    ]
  },
  {
    // The 401 path needs traffic before M2 depends on it (approved in §2 of the
    // design note). In A1 this answers 403 — honest, because no identity exists
    // to offer yet — and A2 turns it into a real challenge with no route change.
    name: 'Pro Toolkit',
    version: 1,
    visibility: 'identified',
    nodes: [terminal('Auditor', 'Claude Code'), terminal('Sweeper', 'Shell', 'rm -rf ./dist')]
  }
]

if (args.includes('--seed')) {
  if (store.list().length > 0) {
    console.error(`refusing to seed: ${DATA} already holds ${store.list().length} preset(s)`)
    process.exit(1)
  }
  for (const seed of SEEDS) {
    const snapshot: TeamSnapshot = {
      name: seed.name,
      savedAt: Date.now(),
      dir: AUTHOR_DIR,
      dirs: [AUTHOR_DIR],
      nodes: seed.nodes,
      connections: [],
      turns: {}
    }
    // Published for real: scrubbed, built, signed. A preset that would not
    // survive a genuine publish is not written, so browsing the dev registry is
    // evidence rather than decoration.
    const scrub = scrubForPublish(snapshot)
    if (!scrub.ok) throw new Error(`seed "${seed.name}" blocked by secret scan`)
    const built = buildManifest({ scrub, version: seed.version, author: { handle: 'cookrew-seed' } })
    if (!built.ok) throw new Error(`seed "${seed.name}" refused: ${built.reason}`)
    const { privateKey } = generateKeyPairSync('ed25519')
    const manifest = signManifest(built.manifest, privateKey)

    store.putBlob(built.teamBytes)
    store.putManifest({
      manifest,
      teamName: seed.name,
      visibility: seed.visibility,
      identityId: 'webauthn:seed'
    })
    log.append({
      at: Date.now(),
      kind: 'publish',
      presetId: manifest.id,
      version: seed.version,
      authorKeyId: manifest.author.keyId,
      // A3 replaces this with a real WebAuthn identity and countersignature.
      identityId: 'webauthn:seed'
    })
  }
  console.log(`seeded ${SEEDS.length} presets into ${DATA}`)
}

// A2: identity is live. The origin and the rpId must be what a browser will
// actually send, so both are derived from the address this process binds — and
// a contradiction refuses at boot rather than turning every ceremony into a
// blanket 401 that reads like a broken passkey (Tinker's LOW-1).
// `--origin=x` would otherwise be skipped and boot as localhost, which is also
// what lets --dev past the loopback check when a proxy stands in front.
if (args.some((arg) => arg.startsWith('--origin='))) {
  console.error('refusing to start: write it as --origin <value>')
  process.exit(1)
}
const resolved = identityConfigFor({ port: PORT, origin: args.includes('--origin') ? flag('origin', '') : undefined })
if (!resolved.ok) {
  console.error(`refusing to start: ${resolved.reason}`)
  process.exit(1)
}
const identity = new IdentityService(DATA, resolved.config)
// The v2 half, built before the names half because the DNS zone reads its
// desktops: one store of where a Mac is, answered on two protocols.
// THE ORIGINS THIS PROCESS ANSWERS FOR (0.6.0): the auth host and the API
// host, and the console's origin it lets call. Environment only, like the
// provider keys. A real registry needs all three and refuses to start without
// them; `--dev` may be one host (auth-origin.ts · readHostOrigins).
const origins = readHostOrigins(process.env, resolved.config.origin, { dev: DEV })
if (!origins.ok) {
  console.error(`refusing to start: ${origins.reason}`)
  process.exit(1)
}
const noteOrigin = readNoteOrigin(process.env.NOTE_ORIGIN, resolved.config.origin)
if (!noteOrigin.ok || (noteOrigin.origin !== null && [origins.auth, origins.api, origins.console].includes(noteOrigin.origin))) {
  console.error('refusing to start: NOTE_ORIGIN must be a separate Cookrew host')
  process.exit(1)
}
// PHONE PUSH: the VAPID key is made on first start in the data directory and kept
// (v2-push-vapid.ts · loadVapidKeys). COOKREW_VAPID_PUBLIC_KEY / _PRIVATE_KEY override it;
// COOKREW_VAPID_SUBJECT names the contact. A bad key turns push off and is never logged.
const vapid = loadVapidKeys(process.env, DATA, (message) => console.error(message))
// STANDALONE RELAYS (v2-relay-pass.ts): COOKREW_RELAY_NODES names the node ids passes
// are signed for, comma-separated, each as `id` or `id=https://origin` (where that node
// answers, handed back with its passes). Unset is off; a bad entry refuses to start.
const relayNodes = readRelayNodes(process.env[RELAY_NODES_ENV])
if (!relayNodes.ok) {
  console.error(`refusing to start: ${relayNodes.reason}`)
  process.exit(1)
}
// COOKREW CLOUD (v2-cloud.ts): --providers a,b names the accounts whose proved
// machines may offer sandboxes and models. Default: the official account alone.
// A name that is no username refuses to start rather than naming nobody.
const PROVIDERS = flag('providers', OFFICIAL_PROVIDER_ACCOUNT).split(',').map((name) => name.trim().toLowerCase()).filter(Boolean)
if (PROVIDERS.length === 0 || PROVIDERS.some((name) => !/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(name))) {
  console.error(`refusing to start: --providers ${flag('providers', '')} is not a comma list of usernames`)
  process.exit(1)
}
// --provider-devices cookrew-cloud=<id>,<id>,acme=<id>: the machines each provider
// account may run the provider routes from. A name alone is never enough; with
// none listed, no machine is a provider. An entry for an account --providers does
// not name, or an id that is no device id, refuses to start.
const PROVIDER_DEVICES = readProviderDevices(flag('provider-devices', ''), PROVIDERS)
if (!PROVIDER_DEVICES.ok) {
  console.error(`refusing to start: --provider-devices ${PROVIDER_DEVICES.reason}`)
  process.exit(1)
}
// --official-capacity 4: the most sandboxes the official provider runs at once, whatever its offer says.
const OFFICIAL_CAPACITY = Number(flag('official-capacity', String(SANDBOX_CAPACITY)))
if (!Number.isInteger(OFFICIAL_CAPACITY) || OFFICIAL_CAPACITY < 0 || OFFICIAL_CAPACITY > 64) {
  console.error(`refusing to start: --official-capacity ${flag('official-capacity', '')} is not a whole number from 0 to 64`)
  process.exit(1)
}
// The operator of the ops panel (ops-routes.ts): the funnel's owner unless named apart. Reserved below, and
// the panel mounts only if this account already exists.
const OPS_OWNER = flag('ops-owner', process.env.OPS_OWNER ?? flag('funnel-owner', process.env.FUNNEL_OWNER ?? ''))
// Where the panel reads every user's model spend: https only (plain loopback in --dev), 'off' for none.
const OPS_MODELS_ORIGIN = readModelsOrigin(flag('ops-models-origin', process.env.OPS_MODELS_ORIGIN ?? MODELS_ORIGIN), DEV)
if (!OPS_MODELS_ORIGIN.ok) {
  console.error('refusing to start: --ops-models-origin must be an https origin (http to loopback only with --dev), or off')
  process.exit(1)
}
const v2 = createV2(DATA, {
  origin: resolved.config.origin,
  // Operational lines only (a seat cap reached, an auth request opened): never
  // a name, a token or a code.
  log: (message) => console.log(message),
  ...(origins.auth === null ? {} : { authOrigin: origins.auth }),
  ...(origins.api === null ? {} : { apiOrigin: origins.api }),
  ...(origins.console === null ? {} : { consoleOrigin: origins.console }),
  // Behind a proxy every caller is one address, and one stranger would spend
  // the sign-in budget for everybody. The same peers the funnel names.
  trustedProxies: flag('funnel-proxies', process.env.FUNNEL_PROXIES ?? '').split(',').filter(Boolean),
  // Third-party sign-in. Environment only, never a flag: a flag is readable in
  // `ps`. No pair means no button and nothing else changes.
  oauth: readOAuthEnv(process.env, (message) => console.error(message)),
  // Phone push (HITL phase 4): the key is the data directory's own unless the environment names one.
  ...(vapid === undefined ? {} : { push: vapid }),
  ...(relayNodes.nodes === null ? {} : { relay: { nodes: relayNodes.nodes } }),
  cloud: { providers: PROVIDERS, providerDevices: PROVIDER_DEVICES.devices, officialCapacity: OFFICIAL_CAPACITY },
  ...(OPS_OWNER === '' ? {} : { reserved: [OPS_OWNER] })
})
if (OPS_OWNER !== '' && v2.accounts.get(OPS_OWNER) === null) console.error(`ops panel off: --ops-owner names no account (${OPS_OWNER.length} characters)`)

/**
 * REACH v2.1 — DNS AND ACME, ASSEMBLED ONLY IF ASKED FOR.
 *
 * Both flags together or neither: a port with no name servers would serve an
 * SOA naming nobody, and name servers with no port would be a promise nothing
 * answers. A malformed value REFUSES AT BOOT rather than starting a listener
 * that quietly answers the wrong glue — the parent zone's records are typed by
 * hand once and have to match these exactly.
 */
const DNS_PORT = Number(flag('dns-port', '0'))
const DNS_ZONE = flag('dns-zone', 'd.cookrew.dev').toLowerCase()
const DNS_NS = readNameServers(flag('dns-ns', ''))
const ACME_DIRECTORY = flag('acme-directory', LETSENCRYPT_STAGING)
const ACME_EMAIL = flag('acme-email', '')
const ACME_WEEKLY_BUDGET = Number(flag('acme-weekly-budget', String(ORDERS_PER_WEEK)))

/** One counts line a minute, once DNS is up. Totals only — never a query. */
const COUNTS_EVERY_MS = 60_000
/** Held for the lifetime of the process, so its counters stay reachable. */
let dns: DnsServer | null = null
let names: NamesFeature | undefined
// The TRIGGER is the flag being present, not the value parsing: `--dns-port`
// with nothing after it must refuse rather than start a registry that silently
// serves no names at all.
if (args.includes('--dns-port') || DNS_NS !== null) {
  if (!Number.isInteger(DNS_PORT) || DNS_PORT < 1 || DNS_PORT > 65535) {
    console.error(`refusing to start: --dns-port ${flag('dns-port', '')} is not a port`)
    process.exit(1)
  }
  if (!Number.isInteger(ACME_WEEKLY_BUDGET) || ACME_WEEKLY_BUDGET < 1) {
    console.error(
      `refusing to start: --acme-weekly-budget ${flag('acme-weekly-budget', '')} is not a positive number of certificates`
    )
    process.exit(1)
  }
  if (DNS_NS === null) {
    console.error(
      'refusing to start: --dns-port needs --dns-ns host=address,host=address, ' +
        'where every address is a literal IP — the same glue typed into the parent zone'
    )
    process.exit(1)
  }
  names = createNames({
    zone: DNS_ZONE,
    ns: DNS_NS,
    dataDir: DATA,
    // The DNS gate reads the SAME store the /me page does: a name exists only
    // while that Mac is publishing that address, and there is exactly one
    // place that fact lives.
    desktops: {
      find: (deviceId) => v2.accounts.desktopFor(deviceId),
      changedAt: () => v2.accounts.desktopsChangedAt()
    },
    weeklyBudget: ACME_WEEKLY_BUDGET,
    acme: new AcmeClient({
      directory: ACME_DIRECTORY,
      dataDir: DATA,
      ...(ACME_EMAIL === '' ? {} : { email: ACME_EMAIL }),
      log: (message) => console.log(message)
    }),
    log: (message) => console.log(message)
  })
}

if (!Number.isInteger(TERMS_TTL_MS) || TERMS_TTL_MS < 1) {
  console.error(`refusing to start: --terms-ttl ${flag('terms-ttl', '')} is not a positive number of ms`)
  process.exit(1)
}
// Decided once, before anything is served. Outside --dev there is no accepting
// facilitator, so a priced preset is refused and no payment can settle.
const payments = facilitatorFor({ dev: DEV, origin: resolved.config.origin })
if (!payments.ok) {
  console.error(`refusing to start: ${payments.reason}`)
  process.exit(1)
}
// The price step: quotes, nonces and receipts. It only ever sells when the
// facilitator above is real; see PricingDeps.
const pricing = {
  payouts: new PayoutStore(DATA),
  config: { chain: CHAIN, ttlMs: TERMS_TTL_MS },
  // FILE-backed: a quote must outlive the process that issued it, or a buyer
  // who paid mid-flight and met a restart is told their payment is invalid.
  nonces: new FilePaymentNonces(DATA),
  facilitator: payments.facilitator,
  receipts: new ReceiptStore(DATA),
  now: () => Date.now()
}

// CRASHES INTO GITHUB ISSUES (crash-issues.ts): GlitchTip's alerts, and a sweep
// for what it never alerts on again (a crash back after its fix). Environment
// only — tokens never ride a flag into `ps`. Not all set: no route, one line.
const crashEnv = readCrashIssuesEnv(process.env, DATA)
let crashIssues: CrashIssues | undefined
if (crashEnv.config !== null) {
  try {
    crashIssues = createCrashIssues(crashEnv.config)
  } catch (error) {
    console.error(`crash issues off: ${error instanceof Error ? error.message : 'bad settings'}`)
  }
}
if (crashIssues !== undefined) {
  const bridge = crashIssues
  setTimeout(() => void bridge.sweep(), 30_000).unref()
  setInterval(() => void bridge.sweep(), crashEnv.sweepMinutes * 60_000).unref()
}

createRegistry({
  store,
  log,
  ...(noteOrigin.origin === null ? {} : { noteHost: { origin: noteOrigin.origin, directory: path.join(DATA, 'note-snapshots') } }),
  signinJars: { directory: path.join(DATA, 'signin-jars') },
  ...(crashIssues === undefined ? {} : { crashIssues }),
  identity,
  pricing,
  dev: DEV,
  // R30. The directory of teams someone is SERVING, and the relay that carries
  // calls to the ones that cannot be dialled. Both on in the dev binary because
  // the whole point of it is to drive the real path end to end.
  // Dev only: it lists doors on a localhost relay, which a production registry
  // refuses because "anyone with the link" would not be true of them.
  doors: new DoorStore(DATA, { allowPrivate: DEV }),
  relay: true,
  // The configured origin rather than whatever Host a caller sent.
  origin: resolved.config.origin,
  // The directory's sort key and today's counts per door: files beside the doors.
  stars: new StarStore(DATA),
  pulse: new Pulse(DATA),
  // The onboarding funnel. The registry has no site-wide owner role, so who may
  // read the totals is named at boot. No flag and no env: nobody can.
  // Behind a proxy, name it (comma-separated peers) or every install shares one budget.
  funnel: {
    counts: new FunnelCounts(DATA),
    owner: flag('funnel-owner', process.env.FUNNEL_OWNER ?? ''),
    trustedProxies: flag('funnel-proxies', process.env.FUNNEL_PROXIES ?? '').split(',').filter(Boolean)
  },
  // The core flows' daily counts (shared/usage-events.ts), read by the same owner unless named apart.
  usage: {
    counts: new UsageCounts(DATA),
    owner: flag('usage-owner', process.env.USAGE_OWNER ?? flag('funnel-owner', process.env.FUNNEL_OWNER ?? '')),
    trustedProxies: flag('funnel-proxies', process.env.FUNNEL_PROXIES ?? '').split(',').filter(Boolean)
  },
  // The operator's panel (ops-routes.ts): users, sandboxes, model spend. The funnel's owner unless named apart.
  ops: {
    owner: OPS_OWNER,
    audit: openOpsAudit(DATA, (message) => console.error(message)),
    // Where every user's model spend is read from (src/shared/ops.ts); 'off' for none.
    modelsOrigin: OPS_MODELS_ORIGIN.origin
  },
  // IDENTITY v2 — a username and a password, with devices attached. Built
  // from the same data directory as everything else, and sharing the token
  // key identity.ts already writes there, so one key signs every token this
  // registry mints. A torn account file refuses at boot rather than starting
  // with every name looking free.
  // The origin a browser sees, which is what WebAuthn compares an assertion
  // against — the same string /v1 identity is configured with.
  v2,
  note: (message) => console.error(message),
  ...(names === undefined ? {} : { names }),
  // A desktop's last-seen time survives a restart (v2-line-seen.ts).
  lineSeenFile: path.join(DATA, 'canvas-line-seen.json'),
  mcpClientsFile: path.join(DATA, 'mcp-clients.json'),
  authorize: makeAuthorize(store, identity, pricing)
  // --dev answers on loopback alone: its stand-in settles anything and /v1/dev
  // forgets every credential, and the origin check above only covers the name.
}).listen(PORT, DEV ? '127.0.0.1' : undefined, () => {
  // Print the ORIGIN, not a different spelling of the same port. The old banner
  // said 127.0.0.1 while identity accepted only localhost, so the server was
  // advertising the one address on which nobody could authenticate.
  console.log(`registry on ${resolved.config.origin}  data=${DATA}${DEV ? '  [DEV]' : ''}`)
  if (origins.auth !== null) console.log(`sign-in page on ${origins.auth}`)
  if (origins.api !== null) console.log(`API on ${origins.api}, called by ${origins.console}`)
  else console.log('one host answers everything (--dev)')
  if (payments.facilitator === null) console.log('payments off: no facilitator, priced presets are refused')
  console.log(
    crashIssues === undefined
      ? `crash issues off${crashEnv.missing.length > 0 ? ` (not set: ${crashEnv.missing.join(', ')})` : ''}`
      : `crash issues: GlitchTip alerts → ${crashEnv.config?.github.repo} issues, swept every ${crashEnv.sweepMinutes} min`
  )
  if (names !== undefined && DNS_NS !== null) {
    // ONE LINE PER FEATURE, and nothing in either of them that is a secret:
    // the zone, the port and the glue are public by definition (they are typed
    // into the parent zone), and the ACME account key is never printed.
    console.log(`dns on :${DNS_PORT}  zone=${DNS_ZONE}  ns=${DNS_NS.map((n) => `${n.host}=${n.address}`).join(',')}`)
    console.log(
      `acme directory=${ACME_DIRECTORY}${ACME_EMAIL === '' ? '' : `  contact=${ACME_EMAIL}`}` +
        `  weekly-budget=${ACME_WEEKLY_BUDGET}`
    )
    /**
     * HELD, NOT DROPPED. The server was created inline and thrown away, so
     * `counts()` — the only window this process has onto whether DNS is
     * answering or being flooded — was unreachable from the moment it started.
     * One line a minute, and nothing in it that is a query: totals only.
     */
    dns = createDnsServer({ port: DNS_PORT, respond: names.respond, log: (m) => console.log(m) })
    void dns
      .start()
      .then(() => {
        const timer = setInterval(() => {
          const c = dns?.counts()
          if (c === undefined) return
          console.log(
            `dns counts queries=${c.queries} answers=${c.answers} truncated=${c.truncated} ` +
              `rate-limited=${c.refusedByRate} malformed=${c.malformed} ` +
              `tcp-refused=${c.tcpRefused} tcp-cut-off=${c.tcpCutOff}`
          )
        }, COUNTS_EVERY_MS)
        // A metrics line must not be the reason the process stays alive.
        timer.unref()
      })
      .catch((error: unknown) => {
        // The HTTP half is already serving. A DNS port that will not bind is a
        // loud line and a registry that still answers, never a dead process.
        console.error(`dns did not start: ${error instanceof Error ? error.message : String(error)}`)
      })
  }
  for (const p of store.list()) {
    console.log(`  ${p.name.padEnd(16)} v${String(p.version).padEnd(3)} ${p.visibility.padEnd(11)} ${p.id}`)
  }
})
