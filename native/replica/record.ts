// A real rrweb recording of a small page, for the prototype's fixture: the copy
// in the console is fed a snapshot rrweb itself made, not a hand-built one.
import { record } from '@repo/src/renderer/src/replica/rrweb.vendor'

const build = (): void => {
  document.body.innerHTML = `<div style="padding:24px;font:16px/1.4 -apple-system,system-ui,sans-serif;background:#fbf8f1;color:#1d1a16">
    <h1 style="font:600 28px/1.2 inherit;margin:0 0 12px">A native copy, over the canvas</h1>
    <p style="margin:0 0 16px">The renderer’s own replica code, drawn in a frame the console puts over the canvas, fed by the Mac’s socket.</p>
    <button id="tap" style="font:inherit;padding:8px 14px;border:1px solid #1d1a16;border-radius:8px;background:#fff">TAP ME</button>
  </div>`
}

const main = (): void => {
  build()
  const events: unknown[] = []
  record({ emit: (e) => events.push(e), inlineStylesheet: true, recordCanvas: false, sampling: {} })
  setTimeout(() => {
    ;(window as unknown as { __snapshot: unknown }).__snapshot = events
  }, 400)
}
main()
