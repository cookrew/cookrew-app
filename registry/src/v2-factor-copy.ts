/**
 * IDENTITY v2, PHASE 4 — THE SENTENCES OF THE LADDER.
 *
 * Beside v2-copy.ts rather than inside it, because phase 4 lands next to two
 * other phases in the same file tree and a shared list is a shared merge. The
 * rule is the same one v2-copy states: a refusal carries a sentence a person
 * can act on, and the sentence lives in one place so the sheet, the phone and
 * the desktop cannot drift into three versions of it.
 *
 * The wording follows the UI/UX note's copy table — "one more step", the D6
 * approval prompt, and the rescue codes' "each opens the account once".
 */

export type FactorError =
  | 'second_factor'
  | 'password_change_required'
  | 'bad_code'
  | 'bad_recovery'
  | 'passkey_refused'
  | 'not_offered'
  | 'no_factor'
  | 'password_required'
  | 'provider_required'
  | 'expired'
  | 'denied'
  | 'too_many_attempts'
  | 'no_approval'
  | 'bad_decision'
  | 'bad_match'
  | 'self_approval'
  | 'step_up'
  | 'totp_not_started'
  | 'totp_active'
  | 'passkey_limit'
  | 'passkey_known'
  | 'bad_name'
  /** Auth UX 2026-11-09: no session until the account has a passkey or an authenticator. */
  | 'second_step_setup'
  /** …and that is set up only from a device the account already knows. */
  | 'second_step_elsewhere'
  /** A set-up pending asked to finish before its factor and its codes. */
  | 'setup_unfinished'
  /** A passkey set up in this sign-in has not been used once yet. */
  | 'setup_unproved'
  /** "Remind me next time" after a second step was already added: finish instead. */
  | 'setup_started'
  /** A sensitive act more than five minutes after the last verification. */
  | 'step_up_fresh'
  /** The approving device typed the wrong number three times: this sign-in was stopped. */
  | 'match_failed'
  /** This device's key already belongs to another account. */
  | 'device_elsewhere'

const SENTENCES: Record<FactorError, string> = {
  second_factor: 'One more step. Prove it is you.',
  second_step_setup:
    'This account needs a second step before it can sign in: a passkey (Touch ID or Face ID) or an authenticator app. Finish signing in at auth.cookrew.dev to set one up, or update Cookrew.',
  second_step_elsewhere:
    'This account has no second step yet, and one can only be added from a device already signed in to it. Open auth.cookrew.dev/account there, add a passkey or an authenticator under Security, then sign in here.',
  setup_unfinished: 'Set up a passkey or an authenticator and save your recovery codes first.',
  setup_unproved: 'Use the passkey you just made once, to show it works here.',
  setup_started: 'A second step is already set up in this sign-in. Finish with it.',
  step_up_fresh: 'It has been more than five minutes since you last proved it is you. Prove it again to do this.',
  password_change_required:
    'Somebody said a sign-in was not them, so this password is locked out until you change it. Change it on a device you are still signed in on.',
  bad_code: 'Those six digits didn’t match. Check the code in your app and try again.',
  bad_recovery: 'That is not one of your recovery codes. Each one opens the account exactly once.',
  passkey_refused: 'That passkey did not answer for this account. Try another way in.',
  not_offered: 'This account cannot be opened that way. Choose one of the ways it offers.',
  no_factor: 'This account has no way to finish a sign-in on a new device. Use a recovery code on a device it already knows.',
  password_required: 'Type your password to take a factor off the account.',
  provider_required: 'This account has no password. Sign in with your provider again to do this.',
  expired: 'That sign-in took too long, so it was dropped. Start again with your password.',
  denied: 'That sign-in was denied on your other device. Nothing was attached.',
  device_elsewhere: 'This browser is already linked to another Cookrew account. Use a fresh key for it, or sign in as that account.',
  match_failed: 'The number was typed wrong three times on your other device, so this sign-in was stopped. Sign in again to send a new request.',
  too_many_attempts: 'Too many tries on this sign-in. Start again.',
  no_approval: 'There is no such request — it may already have been answered.',
  bad_decision: 'A request is approved, denied, or “not me”.',
  step_up: 'One more step. Prove it is you before this happens.',
  self_approval:
    'Approve this on your other device — this one is the device that asked.',
  bad_match:
    'That is not the number showing on the device signing in. Look at its screen and type the two digits.',
  totp_not_started: 'Ask for a secret first, then confirm it with a code from the app.',
  totp_active: 'This account already has an authenticator. Remove it before adding another.',
  passkey_limit: 'That is as many passkeys as one account holds. Remove one before adding another.',
  passkey_known: 'That passkey is already enrolled.',
  bad_name: 'Give the passkey a name you will recognise — up to 64 characters.'
}

export const factorError = (error: FactorError): { error: FactorError; message: string } => ({
  error,
  message: SENTENCES[error]
})

export const factorSentence = (error: FactorError): string => SENTENCES[error]
