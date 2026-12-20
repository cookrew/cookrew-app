#!/usr/bin/env node
// Builds the film's page, once per language, beside what it plays:
//   node build.mjs <takesDir> <outDir>
// takesDir holds the app's own frames (FILM_SHOOT=<takesDir> go test ./app -run TestFilmShoot).
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..');
const [takesArg, outArg] = process.argv.slice(2);
if (!takesArg || !outArg) {
  process.stderr.write('usage: node build.mjs <takesDir> <outDir>\n');
  process.exit(2);
}
const takes = resolve(takesArg);
const out = resolve(outArg);
for (const name of ['desk.json', 'phone.json']) {
  if (!existsSync(join(takes, name))) {
    process.stderr.write(`no ${name} in ${takes}: shoot the takes first\n`);
    process.exit(1);
  }
}

const brand = (name) => readFileSync(join(repo, 'registry', 'assets', 'brand', name), 'utf8');
// One <g id="…">…</g> of a brand file, with its nested groups.
function group(svg, id) {
  const start = svg.indexOf(`<g id="${id}"`);
  if (start < 0) throw new Error(`no group ${id}`);
  let depth = 0;
  const re = /<g\b|<\/g>/g;
  re.lastIndex = start;
  for (let m = re.exec(svg); m; m = re.exec(svg)) {
    depth += m[0] === '</g>' ? -1 : 1;
    if (depth === 0) return svg.slice(start, m.index + 4);
  }
  throw new Error(`group ${id} never closes`);
}
const symbol = brand('symbol.svg');
const half = (id) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -20 493 423" aria-hidden="true">${group(symbol, id)}</svg>`;
const wordmark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 1054 180" aria-hidden="true">${group(brand('logo.svg'), 'cookrew')}</svg>`;
// The file's own size goes; the page sizes it.
const bare = (svg) => svg.replace(/<svg\b[^>]*>/, (tag) => tag.replace(/\s(width|height)="[^"]*"/g, ''));

const TITLES = {
  zh: ['zh-CN', 'Cookrew · 记下来，智能体接手（60 秒）'],
  en: ['en', 'Cookrew — Jot it down. Agents take it on. (60 s)'],
};
const src = readFileSync(join(here, 'film.src.html'), 'utf8');
mkdirSync(join(out, 'fonts'), { recursive: true });
mkdirSync(join(out, 'music'), { recursive: true });
for (const font of ['nunito.ttf', 'nunito-heavy.ttf', 'jetbrains-mono.ttf']) {
  copyFileSync(join(repo, 'native', 'app', 'fonts', font), join(out, 'fonts', font));
}
copyFileSync(join(here, 'music', 'bgm.m4a'), join(out, 'music', 'bgm.m4a'));
rmSync(join(out, 'takes'), { force: true, recursive: true });
symlinkSync(takes, join(out, 'takes'), 'dir');

for (const [lang, [code, title]] of Object.entries(TITLES)) {
  const page = src
    .replace('<html lang="zh-CN">', `<html lang="${code}">`)
    .replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`)
    .replace('<!--MARK_AGENT-->', half('agent'))
    .replace('<!--MARK_CAP-->', half('cap'))
    .replace('<!--WORDMARK-->', wordmark)
    .replace('<!--HORIZONTAL-->', bare(brand('horizontal.svg')))
    .replace('<!--LOGO-->', bare(brand('logo.svg')))
    .replace("'__LANG__'", `'${lang}'`);
  if (/<!--[A-Z_]+-->|__LANG__/.test(page)) throw new Error('a placeholder was left in the page');
  writeFileSync(join(out, `film-${lang}.html`), page);
  process.stdout.write(`${join(out, `film-${lang}.html`)}\n`);
}
