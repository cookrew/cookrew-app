// "OPEN IN BROWSER" OVER A LIVE PAGE (nodes/OpenExternal.tsx, MobileBrowserFrame).
// The desktop hands the page to the system's default browser; the console, on a
// phone or a computer, opens it in a new tab. Either way the press must stay on
// the control: the frame under it captures a pointerdown to drive the page, and
// a captured press never clicks the control — nothing opened.
import { isValidElement, type ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { OpenExternalControl } from '../src/renderer/src/nodes/OpenExternal'
import { FRAME_CONTROLS, onFrameControl } from '../src/renderer/src/use/RemotePanel'

type Props = Record<string, unknown>
const control = (open: ((url: string) => Promise<void>) | undefined, url = 'https://example.com/a'): ReactElement<Props> => {
  const element = OpenExternalControl({ url, open })
  if (!isValidElement(element)) throw new Error('no control')
  return element as ReactElement<Props>
}
const fakeEvent = () => ({ stopPropagation: vi.fn(), preventDefault: vi.fn() })

/** A target whose closest() answers like the DOM for the given own tag. */
const targetOf = (tag: string) => ({
  closest: (selectors: string) => (selectors.split(',').map((s) => s.trim()).some((s) => s === tag || s.startsWith(`${tag}[`)) ? {} : null)
})

describe('open in browser: desktop vs console', () => {
  it('desktop (bridge): a button that hands the url to the system browser', () => {
    const open = vi.fn(() => Promise.resolve())
    const element = control(open)
    expect(element.type).toBe('button')
    ;(element.props.onClick as (e: unknown) => void)(fakeEvent())
    expect(open).toHaveBeenCalledWith('https://example.com/a')
  })

  it('console (no bridge, phone or computer): a real link to a new tab', () => {
    const element = control(undefined)
    expect(element.type).toBe('a')
    expect(element.props).toMatchObject({ href: 'https://example.com/a', target: '_blank', rel: 'noopener noreferrer' })
  })

  it('the console hides it for a page that is not on the web', () => {
    expect(OpenExternalControl({ url: 'file:///x.html', open: undefined })).toBeNull()
  })

  it('a press on it never goes on to the page under it, on either', () => {
    for (const element of [control(vi.fn(() => Promise.resolve())), control(undefined)]) {
      for (const handler of ['onPointerDown', 'onClick']) {
        const event = fakeEvent()
        ;(element.props[handler] as (e: unknown) => void)(event)
        expect(event.stopPropagation, `${String(element.type)} ${handler}`).toHaveBeenCalled()
      }
    }
  })

  it('the frame counts its link as a control, as it does a button', () => {
    expect(onFrameControl(targetOf('a') as unknown as EventTarget)).toBe(true)
    expect(onFrameControl(targetOf('button') as unknown as EventTarget)).toBe(true)
    expect(onFrameControl(targetOf('canvas') as unknown as EventTarget)).toBe(false)
    expect(onFrameControl(null)).toBe(false)
    expect(FRAME_CONTROLS).toContain('a[href]')
  })
})
