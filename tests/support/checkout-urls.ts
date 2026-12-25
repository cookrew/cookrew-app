/**
 * Addresses a hostile door might hand back as "the Checkout page", and one
 * real one. Shared by every test of the rule and of the places that open it:
 * the list is tests/fixtures/checkout-urls.json, which the app's own test of
 * the page it opens reads too (native/app/import_gate_card_test.go).
 */
import cases from '../fixtures/checkout-urls.json'

export const HOSTILE: readonly unknown[] = [...(cases.hostile as readonly unknown[]), undefined]

export const GOOD: string = cases.good
