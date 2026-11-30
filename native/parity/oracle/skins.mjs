// Emit the current renderer's skin swatches for the MyGo views.
import { build } from 'esbuild'
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../../../', import.meta.url))
const target = new URL('../../app/swatches.json', import.meta.url)
const { outputFiles: [bundle] } = await build({
  absWorkingDir: repo,
  stdin: {
    resolveDir: repo,
    contents: `
      import { SKINS } from './src/shared/skins';
      import { skinSwatch } from './src/renderer/src/skins/skin-look';
      export default Object.fromEntries(SKINS.map(({ id, mode }) => [id, {
        light: skinSwatch(id, mode === 'dark'),
        dark: skinSwatch(id, mode !== 'light'),
      }]));`
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false
})
const { default: swatches } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`)
const json = JSON.stringify(swatches, null, 2) + '\n'
if (process.argv.includes('--write')) await writeFile(target, json)
else process.stdout.write(json)
