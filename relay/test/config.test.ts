import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { generateKeyPairSync } from 'node:crypto'
import {
  DEFAULT_CONFIG_PATH,
  EXIT_CONFIG,
  configPathFrom,
  envNameOf,
  loadConfig,
  parseConfig
} from '../src/config'
import { LINKS_PER_ACCOUNT } from '../src/canvas-policy'

/**
 * THE RELAY'S CONFIG: one JSON file, every key overridable from the
 * environment, and every mistake named in a sentence an operator can act on.
 * A config that does not validate is exit 78 (EX_CONFIG), so systemd's
 * RestartPreventExitStatus can tell "fix the file" from "crashed".
 */

let dir: string
let cert: string
let key: string

const publicJwk = (): Record<string, string> =>
  generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }) as Record<string, string>

const KEYS_URL = 'https://api.cookrew.dev/v2/relay/keys'

/** The smallest config that validates. */
const minimal = (): Record<string, unknown> => ({
  node: { name: 'Relay One', id: 'relay-1' },
  publicOrigin: 'https://relay-1.cookrew.dev',
  tls: { cert, key },
  registry: { keysUrl: KEYS_URL, pinnedKeys: [{ ...publicJwk(), kid: 'k1' }] },
  stateDir: dir
})

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'relay-config-'))
  cert = path.join(dir, 'cert.pem')
  key = path.join(dir, 'key.pem')
  writeFileSync(cert, 'not checked here')
  writeFileSync(key, 'not checked here')
})

afterAll(() => rmSync(dir, { recursive: true, force: true }))

const errorsOf = (result: ReturnType<typeof parseConfig>): readonly string[] => (result.ok ? [] : result.errors)

describe('parse', () => {
  it('fills every default around the smallest valid file', () => {
    const result = parseConfig(minimal(), {})
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const { config } = result
    expect(config.node).toEqual({ name: 'Relay One', id: 'relay-1' })
    expect(config.listen.https).toEqual({ host: null, port: 443 })
    expect(config.listen.http).toEqual({ host: null, port: 80 })
    expect(config.listen.health).toEqual({ host: '127.0.0.1', port: 9790 })
    expect(config.registry.keysUrl).toBe(KEYS_URL)
    expect(config.registry.pollSeconds).toBe(60)
    expect(config.registry.maxStaleSeconds).toBe(600)
    expect(config.registry.allowNoRevocations).toBe(false)
    expect(config.registry.legacyKeysDocument).toBe(false)
    expect(config.consoleOrigin).toBeNull()
    expect(config.plaintextRoutes).toBe(false)
    expect(config.limits.linksPerAccount).toBe(LINKS_PER_ACCOUNT)
    expect(config.turn).toEqual({
      enabled: false,
      binary: null,
      realm: null,
      listenIp: null,
      relayIp: null,
      publicIp: null,
      vpcCidr: null,
      port: 3478,
      tlsPort: 5349,
      minPort: 49_160,
      maxPort: 49_999,
      secretFile: null,
      ttlSeconds: 900,
      userQuota: 16,
      totalQuota: 400,
      maxBps: 1_500_000,
      bpsCapacity: 50_000_000,
      devicePerMinute: 10,
      accountPerMinute: 30,
      localCredentials: false
    })
  })

  it('reads listen addresses in the shapes an operator writes them', () => {
    const result = parseConfig(
      { ...minimal(), listen: { https: '0.0.0.0:8443', http: null, health: '[::1]:9791' } },
      {}
    )
    expect(result.ok && result.config.listen).toEqual({
      https: { host: '0.0.0.0', port: 8443 },
      http: null,
      health: { host: '::1', port: 9791 }
    })
    expect(parseConfig({ ...minimal(), listen: { https: 8443 } }, {}).ok && true).toBe(true)
  })

  it('keeps a pinned key exactly as written, kid and all', () => {
    const jwk = { ...publicJwk(), kid: 'pinned-1' }
    const result = parseConfig({ ...minimal(), registry: { keysUrl: KEYS_URL, pinnedKeys: [jwk] } }, {})
    expect(result.ok && result.config.registry.pinnedKeys).toEqual([jwk])
  })
})

