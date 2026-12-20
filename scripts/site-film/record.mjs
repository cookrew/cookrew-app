// Frame-exact recorder: headless Chrome over CDP, N tabs in parallel, each tab renders a contiguous block of frames.
// usage: node record.mjs <cdpPort> <pageUrl> <outDir> <frames: "0-1799" | "0-29,240-269"> [tabs=3]
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [port, pageUrl, outDir, spec, tabsArg] = process.argv.slice(2);
const TABS = Number(tabsArg || 3);
const FPS = 30;
mkdirSync(outDir, { recursive: true });

const frames = [];
for (const part of spec.split(',')) {
  const [a, b] = part.split('-').map(Number);
  for (let f = a; f <= (Number.isFinite(b) ? b : a); f++) frames.push(f);
}
const ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const ws = new WebSocket(ver.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let nextId = 1;
const pending = new Map();
const waiters = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id); pending.delete(m.id);
    m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
  } else if (m.method) {
    for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i].test(m)) { waiters[i].res(m); waiters.splice(i, 1); }
  }
};
const send = (method, params = {}, sessionId, ms = 30000) => new Promise((res, rej) => {
  const id = nextId++; pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error(`timeout: ${method}`)); } }, ms);
});
const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...a);
const T0 = Date.now();
const waitEvent = (test) => new Promise((res) => waiters.push({ test, res }));

async function openTab() {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', newWindow: true });
  log('created', targetId.slice(0, 8));
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false }, sessionId);
  await send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId).catch(() => {});
  const loaded = Promise.race([waitEvent((m) => m.method === 'Page.loadEventFired' && m.sessionId === sessionId), new Promise((r) => setTimeout(r, 15000))]);
  await send('Page.navigate', { url: pageUrl }, sessionId);
  await loaded;
  log('loaded', targetId.slice(0, 8));
  const r = await send('Runtime.evaluate', { expression: 'window.__ready()', awaitPromise: true, returnByValue: true }, sessionId);
  log('ready', targetId.slice(0, 8));
  if (r.exceptionDetails) throw new Error('ready failed: ' + JSON.stringify(r.exceptionDetails));
  return { targetId, sessionId };
}

const t0 = Date.now();
const tabs = [];
for (let i = 0; i < TABS; i++) tabs.push(await openTab());
console.log(`tabs ready in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

const per = Math.ceil(frames.length / TABS);
let done = 0;
await Promise.all(tabs.map(async ({ sessionId }, i) => {
  const mine = frames.slice(i * per, (i + 1) * per);
  for (const f of mine) {
    const t = f / FPS;
    const r = await send('Runtime.evaluate', { expression: `window.__seek(${t})`, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(`seek ${f}: ` + JSON.stringify(r.exceptionDetails));
    const shot = await send('Page.captureScreenshot', { format: 'jpeg', quality: 90, fromSurface: true }, sessionId);
    writeFileSync(join(outDir, `f${String(f).padStart(4, '0')}.jpg`), Buffer.from(shot.data, 'base64'));
    done++;
    if (done % 150 === 0) console.log(`${done}/${frames.length}  ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
}));
for (const { targetId } of tabs) await send('Target.closeTarget', { targetId }).catch(() => {});
ws.close();
console.log(`recorded ${frames.length} frames in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
