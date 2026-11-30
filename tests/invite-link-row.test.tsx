import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { InviteLinkRow, InviteLinkRowView, copyLink, linkLine, type InviteLinkRowViewProps } from '../src/renderer/src/room-invite/InviteLinkRow'
import { timeUntil } from '../src/shared/room-invite-time'

/**
 * THE ROOM'S INVITE LINK ROW (room-invite/InviteLinkRow.tsx), the piece the
 * Share sheet mounts: "Create a link" while there is none; the link shortened
 * with COPY LINK, "expires in …", NEW LINK and REVOKE once there is one.
 * There is no DOM in these tests: the view is a pure function of its props,
 * so its tree is walked and its buttons pressed by their handlers.
 */

const TOKEN = '5d1fabcdefghijklmnopqrstuvwxyzABCDEFGHIJ7c'
const URL_ = `https://console.cookrew.dev/invite#${TOKEN}`
const NOW = 1_800_000_000_000
const HOUR = 3_600_000

const view = (over: Partial<InviteLinkRowViewProps> = {}): InviteLinkRowViewProps => ({
  url: URL_,
  expiresAt: NOW + 24 * HOUR - 1000,
  busy: false,
  now: NOW,
  copied: null,
  onCreate: vi.fn(),
  onRevoke: vi.fn(),
  onCopy: vi.fn(),
  ...over
})

const textOf = (node: ReactNode): string => {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children)
  return ''
}

/** Every button in a host-element tree, by its text. */
function buttons(node: ReactNode, out = new Map<string, ReactElement<{ onClick: () => void; disabled?: boolean }>>()): Map<string, ReactElement<{ onClick: () => void; disabled?: boolean }>> {
  if (Array.isArray(node)) node.forEach((one) => buttons(one, out))
  else if (isValidElement(node)) {
    if (node.type === 'button') out.set(textOf(node).trim(), node as ReactElement<{ onClick: () => void }>)
    buttons((node.props as { children?: ReactNode }).children, out)
  }
  return out
}

describe('how long a link has', () => {
  it('says hours from an hour on, rounded, so a fresh link says 24 h', () => {
    expect(timeUntil(NOW + 24 * HOUR - 1000, NOW)).toBe('24 h')
    expect(timeUntil(NOW + 21 * HOUR + 10 * 60_000, NOW)).toBe('21 h')
    expect(timeUntil(NOW + 90 * 60_000, NOW)).toBe('2 h')
    expect(timeUntil(NOW + 168 * HOUR, NOW)).toBe('7 days')
  })

  it('says minutes under an hour, and nothing once it is past', () => {
    expect(timeUntil(NOW + 45 * 60_000, NOW)).toBe('45 min')
    expect(timeUntil(NOW + 10_000, NOW)).toBe('1 min')
    expect(timeUntil(NOW, NOW)).toBeNull()
    expect(timeUntil(NOW - 1, NOW)).toBeNull()
  })
})

describe('the row with no link', () => {
  it('offers to create one, and that is all', () => {
    const props = view({ url: null, expiresAt: null })
    const html = renderToStaticMarkup(createElement(InviteLinkRowView, props))
    expect(html).toContain('Invite link')
    expect(html).toContain('CREATE A LINK')
    expect(html).not.toContain('COPY LINK')
    expect(html).not.toContain('REVOKE')
    const found = buttons(InviteLinkRowView(props))
    found.get('CREATE A LINK')?.props.onClick()
    expect(props.onCreate).toHaveBeenCalledTimes(1)
  })

  it('waits while a create is on its way', () => {
    expect(buttons(InviteLinkRowView(view({ url: null, expiresAt: null, busy: true }))).get('CREATE A LINK')?.props.disabled).toBe(true)
  })

  it('draws the same through the hooked row', () => {
    const html = renderToStaticMarkup(createElement(InviteLinkRow, { url: null, expiresAt: null, busy: false, onCreate: () => undefined, onRevoke: () => undefined }))
    expect(html).toContain('CREATE A LINK')
  })
})

describe('the row with a link', () => {
  it('shows it shortened in monospace, with how long it has', () => {
    const html = renderToStaticMarkup(createElement(InviteLinkRowView, view()))
    expect(html).toContain(`value="${URL_}"`)
    expect(html).toContain('cr-invite-link-url')
    expect(html).toContain('expires in 24 h')
  })

  it('COPY LINK, NEW LINK and REVOKE each reach their handler', () => {
    const props = view()
    const found = buttons(InviteLinkRowView(props))
    expect([...found.keys()]).toEqual(['COPY LINK', 'NEW LINK', 'REVOKE'])
    found.get('COPY LINK')?.props.onClick()
    found.get('NEW LINK')?.props.onClick()
    found.get('REVOKE')?.props.onClick()
    expect(props.onCopy).toHaveBeenCalledTimes(1)
    expect(props.onCreate).toHaveBeenCalledTimes(1)
    expect(props.onRevoke).toHaveBeenCalledTimes(1)
  })

  it('copies the WHOLE link, and says when the clipboard would not take it', async () => {
    const copy = vi.fn(async () => true)
    expect(await copyLink(URL_, copy)).toBe('yes')
    expect(copy).toHaveBeenCalledWith(URL_)
    expect(await copyLink(URL_, async () => false)).toBe('no')
    expect(await copyLink(URL_, async () => Promise.reject(new Error('denied')))).toBe('no')
    expect(renderToStaticMarkup(createElement(InviteLinkRowView, view({ copied: 'yes' })))).toContain('COPIED')
    const failed = renderToStaticMarkup(createElement(InviteLinkRowView, view({ copied: 'no' })))
    // Shown whole, so it can be copied by hand.
    expect(failed).toContain(`value="${URL_}"`)
    expect(failed).toContain('could not be copied')
  })

  it('an expired link offers a new one, and nothing to copy or revoke', () => {
    const props = view({ expiresAt: NOW - 1 })
    expect(linkLine(props.expiresAt, NOW, null)).toBe('This link has expired.')
    expect([...buttons(InviteLinkRowView(props)).keys()]).toEqual(['NEW LINK'])
  })

  it('the hooked row reads the clock it is given', () => {
    const html = renderToStaticMarkup(createElement(InviteLinkRow, { url: URL_, expiresAt: NOW + 3 * HOUR, busy: false, onCreate: () => undefined, onRevoke: () => undefined, now: () => NOW }))
    expect(html).toContain('expires in 3 h')
  })
})
