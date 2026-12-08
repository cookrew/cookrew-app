/* auth.cookrew.dev — confirming it is you, for one act on cookrew.dev/me.
 *
 * Loaded between auth-kit.js and auth.js, which hands it the page's own
 * helpers (`ui`) when a `step-up` request asks. One screen and nothing else:
 * the act in words, and the ways THIS account can prove it for THIS act —
 *
 *   a passkey, when the account has one (and the only way for a first
 *     password on such an account);
 *   else the provider the account signs in with, a round trip that comes
 *     straight back here;
 *   else a code: the authenticator, or a recovery code.
 *
 * The rungs themselves are the sign-in ladder's own screens (auth.js), reached
 * with a ladder the registry opens for this request alone. Nothing this page
 * proves counts until cookrew.dev, in the browser that asked, spends the code
 * that comes back — so this script never holds anything worth stealing.
 */
;(() => {
  'use strict'
  const { canPasskey, h, svg } = window.cookrewAuthKit

  /** Copy for each way, in the ladder's own words. */
  const WAYS = {
    passkey: ['key', 'Use your passkey', 'Touch ID, Face ID or a security key'],
    totp: ['code', 'Enter a code from your authenticator', 'The six digits in your authenticator app'],
    recovery: ['life', 'Use a recovery code', 'One of the codes you saved. Each works once.']
  }

  const row = (icon, title, small, onclick) =>
    h(
      'button',
      { type: 'button', class: 'rung', onclick },
      h('span', { class: 'ico', 'aria-hidden': 'true' }, svg(icon)),
      h('span', null, h('b', null, title), h('small', null, small)),
      svg('arrow')
    )

  /** Open (or reopen) this request's ladder, then climb the chosen rung. */
  async function climb(ui, kind, say) {
    const out = await ui.call('POST', '/auth/api/step-up', {})
    if (out.status !== 200 || !out.body.pending) return ui.outcome(out, say, 'That could not start just now. Try again.')
    return ui.rung({ pending: out.body.pending, next: out.body.next || [], expiresAt: out.body.expiresAt }, kind)
  }

  function start(ui, note) {
    const s = ui.summary()
    const step = s.step || { sentence: 'Prove it is you.', passkey: false, providers: [], codes: [] }
    const user = s.username || ''
    const { said, say } = ui.sayer()
    const rows = []
    if (step.passkey && canPasskey()) rows.push(row(...WAYS.passkey, () => climb(ui, 'passkey', say)))
    const providers = (step.providers || []).map((id) => {
      const b = ui.button(`Continue with ${ui.label(id)}`, rows.length === 0 ? 'primary' : '', () => ui.busy(b, () => ui.toProvider(id, say)), id)
      return b
    })
    for (const kind of step.codes || []) {
      if (WAYS[kind]) rows.push(row(...WAYS[kind], () => climb(ui, kind, say)))
    }
    const none = rows.length === 0 && providers.length === 0
    ui.screen([
      h('span', { class: 'badge av', 'aria-hidden': 'true' }, (user[0] || '?').toUpperCase()),
      ...ui.head(
        'Confirm it’s you',
        step.sentence,
        none
          ? step.passkey
            ? 'This account confirms this with its passkey, and passkeys are not available in this browser. Open this link in Safari, Chrome, Edge or Firefox.'
            : 'This account has no passkey, provider or code to confirm with here.'
          : `For @${user}. Then you go straight back to ${s.returnHost || 'cookrew.dev'} to finish.`
      ),
      providers.length > 1 ? h('div', { class: 'pair' }, providers) : providers[0] || null,
      providers.length > 0 && rows.length > 0 ? h('p', { class: 'or' }, 'or') : null,
      rows.length > 0 ? h('div', { class: 'rungs' }, rows) : null,
      said,
      ui.links(ui.notNow())
    ])
    if (note) say(note)
  }

  /** The provider said no, or the person cancelled there: nothing changed, and the way on. */
  function notConfirmed(ui) {
    return ui.screen([
      ui.badge('x', true),
      ...ui.head(null, 'That was not confirmed.', 'The provider did not confirm it, or it was cancelled there. Nothing was changed.'),
      ui.button('Try again', 'primary', () => ui.first()),
      ui.links(ui.notNow())
    ])
  }

  window.cookrewAuthStep = Object.freeze({ start, notConfirmed })
})()

