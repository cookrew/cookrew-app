// Export the panels captured by TestSiteShoot, with responsive sizes for the site.
// usage: node scripts/site-film/panels.mjs <capture directory>
import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [capture] = process.argv.slice(2);
if (!capture) throw new Error('usage: node scripts/site-film/panels.mjs <capture directory>');
const site = fileURLToPath(new URL('../../registry/assets/site/', import.meta.url));
const sizesFile = fileURLToPath(new URL('../../registry/src/site-frame-sizes.ts', import.meta.url));

// Crops are in capture pixels. Preserve the app render around the desktop panels and trim the empty bottom of the shelf.
const panels = [
  { name: 'room-picker', from: 'workspaces', phone: { from: 'phone-workspaces', crop: '1170:1240:0:0' } },
  { name: 'new-room', from: 'docs-crew' },
  { name: 'board', phone: { crop: '1180:1270:1220:0' } },
  { name: 'routing', phone: { crop: '2160:1260:120:130' } },
  { name: 'artifacts', phone: { from: 'artifacts-phone' } },
  { name: 'browser-card', phone: { from: 'browser-card-phone' } },
  { name: 'phone-room-picker', from: 'phone-workspaces' },
  { name: 'phone-shelf', from: 'ops-cards', crop: '1170:900:0:0' }
];

function assetSize(file) {
  const dimensions = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  const [width, height] = dimensions.trim().split(',').map(Number);
  if (!width || !height) throw new Error(`no image dimensions for ${file}`);
  return { width, height };
}

function encode(input, output, filter) {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', input, '-vf', filter, '-frames:v', '1', '-q:v', '3', output], { stdio: 'inherit' });
}

function writePanel(panel, theme) {
  const name = `demo-${panel.name}${theme}`;
  const from = panel.from ?? panel.name;
  const input = resolve(capture, `demo-${from}${theme}.jpg`);
  const output = join(site, `${name}.jpg`);
  if (panel.crop) encode(input, output, `crop=${panel.crop}`);
  else copyFileSync(input, output);
  const size = assetSize(output);
  const twins = [1440, 800].filter((width) => width < size.width);
  for (const width of twins) encode(output, join(site, `${name}-${width}.jpg`), `scale=${width}:-2:flags=lanczos`);

  if (!panel.phone) return { ...size, twins };
  const phone = join(site, `${name}-phone.jpg`);
  const phoneInput = panel.phone.from ? resolve(capture, `demo-${panel.phone.from}${theme}.jpg`) : input;
  if (panel.phone.crop) encode(phoneInput, phone, `crop=${panel.phone.crop}`);
  else copyFileSync(phoneInput, phone);
  return { ...size, twins, phone: assetSize(phone) };
}

const source = readFileSync(sizesFile, 'utf8');
const start = source.indexOf('= {') + 2;
const table = JSON.parse(source.slice(start, source.lastIndexOf('}') + 1));
const obsolete = new Set(['artifacts', 'board', 'browser-card', 'canvas', 'docs-crew', 'ops-cards', 'phone-workspaces', 'routing', 'watch', 'workspaces']);
const retained = Object.fromEntries(Object.entries(table).filter(([file]) => !obsolete.has(file.replace(/^demo-|-night(?=\.)|\.(jpg|mp4)$/g, ''))));
const refreshed = Object.fromEntries(panels.flatMap((panel) => ['', '-night'].map((theme) => [`demo-${panel.name}${theme}.jpg`, writePanel(panel, theme)])));
writeFileSync(sizesFile, `${source.slice(0, start)}${JSON.stringify({ ...retained, ...refreshed }, null, 2)}\n`);
