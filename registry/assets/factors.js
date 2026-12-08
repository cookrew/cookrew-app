/* cookrew.dev — identity v2, phase 4: the ladder's screens and the Security rows.
 *
 * Loaded beside site.js on every page that carries the account sheet. It owns
 * three things and nothing else:
 *
 *   W1  the "SIGN IN WITH A PASSKEY" button, and the "one more step" list the
 *       sheet becomes after a 401 second_factor.
 *   M2  the waiting screen for an approval, counting down honestly.
 *   /me the Security rows (add a passkey, add an authenticator) and the list
 *       of sign-ins waiting to be approved, denied or disowned.
 *
 * NOTHING SENSITIVE IS KEPT HERE. The session arrives as an HttpOnly cookie
 * the page cannot read; the pending id lives in a closure for the length of
 * one sheet; the authenticator secret is shown on screen and never stored.
 * Every string that came from another device — a device name, an address — is
 * written with textContent, because the browser asking to sign in chose it.
 */
;(() => {
  'use strict'
  const $ = (id) => document.getElementById(id)
  const toast = (message, ms) => window.cookrewAccount?.toast?.(message, ms)

  /* ── talking to the registry ───────────────────────────────────────────── */
  const api = async (method, path, body) => {
    const res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    })
    let out = null
    try {
      out = res.status === 204 ? {} : await res.json()
    } catch {
      out = null
    }
    return { status: res.status, body: out }
  }
  const said = (out, fallback) => (out.body && out.body.message) || fallback
  /**
   * FIVE MINUTES (auth UX 2026-11-09): the sensitive acts ask again once the
   * sign-in is more than five minutes old. step-up.js answers for every kind of
   * account — a password typed here, or a trip to auth.cookrew.dev for the act
   * and back. `resume` is what it finishes on the way back. Answers null when
   * the page is leaving for that proof.
   */
  const proven = (act, method, path, body, resume, quiet) => {
    const send = (proof) => api(method, path, { ...(body || {}), ...proof })
    const stepUp = window.cookrewStepUp
    return stepUp ? stepUp.run({ act, send, resume, quiet }) : send({})
  }

  /* ── base64url ⇄ bytes, which is all WebAuthn speaks ───────────────────── */
  const unb64u = (text) => {
    const pad = text.length % 4 === 0 ? '' : '='.repeat(4 - (text.length % 4))
    const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/') + pad)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }
  const b64u = (buffer) => {
    let s = ''
    for (const b of new Uint8Array(buffer)) s += String.fromCharCode(b)
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  }
  const havePasskeys = () => typeof window.PublicKeyCredential === 'function'

  /* ── small DOM ─────────────────────────────────────────────────────────── */
  const el = (tag, className, text) => {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }
  const button = (label, className) => {
    const b = el('button', `btn sm${className ? ` ${className}` : ''}`, label)
    b.type = 'button'
    return b
  }
  /** "1:48" — the countdown M2 shows while a Mac is being asked. */
  const clock = (ms) => {
    const left = Math.max(0, Math.round(ms / 1000))
    return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
  }

  /* ── the ladder, in the sheet ──────────────────────────────────────────── */

  /** Copy table: one line per rung, recommended first and rescue last. */
  const RUNGS = {
    passkey: { chip: 'PASSKEY', title: 'Touch ID or Face ID', action: 'Use' },
    totp: { chip: 'CODE', title: 'Authenticator app', action: 'Type' },
    approve: { chip: 'APPROVE', title: 'On a device you already use', action: 'Ask' },
    recovery: { chip: 'RESCUE', title: 'A recovery code', action: 'Type' }
  }

  /**
   * Turn the sign-in sheet into the "one more step" list.
   *
   * `step` is the registry's 401: the pending id, the ways this account can
   * finish, and when it stops being possible. Only what the account HAS is
   * listed — a rung nobody can stand on is worse than a shorter ladder.
   */
  function ladder(input) {
    const dialog = input.dialog ?? $('account-sheet')
    if (!dialog) return
    const form = dialog.querySelector('#account-form') ?? dialog
    const step = input.step
    // W4: the asked screen's sentence, from the one copy table by way of the
    // dialog site-shell.ts rendered. Never written out again here.
    const ASKED_LEDE =
      dialog.dataset.askedLede ?? 'Approve this sign-in there. It shows this browser and where it is asking from.'
    let stop = null
    const done = () => {
      if (stop) clearInterval(stop)
      stop = null
    }
    /**
     * THE LADDER CARRIES ITS OWN PLACE TO SPEAK.
     *
     * `show()` replaces the form's children, which DETACHES site.js's
     * `#acct-message` — so every refusal written there after the first screen
     * went into a node the document no longer held, and a wrong code looked
     * exactly like a button that did nothing. This line is part of the panel,
     * so it is on screen for as long as the ladder is; site.js's own line is
     * still used for the moment before the first screen is drawn.
     */
    const message = el('p', 'meta acct-said')
    message.setAttribute('role', 'status')
    const say = (text) => {
      const note = message.isConnected ? message : $('acct-message')
      if (note) note.textContent = text
    }

    /**
     * What the sheet was before the ladder took it over. Put back when the
     * dialog closes, so the next open is a sign-in form rather than the last
     * screen of a sign-in somebody walked away from — and so site.js's own
     * handlers find their fields again.
     */
    const original = [...form.children]
    const restore = () => {
      done()
      if (original.length > 0) form.replaceChildren(...original)
    }

    const panel = el('div', 'acct-ladder')
    const show = (nodes, lede) => {
      done()
      message.textContent = ''
      panel.replaceChildren()
      panel.append(el('p', 'meta', lede))
      for (const node of nodes) panel.append(node)
      panel.append(message)
      form.replaceChildren(panel)
    }

    const finish = (out) => {
      if (out.status === 201) {
        done()
        dialog.close()
        // site.js decides where a sign-in lands: a team page reloads, else /me.
        ;(window.cookrewAfterSignIn ?? (() => location.assign('/me')))()
        return true
      }
      if (out.status === 410) {
        done()
        list(said(out, 'That sign-in was dropped. Start again with your password.'))
        return true
      }
      return false
    }

    /* the list itself */
    function list(note) {
      const rows = []
      for (const factor of step.next) {
        const copy = RUNGS[factor]
        if (!copy) continue
        const row = el('div', 'acct-rung')
        row.append(el('span', 'chip', copy.chip), el('span', 'sp', copy.title))
        const go = button(copy.action, 'primary')
        go.addEventListener('click', () => open(factor))
        row.append(go)
        rows.push(row)
      }
      show(rows, note ?? 'Prove it is you:')
    }

    /* a typed code — the authenticator, or a rescue code */
    function typed(factor) {
      const field = el('input')
      field.className = 'acct-code'
      field.setAttribute('inputmode', factor === 'totp' ? 'numeric' : 'text')
      field.setAttribute('autocomplete', 'one-time-code')
      field.setAttribute('maxlength', factor === 'totp' ? '6' : '20')
      field.placeholder = factor === 'totp' ? '123456' : 'ABCD-EFGH'
      const go = button('Continue', 'primary')
      const back = button('Try another way')
      back.addEventListener('click', () => list())
      const row = el('div', 'row')
      row.append(field, go, back)
      const send = async () => {
        go.disabled = true
        const out = await api('POST', `/v2/sessions/${step.pending}/${factor}`, { code: field.value })
        go.disabled = false
        if (finish(out)) return
        say(said(out, 'That did not go through. Try again.'))
      }
      go.addEventListener('click', () => void send())
      field.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          void send()
        }
      })
      show(
        [row],
        factor === 'totp'
          ? 'The six digits your authenticator app is showing now.'
          : 'One of the recovery codes you saved. Each opens the account exactly once.'
      )
      field.focus()
    }

    /* the passkey rung */
    async function passkey() {
      if (!havePasskeys()) {
        say('Passkeys are not available in this browser. Choose another way in.')
        list()
        return
      }
      show([], 'Ask your passkey…')
      const options = await api('GET', `/v2/sessions/${step.pending}/passkey/options`)
      if (options.status !== 200) {
        list(said(options, 'That sign-in was dropped. Start again with your password.'))
        return
      }
      let credential
      try {
        credential = await navigator.credentials.get({
          publicKey: {
            challenge: unb64u(options.body.challenge),
            rpId: options.body.rpId,
            timeout: options.body.timeout,
            userVerification: options.body.userVerification,
            allowCredentials: (options.body.allowCredentials ?? []).map((c) => ({
              type: 'public-key',
              id: unb64u(c.id)
            }))
          }
        })
      } catch {
        list('That passkey was not used. Try another way in.')
        return
      }
      const out = await api('POST', `/v2/sessions/${step.pending}/passkey`, { credential: wireAssertion(credential) })
      if (finish(out)) return
      list(said(out, 'That passkey did not answer for this account.'))
    }

    /* M2 — the waiting screen, honest about what is happening */
    async function approve() {
      show([], 'Asking a device you already use…')
      const asked = await api('POST', `/v2/sessions/${step.pending}/approve`, {})
      if (asked.status !== 202) {
        list(said(asked, 'That sign-in was dropped. Start again with your password.'))
        return
      }
      const until = asked.body.expiresAt ?? step.expiresAt
      /**
       * "ASKED YOUR OTHER DEVICE", not the mock's "ASKED YOUR MAC" — a
       * decision, recorded here where the copy lives.
       *
       * Naming the device would mean the registry telling a caller which
       * devices an account has BEFORE that caller has proved anything but a
       * password. Somebody who has phished a password would read back the
       * shape of the person's life ("MacBook Pro", "Mira's iPhone") from a
       * screen designed to protect them. The owner sees the name on their own
       * side, where they are signed in and it is theirs to see.
       */
      const head = el('p', 'acct-asked', 'ASKED YOUR OTHER DEVICE')
      const line = el('p', 'meta')
      const back = button('Try another way')
      back.addEventListener('click', () => list())
      /**
       * W4 · THE NUMBER, LARGE, AND ONLY HERE.
       *
       * It arrived on this browser's own 401 (v2-factor-routes.ts) and it is
       * never on the owner's approvals list — that asymmetry is the whole
       * mechanism. Approving is now a thing that needs the ASKING screen in
       * view, so nagging somebody from across the internet cannot be waited
       * out: they would have to be looking at this page to answer.
       *
       * Absent only against a registry from before number matching; the rung
       * still works there, so the number is drawn when there is one rather
       * than an empty box that reads as a bug.
       */
      const shown = [head]
      if (step.match) {
        const number = el('p', 'acct-match', step.match)
        number.setAttribute('role', 'status')
        // Read out as digits, not as a quantity: "four seven", not "forty-seven".
        number.setAttribute('aria-label', String(step.match).split('').join(' '))
        shown.push(number)
      }
      shown.push(line, back)
      show(shown, ASKED_LEDE)
      const tick = () => {
        line.textContent = `Waiting for an approval. Expires in ${clock(until - Date.now())}.`
      }
      tick()
      stop = setInterval(async () => {
        tick()
        const out = await api('GET', `/v2/sessions/${step.pending}`)
        if (out.status === 202) return
        if (finish(out)) return
        list(said(out, 'That sign-in was dropped. Start again with your password.'))
      }, 2000)
    }

    const open = (factor) => {
      if (factor === 'passkey') void passkey()
      else if (factor === 'approve') void approve()
      else typed(factor)
    }

    // The registry's own sentence is the first thing on the screen — "One more
    // step. Prove it is you." — rather than a line written under a heading
    // that says the same thing twice.
    list(step.message ?? undefined)
    // The sheet closing ends the polling with it, and gives the form back.
    dialog.addEventListener('close', restore, { once: true })
  }

  /** What the registry is handed for an assertion — bytes as base64url. */
  const wireAssertion = (credential) => ({
    id: credential.id,
    rawId: b64u(credential.rawId),
    response: {
      clientDataJSON: b64u(credential.response.clientDataJSON),
      authenticatorData: b64u(credential.response.authenticatorData),
      signature: b64u(credential.response.signature),
      ...(credential.response.userHandle ? { userHandle: b64u(credential.response.userHandle) } : {})
    }
  })

  /* ── W1: the passkey button, above the username ────────────────────────── */

  async function passwordlessSignIn(status) {
    const options = await api('GET', '/v2/sessions/passkey/options')
    if (options.status !== 200) {
      status(said(options, 'cookrew.dev could not start a passkey sign-in just now.'))
      return
    }
    let credential
    try {
      credential = await navigator.credentials.get({
        publicKey: {
          challenge: unb64u(options.body.challenge),
          rpId: options.body.rpId,
          timeout: options.body.timeout,
          userVerification: options.body.userVerification,
          allowCredentials: []
        }
      })
    } catch {
      status('No passkey was used. Sign in with your username and password instead.')
      return
    }
    const device = await window.cookrewAccount?.device?.()
    const out = await api('POST', '/v2/sessions/passkey', { credential: wireAssertion(credential), device })
    if (out.status === 201) {
      ;(window.cookrewAfterSignIn ?? (() => location.assign('/me')))()
      return
    }
    status(said(out, 'That passkey did not open an account here.'))
  }

  function fitPasskeyButton() {
    const dialog = $('account-sheet')
    const form = dialog?.querySelector('#account-form')
    const tabs = form?.querySelector('.acct-tabs')
    if (!form || !tabs || form.querySelector('[data-passkey-signin]')) return
    if (!havePasskeys()) return
    const go = el('button', 'btn primary acct-passkey', 'Sign in with a passkey')
    go.type = 'button'
    go.dataset.passkeySignin = '1'
    const or = el('p', 'meta', 'or')
    go.addEventListener('click', () => {
      const status = (text) => {
        const note = $('acct-message')
        if (note) note.textContent = text
      }
      status('Ask your passkey…')
      void passwordlessSignIn(status)
    })
    tabs.after(or)
    tabs.after(go)
  }

  /* ── /me: the Security rows ────────────────────────────────────────────── */

  /**
   * ADD A PASSKEY HAPPENS ON AUTH.COOKREW.DEV, for every account and every
   * client: an account with no password proves it is the owner there with its
   * provider, the ceremony runs there with this site's rpId, and the passkey is
   * written when the browser comes back here. This page only opens the request.
   * Only a registry without that page (a 404) leaves the ceremony to this page.
   */
  let adding = false
  async function addPasskey() {
    if (adding) return
    adding = true
    try {
      const through = window.cookrewAccount?.throughAuthSite
      if (through && (await through('passkey'))) return
      await addPasskeyHere()
    } catch {
      toast('Adding a passkey could not start. Reload the page and try again.', 6000)
    } finally {
      adding = false
    }
  }

  /** The old way, on a registry with no auth origin: the ceremony on this page. */
  async function addPasskeyHere() {
    if (!havePasskeys()) {
      toast('Passkeys are not available in this browser. Try Safari, Chrome, Edge or Firefox.', 6000)
      return
    }
    const options = await proven('add-factor', 'POST', '/v2/me/passkeys/options', {}, { kind: 'passkey' })
    if (options === null) return
    if (options.status !== 200) return toast(said(options, 'A passkey could not be started just now. Try again in a moment.'), 6000)
    // Named from the device, not asked with prompt() (QA 12-08: app web views may not show one).
    const ua = navigator.userAgent || ''
    const name = /iPhone/.test(ua) ? 'Face ID on this iPhone' : /iPad/.test(ua) ? 'Passkey on this iPad' : /Android/.test(ua) ? 'Passkey on this Android phone' : /Mac OS X|Macintosh/.test(ua) ? 'Touch ID on this Mac' : /Windows/.test(ua) ? 'Windows Hello on this PC' : 'Passkey in this browser'
    let credential
    try {
      credential = await navigator.credentials.create({
        publicKey: {
          challenge: unb64u(options.body.challenge),
          rp: options.body.rp,
          user: {
            id: unb64u(options.body.user.id),
            name: options.body.user.name,
            displayName: options.body.user.displayName
          },
          pubKeyCredParams: options.body.pubKeyCredParams,
          authenticatorSelection: options.body.authenticatorSelection,
          attestation: options.body.attestation,
          timeout: options.body.timeout,
          excludeCredentials: (options.body.excludeCredentials ?? []).map((c) => ({
            type: 'public-key',
            id: unb64u(c.id)
          }))
        }
      })
    } catch {
      toast('No passkey was created. Press Add to try again.', 5000)
      return
    }
    const out = await api('POST', '/v2/me/passkeys', {
      name,
      credential: {
        id: credential.id,
        rawId: b64u(credential.rawId),
        response: {
          clientDataJSON: b64u(credential.response.clientDataJSON),
          attestationObject: b64u(credential.response.attestationObject)
        }
      }
    })
    if (out.status === 201) location.reload()
    else toast(said(out, 'That passkey was not added. Press Add to try again.'), 6000)
  }

  /** Back from auth.cookrew.dev with the passkey written: say so once, and tidy the address. */
  function landedPasskey() {
    const query = new URLSearchParams(location.search)
    if (query.get('passkey') !== 'added') return
    query.delete('passkey')
    const rest = query.toString()
    history.replaceState(null, '', `${location.pathname}${rest ? `?${rest}` : ''}${location.hash}`)
    toast('Passkey added. Next time, sign in with it on auth.cookrew.dev.', 6000)
  }

  /**
   * THE QR, AS ONE SVG PATH.
   *
   * `rows` are the registry's own '0'/'1' strings — the same shape the desktop
   * sheet draws. Drawn as a single path of unit squares in module coordinates
   * and scaled by the viewBox, so it is crisp at any size instead of a bitmap
   * that a phone camera has to guess at; `crispEdges` keeps the module grid
   * off the anti-aliaser. The QUIET ZONE is four modules on every side and it
   * is not decoration: a scanner needs it to find the symbol at all.
   */
  const QUIET = 4
  function qrSvg(rows) {
    const modules = rows.length
    if (modules === 0) return null
    const span = modules + QUIET * 2
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', `0 0 ${span} ${span}`)
    svg.setAttribute('width', '220')
    svg.setAttribute('height', '220')
    svg.setAttribute('shape-rendering', 'crispEdges')
    svg.setAttribute('role', 'img')
    svg.setAttribute('aria-label', 'Scan this with your authenticator app')
    svg.dataset.modules = String(modules)
    const paper = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
    paper.setAttribute('width', String(span))
    paper.setAttribute('height', String(span))
    paper.setAttribute('fill', '#fff')
    const dark = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    let d = ''
    for (let row = 0; row < modules; row++) {
      const line = rows[row]
      for (let col = 0; col < line.length; col++) {
        if (line[col] === '1') d += `M${col + QUIET} ${row + QUIET}h1v1h-1z`
      }
    }
    dark.setAttribute('d', d)
    // Ink, not currentColor: a QR read off a screen in dark mode is a QR that
    // has to stay dark-on-white whatever the page around it is doing.
    dark.setAttribute('fill', '#14110a')
    svg.append(paper, dark)
    return svg
  }

  /**
   * ADD AN AUTHENTICATOR — scan, then verify, in the page.
   *
   * The owner's note: /me must do what the desktop sheet does. It used to be
   * two `prompt()` boxes with the secret as text, which is unscannable and
   * asks a person to type 32 characters from a dialog they cannot copy from.
   *
   * NOTHING IS ENROLLED UNTIL A CODE COMES BACK. The secret lives in this
   * closure and on the account as an INACTIVE record; CANCEL just drops the
   * panel, and the next ADD replaces it server-side. Only `confirm` makes it
   * a factor, and only then does the row change.
   */
  async function addTotp(proof) {
    const panel = $('me-totp')
    if (!panel) return
    const started = proof
      ? await api('POST', '/v2/me/totp/enrol', { stepUp: proof })
      : await proven('add-factor', 'POST', '/v2/me/totp/enrol', {}, { kind: 'totp' })
    if (started === null) return
    if (started.status !== 201) return toast(said(started, 'That did not go through.'), 6000)
    const { secret, otpauth, qr } = started.body

    panel.replaceChildren()
    panel.hidden = false
    /**
     * THE SAME ORDER AS THE SIGN-IN'S SET-UP (auth-enrol.js · setupTotp), QA 12-08:
     * a phone cannot scan its own screen, so there the app button leads and the QR
     * is for another device; a computer shows the QR first. The key is grouped in
     * fours with Copy, and the otpauth: address is a button, never printed.
     */
    const phone = /Android|iPhone|iPad|Mobile|CookrewPhone\//.test(navigator.userAgent || '')
    const picture = qrSvg(Array.isArray(qr) ? qr : [])
    const typed = el('p', 'meta')
    typed.append(document.createTextNode('Can’t scan? Enter this key: '))
    typed.append(el('code', 'totp-secret', (String(secret).match(/.{1,4}/g) || []).join(' ')))
    const copy = button('Copy')
    copy.addEventListener('click', () =>
      void navigator.clipboard?.writeText(secret).then(() => toast('Key copied.'), () => toast(secret, 8000))
    )
    typed.append(document.createTextNode(' '), copy)
    if (phone) {
      panel.append(el('p', 'meta', 'Add Cookrew to your authenticator app, then type the six digits it shows.'))
      const open = el('a', 'btn primary', 'Open the authenticator app')
      open.setAttribute('href', otpauth)
      panel.append(open, typed)
      if (picture) {
        panel.append(el('p', 'meta', 'Authenticator on another device? Scan this there:'), picture)
      }
    } else {
      panel.append(el('p', 'meta', 'Scan this QR code with your authenticator app (Google Authenticator or the like), then type the six digits it shows.'))
      if (picture) panel.append(picture)
      panel.append(typed)
    }

    const field = el('input')
    field.className = 'acct-code'
    field.setAttribute('inputmode', 'numeric')
    field.setAttribute('autocomplete', 'one-time-code')
    field.setAttribute('maxlength', '6')
    // Empty: a sample code in the field read as one already typed (QA 12-08).
    field.placeholder = '––––––'
    field.setAttribute('aria-label', 'Six-digit code')
    const verify = button('Verify', 'primary')
    verify.dataset.totpVerify = ''
    const cancel = button('Cancel')
    const row = el('div', 'row')
    row.append(field, verify, cancel)
    const message = el('p', 'meta totp-said')
    message.setAttribute('role', 'status')
    panel.append(row, message)
    field.focus()

    const close = () => {
      panel.replaceChildren()
      panel.hidden = true
    }
    cancel.addEventListener('click', close)

    const send = async () => {
      verify.disabled = true
      const out = await api('POST', '/v2/me/totp/confirm', { code: field.value })
      verify.disabled = false
      if (out.status !== 204) {
        // The registry's own sentence, under the field where it was typed.
        message.textContent = said(out, 'That code was not the one showing.')
        field.value = ''
        field.focus()
        return
      }
      close()
      activateTotpRow()
    }
    verify.addEventListener('click', () => void send())
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault()
        void send()
      }
    })
  }

  /**
   * The row becomes what the server would now render for it — in place, rather
   * than by reloading the page under somebody who has just typed six digits.
   * The sentence is the one site-account.ts writes, so the two agree.
   */
  function activateTotpRow() {
    const row = $('me-totp-row')
    if (!row) return
    const note = $('me-totp-note')
    if (note) note.textContent = 'Six digits, every thirty seconds. Asked for on a device this account has not seen.'
    const add = row.querySelector('[data-add-totp]')
    if (!add) return
    const remove = button('Remove', 'danger')
    remove.dataset.dropTotp = '1'
    add.remove()
    row.append(remove)
  }

  /* ── /me: change the password, in the page ─────────────────────────────── */

  /**
   * The register sheet's own reading of a password, so the two agree: under
   * twelve is weak, and length is the only thing either of them judges.
   */
  const strengthOf = (value) => (value.length < 12 ? 'weak' : value.length < 16 ? 'ok' : 'strong')

  /** A labelled password field, in the sheet's own dress. */
  function secretField(label, autocomplete) {
    const row = el('label', 'acct-row')
    row.append(el('span', null, label))
    const field = el('input')
    field.setAttribute('type', 'password')
    field.setAttribute('autocomplete', autocomplete)
    field.setAttribute('maxlength', '256')
    const chip = el('em', 'chip')
    chip.hidden = true
    row.append(field, chip)
    return { row, field, chip }
  }

  /**
   * CHANGE YOUR PASSWORD — asking for the one you have, and checking the one
   * you want (owner's note, 2026-09-06).
   *
   * It was two `prompt()` boxes: no current password on the screen at all, no
   * strength, no repeat, and a toast at the end. A password change is the one
   * thing on this page that ends every OTHER sitting, so it has to be the
   * thing that is hardest to do by accident and clearest about what it did.
   *
   * The primary stays disabled until all three fields are right, which is the
   * same rule the register sheet holds to — the registry judges again anyway,
   * and its sentence is what appears when it refuses.
   *
   * A FIRST PASSWORD (an account made with a provider) is proved BEFORE it is
   * typed: `proof` is the confirmation auth.cookrew.dev sent back for it, or
   * null when the last five minutes already cover it (openFirstPassword).
   */
  function changePassword(first, proof) {
    const panel = $('me-password')
    if (!panel) return
    panel.replaceChildren()
    panel.hidden = false
    panel.append(
      el(
        'p',
        'meta',
        first
          ? proof
            ? 'Confirmed. Choose your password now — within five minutes. It goes only to this site.'
            : 'Your password goes only to this site. You enter your machines with it.'
          : 'Your new password goes only to this site. Changing it signs every other device out.'
      )
    )

    const current = secretField('Current password', 'current-password')
    if (first) current.field.value = '-'
    const next = secretField('New password', 'new-password')
    const again = secretField('Repeat new password', 'new-password')
    panel.append(...(first ? [] : [current.row]), next.row, again.row)

    const save = button(first ? 'Set password' : 'Change password', 'primary')
    const cancel = button('Cancel')
    const row = el('div', 'row')
    row.append(save, cancel)
    const message = el('p', 'meta totp-said')
    message.setAttribute('role', 'status')
    panel.append(row, message)

    const close = () => {
      panel.replaceChildren()
      panel.hidden = true
    }
    cancel.addEventListener('click', close)

    const mark = (chip, text, tone) => {
      chip.textContent = text
      chip.className = `chip${tone ? ` ${tone}` : ''}`
      chip.hidden = text === ''
    }
    const judge = () => {
      const strength = strengthOf(next.field.value)
      mark(next.chip, next.field.value === '' ? '' : strength, strength === 'weak' ? 'no' : 'ok')
      const matches = again.field.value !== '' && again.field.value === next.field.value
      mark(again.chip, again.field.value === '' ? '' : matches ? 'matches' : 'no match', matches ? 'ok' : 'no')
      if (again.field.value !== '' && !matches) message.textContent = 'These two do not match yet.'
      else if (next.field.value !== '' && strength === 'weak') {
        message.textContent = 'Too easy to guess. Use 12 characters or more; a sentence works.'
      } else message.textContent = ''
      save.disabled = !(current.field.value !== '' && strength !== 'weak' && matches)
      return !save.disabled
    }
    for (const one of [current, next, again]) one.field.addEventListener('input', judge)
    judge()

    const send = async () => {
      if (!judge()) return
      save.disabled = true
      const out = await api(
        'POST',
        '/v2/me/password',
        first ? { next: next.field.value, ...(proof ? { stepUp: proof } : {}) } : { current: current.field.value, next: next.field.value }
      )
      save.disabled = false
      // The five minutes ran out while the fields were filled: prove it again
      // first. What was typed is dropped — a password never crosses the trip.
      if (first && out.status === 403 && out.body?.error === 'step_up') {
        void openFirstPassword(true)
        return
      }
      if (out.status !== 204) {
        // The registry's own sentence — a wrong current password, a weak new
        // one, or the one they already have — under the fields it belongs to.
        message.textContent = said(out, 'That did not go through.')
        current.field.focus()
        return
      }
      close()
      // THIS SESSION SURVIVES: the registry keeps the caller's jti, so the
      // browser doing the changing is the one device left standing.
      if (first) {
        toast('Password set. Your machines take it now.', 6000)
        location.reload()
        return
      }
      const note = $('me-password-note')
      if (note) note.textContent = 'Password changed. Every other device was signed out.'
      toast('Password changed. Every other device was signed out.', 6000)
    }
    save.addEventListener('click', () => void send())
    for (const one of [current, next, again]) {
      one.field.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          void send()
        }
      })
    }
    ;(first ? next : current).field.focus()
  }

  /**
   * SET A PASSWORD, FOR AN ACCOUNT MADE WITH A PROVIDER (owner's ruling 3).
   *
   * Setting it needs a verification in the last five minutes. Within them the
   * fields open at once; after them the panel says what happens next and one
   * button goes to auth.cookrew.dev — passkey, provider or a code — and comes
   * back with the fields open. Asked FIRST, so nobody types a password that the
   * trip would throw away.
   */
  async function openFirstPassword(refused) {
    const panel = $('me-password')
    const stepUp = window.cookrewStepUp
    if (!panel) return
    // A registry that just refused the password has answered the question already.
    const ready = refused === true ? false : stepUp ? await stepUp.fresh('change-password') : true
    // Fresh, or a registry that cannot say: the fields, and the registry decides.
    if (ready !== false || !stepUp) return changePassword(true, null)
    panel.replaceChildren()
    panel.hidden = false
    panel.append(
      el(
        'p',
        'meta',
        'First, confirm it is you. Cookrew opens auth.cookrew.dev — with your passkey, your sign-in provider or a code — and brings you straight back here to choose the password.'
      )
    )
    const go = button('Continue', 'primary')
    go.dataset.stepUp = 'change-password'
    const cancel = button('Cancel')
    cancel.addEventListener('click', () => {
      panel.replaceChildren()
      panel.hidden = true
    })
    go.addEventListener('click', () => {
      go.disabled = true
      void stepUp.prove('change-password', { kind: 'password' }, null, true).then((going) => {
        if (!going) go.disabled = false
      })
    })
    const row = el('div', 'row')
    row.append(go, cancel)
    panel.append(row)
    go.focus()
  }

  /* ── /me: D6, the approvals waiting for an answer ──────────────────────── */

  /** When the row was opened, and when it stops being answerable. */
  const timing = (request) =>
    `Started ${clock(Math.max(0, Date.now() - request.at))} ago · ${request.address} · expires in ${clock(request.expiresAt - Date.now())}`

  /**
   * M6 · A JOIN ROW — a device asking to sign in, and the number that proves
   * the owner can see its screen.
   *
   * THE NUMBER FIELD IS THE PRIMARY CONTROL, not a detail beside the buttons.
   * On a phone it is the one thing the person has to do; APPROVE is the easy
   * part. So the field comes first in the DOM (the phone stacks it above the
   * buttons) and it takes the focus of the row.
   *
   * APPROVE IS THE ONLY ANSWER THAT NEEDS IT. Approving widens what the
   * account can be opened from; DENY and NOT ME narrow it, and by design they
   * need no number (v2-pending.ts) — an alarm harder to raise than a mistake
   * is an alarm people stop raising.
   */
  function joinRow(request, refresh, copy) {
    const row = el('li', 'req req-join')
    // A device signing in, said as that: "Join" read as a team invitation (QA 12-08).
    row.append(el('span', 'chip', 'Sign-in'))
    const middle = el('span')
    // The sentence quotes the name the asking device gave itself (see
    // v2-pending.ts). textContent all the way down: that name is a stranger's
    // string, and this is the prompt where the owner decides.
    middle.append(el('b', null, request.sentence ?? `“${request.device}” wants to sign in as you.`))
    middle.append(document.createElement('br'))
    middle.append(el('span', 'meta req-time', timing(request)))
    const number = el('input')
    number.className = 'acct-code acct-match-field'
    number.setAttribute('inputmode', 'numeric')
    number.setAttribute('maxlength', '2')
    number.setAttribute('aria-label', copy.join)
    // Empty, not a sample number: "47" in big digits read as a number already filled in (QA 12-08).
    number.placeholder = '––'
    middle.append(document.createElement('br'))
    middle.append(el('span', 'meta', copy.join), number)
    row.append(middle)

    const answer = async (decision, question) => {
      // "Not me" asks once, in the page, with what it does: no native confirm() before the proof (QA 12-08).
      if (question && decision !== 'not-me' && !confirm(question)) return
      // The number goes ONLY with approve: sending it with a denial would
      // spend a try on an answer that never needed one.
      const body = decision === 'approve' ? { decision, match: number.value.trim() } : { decision }
      const path = `/v2/me/approvals/${encodeURIComponent(request.id)}`
      // "Not me" locks the account down, so it is proved like any other act.
      if (decision === 'not-me') return void disown(request.id, null)
      const out = await api('POST', path, body)
      // The third wrong number stops that sign-in: said as that, and the row goes (QA 12-08).
      if (out.status === 400 && out.body && out.body.triesLeft === 0) {
        toast('Three wrong numbers: that sign-in was stopped. If it was you, sign in again on that device.', 8000)
        return refresh()
      }
      if (out.status !== 204) return toast(said(out, 'That request could not be answered.'), 6000)
      refresh()
    }
    const yes = button('Approve', 'primary')
    yes.addEventListener('click', () => void answer('approve'))
    const no = button('Deny')
    no.addEventListener('click', () => void answer('deny'))
    const never = button('Not me', 'danger')
    never.addEventListener('click', () =>
      void answer(
        'not-me',
        'This signs every other device out and locks the password until you change it. Was this not you?'
      )
    )
    // Enter on the number is APPROVE: the field and the button are one act.
    number.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return
      event.preventDefault()
      void answer('approve')
    })
    /**
     * THE THREE ANSWERS IN ONE WRAPPER, so the row can become a column.
     *
     * `ul.doors li` is a three-column grid, which auto-places five children
     * into two ragged rows — the number ended up BESIDE a button instead of
     * above them, which at phone width is the wrong thing under the thumb.
     * With the answers in one element the row is chip · sentence+number ·
     * answers, and a media query can stack those three without touching the
     * order anything is read in.
     */
    const answers = el('span', 'req-actions')
    answers.append(yes, no, never)
    row.append(answers)
    return row
  }

  /**
   * M6 · A SEAT ROW — somebody asking to be let into a team (R1).
   *
   * NO NUMBER HERE, and the absence is the design. A seat is not a device: it
   * grants a person the line at one team and attaches nothing to the account,
   * so there is no asking screen to read digits off and nothing to prove
   * beyond the owner's own intent.
   */
  function seatRow(request, refresh, copy) {
    const row = el('li', 'req req-seat')
    row.append(el('span', 'chip', 'Seat'))
    const middle = el('span')
    middle.append(el('b', null, copy.seat.replace('{handle}', request.account).replace('{team}', request.team)))
    middle.append(document.createElement('br'))
    middle.append(el('span', 'meta req-time', timing(request)))
    row.append(middle)
    const answer = async (decision) => {
      const out = await api('POST', `/v2/me/requests/${encodeURIComponent(request.id)}`, { decision })
      if (out.status !== 204) return toast(said(out, 'That request could not be answered.'), 6000)
      refresh()
    }
    const yes = button('Seat them', 'primary')
    yes.addEventListener('click', () => void answer('approve'))
    const no = button('Decline')
    no.addEventListener('click', () => void answer('decline'))
    const answers = el('span', 'req-actions')
    answers.append(yes, no)
    row.append(answers)
    return row
  }

  /**
   * M6 · A REACH ROW — a phone asking one Mac for its keyboard on Wi-Fi.
   *
   * IT IS DRAWN AND IT CANNOT BE ANSWERED HERE, which is the honest shape.
   * Allowing carries the pairing URL already sealed to the asking device, and
   * only the Mac being asked for holds that token — the registry cannot mint
   * it and this browser must never see it. The registry only ever hands a
   * reach row to the Mac it names (v2-requests.ts · reachesForDesktop), so
   * this branch is reached by nothing in a browser today; it exists so that a
   * row of a kind this view does not own reads as "answer it there" rather
   * than falling through to a blank line.
   */
  function reachRow(request, copy) {
    const row = el('li', 'req req-reach')
    row.append(el('span', 'chip', 'Wi-Fi'))
    const middle = el('span')
    middle.append(el('b', null, copy.wifi.replace('{device}', request.device)))
    middle.append(document.createElement('br'))
    middle.append(el('span', 'meta req-time', timing(request)))
    row.append(middle)
    return row
  }

  /**
   * M6 · THE ONE QUEUE — join, seat and reach in the order they arrived.
   *
   * GET /v2/me/requests replaces GET /v2/me/approvals here. The approvals
   * route still exists and is still where a JOIN is answered (the
   * number-matching rung lives there); what changed is that this view is no
   * longer a list of one kind. A person with a device knocking and a guest
   * asking for a seat had to find those in two places, and the second place
   * did not exist on the web at all.
   */
  function watchRequests() {
    const list = $('me-approvals')
    if (!list) return
    const section = $('me-requests')
    const copy = {
      join: list.dataset.joinRow ?? 'What number is on that device?',
      seat: list.dataset.seatRow ?? '@{handle} asks for a seat at {team}.',
      wifi: list.dataset.wifiRow ?? '{device} asked to reach that Mac on Wi-Fi. Answer it on the Mac itself.'
    }
    /**
     * ROWS KEPT BY REQUEST, NEVER REBUILT (QA 12-08). The list used to be redrawn
     * from scratch every five seconds, so a number half typed on a phone was
     * wiped and the keyboard closed. A row is made once, moved only if the order
     * changed, and only its "Started … ago" line is rewritten.
     */
    const rows = new Map()
    const build = (request) =>
      request.kind === 'seat' ? seatRow(request, draw, copy) : request.kind === 'reach' ? reachRow(request, copy) : joinRow(request, draw, copy)
    const draw = async () => {
      const out = await api('GET', '/v2/me/requests')
      if (out.status !== 200 || !Array.isArray(out.body)) return
      const live = new Set(out.body.map((request) => `${request.kind}|${request.id}`))
      for (const [key, row] of rows) {
        if (live.has(key)) continue
        row.remove()
        rows.delete(key)
      }
      /**
       * W5 · AN EMPTY QUEUE IS NO SECTION AT ALL.
       *
       * It used to say "No device is asking to sign in" — a heading, a
       * paragraph and a row to tell somebody that nothing has happened. On a
       * page whose job is to be answered, the resting state is silence; the
       * section appears when there is something in it and goes away again
       * when the last row is answered.
       */
      if (section) section.hidden = out.body.length === 0
      let before = null
      for (const request of out.body) {
        const key = `${request.kind}|${request.id}`
        let row = rows.get(key)
        if (row === undefined) {
          row = build(request)
          rows.set(key, row)
        } else {
          const time = row.querySelector('.req-time')
          if (time) time.textContent = timing(request)
        }
        const slot = before ? before.nextSibling : list.firstChild
        if (row !== slot) list.insertBefore(row, slot)
        before = row
      }
    }
    void draw()
    setInterval(draw, 5000)
  }

  /** "Not me", proved first: it signs every other device out and locks the account down. */
  async function disown(id, proof) {
    const path = `/v2/me/approvals/${encodeURIComponent(id)}`
    const out = proof
      ? await api('POST', path, { decision: 'not-me', stepUp: proof })
      : await proven('not-me', 'POST', path, { decision: 'not-me' }, { kind: 'not-me', id }, true)
    if (out === null) return
    if (out.status !== 204) return toast(said(out, 'That request could not be answered.'), 6000)
    toast('Every other device is signed out. Change your password now.', 8000)
    location.reload()
  }

  /**
   * MINT ONE JOIN CODE AND SHOW IT. Proved first: minting is the act that
   * widens what the account can be opened from (v2-join.ts) and it always asks.
   */
  async function mintJoin(kind, proof) {
    const panel = $('me-join-code')
    if (!panel) return
    const lede = panel.dataset.addLede ?? ''
    const out = proof
      ? await api('POST', '/v2/me/join-codes', { stepUp: proof })
      : await proven('mint-join-code', 'POST', '/v2/me/join-codes', {}, { kind: 'join', device: kind })
    if (out === null) return
    if (out.status !== 201) return toast(said(out, 'That code could not be minted.'), 6000)
    panel.replaceChildren()
    panel.hidden = false
    panel.append(el('p', 'meta', lede))
    /**
     * M4 · THE PICTURE FIRST, for the device that is holding a camera.
     *
     * ADD A PHONE is answered by pointing a phone at this screen, so the
     * QR is the primary thing on the panel and the typed code is the
     * fallback under it — for a second Mac, which has no camera pointed
     * anywhere, and for a phone standing in front of a screen too far to
     * focus on. Both encode the same one-shot code.
     */
    const picture = qrSvg(Array.isArray(out.body.qr) ? out.body.qr : [])
    if (picture) {
      picture.setAttribute('aria-label', 'Scan this with the other device’s camera')
      panel.append(picture)
    }
    panel.append(el('p', 'acct-join-code', out.body.code))
    const until = el('p', 'meta')
    until.textContent = `Expires in ${clock(out.body.expiresAt - Date.now())}.`
    panel.append(until)
    const hide = button('Done')
    hide.addEventListener('click', () => {
      panel.hidden = true
      panel.replaceChildren()
    })
    panel.append(hide)
    panel.scrollIntoView?.({ block: 'center' })
  }

  /**
   * W5 · ADD A MAC · ADD A PHONE — one join code, shown once.
   *
   * STEP-UP, because minting is the act that widens what the account can be
   * opened from: the registry asks for a proof every time (v2-join.ts), and
   * step-up.js gets it — the password typed here, or auth.cookrew.dev for an
   * account without one.
   *
   * THE CODE IS SHOWN AND NEVER STORED. It lives in the registry's memory for
   * ten minutes; here it is text in a panel that the next navigation drops.
   */
  function wireAddDevice() {
    for (const trigger of document.querySelectorAll('[data-add-device]')) {
      trigger.addEventListener('click', () => void mintJoin(trigger.dataset.addDevice ?? 'desktop', null))
    }
  }

  /* ── wiring ────────────────────────────────────────────────────────────── */
  document.addEventListener('click', (event) => {
    const target = event.target.closest(
      '[data-add-passkey],[data-add-totp],[data-drop-passkey],[data-drop-totp],[data-password]'
    )
    if (!target) return
    event.preventDefault()
    if (target.dataset.addPasskey !== undefined) void addPasskey()
    else if (target.dataset.addTotp !== undefined) void addTotp()
    else if (target.dataset.password !== undefined) {
      if (target.dataset.first !== undefined) void openFirstPassword(false)
      else changePassword(false, null)
    }
    else if (target.dataset.dropPasskey !== undefined) void dropPasskey(target.dataset.dropPasskey, null)
    else if (target.dataset.dropTotp !== undefined) void dropTotp(null)
  })

  /**
   * TAKING A FACTOR OFF is proved like changing the password: one session
   * must not be able to lower the account's floor by itself. Within five
   * minutes of a verification it is not asked again.
   */
  async function dropPasskey(id, proof) {
    const path = `/v2/me/passkeys/${encodeURIComponent(id)}`
    const out = proof
      ? await api('DELETE', path, { stepUp: proof })
      : await proven('remove-factor', 'DELETE', path, {}, { kind: 'drop-passkey', id })
    if (out === null) return
    if (out.status === 204) return location.reload()
    toast(said(out, 'That passkey was not removed.'), 6000)
  }
  async function dropTotp(proof) {
    const out = proof
      ? await api('DELETE', '/v2/me/totp', { stepUp: proof })
      : await proven('remove-factor', 'DELETE', '/v2/me/totp', {}, { kind: 'drop-totp' })
    if (out === null) return
    if (out.status === 204) return location.reload()
    toast(said(out, 'That did not go through.'), 6000)
  }

  /**
   * BACK FROM AUTH.COOKREW.DEV (step-up.js): each act this script owns
   * finishes with the proof it earned. Only the kind and what it was about
   * crossed the trip; a password never does, so the first-password panel
   * comes back empty and open.
   */
  const stepUp = window.cookrewStepUp
  stepUp?.on('password', (_resume, proof) => {
    changePassword(true, proof)
    $('me-password')?.scrollIntoView?.({ block: 'center' })
  })
  stepUp?.on('totp', (_resume, proof) => void addTotp(proof))
  stepUp?.on('drop-passkey', (resume, proof) => void dropPasskey(String(resume.id), proof))
  stepUp?.on('drop-totp', (_resume, proof) => void dropTotp(proof))
  stepUp?.on('join', (resume, proof) => void mintJoin(resume.device === 'phone' ? 'phone' : 'desktop', proof))
  stepUp?.on('not-me', (resume, proof) => void disown(String(resume.id), proof))

  if (!havePasskeys()) {
    for (const row of document.querySelectorAll('[data-passkey-note]')) {
      row.textContent = 'Not available in this browser.'
    }
  }
  fitPasskeyButton()
  watchRequests()
  wireAddDevice()
  landedPasskey()


  /**
   * A SECOND STEP, SET UP IN THE SHEET (auth UX 2026-11-09). On a registry that
   * sends sign-in through auth.cookrew.dev the page does this; where there is no
   * such page the sheet itself must, or a person who just chose a password could
   * never get a session. Passkey or authenticator, then the recovery codes,
   * saved, then the session — the routes and the order the auth page uses.
   */
  function setup(input) {
    const dialog = input.dialog ?? $('account-sheet')
    if (!dialog) return
    const form = dialog.querySelector('#account-form') ?? dialog
    const path = `/v2/sessions/${encodeURIComponent(input.step.pending)}/setup`
    const message = el('p', 'meta acct-said')
    message.setAttribute('role', 'status')
    const say = (text) => {
      const note = message.isConnected ? message : $('acct-message')
      if (note) note.textContent = text
    }
    const original = [...form.children]
    const panel = el('div', 'acct-ladder acct-setup')
    const show = (nodes, lede) => {
      message.textContent = ''
      panel.replaceChildren(el('p', 'meta', lede), ...nodes, message)
      form.replaceChildren(panel)
    }
    dialog.addEventListener('close', () => original.length > 0 && form.replaceChildren(...original), { once: true })

    const finish = async () => {
      const out = await api('POST', `${path}/finish`, { saved: true })
      if (out.status === 201) {
        dialog.close()
        ;(window.cookrewAfterSignIn ?? (() => location.assign('/me')))()
        return
      }
      say(said(out, 'Signing in did not finish. Start again.'))
    }
    const codes = (list) => {
      const ul = el('ul', 'codes')
      ul.setAttribute('aria-label', 'Recovery codes')
      for (const code of list) ul.append(el('li', null, String(code)))
      const box = el('input')
      box.type = 'checkbox'
      box.id = 'acct-codes-saved'
      const label = el('label', 'meta', ' I saved these codes somewhere safe')
      label.prepend(box)
      const go = button('Continue', 'primary')
      go.disabled = true
      box.addEventListener('change', () => (go.disabled = !box.checked))
      go.addEventListener('click', () => void finish())
      show([ul, label, go], 'Save a way back in. These recovery codes are shown once; each opens the account once.')
    }
    const done = (out) => (out.status === 201 && Array.isArray(out.body?.codes) ? codes(out.body.codes) : say(said(out, 'That was not set up. Try again.')))

    const passkey = async () => {
      const options = await api('POST', `${path}/passkey/options`, {})
      if (options.status !== 200) return say(said(options, 'A passkey could not be started just now.'))
      let credential
      try {
        credential = await navigator.credentials.create({
          publicKey: {
            challenge: unb64u(options.body.challenge),
            rp: options.body.rp,
            user: { id: unb64u(options.body.user.id), name: options.body.user.name, displayName: options.body.user.displayName },
            pubKeyCredParams: options.body.pubKeyCredParams,
            authenticatorSelection: options.body.authenticatorSelection,
            attestation: options.body.attestation,
            timeout: options.body.timeout,
            excludeCredentials: (options.body.excludeCredentials ?? []).map((c) => ({ type: 'public-key', id: unb64u(c.id) }))
          }
        })
      } catch {
        return say('No passkey was made. Try again, or use an authenticator app.')
      }
      done(
        await api('POST', `${path}/passkey`, {
          name: 'This browser',
          credential: {
            id: credential.id,
            rawId: b64u(credential.rawId),
            response: { clientDataJSON: b64u(credential.response.clientDataJSON), attestationObject: b64u(credential.response.attestationObject) }
          }
        })
      )
    }
    const totp = async () => {
      const started = await api('POST', `${path}/totp`, {})
      if (started.status !== 201) return say(said(started, 'The authenticator could not be set up just now.'))
      const picture = qrSvg(Array.isArray(started.body.qr) ? started.body.qr : [])
      const key = el('p', 'meta')
      key.append(document.createTextNode('Or type this key: '), el('code', 'totp-secret', String(started.body.secret ?? '')))
      const field = el('input')
      field.className = 'acct-code'
      field.id = 'acct-setup-code'
      field.setAttribute('inputmode', 'numeric')
      field.setAttribute('autocomplete', 'one-time-code')
      field.setAttribute('maxlength', '6')
      field.placeholder = '123456'
      const verify = button('Verify', 'primary')
      const send = async () => {
        if (verify.disabled) return
        verify.disabled = true
        try {
          done(await api('POST', `${path}/totp/confirm`, { code: field.value.trim() }))
        } finally {
          verify.disabled = false
        }
      }
      verify.addEventListener('click', () => void send())
      // The sheet is a method="dialog" form: Enter would close it and drop the
      // set-up, so Enter verifies instead.
      field.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return
        event.preventDefault()
        void send()
      })
      const row = el('div', 'row')
      row.append(field, verify)
      show([...(picture ? [picture] : []), key, row], 'Scan this with your authenticator app, then type the six digits it shows.')
      field.focus()
    }

    const ways = []
    if (havePasskeys()) {
      const go = button('Use a passkey', 'primary')
      go.addEventListener('click', async () => {
        if (go.disabled) return
        go.disabled = true
        try {
          await passkey()
        } finally {
          go.disabled = false
        }
      })
      ways.push(go)
    }
    const app = button('Use an authenticator app', havePasskeys() ? '' : 'primary')
    app.dataset.setupTotp = '1'
    app.addEventListener('click', () => void totp())
    ways.push(app)
    show(ways, input.step.message ?? 'Add a second step. Cookrew asks for two steps when you sign in; a passkey counts as both.')
  }

  window.cookrewFactors = { ladder, setup, addPasskey, addTotp, changePassword, openFirstPassword }
})()
