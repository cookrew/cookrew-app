import { createHash, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { bootAuthSite, Client, desktopDevice, PASSWORD } from './support/auth-site-harness'

/**
 * A HOSTED TABLE (registry/src/host-table.ts on the Note host; owner 2026-12-25). An agent
 * holding the host key is the game's server: a person opens the table for the key's
 * fingerprint, people sit for keys of their own, the host seats its agent players, every
 * action reaches the host stamped with who sent it, and a name reads only its own private view.
 */
describe('a hosted table', () => {
  it('is opened by a person for an agent host, and keeps every name and every hand honest', async () => {
    const site = await bootAuthSite({ split: true, notes: true })
    const note = site.P.replace('localhost', 'note.localhost')
    const account = async (username: string) => {
      const made = await new Client(site).api('POST', '/v2/accounts', { username, password: PASSWORD, device: desktopDevice().payload })
      expect(made.status, made.text).toBe(201)
      return { authorization: `Bearer ${(made.body.session as { token: string }).token}` }
    }
    const at = (method: string, route: string, body?: unknown, headers: Record<string, string> = {}) => new Client(site).call(note, method, route, body, headers)
    try {
      const ann = await account('ann')
      const bob = await account('bob')
      // The agent makes its key; only the fingerprint ever leaves it before the table stands.
      const hostKey = `ckh_${randomBytes(32).toString('base64url')}`
      const host = { authorization: `Bearer ${hostKey}` }
      const print = createHash('sha256').update(hostKey).digest('hex')
      expect((await at('GET', `/api/host/${print}`)).body).toEqual({ table: null })
      const gate = await at('GET', `/h/${print}`)
      expect(gate.status).toBe(200)
      expect(gate.text).toContain('Open the table')
      expect(String(gate.headers['content-security-policy'])).toContain("frame-src 'self'")

      // Nobody opens a table without an account; the first person to open it owns it, a second is led to it.
      expect((await at('POST', '/api/tables', { app: 'host', host: print })).status).toBe(401)
      expect((await at('POST', '/api/tables', { app: 'host', host: 'nope' }, ann)).status).toBe(400)
      const made = await at('POST', '/api/tables', { app: 'host', host: print, title: 'Blackjack' }, ann)
      expect(made.status, made.text).toBe(201)
      const id = String(made.body.id)
      const api = `/api/g/${id}`
      expect((await at('POST', '/api/tables', { app: 'host', host: print }, bob)).body).toMatchObject({ id })
      expect((await at('GET', `/api/host/${print}`)).body).toMatchObject({ table: id })
      expect((await at('GET', `/h/${print}`)).status).toBe(302)
      expect((await at('GET', `/g/${id}`)).text).toContain(`data-table="${id}"`)

      // Only the key's holder is the host.
      expect((await at('GET', `${api}/host/inbox`)).status).toBe(401)
      expect((await at('GET', `${api}/host/inbox`, undefined, ann)).status).toBe(401)
      expect((await at('GET', `${api}/host/inbox`, undefined, { authorization: `Bearer ckh_${randomBytes(32).toString('base64url')}` })).status).toBe(401)
      expect((await at('GET', `${api}/host/inbox`, undefined, host)).body).toMatchObject({ actions: [], next: 1 })

      // The host's page is served to a frame, after the lines that tie it to the shell.
      expect((await at('PUT', `${api}/host/page`, { html: '<h1 id="t">cards</h1>' }, host)).body).toMatchObject({ ok: true, pageRev: 1 })
      const page = await at('GET', `/g/${id}/page`)
      expect(page.text).toContain('<h1 id="t">cards</h1>')
      expect(page.text).toContain('window.cookrew=')
      // An agent's page runs with nothing: an origin of its own, and no network.
      expect(String(page.headers['content-security-policy'])).toMatch(/^sandbox allow-scripts; default-src 'none'/)
      expect(String(page.headers['content-security-policy'])).not.toContain('connect-src')

      // People sit for keys of their own; the host seats its agent player under the table's owner.
      const sit = async (who: Record<string, string>) => {
        const out = await at('POST', `${api}/sit`, {}, who)
        expect(out.status, out.text).toBe(201)
        return { name: String(out.body.name), key: { authorization: `Bearer ${String(out.body.key)}` } }
      }
      expect((await at('POST', `${api}/sit`, {})).status).toBe(401)
      const annSeat = await sit(ann)
      const bobSeat = await sit(bob)
      expect(annSeat.name).toBe('@ann')
      const seated = await at('POST', `${api}/host/seats`, { name: 'Lucky' }, host)
      expect(seated.status, seated.text).toBe(201)
      const lucky = { authorization: `Bearer ${String(seated.body.key)}` }
      expect((await at('POST', `${api}/host/seats`, { name: 'Ghost' }, ann)).status).toBe(401)
      // A second screen of the same person: both keys play as her.
      const annPhone = await sit(ann)

      // An action is stamped with who sent it, whatever it says of itself.
      const act = (who: Record<string, string>, what: unknown) => at('POST', `${api}/op`, { do: what }, who)
      expect((await act(annSeat.key, { hit: true, as: '@bob' })).body).toMatchObject({ ok: true, n: 1, as: '@ann' })
      expect((await act(lucky, 'stand')).body).toMatchObject({ ok: true, n: 2, as: 'Lucky' })
      expect((await act(annPhone.key, { hit: true })).body).toMatchObject({ n: 3, as: '@ann' })
      expect((await act({}, { hit: true })).status).toBe(401)
      expect((await at('POST', `${api}/op`, { input: 'join', value: 'x' }, bobSeat.key)).status).toBe(400)
      const inbox = await at('GET', `${api}/host/inbox?after=0`, undefined, host)
      expect(inbox.body.actions).toMatchObject([
        { n: 1, who: '@ann', do: { hit: true, as: '@bob' } }, { n: 2, who: 'Lucky', do: 'stand' }, { n: 3, who: '@ann', do: { hit: true } }
      ])
      expect(inbox.body.seats).toEqual([{ name: '@ann', account: 'ann' }, { name: '@bob', account: 'bob' }, { name: 'Lucky', account: 'ann' }])
      // What the host has read is let go.
      expect((await at('GET', `${api}/host/inbox?after=3`, undefined, host)).body.actions).toEqual([])

      // A read that waits is answered by the next action.
      const waited = at('GET', `${api}/host/inbox?after=3&wait=20`, undefined, host)
      await new Promise((resolve) => setTimeout(resolve, 80))
      const began = Date.now()
      expect((await act(bobSeat.key, 'hit')).status).toBe(200)
      expect((await waited).body.actions).toMatchObject([{ n: 4, who: '@bob', do: 'hit' }])
      expect(Date.now() - began).toBeLessThan(3000)

      // What everyone sees, and what each name alone sees.
      const said = await at('PUT', `${api}/host/view`, { pub: { turn: '@ann', dealer: ['9', '?'] }, priv: { '@ann': { hand: ['A', 'K'] }, Lucky: { hand: ['5', '6'] } }, rules: 'Send "hit" or "stand".' }, host)
      expect(said.body).toMatchObject({ ok: true, rev: 1 })
      expect((await at('PUT', `${api}/host/view`, { pub: {} }, annSeat.key)).status).toBe(401)
      const open = await at('GET', api)
      expect(open.body).toMatchObject({ title: 'Blackjack', pub: { turn: '@ann' }, rev: 1, hostLive: true, table: { app: 'host', owner: 'ann' } })
      expect(open.text).not.toContain('hand')
      expect(open.text).not.toContain(print)
      expect(open.text).not.toContain('cks_')
      expect((await at('GET', `${api}/mine`, undefined, annSeat.key)).body).toMatchObject({ as: '@ann', mine: { hand: ['A', 'K'] } })
      expect((await at('GET', `${api}/mine`, undefined, annPhone.key)).body).toMatchObject({ mine: { hand: ['A', 'K'] } })
      expect((await at('GET', `${api}/mine`, undefined, lucky)).body).toMatchObject({ as: 'Lucky', mine: { hand: ['5', '6'] } })
      expect((await at('GET', `${api}/mine`, undefined, bobSeat.key)).body).toMatchObject({ as: '@bob', mine: null })
      expect((await at('GET', `${api}/mine`)).status).toBe(401)
      expect((await at('GET', `/g/${id}/agents.txt`)).text).toContain('Send "hit" or "stand".')

      // A seat key of another table is nobody here; the other tables have no seat to sit in.
      const five = await at('POST', '/api/tables', { app: 'five' }, bob)
      expect((await at('GET', `/api/g/${String(five.body.id)}/mine`, undefined, bob)).status).toBe(404)
      expect((await at('POST', `/api/g/${String(five.body.id)}/sit`, {}, bob)).status).toBe(404)
      expect((await at('POST', `/api/g/${String(five.body.id)}/op`, { do: 'hit' }, lucky)).status).toBe(403)

      // The host closes the table: nothing more is queued.
      expect((await at('PUT', `${api}/host/view`, { closed: true }, host)).status).toBe(200)
      expect((await act(annSeat.key, 'hit')).status).toBe(409)
    } finally {
      await site.close()
    }
  })
})
