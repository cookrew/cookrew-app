// The card controls' pure parts as the oracle for app/name_edit.go,
// role_avatar.go, secret.go and card_menu.go: agent-name · cleanAgentName,
// zoom/name-edit.ts (planCommit, the reducer), RoleAvatar · roleGrid,
// shared/secret-slot.ts and card-affordances.ts. stdin: one case per line.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const entry = [
  "export { cleanAgentName } from './src/shared/agent-name.ts'",
  "export { planCommit, nameEditReducer, IDLE_EDIT } from './src/renderer/src/zoom/name-edit.ts'",
  "export { roleGrid } from './src/renderer/src/nodes/RoleAvatar.tsx'",
  "export * from './src/shared/secret-slot.ts'",
  "export { cardAffordances } from './src/renderer/src/card-affordances.ts'",
  "export { sealedWhen } from './src/renderer/src/nodes/SecretSlot.tsx'"
].join('; ')
const { outputFiles: [b] } = await build({ absWorkingDir: repo, stdin: { contents: entry, resolveDir: repo, loader: 'tsx' }, bundle: true, format: 'esm', platform: 'node', jsx: 'automatic', write: false, logLevel: 'error' })
const v = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
const n = (x) => (x === undefined ? null : x)
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const c = JSON.parse(line)
  const plan = v.planCommit(c.draft, c.current)
  let st = v.IDLE_EDIT
  const states = c.actions.map((a) => {
    st = v.nameEditReducer(st, a)
    return [st.editing, st.draft, st.saving, n(st.error), n(st.shown)]
  })
  const add = v.vaultAdd({ raw: c.raw, value: c.value, sealed: c.sealed, held: c.held })
  const can = v.cardAffordances(c.node, c.caps)
  const out = {
    clean: v.cleanAgentName(c.draft),
    plan: [plan.kind, plan.error ?? plan.name ?? ''],
    states,
    grid: v.roleGrid(c.draft),
    slug: v.secretNameFrom(c.raw) ?? '',
    slots: v.secretSlotsOf(c.body),
    words: v.withoutSlotLines(c.body),
    withWords: v.withWords(c.body, c.draft),
    withSlot: v.withSlotLine(c.body, c.slot),
    add: [add.name ?? '', add.ok, add.hint],
    can: [can.rename, can.role, can.fork, can.workdir, can.lane],
    when: v.sealedWhen(c.at, c.now)
  }
  process.stdout.write(JSON.stringify(out) + '\n')
}
