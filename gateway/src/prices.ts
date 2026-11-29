/**
 * WHAT A TOKEN COSTS, in upstream credits (1 CNY = 1,000,000 credits).
 *
 * DeepSeek-V4.1-Flash-HS, read from https://51kik.com/v1/models on
 * 2026-11-29: `pricing.prompt` "1" and `pricing.completion` "4" (list; the
 * same as prompt_fiat 0.000001 CNY and completion_fiat 0.000004 CNY a token),
 * `discounted_prompt` "0.56" and `discounted_completion` "2.24" (discount
 * 0.56). Which of the two the account is charged is not shown, so the higher
 * list price is used: the ledger may count a little more than the upstream
 * bills, never less.
 */

export interface Price {
  readonly input: number
  readonly output: number
}

export type Prices = Readonly<Record<string, Price>>

export const DEFAULT_PRICES: Prices = { 'DeepSeek-V4.1-Flash-HS': { input: 1, output: 4 } }

const NUMBER = /^\d+(?:\.\d+)?$/

/** `<model>=<input>:<output>,…`, or null when it is not that. */
export function parsePrices(text: string): Prices | null {
  const entries = text.split(',').map((one) => one.trim()).filter((one) => one !== '')
  if (entries.length === 0) return null
  const parsed = entries.map((entry) => {
    const match = /^([^=\s]+)=([^:\s]+):([^:\s]+)$/.exec(entry)
    if (match === null || !NUMBER.test(match[2]) || !NUMBER.test(match[3])) return null
    return [match[1], { input: Number(match[2]), output: Number(match[3]) }] as const
  })
  return parsed.every((one) => one !== null) ? Object.fromEntries(parsed as (readonly [string, Price])[]) : null
}

export interface Tokens {
  readonly input: number
  readonly output: number
}

/** Credits for these tokens at this price, rounded up. */
export const creditsFor = (tokens: Tokens, price: Price): number => Math.ceil(tokens.input * price.input + tokens.output * price.output)
