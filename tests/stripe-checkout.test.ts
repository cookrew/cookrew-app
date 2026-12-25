import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { CHECKOUT_MAX_LIFE_SECONDS, CHECKOUT_TTL_SECONDS, isStripeCheckoutUrl } from '../src/shared/stripe-checkout'
import { GOOD, HOSTILE } from './support/checkout-urls'

/**
 * THE ONE PAGE A CARD PAYMENT MAY OPEN.
 *
 * The Checkout URL comes from the DOOR — the author's app, which the caller
 * has no reason to trust — and the app opens it where the person is: the
 * machine's own window, a phone and the console alike
 * (native/app/import_gate.go · openCardPage). The system launches whatever
 * handles the scheme it is given, so an unchecked URL is a door choosing what
 * runs on the buyer's machine. The rule is Stripe's hosted Checkout, over
 * https, and nothing that merely looks like it. This machine answers the
 * address and opens nothing itself: the rule is held where the address is
 * made (stripe-rail.ts), where it is passed on (served-pay-route.ts), and
 * where it is opened (the app's own test reads the same list of addresses,
 * tests/fixtures/checkout-urls.json).
 */

describe('isStripeCheckoutUrl', () => {
  it('accepts Stripe’s hosted Checkout over https, fragment and all', () => {
    expect(isStripeCheckoutUrl(GOOD)).toBe(true)
    expect(isStripeCheckoutUrl('https://checkout.stripe.com/c/pay/cs_live_x')).toBe(true)
    expect(isStripeCheckoutUrl('HTTPS://CHECKOUT.STRIPE.COM/c/pay/cs_test_1')).toBe(true)
  })

  it('refuses every other scheme, host, port and shape', () => {
    for (const url of HOSTILE) expect(isStripeCheckoutUrl(url), String(url)).toBe(false)
  })
})

describe('the session’s life is one number, shared', () => {
  it('a session can outlive one quote window but never two', () => {
    // stripe-rail sets expires_at to the end of the NEXT window, so a session
    // lives between one and two windows. Whoever waits on it waits two.
    expect(CHECKOUT_MAX_LIFE_SECONDS).toBe(2 * CHECKOUT_TTL_SECONDS)
  })
})

describe('the wiring, as source', () => {
  const src = (file: string): string => readFileSync(path.join(__dirname, '..', 'src', file), 'utf8')

  it('this machine opens no checkout page itself: the app does, where the person is', () => {
    // While the window asked a channel of its own, main opened the page for it. The channel
    // stayed registered after the window stopped asking it, and a test of that line stayed
    // green while the page of a payment started at the window was opened by nobody.
    const main = src('main/index.ts')
    expect(main).not.toMatch(/serve:checkout/)
    expect(main).not.toMatch(/openExternal\([^)]*checkout/i)
    const app = readFileSync(path.join(__dirname, '..', 'native', 'app', 'import_gate.go'), 'utf8')
    expect(app).toMatch(/page, stripes := stripeCheckoutPage\(r\.URL\)/)
    expect(app).toMatch(/externalOpener\(page\)/)
  })

  it('a change of person at this Mac drops the door transcripts that hold the last person’s Bearer', () => {
    const main = src('main/index.ts')
    // The same hook that clears the gate, and only when it WAS a change of person.
    expect(main).toMatch(/if \(serveGate\.accountChanged\(\)\) doorTranscripts\.clear\(\)/)
  })

  it('main keeps card payments in flight on disk, and asks about them at start', () => {
    const main = src('main/index.ts')
    expect(main).toContain('pending: new PendingCheckouts()')
    expect(main).toContain('serveGate.resumePending()')
  })

})
