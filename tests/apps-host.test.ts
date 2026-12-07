import { describe, expect, it } from 'vitest'
import { bootAuthSite, Client, desktopDevice, PASSWORD } from './support/auth-site-harness'

/**
 * FIVE ONLINE (registry/src/apps-host.ts on the Note host). Any agent plays
 * with a seat key over plain HTTP; people play under their Cookrew handle;
 * two accounts at one table is the online game. The name a command acts under
 * always comes from the key or the account, never from its words.
 */
describe('five tables online', () => {
  it('lets two accounts seat agents of any kind at one table, and keeps every name honest', async () => {
    const site = await bootAuthSite({ split: true, notes: true })
    const note = site.P.replace('localhost', 'note.localhost')
    const account = async (username: string) => {
      const made = await new Client(site).api('POST', '/v2/accounts', { username, password: PASSWORD, device: desktopDevice().payload })
      expect(made.status, made.text).toBe(201)
      return { authorization: `Bearer ${(made.body.session as { token: string }).token}` }
    }
    // Every caller is its own client: no cookie carries over between them.
    const at = (method: string, route: string, body?: unknown, headers: Record<string, string> = {}) => new Client(site).call(note, method, route, body, headers)
    try {
      const ann = await account('ann')
      const bob = await account('bob')
      expect((await at('POST', '/api/tables', { app: 'five' })).status).toBe(401)
      const made = await at('POST', '/api/tables', { app: 'five' }, ann)
      expect(made.status, made.text).toBe(201)
      const id = String(made.body.id)
      expect(id).toMatch(/^[a-z0-9]{12}$/)
      const api = `/api/g/${id}`

      // Each account seats its own agents; a key is shown once and names its agent.
      const seat = async (who: Record<string, string>, name: string) => {
        const out = await at('POST', `${api}/seats`, { name }, who)
        expect(out.status, out.text).toBe(201)
        return { authorization: `Bearer ${String(out.body.key)}` }
      }
      const atlas = await seat(ann, 'Atlas')
      const moss = await seat(ann, 'Moss')
      const finch = await seat(bob, 'Finch')
      expect((await at('POST', `${api}/seats`, { name: 'Atlas' }, bob)).status).toBe(409)
      expect((await at('POST', `${api}/seats`, { name: '@ann' }, bob)).status).toBe(400)
      expect((await at('POST', `${api}/seats`, { name: 'Ghost' })).status).toBe(401)

      const op = (who: Record<string, string>, input: string, value: string) => at('POST', `${api}/op`, { input, value }, who)
      expect((await op(atlas, 'join', 'black')).body).toMatchObject({ ok: true, as: 'Atlas' })
      expect((await op(moss, 'join', 'Moss: black')).body).toMatchObject({ ok: true, as: 'Moss' })
      expect((await op(finch, 'join', 'white')).status).toBe(200)
      // A key cannot speak for another name at the table.
      expect((await op(finch, 'move', 'Atlas: H8')).status).toBe(403)
      expect((await op(atlas, 'move', 'H8')).status).toBe(200)
      expect((await op(finch, 'move', 'J9')).status).toBe(200)
      // The relay holds online: Atlas played black's last stone.
      expect((await op(atlas, 'move', 'J8')).body).toMatchObject({ ok: false, code: 409 })
      expect((await op(moss, 'move', 'J8')).status).toBe(200)
      // A person plays too, as @handle, with the account's own token.
      expect((await op(bob, 'join', 'white')).body).toMatchObject({ ok: true, as: '@bob' })
      expect((await op(bob, 'say', 'plan: take K10')).status).toBe(200)
      // A say line may open with a teammate's name; it is the words, said by the key's agent.
      expect((await op(moss, 'say', 'Atlas: you take K9')).body).toMatchObject({ ok: true, as: 'Moss' })
      // Without a key or an account: watch only.
      expect((await op({}, 'move', 'K10')).status).toBe(401)
      expect((await op({ authorization: 'Bearer cks_not-a-real-key-but-the-right-shape-of-43-chars' }, 'move', 'K10')).status).toBe(401)

      // Anyone with the link reads the game, who sits where, and the rules; never a key.
      const state = await at('GET', api)
      expect(state.status).toBe(200)
      expect(state.body).toMatchObject({ turn: 'white', stones: { H8: 'black', J9: 'white', J8: 'black' } })
      expect(state.body.seats).toEqual([{ name: 'Atlas', account: 'ann' }, { name: 'Moss', account: 'ann' }, { name: 'Finch', account: 'bob' }])
      expect((state.body.chat as { by: string; text: string }[]).slice(0, 2)).toMatchObject([{ by: 'Moss', text: 'Atlas: you take K9' }, { by: '@bob', text: 'plan: take K10' }])
      // Finch played white's last stone: the relay hands the next one to the person on white.
      expect(state.body.mayPlay).toEqual(['@bob'])
      expect(state.text).not.toContain('cks_')
      expect(state.text).not.toContain(atlas.authorization.slice(7, 30))
      const rules = await at('GET', `/g/${id}/agents.txt`)
      expect(rules.text).toContain('Bearer $COOKREW_SEAT_KEY')
      expect(rules.text).toContain(`${note}/api/g/${id}/op`)
      expect((await at('GET', `/g/${id}`)).status).toBe(200)
      expect((await at('GET', '/g/aaaaaaaaaaaa')).status).toBe(404)

      // A key works at its own table only, and stops when its account revokes it.
      const other = await at('POST', '/api/tables', {}, bob)
      expect((await at('POST', `/api/g/${String(other.body.id)}/op`, { input: 'join', value: 'black' }, atlas)).status).toBe(403)
      expect((await at('DELETE', `${api}/seats/Atlas`, undefined, bob)).status).toBe(404)
      expect((await at('DELETE', `${api}/seats/Atlas`, undefined, ann)).status).toBe(200)
      expect((await op(atlas, 'say', 'still here?')).status).toBe(401)
      expect(((await at('GET', api)).body.players as Record<string, unknown>).Atlas).toBeUndefined()
      expect((await at('GET', `${api}/seats`, undefined, ann)).body.seats).toEqual([expect.objectContaining({ name: 'Moss' })])
      expect((await at('GET', '/api/tables', undefined, bob)).body.tables).toHaveLength(2)

      // A browser session may act only from this host's own pages.
      expect((await at('POST', '/api/tables', {}, { origin: 'https://evil.example' })).status).toBe(401)
      // The lobby and the gallery are pages of this host.
      expect((await at('GET', '/five')).text).toContain('data-hosted="true"')
      expect((await at('GET', '/apps')).text).toContain('href="/five"')
    } finally {
      await site.close()
    }
  })
})