/* ── the second step of a sign-in: the ladder and its rungs ────────────────
 *
 * Moved here from auth.js (signin-ux 12-08), whose page and script budget it
 * outgrew. THE RULES THIS FOLLOWS, the ones GitHub, Google and Apple share:
 *
 *   one primary action — a single way is taken at once, no "continue" tap;
 *   "Try another way" always lists EVERY way this account has, recovery code
 *     included, so no rung is reachable only by luck (it used to bounce back
 *     into the one rung, leaving the recovery code unreachable);
 *   each way says what it is by name, and "approve" says WHERE (the device);
 *   an ended step goes back to the password with the name kept, never to a
 *     "timed out" for the whole sign-in.
 */
;(() => {
  'use strict'
  const { canPasskey, inApp, h, svg } = window.cookrewAuthKit

  const where = (step) => (step.approveOn && step.approveOn.length > 0 ? step.approveOn.map((n) => `“${n}”`).join(' or ') : null)
  const RUNGS = {
    approve: (step) => ['phone', 'Approve on another device', `${where(step) ? `On ${where(step)}: ` : ''}Cookrew there asks for a number from this screen`],
    passkey: () => ['key', 'Use your passkey', 'Touch ID, Face ID, Windows Hello or a security key'],
    elsewhere: () => ['key', inApp() ? 'Use your passkey in your browser' : 'Use your passkey in another browser', inApp() ? 'This app can’t use passkeys; Chrome or Safari can, and you come back here signed in' : 'This browser can’t use passkeys; one that can finishes it, and this page signs you in'],
    totp: () => ['code', 'Enter a code from your authenticator app', 'The six digits it shows now'],
    recovery: () => ['life', 'Use a recovery code', 'One of the codes you saved; each works once']
  }
  const row = (step, kind, onclick, best) => {
    const [icon, title, small] = RUNGS[kind](step)
    return h(
      'button',
      { type: 'button', class: `rung${best ? ' best' : ''}`, onclick },
      h('span', { class: 'ico', 'aria-hidden': 'true' }, svg(icon)),
      h('span', null, h('b', null, title), h('small', null, small)),
      svg('arrow')
    )
  }
  const path = (step) => `/v2/sessions/${encodeURIComponent(step.pending)}`
  const kicker = (ui) => (ui.stepIntent() ? 'Confirm it’s you' : 'Two-step verification')

  /** The ways, in order: approve first when there is a device to ask, the passkey here or handed over, the code. */
  function ways(step) {
    const offered = (step.next || []).filter((k) => RUNGS[k])
    const list = []
    if (offered.includes('approve')) list.push('approve')
    if (offered.includes('passkey')) list.push(canPasskey() ? 'passkey' : 'elsewhere')
    if (offered.includes('totp')) list.push('totp')
    return { list, rescue: offered.includes('recovery') }
  }

  /**
   * PROVE IT'S YOU. `chosen` is true when the person asked to see every way
   * ("Try another way"); without it, an account with ONE way goes straight to it.
   */
  function ladder(ui, step, note, chosen) {
    if (ui.stepIntent()) return ui.first(note)
    const { said, say } = ui.sayer()
    const { list, rescue } = ways(step)
    if (!chosen && note === undefined && list.length === 1) return rung(ui, step, list[0])
    if (!chosen && note === undefined && list.length === 0 && rescue) return rung(ui, step, 'recovery')
    const user = ui.who()
    ui.screen([
      ...ui.head(kicker(ui), 'Confirm it’s you.', `${user ? `Signing in as @${user}. ` : ''}${list.length > 1 ? 'Choose how.' : list.length === 1 ? 'This is the second step on this account.' : ''}`),
      list.length > 0 ? h('div', { class: 'rungs' }, list.map((k, i) => row(step, k, () => rung(ui, step, k), i === 0 && list.length > 1))) : null,
      said,
      rescue
        ? h('p', { class: 'note' }, list.length > 0 ? 'Lost your phone, passkey or authenticator? ' : '', ui.link('Use a recovery code', () => rung(ui, step, 'recovery')))
        : list.length <= 1
          ? h('p', { class: 'note' }, 'No other way is set up on this account. If you can’t use this one, sign in on a device you already use and add a passkey or an authenticator under Account & security.')
          : null,
      ui.links(ui.link('Use a different account', () => ui.signIn('', true)), ui.notNow('Cancel sign-in'))
    ])
    if (note) say(note)
  }

  /** The way back from a rung: every way, by name. */
  const another = (ui, step) => ui.links(ui.link('Try another way', () => ladder(ui, step, undefined, true)), ui.notNow('Cancel sign-in'))

  function rung(ui, step, kind) {
    if (kind === 'passkey') return ui.passkeyScreen(step)
    if (kind === 'elsewhere') return window.cookrewAuthEnrol.handOff(ui.enrolUi(), step)
    if (kind === 'approve') return approve(ui, step)
    return typed(ui, step, kind)
  }

  function typed(ui, step, kind) {
    const { said, say } = ui.sayer()
    const totp = kind === 'totp'
    const code = totp
      ? ui.field('Six-digit code', { class: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', placeholder: '000000', 'data-focus': true })
      : ui.field('Recovery code', { class: 'mono', autocomplete: 'off', maxlength: '20', placeholder: 'ABCD-EFGH', 'data-focus': true })
    const { send, submit } = ui.submitter('Verify', 'primary', async () => {
      const value = code.input.value.trim()
      if (!value) return say(totp ? 'Type the six digits.' : 'Type one of your recovery codes.')
      ui.rescue(!totp)
      const out = await ui.call('POST', `${path(step)}/${kind}`, { code: value })
      // A code that did not work is cleared: the app shows a new one, and a spent rescue code stays spent.
      if (out.status === 401) {
        code.input.value = ''
        code.input.focus()
      }
      return ui.outcome(out, say, 'That code did not work. Try again.')
    })
    if (totp) {
      code.input.addEventListener('input', () => {
        const digits = code.input.value.replace(/\D/g, '').slice(0, 6)
        if (digits !== code.input.value) code.input.value = digits
        if (digits.length === 6) submit()
      })
    }
    ui.screen([
      ...(totp
        ? ui.head(kicker(ui), 'Enter your code.', 'Open your authenticator app (Google Authenticator or the like) and type the six digits it shows for Cookrew.')
        : ui.head(kicker(ui), 'Use a recovery code.', 'One of the codes you saved when you set up your second step. Each one works once.')),
      ui.form([code.row, send, said], submit),
      another(ui, step)
    ])
  }

  /** Ask the account's signed-in devices; the number on this screen is typed there. */
  async function approve(ui, step) {
    const place = where(step)
    const asking = ui.screen([...ui.head(kicker(ui), place ? `Asking ${place}…` : 'Asking your other device…', null), h('p', { class: 'wait' }, 'Sending the request.'), another(ui, step)])
    const asked = await ui.call('POST', `${path(step)}/approve`, {})
    if (!asking()) return undefined
    if (asked.status !== 202) return ui.outcome(asked, (text) => ladder(ui, step, text, true), 'No other signed-in device of this account could be asked. Choose another way.')
    const { said, say } = ui.sayer()
    const until = asked.body.expiresAt || step.expiresAt
    const line = h('p', { class: 'wait' })
    const match = step.match === undefined || step.match === null ? null : String(step.match)
    const live = ui.screen([
      ...ui.head(
        kicker(ui),
        place ? `Check ${place}.` : 'Check your other device.',
        `On that device open Account & security → Requests: in the Cookrew app, or at auth.cookrew.dev/account in a browser. It shows this sign-in${match ? ' and asks for this number' : ''}.`
      ),
      // Read out as digits, not as a quantity: "four two", not "forty-two".
      match ? h('p', { class: 'match', role: 'status', 'aria-label': match.split('').join(' ') }, match) : null,
      match ? h('p', { class: 'cap mcap' }, `Type this number on ${place || 'your other device'}`) : null,
      h('div', { class: 'warn' }, 'Check the device named there is this one. ', h('b', null, 'Never approve a sign-in you didn’t start.')),
      line,
      said,
      another(ui, step)
    ])
    const tick = () => {
      const left = until - ui.now()
      if (left <= 0) return ui.lost('That approval ran out before anyone answered it. Sign in again to ask once more.')
      line.textContent = `Waiting for an approval · ${ui.clock(left)} left`
      return undefined
    }
    tick()
    ui.every(tick, 1000)
    let polling = false
    ui.every(async () => {
      if (polling) return
      polling = true
      const out = await ui.call('GET', path(step))
      polling = false
      if (!live() || out.status === 202) return
      if (out.status === 0) return say('Cookrew could not be reached. Still waiting; check your connection.')
      ui.outcome(out, (text) => ladder(ui, step, text, true), 'That sign-in was not approved.')
    }, 2000)
    return undefined
  }

  window.cookrewAuthLadder = Object.freeze({ ladder, rung, ways })
})()
