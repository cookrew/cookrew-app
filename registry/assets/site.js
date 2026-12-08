/* cookrew.dev — the site's one script: account, stars, deep links, copy.
 *
 * ACCOUNT. A cookrew.dev account is a handle plus a key this browser holds.
 * The key never leaves the browser (a non-extractable WebCrypto key in
 * IndexedDB); signing in is the registry's own ceremony — the same one the
 * app performs with node:crypto — and it mints a short-lived token. There is
 * no password and nothing to reset: a handle is taken by the first key that
 * enrols it, on any device.
 *
 * Exposed as window.cookrewAccount for line.js: token(scope, aud), handle().
 */
;(() => {
  'use strict'
  /**
   * WHERE A SIGN-IN LANDS. On a team's page the reader came to open or buy
   * that team, so the page is reloaded for them — the server renders the seat
   * bar for who they now are, and line.js resumes a buy or a paid return it
   * kept in sessionStorage. Everywhere else the account page is the answer.
   */
  /** Where this page goes when it has nowhere else to: the site's root, or the page itself when it stands alone on the auth host. */
  const HOME = document.body?.dataset?.home || '/'
  const afterSignIn = () => {
    // A page rendered for the reader — a team's page, the market — is reloaded
    // for who they now are; anywhere else, the account page is the answer.
    if (document.getElementById('team') || document.querySelector('[data-signin-stays]')) location.reload()
    else location.assign('/me')
  }
  window.cookrewAfterSignIn = afterSignIn
  const $ = (id) => document.getElementById(id)
  const enc = new TextEncoder()

  /* ── base64url ─────────────────────────────────────────────────────────── */
  const b64u = (bytes) => {
    let s = ''
    for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b)
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  }
  const unb64u = (text) => {
    const pad = text.length % 4 === 0 ? '' : '='.repeat(4 - (text.length % 4))
    const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/') + pad)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }
  const sha256 = (bytes) => crypto.subtle.digest('SHA-256', bytes)
  const concat = (...parts) => {
    const total = parts.reduce((n, p) => n + p.byteLength, 0)
    const out = new Uint8Array(total)
    let at = 0
    for (const p of parts) {
      out.set(new Uint8Array(p), at)
      at += p.byteLength
    }
    return out
  }

  /* ── toast ─────────────────────────────────────────────────────────────── */
  const toast = (message, ms = 3200) => {
    const t = $('toast')
    if (!t) return
    t.textContent = message
    t.hidden = false
    clearTimeout(t._k)
    t._k = setTimeout(() => (t.hidden = true), ms)
  }

  /* ── the key, in IndexedDB ─────────────────────────────────────────────── */
  const DB = 'cookrew-account'
  const openDb = () =>
    new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1)
      req.onupgradeneeded = () => req.result.createObjectStore('keys')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  const idb = async (mode, fn) => {
    const db = await openDb()
    return new Promise((resolve, reject) => {
      const tx = db.transaction('keys', mode)
      const store = tx.objectStore('keys')
      const req = fn(store)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
      tx.oncomplete = () => db.close()
    })
  }
  const loadAccount = () => idb('readonly', (s) => s.get('account'))
  const saveAccount = (value) => idb('readwrite', (s) => s.put(value, 'account'))
  const forgetAccount = () => idb('readwrite', (s) => s.delete('account'))

  /** Ed25519 where the browser has it (the app's own algorithm), else P-256. */
  async function mintKey() {
    try {
      const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify'])
      return { alg: 'Ed25519', pair }
    } catch {
      const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])
      return { alg: 'P-256', pair }
    }
  }

  /** WebCrypto ECDSA gives raw r‖s; the registry verifies DER. */
  const derSignature = (raw) => {
    const half = raw.byteLength / 2
    const int = (bytes) => {
      let i = 0
      while (i < bytes.length - 1 && bytes[i] === 0) i++
      const body = bytes.slice(i)
      return body[0] & 0x80 ? [0x02, body.length + 1, 0x00, ...body] : [0x02, body.length, ...body]
    }
    const r = int(new Uint8Array(raw.slice(0, half)))
    const s = int(new Uint8Array(raw.slice(half)))
    return new Uint8Array([0x30, r.length + s.length, ...r, ...s])
  }

  async function sign(account, bytes) {
    if (account.alg === 'Ed25519') return crypto.subtle.sign({ name: 'Ed25519' }, account.pair.privateKey, bytes)
    const raw = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, account.pair.privateKey, bytes)
    return derSignature(raw)
  }

  /* ── the ceremony ──────────────────────────────────────────────────────── */
  const api = async (path, body) => {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body ?? {})
    })
    let json = null
    try {
      json = await res.json()
    } catch {
      json = null
    }
    return { status: res.status, body: json }
  }

  async function assertion(account, scope, aud) {
    const challenge = await api('/v1/identity/challenge')
    if (challenge.status !== 200 || !challenge.body?.challenge) throw new Error('the registry issued no challenge')
    const clientDataJSON = enc.encode(
      JSON.stringify({ type: 'webauthn.get', origin: location.origin, challenge: challenge.body.challenge })
    )
    const authenticatorData = concat(await sha256(enc.encode(location.hostname)), new Uint8Array([0x01, 0, 0, 0, 1]))
    const signature = await sign(account, concat(authenticatorData, await sha256(clientDataJSON)))
    return {
      credentialId: account.handle,
      clientDataJSON: b64u(clientDataJSON),
      authenticatorData: b64u(authenticatorData),
      signature: b64u(signature),
      scope,
      ...(aud ? { aud } : {})
    }
  }

  const tokens = new Map()
  const claimsOf = (token) => {
    try {
      return JSON.parse(new TextDecoder().decode(unb64u(token.split('.')[0])))
    } catch {
      return null
    }
  }
  const setCookie = (token) => {
    const claims = claimsOf(token)
    const maxAge = claims ? Math.floor((claims.exp - Date.now()) / 1000) : 0
    if (maxAge <= 0) return false
    document.cookie = `cr_account=${token}; Path=/; Max-Age=${maxAge}; SameSite=Strict${location.protocol === 'https:' ? '; Secure' : ''}`
    return /(^|; )cr_account=/.test(document.cookie)
  }

  /** A token for a scope (and a door, for `call`), minted on demand, reused while fresh. */
  async function token(scope, aud) {
    const account = await loadAccount()
    if (!account) return null
    const key = `${scope}|${aud ?? ''}`
    const held = tokens.get(key)
    if (held && (claimsOf(held)?.exp ?? 0) > Date.now() + 15_000) return held
    const out = await api('/v1/identity/assert', await assertion(account, scope, aud))
    if (out.status !== 200 || !out.body?.token) throw new Error('sign-in was refused — is this handle enrolled from another device?')
    tokens.set(key, out.body.token)
    if (scope === 'download') setCookie(out.body.token)
    else sessionStorage.removeItem('cr_refreshed')
    return out.body.token
  }

  /* ── the sign-in sheet is the account sheet (site-shell.ts) — one name, a
   *    password, no key this browser mints. The v1 enrolment under a bare
   *    handle is gone from this page: a key-holder can never be the person a
   *    seat names, and the market binds everything to the username. ─────── */

  /* ── stars ─────────────────────────────────────────────────────────────── */
  /**
   * A star is recorded under the ACCOUNT, over the same session cookie every
   * /v2 write uses. Signed out, the answer is the account sheet — never a
   * handle to enrol: the market knows one name, and this is it.
   */
  async function star(button) {
    const [handle, name] = button.dataset.star.split('/')
    const out = await v2('POST', `/v1/doors/@${handle}/${name}/star`)
    if (out.status === 401) {
      toast('Sign in to star a team — one star per account.')
      openAccountSheet()
      return
    }
    if (out.status !== 200 || !out.body) {
      toast(`The star did not take (${out.status}).`)
      return
    }
    button.classList.toggle('on', out.body.starred === true)
    const n = button.querySelector('span')
    if (n) n.textContent = String(out.body.stars)
    toast(out.body.starred ? 'Starred.' : 'Star removed.')
  }

  /* ── deep link ─────────────────────────────────────────────────────────── */
  function openInCookrew(target) {
    if (!/^cookrew:\/\/(import|install|serve)\//.test(target)) return
    const t0 = Date.now()
    location.href = target
    setTimeout(() => {
      if (document.visibilityState === 'visible' && Date.now() - t0 < 2400) {
        toast('Cookrew did not answer the link — get the app, then open it again.', 5000)
        location.assign('/#download')
      }
    }, 1600)
  }

  /* ── wiring ────────────────────────────────────────────────────────────── */
  document.addEventListener('click', (event) => {
    const el = event.target.closest('[data-star],[data-open],[data-copy],[data-signin]')
    if (!el) return
    if (el.dataset.star !== undefined) {
      event.preventDefault()
      void star(el)
    } else if (el.dataset.open !== undefined) {
      event.preventDefault()
      openInCookrew(el.dataset.open)
    } else if (el.dataset.copy !== undefined) {
      event.preventDefault()
      navigator.clipboard.writeText(el.dataset.copy).then(() => toast('Address copied. Paste it into Cookrew → Import a team.'))
    } else if (el.dataset.signin !== undefined) {
      event.preventDefault()
      // The header's buttons and every card's "Sign in" go to the one page.
      if (el.dataset.signin === 'me') location.assign('/me')
      else openSignIn(el.dataset.signin === 'create' ? 'create' : 'sign-in')
    }
  })

  loadAccount().then((account) => {
    const button = $('signin')
    if (button && account) button.textContent = `@${account.handle}`
    // Keep the page's idea of "who is reading" fresh: the cookie is how the
    // server renders stars and the starred tab, and it expires with the token.
    // Once per page load, and only when the cookie actually took: a browser
    // that refuses cookies must not reload forever.
    if (account && !/(^|; )cr_account=/.test(document.cookie) && !sessionStorage.getItem('cr_refreshed')) {
      sessionStorage.setItem('cr_refreshed', '1')
      token('download')
        .then(() => {
          if (/(^|; )cr_account=/.test(document.cookie)) location.reload()
        })
        .catch(() => undefined)
    }
  })

  /**
   * The door's own key-based sign-in, for a door whose app predates registry
   * tokens: the same Ed25519 key signs the door's challenge directly, and the
   * public half is enrolled there on first sight (TOFU, as orch-line.mjs does).
   * Only an Ed25519 account can do this — a P-256 key is not what the door
   * verifies with.
   */
  const doorKey = async () => {
    const account = await loadAccount()
    if (!account || account.alg !== 'Ed25519') return null
    const jwk = await crypto.subtle.exportKey('jwk', account.pair.publicKey)
    return {
      sub: account.handle,
      jwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x },
      sign: async (text) => b64u(await sign(account, enc.encode(text)))
    }
  }
  /* ── identity v2: a username, a password, and this browser as a device ── */
  /*
   * The v1 flow above is a handle plus a key, with no password and no way
   * back if the key is lost. v2 is what a PERSON signs into: the name is
   * claimed once with a password, and this browser is one device attached to
   * it. Both live here — the old one still opens doors whose apps predate
   * accounts, and it is what `window.cookrewAccount.signIn` still means.
   *
   * The session token never touches this script. The sheet posts to
   * /v2/sessions and the SERVER sets `__Host-cr_session` HttpOnly; a token a script
   * can read is a token a script can leak.
   */
  /**
   * The device key has its OWN database (`cookrew-device`), beside the v1
   * account key's. Two stores rather than one because the two are forgotten
   * for different reasons: "forget this browser's key" drops the v1 handle and
   * must not silently detach the device from a v2 account.
   */
  const DEVICE_DB = 'cookrew-device'
  const openDeviceDb = () =>
    new Promise((resolve, reject) => {
      const req = indexedDB.open(DEVICE_DB, 1)
      req.onupgradeneeded = () => req.result.createObjectStore('keys')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  const deviceIdb = async (mode, fn) => {
    const db = await openDeviceDb()
    return new Promise((resolve, reject) => {
      const tx = db.transaction('keys', mode)
      const req = fn(tx.objectStore('keys'))
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
      tx.oncomplete = () => db.close()
    })
  }
  const loadDevice = () => deviceIdb('readonly', (s) => s.get('device'))
  const saveDevice = (value) => deviceIdb('readwrite', (s) => s.put(value, 'device'))
  /** Forget this browser's key: the next sign-in, as anyone, makes a new one (signin-ux 12-08). */
  const dropDevice = () => deviceIdb('readwrite', (s) => s.delete('device')).catch(() => undefined)

  /**
   * A PHONE IS A DEVICE, and so is a browser (P2). Which one this is comes
   * from the user agent, because the two are the same code and only the
   * Devices list and the pairing sheet care about the difference: "iPhone"
   * reads as a thing in a pocket, "Chrome on macOS" as a window on a desk.
   */
  const MOBILE = /iPhone|iPad|Android/
  const deviceKind = () => (MOBILE.test(navigator.userAgent) ? 'phone' : 'browser')

  /** "iPhone", "Android phone", "Chrome on macOS" — what Devices will call it. */
  function deviceName() {
    const ua = navigator.userAgent
    if (/iPad/.test(ua)) return 'iPad'
    if (/iPhone/.test(ua)) return 'iPhone'
    if (/Android/.test(ua)) return 'Android phone'
    const engine = /Firefox\//.test(ua) ? 'Firefox' : /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
    const os = /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'this computer'
    return `${engine} on ${os}`
  }

  /**
   * THE DEVICE KEY IS P-256, AND IT IS THE ONE PLACE THIS FILE DOES NOT PREFER
   * Ed25519 (M5).
   *
   * A Mac that says ALLOW seals the pairing URL to this device's own key
   * (registry/src/v2-device-seal.ts) and cookrew.dev carries it without being
   * able to read it. Opening it is a Diffie-Hellman, and that is what decides
   * the curve here:
   *
   *   Ed25519 CANNOT do DH in WebCrypto. The seal's Node half maps the signing
   *   seed onto its X25519 twin, which needs the PRIVATE SEED — and this key is
   *   non-extractable on purpose, so the seed is exactly what a browser does
   *   not have. Making it extractable to win a decryption would put the
   *   device's identity within reach of any script that ever runs here, to
   *   avoid changing a curve.
   *
   *   P-256 does ECDH directly, and WebCrypto will do it with a key it cannot
   *   export.
   *
   * ONE KEY PAIR, IMPORTED TWICE. A CryptoKey carries one algorithm, and this
   * device needs both verbs: ECDSA to sign (what /v2/sessions/renew will ask
   * for) and ECDH to open a seal. So the pair is generated extractable, its
   * private half is imported once as each — both NON-EXTRACTABLE — and the
   * exportable original is dropped before this function returns. The private
   * material exists in one local for the length of one mint and is persisted
   * in no form at all.
   *
   * The public JWK is `{kty:'EC', crv:'P-256', x, y}` either way, which is what
   * the account stores and what the device id is the thumbprint of — so
   * nothing outside this function can tell which verb the key was minted for.
   */
  async function mintDeviceKey() {
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
    const priv = await crypto.subtle.exportKey('jwk', pair.privateKey)
    const full = await crypto.subtle.exportKey('jwk', pair.publicKey)
    // Rebuilt member by member: an exported JWK carries `key_ops` and `ext`,
    // and importing those back with different usages is refused.
    const seed = { kty: priv.kty, crv: priv.crv, x: priv.x, y: priv.y, d: priv.d }
    const sign = await crypto.subtle.importKey('jwk', seed, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
    const derive = await crypto.subtle.importKey('jwk', seed, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
    return {
      jwk: { kty: full.kty, crv: full.crv, x: full.x, y: full.y },
      pair: { privateKey: sign, publicKey: pair.publicKey },
      seal: derive
    }
  }

  /**
   * This browser's device: a non-extractable key minted once, and an id
   * DERIVED FROM IT rather than a fresh uuid.
   *
   * Derived because the id must not be able to drift from the key it names —
   * the desktop computes the same value from the same public key
   * (device-id.js says how), so one key is one device wherever it is seen. A
   * random uuid would have made a re-mint after a cleared store a second
   * device on the account for the same person on the same phone.
   */
  async function deviceIdentity() {
    const held = await loadDevice()
    if (held) return held
    const key = await mintDeviceKey()
    const id = await globalThis.cookrewDeviceId.deviceIdFrom(key.jwk)
    const device = { id, kind: deviceKind(), name: deviceName(), jwk: key.jwk, pair: key.pair, seal: key.seal }
    await saveDevice(device)
    return device
  }
  const devicePayload = (d) => ({ id: d.id, kind: d.kind, name: d.name, jwk: d.jwk })

  /**
   * `cr_token:<desktop id>`, the pairing token for a Mac this browser reaches
   * (reach.js, pairing-scope.ts). Storage can be refused; that means none held.
   */
  const PAIRING_PREFIX = 'cr_token:'
  const pairingKeys = () => {
    try {
      const store = globalThis.localStorage
      return Array.from({ length: store?.length ?? 0 }, (_, at) => store.key(at)).filter((key) => key?.startsWith(PAIRING_PREFIX))
    } catch {
      return []
    }
  }
  const dropPairingKeys = (keys) => {
    try {
      for (const key of keys) globalThis.localStorage.removeItem(key)
    } catch {
      // Refused storage holds nothing to drop.
    }
  }
  /**
   * A MAC THE ACCOUNT NO LONGER HAS. A delete made on another device tells this
   * browser nothing, so a signed-out page reads the public revoked list and lets
   * go of the tokens it names. Unread, it keeps them: a stale key costs nothing,
   * and a wrongly dropped one is a pairing to redo.
   */
  const dropTakenBackTokens = async () => {
    const held = pairingKeys()
    if (held.length === 0) return
    const out = await v2('GET', '/v2/keys').catch(() => ({ status: 0 }))
    if (out.status !== 200 || !Array.isArray(out.body?.revoked)) return
    const gone = new Set(out.body.revoked.map((id) => String(id).toLowerCase()))
    dropPairingKeys(held.filter((key) => gone.has(key.slice(PAIRING_PREFIX.length).toLowerCase())))
  }

  const v2 = async (method, path, body) => {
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

  const USERNAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/
  /**
   * THE SHEET'S MESSAGE LINE, WHICH MAY NOT BE THERE.
   *
   * Phase 4's ladder replaces the form's children the moment a password is
   * accepted, and that detaches `#acct-message` along with the rest. Writing
   * to it unguarded threw — and the throw landed in a `finally`, so the
   * refusal a person was waiting for became nothing at all on the screen.
   */
  const note = (text) => {
    const line = $('acct-message')
    if (line) line.textContent = text
  }
  const chip = (id, text, tone) => {
    const el = $(id)
    if (!el) return
    el.textContent = text
    el.className = `chip${tone ? ` ${tone}` : ''}`
    el.hidden = text === ''
  }

  function accountSheet() {
    const dialog = $('account-sheet')
    if (!dialog || dialog.dataset.wired === '1') return dialog
    dialog.dataset.wired = '1'
    let mode = 'signin'
    let checking = 0
    // Rendered into the dialog by site-shell.ts, from the one copy table.
    const JOIN_LEDE = dialog.dataset.joinLede ?? ''
    const JOIN_REFUSED = dialog.dataset.joinRefused ?? 'That code did not work.'

    const setMode = (next) => {
      mode = next
      for (const tab of dialog.querySelectorAll('[data-acct-tab]')) {
        const on = tab.dataset.acctTab === next
        tab.classList.toggle('primary', on)
        tab.setAttribute('aria-selected', on ? 'true' : 'false')
      }
      // Every field comes back on, whatever the legacy step turned off: the
      // tabs are the way back from a name typed by mistake, and a way back
      // that leaves the fields dead is not one.
      $('acct-password').disabled = false
      $('acct-confirm').disabled = false
      $('acct-submit').disabled = false
      $('acct-confirm-row').hidden = next === 'signin' || next === 'join'
      $('acct-username').readOnly = next === 'legacy'
      $('acct-password').setAttribute('autocomplete', next === 'signin' ? 'current-password' : 'new-password')
      /**
       * W4 · JOIN IS THE MODE WITH NOTHING TO TYPE BUT THE CODE.
       *
       * The username and password rows go away rather than sitting there
       * disabled, because the whole promise of joining by code is that this
       * browser is never asked for the password — and a password field on
       * screen, greyed or not, is the thing a person reaches for. The two
       * tabs stay visible above: the way back is the same way back.
       */
      $('acct-username-row').hidden = next === 'join'
      $('acct-password-row').hidden = next === 'join'
      $('acct-code-row').hidden = next !== 'join'
      $('acct-foot').hidden = next === 'join'
      $('acct-join-offer').hidden = next === 'join'
      $('acct-join-back').hidden = next !== 'join'
      $('acct-submit').textContent =
        next === 'register'
          ? 'Create account'
          : next === 'legacy'
            ? 'Set a password'
            : next === 'join'
              ? 'Join'
              : 'Continue'
      $('acct-lede').textContent =
        next === 'register'
          ? 'This browser becomes your first device. A username and a password — the site never asks for an email.'
          : next === 'legacy'
            ? `Set a password for @${$('acct-username').value.trim().toLowerCase()}. This browser holds the key that owns it.`
            : next === 'join'
              ? JOIN_LEDE
              : 'A username and a password. The site never asks for an email.'
      note('')
      chip('acct-username-note', '')
      chip('acct-confirm-note', '')
      chip('acct-code-note', '')
      if (next === 'join') $('acct-code').focus()
    }

    /**
     * A NAME FROM BEFORE PASSWORDS (phase 6).
     *
     * The name is not free and it is not somebody else's — it is this
     * person's, held by the key that enrolled it. The step is refused BEFORE
     * anything is typed when this browser does not hold that key: a password
     * field that cannot be spent is worse than a sentence saying where to go.
     */
    const toLegacy = async (username, message) => {
      $('acct-username').value = username
      setMode('legacy')
      const account = await loadAccount()
      const holds = account && account.handle === username
      $('acct-submit').disabled = !holds
      $('acct-password').disabled = !holds
      $('acct-confirm').disabled = !holds
      note(
        holds
          ? (message ?? `@${username} already exists from before passwords. Set one and it stays yours.`)
          : 'This name belongs to a key on another device — set the password there, or use that device to link this one.'
      )
      if (holds) $('acct-password')?.focus()
    }

    const checkName = async () => {
      /**
       * THE FIELD MAY BE GONE. This is debounced by 280 ms and the ladder
       * replaces the form as soon as a password is accepted, so it can land on
       * a sheet that has moved on. A browser reports that as a red console
       * line nobody sees, and the check stops working for the rest of the
       * page's life.
       */
      const field = $('acct-username')
      if (!field) return
      const name = field.value.trim().toLowerCase()
      if (mode !== 'register' || name === '') return chip('acct-username-note', '')
      if (!USERNAME.test(name)) return chip('acct-username-note', 'invalid', 'no')
      const mine = ++checking
      try {
        const res = await fetch(`/v2/accounts/${encodeURIComponent(name)}`, { method: 'HEAD' })
        if (mine !== checking) return
        if (res.status === 410) {
          chip('acct-username-note', 'unavailable', 'no')
          note(`@${name} cannot be used. Choose another name.`)
          return
        }
        chip('acct-username-note', res.status === 200 ? 'taken' : 'free', res.status === 200 ? 'no' : 'ok')
        note(res.status === 200 ? `@${name} is someone else’s. Try another.` : 'Yours to take.')
      } catch {
        if (mine !== checking) return
        chip('acct-username-note', 'unknown')
        note('This site did not answer, so this name cannot be checked yet.')
      }
    }

    const checkPassword = () => {
      const field = $('acct-password')
      const confirm = $('acct-confirm')
      if (!field) return
      const value = field.value
      if (value === '') return chip('acct-password-note', '')
      chip('acct-password-note', value.length < 12 ? 'weak' : 'strong', value.length < 12 ? 'no' : 'ok')
      if (mode !== 'signin' && value.length < 12) {
        note('Too easy to guess. Use 12 characters or more; a sentence works.')
      }
      if (confirm && confirm.value !== '') {
        const same = confirm.value === value
        chip('acct-confirm-note', same ? 'matches' : 'no match', same ? 'ok' : 'no')
      }
    }

    let typing
    dialog.addEventListener('input', (event) => {
      if (event.target.id === 'acct-username') {
        clearTimeout(typing)
        typing = setTimeout(checkName, 280)
      } else if (event.target.id === 'acct-password' || event.target.id === 'acct-confirm') {
        checkPassword()
      }
    })
    dialog.addEventListener('click', (event) => {
      const tab = event.target.closest('[data-acct-tab]')
      if (tab) {
        event.preventDefault()
        setMode(tab.dataset.acctTab)
        return
      }
      // W4: the join link and the way back out of it. A separate attribute
      // from the tabs because these two are not tabs — putting aria-selected
      // on them would announce a tablist with four tabs and two of them lies.
      const jump = event.target.closest('[data-acct-mode]')
      if (jump) {
        event.preventDefault()
        setMode(jump.dataset.acctMode)
      }
    })
    $('acct-submit').addEventListener('click', (event) => {
      event.preventDefault()
      void submit()
    })

    /**
     * W4 · JOIN — the code is the whole of what this browser says.
     *
     * No username: the code names the account, which is why a wrong code and
     * an unknown one answer the same 401 (v2-join.ts). The device is minted
     * exactly as it is for a sign-in, so what attaches here is the same kind
     * of device that would attach after a password and a rung.
     */
    async function join() {
      const field = $('acct-code')
      if (!field) return
      const code = field.value.trim()
      if (code.length < 8) return note('A join code is eight characters, in two blocks of four.')
      $('acct-submit').disabled = true
      note('Joining…')
      try {
        const device = devicePayload(await deviceIdentity())
        const out = await v2('POST', '/v2/join', { code, device })
        if (out.status === 201) {
          dialog.close()
          afterSignIn()
          return
        }
        /**
         * THE 401 IS OURS TO WORD, and every other refusal is the
         * registry's. /v2/join answers `bad_credentials` for a wrong code and
         * for a code naming an account nobody has — one answer on purpose —
         * but its sentence says "that name and password do not go together",
         * and this sheet asked for neither. A rate limit or a locked account
         * does say something true and actionable, so those come through as
         * they are.
         */
        note(out.status === 401 ? JOIN_REFUSED : (out.body?.message ?? JOIN_REFUSED))
      } catch (error) {
        note('This browser could not reach cookrew.dev. Nothing local stops.')
      } finally {
        const button = $('acct-submit')
        if (button) button.disabled = false
      }
    }

    async function submit() {
      if (mode === 'join') return join()
      const field = $('acct-username')
      const secret = $('acct-password')
      if (!field || !secret) return
      const username = field.value.trim().toLowerCase()
      const password = secret.value
      const say = note
      if (!USERNAME.test(username)) return say('A username is lowercase letters, digits and dashes, up to 32 of them.')
      if (password.length < 12) return say('Too easy to guess. Use 12 characters or more; a sentence works.')
      if (mode !== 'signin' && $('acct-confirm')?.value !== password) return say('The two passwords are not the same.')
      $('acct-submit').disabled = true
      say(mode === 'register' ? `Claiming @${username}…` : mode === 'legacy' ? `Setting a password for @${username}…` : 'Signing in…')
      // Set when this attempt ENDED in the legacy step, which decides for
      // itself whether the primary comes back on — a browser that does not
      // hold the key must not be handed a button that cannot work.
      let crossed = false
      try {
        const device = devicePayload(await deviceIdentity())
        const out =
          mode === 'register'
            ? await v2('POST', '/v2/accounts', { username, password, device })
            : mode === 'legacy'
              ? await migrateWithOldKey(username, password, device)
              : await v2('POST', '/v2/sessions', { username, password, device })
        if (out.status === 201) {
          dialog.close()
          afterSignIn()
          return
        }
        // PHASE 4: the password was right and the account wants one more step.
        // The sheet becomes the ladder; factors.js owns every screen after
        // this line, and the pending id never leaves that closure.
        if (out.status === 401 && out.body?.error === 'second_factor' && window.cookrewFactors) {
          window.cookrewFactors.ladder({ dialog, step: out.body, username, device })
          return
        }
        // AUTH UX 2026-11-09: no second step yet. Where no auth page took the
        // sign-in, the sheet sets one up itself before any session.
        if (out.status === 403 && out.body?.error === 'second_step_setup' && out.body?.pending && window.cookrewFactors?.setup) {
          window.cookrewFactors.setup({ dialog, step: out.body })
          return
        }
        // A NAME FROM BEFORE PASSWORDS, either way it is met: REGISTER is
        // told so by the 409, and SIGN IN finds out by asking, because a
        // legacy name refuses a password with the same 401 as a typo.
        if (mode === 'register' && out.status === 409 && out.body?.error === 'legacy') {
          crossed = true
          return void (await toLegacy(username, out.body?.message))
        }
        if (mode === 'signin' && out.status === 401) {
          const waiting = await v2('GET', `/v2/migrate/${encodeURIComponent(username)}`)
          if (waiting.status === 200) {
            crossed = true
            return void (await toLegacy(username, waiting.body?.message))
          }
        }
        say(out.body?.message ?? 'That did not go through. Try again in a moment.')
      } catch (error) {
        say('This browser could not reach cookrew.dev. Nothing local stops.')
      } finally {
        // The ladder may have taken the button away between the click and
        // here — a sign-in that SUCCEEDED into a second step must not end in a
        // TypeError that swallows everything after it.
        const button = $('acct-submit')
        if (!crossed && button) button.disabled = false
      }
    }

    setMode('signin')
    return dialog
  }

  /**
   * THE CROSSING, signed by the key this browser already holds.
   *
   * The v1 ceremony, unchanged — the same `assertion()` the stars and the
   * line use — because the whole point of it is that the registry can already
   * verify it. Nothing new is enrolled and nothing old is forgotten: the key
   * stays where it is and becomes a device of the account it just made.
   */
  async function migrateWithOldKey(username, password, device) {
    const account = await loadAccount()
    if (!account || account.handle !== username) {
      return {
        status: 0,
        body: {
          message:
            'This name belongs to a key on another device — set the password there, or use that device to link this one.'
        }
      }
    }
    return v2('POST', '/v2/migrate', {
      username,
      password,
      device,
      assertion: await assertion(account, 'download')
    })
  }

  /*
   * THE ONE SIGN-IN PAGE (auth.cookrew.dev).
   *
   * Signing in and making an account happen there, in front of the person,
   * for every client alike. This page only opens the request: it names this
   * browser's device key, proves it holds it by signing the registry's
   * transcript, and goes. The verifier that spends the code coming back is
   * the registry's own, in an HttpOnly cookie, so nothing that returns here is
   * worth anything to a script. A registry without the page answers 404, and
   * the sheet below is still the way in.
   */
  async function signInThroughAuthSite(intent, extra) {
    const device = await deviceIdentity()
    const opened = await v2('POST', '/v2/auth/requests', {
      // `extra` is a step-up's act and nothing else: never a credential.
      ...(intent === 'step-up' && extra && typeof extra.act === 'string' ? { act: extra.act } : {}),
      client: 'web',
      intent,
      device: devicePayload(device),
      return: location.pathname
    })
    if (opened.status === 404) return false
    const fallback =
      intent === 'passkey'
        ? 'Adding a passkey could not start. Try again in a moment.'
        : intent === 'step-up'
          ? 'Confirming it is you could not start. Try again in a moment.'
          : 'Sign-in could not start. Try again in a moment.'
    /**
     * SAID WHERE THE PERSON PRESSED, AND LONG ENOUGH TO READ (QA 12-08): a refusal
     * used to be a six-second toast. A 429 says what it is — too many sign-ins
     * from this network — and the sentence stays under the button pressed.
     */
    const failed = (out) => {
      const text = out?.status === 429 ? 'Too many sign-ins from your network right now. Wait a minute, then try again.' : (out?.body?.message ?? fallback)
      toast(text, 12000)
      const pressed = document.activeElement?.closest?.('button, a')
      // Pressed in the top bar: the sentence goes under the page's own button, not into the bar.
      const near = pressed?.closest('header, nav, .hdr') ? document.querySelector('main .btn.primary, .btn.primary') : pressed
      if (!near || near.closest('header, nav, .hdr')) return
      let note = document.getElementById('signin-refused')
      if (!note) {
        note = document.createElement('p')
        note.id = 'signin-refused'
        note.className = 'meta'
        note.setAttribute('role', 'alert')
      }
      note.textContent = text
      near.insertAdjacentElement('afterend', note)
    }
    if (opened.status !== 201 || typeof opened.body?.request !== 'string') {
      failed(opened)
      return 'refused'
    }
    // Sign this protocol's string for this request, this auth origin and this
    // device, and nothing else: the key also proves who this browser is.
    const lines = String(opened.body.transcript ?? '').split('\n')
    let audience = ''
    try {
      audience = new URL(opened.body.authorizeUrl).origin
    } catch {
      audience = ''
    }
    const fits =
      lines[0] === 'cookrew-auth/device-transaction/v1' &&
      lines[1] === 'purpose:authenticate-device' &&
      lines.includes(`transaction:${opened.body.request}`) &&
      lines.includes(`audience:${audience}`) &&
      lines.includes(`device:${device.id}`)
    if (!fits) {
      failed({ body: null })
      return 'refused'
    }
    const algorithm = device.jwk.kty === 'OKP' ? { name: 'Ed25519' } : { name: 'ECDSA', hash: 'SHA-256' }
    const signature = await crypto.subtle.sign(algorithm, device.pair.privateKey, enc.encode(opened.body.transcript))
    const proved = await v2('POST', `/v2/auth/requests/${encodeURIComponent(opened.body.request)}/proof`, { signature: b64u(signature) })
    if (proved.status !== 204) {
      failed(proved)
      return 'refused'
    }
    location.assign(opened.body.authorizeUrl)
    return true
  }

  let starting = false
  function openSignIn(intent) {
    if (starting) return
    starting = true
    void signInThroughAuthSite(intent)
      .catch(() => false)
      .then((handled) => {
        starting = false
        if (!handled) openAccountSheet(intent === 'create' ? 'register' : undefined)
      })
  }

  function openAccountSheet(mode) {
    const dialog = accountSheet()
    if (!dialog) {
      // A document page carries no sheet. It used to fall through to the v1
      // enrolment modal, which is the one thing the marketplace must not offer
      // any more: a key enrolled under a bare handle can never be the person a
      // seat names (v3, G1). So the answer is where the sheet lives.
      toast('Open cookrew.dev/me to sign in.', 5000)
      return
    }
    if (dialog.open) return
    dialog.showModal()
    if (mode === 'register') dialog.querySelector('[data-acct-tab="register"]')?.click()
    $('acct-username')?.focus()
  }

  /**
   * #account OPENS THE SHEET, on any page that carries it.
   *
   * The front page is a DOCUMENT — no script, by its own CSP — so its SIGN IN
   * cannot open anything; it links to `/market#account` instead, and the
   * market page is where the sheet actually lives. Without this the link
   * landed on the marketplace with nothing happening, which reads as a broken
   * button rather than as a page that scrolled somewhere.
   *
   * `hashchange` as well as load, because a second click on the same link
   * from the same page changes nothing about the URL the browser will report.
   */
  const SHEET_HASH = /^#(account|signin|create)$/
  const openFromHash = async () => {
    // Back from the sign-in page asking for a fresh key: this browser's key was another account's.
    if (location.hash === '#cr-fresh-key') {
      history.replaceState(null, '', `${location.pathname}${location.search}`)
      await dropDevice()
      return openSignIn('sign-in')
    }
    if (!SHEET_HASH.test(location.hash)) return
    // Somebody already signed in does not want to be asked again: the same
    // link means "my account", and for them that page is /me.
    const out = await v2('GET', '/v2/me').catch(() => ({ status: 0 }))
    if (out.status === 200 && out.body?.username) location.assign('/me')
    else openSignIn(location.hash === '#create' ? 'create' : 'sign-in')
  }
  window.addEventListener('hashchange', () => void openFromHash())
  void openFromHash()

  /* ── /me: revoke, sign out, recovery codes, display name, delete ──────── */
  const me = $('me')
  if (me) {
    const refresh = () => location.reload()
    const stepUp = window.cookrewStepUp
    /**
     * Every sensitive act here goes through step-up.js: a password account types
     * its password once, an account without one is taken to auth.cookrew.dev for
     * the act and brought back to finish it. `run` answers null when the page is
     * leaving for that proof, and then there is nothing to say yet.
     */
    const proven = (act, send, resume, quiet) =>
      stepUp ? stepUp.run({ act, send, resume, quiet }) : send({})

    /** A deletion confirmed on auth.cookrew.dev, waiting for its button to be pressed again. */
    let deleteProof = null
    const deleted = () =>
      // By the revoked list, not all of them: the keys name no account, and
      // this browser may hold a pairing for somebody else's Mac.
      void dropTakenBackTokens().finally(() => {
        // This browser's key named a device that stays revoked for a month,
        // so a new account here must not sign in with it.
        const dropped = indexedDB.deleteDatabase('cookrew-device')
        dropped.onsuccess = dropped.onerror = dropped.onblocked = () => location.assign(HOME)
      })
    const deleteAccount = async () => {
      const confirmName = $('me-delete-name').value
      const field = $('me-delete-password')
      const typed = field ? field.value : ''
      const send = (proof) =>
        v2('DELETE', '/v2/me', {
          confirm: confirmName,
          ...(typed ? { current: typed } : {}),
          ...(deleteProof ? { stepUp: deleteProof } : {}),
          ...proof
        })
      // A mistyped name is refused (400) before the registry asks for any proof,
      // so nobody is sent to prove a deletion that would not happen.
      const out = await proven('delete-account', send, { kind: 'delete', name: confirmName })
      if (out === null) return
      if (out.status === 204) return deleted()
      toast(out.body?.message ?? 'Your account could not be deleted.', 6000)
    }
    const revoke = async (id, own, proof) => {
      const send = (more) => v2('DELETE', `/v2/me/devices/${encodeURIComponent(id)}`, { ...(proof ? { stepUp: proof } : {}), ...more })
      const out = proof ? await send({}) : await proven('revoke-device', send, { kind: 'revoke', id, own }, true)
      if (out === null) return
      if (out.status === 204) return own ? location.assign(HOME) : refresh()
      toast(out.body?.message ?? 'That device could not be revoked.', 6000)
    }
    const showCodes = async (proof) => {
      const send = (more) => v2('POST', '/v2/me/recovery-codes', { ...(proof ? { stepUp: proof } : {}), ...more })
      const out = proof ? await send({}) : await proven('add-factor', send, { kind: 'recovery' }, true)
      if (out === null) return
      if (out.status !== 201) return toast(out.body?.message ?? 'The codes could not be made.', 6000)
      const box = $('me-codes')
      box.textContent = out.body.codes.join('\n')
      box.hidden = false
      $('me-codes-note').textContent = 'Shown once. Copy them somewhere safe; each opens the account exactly once.'
      box.scrollIntoView?.({ block: 'center' })
    }

    // Back from auth.cookrew.dev: finish what was started, with the proof it earned.
    stepUp?.on('revoke', (resume, proof) => void revoke(String(resume.id), resume.own === true, proof))
    stepUp?.on('recovery', (_resume, proof) => void showCodes(proof))
    stepUp?.on('delete', (resume, proof) => {
      // The name comes back; the button is the person's to press again, because
      // this is the one act on the page that cannot be taken back.
      deleteProof = proof
      const details = $('me-delete')
      if (details) details.open = true
      const name = $('me-delete-name')
      if (name) name.value = typeof resume.name === 'string' ? resume.name : ''
      const note = $('me-delete-note')
      if (note) {
        note.textContent = 'Confirmed. Press Delete my account within five minutes to finish.'
        note.hidden = false
      }
      document.querySelector('[data-delete-account]')?.focus?.()
    })

    document.addEventListener('click', (event) => {
      const el = event.target.closest('[data-revoke],[data-signout],[data-recovery],[data-edit-name],[data-delete-account]')
      if (!el) return
      event.preventDefault()
      if (el.dataset.deleteAccount !== undefined) {
        void deleteAccount()
      } else if (el.dataset.revoke !== undefined) {
        const own = el.dataset.current === '1'
        const question = own
          ? 'Sign this browser out and detach it from the account?'
          : 'This device stops opening the account within a minute. It keeps working on its own Wi-Fi until it is paired again. Revoke it?'
        if (!confirm(question)) return
        void revoke(el.dataset.revoke, own, null)
      } else if (el.dataset.signout !== undefined) {
        // Signing out forgets this browser's key, so it can sign in next as any account (QA 12-08).
        void v2('POST', '/v2/sessions/current').then(() => dropDevice()).then(() => location.assign(HOME))
      } else if (el.dataset.recovery !== undefined) {
        if (!confirm('A new set of eight codes replaces any you already have. Show them?')) return
        void showCodes(null)
      } else if (el.dataset.editName !== undefined) {
        const displayName = prompt('Display name (up to 40 characters)', '')
        if (displayName === null) return
        void v2('PATCH', '/v2/me', { displayName }).then((out) => {
          if (out.status === 200) return refresh()
          toast(out.body?.message ?? 'That name was not accepted.', 6000)
        })
      }
      // CHANGE IS factors.js's NOW. It was two `prompt()` boxes here — no
      // current password on the screen, no strength, no repeat — and a
      // password change is the one thing on this page that ends every other
      // sitting. It belongs in a panel with three fields, which is where the
      // ladder's own screens already live.
    })
  }

  /* ── seats on a team page (W2) ──────────────────────────────────────────
   *
   * The page is already rendered for whoever asked: signed out, unseated,
   * seated, or the owner's own view. These are only the VERBS — copy the ask
   * link, grant a seat, end one, and press the line's own entry. Nothing here
   * re-renders a state the server decided, so the two can never disagree.
   */
  const seatbar = $('seatbar')
  if (seatbar) {
    const team = seatbar.dataset.team ?? ''
    /** The line's own gate button. Buying and opening are its ceremony, unchanged. */
    const pressTheLine = () => {
      const open = $('btn-open')
      if (!open) return toast('This team is not on the relay — open it in Cookrew.')
      open.scrollIntoView({ block: 'center' })
      // A disabled entry swallows a click silently, and silence reads as a
      // broken button rather than as "nobody is serving this right now".
      if (open.disabled) return toast('Nobody is serving this team right now — the address stays valid.', 5000)
      open.click()
    }

    /**
     * W6 · ASK IS A REQUEST (R1), not a link on the clipboard.
     *
     * It lands in the owner's one queue and reaches every device they have.
     * The bar then WAITS: it stops offering to ask again — a second request
     * for the same seat is the same request — and polls for the seat itself,
     * because the answer is given somewhere else entirely and this page has
     * no other way to hear it.
     */
    const asked = (owner) => {
      const head = $('seat-head')
      const lede = $('seat-lede')
      const note = $('seat-ask-note')
      const button = seatbar.querySelector('[data-seat-ask]')
      const buy = $('seat-buy')
      // The sentence arrives whole, with the owner's name already in it: the
      // server knows the handle, and a script gluing "@" onto a half-sentence
      // is how "Asked @ @drej" happens.
      if (head) head.textContent = seatbar.dataset.askedHead ?? `Asked @${owner}`
      // The lede's job is done — the note under the buttons says what waiting
      // means, and two sentences about the same wait is one too many.
      if (lede) lede.hidden = true
      if (note) note.hidden = false
      if (button) button.hidden = true
      // Buying is still open while the ask is out: the design's asked state
      // keeps it, because somebody in a hurry should not have to withdraw
      // anything to pay.
      if (buy) buy.textContent = `${buy.textContent} instead`
      watchSeat()
    }

    /**
     * THE SEAT IS GRANTED SOMEWHERE ELSE, so this asks until it appears.
     *
     * Once a minute would be a page that seats somebody a minute after they
     * were let in, while they are looking at it; every second would be a poll
     * left running on a tab nobody closed. Five seconds, and only while the
     * tab is in front — a backgrounded page is not being waited on.
     */
    let watching = null
    const watchSeat = () => {
      if (watching !== null) return
      const tick = async () => {
        if (document.hidden) return
        const out = await v2('GET', `/v2/teams/${team}/seat`)
        if (out.status === 200 && out.body?.seat) {
          clearInterval(watching)
          location.reload()
        }
      }
      watching = setInterval(tick, 5000)
      void tick()
    }

    /**
     * A RELOAD MUST NOT OFFER TO ASK AGAIN.
     *
     * The registry has no "my outstanding requests" view for the asker — the
     * queue belongs to the owner — so the fact that THIS browser already asked
     * is remembered here, per team, for the length of the tab. It is not a
     * credential and not a claim about the request's state: the seat itself is
     * the only thing believed, and it is read from the registry on every tick.
     * sessionStorage rather than local, because "I asked a minute ago" stops
     * being useful the moment the window is gone.
     */
    const ASKED_KEY = `cr_asked:${team}`
    const rememberAsked = () => {
      try {
        sessionStorage.setItem(ASKED_KEY, '1')
      } catch {
        // A refused store means the bar offers to ask again after a reload,
        // and the second ask answers 409 and lands in the same place.
      }
    }
    const wasAsked = () => {
      try {
        return sessionStorage.getItem(ASKED_KEY) === '1'
      } catch {
        return false
      }
    }

    const askForSeat = async () => {
      const owner = seatbar.dataset.owner ?? ''
      const out = await v2('POST', `/v2/teams/${team}/seat-requests`)
      // 409 is not a refusal to act on: the owner already has this request,
      // and the honest answer is the same waiting state with a line saying so.
      if (out.status === 201 || out.status === 409) {
        if (out.status === 409) toast(seatbar.dataset.alreadyAsked?.replace('{handle}', owner) ?? '', 6000)
        rememberAsked()
        asked(owner)
        return
      }
      toast(out.body?.message ?? 'That request did not reach @' + owner + '. Try again in a moment.', 6000)
    }

    const seatCall = (method, path, body) =>
      v2(method, `/v2/teams/${team}${path}`, body).then((out) => {
        if (out.status === 201 || out.status === 204) return location.reload()
        toast(out.body?.message ?? 'That did not go through. Try again in a moment.', 6000)
      })

    seatbar.addEventListener('click', (event) => {
      const el = event.target.closest('[data-seat-ask],[data-seat-buy],[data-seat-open],[data-seat-grant],[data-seat-end]')
      if (!el) return
      event.preventDefault()
      if (el.dataset.seatAsk !== undefined) void askForSeat()
      else if (el.dataset.seatBuy !== undefined || el.dataset.seatOpen !== undefined) pressTheLine()
      else if (el.dataset.seatGrant !== undefined) {
        const username = ($('seat-username')?.value ?? '').trim().toLowerCase().replace(/^@/, '')
        if (!USERNAME.test(username)) return toast('A username is lowercase letters, digits and dashes.')
        void seatCall('POST', '/seats', { username })
      } else if (el.dataset.seatEnd !== undefined) {
        if (!confirm('This person stops opening the team at their next call. Their session ends when they close it. End the seat?')) return
        void seatCall('DELETE', `/seats/${encodeURIComponent(el.dataset.seatEnd)}`)
      }
    })
    // The bar comes back waiting, not offering.
    if (wasAsked() && seatbar.querySelector('[data-seat-ask]')) asked(seatbar.dataset.owner ?? '')
    // The line (line.js) lends on these: a paid line asks the bar to watch
    // for the seat the owner's app is about to settle, so the page turns
    // SEATED without anyone pressing reload.
    window.cookrewSeatbar = { watchSeat, ask: askForSeat }

    $('seat-username')?.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return
      event.preventDefault()
      seatbar.querySelector('[data-seat-grant]')?.click()
    })
  }

  /* ── M4: /join — a code from the fragment, spent once ──────────────────── */

  /**
   * THE FRAGMENT IS THE CREDENTIAL, so it is read once and scrubbed.
   *
   * A code left in the address bar is in every screenshot, every share sheet,
   * every reload and every `document.referrer` — the same rule the companion
   * keeps for a pairing token (src/renderer/src/pairing-scope.ts). It is taken
   * out with `replaceState` before anything is drawn, and the only copy left
   * is the one in this closure.
   */
  const joinCard = $('join-card')
  if (joinCard) {
    const raw = location.hash ?? ''
    const hash = raw.startsWith('#') ? raw.slice(1) : raw
    const code = /^[A-Z0-9]{4}-?[A-Z0-9]{4}$/i.test(hash.trim()) ? hash.trim() : null
    // Scrubbing is best-effort: a context without a history stack still gets
    // to spend its code, and the one thing that must never happen here is a
    // throw on the boot path with nothing yet on screen to report it.
    try {
      if (raw) globalThis.history?.replaceState(null, '', location.pathname + location.search)
    } catch {
      // Nothing to do: the code is already out of `raw` and into this closure.
    }
    const go = $('join-go')
    const message = $('join-message')
    const say = (text) => {
      if (message) message.textContent = text
    }
    if (code === null) {
      const none = $('join-none')
      if (none) none.hidden = false
    } else if (go) {
      go.hidden = false
      go.addEventListener('click', () => {
        go.disabled = true
        say('Joining…')
        void (async () => {
          try {
            const device = devicePayload(await deviceIdentity())
            const out = await v2('POST', '/v2/join', { code, device })
            if (out.status === 201) return location.assign('/me')
            // The 401 from /v2/join is `bad_credentials` — a sentence about a
            // name and a password, neither of which was typed on this page.
            say(
              out.status === 401
                ? ($('account-sheet')?.dataset.joinRefused ?? 'That code did not work.')
                : (out.body?.message ?? 'That code did not work.')
            )
          } catch {
            say('This device could not reach cookrew.dev.')
          } finally {
            go.disabled = false
          }
        })()
      })
    }
  }

  /** Who the header should name: a v2 session first, then the v1 key. */
  void v2('GET', '/v2/me').then((out) => {
    if (out.status === 401) void dropTakenBackTokens()
    if (out.status !== 200 || !out.body?.username) return
    const button = $('signin')
    if (!button) return
    button.textContent = `@${out.body.username}`
    button.dataset.signin = 'me'
    const create = $('create-account')
    if (create) create.hidden = true
  })

  /* ── the crew builder (/start) ─────────────────────────────────────────── */
  const builder = $('crew-builder')
  if (builder) {
    const NAMES = ['Forge', 'Bench', 'Atlas', 'Magpie', 'Fresco', 'Velvet', 'Tinker', 'Sol']
    const render = () => {
      const harnesses = [...builder.querySelectorAll('input[name=h]:checked')].map((i) => i.value)
      const roles = ($('crew-roles')?.value ?? '')
        .split(',')
        .map((r) => r.trim())
        .filter(Boolean)
      const n = Math.max(harnesses.length, roles.length, 1)
      const q = (v) => `"${String(v).replace(/[\\"]/g, '\\$&')}"`
      const lines = []
      const names = []
      for (let i = 0; i < n; i++) {
        const name = NAMES[i % NAMES.length]
        names.push(name)
        const preset = harnesses[i % Math.max(harnesses.length, 1)] ?? 'Claude Code'
        const role = roles[i % Math.max(roles.length, 1)] ?? 'teammate'
        lines.push(`$ cookrew recruit ${q(name)} --preset ${q(preset)} --role ${q(role)}`)
      }
      for (let i = 1; i < names.length; i++) lines.push(`$ cookrew connect "${names[0]}" "${names[i]}"`)
      if ($('crew-orch')?.checked) lines.push(`$ cookrew orch "${names[0]}"`)
      $('crew-script').textContent = lines.join('\n')
      return lines.map((l) => l.replace(/^\$ /, '')).join('\n')
    }
    builder.addEventListener('input', render)
    $('crew-copy')?.addEventListener('click', () => navigator.clipboard.writeText(render()).then(() => toast('Commands copied. Paste them into a terminal with Cookrew running.')))
    render()
  }

  window.cookrewAccount = {
    token,
    handle: async () => (await loadAccount())?.handle ?? null,
    /** This browser as a device — what a passwordless passkey sign-in attaches. */
    device: async () => devicePayload(await deviceIdentity()),
    /**
     * A MACHINE'S DOOR CHALLENGE, signed by this browser's device key
     * (machines.js · account-pair.ts). Only that transcript: a helper that
     * signed any text would sign whatever a script on this origin asked.
     */
    doorSign: async (text) => {
      if (typeof text !== 'string' || !/^cookrew-pair\/2 [0-9a-f-]{36} \S+ \S+ [0-9a-f-]{36}$/i.test(text)) throw new Error('not a door transcript')
      const device = await deviceIdentity()
      const algorithm = device.jwk.kty === 'OKP' ? { name: 'Ed25519' } : { name: 'ECDSA', hash: 'SHA-256' }
      return b64u(await crypto.subtle.sign(algorithm, device.pair.privateKey, enc.encode(text)))
    },
    /**
     * The ECDH half of the device key, for opening what a Mac sealed to it
     * (M5). A CryptoKey and never key MATERIAL: it is non-extractable, so
     * handing it out lets reach.js decrypt one envelope and lets nobody
     * export the identity of this device — which is the whole reason the key
     * is minted the way it is.
     */
    sealKey: async () => (await deviceIdentity()).seal ?? null,
    /**
     * A USERNAME AND A PASSWORD, AND NOTHING ELSE (v3, G1).
     *
     * `signIn` used to be the v1 enrolment flow, and the line called it when a
     * reader was not signed in — so the marketplace's own door could still be
     * answered by a key this browser minted under a bare handle. Both names
     * point at the account sheet now, and nothing on the site enrols a handle
     * any more; the v1 key survives only to carry an old handle across to a
     * v2 account (migrateWithOldKey) and to keep its cookie fresh meanwhile.
     */
    signIn: () => openSignIn('sign-in'),
    account: () => openSignIn('sign-in'),
    /**
     * A SIGNED-IN ACT ON AUTH.COOKREW.DEV (`passkey`, or `step-up` with its act), opened with this
     * browser's session and device key exactly as a sign-in is. Answers true
     * when the page is leaving for it, 'refused' when the registry said no (and
     * that was already said), and false when the registry has no such page
     * (404), so the caller keeps its own way.
     */
    throughAuthSite: (intent, extra) => signInThroughAuthSite(intent, extra),
    toast,
    doorKey
  }
})()
