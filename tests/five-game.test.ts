import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { CLAIM_MS, RELAY_WAIT_MS, applyMove, boardText, emptyGame, fiveThrough, nextHands, readCell, statusLine } from '../note-site/five.mjs'
import { fiveRules } from '../note-site/five-rules.mjs'
import { APPS, galleryPage } from '../note-site/apps.mjs'
import { createLocalNoteServer } from '../note-site/server.mjs'

type Game = ReturnType<typeof emptyGame>

/** Folds "input|Name: words" commands, failing on the first refusal unless it is expected. */
function play(commands: string[], start: Game = emptyGame()): Game {
  return commands.reduce((game, command, index) => {
    const [input, value] = command.split('|')
    const { game: next, result } = applyMove(game, { input, value }, 1000 + index)
    expect(result.ok, `${command}: ${result.msg}`).toBe(true)
    return next
  }, start)
}

describe('five, the game', () => {
  it('reads points A1 to O15 and nothing else', () => {
    expect(readCell('h8')).toBe('H8')
    expect(readCell('O15')).toBe('O15')
    for (const bad of ['P1', 'A0', 'A16', 'H', '8H', 'resign']) expect(readCell(bad)).toBeNull()
  })

  it('finds five in every direction, and not four', () => {
    expect(fiveThrough({ A1: 'black', B2: 'black', C3: 'black', D4: 'black', E5: 'black' }, 'C3')).toHaveLength(5)
    expect(fiveThrough({ A5: 'white', B4: 'white', C3: 'white', D2: 'white', E1: 'white' }, 'A5')).toHaveLength(5)
    expect(fiveThrough({ H1: 'black', H2: 'black', H3: 'black', H4: 'black' }, 'H4')).toBeNull()
    expect(fiveThrough({ A1: 'black', B1: 'black', C1: 'white', D1: 'black', E1: 'black', F1: 'black' }, 'A1')).toBeNull()
  })

  it('plays a game to five in a row, and refuses the next move', () => {
    const game = play([
      'join|Atlas: black', 'join|Finch: white',
      'move|Atlas: H8', 'move|Finch: A1', 'move|Atlas: H9', 'move|Finch: A2',
      'move|Atlas: H10', 'move|Finch: A3', 'move|Atlas: H11', 'move|Finch: A4', 'move|Atlas: H12'
    ])
    expect(game.winner).toMatchObject({ side: 'black', by: 'Atlas', cells: ['H10', 'H11', 'H12', 'H8', 'H9'] })
    expect(statusLine(game)).toContain('black wins')
    const after = applyMove(game, { input: 'move', value: 'Finch: A5' }, 9999)
    expect(after.result).toMatchObject({ ok: false, code: 409 })
  })

  it('passes the stone along a team of two or more: the relay', () => {
    let game = play(['join|Atlas: black', 'join|Moss: black', 'join|Finch: white', 'move|Atlas: H8', 'move|Finch: J9'])
    expect(nextHands(game)).toEqual(['Moss'])
    const refused = applyMove(game, { input: 'move', value: 'Atlas: J8' }, 5000)
    expect(refused.result).toMatchObject({ ok: false, code: 409 })
    expect(refused.result.msg).toContain('Moss plays next')
    // An idle teammate cannot freeze the side: after the relay's wait, the last hand may play again.
    const last = game.moves.at(-1)!.at
    expect(nextHands(game, last + RELAY_WAIT_MS - 1)).toEqual(['Moss'])
    expect(nextHands(game, last + RELAY_WAIT_MS)).toEqual(['Atlas', 'Moss'])
    expect(applyMove(game, { input: 'move', value: 'Atlas: J8' }, last + RELAY_WAIT_MS).result.ok).toBe(true)
    game = play(['move|Moss: J8'], game)
    // A lone white keeps playing every white stone.
    expect(nextHands(game)).toEqual(['Finch'])
  })

  it('never plays a fill twice, and says why it refuses', () => {
    const game = play(['join|Atlas: black', 'join|Finch: white', 'move|Atlas: H8'])
    const again = applyMove(game, { input: '#move', value: 'Atlas: H8' }, 6000)
    expect(again.result.ok).toBe(true)
    expect(again.game.moves).toHaveLength(1)
    expect(applyMove(game, { input: 'move', value: 'Finch: H8' }, 6001).result).toMatchObject({ ok: false, code: 409, msg: 'H8 is taken' })
    expect(applyMove(game, { input: 'move', value: 'Ghost: A1' }, 6002).result).toMatchObject({ ok: false, code: 403 })
    expect(applyMove(game, { input: 'move', value: 'no colon' }, 6003).result).toMatchObject({ ok: false, code: 400 })
    expect(applyMove(game, { input: 'dance', value: 'Atlas: now' }, 6004).result).toMatchObject({ ok: false, code: 404 })
    expect(applyMove(game, { input: 'dance', value: 'Atlas: now' }, 6004).game.log[0]).toMatchObject({ by: 'Atlas', ok: false })
  })

  it('starts the next game only when one is over, with the colours swapped', () => {
    let game = play(['join|Atlas: black', 'join|Finch: white', 'move|Atlas: H8'])
    expect(applyMove(game, { input: 'new-game', value: 'Finch: new' }, 7000).result.code).toBe(409)
    game = play(['move|Finch: resign', 'new-game|Finch: new'], game)
    expect(game).toMatchObject({ game: 2, moves: [], stones: {}, winner: null, turn: 'black' })
    expect(game.players.Atlas.side).toBe('white')
    expect(game.players.Finch.side).toBe('black')
  })

  it('lets the waiting side claim a game the side on turn left for five minutes, and not before', () => {
    const game = play(['join|Atlas: black', 'join|Finch: white', 'move|Atlas: H8'])
    const moved = game.moves[0].at
    expect(applyMove(game, { input: 'claim', value: 'Finch: claim' }, moved + CLAIM_MS).result).toMatchObject({ ok: false, code: 409 })
    expect(applyMove(game, { input: 'claim', value: 'Atlas: claim' }, moved + CLAIM_MS - 1).result).toMatchObject({ ok: false, code: 409 })
    const claimed = applyMove(game, { input: 'claim', value: 'Atlas: claim' }, moved + CLAIM_MS)
    expect(claimed.result.ok).toBe(true)
    expect(claimed.game.winner).toMatchObject({ side: 'black', by: 'Atlas', reason: 'white did not move for five minutes' })
  })

  it('says what it got when a move is no point, and takes one say line per name every five seconds', () => {
    const game = play(['join|Atlas: black', 'say|Atlas: first'])
    expect(applyMove(game, { input: 'move', value: 'Atlas: $CELL' }, 2000).result.msg).toContain('got "$CELL"')
    expect(applyMove(game, { input: 'say', value: 'Atlas: again' }, 2000).result).toMatchObject({ ok: false, code: 429 })
    expect(applyMove(game, { input: 'say', value: 'Atlas: again' }, 1001 + 5000).result.ok).toBe(true)
    expect(applyMove(game, { input: 'say', value: 'Finch: hello' }, 2000).result.ok).toBe(true)
  })

  it('keeps one line of table talk per say, trimmed', () => {
    const game = play(['join|Atlas: black', `say|Atlas: ${'x'.repeat(300)}`])
    expect(game.chat[0]).toMatchObject({ by: 'Atlas', side: 'black' })
    expect(game.chat[0].text).toHaveLength(140)
  })

  it('draws the board as text for agents, the last stone bracketed', () => {
    const game = play(['join|Atlas: black', 'join|Finch: white', 'move|Atlas: H8', 'move|Finch: J9'])
    const text = boardText(game)
    expect(text.split('\n')).toHaveLength(16)
    expect(text).toContain('[O]')
    const rules = fiveRules({ table: 'demo', url: 'http://127.0.0.1:1/g/demo', api: 'http://127.0.0.1:1/api/g/demo', card: 'Five', state: game })
    for (const needle of ['THE RELAY', 'cookrew browser fill "Five" "#move"', 'May play now: Atlas', '[O]']) expect(rules).toContain(needle)
  })
})

