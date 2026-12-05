/**
 * WHAT MUST NOT LEAVE THE MAC INSIDE A LAYOUT LIST: the secret and payment patterns the Mac's scrubber
 * (main/layout/layout-scrub.ts) and the page's watcher (main/layout/layout-watch.ts) share.
 *
 * A field is secret when its type is password, it is hidden, or any `autocomplete` token names a secret (a
 * one-time code, a password, a card). A payment field makes its whole document the picture (fail closed): the
 * value a card is echoed with (formatted, a 3-digit CVC) cannot be found by searching for values.
 *
 * PAYMENT WORDING IS NOT ENGLISH ONLY (review 2026-12-05): a field named only by its label or placeholder in
 * Chinese, Japanese or a European language sealed nothing before. The words below are what those forms call a
 * card number, an expiry date or a security code. Over-matching only costs the picture, which is safe.
 */

/** Any whitespace-separated token naming a secret field. */
export const SECRET_AUTOCOMPLETE = /(?:^|\s)(?:current-password|new-password|one-time-code|cc-[a-z-]+)(?=\s|$)/i

/** A `cc-*` autocomplete token, anywhere in the list: a payment field. */
export const PAYMENT_AUTOCOMPLETE = /(?:^|\s)cc-[a-z-]+(?=\s|$)/i

/** What a payment field calls itself in any language it is likely to be met in. */
export const PAYMENT_HINT = new RegExp(
  [
    // English
    'card.?num(ber)?|card.?no\\b|credit.?card|debit.?card|card.?exp|expiry|expiration|cvv2?|cvc2?|csc\\d?\\b|security.?code|card.?code|cc[._-]?(num|number|exp|csc|cvc|cvv|code)',
    // Chinese: card number, bank card, credit card, expiry date, security code, verification code
    '卡号|银行卡|信用卡|有效期|安全码|验证码|卡片号',
    // Japanese: card number, security code, expiry date, PIN
    'カード番号|セキュリティコード|有効期限|暗証番号',
    // Spanish, Portuguese, Italian, French, German, Dutch
    'n[úu]mero.{0,12}tarjeta|tarjeta.{0,12}cr[eé]dito|c[óo]digo.{0,12}segu(ridad|ran[çc]a)|caducidad|n[uú]mero.{0,12}cart[ãa]o|cart[ãa]o.{0,12}cr[eé]dito|numero.{0,12}carta|codice.{0,12}sicurezza|scadenza|num[ée]ro.{0,12}carte|code.{0,12}s[ée]curit[ée]|carte.{0,12}bancaire|kartennummer|kreditkarte|sicherheitscode|g[üu]ltigkeitsdatum|kaartnummer|vervaldatum'
  ].join('|'),
  'i'
)

/** Does a field's tag and attributes say it takes a card (a whole document becomes the picture when one does)? */
export function isPaymentField(tagName: string | undefined, attributes: Record<string, unknown> | undefined): boolean {
  const tag = (tagName ?? '').toLowerCase()
  if (tag !== 'input' && tag !== 'textarea' && tag !== 'select') return false
  const text = (name: string): string => (typeof attributes?.[name] === 'string' ? (attributes[name] as string) : '')
  if (PAYMENT_AUTOCOMPLETE.test(text('autocomplete'))) return true
  return PAYMENT_HINT.test(
    ['name', 'id', 'placeholder', 'aria-label', 'data-stripe', 'data-card', 'title'].map(text).join(' ')
  )
}
