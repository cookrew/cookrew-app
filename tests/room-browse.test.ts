// A MEMBER'S ACTION ON A PAGE (main/room/room-browse.ts): what reaches Chrome is
// the live viewer's whitelisted input, never what the member sent, and an
// address outside the room is never opened.
import { describe, expect, it, vi } from 'vitest'
import { runMemberBrowse, type BrowsePage } from '../src/main/room/room-browse'

function page(): BrowsePage & { sent: [string, unknown][]; navigate: ReturnType<typeof vi.fn> } {
  const sent: [string, unknown][] = []
  return {
    viewport: { width: 1000, height: 800 },
    sent,
    dispatchInput: (method, params) => void sent.push([method, params]),
    navigate: vi.fn(async () => undefined)
  }
}

describe('runMemberBrowse', () => {
  it('a press on the picture lands at that point of the page', async () => {
    const p = page()
    expect(await runMemberBrowse(p, { kind: 'click', x: 0.5, y: 0.25 })).toBe('done')
    expect(p.sent.map(([method, params]) => [method, (params as { type: string; x: number; y: number }).type, (params as { x: number }).x, (params as { y: number }).y])).toEqual([
      ['Input.dispatchMouseEvent', 'mousePressed', 500, 200],
      ['Input.dispatchMouseEvent', 'mouseReleased', 500, 200]
    ])
  })

  it('typing goes in as text, a key as that key, a scroll as a wheel', async () => {
    const p = page()
    await runMemberBrowse(p, { kind: 'type', text: 'hello' })
    await runMemberBrowse(p, { kind: 'key', key: 'Enter' })
    await runMemberBrowse(p, { kind: 'scroll', dy: 300 })
    expect(p.sent.map(([method]) => method)).toEqual(['Input.insertText', 'Input.dispatchKeyEvent', 'Input.dispatchKeyEvent', 'Input.dispatchMouseEvent'])
    expect(p.sent[0][1]).toEqual({ text: 'hello' })
  })

  it('opens a plain public page, and never an address outside the room', async () => {
    const p = page()
    expect(await runMemberBrowse(p, { kind: 'navigate', url: 'https://example.com/a' })).toBe('done')
    for (const url of ['http://localhost:8643/', 'http://10.0.0.1/', 'file:///etc/passwd', 'chrome://settings']) {
      expect(await runMemberBrowse(p, { kind: 'navigate', url }), url).toBe('bad_address')
    }
    expect(p.navigate.mock.calls).toEqual([['https://example.com/a']])
  })
})
