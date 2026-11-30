// node native/parity/oracle/avatars.mjs  → native/app/avatars.json
// Needs scripts/site-demo/serve.mjs (:5397) and the shoot Chrome (:9334).
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tab, sleep } from '../../../scripts/site-demo/cdp.mjs'

const page = fileURLToPath(new URL('./avatars-page.tsx', import.meta.url))
const target = fileURLToPath(new URL('../../app/avatars.json', import.meta.url))
const t = await tab()
await t.size(1180, 760, { mobile: false, dsf: 1, scheme: 'light' })
await t.go('http://127.0.0.1:5397/')
await sleep(8000)
await t.value(`(() => { const b = document.querySelector('button[aria-label="workspaces"]'); b && b.click() })()`)
await sleep(2500)
const json = await t.value(`import('/@fs${page}').then((m) => m.drawAll()).then((all) => JSON.stringify(all))`)
if (typeof json !== 'string') throw new Error('no avatars: ' + JSON.stringify(json))
const avatars = JSON.parse(json)
writeFileSync(target, JSON.stringify(avatars, null, 1) + '\n')
console.log(Object.keys(avatars.svg).length, 'avatars,', Object.keys(avatars.overlay).length, 'with a bitmap logo →', target)
await t.close()
process.exit(0)
