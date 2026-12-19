// HOW THE HOST READS ITS STDIN (cli/cookrew-acp.mjs): keys, pastes, and the
// terminal's answers to queries, which ride the same stream as keystrokes.
//
// 2026-12-19 21:25, the Alma card "远程桌面对标": a prompt reached Alma as
// "[?1016;2$y[?62;1;6同样地用h.264…". The herdr client asks the card's
// terminal on attach (src/client/terminal_setup.rs: DECRQM `ESC[?1016$p` for
// SGR-pixel mouse, then DA1), and the answers — DECRPM `ESC[?1016;2$y` and
// DA `ESC[?62;1;6…c` — arrived on the host's stdin. The old reader knew only
// `ESC [ digits;… letter`: the `?` and `$` failed it, so the ESC went by as a
// lone Esc key and the rest was typed into the prompt. A reply split across
// reads (ESC at the end of one, the rest in the next) failed it the same way.
//
// So every whole escape sequence (CSI of any shape, SS3, OSC, DCS/APC/PM/SOS)
// is one event the host may act on or drop, never letters; and a sequence cut
// at the end of a read is held for the next one. Held bytes that never finish
// are a lone Esc key when they are only ESC, else dropped (no hand types
// `ESC[?62` inside a few milliseconds).

export const PASTE_OPEN = '\x1b[200~'
export const PASTE_CLOSE = '\x1b[201~'

/** How long bytes cut mid-sequence wait for the rest before they are given up. */
export const HOLD_MS = 40

/** A whole CSI (params, intermediates, final), SS3, or ESC-introduced string. */
const WHOLE_RE = /^\x1b(?:\[[0-?]*[ -/]*[@-~]|O[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[P_^X][^\x07\x1b]*(?:\x07|\x1b\\))/
/** The start of one of those, cut at the end of the read. */
const PARTIAL_RE = /^\x1b(?:\[[0-?]*[ -/]*|O|\][^\x07\x1b]*\x1b?|[P_^X][^\x07\x1b]*\x1b?)?$/

/** The longest proper prefix of a paste marker that `data` ends with. */
function markerTail(data) {
  for (let len = Math.min(5, data.length); len >= 1; len -= 1) {
    const tail = data.slice(data.length - len)
    if (PASTE_OPEN.startsWith(tail) || PASTE_CLOSE.startsWith(tail)) return len
  }
  return 0
}

/**
 * Reads stdin chunks into events:
 *   { t: 'key', key }   one typed character (a lone ESC is the Esc key)
 *   { t: 'seq', seq }   a whole escape sequence (arrows; replies the host drops)
 *   { t: 'paste', text } bracketed-paste text, CR/LF as '\n'
 */
export class KeyReader {
  constructor() {
    this.pasting = false
    this.held = ''
  }

  /** The events in this chunk; a cut sequence stays held (see `flush`). */
  feed(chunk) {
    const data = this.held + chunk
    this.held = ''
    const events = []
    let at = 0
    while (at < data.length) {
      if (this.pasting) {
        const end = data.indexOf(PASTE_CLOSE, at)
        if (end < 0) {
          const hold = markerTail(data.slice(at))
          const text = data.slice(at, data.length - hold)
          if (text) events.push({ t: 'paste', text: text.replace(/\r\n?/g, '\n') })
          this.held = data.slice(data.length - hold)
          return events
        }
        if (end > at) events.push({ t: 'paste', text: data.slice(at, end).replace(/\r\n?/g, '\n') })
        this.pasting = false
        at = end + PASTE_CLOSE.length
        continue
      }
      if (data[at] !== '\x1b') {
        events.push({ t: 'key', key: data[at] })
        at += 1
        continue
      }
      const rest = data.slice(at)
      if (rest.startsWith(PASTE_OPEN)) { this.pasting = true; at += PASTE_OPEN.length; continue }
      const whole = WHOLE_RE.exec(rest)
      if (whole) {
        events.push({ t: 'seq', seq: whole[0] })
        at += whole[0].length
        continue
      }
      if (PARTIAL_RE.test(rest)) {
        this.held = rest
        return events
      }
      // ESC then something no sequence starts with (Alt+key): the Esc key, then the key.
      events.push({ t: 'key', key: '\x1b' })
      at += 1
    }
    return events
  }

  /** Bytes still held: true when `flush` has something to give up. */
  get holding() {
    return this.held !== ''
  }

  /** The hold ran out: inside a paste the bytes were pasted text; else a lone ESC is the Esc key and a cut sequence is dropped. */
  flush() {
    const held = this.held
    this.held = ''
    if (!held) return []
    if (this.pasting) return [{ t: 'paste', text: held }]
    if (held === '\x1b') return [{ t: 'key', key: '\x1b' }]
    return []
  }
}

/**
 * A query answer whose ESC was lost before it reached this host (another
 * reader on the way took it as Esc), left at the head of a prompt:
 * `[?1016;2$y`, `[?62;1;6c`, or one cut before its final, `[?62;1;6`. Only
 * the private-marker shapes, only at the very start, so a prompt that opens
 * with a markdown link or `[1]` is untouched.
 */
const REMNANT_RE = /^(?:\[[?>]\d+(?:;\d+)*(?:\$y|c)|\[\?\d+(?:;\d+)+)+/

export function stripReplyRemnants(text) {
  return text.replace(REMNANT_RE, '')
}
