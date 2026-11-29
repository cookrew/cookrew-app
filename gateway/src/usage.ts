import type { Tokens } from './prices'

/**
 * WHAT AN ANSWER SAYS IT USED, read as it passes (never kept, never logged):
 *
 *   OpenAI chat      usage { prompt_tokens, completion_tokens }  (a stream's last chunk, when asked for)
 *   OpenAI Responses usage { input_tokens, output_tokens }       (stream: response.completed → response.usage)
 *   Anthropic        usage { input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens }
 *                    (stream: message_start → message.usage, then message_delta → usage)
 *
 * Cached input is counted at the full input price: the ledger may count more
 * than was billed, never less. Across a stream's events each figure is the
 * largest seen (Anthropic's message_delta carries the running totals).
 */

const JSON_MAX_BYTES = 8 * 1024 * 1024
const LINE_MAX_BYTES = 1024 * 1024

const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0)
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const fromUsage = (usage: Record<string, unknown>): Tokens | null => {
  const hasInput = 'prompt_tokens' in usage || 'input_tokens' in usage
  const hasOutput = 'completion_tokens' in usage || 'output_tokens' in usage
  if (!hasInput && !hasOutput) return null
  const input = count(usage.prompt_tokens) + count(usage.input_tokens) + count(usage.cache_read_input_tokens) + count(usage.cache_creation_input_tokens)
  return { input, output: count(usage.completion_tokens) + count(usage.output_tokens) }
}

/** The usage an answer object (or one stream event) carries, or null. */
export function usageIn(value: unknown): Tokens | null {
  if (!isObject(value)) return null
  const places = [value.usage, isObject(value.message) ? value.message.usage : null, isObject(value.response) ? value.response.usage : null]
  return places.filter(isObject).map(fromUsage).find((tokens) => tokens !== null) ?? null
}

const larger = (a: Tokens | null, b: Tokens | null): Tokens | null =>
  a === null ? b : b === null ? a : { input: Math.max(a.input, b.input), output: Math.max(a.output, b.output) }

export interface UsageMeter {
  write(chunk: Buffer): void
  tokens(): Tokens | null
}

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export function createUsageMeter(contentType: string): UsageMeter {
  if (contentType.toLowerCase().startsWith('text/event-stream')) {
    let partial = ''
    let found: Tokens | null = null
    const line = (text: string): void => {
      if (!text.startsWith('data:') || !text.includes('"usage"')) return
      found = larger(found, usageIn(parsed(text.slice(5).trim())))
    }
    return {
      write: (chunk) => {
        const lines = (partial + chunk.toString('utf8')).split('\n')
        partial = lines.pop() ?? ''
        if (partial.length > LINE_MAX_BYTES) partial = ''
        lines.forEach((one) => line(one.replace(/\r$/, '')))
      },
      tokens: () => {
        line(partial)
        partial = ''
        return found
      }
    }
  }
  let chunks: readonly Buffer[] = []
  let size = 0
  return {
    write: (chunk) => {
      size += chunk.length
      chunks = size > JSON_MAX_BYTES ? [] : [...chunks, chunk]
    },
    tokens: () => (size > JSON_MAX_BYTES ? null : usageIn(parsed(Buffer.concat(chunks).toString('utf8'))))
  }
}
