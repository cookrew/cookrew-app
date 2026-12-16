// shared/room-chat.ts, shared/rooms.ts · typedMembers and shared/room-invite-time.ts ·
// timeUntil as the oracle for app/p7_room_words.go.
// stdin: one case per line, {"kind": …}; stdout: its answer as JSON.
import { build } from 'esbuild'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const bundle = async (entry) => {
  const { outputFiles: [b] } = await build({ absWorkingDir: repo, entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' })
  return import(`data:text/javascript;base64,${Buffer.from(b.contents).toString('base64')}`)
}
const chat = await bundle('src/shared/room-chat.ts')
const rooms = await bundle('src/shared/rooms.ts')
const time = await bundle('src/shared/room-invite-time.ts')
const room = await bundle('src/shared/room.ts')
const rows = await bundle('src/renderer/src/room-chat/room-rows.ts')
const log = await bundle('src/shared/room-log.ts')
const pairs = (m) => [...m.entries()].sort((a, b) => a[0] - b[0])
const answer = (c) => {
  switch (c.kind) {
    case 'errOf': return chat.chatErrorOf(c.status, c.body)
    case 'sentence': return chat.chatErrorSentence(c.error, c.owner)
    case 'roomOf': return chat.chatRoomOf(c.raw, { role: c.role, roomId: c.roomId, deviceId: c.deviceId })
    case 'messages': return chat.chatMessagesOf(c.body)
    case 'sent': return chat.sentMessageOf(c.body)
    case 'collab': return chat.collabNowOf(c.body)
    case 'merge': return chat.mergeMessages(c.held, c.more)
    case 'initials': return chat.initialsOf(c.text)
    case 'card': return chat.isRoomCard(c.room, c.card)
    case 'mention': return room.mentionsAgent(c.text)
    case 'route': return chat.composerRoute(c.role, c.text)
    case 'typed': return rooms.typedMembers(c.text)
    case 'until': return time.timeUntil(c.at, c.now)
    case 'promptLine': return room.roomPromptLine({ author: { username: c.username, role: 'guest' }, text: c.text })
    case 'split': return log.chatLinesOf(c.text, c.names, c.min)
    case 'names': return chat.roomNames(c.messages, c.owner)
    case 'bubbles': return chat.roomBubbles(c.prompt, c.facts ?? undefined, c.names)
    case 'cardKind': return [chat.memberCardKind({ kind: c.cardKind, id: c.id }, c.roomCardId), chat.memberMaySee(c.cardKind)]
    case 'timeline': { const t = chat.roomTimeline(c.turns, c.messages, { owner: c.owner, transcript: c.transcript }); return { before: t.before, after: pairs(t.after), turns: pairs(t.turns), entries: chat.timelineEntries(c.turns, t) } }
    case 'shown': return chat.shownRoomPrompt(c.prompt, c.facts ?? undefined, c.names)
    case 'rows': { const r = rows.roomRowsOf(c.index, c.messages, c.owner); return { rows: pairs(r.rows), before: r.before } }
  }
  return 'unknown kind'
}
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue
  const out = answer(JSON.parse(line))
  process.stdout.write(JSON.stringify(out === undefined ? null : out) + '\n')
}
