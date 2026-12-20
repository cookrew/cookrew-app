/**
 * A NEW AGENT'S NAME, FROM ITS FIRST PROMPT (owner, 2026-11-01). herdr names
 * nothing itself (it only relays a program's own terminal title, and Claude
 * Code's is switched off on this machine), so the name is read off the words.
 *
 * Two readings, the way Claude Code's /rename titles a chat:
 *
 *   nameFromPrompt   at once, by rule: an English prompt by its subject, its
 *                    leading verb and filler dropped; a Chinese one by the
 *                    subject of its first clause, with the politeness, the
 *                    pointing and the how-to verb dropped (owner, 2026-12-15:
 *                    "修复一下手机端拖拽卡顿" is 手机端拖拽卡顿, not 修复一下手机).
 *                    A prompt with no Chinese subject left is named by its
 *                    other words ("只回复 PONG-B4" is Pong B4), else Sous.
 *   Sous             a moment later, by a model (main/agent-namer.ts): a
 *                    short noun phrase for what the task is about. Its answer
 *                    passes sanitizeAgentName or is dropped, and the stand-in
 *                    stays.
 *
 * The store makes either unique in the workspace.
 */

const MAX = 20
/** A Chinese name is a subject, 2 to 12 characters (owner, 2026-12-15). */
const HAN_MAX = 12
const HAN_MIN = 2
/** Worn when the prompt is only how to ask — "现在", "这个", "修一下". */
export const HAN_FALLBACK = 'Sous'

/** Whether this is the fallback, or the copy the store suffixed it into ("Sous (2)"). */
export function isFallbackAgentName(name: string): boolean {
  return name === HAN_FALLBACK || new RegExp(`^${HAN_FALLBACK} \\(\\d+\\)$`, 'u').test(name)
}

const STOP = new Set([
  'a', 'an', 'the', 'to', 'and', 'or', 'of', 'for', 'in', 'on', 'at', 'by', 'with', 'from', 'into', 'about',
  'please', 'pls', 'can', 'could', 'would', 'will', 'you', 'your', 'i', 'me', 'my', 'we', 'us', 'our', 'it', 'its',
  'this', 'that', 'these', 'those', 'is', 'are', 'was', 'be', 'do', 'does', 'why', 'what', 'how', 'when', 'where',
  'which', 'who', 'some', 'all', 'any', 'just', 'now', 'then', 'so', 'up', 'out', 'let', 'lets', 'help'
])

/** Leading verbs say what to do, not what it is about: dropped when a subject follows. */
const VERBS = new Set([
  'fix', 'add', 'make', 'write', 'build', 'update', 'check', 'look', 'find', 'run', 'create', 'implement',
  'refactor', 'investigate', 'debug', 'review', 'test', 'deploy', 'design', 'research', 'explain', 'improve',
  'clean', 'remove', 'delete', 'change', 'move', 'rename', 'set', 'get', 'show', 'read', 'draft', 'plan'
])

/**
 * What sits BEFORE the task: politeness, pointing, time and the question
 * frame. Dropped from the front, repeatedly ("帮我现在看一下…").
 */
const HAN_LEAD =
  /^(?:请你?|帮我|帮忙|麻烦你?|给我|我想|我要|咱们|我们|你(?:帮我|给我)?|可以|能不能|能否|然后|接着|先|现在|目前|当前|今天|刚刚|刚才|最近|这边|那里|这里|这两个|那两个|这个|那个|这些|那些|其实|就是|需要|只需|只要|只|仅)+/u

/** The question frame in front of a subject: 怎么/为什么. */
const HAN_QUESTION = /^(?:怎么|如何|为什么|为啥|是否|可不可以)+/u

