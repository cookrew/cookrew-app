// THE SECOND STAGE (TURN) IS ON BY DEFAULT NOW, so it is pinned: only the held
// hkg-1 line at its exact origin is asked, and only its plain-UDP 3478 server
// is used, whatever else the grant lists (main/rtc-turn.ts, main/rtc-trusted-node.ts).
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createRtcTurn } from '../src/main/rtc-turn'
import { readRtcTurnSetting } from '../src/main/rtc-turn-setting'
import { trustedStunAddress } from '../src/main/rtc-trusted-node'

const HK = { id: 'hkg-1', origin: 'https://relay-hkg.cookrew.dev' }
const TURN_URL = 'turn:relay-hkg.cookrew.dev:3478?transport=udp'

const grantWith = (urls: readonly string[]) => ({
  iceServers: [{ urls, username: '1764400000:tag', credential: 'cred' }],
  username: '1764400000:tag',
  credential: 'cred',
  ttlSeconds: 900
})

const turnFor = (node: { id: string; origin: string }, urls: readonly string[] = [TURN_URL]) => {
  const asked: string[] = []
  const turn = createRtcTurn({
    node: () => node,
    pass: async () => ({ token: 'claims.sig', origin: node.origin, jti: 'j1' }),
    drop: () => undefined,
    http: async (url) => {
      asked.push(url)
      return new Response(JSON.stringify(grantWith(urls)), { status: 200 })
    },
    now: () => 0
  })
  return { turn, asked }
}

describe('TURN pinned to the trusted node', () => {
  it('uses the hkg-1 UDP server at 3478 with the grant credentials', async () => {
    for (const url of [TURN_URL, 'turn:relay-hkg.cookrew.dev:3478']) {
      const { turn } = turnFor(HK, [url])
      expect(await turn.servers()).toEqual({ node: 'hkg-1', iceServers: [{ urls: [TURN_URL], username: '1764400000:tag', credential: 'cred' }] })
    }
  })

  it('asks no other node or inexact origin for credentials', async () => {
    for (const node of [
      { ...HK, id: 'pdx-1' },
      { ...HK, origin: 'https://relay-hkg.cookrew.dev.evil.example' },
      { ...HK, origin: 'http://relay-hkg.cookrew.dev' },
      { ...HK, origin: `${HK.origin}:443` }
    ]) {
      const { turn, asked } = turnFor(node)
      expect(await turn.servers()).toBeNull()
      expect(asked).toEqual([])
    }
  })

  it('refuses a grant whose first UDP TURN server is another host or port', async () => {
    for (const urls of [
      ['turn:evil.example:3478?transport=udp', TURN_URL],
      ['turn:relay-hkg.cookrew.dev:3479?transport=udp'],
      ['turn:127.0.0.1:3478?transport=udp'],
      ['turns:relay-hkg.cookrew.dev:5349?transport=tcp']
    ]) {
      const { turn } = turnFor(HK, urls)
      expect(await turn.servers(), urls.join(' ')).toBeNull()
    }
  })

  it('gives STUN at the fixed endpoint only for a held trusted node', () => {
    expect(trustedStunAddress([HK])).toEqual(['relay-hkg.cookrew.dev', 3478])
    expect(trustedStunAddress([{ ...HK, id: 'pdx-1' }, HK])).toEqual(['relay-hkg.cookrew.dev', 3478])
    expect(trustedStunAddress([])).toBeNull()
    expect(trustedStunAddress([{ ...HK, origin: `${HK.origin}/` }])).toBeNull()
  })
})

describe('the Mac TURN setting default', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))
  const dir = (): string => {
    const made = mkdtempSync(path.join(tmpdir(), 'rtc-turn-default-'))
    dirs.push(made)
    return made
  }

  it('is on with no file, off when explicitly false, malformed, or unreadable', () => {
    const where = dir()
    expect(readRtcTurnSetting(path.join(where, 'absent.json'))).toBe(true)
    const write = (text: string): string => {
      const file = path.join(where, `${dirs.length}-${text.length}-${Math.random()}.json`)
      writeFileSync(file, text)
      return file
    }
    expect(readRtcTurnSetting(write('{"enabled": true}'))).toBe(true)
    for (const text of ['{"enabled": false}', '{}', '{"enabled": "true"}', 'nope', '[true]', '', 'x'.repeat(5000)]) {
      expect(readRtcTurnSetting(write(text)), text.slice(0, 20)).toBe(false)
    }
    // A directory reads as EISDIR: present but unreadable, so off.
    expect(readRtcTurnSetting(where)).toBe(false)
  })
})
