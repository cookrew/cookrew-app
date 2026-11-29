import { describe, expect, it } from 'vitest'
import { GLOBAL_DAILY_CREDIT, OFFICIAL_MODELS, USER_DAILY_CREDIT } from '../../src/shared/cloud'
import { readConfig } from '../src/config'

describe('the config', () => {
  it('has production defaults from the contract with no environment at all', () => {
    const read = readConfig({})
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.config).toMatchObject({
      host: '127.0.0.1',
      port: 8790,
      upstream: 'https://51kik.com',
      keysUrl: 'https://api.cookrew.dev/v2/keys/models',
      accessTokenFile: '/home/ubuntu/.cookrew-cloud/lianlian-access-token',
      models: OFFICIAL_MODELS,
      userDailyCredit: USER_DAILY_CREDIT,
      globalDailyCredit: GLOBAL_DAILY_CREDIT,
      resetUtcOffsetHours: 8,
      resetHour: 0,
      ratePerMinute: 60,
      keyTag: 'cookrew-cloud',
      bodyMaxBytes: 10 * 1024 * 1024
    })
  })

  it('takes COOKREW_GATEWAY_* overrides, the model list included', () => {
    const read = readConfig({ COOKREW_GATEWAY_PORT: '9001', COOKREW_GATEWAY_MODELS: 'A-1, B-2', COOKREW_GATEWAY_PRICES: 'A-1=1:2,B-2=3:4', COOKREW_GATEWAY_RESET_HOUR: '4' })
    expect(read.ok && read.config).toMatchObject({ port: 9001, models: ['A-1', 'B-2'], resetHour: 4 })
  })

  it('refuses a bad value and a variable that is no setting, naming each', () => {
    const read = readConfig({ COOKREW_GATEWAY_PORT: 'x', COOKREW_GATEWAY_UPSTREAM: 'http://51kik.com', COOKREW_GATEWAY_RATE_PER_MINIT: '5', COOKREW_GATEWAY_MODELS: ' , ' })
    expect(read.ok).toBe(false)
    if (read.ok) return
    expect(read.errors.join('\n')).toMatch(/COOKREW_GATEWAY_PORT/)
    expect(read.errors.join('\n')).toMatch(/COOKREW_GATEWAY_UPSTREAM/)
    expect(read.errors.join('\n')).toMatch(/COOKREW_GATEWAY_RATE_PER_MINIT.*RATE_PER_MINUTE/)
    expect(read.errors.join('\n')).toMatch(/COOKREW_GATEWAY_MODELS/)
  })

  it('lets http through only to loopback (the tests), never to the world', () => {
    expect(readConfig({ COOKREW_GATEWAY_UPSTREAM: 'http://127.0.0.1:9' }).ok).toBe(true)
    expect(readConfig({ COOKREW_GATEWAY_KEYS_URL: 'http://api.cookrew.dev/v2/keys' }).ok).toBe(false)
  })
})

describe('the config’s bounds', () => {
  it('has the admission bounds, the prices and a never-expiring key by default', () => {
    const read = readConfig({})
    expect(read.ok && read.config).toMatchObject({
      maxConcurrent: 32,
      maxConcurrentPerUser: 4,
      bufferedBytesMax: 64 * 1024 * 1024,
      issuancePerMinute: 20,
      defaultMaxOutputTokens: 8192,
      keyExpiration: 'never',
      keysMaxStaleSeconds: 600,
      prices: { 'DeepSeek-V4.1-Flash-HS': { input: 1, output: 4 } }
    })
  })

  it('reads prices, and refuses an offered model without one', () => {
    const read = readConfig({ COOKREW_GATEWAY_MODELS: 'A-1', COOKREW_GATEWAY_PRICES: 'A-1=0.56:2.24' })
    expect(read.ok && read.config.prices).toEqual({ 'A-1': { input: 0.56, output: 2.24 } })
    const missing = readConfig({ COOKREW_GATEWAY_MODELS: 'A-1,B-2', COOKREW_GATEWAY_PRICES: 'A-1=1:4' })
    expect(!missing.ok && missing.errors.join('\n')).toMatch(/B-2/)
    expect(readConfig({ COOKREW_GATEWAY_PRICES: 'DeepSeek-V4.1-Flash-HS=1' }).ok).toBe(false)
  })

  it('never trusts a revoked list older than ten minutes, and takes a key expiration of never or days', () => {
    expect(readConfig({ COOKREW_GATEWAY_KEYS_MAX_STALE_SECONDS: '3600' }).ok).toBe(false)
    expect(readConfig({ COOKREW_GATEWAY_KEY_EXPIRATION: '90d' }).ok).toBe(true)
    expect(readConfig({ COOKREW_GATEWAY_KEY_EXPIRATION: 'soon' }).ok).toBe(false)
  })
})
