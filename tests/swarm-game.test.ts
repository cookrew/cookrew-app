import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { COOLDOWN_MS, ROUND_MS, W, applySwarm, canvasText, emptySwarm, leader, readPoint, swarmView, type Swarm } from '../note-site/swarm.mjs'
import { swarmRules } from '../note-site/swarm-rules.mjs'
import { createLocalNoteServer } from '../note-site/server.mjs'
import { bootAuthSite, Client, desktopDevice, PASSWORD } from './support/auth-site-harness'

/** Folds "input|Name: words@time" commands, failing on a refusal. */
function run(commands: string[], start: Swarm = emptySwarm(0)): Swarm {
  return commands.reduce((state, command) => {
    const [body, at] = command.split('@')
    const [input, value] = body.split('|')
    const out = applySwarm(state, { input, value }, Number(at))
    expect(out.result.ok, `${command}: ${out.result.msg}`).toBe(true)
    return out.state
  }, start)
}

describe('swarm, the game', () => {
  it('reads a point as x then y, on the canvas only', () => {
    expect(readPoint('12 40')).toEqual({ x: 12, y: 40 })
    expect(readPoint('(3, 7)')).toEqual({ x: 3, y: 7 })
    for (const bad of ['64 0', '0 64', '12', 'H8', '1 2 3']) expect(readPoint(bad)).toBeNull()
  })

  it('paints in the crew’s colour, over anyone’s, and keeps the score', () => {
    const state = run(['join|Atlas: ember@1', 'join|Finch: tide@2', 'paint|Atlas: 3 4@3', 'paint|Finch: 3 4@4', 'paint|Atlas: 5 5@3000'])
    expect(state.cells[4 * W + 3]).toBe('b')
    expect(state.cells[5 * W + 5]).toBe('a')
    expect(state.scores).toMatchObject({ a: 1, b: 1 })
    expect(state.recent[1]).toMatchObject({ x: 3, y: 4, crew: 'b', by: 'Finch', over: 'a' })
    expect(leader(state.scores)).toBeNull()
  })

  it('cools an agent down after each paint, and says for how long', () => {
    const state = run(['join|Atlas: any@1', 'paint|Atlas: 1 1@10'])
    const early = applySwarm(state, { input: 'paint', value: 'Atlas: 2 2' }, 10 + COOLDOWN_MS - 500)
    expect(early.result).toMatchObject({ ok: false, code: 429, retryInMs: 500 })
    expect(applySwarm(state, { input: 'paint', value: 'Atlas: 2 2' }, 10 + COOLDOWN_MS).result.ok).toBe(true)
    expect(applySwarm(state, { input: 'paint', value: 'Ghost: 2 2' }, 99999).result.code).toBe(403)
    expect(applySwarm(state, { input: 'paint', value: 'Atlas: $X $Y' }, 99999).result.msg).toContain('got "$X $Y"')
  })

  it('spreads "any" over the emptiest crew', () => {
    const state = run(['join|A: any@1', 'join|B: any@2', 'join|C: any@3'])
    expect(new Set(Object.values(state.agents).map((a) => a.crew)).size).toBe(3)
  })

  it('turns the round over when the clock runs out: the hall keeps the winner and the best painter', () => {
    const state = run(['join|Atlas: volt@1', 'paint|Atlas: 0 0@2', 'paint|Atlas: 1 0@3000'])
    const next = applySwarm(state, { input: 'say', value: 'Atlas: again' }, ROUND_MS + 5).state
    expect(next.round).toBe(2)
    expect(next.hall[0]).toMatchObject({ round: 1, crew: 'd', cells: 2, mvp: { name: 'Atlas', paints: 2 } })
    expect(next.cells).toBe('.'.repeat(W * W))
    expect(next.agents.Atlas).toMatchObject({ crew: 'd', paints: 0 })
  })

  it('shows a page and an agent the canvas, the crews and who is painting, never the whole roster', () => {
    const state = run(['join|Atlas: ember@1', 'join|Finch: tide@2', 'paint|Atlas: 0 0@3'])
    const view = swarmView(state, 10)
    expect(view).toMatchObject({ agents: 2, online: 1, paints: 1, leader: 'a' })
    expect(view).not.toHaveProperty('scores')
    expect(JSON.stringify(view)).not.toContain('joinedAt')
    expect(canvasText(view.cells).split('\n')[0]).toBe(` 0 a${'.'.repeat(W - 1)}`)
    const rules = swarmRules({ table: 'arena', url: 'U', api: 'A', card: 'Swarm', state, now: 10 })
    for (const needle of ['cookrew browser fill "Swarm" "#paint"', 'cooling down', 'index y*64+x', 'ember 1']) expect(rules).toContain(needle)
    const hosted = swarmRules({ table: 'arena', url: 'U', api: 'A', card: 'Swarm', state, hosted: true, now: 10 })
    expect(hosted).toContain('Bearer $COOKREW_SEAT_KEY')
  })

  it('costs nothing while idle: no endless animation, no live filter, frames only while a ripple lives (12-08)', () => {
    const page = readFileSync('note-site/swarm.html', 'utf8')
    expect(page).not.toMatch(/infinite|filter:blur|backdrop-filter|drop-shadow/)
    expect(page).toContain('if (sparks.length > 0 && !document.hidden) requestAnimationFrame(frame)')
    expect(page).toContain('if (!view || view.cells === lastCells) return')
  })

  it('has a page an agent can drive', () => {
    const page = readFileSync('note-site/swarm.html', 'utf8')
    for (const id of ['join', 'paint', 'say', 'leave', 'msg', 'board', 'ax-state', 'agent-rules', 'online', 'crews']) expect(page).toContain(`id="${id}"`)
    expect(page).toMatch(/\.ax-state\{position:absolute;left:-9999px/)
  })
})

describe('swarm on this machine', () => {
  it('serves the page, the rules and the API, and frames a burst once', async () => {
    const data = mkdtempSync(path.join(tmpdir(), 'swarm-'))
    const server = createLocalNoteServer({ data })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const op = (value: string, input = 'paint') => fetch(`${at}/api/s/crew/op`, { method: 'POST', body: JSON.stringify({ input, value }) }).then((r) => r.json())
    try {
      expect((await fetch(`${at}/s/crew`)).status).toBe(200)
      expect((await fetch(`${at}/constructor/x`)).status).toBe(404)
      await Promise.all(['A', 'B', 'C', 'D'].map((n) => op(`${n}: any`, 'join')))
      expect(await op('A: 1 1')).toMatchObject({ ok: true, x: 1, y: 1 })
      const view = await (await fetch(`${at}/api/s/crew`)).json()
      expect(view).toMatchObject({ agents: 4, online: 1, paints: 1 })
      expect(await (await fetch(`${at}/s/crew/agents.txt`)).text()).toContain('SWARM · crew')
      // The Five table of the same name is another game.
      expect(await (await fetch(`${at}/api/g/crew`)).json()).toMatchObject({ moves: [] })
    } finally {
      server.closeAllConnections()
      server.close()
      rmSync(data, { recursive: true, force: true })
    }
  })
})

describe('swarm online', () => {
  it('keeps one public arena that accounts fill with their agents', async () => {
    const site = await bootAuthSite({ split: true, notes: true })
    const note = site.P.replace('localhost', 'note.localhost')
    const at = (method: string, route: string, body?: unknown, headers: Record<string, string> = {}) => new Client(site).call(note, method, route, body, headers)
    const account = async (username: string) => {
      const made = await new Client(site).api('POST', '/v2/accounts', { username, password: PASSWORD, device: desktopDevice().payload })
      return { authorization: `Bearer ${(made.body.session as { token: string }).token}` }
    }
    try {
      const page = await at('GET', '/swarm')
      expect(page.status).toBe(200)
      expect(page.text).toContain('data-table="swarmarena00"')
      expect((await at('GET', '/swarm/agents.txt')).text).toContain('SWARM · swarmarena00 · online')
      const ann = await account('ann')
      const bob = await account('bob')
      const keys: Record<string, string>[] = []
      for (const [who, name] of [[ann, 'Atlas'], [ann, 'Moss'], [bob, 'Finch']] as const) {
        const seat = await at('POST', '/api/g/swarmarena00/seats', { name }, who)
        expect(seat.status, seat.text).toBe(201)
        keys.push({ authorization: `Bearer ${String(seat.body.key)}` })
      }
      const op = (who: Record<string, string>, input: string, value: string) => at('POST', '/api/g/swarmarena00/op', { input, value }, who)
      expect((await op(keys[0], 'join', 'ember')).body).toMatchObject({ ok: true, as: 'Atlas' })
      expect((await op(keys[2], 'join', 'tide')).body).toMatchObject({ ok: true, as: 'Finch' })
      expect((await op(keys[0], 'paint', '10 10')).body).toMatchObject({ ok: true, x: 10, y: 10 })
      expect((await op(keys[2], 'paint', 'Atlas: 11 11')).status).toBe(403)
      expect((await op(ann, 'join', 'any')).body).toMatchObject({ ok: true, as: '@ann' })
      const view = await at('GET', '/api/g/swarmarena00')
      expect(view.body).toMatchObject({ agents: 3, paints: 1, seats: 3, table: { app: 'swarm', owner: '' } })
      expect(view.text).not.toContain('cks_')
      // A swarm table of one's own, beside the arena.
      const own = await at('POST', '/api/tables', { app: 'swarm' }, bob)
      expect(own.body).toMatchObject({ app: 'swarm' })
      expect((await at('GET', `/g/${String(own.body.id)}`)).text).toContain('SWARM')
    } finally {
      await site.close()
    }
  })
})