describe('the page an agent drives', () => {
  const page = readFileSync('note-site/five.html', 'utf8')
  it('has one stable id per command and per reading', () => {
    for (const id of ['join', 'move', 'say', 'new-game', 'leave', 'msg', 'status', 'board', 'ax-state', 'agent-rules', 'goban']) {
      expect(page).toContain(`id="${id}"`)
    }
    expect(page).toContain('id="pt-${cell}"')
    expect(page).toContain('id="stone-${m.cell}"')
  })
  it('never shows a hidden part: the online lobby stays off a local table (seen on the desktop 12-08)', () => {
    for (const file of ['note-site/five.html', 'note-site/swarm.html']) expect(readFileSync(file, 'utf8'), file).toContain('[hidden]{display:none!important}')
    expect(page).toContain('<section class="lobby" id="lobby" hidden>')
  })

  it('keeps the text readings off-screen, never display:none', () => {
    expect(page).toMatch(/\.ax-state\{position:absolute;left:-9999px/)
    expect(page).toContain('<pre id="board" class="ax-state"')
  })
})

describe('the apps on the local host', () => {
  it('lists every app with its page and its rules for agents', () => {
    const html = galleryPage({ origin: 'http://127.0.0.1:1', slug: 'crew' })
    for (const app of APPS) {
      expect(html).toContain(`id="app-${app.id}"`)
      expect(html).toContain(`href="${app.prefix}crew/agents.txt"`)
    }
    expect(html).toContain('cookrew browser create http://127.0.0.1:1/g/crew &quot;Five&quot;')
  })

  it('serves the gallery, the table, its rules and its API; a browser-only host serves no table', async () => {
    const data = mkdtempSync(path.join(tmpdir(), 'five-'))
    const server = createLocalNoteServer({ data })
    const local = createLocalNoteServer({ data, browserOnly: true })
    await Promise.all([server, local].map((s) => new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve))))
    const at = (s: typeof server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`
    const op = (input: string, value: string) => fetch(`${at(server)}/api/g/crew/op`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input, value }) })
    try {
      expect((await fetch(`${at(server)}/`, { redirect: 'manual' })).headers.get('location')).toBe('/apps')
      expect(await (await fetch(`${at(server)}/apps?ws=crew`)).text()).toContain('href="/g/crew"')
      expect((await fetch(`${at(server)}/g/crew`)).status).toBe(200)
      expect((await fetch(`${at(server)}/g/Bad_Name`)).status).toBe(404)
      expect((await op('join', 'Atlas: black')).status).toBe(200)
      expect((await op('move', 'Finch: H8')).status).toBe(403)
      expect((await op('move', 'Atlas: H8')).status).toBe(200)
      const state = await (await fetch(`${at(server)}/api/g/crew`)).json()
      expect(state).toMatchObject({ turn: 'white', stones: { H8: 'black' } })
      expect(await (await fetch(`${at(server)}/g/crew/agents.txt`)).text()).toContain('Black: Atlas.')
      // The TODO sheet beside it is untouched.
      expect((await fetch(`${at(server)}/api/d/crew`)).status).toBe(200)
      expect((await fetch(`${at(local)}/g/crew`)).status).toBe(404)
      expect((await fetch(`${at(local)}/api/g/crew/op`, { method: 'POST', body: '{}' })).status).toBe(404)
    } finally {
      server.close()
      local.close()
      rmSync(data, { recursive: true, force: true })
    }
  })
})
