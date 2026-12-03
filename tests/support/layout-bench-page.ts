/** The input bench page (a counter button, a text field, a pointer-driven slider that logs its events), for the layout stream suites. */
export const BENCH_PAGE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:0;font:16px sans-serif} button{display:block;margin:20px;width:200px;height:60px;font-size:20px}
#track{position:relative;margin:20px;width:300px;height:40px;background:#ddd;border-radius:20px;touch-action:none}
#handle{position:absolute;left:0;top:0;width:40px;height:40px;border-radius:20px;background:#36c;cursor:grab}
input{margin:20px;width:300px;height:36px;font-size:18px}</style>
<button id="b">count 0</button>
<input id="t" placeholder="type here">
<div id="track"><div id="handle"></div></div>
<p id="pos">pos 0</p>
<script>
  let n = 0; window.events = [];
  document.getElementById('b').addEventListener('click', (e) => { n++; e.target.textContent = 'count ' + n; });
  const h = document.getElementById('handle'), track = document.getElementById('track');
  let down = null;
  track.addEventListener('pointerdown', (e) => { down = e.clientX - h.offsetLeft; track.setPointerCapture(e.pointerId); events.push({ type: e.type, t: performance.now(), trusted: e.isTrusted, kind: e.pointerType }); });
  track.addEventListener('pointermove', (e) => { if (down === null) return; events.push({ type: e.type, t: performance.now(), trusted: e.isTrusted, kind: e.pointerType });
    const x = Math.max(0, Math.min(260, e.clientX - down)); h.style.left = x + 'px'; document.getElementById('pos').textContent = 'pos ' + Math.round(x); });
  track.addEventListener('pointerup', (e) => { down = null; events.push({ type: e.type, t: performance.now(), trusted: e.isTrusted, kind: e.pointerType }); });
</script>`
