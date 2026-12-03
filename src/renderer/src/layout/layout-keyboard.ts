/**
 * TYPING INTO A LAYOUT VIEW'S FIELD: the phone's own keyboard on a proxy.
 *
 * The copy is pixels; the field the person types in is on the Mac. So a tiny
 * transparent textarea takes the focus (the phone opens its keyboard) holding
 * one space: what is typed after the space goes to the Mac as `ltext`, a value
 * shorter than the space is a Backspace, Enter is a key. An input method's
 * composition (Chinese) goes once, at its commit. After each step the proxy is
 * one space again, so nothing typed stays on the phone.
 */
import type { LayoutUp } from '../../../shared/layout-wire'

const SPACE = ' '

export interface LayoutKeyboard {
  /** Open the phone's keyboard (a tap on a field, or the Mac saying one has the focus). */
  open(): void
  close(): void
  isOpen(): boolean
  dispose(): void
}

export interface KeyboardOptions {
  readonly host: HTMLElement
  readonly send: (msg: LayoutUp) => void
  readonly nextSeq: () => number
  /** Something was sent at the event's time (the run times type → drawn). */
  readonly onSent?: (seq: number, at: number) => void
}

export function createLayoutKeyboard(options: KeyboardOptions): LayoutKeyboard {
  const area = document.createElement('textarea')
  area.setAttribute('autocapitalize', 'off')
  area.setAttribute('autocomplete', 'off')
  area.setAttribute('autocorrect', 'off')
  area.setAttribute('spellcheck', 'false')
  area.setAttribute('aria-hidden', 'true')
  area.className = 'layout-keyboard'
  // 16 px: a phone does not zoom the page into a field this size.
  Object.assign(area.style, { position: 'absolute', left: '0', top: '0', width: '1px', height: '1px', opacity: '0', fontSize: '16px', border: '0', padding: '0', resize: 'none', pointerEvents: 'none' })
  options.host.appendChild(area)
  let composing = false

  const reset = (): void => {
    area.value = SPACE
    area.setSelectionRange(1, 1)
  }

  const flush = (at: number): void => {
    const value = area.value
    let seq = 0
    if (value.length < 1) {
      seq = options.nextSeq()
      options.send({ t: 'lkey', seq, key: 'Backspace' })
    } else if (value.length > 1) {
      const text = value.startsWith(SPACE) ? value.slice(1) : value
      if (text.length > 0) {
        seq = options.nextSeq()
        options.send({ t: 'ltext', seq, text: text.slice(0, 4096) })
      }
    }
    if (seq > 0) options.onSent?.(seq, at)
    reset()
  }

  const onStart = (): void => {
    composing = true
  }
  const onEnd = (event: CompositionEvent): void => {
    composing = false
    flush(event.timeStamp)
  }
  const onInput = (event: Event): void => {
    if (!composing) flush(event.timeStamp)
  }
  const onKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' || composing) return
    event.preventDefault()
    const seq = options.nextSeq()
    options.send({ t: 'lkey', seq, key: 'Enter' })
    options.onSent?.(seq, event.timeStamp)
  }
  area.addEventListener('compositionstart', onStart)
  area.addEventListener('compositionend', onEnd)
  area.addEventListener('input', onInput)
  area.addEventListener('keydown', onKey)

  return {
    open() {
      reset()
      area.focus({ preventScroll: true })
      area.setSelectionRange(1, 1)
    },
    close() {
      if (document.activeElement === area) area.blur()
    },
    isOpen: () => document.activeElement === area,
    dispose() {
      area.removeEventListener('compositionstart', onStart)
      area.removeEventListener('compositionend', onEnd)
      area.removeEventListener('input', onInput)
      area.removeEventListener('keydown', onKey)
      area.remove()
    }
  }
}
