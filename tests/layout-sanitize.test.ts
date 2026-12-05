// Payment wording in the languages a card form is written in (shared/layout-sanitize.ts).
import { describe, expect, it } from 'vitest'
import { isPaymentField, PAYMENT_HINT, SECRET_AUTOCOMPLETE } from '../src/shared/layout-sanitize'

const field = (attributes: Record<string, string>): boolean => isPaymentField('input', attributes)

describe('a payment field is found in its own words', () => {
  it('English, as before', () => {
    for (const name of ['cardnumber', 'card_number', 'credit-card', 'cc-exp', 'cvc', 'security code', 'expiry']) {
      expect(field({ name }), name).toBe(true)
    }
    expect(field({ placeholder: 'Card number' })).toBe(true)
    expect(field({ title: 'CVV2' })).toBe(true)
  })

  it('Chinese: card number, bank card, credit card, expiry, security code, verification code', () => {
    for (const label of ['卡号', '银行卡号', '信用卡', '有效期', '安全码', '短信验证码']) {
      expect(field({ placeholder: label }), label).toBe(true)
    }
  })

  it('Japanese', () => {
    for (const label of ['カード番号', 'セキュリティコード', '有効期限', '暗証番号']) {
      expect(field({ 'aria-label': label }), label).toBe(true)
    }
  })

  it('Spanish, Portuguese, Italian, French, German, Dutch', () => {
    for (const label of ['número de tarjeta', 'código de seguridad', 'número do cartão', 'código de segurança', 'numero carta', 'codice di sicurezza', 'numéro de carte', 'code de sécurité', 'Kartennummer', 'Sicherheitscode', 'kaartnummer']) {
      expect(field({ placeholder: label }), label).toBe(true)
    }
  })

  it('ordinary fields are not card fields', () => {
    for (const attributes of [{ name: 'email' }, { name: 'search' }, { placeholder: 'Your name' }, { type: 'checkbox' }]) {
      expect(field(attributes as unknown as Record<string, string>), JSON.stringify(attributes)).toBe(false)
    }
    expect(isPaymentField('div', { name: 'cardnumber' })).toBe(false)
  })

  it('a card autocomplete token seals; a password token is a secret but not a payment', () => {
    expect(field({ autocomplete: 'billing cc-number' })).toBe(true)
    expect(PAYMENT_HINT.test('billing cc-number')).toBe(true)
    expect(SECRET_AUTOCOMPLETE.test('section-a current-password')).toBe(true)
  })
})