describe('revocations', () => {
  it('are required: a relay with keys but no keys url could never learn that a device, sitting or account is gone', () => {
    const errors = errorsOf(parseConfig({ ...minimal(), registry: { pinnedKeys: [{ ...publicJwk(), kid: 'k1' }] } }, {})).join('\n')
    expect(errors).toMatch(/registry\.keysUrl.*revo/)
    expect(errors).toMatch(/registry\.allowNoRevocations/)
  })

  it('may be waived for a test box, in so many words', () => {
    const result = parseConfig({ ...minimal(), registry: { pinnedKeys: [{ ...publicJwk(), kid: 'k1' }], allowNoRevocations: true } }, {})
    expect(result.ok).toBe(true)
    expect(result.ok && result.config.registry.keysUrl).toBeNull()
  })

  it('come from the relay feed: a whole, dated feed is required unless the older document is asked for by name', () => {
    const result = parseConfig(minimal(), {})
    expect(result.ok && result.config.registry.legacyKeysDocument).toBe(false)
    // /v2/keys is not a relay feed: pointed at it without saying so, every pass would be refused.
    const errors = errorsOf(parseConfig({ ...minimal(), registry: { keysUrl: 'https://api.cookrew.dev/v2/keys' } }, {})).join('\n')
    expect(errors).toMatch(/registry\.keysUrl.*\/v2\/relay\/keys.*registry\.legacyKeysDocument/)
    expect(parseConfig({ ...minimal(), registry: { keysUrl: 'https://api.cookrew.dev/v2/keys', legacyKeysDocument: true } }, {}).ok).toBe(true)
    // The poll URL is the operator's: any https path, from the file or the environment.
    const moved = parseConfig(minimal(), { COOKREW_RELAY_REGISTRY_KEYS_URL: 'https://registry.example.org/feeds/relay' })
    expect(moved.ok && moved.config.registry.keysUrl).toBe('https://registry.example.org/feeds/relay')
  })

  it('are fetched over https with no credential in the url', () => {
    expect(errorsOf(parseConfig({ ...minimal(), registry: { keysUrl: 'https://:hunter2@api.cookrew.dev/v2/relay/keys' } }, {})).join('\n')).toMatch(
      /registry\.keysUrl/
    )
    expect(errorsOf(parseConfig({ ...minimal(), registry: { keysUrl: 'https://u@api.cookrew.dev/v2/relay/keys' } }, {})).join('\n')).toMatch(/registry\.keysUrl/)
  })

  it('may not be let go staler than two polls, or every pass would be refused between them', () => {
    const errors = errorsOf(parseConfig({ ...minimal(), registry: { keysUrl: KEYS_URL, pollSeconds: 600, maxStaleSeconds: 900 } }, {})).join('\n')
    expect(errors).toMatch(/registry\.maxStaleSeconds.*registry\.pollSeconds/)
    expect(parseConfig({ ...minimal(), registry: { keysUrl: KEYS_URL, pollSeconds: 300, maxStaleSeconds: 600 } }, {}).ok).toBe(true)
    expect(errorsOf(parseConfig({ ...minimal(), registry: { keysUrl: KEYS_URL, maxStaleSeconds: 10 } }, {})).join('\n')).toMatch(
      /registry\.maxStaleSeconds.*at least/
    )
  })
})

describe('plaintext routes', () => {
  it('are off unless the operator turns them on', () => {
    const on = parseConfig({ ...minimal(), plaintextRoutes: true }, {})
    expect(on.ok && on.config.plaintextRoutes).toBe(true)
    const fromEnv = parseConfig(minimal(), { COOKREW_RELAY_PLAINTEXT_ROUTES: 'true' })
    expect(fromEnv.ok && fromEnv.config.plaintextRoutes).toBe(true)
  })
})

