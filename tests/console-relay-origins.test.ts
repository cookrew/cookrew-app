import { describe, expect, it } from 'vitest'
import { DEFAULT_RELAY_ORIGINS, consoleHeaders, consolePolicy, relayOriginsFrom } from '../scripts/console-host-files.mjs'
import { readConsoleConfig } from '../src/renderer/src/console/console-config'

/**
 * THE RELAY NODES THE CONSOLE MAY REACH: written into its policy's
 * connect-src and into a <meta> the page reads (console-config.ts), from
 * COOKREW_RELAY_ORIGINS at build time (vite.console.config.ts). The router
 * refuses any node not on the meta list (path/relay-node-book.ts).
 */

const API = 'https://api.cookrew.dev'
const HKG = 'https://relay-hkg.cookrew.dev'
const TYO = 'https://relay-tyo.cookrew.dev'

const connectSrc = (policy: string): string => policy.split(';').map((part) => part.trim()).find((part) => part.startsWith('connect-src ')) ?? ''

describe('the console’s policy names the relay nodes it may reach', () => {
  it('adds each relay origin to connect-src, after the API host', () => {
    expect(connectSrc(consolePolicy({ api: API, relays: [HKG, TYO] }))).toBe(`connect-src 'self' ${API} ${HKG} ${TYO}`)
    expect(consoleHeaders({ api: API, relays: [HKG] })).toContain(`connect-src 'self' ${API} ${HKG};`)
  })

  it('adds none when it is given none', () => {
    expect(connectSrc(consolePolicy({ api: API }))).toBe(`connect-src 'self' ${API}`)
    expect(connectSrc(consolePolicy({ api: API, relays: [] }))).toBe(`connect-src 'self' ${API}`)
  })

  it('stops the build on a relay that is not a bare https origin, the API host’s rule', () => {
    for (const bad of ['http://relay-hkg.cookrew.dev', 'https://relay-hkg.cookrew.dev/x', 'https://u@relay-hkg.cookrew.dev', "https://relay-hkg.cookrew.dev 'unsafe-eval'", 'https://relay-hkg.cookrew.dev;script-src *']) {
      expect(() => consolePolicy({ api: API, relays: [bad] })).toThrow()
    }
  })
})

describe('COOKREW_RELAY_ORIGINS', () => {
  it('is the Hong Kong node when it is not set', () => {
    expect(DEFAULT_RELAY_ORIGINS).toBe(HKG)
    expect(relayOriginsFrom(undefined)).toEqual([HKG])
  })

  it('is a comma-separated list of exact https origins, and empty means none', () => {
    expect(relayOriginsFrom(`${HKG}, ${TYO}`)).toEqual([HKG, TYO])
    expect(relayOriginsFrom(`${HKG},${HKG}/`)).toEqual([HKG])
    expect(relayOriginsFrom('')).toEqual([])
    expect(relayOriginsFrom(' , ')).toEqual([])
  })

  it('refuses anything else, and loopback http only for a local build', () => {
    expect(() => relayOriginsFrom('http://relay-hkg.cookrew.dev')).toThrow()
    expect(() => relayOriginsFrom('https://relay-hkg.cookrew.dev/path')).toThrow()
    expect(() => relayOriginsFrom('http://127.0.0.1:4100')).toThrow()
    expect(relayOriginsFrom('http://127.0.0.1:4100', true)).toEqual(['http://127.0.0.1:4100'])
  })
})

describe('the page reads the relay origins it was built with', () => {
  const page = (relays: string | null) => {
    const metas: Record<string, string> = { 'cookrew-mode': 'console', 'cookrew-api': API, 'cookrew-auth': 'https://auth.cookrew.dev' }
    if (relays !== null) metas['cookrew-relays'] = relays
    return {
      querySelector: (selector: string) => {
        const name = /meta\[name="([^"]+)"\]/.exec(selector)?.[1] ?? ''
        return name in metas ? ({ getAttribute: () => metas[name] } as unknown as Element) : null
      }
    }
  }

  it('as a list of exact origins, dropping anything that is not one', () => {
    expect(readConsoleConfig(page(`${HKG},${TYO}`))?.relayOrigins).toEqual([HKG, TYO])
    expect(readConsoleConfig(page(`${HKG}, http://relay-tyo.cookrew.dev, https://relay-x.cookrew.dev/path`))?.relayOrigins).toEqual([HKG])
  })

  it('as none, on a page built before the list (no meta) or with none', () => {
    expect(readConsoleConfig(page(null))?.relayOrigins).toEqual([])
    expect(readConsoleConfig(page(''))?.relayOrigins).toEqual([])
  })
})
