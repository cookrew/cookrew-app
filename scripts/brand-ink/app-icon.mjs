// Canonical app mark: resources/icon.png and resources/console-public/favicon.svg are
// the brand's own (scripts/brand-ink/cookrew-mark.mjs). Run on macOS with ffmpeg to regenerate
// the derived launcher icons. No manifest or installed identifier is changed.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../..', import.meta.url))
const original = join(root, 'resources', 'icon.png')
const web = join(root, 'resources', 'console-public')
const work = mkdtempSync(join(tmpdir(), 'cookrew-icons-'))
const iconset = join(work, 'AppIcon.iconset')
const run = (command, args) => execFileSync(command, args, { stdio: ['ignore', 'ignore', 'inherit'] })
const resize = (from, size, to) => run('sips', ['-z', String(size), String(size), from, '--out', to])

// Flatten the transparent tile corners on paper before a launcher applies its own mask.
function launcher(size, tile, to) {
  run('ffmpeg', ['-loglevel', 'error', '-y', '-i', original, '-f', 'lavfi', '-i', `color=c=0xfff9f1:s=${size}x${size}`,
    '-filter_complex', `[0:v]scale=${tile}:${tile},format=rgba[mark];[1:v][mark]overlay=(W-w)/2:(H-h)/2:format=rgb,format=rgb24`,
    '-frames:v', '1', '-update', '1', to])
}

try {
  mkdirSync(iconset)
  for (const size of [16, 32, 128, 256, 512]) {
    resize(original, size, join(iconset, `icon_${size}x${size}.png`))
    resize(original, size * 2, join(iconset, `icon_${size}x${size}@2x.png`))
  }
  run('iconutil', ['-c', 'icns', iconset, '-o', join(root, 'resources', 'icon.icns')])
  copyFileSync(original, join(root, 'native', 'resources', 'icon.png'))
  resize(original, 256, join(root, 'native', 'win', 'icon.png'))
  // The Windows tray's one-colour icons: from native/, `go run ./tools/brandicons`.
  launcher(180, 180, join(web, 'apple-touch-icon.png'))
  resize(original, 192, join(web, 'icon-192.png'))
  resize(original, 512, join(web, 'icon-512.png'))
  launcher(512, 410, join(web, 'icon-maskable-512.png'))
  launcher(1024, 840, join(root, 'watch', 'App', 'Assets.xcassets', 'AppIcon.appiconset', 'icon-1024.png'))
} finally {
  rmSync(work, { recursive: true, force: true })
}
