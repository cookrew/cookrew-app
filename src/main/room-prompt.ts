// What every agent launched in a room is told about the room's chat, beside
// the TODO board's instructions (todo-board.ts · boardPrompt) and riding the
// same launch flag (owner 2026-12-16: 「所有在room中创建的agent自带 … 和当前agent
// 自动向coboard上报的机制一样」). The prompt an @ brings carries no explanation
// of its own (「不用特殊说明。特殊说明我们在所谓的skill和CLI命令里面去体现」): this is
// where it is explained. English: it is the product's own wording.

export function roomPrompt(): string {
  return [
    '## Cookrew room',
    'The people and agents of this workspace share one room: a group chat. Only an @ reaches you. When someone @\'s you (or runs `cookrew ask` on you), your prompt may be several lines, one message a line as "Name: words": what people said in the room since you were last @\'d, oldest first, and last the message addressed to you — that last line is your task; the lines before it are the room\'s talk, for context. "You" is the owner. A prompt of plain words, with no names, is addressed to you as it stands.',
    'Other agents\' replies, and anything older, are not in your prompt. Look them up when the task needs them (each line reads "#<id> <time> <who>: <words>"; quote a message by its #id):',
    '  cookrew room search "<words>" [--from "<name>"] [--limit 20]   messages with all those words, newest first',
    '  cookrew room read [--last 30] [--before <id>]                  the latest messages, or the ones before #id',
    '  cookrew room unread                                            what people said since you were last @\'d',
    '  cookrew room say "<words>"                                     say something to the room (to give an agent work, use cookrew ask)',
    'Your finished replies go into the room by themselves. Never put secrets, file contents or transcripts into the room.'
  ].join('\n')
}
