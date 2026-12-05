/* auth.cookrew.dev — signing in again to open your machines in the console.
 *
 * Loaded between auth-kit.js and auth.js, which hands it the page's own
 * helpers (`ui`) when a `grant` request asks. One screen: whose machines, the
 * passkey (when this account has one and this browser can use it), the
 * account password (when it has one), and the way back.
 *
 * One sign-in (owner 2026-12-04): the console never asks for a proof on its
 * own page any more. When its twelve-hour pass runs out it sends the person
 * here, and the proof is made here: a passkey touched, or the password typed.
 * Nothing done on this page counts until the console that asked, in the
 * browser that asked, spends the code that goes back — so this script never
 * holds anything worth stealing, and never sees the pass.
 */
;(() => {
  'use strict'
  const { h, unb64u, wireAssertion, canPasskey } = window.cookrewAuthKit

  function start(ui, note) {
    const s = ui.summary()
    const user = s.username || ''
    const home = s.returnHost || 'the console'
    const ways = s.grant || { passkey: false, password: true }
    const usePasskey = ways.passkey && canPasskey()
    const { said, say } = ui.sayer()
    let touching = false

    async function touch() {
      if (touching) return
      touching = true
      try {
        const options = await ui.call('POST', '/auth/api/grant/options', {})
        if (options.status !== 200) return ui.outcome(options, say, 'A passkey could not be asked for just now. Try again.')
        const o = options.body.passkey
        let credential
        try {
          credential = await navigator.credentials.get({
            publicKey: {
              challenge: unb64u(o.challenge),
              rpId: o.rpId,
              timeout: o.timeout,
              userVerification: o.userVerification,
              allowCredentials: (o.allowCredentials || []).map((c) => ({ type: 'public-key', id: unb64u(c.id) }))
            }
          })
        } catch {
          return say(ways.password ? 'No passkey was used. Try again, or type your account password.' : 'No passkey was used. Try again.')
        }
        const out = await ui.call('POST', '/auth/api/grant', { credential: wireAssertion(credential) })
        return ui.outcome(out, say, 'That passkey did not answer for this account. Try again.')
      } finally {
        touching = false
      }
    }

    const parts = []
    if (usePasskey) parts.push(ui.button('Use your passkey', 'primary', () => void touch(), 'key'))
    if (ways.password) {
      const pass = ui.field('Account password', {
        type: 'password',
        name: 'password',
        autocomplete: 'current-password',
        maxlength: '256',
        ...(usePasskey ? {} : { 'data-focus': true })
      })
      const { send, submit } = ui.submitter('Open my machines', usePasskey ? '' : 'primary', async () => {
        const password = pass.input.value
        if (!password) return say('Type your account password.')
        const out = await ui.call('POST', '/auth/api/grant', { password })
        const b = out.body || {}
        if (out.status === 401 && b.error === 'wrong') {
          pass.input.value = ''
          pass.input.focus()
          const left = Number(b.triesLeft)
          return say(left === 1 ? 'That is not the account password. One more try before a minute’s rest.' : 'That is not the account password.')
        }
        return ui.outcome(out, say, 'That did not go through. Try again.')
      })
      if (usePasskey) parts.push(h('p', { class: 'or' }, 'or use your password'))
      parts.push(ui.form([pass.row, send], submit))
    }
    const how = usePasskey ? (ways.password ? 'Use your passkey, or type your account password.' : 'Use your passkey.') : 'Type your account password.'
    ui.screen([
      h('span', { class: 'badge av', 'aria-hidden': 'true' }, (user[0] || '?').toUpperCase()),
      ...ui.head(
        'Open your machines',
        how,
        `For @${user}. It opens every machine of this account in the console for 12 hours, then you go straight back to ${home}.`
      ),
      ...parts,
      said,
      ...(ways.password ? [h('p', { class: 'note' }, 'The console never asks for this password itself. If a page other than this one asks for it, do not type it.')] : []),
      ui.links(ui.notNow())
    ])
    if (!usePasskey && !ways.password) say('This account has no password, and this browser cannot use a passkey. Open the console in a browser that can.')
    if (note) say(note)
  }

  window.cookrewAuthGrant = Object.freeze({ start })
})()