/** How to do it, not what it is about: dropped when a subject follows. */
const HAN_VERBS =
  /^(?:修复一下|修复|修一下|修好|修|改一下|改好|改|优化一下|优化|处理一下|处理|解决一下|解决|调查一下|调查|调研一下|调研|研究一下|研究|排查一下|排查|检查一下|检查|查一下|查|看一下|看看|看下|看|设计一下|设计|整合一下|整合|合并一下|合并|发一个|发一下|发布|发|做一个|做一下|做个|做|搞一下|搞|弄一下|弄|调一下|调整|升级|更新|重构|拆分|迁移|实现一下|实现|添加|增加|加一下|加个|加|删掉|删除|移除|测试一下|测试|部署|整理一下|整理|清理|编写|写|画|翻译|确认一下|确认|支持|完成|做完|回复一下|回复|回答|让|把|将|给)+/u

/** Said after the task, not part of it. */
const HAN_TAIL =
  /(?:吧|呢|啊|呀|哦|嘛|哈|啦|了|的|一下|好吗|行吗|可以吗|好吧|谢谢|修好|做完|搞定|完成|处理掉)+$/u

/** A name of only these says nothing about what to do. */
const HAN_EMPTY = new Set([
  '今天', '现在', '目前', '当前', '这个', '那个', '这里', '那里', '东西',
  '一下', '我们', '咱们', '什么', '怎么', '如何', '为什么', '是否'
])

const title = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()

/** The task lives in the first clause; the rest is detail a title never carries. */
function hanClause(text: string): string {
  return text.split(/[，。！？；：、,.!?;:\n]+/u).map((s) => s.trim()).find((s) => /\p{Script=Han}/u.test(s)) ?? ''
}

function hanName(text: string): string {
  let clause = hanClause(text)
  if (!clause) return ''
  // Strip the front layer by layer: "帮我" → "现在" → "修一下".
  for (let i = 0; i < 6; i += 1) {
    const cut = clause.replace(HAN_LEAD, '').replace(HAN_QUESTION, '').replace(HAN_VERBS, '')
    if (cut === clause) break
    clause = cut
  }
  for (let i = 0; i < 6; i += 1) {
    const cut = clause.replace(HAN_TAIL, '')
    if (cut === clause) break
    clause = cut
  }
  // A title drops its connective 的: 登录页的跳转 → 登录页跳转.
  const han = (clause.match(/\p{Script=Han}+/gu) ?? [])
    .join('')
    .replace(/(?<=\p{Script=Han})的(?=\p{Script=Han})/gu, '')
    .replace(/^[的了着]+/u, '')
  if (Array.from(han).length < HAN_MIN || HAN_EMPTY.has(han)) return ''
  if (Array.from(han).length <= HAN_MAX) return han
  // Too long: prefer a conjunction's edge to a mid-word cut.
  const conjunct = han.search(/[和与及跟或]/u)
  const head = conjunct >= HAN_MIN ? han.slice(0, conjunct) : han
  return Array.from(head).slice(0, HAN_MAX).join('').replace(HAN_TAIL, '')
}

function wordName(text: string): string {
  const words = (text.match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => w.toLowerCase()).filter((w) => !STOP.has(w))
  const subject = words.length > 1 && VERBS.has(words[0]) ? words.slice(1) : words
  let name = ''
  for (const word of subject.slice(0, 2)) {
    const next = name ? `${name} ${title(word)}` : title(word)
    if (next.length > MAX) break
    name = next
  }
  return name || (subject[0] ? title(subject[0]).slice(0, MAX) : '')
}

export function nameFromPrompt(prompt: string): string {
  const text = prompt.replace(/^\s*@\S+\s*/u, '').trim()
  const first = text.match(/\p{L}/u)?.[0]
  if (!first) return 'Agent'
  // A Chinese prompt with no subject left may still name one in other words ("只回复 PONG-B4" → Pong B4).
  if (/\p{Script=Han}/u.test(first)) return hanName(text) || wordName(text.replace(/\p{Script=Han}+/gu, ' ')) || HAN_FALLBACK
  return wordName(text) || 'Agent'
}

/** The longest name a card wears, whoever chose it. */
export const AGENT_NAME_MAX = 40

/**
 * A name someone CHOSE (`cookrew rename`, `recruit "Name"`), made safe to wear:
 * one line, no control characters, single spaces, at most AGENT_NAME_MAX.
 * Empty means there was no name in it.
 */
