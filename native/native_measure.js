// Where a browser card's web view lays out what its cursors sit on (native_pages_desktop.go ·
// measureScript, which puts `want` before this body; tests/native-measure.test.ts runs it in Chrome).
// A target is "line:<id>": the TODO board's row of that data-line, found by its id, never its label;
// or a data-use-label, which may come cut (ending in …). Each answer is the box and the point a
// cursor parked there stands at: the row's Who cell, else its left middle.
const out = {}
const place = (key, e) => {
  const r = e.getBoundingClientRect()
  const who = e.querySelector('.c-who')
  const w = who ? who.getBoundingClientRect() : null
  out[key] = w ? [r.x, r.y, r.width, r.height, w.x + Math.min(w.width, 10), w.y + w.height / 2] : [r.x, r.y, r.width, r.height, r.x + 10, r.y + r.height / 2]
}
const labels = []
for (const key of want) {
  if (key.startsWith('line:')) {
    const e = document.querySelector('[data-use-target][data-line="' + CSS.escape(key.slice(5)) + '"]')
    if (e) place(key, e)
  } else labels.push(key)
}
if (labels.length) {
  for (const e of document.querySelectorAll('[data-use-target]')) {
    const l = e.getAttribute('data-use-label') || ''
    for (const w of labels) {
      if (out[w]) continue
      const p = w.endsWith('…') ? w.slice(0, -1) : w
      if (l === w || (p !== w && l.startsWith(p))) place(w, e)
    }
  }
}
return { w: innerWidth, h: innerHeight, rects: out }
