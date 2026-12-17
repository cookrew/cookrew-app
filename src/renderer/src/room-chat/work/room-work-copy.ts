import type { TaskState } from './room-work-model'

/**
 * WHAT THE ROOM'S WORK SAYS, in the page's language: Chinese where the page or
 * the system speaks it, English otherwise. One table per language, the same keys.
 */

const en = {
  artifacts: 'Artifacts',
  agents: 'Agents',
  waiting: 'Needs you',
  waitingOthers: 'Waiting',
  composer: 'Got an idea? Jot it down',
  composerSend: 'Record',
  draftScope: 'Draft: only you see it',
  sharedScope: (room: string): string => `Shared in ${room}`,
  replyTo: (who: string): string => `Replying to @${who}`,
  cancelReply: 'Cancel reply',
  reply: 'Reply',
  thought: 'Thought',
  handoff: 'Hand to Agent',
  handoffSelected: (n: number): string => `Hand ${n} to Agent`,
  select: 'Select',
  selected: 'Selected',
  clearSelection: 'Clear',
  previewTitle: 'Hand to an Agent',
  quotes: 'Quoted, as said',
  removeQuote: 'Remove quote',
  instruction: 'What to make',
  instructionHint: 'One line on what you want',
  agent: 'Agent',
  expected: 'Expected result',
  expectedDefault: 'A Markdown draft',
  scope: (room: string, n: number): string => `Visible to the ${n} people in ${room}`,
  start: 'Start',
  starting: 'Submitting…',
  handedTo: (agent: string): string => `Handed to ${agent}`,
  cancel: 'Cancel',
  close: 'Close',
  back: 'Back',
  noArtifacts: 'Pick a few thoughts and hand them to an Agent to try.',
  noAgents: 'No Agent works in this room yet.',
  noWaiting: 'Nothing waits for a decision.',
  idle: 'Idle',
  state: {
    queued: 'Queued',
    running: 'In progress',
    waiting_input: 'Needs you',
    waiting_review: 'Ready for review',
    done: 'Done',
    failed: 'Failed',
    cancelled: 'Cancelled'
  } satisfies Record<TaskState, string>,
  asks: (agent: string): string => `${agent} asks`,
  decides: (who: string): string => `@${who} decides`,
  next: {
    waiting_input: 'Your answer goes back to the Agent, and it carries on.',
    waiting_review: 'Accept keeps this version; Revise makes a new one; Not now stops the task.'
  },
  answer: 'Answer',
  answerHint: 'Or type an answer',
  accept: 'Accept',
  revise: 'Request changes',
  reviseHint: 'What should change?',
  continueRevise: 'Keep revising',
  stop: 'Not now',
  stopTask: 'Stop',
  retry: 'Retry',
  openArtifact: 'Open artifact',
  source: 'Source',
  sources: (n: number): string => `${n} source thoughts`,
  toTask: 'Task',
  version: (n: number): string => `v${n}`,
  compare: 'Compare',
  compareWith: 'Compare with',
  by: (agent: string): string => `made by ${agent}`,
  from: (who: string): string => `asked by @${who}`,
  adoptedBy: (who: string, at: string): string => `Adopted by @${who} · ${at}`,
  resolvedBy: (who: string, what: string, at: string): string => `@${who} chose ${what} · ${at}`,
  readOnly: (who: string): string => `Only @${who} or the owner can decide this.`,
  noPermission: 'You cannot hand work to the Agent in this room.',
  handledElsewhere: 'Someone already handled this; showing the latest.',
  sending: 'Sending…',
  failed: 'That did not go through. Your words and selection are kept; try again.',
  offline: 'Offline. Reconnecting — your words are kept.',
  publishNote: 'Adopting is not publishing.',
  tooMany: (max: number): string => `Hand at most ${max} thoughts at once; remove some.`,
  needExpected: 'Say what result to expect.'
}

type Copy = typeof en

