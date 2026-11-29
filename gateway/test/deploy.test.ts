import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { readConfig } from '../src/config'

/**
 * THE DEPLOY KIT AGREES WITH ITSELF AND WITH THE PROGRAM: the unit runs as
 * ubuntu from the env file with nothing secret on its command line, the env
 * file is a config the gateway accepts, and Caddy proxies to the port that
 * file names, unbuffered, with the HTTP challenge off.
 */

const read = (name: string): string => readFileSync(fileURLToPath(new URL(`../deploy/${name}`, import.meta.url)), 'utf8')
const unit = read('cookrew-gateway.service')
const envFile = read('cookrew-gateway.env')
const site = read('models.cookrew.dev.caddy')
const install = read('install.sh')

const envOf = (text: string): Record<string, string> =>
  Object.fromEntries(
    text
      .split('\n')
      .filter((line) => /^[A-Z_]+=/.test(line))
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
  )

describe('the deploy kit', () => {
  it('runs the service as ubuntu, always restarted, settings from the env file only', () => {
    expect(unit).toMatch(/^User=ubuntu$/m)
    expect(unit).toMatch(/^Restart=always$/m)
    expect(unit).toMatch(/^EnvironmentFile=\/etc\/cookrew-gateway\/gateway\.env$/m)
    const exec = unit.split('\n').filter((line) => line.startsWith('ExecStart'))
    expect(exec.length).toBeGreaterThan(0)
    for (const line of exec) expect(line).toMatch(/^ExecStart(?:Pre)?=@NODE@ \/usr\/local\/lib\/cookrew-gateway\/cookrew-gateway\.mjs (?:serve|check-config)$/)
    expect(unit).toMatch(/^ReadWritePaths=\/home\/ubuntu\/\.cookrew-cloud\/gateway$/m)
  })

  it('has an env file the gateway accepts, with no secret in it', () => {
    const env = envOf(envFile)
    expect(readConfig(env).ok).toBe(true)
    expect(envFile).not.toMatch(/\b(?:sk|ot)[-_][A-Za-z0-9]{6,}/)
    expect(env.COOKREW_GATEWAY_HOST).toBe('127.0.0.1')
  })

  it('has Caddy proxy models.cookrew.dev to that port, unbuffered, by TLS-ALPN, with no access log', () => {
    const port = envOf(envFile).COOKREW_GATEWAY_PORT
    expect(site).toMatch(/^models\.cookrew\.dev \{$/m)
    expect(site).toContain(`reverse_proxy 127.0.0.1:${port} {`)
    expect(site).toMatch(/flush_interval -1/)
    expect(site).toMatch(/disable_http_challenge/)
    expect(site).not.toMatch(/^\s*log\b/m)
  })

  it('has an install script that parses, and never cats the token', () => {
    expect(spawnSync('bash', ['-n', fileURLToPath(new URL('../deploy/install.sh', import.meta.url))]).status).toBe(0)
    expect(install).not.toMatch(/cat\s+"?\$TOKEN/)
    expect(install).toMatch(/dl\.cloudsmith\.io\/public\/caddy\/stable/)
  })
})
