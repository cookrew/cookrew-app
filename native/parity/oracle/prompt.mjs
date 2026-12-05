// The global prompt's pure parts as the oracle for app/prompt_*.go (M09):
// who-keys.ts and item-user.ts (the who-picker), shared/wait-choice.ts,
// wait-answer.ts and WaitChoices.tsx (the menu over the box), send-plan.ts,
// prompt-words.ts, extras-pref.ts, SentToast.tsx, face-tip.ts,
// launch-pref.ts, NewAgentTune.tsx, shared/launch-tune.ts and
// new-agent-pick.ts (the new agent's tune), shared/speakable.ts and
// dictation.ts (voice), shared/attach.ts, draft-pictures.ts and
// clipboard-image.ts (attachments). stdin: one {fn, args} per line; stdout:
// its answer, in the Go side's conventions (null as -1, "" or -2 where Go has no null).
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const p = './src/renderer/src/prompt/'
const entry = [
  `export * from '${p}who-keys.ts'`,
  `export { latestUser, pickerRows, usersInView } from '${p}item-user.ts'`,
  "export { choiceKeys, keyChoice, staysOpen, hasWordsRow, choiceId, choiceSig } from './src/shared/wait-choice.ts'",
  "export { briefId } from './src/shared/wait-about.ts'",
  `export { answerView, keyAction } from '${p}wait-answer.ts'`,
  `export { keysWord, rowLabel, subWords, footWords } from '${p}WaitChoices.tsx'`,
  `export { sendPlan } from '${p}send-plan.ts'`,
  `export { promptPlaceholder, withItemRef } from '${p}prompt-words.ts'`,
  `export { artifactRefs, agentRefs, expandRefs, pendingName, suggestionsFor } from '${p}artifact-refs.ts'`,
  `export { mentionTarget } from '${p}prompt-target.ts'`,
  `export { toolsOpen } from '${p}extras-pref.ts'`,
  `export { sentLine } from '${p}SentToast.tsx'`,
  `export { tipPlace } from '${p}face-tip.ts'`,
  `export { withLaunchKnob, offeredPick } from '${p}launch-pref.ts'`,
  `export { newAgentLabel } from '${p}NewAgentTune.tsx'`,
  "export { launchTuneLabel, effortOffer, cleanLaunchTune, launchOffer } from './src/shared/launch-tune.ts'",
  "export { newAgentEffortLevels, newAgentRows, mergesGateway } from './src/shared/new-agent-pick.ts'",
  "export { speakableText, speechChunks, hasCjk } from './src/shared/speakable.ts'",
  `export { withHeard, earSays } from '${p}dictation.ts'`,
  "export { shellQuotePath } from './src/shared/attach.ts'",
  `export * from '${p}draft-pictures.ts'`,
  "export { imageAttachmentName } from './src/renderer/src/clipboard-image.ts'"
].join('; ')
const { outputFiles: [b] } = await build({
  absWorkingDir: repo, stdin: { contents: entry, resolveDir: repo, loader: 'tsx' }, bundle: true, format: 'esm', platform: 'node',
  jsx: 'automatic', write: false, logLevel: 'error', loader: { '.css': 'empty', '.png': 'empty', '.svg': 'empty' },
  define: { 'import.meta.env': '{}' }
})
globalThis.window ??= globalThis
globalThis.localStorage ??= { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }
const v = await import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
const offerOf = (o) => (o === null ? null : { harness: o.harness, model: o.model, effort: o.effort, ...(o.effortFor ? { effortFor: o.effortFor } : {}) })
const gateOf = (g) => (g === null ? null : { ids: g.ids, models: g.models, defaultModel: g.defaultModel || null })
const tuneOf = (t) => Object.fromEntries(Object.entries(t).filter(([, x]) => x))
const fns = {
  whoMatch: (name, q) => v.whoMatch(name, q) ?? -1,
  whoFilter: (names, q) => v.whoFilter(names, q, (x) => x),
  whoKeys: (waiting, recent, hs) => v.whoKeys({ waiting, recent }, hs),
  whoStart: (keys, cur) => v.whoStart(keys, cur || null) ?? '',
  whoStep: (keys, active, d) => v.whoStep(keys, active || null, d) ?? '',
  revealAt: (...a) => v.revealAt(...a),
  latestUser: (owners, rows) => v.latestUser(owners, rows) ?? '',
  pickerRows: (rows, current, first, query) => {
    const r = v.pickerRows(rows, { current: current || null, first, query })
    return [r.waiting.map((x) => x.id), r.recent.map((x) => x.id)]
  },
  usersInView: (dir, vv, full, item, artifacts) => v.usersInView({ dir, v: vv, full: full || null, item: item || null, artifacts }),
  choice: (c) => ({
    keys: c.options.map((_, i) => v.choiceKeys(c, i)),
    keyChoice: ['1', '2', '9', 'y', 'n', 'Y', 'x', ''].map((k) => v.keyChoice(c, k) ?? -1),
    stays: c.options.map((o) => v.staysOpen(o)),
    words: v.hasWordsRow(c),
    id: v.choiceId(c),
    sig: v.choiceSig(c),
    brief: v.briefId(c.about),
    labels: c.options.map((_, i) => v.rowLabel(c, i)),
    keysWord: v.keysWord(c),
    sub: v.subWords(c),
    actions: ['Escape', '1', '2', '3', 'y', 'n', 'q'].map((k) => v.keyAction({ choice: c, sent: null }, k))
  }),
  answerView: (live, answer, now) => {
    const view = v.answerView(live, answer, now)
    return view === null ? null : [view.choice.question, view.sent ?? -2, v.footWords(view)]
  },
  sendPlan: (text, to, full, mention) => v.sendPlan({ text, to: to ? { id: to } : null, fullAgentId: full || null, mention }),
  placeholder: (agent, stop, ws, item, asks, answers) => v.promptPlaceholder({ agent, stop, workspace: ws, item: item ? { name: item } : null, asks, answers }),
  toolsOpen: (pick, saved, waiting) => v.toolsOpen(pick, saved, waiting),
  sentLine: (w) => v.sentLine(w) ?? '',
  tipPlace: (face, tip, view) => v.tipPlace(face, tip, view),
  tune: (t, offer, gate, knob, value, command) => {
    const o = offerOf(offer)
    const g = gateOf(gate)
    const tune = tuneOf(t)
    const merged = v.mergesGateway(o, g)
    const picked = v.offeredPick(tune, o, g)
    return {
      knob: v.withLaunchKnob(tune, knob, value || null),
      label: v.launchTuneLabel(tune) ?? '',
      picked,
      clean: v.cleanLaunchTune(o, tune),
      merged,
      newLabel: merged ? v.newAgentLabel(picked, g) : '',
      levels: o ? (merged ? v.newAgentEffortLevels(o, tune.model, g) : v.effortOffer(o, tune.model)) : [],
      rows: merged ? v.newAgentRows(o, g).map((r) => [r.value, r.label, r.section]) : [],
      offer: v.launchOffer(command) !== null
    }
  },
  speak: (md) => {
    const text = v.speakableText(md)
    return { text, short: v.speakableText(md, 80), chunks: v.speechChunks(text), cjk: v.hasCjk(md) }
  },
  refs: (text, arts, agents, to, item) => {
    const refs = v.artifactRefs(text, arts)
    const mates = v.agentRefs(text, agents.filter((a) => a.id !== to))
    return {
      said: v.expandRefs(text, refs, mates),
      ids: refs.map((r) => [r.artifact.id, r.start, r.end]),
      withItem: v.withItemRef(text, arts.find((a) => a.id === item) ?? null, arts),
      mention: v.mentionTarget(text, agents)
    }
  },
  // The "@…" or "#…" being typed, and the names it could become (GlobalPrompt.tsx · the suggestion list).
  pending: (text, ats, hashes) => {
    const pend = v.pendingName(text, { '@': ats, '#': hashes })
    if (pend === null) return null
    const list = (pend.sigil === '@' ? ats : hashes).map((name, i) => ({ name, i }))
    return { sigil: pend.sigil, start: pend.start, query: pend.query, options: v.suggestionsFor(pend.query, list).map((o) => o.i) }
  },
  heard: (draft, heard, ear, phase) => [v.withHeard(draft, heard), v.earSays(ear || null, phase, heard) ?? ''],
  attach: (draft, paths, path, mime) => ({
    quoted: paths.map(v.shellQuotePath),
    tokens: v.pictureTokens(draft),
    shown: v.shownWords(draft),
    withShown: v.withShownWords(draft, path),
    attached: v.withAttached(draft, paths),
    pictures: v.withPictures(draft, paths),
    without: v.withoutPicture(draft, path),
    withoutLast: v.withoutLastPicture(draft),
    name: v.imageAttachmentName(mime, '42')
  })
}
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const c = JSON.parse(line)
  let out
  try {
    out = fns[c.fn](...c.args)
  } catch (e) {
    out = { threw: String(e) }
  }
  process.stdout.write(JSON.stringify(out === undefined ? null : out) + '\n')
}
