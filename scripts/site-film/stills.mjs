// The site's still pictures of the app (registry/src/site-frames.ts DEMO), cut from the film's takes.
// usage: node stills.mjs <takes dir> <cdpPort>
// A whole frame is the take's own file; a crop is cut by ffmpeg; the hero sets two frames side by side in plain frames
// (a page drawn by headless Chrome). Then the narrower twins, and the sizes in registry/src/site-frame-sizes.ts.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [takesArg, port] = process.argv.slice(2);
if (!takesArg || !port) throw new Error('usage: node stills.mjs <takes dir> <cdpPort>');
const takes = resolve(takesArg);
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const site = join(repo, 'registry/assets/site');
const sizesFile = join(repo, 'registry/src/site-frame-sizes.ts');

/** Each picture: the take, the second of the film, and (a crop) the window in the app's own points. */
const PICTURES = [
  { file: 'demo-agents.jpg', take: 'desk', t: 31, twins: [1440, 800] },
  { file: 'demo-devices.jpg', take: 'desk', t: 44, twins: [1440, 800] },
  { file: 'demo-hitl-desk.jpg', take: 'desk', t: 34.5, crop: [215, 430, 599, 254], twins: [800] },
  { file: 'demo-crew-phone.jpg', take: 'phone', t: 44, twins: [800] },
  { file: 'demo-hitl-phone.jpg', take: 'phone', t: 51.5, twins: [800] }
];
/** The hero: the desktop app and the phone app in plain frames, on the app's own paper. */
const HERO = { file: 'demo-hero-devices.jpg', desk: 34.5, phone: 51.5, width: 1400, height: 700, scale: 2, twins: [1440, 800], narrow: { width: 390, height: 800, scale: 3 } };
const PAPER = '#FBEEDD';
const BEZEL = '#2A261F';

const manifests = new Map();
function frameOf(take, t) {
  if (!manifests.has(take)) manifests.set(take, JSON.parse(readFileSync(join(takes, `${take}.json`), 'utf8')));
  const m = manifests.get(take);
  const at = Math.min(m.frames.length - 1, Math.max(0, Math.round((t - m.from) * 30)));
  const path = join(takes, `${take}-${String(m.frames[at]).padStart(5, '0')}.jpg`);
  if (!existsSync(path)) throw new Error(`stills: no frame for ${take} at ${t} s (${path})`);
  return { path, scale: m.scale, width: m.w * m.scale, height: m.h * m.scale };
}
const ffmpeg = (args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args], { stdio: ['ignore', 'inherit', 'inherit'] });
const sizeOf = (path) => {
  const [width, height] = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', path]).toString().trim().split(',').map(Number);
  return { width, height };
};
const twin = (file, width) => file.replace(/\.jpg$/, `-${width}.jpg`);
function writeTwins(file, twins) {
  for (const w of twins) ffmpeg(['-i', join(site, file), '-vf', `scale=${w}:-2:flags=lanczos`, '-q:v', '3', join(site, twin(file, w))]);
}

// ---- headless Chrome, for the hero ----
async function chrome() {
  const ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const ws = new WebSocket(ver.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let next = 1;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    const p = m.id && pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
  };
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
    const id = next++;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  return { send, close: () => ws.close() };
}

const dataUrl = (path) => `data:image/jpeg;base64,${readFileSync(path).toString('base64')}`;
function heroPage(narrow) {
  const desk = frameOf('desk', HERO.desk);
  const phone = frameOf('phone', HERO.phone);
  // Wide: the desktop beside the phone, as tall as each other. Narrow (a phone's own framing): one over the other.
  const style = narrow
    ? `.row{flex-direction:column;gap:22px}.desk{border-width:5px;border-radius:12px}.desk img{width:354px;border-radius:7px}.phone{border-width:6px;border-radius:26px}.phone img{width:226px;border-radius:20px}`
    : `.row{gap:56px}.desk{border-width:10px;border-radius:22px}.desk img{height:540px;border-radius:12px}.phone{border-width:9px;border-radius:36px}.phone img{height:590px;border-radius:27px}`;
  return `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:${PAPER}}
.row{height:100%;display:flex;align-items:center;justify-content:center}
.desk,.phone{border-style:solid;border-color:${BEZEL};background:${BEZEL};flex:none}
img{display:block;aspect-ratio:var(--a)}
${style}</style><div class="row"><div class="desk"><img style="--a:${desk.width}/${desk.height}" src="${dataUrl(desk.path)}"></div><div class="phone"><img style="--a:${phone.width}/${phone.height}" src="${dataUrl(phone.path)}"></div></div>`;
}

async function drawHero(file, shape, narrow) {
  const dir = mkdtempSync(join(tmpdir(), 'cookrew-stills-'));
  const page = join(dir, 'hero.html');
  const png = join(dir, 'hero.png');
  const cdp = await chrome();
  try {
    writeFileSync(page, heroPage(narrow));
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: shape.width, height: shape.height, deviceScaleFactor: shape.scale, mobile: false }, sessionId);
    await cdp.send('Page.navigate', { url: `file://${page}` }, sessionId);
    const drawn = `Promise.all([...document.images].map((i) => i.decode())).then(() => document.images.length)`;
    for (let i = 0; i < 40; i++) {
      const r = await cdp.send('Runtime.evaluate', { expression: drawn, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.result?.value === 2) break;
      await new Promise((res) => setTimeout(res, 250));
    }
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
    writeFileSync(png, Buffer.from(shot.data, 'base64'));
    await cdp.send('Target.closeTarget', { targetId });
    ffmpeg(['-i', png, '-q:v', '3', join(site, file)]);
  } finally {
    cdp.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---- the pictures ----
const sizes = {};
for (const pic of PICTURES) {
  const frame = frameOf(pic.take, pic.t);
  const out = join(site, pic.file);
  if (pic.crop) {
    const [x, y, w, h] = pic.crop.map((v) => v * frame.scale);
    ffmpeg(['-i', frame.path, '-vf', `crop=${w}:${h}:${x}:${y}`, '-q:v', '2', out]);
  } else {
    copyFileSync(frame.path, out);
  }
  writeTwins(pic.file, pic.twins);
  sizes[pic.file] = { ...sizeOf(out), twins: pic.twins };
}
await drawHero(HERO.file, HERO, false);
await drawHero(HERO.file.replace(/\.jpg$/, '-phone.jpg'), HERO.narrow, true);
writeTwins(HERO.file, HERO.twins);
sizes[HERO.file] = { ...sizeOf(join(site, HERO.file)), twins: HERO.twins, phone: sizeOf(join(site, HERO.file.replace(/\.jpg$/, '-phone.jpg'))) };

// ---- the sizes the pages are built with: these pictures' entries replaced, their night twins dropped ----
const source = readFileSync(sizesFile, 'utf8');
const open = source.indexOf('= {') + 2;
const table = JSON.parse(source.slice(open, source.lastIndexOf('}') + 1));
const kept = Object.fromEntries(Object.entries(table).filter(([name]) => !(name.replace(/-night\.jpg$/, '.jpg') in sizes)));
const nextTable = { ...kept, ...sizes };
writeFileSync(sizesFile, `${source.slice(0, open)}${JSON.stringify(nextTable, null, 2)}\n`);
for (const name of Object.keys(sizes)) process.stdout.write(`${name} ${sizes[name].width}×${sizes[name].height}\n`);
