// Types for cli/host/keys.mjs (the host's stdin reader), read by tests/acp-keys.test.ts.

export const PASTE_OPEN: string
export const PASTE_CLOSE: string
export const HOLD_MS: number

export type KeyEvent = { t: 'key'; key: string } | { t: 'seq'; seq: string } | { t: 'paste'; text: string }

export class KeyReader {
  pasting: boolean
  held: string
  feed(chunk: string): KeyEvent[]
  readonly holding: boolean
  flush(): KeyEvent[]
}

export function stripReplyRemnants(text: string): string