describe('validate', () => {
  it('names every missing required setting at once', () => {
    const errors = errorsOf(parseConfig({}, {}))
    expect(errors.join('\n')).toMatch(/node\.name/)
    expect(errors.join('\n')).toMatch(/node\.id/)
    expect(errors.join('\n')).toMatch(/publicOrigin/)
    expect(errors.join('\n')).toMatch(/tls\.cert/)
    expect(errors.join('\n')).toMatch(/tls\.key/)
  })

  it('refuses an unknown key and suggests the one that was meant', () => {
    const errors = errorsOf(parseConfig({ ...minimal(), limts: {} }, {}))
    expect(errors).toEqual([expect.stringMatching(/"limts".*did you mean "limits"/)])
    const inner = errorsOf(parseConfig({ ...minimal(), registry: { pinedKeys: [] } }, {}))
    expect(inner.join('\n')).toMatch(/registry\.pinedKeys.*did you mean "pinnedKeys"/)
  })

  it('refuses a relay that could verify no pass at all', () => {
    const errors = errorsOf(parseConfig({ ...minimal(), registry: {} }, {}))
    expect(errors.join('\n')).toMatch(/registry.*pinnedKeys.*keysUrl/)
  })

  it('refuses a pinned key that carries its private half', () => {
    const pair = generateKeyPairSync('ed25519')
    const secret = { ...(pair.privateKey.export({ format: 'jwk' }) as Record<string, string>), kid: 'oops' }
    const errors = errorsOf(parseConfig({ ...minimal(), registry: { pinnedKeys: [secret] } }, {}))
    expect(errors.join('\n')).toMatch(/registry\.pinnedKeys\[0\].*private/)
  })

  it('refuses a pinned key that is not Ed25519', () => {
    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ format: 'jwk' })
    const errors = errorsOf(parseConfig({ ...minimal(), registry: { pinnedKeys: [ec] } }, {}))
    expect(errors.join('\n')).toMatch(/registry\.pinnedKeys\[0\].*Ed25519/)
  })

  it('says what is wrong with each bad value', () => {
    const errors = errorsOf(
      parseConfig(
        {
          ...minimal(),
          node: { name: 'x', id: 'Not An Id' },
          publicOrigin: 'http://relay.example/path',
          listen: { https: ':99999', health: '0.0.0.0:9790' },
          tls: { cert: 'relative/cert.pem', key },
          registry: { keysUrl: 'ftp://keys', pollSeconds: 1 },
          limits: { linksPerAccount: 0 },
          turn: { minPort: 60000, maxPort: 50000 }
        },
        {}
      )
    ).join('\n')
    expect(errors).toMatch(/node\.id.*lowercase/)
    expect(errors).toMatch(/publicOrigin.*https/)
    expect(errors).toMatch(/listen\.https.*port/)
    expect(errors).toMatch(/listen\.health.*loopback/)
    expect(errors).toMatch(/tls\.cert.*absolute/)
    expect(errors).toMatch(/registry\.keysUrl.*https/)
    expect(errors).toMatch(/registry\.pollSeconds.*at least 10/)
    expect(errors).toMatch(/limits\.linksPerAccount.*at least 1/)
    expect(errors).toMatch(/turn\.minPort.*turn\.maxPort/)
  })

  it('asks for the box’s addresses only when TURN is on, and never for a secret file', () => {
    expect(parseConfig({ ...minimal(), turn: { enabled: false } }, {}).ok).toBe(true)
    const errors = errorsOf(parseConfig({ ...minimal(), turn: { enabled: true } }, {})).join('\n')
    expect(errors).toMatch(/turn\.listenIp: required/)
    expect(errors).toMatch(/turn\.publicIp: required/)
    expect(errors).not.toMatch(/secretFile/)
    expect(parseConfig({ ...minimal(), turn: { enabled: true, listenIp: '172.16.0.10', publicIp: '47.82.111.228' } }, {}).ok).toBe(true)
  })

  it('points a TURN config written for the old schema at the new names', () => {
    const errors = errorsOf(parseConfig({ ...minimal(), turn: { ports: [3478] } }, {})).join('\n')
    expect(errors).toMatch(/turn\.ports is not a setting.*did you mean "port"/)
  })

  it('takes plain http only for a loopback keys url (a test or a sidecar)', () => {
    expect(parseConfig({ ...minimal(), registry: { keysUrl: 'http://127.0.0.1:8791/v2/relay/keys' } }, {}).ok).toBe(true)
    expect(parseConfig({ ...minimal(), registry: { keysUrl: 'http://keys.example/v2/relay/keys' } }, {}).ok).toBe(false)
  })
})

