import { describe, expect, it } from 'vitest'
import { makeLog, redact } from '../src/log'

describe('the log', () => {
  it('writes one JSON line of the allowed fields only', () => {
    const lines: string[] = []
    const log = makeLog((line) => lines.push(line), () => 0)
    log({ ev: 'request', user: 'ada', model: 'm', status: 200, ms: 12, credits: 5, ...({ apiKey: 'sk-secret', body: 'hello' } as object) })
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0])).toEqual({ t: '1970-01-01T00:00:00.000Z', ev: 'request', user: 'ada', model: 'm', status: 200, ms: 12, credits: 5 })
  })

  it('redacts anything shaped like a key, an access token or a pass, even in a note', () => {
    const pass = `${'a'.repeat(40)}.${'b'.repeat(60)}`
    expect(redact(`key sk-3l2pwAbCdEfGh token ot_Zx9AbCdEfGhIj pass ${pass}`)).toBe('key [redacted] token [redacted] pass [redacted]')
    const lines: string[] = []
    makeLog((line) => lines.push(line))({ ev: 'x', note: 'failed with sk-abcdefghij' })
    expect(lines[0]).not.toContain('sk-abcdefghij')
  })
})
