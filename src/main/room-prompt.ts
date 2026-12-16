// What every agent launched in a room is told about the room's chat, beside
// the TODO board's instructions (todo-board.ts · boardPrompt) and riding the
// same launch flag (owner 2026-12-16: 「所有在room中创建的agent自带 … 和当前agent
// 自动向coboard上报的机制一样」). ONE LINE, pointing at the CLI: the explanation
// lives in `cookrew room --help` (socket-server.ts · ROOM_HELP), not in any
// prompt (owner 12-16: 「不用特殊说明。特殊说明我们在所谓的skill和CLI命令里面去体现」).
// Kept rather than dropped: without it an agent never learns the room exists,
// and the CLI is not on any launch flag of its own. English: the product's own wording.

export function roomPrompt(): string {
  return 'You are in a Cookrew room (a group chat); run `cookrew room --help` to learn how its messages reach you.'
}