describe('environment overrides', () => {
  it('names each setting COOKREW_RELAY_<SECTION>_<KEY>', () => {
    expect(envNameOf(['node', 'id'])).toBe('COOKREW_RELAY_NODE_ID')
    expect(envNameOf(['registry', 'keysUrl'])).toBe('COOKREW_RELAY_REGISTRY_KEYS_URL')
    expect(envNameOf(['publicOrigin'])).toBe('COOKREW_RELAY_PUBLIC_ORIGIN')
    expect(envNameOf(['limits', 'exchangesPerLink'])).toBe('COOKREW_RELAY_LIMITS_EXCHANGES_PER_LINK')
  })

  it('beats the file, which beats the default', () => {
    const file = { ...minimal(), listen: { https: ':8443' }, registry: { ...(minimal().registry as object), pollSeconds: 30 } }
    const fromFile = parseConfig(file, {})
    expect(fromFile.ok && fromFile.config.registry.pollSeconds).toBe(30)
    expect(fromFile.ok && fromFile.config.listen.health.port).toBe(9790)
    const result = parseConfig(file, {
      COOKREW_RELAY_LISTEN_HTTPS: '127.0.0.1:9443',
      COOKREW_RELAY_REGISTRY_POLL_SECONDS: '120',
      COOKREW_RELAY_NODE_ID: 'relay-2',
      COOKREW_RELAY_TURN_ENABLED: 'false',
      COOKREW_RELAY_TURN_PORT: '3479',
      COOKREW_RELAY_TURN_LISTEN_IP: '172.16.0.10',
      COOKREW_RELAY_TURN_VPC_CIDR: '172.16.0.0/12',
      COOKREW_RELAY_TURN_BINARY: '/usr/bin/turnserver'
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.config.listen.https).toEqual({ host: '127.0.0.1', port: 9443 })
    expect(result.config.registry.pollSeconds).toBe(120)
    expect(result.config.node.id).toBe('relay-2')
    expect(result.config.turn).toMatchObject({ port: 3479, listenIp: '172.16.0.10', vpcCidr: '172.16.0.0/12', binary: '/usr/bin/turnserver' })
  })

  it('clears a nullable setting with an empty value', () => {
    const result = parseConfig({ ...minimal(), consoleOrigin: 'https://console.cookrew.dev' }, { COOKREW_RELAY_CONSOLE_ORIGIN: '' })
    expect(result.ok && result.config.consoleOrigin).toBeNull()
    const http = parseConfig(minimal(), { COOKREW_RELAY_LISTEN_HTTP: 'off' })
    expect(http.ok && http.config.listen.http).toBeNull()
  })

  it('reads pinned keys from the environment as JSON', () => {
    const jwk = { ...publicJwk(), kid: 'env-key' }
    const result = parseConfig({ ...minimal(), registry: { keysUrl: KEYS_URL } }, { COOKREW_RELAY_REGISTRY_PINNED_KEYS: JSON.stringify([jwk]) })
    expect(result.ok && result.config.registry.pinnedKeys).toEqual([jwk])
  })

  it('names the variable a bad value came from', () => {
    const errors = errorsOf(parseConfig(minimal(), { COOKREW_RELAY_REGISTRY_POLL_SECONDS: 'soon' })).join('\n')
    expect(errors).toMatch(/registry\.pollSeconds \(from COOKREW_RELAY_REGISTRY_POLL_SECONDS\)/)
  })

  it('refuses a variable that is no setting, and suggests the one meant', () => {
    const errors = errorsOf(parseConfig(minimal(), { COOKREW_RELAY_NODE_IDD: 'x' })).join('\n')
    expect(errors).toMatch(/COOKREW_RELAY_NODE_IDD.*did you mean COOKREW_RELAY_NODE_ID/)
    // The config path itself is the one variable that is not a setting.
    expect(parseConfig(minimal(), { COOKREW_RELAY_CONFIG: '/x.json' }).ok).toBe(true)
  })
})

describe('the file', () => {
  it('is read from --config, then COOKREW_RELAY_CONFIG, then the default', () => {
    expect(configPathFrom(['up', '--config', '/a.json'], { COOKREW_RELAY_CONFIG: '/b.json' })).toBe('/a.json')
    expect(configPathFrom(['up', '--config=/c.json'], {})).toBe('/c.json')
    expect(configPathFrom(['up'], { COOKREW_RELAY_CONFIG: '/b.json' })).toBe('/b.json')
    expect(configPathFrom(['up'], {})).toBe(DEFAULT_CONFIG_PATH)
    expect(DEFAULT_CONFIG_PATH).toBe('/etc/cookrew-relay/relay.json')
  })

  it('loads a good file and checks the files it names exist', () => {
    const file = path.join(dir, 'good.json')
    writeFileSync(file, JSON.stringify(minimal()))
    const result = loadConfig({ path: file, env: {} })
    expect(result.ok).toBe(true)
    const missing = path.join(dir, 'missing.json')
    writeFileSync(missing, JSON.stringify({ ...minimal(), tls: { cert: path.join(dir, 'nope.pem'), key } }))
    expect(errorsOf(loadConfig({ path: missing, env: {} })).join('\n')).toMatch(/tls\.cert.*nope\.pem.*cannot be read/)
  })

  it('lets TURN’s secret file be missing, when the relay can make it there', () => {
    const turn = { enabled: true, listenIp: '172.16.0.10', publicIp: '47.82.111.228' }
    const fresh = path.join(dir, 'turn-fresh.json')
    writeFileSync(fresh, JSON.stringify({ ...minimal(), turn: { ...turn, secretFile: path.join(dir, 'made-later', 'turn-secret') } }))
    expect(loadConfig({ path: fresh, env: {} }).ok).toBe(true)
    const defaulted = path.join(dir, 'turn-default.json')
    writeFileSync(defaulted, JSON.stringify({ ...minimal(), turn }))
    expect(loadConfig({ path: defaulted, env: {} }).ok).toBe(true)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('names a TURN secret file it could neither read nor make', () => {
    const locked = path.join(dir, 'locked')
    mkdirSync(locked, { mode: 0o500 })
    const file = path.join(dir, 'turn-locked.json')
    const turn = { enabled: true, listenIp: '172.16.0.10', publicIp: '47.82.111.228', secretFile: path.join(locked, 'turn-secret') }
    writeFileSync(file, JSON.stringify({ ...minimal(), turn }))
    expect(errorsOf(loadConfig({ path: file, env: {} })).join('\n')).toMatch(/turn\.secretFile.*cannot be made/)
  })

  it('says plainly when the file is missing or is not JSON, with where it broke', () => {
    expect(errorsOf(loadConfig({ path: path.join(dir, 'absent.json'), env: {} })).join('\n')).toMatch(/absent\.json.*no such file/i)
    const broken = path.join(dir, 'broken.json')
    writeFileSync(broken, '{\n  "node": {\n    "id": "x",\n  }\n}')
    expect(errorsOf(loadConfig({ path: broken, env: {} })).join('\n')).toMatch(/broken\.json.*not valid JSON/)
    const list = path.join(dir, 'list.json')
    writeFileSync(list, '[]')
    expect(errorsOf(loadConfig({ path: list, env: {} })).join('\n')).toMatch(/must be a JSON object/)
  })

  it('exits 78 on a config that does not validate', () => {
    expect(EXIT_CONFIG).toBe(78)
  })
})
