/**
 * The page script behind `cookrew browser fill` and `type`.
 *
 * A form field takes its value through the prototype's setter (a framework's
 * value tracker on the element itself would swallow a plain `el.value = x`:
 * the Solis login e-mail that emptied itself, 2026-11-04).
 *
 * A RICH-TEXT BOX (contenteditable: Telegram, Slack, Notion, every chat app)
 * has no value at all: assigning one changed nothing on screen, so `fill`
 * never cleared what was already written, and an agent that then put its
 * words in at the caret sent them after the owner's unsent draft (Telegram,
 * 2026-12-17). Here the box's contents are selected (fill) or the caret goes
 * to the end (type) and the words go in through insertText, the path a
 * keystroke or a paste takes, so the editor's own input handlers see them.
 * If the editor refuses that, its text is set directly.
 *
 * The result names what was already in the field, so the agent can tell it
 * replaced (fill) or followed (type) someone's words.
 */
export type TextEntryMode = 'fill' | 'type'

export function textEntryScript(mode: TextEntryMode, text: string): string {
  return `
    const words = ${JSON.stringify(text)}
    const replace = ${mode === 'fill'}
    const editor = el.isContentEditable
      ? el
      : (el.querySelector && el.querySelector('[contenteditable]:not([contenteditable="false"])')) || el
    const verb = replace ? 'Filled' : 'Typed'
    const said = (before) => {
      const had = before.replace(/\\u200b/g, '').trim().length
      if (had === 0) return verb
      return replace
        ? verb + ' (replaced ' + had + ' characters that were in the field)'
        : verb + ' (after ' + had + ' characters already in the field)'
    }
    if (editor.isContentEditable) {
      const before = editor.innerText || ''
      editor.focus()
      const range = document.createRange()
      range.selectNodeContents(editor)
      if (!replace) range.collapse(false)
      const sel = window.getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
      if (replace && before.length > 0) document.execCommand('delete', false)
      const inserted = words.length === 0 || document.execCommand('insertText', false, words)
      const now = (editor.innerText || '').replace(/\\u200b/g, '').replace(/\\n$/, '')
      const want = replace ? words : before.replace(/\\n$/, '') + words
      if (!inserted || now !== want) {
        editor.textContent = want
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: words }))
      }
      return said(before)
    }
    const before = String(el.value ?? '')
    const value = replace ? words : before + words
    el.focus()
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype
      : el instanceof HTMLInputElement ? HTMLInputElement.prototype : null
    const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : undefined
    if (setter) setter.call(el, value)
    else el.value = value
    el.dispatchEvent(new Event('input', { bubbles: true }))
    if (replace) el.dispatchEvent(new Event('change', { bubbles: true }))
    return said(el instanceof HTMLSelectElement ? '' : before)
  `
}
