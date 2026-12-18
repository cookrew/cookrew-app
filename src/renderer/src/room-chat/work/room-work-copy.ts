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

export type RoomWorkCopy = Copy


/** The room's words. English only for now: the product's Chinese wording is not settled. */
export const roomWorkCopy = (): Copy => en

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