export function cleanAgentName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const flat = raw.replace(/[\u0000-\u001f\u007f]+/gu, ' ').replace(/\s+/gu, ' ').trim()
  return Array.from(flat).slice(0, AGENT_NAME_MAX).join('').trim()
}

/**
 * What Sous is told. Examples beat rules on a 3b model: without them it
 * answered "PromptAgent", or a phrase that was not the task, for two of
 * five tasks; a 1.5b one turned every Chinese task into an English name
 * (measured, 2026-11-01).
 */
/** The examples Sous is shown; an answer that is one of them is an echo, not a name. */
const NAME_EXAMPLES: readonly (readonly [string, string])[] = [
  ['fix the 500 error on the billing webhook', 'Billing Webhook'],
  ['write e2e tests for the signup flow and run them', 'Signup E2E Tests'],
  ['帮我把设置页的深色模式做完', '设置页深色模式'],
  ['看看为什么手机上键盘会遮住输入框', '手机键盘遮挡']
]

export function buildNameSystem(): string {
  return [
    'You name a coding agent after the task it is given, the way a person titles a chat.',
    'The name is a short noun phrase for the SUBJECT of the task: 2 to 4 words, or 2 to 8 characters in Chinese.',
    'Write it in the same language as the task (a Chinese task gets a Chinese name).',
    'No verbs like fix/add/implement, no quotes, no punctuation, no explanation.',
    'Reply with the name only.',
    '',
    'Examples:',
    ...NAME_EXAMPLES.map(([task, name]) => `Task: ${task} -> ${name}`)
  ].join('\n')
}

/** Enough of the task to name it; the rest is detail a title never carries. */
const NAME_TASK_SNIP = 1200

export function buildNamePrompt(prompt: string): string {
  return `Task:\n${prompt.trim().slice(0, NAME_TASK_SNIP)}\n\nName:`
}

const THINK_RE = /<think>[\s\S]*?(?:<\/think>|$)/giu
const LABEL_RE = /^(?:name|agent name|title|名字|名称)\s*[:：]\s*/iu
const ARROW_RE = /^.*?(?:->|→)\s*/u
const WRAP_RE = /^["'“”‘’「」『』《》`*]+|["'“”‘’「」『』《》`*]+$/gu
const TRAILING_RE = /[\s.,;:!?。，；：！？、]+$/u
const HAN_RE = /\p{Script=Han}/u
const HAN_ALL_RE = /\p{Script=Han}/gu

/** A Chinese task is one written mostly in Han. */
const mostlyHan = (text: string): boolean => {
  const han = text.match(HAN_ALL_RE)?.length ?? 0
  const latin = text.match(/[A-Za-z]+/gu)?.length ?? 0
  return han > 0 && han >= latin
}

/**
 * Reduce Sous's answer to a name, or null when it is not one: empty, a
 * sentence, an echo of the examples, or a Chinese task named in English (the
 * small model's habit). A null keeps the stand-in, which is never worse than
 * a wrong name.
 */
export function sanitizeAgentName(raw: string, prompt: string): string | null {
  const line = raw
    .replace(THINK_RE, '')
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l !== '')
  if (!line) return null
  // "Task: … -> Name" is an example's shape: the name is what follows the
  // arrow, and a bare "Task: …" with none is the model reading the prompt back.
  const named = line.replace(LABEL_RE, '').replace(ARROW_RE, '')
  if (/^task\s*[:：]/iu.test(named)) return null
  const name = cleanAgentName(named.replace(TRAILING_RE, '').replace(WRAP_RE, '').replace(TRAILING_RE, ''))
  if (name === '' || !/[\p{L}\p{N}]/u.test(name)) return null
  if (Array.from(name).length > 32) return null
  if (HAN_RE.test(name) ? (name.match(HAN_ALL_RE)?.length ?? 0) > 12 : name.split(' ').length > 5) return null
  if (mostlyHan(prompt) && !HAN_RE.test(name)) return null
  if (NAME_EXAMPLES.some(([, example]) => example.toLowerCase() === name.toLowerCase())) return null
  return name
}
