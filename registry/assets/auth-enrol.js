/* auth.cookrew.dev — adding a passkey: the screens of a `passkey` request.
 *
 * Loaded between auth-kit.js and auth.js, which hands it the page's own
 * helpers (`ui`) when a request opened by a signed-in Cookrew asks to add a
 * passkey. Two screens and nothing else:
 *
 *   PROVE   an account with no password proves it is the owner with a provider
 *           it already linked — the same round trip every other "add a way
 *           back in" asks of it. The registry holds what that earns; this
 *           script never sees it.
 *   CREATE  navigator.credentials.create with the registry's options, whose
 *           rpId is the product's host, so the passkey opens the account here
 *           and on cookrew.dev. The registry verifies it and holds it until
 *           the Cookrew that asked writes it.
 *
 * Every refusal is the registry's own sentence, or one that says what to do.
 */
;(() => {
  'use strict'
  const { unb64u, b64u, canPasskey, h } = window.cookrewAuthKit

  /** A name the person will recognise in Security later. They can change it. */
  function nameGuess() {
    const ua = navigator.userAgent || ''
    if (/iPhone/.test(ua)) return 'Face ID on this iPhone'
    if (/iPad/.test(ua)) return 'Passkey on this iPad'
    if (/Android/.test(ua)) return 'Passkey on this Android phone'
    if (/Mac OS X|Macintosh/.test(ua)) return 'Touch ID on this Mac'
    if (/Windows/.test(ua)) return 'Windows Hello on this PC'
    return 'Passkey'
  }

  const wireCredential = (credential) => ({
    id: credential.id,
    rawId: b64u(credential.rawId),
    type: credential.type,
    response: {
      clientDataJSON: b64u(credential.response.clientDataJSON),
      attestationObject: b64u(credential.response.attestationObject)
    }
  })

  const publicKeyOf = (o) => ({
    challenge: unb64u(o.challenge),
    rp: o.rp,
    user: { id: unb64u(o.user.id), name: o.user.name, displayName: o.user.displayName },
    pubKeyCredParams: o.pubKeyCredParams,
    authenticatorSelection: o.authenticatorSelection,
    attestation: o.attestation,
    timeout: o.timeout,
    excludeCredentials: (o.excludeCredentials || []).map((c) => ({ type: 'public-key', id: unb64u(c.id) }))
  })

  /** What a browser's refusal means to the person holding it. */
  function refusalOf(error) {
    const name = error && error.name
    if (name === 'InvalidStateError') return 'This browser or security key already holds a passkey for this account. Use another one, or close this tab.'
    if (name === 'NotSupportedError') return 'This browser cannot make that kind of passkey. Try Safari, Chrome, Edge or Firefox.'
    if (name === 'SecurityError') return 'This browser refused to make a passkey for cookrew.dev here. Open the link in your usual browser and try again.'
    return 'No passkey was made. Press Create passkey to try again.'
  }

  function start(ui, note) {
    const s = ui.summary()
    const user = s.username || ''
    const enrol = s.enrol || { needs: 'ready', providers: [] }
    const top = [h('span', { class: 'badge av', 'aria-hidden': 'true' }, (user[0] || '?').toUpperCase())]
    if (!canPasskey()) {
      return ui.screen([
        ...top,
        ...ui.head('Security', `Add a passkey to @${user}.`, 'Passkeys are not available in this browser. Open this link in Safari, Chrome, Edge or Firefox on a device with Touch ID, Face ID, Windows Hello or a security key.'),
        ui.links(ui.notNow())
      ])
    }
    return enrol.needs === 'provider' ? prove(ui, top, user, enrol.providers || [], note) : create(ui, top, user, note)
  }

  function prove(ui, top, user, providers, note) {
    const { said, say } = ui.sayer()
    const names = providers.map((id) => ui.label(id)).join(' or ')
    const buttons = providers.map((id) => {
      const b = ui.button(`Continue with ${ui.label(id)}`, providers.length === 1 ? 'primary' : '', () => ui.busy(b, () => ui.toProvider(id, say)), id)
      return b
    })
    ui.screen([
      ...top,
      ...ui.head(
        'Security',
        `Add a passkey to @${user}.`,
        names
          ? `First prove it’s you with ${names}, the way this account signs in. You come straight back here, and then your browser asks for Touch ID.`
          : 'This account has no way to prove it is you on this page. Add the passkey from a device signed in with a password.'
      ),
      buttons.length > 1 ? h('div', { class: 'pair' }, buttons) : buttons[0] || null,
      said,
      ui.links(ui.notNow())
    ])
    if (note) say(note)
  }

  function create(ui, top, user, note) {
    const { said, say } = ui.sayer()
    const name = ui.field('Name', { maxlength: '64', value: nameGuess(), autocomplete: 'off' }, 'How this passkey is listed in Security.')
    const { send, submit } = ui.submitter('Create passkey', 'primary', () => ceremony(ui, name.input.value, say))
    ui.screen([
      ...top,
      ...ui.head(
        'Security',
        `Add a passkey to @${user}.`,
        'Your browser will ask for Touch ID, Face ID, Windows Hello or a security key. After that, the passkey signs you in to Cookrew.'
      ),
      ui.form([name.row, send, said], submit),
      ui.links(ui.notNow())
    ])
    if (note) say(note)
  }

  /** A proof that ran out or was spent sends the person back to prove it again, saying so. */
  function again(ui, out) {
    const s = ui.summary()
    ui.setEnrol({ needs: 'provider', providers: out.body.providers || (s.enrol && s.enrol.providers) || [] })
    return start(ui, out.body.message)
  }

  async function ceremony(ui, rawName, say) {
    const label = String(rawName || '').trim()
    if (label.length > 64) return say('Keep the name to 64 characters or fewer.')
    const options = await ui.call('POST', '/auth/api/passkey/options', {})
    if (options.status === 403 && options.body.error === 'step_up') return again(ui, options)
    if (options.status !== 200) return ui.outcome(options, say, 'A passkey could not be started just now. Try again.')
    let credential
    try {
      credential = await navigator.credentials.create({ publicKey: publicKeyOf(options.body) })
    } catch (error) {
      // Told to the registry by name only, so a failure here shows in its log.
      void ui.call('POST', '/auth/api/passkey', { failed: String((error && error.name) || 'unknown') })
      return say(refusalOf(error))
    }
    if (!credential) return say(refusalOf(null))
    say('Saving the passkey…', true)
    const out = await ui.call('POST', '/auth/api/passkey', { name: label, credential: wireCredential(credential) })
    if (out.status === 403 && out.body.error === 'step_up') return again(ui, out)
    return ui.outcome(out, say, 'That passkey was not added. Press Create passkey to try again.')
  }

  /** The provider said no, or the person cancelled there: nothing was added, and the way on. */
  function notConfirmed(ui) {
    return ui.screen([
      ui.badge('x', true),
      ...ui.head(null, 'That was not confirmed.', 'The provider did not confirm it, or it was cancelled there. No passkey was added.'),
      ui.button('Try again', 'primary', () => ui.first()),
      ui.links(ui.notNow())
    ])
  }

  /**
   * A passkey from the registry's creation options, for the sign-in set-up
   * (auth.js): the wire credential, or the sentence a refusal means.
   */
  async function makePasskey(options) {
    try {
      const credential = await navigator.credentials.create({ publicKey: publicKeyOf(options) })
      return credential ? { credential: wireCredential(credential) } : { error: refusalOf(null) }
    } catch (error) {
      return { error: refusalOf(error) }
    }
  }

  /** The passkey just made in a set-up, asked for once (auth.js · setupProve). {credential} or {error}. */
  async function usePasskey(o) {
    try {
      const credential = await navigator.credentials.get({
        publicKey: {
          challenge: unb64u(o.challenge),
          rpId: o.rpId,
          timeout: o.timeout,
          userVerification: o.userVerification,
          allowCredentials: (o.allowCredentials || []).map((c) => ({ type: 'public-key', id: unb64u(c.id) }))
        }
      })
      return credential ? { credential: window.cookrewAuthKit.wireAssertion(credential) } : { error: 'The passkey was not used. Try again.' }
    } catch {
      return { error: 'The passkey was not used. Try again.' }
    }
  }

  /* ── the passkey step in another browser (owner 2026-12-08) ─────────────── */

  /** Where a link opens: Chrome on Android, Safari on an iPhone, else wherever the person pastes it. */
  function opener(url) {
    const ua = navigator.userAgent || ''
    // A web view marked CookrewPhone/ in its user agent (the retired phone shell's) loads no intent: or
    // x-safari- link: it was to open this https link itself, in the phone's browser. The native app
    // runs this whole page in the phone's browser and never meets this.
    if (/CookrewPhone\//.test(ua)) return { name: 'your browser', href: url }
    if (/Android/.test(ua)) return { name: 'Chrome', href: `intent://${url.replace(/^https:\/\//, '')}#Intent;scheme=https;package=com.android.chrome;end` }
    if (/iPhone|iPad/.test(ua)) return { name: 'Safari', href: `x-safari-${url}` }
    return null
  }

  /**
   * THIS BROWSER CANNOT USE PASSKEYS: one tap opens the step in one that can,
   * and this page waits. When the passkey answers there, this sign-in finishes
   * HERE, on its own, and goes back to where it was asked from.
   */
  async function handOff(ui, step) {
    const { said, say } = ui.sayer()
    const path = `/v2/sessions/${encodeURIComponent(step.pending)}`
    const out = await ui.call('POST', `${path}/elsewhere`, {})
    if (out.status !== 201 || typeof out.body.url !== 'string') return ui.outcome(out, (text) => ui.ladder(step, text), 'That could not be handed over just now.')
    const url = out.body.url
    const app = opener(url)
    const open = () => (app ? location.assign(app.href) : undefined)
    const copy = ui.button('Copy link', app ? '' : 'primary', () =>
      navigator.clipboard.writeText(url).then(() => say('Copied. Open it in a browser that has your passkey.', true), () => say(url, true))
    , 'copy')
    const wait = h('p', { class: 'wait' }, app ? `Waiting for your passkey in ${app.name}…` : 'Waiting for your passkey…')
    const live = ui.screen([
      ...ui.head('One more step', app ? `Use your passkey in ${app.name}.` : 'Use your passkey in another browser.', app ? `${cap(app.name)} opens. Touch your passkey there, then come back: this page finishes signing you in by itself.` : 'Open this link in a browser that has your passkey, touch it there, then come back: this page finishes by itself.'),
      app ? ui.button(`Open ${app.name}`, 'primary', open, 'key') : null,
      copy,
      wait,
      said,
      ui.links(ui.link('Try another way', () => ui.ladder(step, undefined, true)), ui.notNow('Cancel sign-in'))
    ])
    // A reload here must not lose the hand-over: the link and the sign-in it belongs to are kept for this tab.
    try {
      sessionStorage.setItem(WAIT_KEY, JSON.stringify({ pending: step.pending, url }))
    } catch {
      /* storage that refuses keeps nothing */
    }
    open()
    let asking = false
    ui.every(async () => {
      if (asking || !live()) return
      asking = true
      const now = await ui.call('GET', path)
      asking = false
      if (!live() || now.status === 202 || now.status === 0) return
      clearWait()
      ui.outcome(now, (text) => ui.ladder(step, text), 'That sign-in did not finish. Start again.')
    }, 2000)
    return undefined
  }

  /** A name at the start of a sentence: "your browser" → "Your browser" (QA 12-08). */
  const cap = (text) => text.charAt(0).toUpperCase() + text.slice(1)
  const WAIT_KEY = 'cookrew-auth-elsewhere'
  const clearWait = () => {
    try {
      sessionStorage.removeItem(WAIT_KEY)
    } catch {
      /* nothing kept */
    }
  }

  /** The wait for a hand-over this tab started, after a reload: {pending, url}, or null. */
  function waitingHere() {
    try {
      const held = JSON.parse(sessionStorage.getItem(WAIT_KEY) || 'null')
      return held && typeof held.pending === 'string' && typeof held.url === 'string' ? held : null
    } catch {
      return null
    }
  }

  /** A reload while the passkey step waits in another browser: the same waiting screen, the same finish. */
  async function resumeWaiting(ui) {
    const held = waitingHere()
    if (held === null) return false
    const path = `/v2/sessions/${encodeURIComponent(held.pending)}`
    const first = await ui.call('GET', path)
    if (first.status !== 202) {
      clearWait()
      return false
    }
    const app = opener(held.url)
    const wait = ui.h('p', { class: 'wait' }, app ? `Waiting for your passkey in ${app.name}…` : 'Waiting for your passkey…')
    ui.screen([
      ...ui.head('One more step', 'Finish in the other browser.', 'Touch your passkey there, then come back: this page finishes by itself.'),
      wait,
      ui.links(ui.link('Open it again', () => (app ? location.assign(app.href) : location.assign(held.url))), ui.notNow())
    ])
    let asking = false
    ui.every(async () => {
      if (asking) return
      asking = true
      const now = await ui.call('GET', path)
      asking = false
      if (now.status === 202 || now.status === 0) return
      clearWait()
      ui.outcome(now, (text) => ui.first(text), 'That sign-in did not finish. Start again.')
    }, 2000)
    return true
  }

  /** /continue?t=…: the step handed over, in a browser that can use passkeys. Nothing is signed in here. */
  async function continueHere(ui) {
    const token = new URLSearchParams(location.search).get('t') || ''
    // The token leaves the address at once: a reload or a shared screen does not carry it.
    history.replaceState(null, '', '/continue')
    const { said, say } = ui.sayer()
    const done = (o) => {
      // The sign-in waits in the Cookrew phone app: one tap back to it (QA 12-08); it finishes there by itself.
      if (o.app) {
        return ui.screen([
          ui.badge('check'),
          ...ui.head(null, 'You’re signed in on Cookrew.', `Your passkey confirmed it. Go back to the Cookrew app: it finishes signing @${o.username} in by itself.`),
          h('a', { class: 'btn primary', href: 'cookrew-phone://oauth' }, 'Return to the Cookrew app'),
          h('p', { class: 'note' }, 'You can close this tab.')
        ])
      }
      ui.screen([ui.badge('check'), ...ui.head(null, 'Done. Go back.', `Go back to where you were signing in${o.device ? ` (“${o.device}”)` : ''}: it finishes signing @${o.username} in by itself. You can close this tab.`)])
      setTimeout(() => window.close(), 1500)
    }
    const gone = () =>
      ui.screen([ui.badge('key', true), ...ui.head(null, 'This link has been used or ran out.', 'Go back to the browser you were signing in on and start the step again there.')])
    if (!token) return gone()
    // Whose sign-in, and from where, BEFORE a passkey is asked for: a link someone else forwarded must be seen for what it is.
    const asked = await ui.call('POST', '/auth/api/elsewhere/options', { token }, true)
    if (asked.status === 410) return gone()
    if (asked.status !== 200) {
      ui.screen([ui.badge('key', true), ...ui.head(null, 'That could not start just now.', 'Go back to the browser you were signing in on and try again there.')])
      return
    }
    const o = asked.body
    const where = o.device ? `“${o.device}”` : 'another browser'
    const again = ui.button('Use my passkey again', 'primary', () => retry(), 'key')
    again.hidden = true
    ui.screen([
      ui.badge('key'),
      ...ui.head('Finish a sign-in', `Sign @${o.username} in on ${where}?`, 'Only if you started it. Your passkey is asked for next.'),
      ui.button('This is me — use my passkey', 'primary', () => use(o), 'key'),
      again,
      said
    ])
    async function retry() {
      // A challenge spent by a failed try is never used twice: a fresh one, for the same sign-in.
      const next = await ui.call('POST', '/auth/api/elsewhere/options', { token }, true)
      if (next.status === 410) return gone()
      if (next.status !== 200) {
        again.hidden = false
        return say('That could not start again just now. Try once more.')
      }
      return use(next.body)
    }
    function use(credentialOptions) {
      again.hidden = true
      // Said at once: the browser's passkey sheet can take a moment, and a tap that shows nothing gets tapped again.
      say('Waiting for your passkey…', true)
      return (async () => {
        const used = await usePasskey(credentialOptions)
        if (used.error) {
          again.hidden = false
          return say(used.error)
        }
        const out = await ui.call('POST', '/auth/api/elsewhere', { token, credential: used.credential }, true)
        if (out.status === 200 && out.body.proved) return done(o)
        if (out.status === 410) return gone()
        again.hidden = false
        return say(out.body.message || 'That passkey did not answer for this account. Try again.')
      })()
    }
    return undefined
  }

  /* ── an authenticator app (moved here for the page's size budget) ────────── */

  /** The QR the authenticator scans: rows of 0/1 from the registry, drawn as SVG. */
  function qrPicture(rows) {
    const NS = 'http://www.w3.org/2000/svg'
    const quiet = 4
    const span = rows.length + quiet * 2
    const picture = document.createElementNS(NS, 'svg')
    picture.setAttribute('viewBox', `0 0 ${span} ${span}`)
    picture.setAttribute('class', 'qr')
    picture.setAttribute('role', 'img')
    picture.setAttribute('aria-label', 'Scan this with your authenticator app')
    picture.setAttribute('shape-rendering', 'crispEdges')
    const paper = document.createElementNS(NS, 'rect')
    paper.setAttribute('width', String(span))
    paper.setAttribute('height', String(span))
    paper.setAttribute('fill', '#fff')
    let d = ''
    rows.forEach((line, y) => {
      for (let x = 0; x < line.length; x += 1) if (line[x] === '1') d += `M${x + quiet} ${y + quiet}h1v1h-1z`
    })
    const ink = document.createElementNS(NS, 'path')
    ink.setAttribute('d', d)
    ink.setAttribute('fill', '#14110a')
    picture.append(paper, ink)
    return picture
  }

  /** "ABCD EFGH …", so a key read aloud or retyped keeps its place. */
  const grouped = (key) => (key.match(/.{1,4}/g) || []).join(' ')

  /**
   * AN AUTHENTICATOR APP, IN THE ORDER A PHONE NEEDS (QA 2026-12-08): the QR
   * cannot be scanned on the screen that shows it, so first "Open in the
   * authenticator app" (an otpauth:// link the phone hands over), then the key
   * in groups of four with Copy, then the six digits. A secret already begun
   * is kept: coming back here does not make the first scan useless.
   */
  async function setupTotp(ui, step, started) {
    const { said, say, field, form, submitter, head, h, links, link, notNow, setupPath, setupDone } = ui
    const live = ui.screen([...head('One more step', 'Setting up your authenticator…', null), said])
    if (started === undefined) {
      const answer = await ui.call('POST', `${setupPath(step)}/totp`, {})
      if (!live()) return undefined
      if (answer.status !== 201) return ui.outcome(answer, say, 'The authenticator could not be set up just now.')
      started = { secret: String(answer.body.secret || ''), otpauth: String(answer.body.otpauth || ''), rows: Array.isArray(answer.body.qr) ? answer.body.qr : [] }
    }
    const { said: said2, say: say2 } = ui.sayer()
    const code = field('Six-digit code', { class: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6', placeholder: '000000', 'data-focus': true })
    const { send, submit } = submitter('Verify', 'primary', async () => {
      const value = code.input.value.trim()
      if (!value) return say2('Type the six digits your app shows.')
      const answer = await ui.call('POST', `${setupPath(step)}/totp/confirm`, { code: value })
      // A code that did not work is cleared: the next one the app shows is a new code, not this one again.
      if (answer.status !== 201) {
        code.input.value = ''
        code.input.focus()
      }
      return setupDone(step, answer, say2)
    })
    code.input.addEventListener('input', () => {
      const digits = code.input.value.replace(/\D/g, '').slice(0, 6)
      if (digits !== code.input.value) code.input.value = digits
      if (digits.length === 6) submit()
    })
    // A link beside the key, not a full-width button under it: the key is the thing, copying it is a convenience.
    const copy = ui.link('Copy', () =>
      navigator.clipboard.writeText(started.secret).then(() => say('Key copied.', true), () => say(started.secret, true))
    )
    const back = () => ui.setupChoose(step, started)
    const key = h('p', { class: 'note' }, 'Can’t scan? Enter this key: ', h('code', { class: 'mono' }, grouped(started.secret)), ' ', copy)
    const qr = started.rows.length > 0 ? qrPicture(started.rows) : null
    // On a phone the app is on this device: one tap hands it the secret. On a computer nothing opens an
    // otpauth: link, so the QR leads, as Google, GitHub and Microsoft do it (QA 12-08).
    const phone = window.cookrewAuthKit.inApp() || /Android|iPhone|iPad|Mobile/.test(navigator.userAgent || '')
    ui.screen([
      ...head('One more step', 'Add it to your authenticator app.', phone ? 'Then type the six digits it shows.' : 'Scan this QR code with your authenticator app (Google Authenticator or the like), then type the six digits it shows.'),
      phone && started.otpauth ? ui.button('Open the authenticator app', 'primary', () => location.assign(started.otpauth), 'code') : null,
      phone ? h('p', { class: 'note' }, 'Authenticator on another device? Scan this there ', qr) : qr,
      phone ? null : key,
      form([code.row, send, said2], submit),
      phone ? key : null,
      links(link('Back', back), ui.remindLater(step, say2))
    ])
    return undefined
  }

  window.cookrewAuthEnrol = Object.freeze({ start, notConfirmed, makePasskey, usePasskey, nameGuess, handOff, continueHere, resumeWaiting, setupTotp })
})()
