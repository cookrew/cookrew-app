import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createAutoChess, PAGE as CHESS_PAGE } from '../note-site/play/host-autochess.mjs'
import { createDice, PAGE as DICE_PAGE, RULES as DICE_RULES } from '../note-site/play/host-dice.mjs'
import { createUndercover, PAGE as WORD_PAGE } from '../note-site/play/host-undercover.mjs'
import { openHost, seatAt } from '../note-site/host-kit.mjs'
import { PLAY_FILES, PRESETS, playbook } from '../note-site/play/presets.mjs'

/** A random source that repeats, so a failure can be run again. */
function seeded(seed: number): () => number {
  let s = seed
  return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296 }
}

describe('the preset games of cookrew.dev/play', () => {
  it('lists files that are all there, and a playbook that names every game and where to get it', () => {
    for (const [name, at] of PLAY_FILES) {
      expect(name).toMatch(/^[a-z0-9.-]+$/)
      // A site host rewrites the address of an .html file; a game's page is fetched by its exact name.
      expect(name.endsWith('.html')).toBe(false)
      expect(existsSync(path.join(__dirname, '../note-site', at)), at).toBe(true)
    }
    const text = playbook()
    const served = new Set(PLAY_FILES.map(([name]) => name))
    for (const game of PRESETS) {
      expect(text).toContain(`https://cookrew.dev/play/${game.script}`)
      for (const name of [game.script, ...game.files]) expect(served.has(name), name).toBe(true)
      expect(game.prompt.length).toBeLessThanOrEqual(24)
    }
  })

  it('keeps every page under what a hosted table takes, three.js packed inside the two that draw in 3D', () => {
    for (const page of [DICE_PAGE, CHESS_PAGE, WORD_PAGE]) expect(Buffer.byteLength(page)).toBeLessThan(262_144)
    for (const page of [DICE_PAGE, CHESS_PAGE]) {
      expect(page).toContain('window.threeReady')
      expect(page).not.toContain('<!--three-->')
      // The frame has no network: nothing in the page may be fetched.
      expect(page).not.toMatch(/<script[^>]+src=|<link[^>]+href=|import\(/)
    }
  })

  it('plays liars dice to the end with AI players, and shows nobody’s dice while the calls go round', () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const game = createDice({ random: seeded(seed), botMs: 0, revealMs: 0, turnMs: 0 })
      game.handle('@ann', { t: 'join' }, 0)
      game.handle('@ann', { t: 'start' }, 0)
      let now = 0
      for (let step = 0; step < 4000 && game.view().pub.phase !== 'over'; step += 1) {
        now += 10
        game.tick(now)
        const { pub, priv } = game.view()
        if (pub.phase === 'bid') {
          expect(pub.reveal ?? null).toBeNull()
          expect(JSON.stringify(pub)).not.toContain('"dice":')
          expect(priv['@ann']?.dice?.length ?? 0).toBeLessThanOrEqual(5)
        }
      }
      const { pub } = game.view()
      expect(pub.phase, `seed ${seed}`).toBe('over')
      expect(pub.players.filter((p: { alive: boolean }) => p.alive)).toHaveLength(1)
    }
  })

  it('refuses a call that does not beat the last one, to that person alone', () => {
    const game = createDice({ random: seeded(7), botMs: 1e9, turnMs: 1e9 })
    for (const who of ['@ann', '@bob', '@cy']) game.handle(who, { t: 'join' }, 0)
    game.handle('@ann', { t: 'start' }, 0)
    const first = game.view().pub.turn as string
    game.handle(first, { t: 'bid', count: 3, face: 4 }, 1)
    const second = game.view().pub.turn as string
    expect(second).not.toBe(first)
    game.handle(second, { t: 'bid', count: 3, face: 3 }, 2)
    expect(game.view().pub.turn).toBe(second)
    expect(game.view().priv[second].note).toBeTruthy()
    game.handle(second, { t: 'bid', count: 2, face: 1 }, 3)
    expect(game.view().pub.bid).toMatchObject({ count: 3, face: 4, by: first })
    expect(DICE_RULES).toContain('bid')
  })

  it('runs an auto-battler to a winner with AI players alone', () => {
    const game = createAutoChess({ random: seeded(3), shopMs: 0, botShopMs: 0, battleMs: 0 })
    game.handle('@ann', { t: 'start' }, 0)
    let now = 0
    for (let step = 0; step < 4000 && game.view().pub.phase !== 'over'; step += 1) { now += 10; game.tick(now) }
    expect(game.view().pub.phase).toBe('over')
    expect(game.view().pub.winner).toBeTruthy()
  })

  it('lets a malformed action go in every game: nothing a player sends throws', () => {
    const odd: unknown[] = [null, 7, 'nope', [], { t: { toString: 1, valueOf: 1 } }, { t: '__proto__' }, { t: 'constructor' }]
    const fields: unknown[] = [undefined, null, NaN, 1.5, -1, 1e9, '3', {}, { valueOf: 1, toString: 1 }, [], '__proto__']
    for (const t of ['join', 'start', 'bid', 'call', 'auto', 'buy', 'sell', 'move', 'roll', 'ready', 'clue', 'vote', 'again', 'leave', 'end']) {
      for (const v of fields) odd.push({ t, count: v, face: v, i: v, slot: v, from: v, to: v, text: v, for: v })
    }
    const games = [createDice({ random: seeded(1), botMs: 0, revealMs: 0 }), createAutoChess({ random: seeded(1), shopMs: 50, botShopMs: 0, battleMs: 0 }), createUndercover({ random: seeded(1) })]
    for (const game of games) {
      for (const who of ['@ann', '@bob', '@cy', 'constructor']) game.handle(who, { t: 'join' }, 0)
      game.handle('@ann', { t: 'start' }, 0)
      let now = 0
      for (let round = 0; round < 3; round += 1) for (const action of odd) {
        if ((action as { t?: unknown } | null)?.t === 'end') continue
        for (const who of ['@ann', '@bob', '@stranger']) { now += 7; expect(() => { game.handle(who, action, now); game.tick(now); game.view() }).not.toThrow() }
      }
      expect(JSON.stringify(game.view())).not.toContain('NaN')
    }
  })

  it('moves a piece only between whole squares: a half square does not take the piece away', () => {
    const game = createAutoChess({ random: seeded(5), shopMs: 1e9, botShopMs: 1e9, battleMs: 1e9 })
    game.handle('@ann', { t: 'join' }, 0)
    game.handle('@ann', { t: 'start' }, 0)
    game.handle('@ann', { t: 'buy', i: 0 }, 1)
    const board = () => game.view().pub.players.find((p: { name: string }) => p.name === '@ann').board as unknown[]
    const before = JSON.stringify(board())
    expect(board().some(Boolean)).toBe(true)
    const from = board().findIndex(Boolean)
    game.handle('@ann', { t: 'move', from, to: from + 0.5 }, 2)
    expect(JSON.stringify(board())).toBe(before)
  })

  it('is ended by someone at the table, not by whoever holds the link', () => {
    const dice = createDice({ random: seeded(2) })
    dice.handle('@ann', { t: 'join' }, 0)
    dice.handle('@stranger', { t: 'end' }, 1)
    expect(dice.view().pub.phase).toBe('lobby')
    const chess = createAutoChess({ random: seeded(2) })
    chess.handle('@ann', { t: 'join' }, 0)
    chess.handle('@stranger', { t: 'end' }, 1)
    expect(chess.view().pub.phase).toBe('lobby')
    chess.handle('@ann', { t: 'end' }, 2)
    expect(chess.view().pub.phase).toBe('closed')
  })

  it('tells each person their own word and nobody else’s, and drops the votes for someone who left', () => {
    const game = createUndercover({ random: seeded(9), pairs: [['饺子', '馄饨']] })
    const names = ['@ann', '@bob', '@cy', '@di']
    for (const who of names) game.handle(who, { t: 'join' }, 0)
    game.handle('@ann', { t: 'start' }, 0)
    const { pub, priv } = game.view()
    expect(JSON.stringify(pub)).not.toMatch(/饺子|馄饨/)
    expect(pub.reveal).toBeNull()
    const words = names.map((who) => priv[who].word)
    expect(words.filter((word) => word === words[0]).length === 3 || words.filter((word) => word === words[0]).length === 1).toBe(true)
    let now = 0
    for (let step = 0; step < 8 && game.view().pub.phase === 'clue'; step += 1) { now += 1; game.handle(game.view().pub.turn, { t: 'clue', text: `线索 ${step}` }, now) }
    expect(game.view().pub.phase).toBe('vote')
    game.handle('@ann', { t: 'vote', for: '@di' }, now + 1)
    expect(game.view().priv['@bob'].vote).toBeNull()
    game.handle('@di', { t: 'leave' }, now + 2)
    if (game.view().pub.phase === 'vote') expect(game.view().priv['@ann'].vote).toBeNull()
  })

  it('says a view again through one bad answer of the table’s host, and seats an agent without touching the host’s file', async () => {
    const asked: string[] = []
    let failed = false
    const server = createServer((req, res) => {
      asked.push(`${req.method} ${req.url}`)
      req.resume()
      const answer = (status: number, body: unknown): void => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
      if (req.url?.startsWith('/api/host/')) return answer(200, { table: 'abcdefabcdef' })
      if (req.method === 'PUT' && req.url?.endsWith('/host/view') && asked.filter((line) => line.startsWith('PUT')).length > 1 && !failed) { failed = true; return answer(502, {}) }
      if (req.url?.endsWith('/host/seats')) return answer(200, { name: 'Lucky', key: 'cks_test', rules: 'rules-address' })
      return answer(200, {})
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'play-kit-')), 'table.json')
      const host = await openHost({ origin, file, title: 'T' })
      await host.opened({ waitMs: 5000 })
      await host.say({ pub: { a: 1 } })
      expect(failed).toBe(true)
      expect(asked.filter((line) => line.startsWith('PUT') && line.endsWith('/host/view'))).toHaveLength(3)
      const kept = readFileSync(file, 'utf8')
      expect(await seatAt({ origin, file, name: 'Lucky' })).toEqual({ name: 'Lucky', key: 'cks_test', rules: 'rules-address' })
      expect(readFileSync(file, 'utf8')).toBe(kept)
      writeFileSync(file, JSON.stringify({ key: 'ckh_x' }))
      await expect(seatAt({ origin, file, name: 'Lucky' })).rejects.toThrow(/No open table/)
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 20_000)
})