const zh: Copy = {
  artifacts: 'Artifacts',
  agents: 'Agents',
  waiting: '待你确认',
  waitingOthers: '待确认',
  composer: '有什么想法？先记下来',
  composerSend: '记下',
  draftScope: '草稿仅自己可见',
  sharedScope: (room) => `共享到「${room}」`,
  replyTo: (who) => `回复 @${who}`,
  cancelReply: '取消回复',
  reply: '回复',
  thought: '随想',
  handoff: '交给 Agent',
  handoffSelected: (n) => `把 ${n} 条交给 Agent`,
  select: '选中',
  selected: '已选',
  clearSelection: '清除',
  previewTitle: '交给 Agent',
  quotes: '引用原话',
  removeQuote: '删去引用',
  instruction: '要做什么',
  instructionHint: '补充一句要求',
  agent: '执行者',
  expected: '期望成果',
  expectedDefault: '一份 Markdown 成果',
  scope: (room, n) => `可见范围：「${room}」的 ${n} 位成员`,
  start: '开始制作',
  starting: '正在提交…',
  handedTo: (agent) => `已交给 ${agent}`,
  cancel: '取消',
  close: '关闭',
  back: '返回',
  noArtifacts: '选几条随想，交给 Agent 试试',
  noAgents: '这个群还没有 Agent。',
  noWaiting: '没有等待决定的事项。',
  idle: '空闲',
  state: {
    queued: '排队中',
    running: '进行中',
    waiting_input: '等你确认',
    waiting_review: '待审阅',
    done: '已完成',
    failed: '失败',
    cancelled: '已取消'
  },
  asks: (agent) => `${agent} 在问`,
  decides: (who) => `需要 @${who} 决定`,
  next: {
    waiting_input: '你的回答会交回 Agent，它会接着做。',
    waiting_review: '采纳会保留这一版；提修改会生成新版本；暂不继续会停下任务。'
  },
  answer: '回答',
  answerHint: '或者写下你的回答',
  accept: '采纳',
  revise: '提修改',
  reviseHint: '哪里要改？',
  continueRevise: '继续修改',
  stop: '暂不继续',
  stopTask: '取消',
  retry: '重试',
  openArtifact: '打开成果',
  source: '来源',
  sources: (n) => `${n} 条来源随想`,
  toTask: '任务',
  version: (n) => `v${n}`,
  compare: '比较',
  compareWith: '对比',
  by: (agent) => `由 ${agent} 生成`,
  from: (who) => `@${who} 发起`,
  adoptedBy: (who, at) => `@${who} 已采纳 · ${at}`,
  resolvedBy: (who, what, at) => `@${who} 选择了「${what}」· ${at}`,
  readOnly: (who) => `只有 @${who} 或群主可以决定。`,
  noPermission: '你在这个群里不能把工作交给 Agent。',
  handledElsewhere: '已有人处理过，显示最新状态。',
  sending: '正在发送…',
  failed: '没有送达。你的输入和选择都保留着，再试一次。',
  offline: '已断开，正在重连。你的输入保留着。',
  publishNote: '采纳不等于对外发布。',
  tooMany: (max) => `一次最多交 ${max} 条随想，请删去一些。`,
  needExpected: '写下期望成果。'
}

export type RoomWorkCopy = Copy

export function roomWorkLang(): 'zh' | 'en' {
  const page = typeof document !== 'undefined' ? document.documentElement.lang : ''
  const system = typeof navigator !== 'undefined' ? navigator.language : ''
  return /^zh/i.test(page || system) ? 'zh' : 'en'
}

export const roomWorkCopy = (lang: 'zh' | 'en' = roomWorkLang()): Copy => (lang === 'zh' ? zh : en)

/** A refused submission, as the person reads it. */
export function refusalOf<E extends string>(copy: Copy, error: E, fallback: (error: E) => string): string {
  if (error === 'offline') return copy.offline
  if (error === 'changed') return copy.handledElsewhere
  if (error === 'agent_owner_only' || error === 'removed' || error === 'not_granted') return copy.noPermission
  return fallback(error)
}

/** A decision as words, for "who chose what". */
export function decisionWord(copy: Copy, decision: string): string {
  switch (decision) {
    case 'accept':
      return copy.accept
    case 'revise':
      return copy.revise
    case 'stop':
      return copy.stop
    case 'retry':
      return copy.retry
    default:
      return copy.answer
  }
}

/** A short clock time; the full date goes in the title. */
export function clockOf(at: number): { short: string; full: string } {
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return { short: '', full: '' }
  return {
    short: date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }),
    full: date.toLocaleString()
  }
}
