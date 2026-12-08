/* cookrew.dev/me — proving it is you before a sensitive act, for every kind of account.
 *
 * Changing or setting a password, adding or removing a way back in, taking a
 * device off, adding a machine, "not me" and deleting the account ask for a
 * proof once the sign-in is more than five minutes old. This is the one place
 * /me answers that ask:
 *
 *   AN ACCOUNT WITH A PASSWORD types it here, once, and the act goes on.
 *   AN ACCOUNT WITHOUT ONE is taken to auth.cookrew.dev for that one act — a
 *     passkey, else its provider, else an authenticator or recovery code — and
 *     brought back here, where the act it started finishes.
 *
 * WHAT CROSSES THE TRIP: the act and what it was about (a device id, the name
 * typed to confirm a deletion), in this tab's sessionStorage — never a
 * password. What comes back is the act in the query and a one-use proof id in
 * the fragment, scrubbed from the address bar as the page finishes loading,
 * before any act runs. The id is worth nothing without this browser's session: the registry spends it
 * only for the sitting that made the trip, for that act, once.
 */
;(() => {
  'use strict'
  const KEY = 'cr_stepup'
  /** A trip older than this is not finished on landing: the proof is good for five minutes anyway. */
  const TRIP_MS = 15 * 60 * 1000
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
  const TRIP_LINE = 'Cookrew opens auth.cookrew.dev to confirm it — with your passkey, your sign-in provider or a code — and brings you back here to finish.'

  const toast = (message, ms) => window.cookrewAccount?.toast?.(message, ms)
  const me = () => document.getElementById('me')
  /** Does this account have a password to type here? The page says; the registry decides. */
  const hasPassword = () => me()?.dataset.hasPassword === '1'
  /** The acts a landing may finish: the registry's own list (WEB_STEP_UP_ACTS), written into the page. */
  const acts = () => String(me()?.dataset.stepUpActs ?? '').split(' ').filter(Boolean)
  const handlers = new Map()

  /** Was this answer the registry asking for a proof, rather than refusing the act? */
  function asked(out) {
    const error = out && out.body && out.body.error
    if (out.status === 401 && error === 'step_up') return true
    return out.status === 403 && (error === 'step_up' || error === 'provider_required' || error === 'password_required')
  }

  const save = (record) => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(record))
      return true
    } catch {
      return false
    }
  }
  /** The trip this tab started, read once and forgotten. */
  const take = () => {
    try {
      const raw = sessionStorage.getItem(KEY)
      sessionStorage.removeItem(KEY)
      return raw ? JSON.parse(raw) : null
    } catch {
      return null
    }
  }

  /**
   * TO AUTH.COOKREW.DEV FOR ONE ACT. `resume` is what to finish on the way
   * back — its `kind` names a handler registered with `on`; nothing secret
   * goes in it. `quiet` skips the question when the page already asked it.
   */
  async function prove(act, resume, sentence, quiet) {
    // In the page, like the password: a native confirm() looked like a phishing box and app web views may not show one (QA 12-08).
    if (!quiet && (await askTrip(`${sentence || 'Prove it is you first.'} ${TRIP_LINE}`)) !== true) return false
    if (!save({ act, resume, at: Date.now() })) {
      toast('This browser will not keep the page’s place, so it cannot come back to finish. Allow site data for cookrew.dev, then try again.', 8000)
      return false
    }
    const through = window.cookrewAccount?.throughAuthSite
    const going = through ? await through('step-up', { act }) : false
    if (going === true) return true
    // Not leaving: nothing to finish on a landing. A refusal was already said.
    take()
    if (going !== 'refused') toast('Confirming that is not available here yet. Try again in a moment.', 6000)
    return false
  }

  /**
   * RUN AN ACT, PROVING IT WHEN ASKED. `send(proof)` makes the call with the
   * proof's fields ({}, {current}, or {stepUp}). Answers the last answer, or
   * null when the page is leaving for the proof. `quiet` when the act already
   * asked its own question, so nobody answers two dialogs in a row.
   */
  async function run({ act, send, resume, quiet }) {
    const out = await send({})
    if (!asked(out)) return out
    // The gate's own sentence names the act ("…before deleting this account").
    // The older refusals speak of a password or a provider, which the trip replaces.
    const sentence = out.status === 401 && out.body && out.body.message ? out.body.message : 'Prove it is you first.'
    if (hasPassword()) {
      // In the page, masked: a prompt() showed the password as plain text and froze the page (QA 12-08).
      // An account with a passkey or a code can use that instead, on auth.cookrew.dev.
      const ladder = out.status === 401
      // What the act does, said in the same dialog that asks for the proof: one step, not two.
      const answer = await askPassword(act === 'not-me' ? `This signs every other device out and locks the password until you change it. ${sentence}` : sentence, ladder)
      if (answer === 'other') return (await prove(act, resume, sentence, true)) ? null : out
      if (answer === null || answer === '') return out
      return send({ current: answer })
    }
    return (await prove(act, resume, sentence, quiet === true)) ? null : out
  }

  /**
   * THE PASSWORD, ASKED IN THE PAGE: a modal with a masked field (GitHub's sudo
   * mode). Answers the password, 'other' for "Use a passkey or code instead"
   * (only when the account has one), or null when cancelled.
   */
  function askPassword(sentence, other) {
    return new Promise((resolve) => {
      const box = document.createElement('dialog')
      // A browser without <dialog> (none current) keeps the old question.
      if (typeof box.showModal !== 'function') return resolve(prompt(`${sentence} Type your password to go on.`))
      box.className = 'totp-panel pw-ask'
      const say = document.createElement('p')
      say.className = 'meta'
      say.textContent = `${sentence} Type your password to go on.`
      const field = document.createElement('input')
      field.setAttribute('type', 'password')
      field.setAttribute('autocomplete', 'current-password')
      field.className = 'acct-code'
      field.setAttribute('aria-label', 'Your password')
      let answer = null
      const end = (value) => {
        answer = value
        box.close()
      }
      const row = document.createElement('p')
      row.className = 'row'
      const make = (label, cls, value) => {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = `btn sm${cls ? ` ${cls}` : ''}`
        b.textContent = label
        b.addEventListener('click', () => end(value === 'go' ? field.value : value))
        row.append(b)
      }
      make('Continue', 'primary', 'go')
      if (other) make('Use a passkey or code instead', '', 'other')
      make('Cancel', '', null)
      field.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return
        event.preventDefault()
        end(field.value)
      })
      box.append(say, field, row)
      document.body.append(box)
      // Escape closes it as a cancel.
      box.addEventListener('close', () => {
        box.remove()
        resolve(answer)
      })
      box.showModal()
      field.focus()
    })
  }

  /** The trip to auth.cookrew.dev, asked in the page: true to go, false to stay. */
  function askTrip(text) {
    return new Promise((resolve) => {
      const box = document.createElement('dialog')
      if (typeof box.showModal !== 'function') return resolve(confirm(text))
      box.className = 'totp-panel pw-ask'
      const say = document.createElement('p')
      say.className = 'meta'
      say.textContent = text
      const row = document.createElement('p')
      row.className = 'row'
      let go = false
      const make = (label, cls, value) => {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = `btn sm${cls ? ` ${cls}` : ''}`
        b.textContent = label
        b.addEventListener('click', () => {
          go = value
          box.close()
        })
        row.append(b)
        return b
      }
      const yes = make('Continue', 'primary', true)
      make('Cancel', '', false)
      box.append(say, row)
      document.body.append(box)
      box.addEventListener('close', () => {
        box.remove()
        resolve(go)
      })
      box.showModal()
      yes.focus()
    })
  }

  /** Would this act pass on the last five minutes alone? null when the registry cannot say. */
  async function fresh(act) {
    try {
      const res = await fetch(`/v2/me/step-up/${encodeURIComponent(act)}`, { credentials: 'same-origin' })
      if (res.status !== 200) return null
      const body = await res.json()
      return body && body.fresh === true
    } catch {
      return null
    }
  }

  const on = (kind, handler) => handlers.set(kind, handler)

  /** Back from auth.cookrew.dev: scrub the address, then finish what this tab started. */
  function landed() {
    const saved = take()
    const query = new URLSearchParams(location.search)
    const act = query.get('stepped')
    const hash = location.hash.startsWith('#stepup=') ? new URLSearchParams(location.hash.slice(1)) : null
    if (act === null && hash === null) return
    const id = hash ? hash.get('stepup') : null
    query.delete('stepped')
    const rest = query.toString()
    try {
      history.replaceState(null, '', `${location.pathname}${rest ? `?${rest}` : ''}`)
    } catch {
      // The proof is already out of the address and into this closure.
    }
    if (!acts().includes(act) || typeof id !== 'string' || !UUID.test(id)) return
    const resume = saved && saved.act === act && Date.now() - Number(saved.at) < TRIP_MS ? saved.resume : null
    const handler = resume && handlers.get(resume.kind)
    if (!handler) {
      toast('Confirmed. Do it again now — this lasts five minutes.', 6000)
      return
    }
    handler(resume, id)
  }

  // Every script on the page has registered its handlers by then: they are deferred.
  document.addEventListener('DOMContentLoaded', landed)

  window.cookrewStepUp = Object.freeze({ asked, run, prove, fresh, on, landed })
})()
