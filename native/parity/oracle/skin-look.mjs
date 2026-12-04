// skins/skin-look.ts and shared/skins.ts as the oracle for app/skin_look.go,
// skin_texture.go, skin_looks*.go and skin_tokens.go. stdin: one case per line.
// The module's private helpers (hash, svgUrl, the textures) are reached by
// bundling its own source with an export line added; nothing is rewritten.
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const dir = repo + 'src/renderer/src/skins/'
const src = readFileSync(dir + 'skin-look.ts', 'utf8') +
  '\nexport { rgb, hex, luminance, hash, n1, vignette, glowAt, specks, stars, petalPath, petals, hills, fibres, crackle, curtains, halftone, facets, layered }\n' +
  "export { SKINS, skinInfo, isSkinId } from '../../../shared/skins'\n"
const { outputFiles: [b] } = await build({ absWorkingDir: repo, stdin: { contents: src, resolveDir: dir, loader: 'ts' }, bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error', external: ['@xterm/xterm'] })
const v = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
const layer = (l) => [l.image, l.size ?? '', l.position ?? '', l.repeat ?? '']
const ofPal = (p) => ({ dark: p.Dark, paper: p.Paper, paper2: p.Paper2, card: p.Card, sheet: p.Sheet, ink: p.Ink, ink2: p.Ink2, mute: p.Mute, faint: p.Faint, signal: p.Signal, good: p.Good, warn: p.Warn, blue: p.Blue, ai: p.AI, media: p.Media, dev: p.Dev })
const out = (c) => {
  switch (c.op) {
    case 'colour':
      return [v.mix(c.a, c.b, c.t), v.alpha(c.a, c.t), v.contrast(c.a, c.b), v.legible(c.a, c.b, c.min), v.onFill(c.a, ofPal(c.pal))]
    case 'hash':
      return [v.hash(c.i), v.n1(c.x)]
    case 'svg':
      return v.svgUrl(c.w, c.h, c.body, c.aspect || undefined)
    case 'tex': {
      const a = c.args
      const l = {
        vignette: () => v.vignette(a[0], a[1]),
        glowAt: () => v.glowAt(a[0], a[1], a[2], a[3], a[4]),
        specks: () => v.specks(a[0], a[1], a[2], a[3]),
        stars: () => v.stars(a[0], a[1], a[2], a[3]),
        petals: () => v.petals(a[0]),
        hills: () => v.hills(a[0], a[1]),
        fibres: () => v.fibres(a[0]),
        crackle: () => v.crackle(a[0]),
        curtains: () => v.curtains(a[0]),
        halftone: () => v.halftone(a[0], a[1], a[2]),
        facets: () => v.facets(),
        petalPath: () => ({ image: v.petalPath(a[0], a[1], a[2], a[3]) })
      }[c.fn]()
      return layer(l)
    }
    case 'skin': {
      const info = v.skinInfo(c.id)
      // Only a skin has a swatch: the renderer never asks for another's (it would throw).
      const sw = v.isSkinId(c.id) ? v.skinSwatch(c.id, c.night) : null
      const drawn = v.isDrawnSkin(c.id)
      const p = drawn ? v.paletteOf(c.id, c.night) : null
      const tex = drawn ? v.LOOKS[c.id].texture(p) : []
      const look = drawn ? v.LOOKS[c.id] : null
      return {
        info: [info.id, info.name, info.zh, info.note, info.mode, info.accent, v.isSkinId(c.id)],
        swatch: sw && [sw.paper, sw.card, sw.ink, sw.muted, sw.accent, sw.onAccent, sw.display],
        pal: p,
        look: look ? [look.display, look.body ?? '', look.glow ?? '', look.glass ? `${look.glass.tint} ${look.glass.blur} ${look.glass.radius}` : ''] : null,
        tokens: p ? Object.entries(v.sumiTokens(p, info.accent)) : null,
        texture: tex.map(layer),
        bare: drawn ? Object.values(v.layered(tex, false)) : null,
        grain: drawn ? Object.values(v.layered(tex, true)) : null
      }
    }
    case 'catalog':
      return v.SKINS.map((s) => [s.id, s.name, s.zh, s.note, s.mode, s.accent])
  }
  throw new Error('unknown op ' + c.op)
}
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  process.stdout.write(JSON.stringify(out(JSON.parse(line))) + '\n')
}
