import { describe, expect, it } from 'vitest'
import { senderOf, signPrompt } from '../src/shared/ask-sender'

// An agent-to-agent prompt opens with its sender (herdr#2180's convention, made
// unforgettable by Cookrew delivering it): the receiver and every reader of the
// ledger know it was a peer's, not the owner's.
describe('ask sender line', () => {
  it('signs a prompt once, opening its first line', () => {
    const signed = signPrompt('Webview Dev', 'Is the passkey walk green?')
    expect(signed).toBe('[from: Webview Dev] Is the passkey walk green?')
    expect(signPrompt('Someone Else', signed)).toBe(signed)
  })

  it('reads the sender back and gives the prompt without it', () => {
    expect(senderOf('[from: Apps Games] Build the mic\nand the speaker')).toEqual({ from: 'Apps Games', text: 'Build the mic\nand the speaker' })
    expect(senderOf('[from: Apps Games]\nBuild the mic')).toEqual({ from: 'Apps Games', text: 'Build the mic' })
    expect(senderOf('Build the mic')).toEqual({ from: null, text: 'Build the mic' })
    expect(senderOf('see [from: x] later').from).toBeNull()
  })

  it('keeps a name to one line without a closing bracket', () => {
    expect(signPrompt('a]b\nc', 'go')).toBe('[from: a b c] go')
    expect(signPrompt('  ', 'go')).toBe('[from: agent] go')
  })
})
