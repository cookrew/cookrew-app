import { describe, expect, it } from 'vitest'
import { ownerDraftOf, sendPastOwnerDraft } from '../src/main/owner-draft'

describe('the owner’s draft in a shared input box', () => {
  it('reads a Claude prompt line and drops the footer', () => {
    const view = [
      'some transcript',
      '❯ half a sentence for the agent',
      '',
      '⏵⏵ bypass permissions on · esc to interrupt'
    ].join('\n')
    expect(ownerDraftOf(view)).toEqual({ text: 'half a sentence for the agent', lines: 1 })
  })

  it('reads a multi-line draft, and Codex and a shell prompt too', () => {
    expect(ownerDraftOf('› first line\n  second line\n\nContext left: 40%')).toEqual({ text: 'first line\n  second line', lines: 2 })
    expect(ownerDraftOf('➜ ~ echo hi\n')).toEqual({ text: '~ echo hi', lines: 1 })
  })

  it('is null with no prompt marker or an empty box', () => {
    expect(ownerDraftOf('just output\nno prompt')).toBeNull()
    expect(ownerDraftOf('❯   \n\n⏵⏵ bypass')).toBeNull()
  })

  it('clears once per line, sends, then pastes the draft back without Enter', async () => {
    const writes: string[] = []
    const session = { viewportText: () => '❯ one\n two\n\n', write: (d: string) => writes.push(d) }
    let cleared = 0
    const { result, draft } = await sendPastOwnerDraft(session, () => { cleared += 1 }, async () => 'id-1')
    expect(result).toBe('id-1')
    expect(draft?.text).toBe('one\n two')
    expect(writes.slice(0, 2)).toEqual(['\x15', '\x15'])
    expect(cleared).toBe(1)
    expect(writes.at(-1)).toBe('\x1b[200~one\n two\x1b[201~')
  })

  it('only sends when there is no draft', async () => {
    const writes: string[] = []
    const session = { viewportText: () => 'no prompt', write: (d: string) => writes.push(d) }
    const { result, draft } = await sendPastOwnerDraft(session, () => { throw new Error('cleared') }, async () => 7)
    expect(result).toBe(7)
    expect(draft).toBeNull()
    expect(writes).toEqual([])
  })
})
